//! fplay: PS1 and PSP games in the browser, played by EmulatorJS. This server
//! only hands out files and keeps saves. The browser does the emulation.

use axum::{
    Json, Router,
    body::Body,
    extract::{Path as UrlPath, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Redirect, Response},
    routing::get,
};
use http_body_util::BodyExt;
use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};
use serde::Serialize;
use std::{
    env,
    fmt::Display,
    fs::Metadata,
    hash::{DefaultHasher, Hash, Hasher},
    os::{fd::FromRawFd, unix::fs::MetadataExt},
    path::{Component, Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant, UNIX_EPOCH},
};
use tokio::{
    fs,
    io::AsyncWriteExt,
    net::TcpListener,
    signal::unix::{SignalKind, signal},
};
use tower_http::services::ServeFile;

mod art;
mod chd_iso;
mod games;
mod profile;
#[cfg(test)]
mod tests;

/// The EmulatorJS version, as in vendor.sh.
const EJS: &str = "4.2.3";
const FOREVER: &str = "private, max-age=31536000, immutable";
/// The browser asks every time and gets a 304 if nothing changed.
const REVALIDATE: &str = "private, no-cache";
const MAX_SAVE: usize = 256 << 20;
const PROFILE: &str = "saves/profile.json";

/// Everything has to come from this server. EmulatorJS would otherwise look for
/// updates and missing cores on its CDN.
const POLICY: &str = "default-src 'self' blob: data:; \
    script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; \
    style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'";

type Error = (StatusCode, &'static str);
const NOT_FOUND: Error = (StatusCode::NOT_FOUND, "File not found");

fn internal(error: impl Display) -> Error {
    eprintln!("fplay: {error}");
    (StatusCode::INTERNAL_SERVER_ERROR, "File operation failed")
}

/// Changes whenever the file does.
fn etag(meta: &Metadata) -> String {
    format!(
        "\"{:x}-{:x}-{:x}\"",
        meta.mtime(),
        meta.mtime_nsec(),
        meta.len()
    )
}

fn url_path(path: &Path) -> String {
    const KEEP: &AsciiSet = &CONTROLS
        .add(b' ')
        .add(b'"')
        .add(b'#')
        .add(b'%')
        .add(b'<')
        .add(b'>')
        .add(b'?')
        .add(b'\\');
    utf8_percent_encode(&path.to_string_lossy(), KEEP).to_string()
}

/// Joins a path from a URL, refusing hidden files and anything outside `dir`.
fn below(dir: &Path, path: &str) -> Result<PathBuf, Error> {
    let path = Path::new(path);
    let safe = path.components().all(|c| match c {
        Component::Normal(name) => !name.to_string_lossy().starts_with('.'),
        _ => false,
    });
    if !safe || path.as_os_str().is_empty() {
        return Err(NOT_FOUND);
    }
    Ok(dir.join(path))
}

/// Counts what is in progress, so an idle server knows when it can stop.
struct Activity {
    open: AtomicUsize,
    last: Mutex<Instant>,
}

struct Busy(Arc<Activity>);

impl Activity {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            open: AtomicUsize::new(0),
            last: Mutex::new(Instant::now()),
        })
    }

    fn start(self: &Arc<Self>) -> Busy {
        self.open.fetch_add(1, Ordering::SeqCst);
        Busy(self.clone())
    }

    async fn idle_for(&self, limit: Duration) {
        loop {
            let quiet = self.last.lock().unwrap().elapsed();
            if self.open.load(Ordering::SeqCst) > 0 {
                tokio::time::sleep(limit).await;
            } else if quiet < limit {
                tokio::time::sleep(limit - quiet).await;
            } else {
                return;
            }
        }
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        *self.0.last.lock().unwrap() = Instant::now();
        self.0.open.fetch_sub(1, Ordering::SeqCst);
    }
}

struct App {
    root: PathBuf,
    activity: Arc<Activity>,
    /// One save is written at a time, so the version check and the write match.
    saving: tokio::sync::Mutex<()>,
}

type Shared = State<Arc<App>>;

/// Adds the headers every response needs, and marks the server busy until the
/// whole body is sent.
async fn wrap(State(app): Shared, req: Request, next: Next) -> Response {
    let busy = app.activity.start();
    let mut res = next.run(req).await;
    for (name, value) in [
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-embedder-policy", "require-corp"),
        ("cross-origin-resource-policy", "same-origin"),
        ("content-security-policy", POLICY),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
    ] {
        res.headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    res.map(|body| {
        Body::new(body.map_frame(move |frame| {
            let _ = &busy;
            frame
        }))
    })
}

fn matches(headers: &HeaderMap, name: header::HeaderName, tag: &str) -> Option<bool> {
    let value = headers.get(name)?.to_str().ok()?;
    Some(value.split(',').any(|v| {
        let v = v.trim();
        v == "*" || v.trim_start_matches("W/") == tag
    }))
}

/// Sends a file with an ETag, answering 304 and ranges.
async fn send(path: PathBuf, cache: &'static str, mut req: Request) -> Result<Response, Error> {
    let meta = fs::metadata(&path).await.map_err(|_| NOT_FOUND)?;
    if !meta.is_file() {
        return Err(NOT_FOUND);
    }
    let tag = etag(&meta);
    let mut res = if matches(req.headers(), header::IF_NONE_MATCH, &tag) == Some(true) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        // Another version than the one the browser has a part of: send all of it.
        if matches(req.headers(), header::IF_RANGE, &tag) == Some(false) {
            req.headers_mut().remove(header::RANGE);
        }
        ServeFile::new(path)
            .with_buf_chunk_size(128 * 1024)
            .try_call(req)
            .await
            .map_err(internal)?
            .map(Body::new)
    };
    let headers = res.headers_mut();
    headers.insert(header::ETAG, HeaderValue::from_str(&tag).unwrap());
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    Ok(res)
}

async fn emulator(
    State(app): Shared,
    UrlPath(path): UrlPath<String>,
    req: Request,
) -> Result<Response, Error> {
    // The version is part of the URL, so an update never meets an old copy.
    send(
        below(&app.root.join("vendor").join(EJS), &path)?,
        FOREVER,
        req,
    )
    .await
}

async fn disc(
    State(app): Shared,
    UrlPath(path): UrlPath<String>,
    req: Request,
) -> Result<Response, Error> {
    let file = below(&app.root.join("roms"), &path)?;
    let meta = fs::metadata(&file).await.map_err(|_| NOT_FOUND)?;
    let current = format!("v={}", etag(&meta).trim_matches('"'));
    let cache = if req.uri().query() == Some(&current) {
        FOREVER
    } else {
        REVALIDATE
    };
    send(file, cache, req).await
}

/// A PSP .chd as an ISO. Browsers never ask for a part of it.
async fn iso(
    State(app): Shared,
    UrlPath(path): UrlPath<String>,
    req: Request,
) -> Result<Response, Error> {
    let path = path.strip_suffix(".iso").ok_or(NOT_FOUND)?;
    let file = below(&app.root.join("roms/psp"), path)?;
    let meta = fs::metadata(&file).await.map_err(|_| NOT_FOUND)?;
    let tag = etag(&meta);
    let headers = [
        (header::ETAG, tag.clone()),
        (header::CACHE_CONTROL, REVALIDATE.to_owned()),
    ];
    if matches(req.headers(), header::IF_NONE_MATCH, &tag) == Some(true) {
        return Ok((StatusCode::NOT_MODIFIED, headers).into_response());
    }
    let iso = tokio::task::spawn_blocking(move || chd_iso::open(&file))
        .await
        .map_err(internal)?
        .map_err(internal)?;
    let length = [(header::CONTENT_LENGTH, iso.size)];
    let body = if req.method() == Method::HEAD {
        Body::empty()
    } else {
        iso.into_body()
    };
    Ok((headers, length, body).into_response())
}

async fn bios(
    State(app): Shared,
    UrlPath(name): UrlPath<String>,
    req: Request,
) -> Result<Response, Error> {
    send(below(&app.root.join("bios"), &name)?, REVALIDATE, req).await
}

async fn cue(
    State(app): Shared,
    UrlPath(path): UrlPath<String>,
) -> Result<impl IntoResponse, Error> {
    let path = path.strip_suffix(".cue").ok_or(NOT_FOUND)?;
    let file = below(&app.root.join("roms/ps1"), path)?;
    let text = tokio::task::spawn_blocking(move || games::cue_text(&file))
        .await
        .map_err(internal)?
        .map_err(|_| NOT_FOUND)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], text))
}

#[derive(Serialize)]
struct Library {
    ejs: &'static str,
    games: Vec<games::Game>,
    bios: Vec<String>,
}

async fn library(State(app): Shared) -> Result<impl IntoResponse, Error> {
    let library = tokio::task::spawn_blocking(move || {
        let mut bios: Vec<String> = std::fs::read_dir(app.root.join("bios"))
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().is_file())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| !name.starts_with('.') && name.to_lowercase().ends_with(".bin"))
            .collect();
        bios.sort();
        Library {
            ejs: EJS,
            games: games::list(&app.root.join("roms")),
            bios,
        }
    })
    .await
    .map_err(internal)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(library)))
}

#[derive(Serialize)]
struct Save {
    path: String,
    version: String,
    /// When it was saved, in seconds since 1970.
    time: u64,
}

fn list_saves(root: &Path, dir: &Path, saves: &mut Vec<Save>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if path.is_dir() {
            list_saves(root, &path, saves);
        } else if let (Ok(meta), Ok(name)) = (path.metadata(), path.strip_prefix(root)) {
            saves.push(Save {
                path: name.to_string_lossy().into_owned(),
                version: etag(&meta),
                time: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |t| t.as_secs()),
            });
        }
    }
}

async fn saves(State(app): Shared) -> Result<impl IntoResponse, Error> {
    let saves = tokio::task::spawn_blocking(move || {
        let root = app.root.join("saves");
        let mut saves = Vec::new();
        list_saves(&root, &root, &mut saves);
        saves
    })
    .await
    .map_err(internal)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(saves)))
}

async fn load(
    State(app): Shared,
    UrlPath(path): UrlPath<String>,
    req: Request,
) -> Result<Response, Error> {
    send(below(&app.root.join("saves"), &path)?, REVALIDATE, req).await
}

/// Stores a save. `If-Match` (the version the browser started from) or
/// `If-None-Match: *` (it knows of none) stops it from replacing a newer save
/// made in another browser.
async fn store(
    State(app): Shared,
    UrlPath(path): UrlPath<String>,
    req: Request,
) -> Result<Response, Error> {
    let file = below(&app.root.join("saves"), &path)?;
    let name = file.file_name().ok_or(NOT_FOUND)?.to_string_lossy();
    let part = file.with_file_name(format!(".{name}.part"));
    let previous = file.with_file_name(format!(".{name}.previous"));

    let _saving = app.saving.lock().await;
    let current = fs::metadata(&file).await.ok().map(|m| etag(&m));
    let headers = req.headers();
    let stale = match &current {
        Some(tag) => {
            matches(headers, header::IF_MATCH, tag) == Some(false)
                || matches(headers, header::IF_NONE_MATCH, tag) == Some(true)
        }
        None => headers.contains_key(header::IF_MATCH),
    };
    if stale {
        return Err((StatusCode::PRECONDITION_FAILED, "The save has changed"));
    }

    fs::create_dir_all(file.parent().ok_or(NOT_FOUND)?)
        .await
        .map_err(internal)?;
    let mut out = fs::File::create(&part).await.map_err(internal)?;
    let mut body = req.into_body();
    let mut size = 0;
    let mut problem = None;
    while let Some(frame) = body.frame().await {
        let Ok(frame) = frame else {
            problem = Some((StatusCode::BAD_REQUEST, "Upload interrupted"));
            break;
        };
        if let Ok(chunk) = frame.into_data() {
            size += chunk.len();
            if size > MAX_SAVE {
                problem = Some((StatusCode::PAYLOAD_TOO_LARGE, "The save is too large"));
                break;
            }
            out.write_all(&chunk).await.map_err(internal)?;
        }
    }
    if size == 0 && problem.is_none() {
        problem = Some((StatusCode::BAD_REQUEST, "The save is empty"));
    }
    if let Some(problem) = problem {
        drop(out);
        let _ = fs::remove_file(&part).await;
        return Err(problem);
    }
    out.sync_all().await.map_err(internal)?;
    drop(out);
    if current.is_some() {
        fs::rename(&file, &previous).await.map_err(internal)?;
    }
    fs::rename(&part, &file).await.map_err(internal)?;
    let tag = etag(&fs::metadata(&file).await.map_err(internal)?);
    Ok((StatusCode::NO_CONTENT, [(header::ETAG, tag)]).into_response())
}

async fn profile(State(app): Shared) -> Result<impl IntoResponse, Error> {
    let file = app.root.join(PROFILE);
    let profile = tokio::task::spawn_blocking(move || profile::Profile::read(&file))
        .await
        .map_err(internal)?
        .map_err(internal)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(profile)))
}

/// Adds play time and achievements, and answers with the game's new totals.
async fn played(
    State(app): Shared,
    Json(played): Json<profile::Played>,
) -> Result<impl IntoResponse, Error> {
    if !played.is_valid() {
        return Err((StatusCode::BAD_REQUEST, "Not something a player sends"));
    }
    let _saving = app.saving.lock().await;
    let file = app.root.join(PROFILE);
    let game = tokio::task::spawn_blocking(move || {
        let now = UNIX_EPOCH.elapsed().map_or(0, |t| t.as_secs());
        let mut profile = profile::Profile::read(&file)?;
        let game = profile.add(played, now);
        profile.write(&file)?;
        std::io::Result::Ok(game)
    })
    .await
    .map_err(internal)?
    .map_err(internal)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(game)))
}

/// The cover, a picture or the description of a game. See art.rs.
async fn art(
    State(app): Shared,
    UrlPath((system, kind, title)): UrlPath<(String, String, String)>,
    req: Request,
) -> Result<Response, Error> {
    let kind = art::Kind::parse(&kind).ok_or(NOT_FOUND)?;
    let dir = below(&app.root.join("art"), &system)?;
    let file = below(&dir, &kind.file(&title))?;
    if let Some(own) = art::own(&dir, kind, &title) {
        return send(own, REVALIDATE, req).await;
    }
    if kind == art::Kind::About
        && let Some(story) = art::story(&title)
    {
        let headers = [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-cache"),
        ];
        return Ok((headers, story).into_response());
    }
    let has = |file: &Path| std::fs::metadata(file).is_ok_and(|m| m.len() > 0);
    let picture = kind != art::Kind::About;
    let mut grid = art::grid(&dir, kind, &title);
    // Without a background the page uses the cover, so only covers have another source.
    let other = kind != art::Kind::Scene && !file.exists();
    if (picture && grid.is_none()) || (other && !grid.as_deref().is_some_and(has)) {
        // Only for games that are here, so nobody can make the server download others.
        let roms = app.root.join("roms");
        let game = (system.clone(), title.clone());
        let known = tokio::task::spawn_blocking(move || {
            games::list(&roms)
                .iter()
                .any(|g| g.system == game.0 && g.title == game.1)
        });
        if !known.await.map_err(internal)? {
            return Err(NOT_FOUND);
        }
        if picture && grid.is_none() {
            if let Err(error) = art::fetch_grid(&app.root, &dir, &system, kind, &title).await {
                art::report(error);
            }
            grid = art::grid(&dir, kind, &title);
        }
        if other
            && !grid.as_deref().is_some_and(has)
            && let Err(error) = art::fetch(&system, kind, &title, &file).await
        {
            art::report(error);
        }
    }
    if let Some(grid) = grid.filter(|p| has(p)) {
        return send(grid, REVALIDATE, req).await;
    }
    if fs::metadata(&file).await.map_or(0, |m| m.len()) == 0 {
        return Err(NOT_FOUND);
    }
    send(file, REVALIDATE, req).await
}

fn page(html: &'static str) -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "no-cache")], Html(html))
}

fn script(js: &'static str) -> impl IntoResponse {
    let headers = [
        (header::CACHE_CONTROL, "no-cache"),
        (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
    ];
    (headers, js)
}

/// The cheats of one game, see cheats.js.
const CHEATS: [(&str, &str); 3] = [
    (
        "castlevania-symphony-of-the-night.txt",
        include_str!("../cheats/castlevania-symphony-of-the-night.txt"),
    ),
    ("grandia.txt", include_str!("../cheats/grandia.txt")),
    (
        "thousand-arms.txt",
        include_str!("../cheats/thousand-arms.txt"),
    ),
];

async fn cheats(UrlPath(name): UrlPath<String>) -> Result<impl IntoResponse, Error> {
    let (_, list) = CHEATS.iter().find(|c| c.0 == name).ok_or(NOT_FOUND)?;
    Ok(([(header::CACHE_CONTROL, "no-cache")], *list))
}

/// The PS1 core with widescreen, see cores/README.md.
const CORE: &[u8] = include_bytes!("../cores/pcsx_rearmed-wide.data");

/// EmulatorJS keeps a core in the browser for as long as `buildStart` is the same.
async fn core_report() -> impl IntoResponse {
    let mut hash = DefaultHasher::new();
    CORE.hash(&mut hash);
    let report = format!(
        r#"{{"core":"pcsx_rearmed","buildStart":"fplay-{:016x}","options":{{"defaultWebGL2":true}}}}"#,
        hash.finish()
    );
    let headers = [
        (header::CACHE_CONTROL, "no-cache"),
        (header::CONTENT_TYPE, "application/json"),
    ];
    (headers, report)
}

async fn core() -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "no-cache")], CORE)
}

fn app(root: PathBuf, activity: Arc<Activity>) -> Router {
    let app = Arc::new(App {
        root,
        activity,
        saving: tokio::sync::Mutex::new(()),
    });
    Router::new()
        .route("/", get(async || page(include_str!("../index.html"))))
        .route("/play", get(async || page(include_str!("../play.html"))))
        .route("/profile", get(async || Redirect::permanent("/")))
        .route("/disc.js", get(async || script(include_str!("../disc.js"))))
        .route(
            "/states.js",
            get(async || script(include_str!("../states.js"))),
        )
        .route("/mods.js", get(async || script(include_str!("../mods.js"))))
        .route(
            "/roommap.js",
            get(async || script(include_str!("../roommap.js"))),
        )
        .route("/sfx.js", get(async || script(include_str!("../sfx.js"))))
        .route("/ram.js", get(async || script(include_str!("../ram.js"))))
        .route(
            "/filters.js",
            get(async || script(include_str!("../filters.js"))),
        )
        .route(
            "/cheats.js",
            get(async || script(include_str!("../cheats.js"))),
        )
        .route(
            "/achievements.js",
            get(async || script(include_str!("../achievements.js"))),
        )
        .route(
            "/progress.js",
            get(async || script(include_str!("../progress.js"))),
        )
        .route("/cheats/{name}", get(cheats))
        .route("/core/pcsx_rearmed.json", get(core_report))
        .route("/core/pcsx_rearmed-wasm.data", get(core))
        .route("/api/games", get(library))
        .route("/api/saves", get(saves))
        .route("/api/profile", get(profile).post(played))
        .route("/saves/{*path}", get(load).put(store))
        .route(&format!("/ejs/{EJS}/{{*path}}"), get(emulator))
        .route("/disc/{*path}", get(disc))
        .route("/cue/{*path}", get(cue))
        .route("/iso/{*path}", get(iso))
        .route("/bios/{name}", get(bios))
        .route("/art/{system}/{kind}/{title}", get(art))
        .layer(middleware::from_fn_with_state(app.clone(), wrap))
        .with_state(app)
}

/// The socket systemd opened for us (see fplay.socket), if it started us.
fn systemd_socket() -> std::io::Result<Option<TcpListener>> {
    let is = |name, value: &str| env::var(name).is_ok_and(|v| v == value);
    if !is("LISTEN_PID", &std::process::id().to_string()) || !is("LISTEN_FDS", "1") {
        return Ok(None);
    }
    // SAFETY: systemd passes the socket as file descriptor 3, and nothing else uses it.
    let socket = unsafe { std::net::TcpListener::from_raw_fd(3) };
    socket.set_nonblocking(true)?;
    TcpListener::from_std(socket).map(Some)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let root = PathBuf::from(env::var("FPLAY_ROOT").unwrap_or_else(|_| ".".into()));
    for dir in ["roms/ps1", "roms/psp", "bios", "saves"] {
        fs::create_dir_all(root.join(dir)).await?;
    }
    let idle: Option<u64> = env::var("FPLAY_IDLE_SECONDS")
        .ok()
        .map(|v| v.parse())
        .transpose()?;
    let activity = Activity::new();
    // Only stop when idle if systemd is there to start us again.
    let (listener, idle) = match systemd_socket()? {
        Some(listener) => (listener, idle),
        None => {
            let addr = env::var("FPLAY_ADDR").unwrap_or_else(|_| "127.0.0.1:3003".into());
            println!("fplay: http://{addr}");
            (TcpListener::bind(addr).await?, None)
        }
    };
    let quiet = activity.clone();
    let mut terminate = signal(SignalKind::terminate())?;
    axum::serve(listener, app(root, activity))
        .with_graceful_shutdown(async move {
            let idle = async {
                match idle {
                    Some(seconds) => quiet.idle_for(Duration::from_secs(seconds)).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                _ = terminate.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
                _ = idle => {}
            }
        })
        .await?;
    Ok(())
}
