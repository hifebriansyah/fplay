use super::*;
use std::fs as files;
use tower::ServiceExt;

struct Dir(PathBuf);

impl Dir {
    fn new(name: &str) -> Self {
        let dir = env::temp_dir().join(format!("fplay-{}-{name}", std::process::id()));
        for sub in ["roms/ps1", "roms/psp", "bios", "saves"] {
            files::create_dir_all(dir.join(sub)).unwrap();
        }
        Self(dir)
    }

    fn write(&self, path: &str, data: impl AsRef<[u8]>) {
        let path = self.0.join(path);
        files::create_dir_all(path.parent().unwrap()).unwrap();
        files::write(path, data).unwrap();
    }

    async fn send(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: &'static str,
    ) -> (StatusCode, HeaderMap, String) {
        let mut req = Request::builder().method(method).uri(url);
        for (name, value) in headers {
            req = req.header(*name, *value);
        }
        let res = app(self.0.clone(), Activity::new())
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let (head, body) = res.into_parts();
        let body = body.collect().await.unwrap().to_bytes();
        let body = String::from_utf8_lossy(&body).into_owned();
        (head.status, head.headers, body)
    }

    async fn get(&self, url: &str) -> (StatusCode, HeaderMap, String) {
        self.send("GET", url, &[], "").await
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = files::remove_dir_all(&self.0);
    }
}

fn raw_sector(mode: u8) -> Vec<u8> {
    let mut sector = vec![0xff; 16];
    sector[0] = 0;
    sector[11] = 0;
    sector[15] = mode;
    sector
}

#[tokio::test]
async fn lists_games_without_their_tracks() {
    let dir = Dir::new("list");
    dir.write("roms/ps1/Racer/Racer.cue", "FILE \"RACER (Track 1).bin\" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\nFILE \"C:\\rips\\racer 2.bin\" BINARY\n  TRACK 02 AUDIO\n");
    dir.write("roms/ps1/Racer/Racer (Track 1).bin", "one");
    dir.write("roms/ps1/Racer/Racer 2.bin", "three");
    dir.write("roms/ps1/Broken.cue", "FILE \"gone.bin\" BINARY\n");
    dir.write("roms/ps1/Alone.bin", raw_sector(2));
    dir.write("roms/ps1/notes.txt", "");
    dir.write("roms/ps1/.hidden.chd", "");
    dir.write("roms/psp/My_Game #1.cso", "x");
    dir.write("bios/scph5501.bin", "x");

    let (_, _, body) = dir.get("/api/games").await;
    let library: serde_json::Value = serde_json::from_str(&body).unwrap();
    let games = library["games"].as_array().unwrap();
    let titles: Vec<_> = games.iter().map(|g| g["title"].as_str().unwrap()).collect();
    assert_eq!(titles, ["Alone", "Broken", "Racer", "My Game #1"]);
    assert_eq!(library["bios"][0], "scph5501.bin");
    assert_eq!(games[1]["problem"], "Missing file: gone.bin");
    assert_eq!(games[2]["size"], 8);

    let (_, _, cue) = dir.get(games[2]["url"].as_str().unwrap()).await;
    assert!(cue.starts_with("FILE \"track01.bin\" BINARY\r\n  TRACK 01 MODE2/2352"));
    assert!(cue.contains("FILE \"track02.bin\" BINARY\r\n  TRACK 02 AUDIO"));
    let (_, _, track) = dir
        .get(games[2]["tracks"][1]["url"].as_str().unwrap())
        .await;
    assert_eq!(track, "three");
    let (_, headers, disc) = dir.get(games[3]["url"].as_str().unwrap()).await;
    assert_eq!(disc, "x");
    assert_eq!(headers["cache-control"], FOREVER);
}

#[tokio::test]
async fn makes_cue_sheets_for_raw_images_only() {
    let dir = Dir::new("cue");
    dir.write("roms/ps1/a.bin", raw_sector(2));
    dir.write("roms/ps1/b.iso", raw_sector(1));
    dir.write("roms/ps1/c.iso", [0; 16]);
    dir.write("roms/psp/d.iso", raw_sector(1));
    let (_, _, cue) = dir.get("/cue/a.bin.cue").await;
    assert!(cue.contains("MODE2/2352"));
    let (_, _, cue) = dir.get("/cue/b.iso.cue").await;
    assert!(cue.contains("MODE1/2352"));
    assert_eq!(dir.get("/cue/c.iso.cue").await.0, 404);

    let (_, _, body) = dir.get("/api/games").await;
    let library: serde_json::Value = serde_json::from_str(&body).unwrap();
    let starts: Vec<_> = library["games"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["url"].as_str().unwrap().split('?').next().unwrap())
        .collect();
    assert_eq!(
        starts,
        [
            "/cue/a.bin.cue",
            "/cue/b.iso.cue",
            "/disc/ps1/c.iso",
            "/disc/psp/d.iso"
        ]
    );
}

#[tokio::test]
async fn sends_isolation_and_cache_headers() {
    let dir = Dir::new("headers");
    dir.write("roms/psp/a.iso", "0123456789");
    let (_, headers, _) = dir.get("/").await;
    assert_eq!(headers["cross-origin-opener-policy"], "same-origin");
    assert_eq!(headers["cross-origin-embedder-policy"], "require-corp");

    let (_, headers, _) = dir.get("/disc/psp/a.iso").await;
    assert_eq!(headers["cache-control"], REVALIDATE);
    let tag = headers["etag"].to_str().unwrap();
    let get = async |h: &[(&str, &str)]| dir.send("GET", "/disc/psp/a.iso", h, "").await;
    assert_eq!(get(&[("if-none-match", tag)]).await.0, 304);
    let range = ("range", "bytes=2-4");
    let (status, _, body) = get(&[range, ("if-range", tag)]).await;
    assert_eq!((status.as_u16(), body.as_str()), (206, "234"));
    assert_eq!(get(&[range, ("if-range", "\"old\"")]).await.0, 200);
}

#[tokio::test]
async fn stays_inside_its_folders() {
    let dir = Dir::new("paths");
    dir.write("secret", "x");
    dir.write("saves/.a.previous", "x");
    for url in [
        "/disc/..%2Fsecret",
        "/disc/ps1/..%2F..%2Fsecret",
        "/disc/%2Fetc%2Fpasswd",
        "/bios/..%2Fsecret",
        "/saves/.a.previous",
        "/disc/ps1",
    ] {
        assert_eq!(dir.get(url).await.0, 404, "{url}");
    }
    let (status, ..) = dir.send("PUT", "/saves/..%2Fsecret", &[], "y").await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn serves_the_scripts() {
    let dir = Dir::new("scripts");
    for url in [
        "/disc.js",
        "/states.js",
        "/mods.js",
        "/roommap.js",
        "/ram.js",
        "/sfx.js",
        "/filters.js",
        "/cheats.js",
        "/achievements.js",
        "/progress.js",
    ] {
        let (status, headers, body) = dir.get(url).await;
        assert_eq!(status, 200, "{url}");
        let kind = headers["content-type"].to_str().unwrap();
        assert!(kind.starts_with("text/javascript"), "{url}: {kind}");
        assert!(body.contains("export "), "{url}");
    }
}

/// The core drops a whole cheat over one bad line, or stops at a code it does not know.
#[tokio::test]
async fn serves_cheats_the_core_understands() {
    const TYPES: [&str; 18] = [
        "10", "11", "1F", "20", "21", "30", "50", "80", "C2", "D0", "D1", "D2", "D3", "D4", "E0",
        "E1", "E2", "E3",
    ];
    let dir = Dir::new("cheats");
    assert_eq!(dir.get("/cheats/nothing.txt").await.0, 404);
    for (name, _) in CHEATS {
        let (status, _, list) = dir.get(&format!("/cheats/{name}")).await;
        assert_eq!(status, 200, "{name}");
        let is_hex = |s: &str| s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F'));
        let mut lines = list
            .lines()
            .filter(|l| {
                !l.is_empty() && !l.starts_with(['#', '@'])
                    || l.starts_with("@level ")
                    || l.starts_with("@once ")
            })
            .peekable();
        assert!(lines.peek().unwrap().starts_with("= "), "{name}");
        // The EXP for level 1 to 99, by table.
        let tables: Vec<Vec<u32>> = list
            .lines()
            .filter_map(|l| l.strip_prefix("@exp "))
            .map(|l| l.split(' ').map(|n| n.parse().unwrap()).collect())
            .collect();
        for (i, table) in tables.iter().enumerate() {
            assert_eq!((table[0] as usize, table[1]), (i + 1, 0), "{name}");
            assert!(table.len() == 100 && table[1..].is_sorted(), "{name}");
        }
        while let Some(title) = lines.next() {
            if title.starts_with("= ") {
                continue;
            }
            let mut codes = 0;
            while let Some(code) = lines.next_if(|l| l.len() == 13 && is_hex(&l[..8])) {
                assert!(TYPES.contains(&&code[..2]), "{name}: {title}: {code}");
                assert!(is_hex(&code[9..]), "{name}: {title}: {code}");
                codes += 1;
            }
            // Or it resets a level: where the level is, where the EXP is, and the table.
            if let Some(level) = lines.next_if(|l| l.starts_with("@level ")) {
                let words: Vec<_> = level.split(' ').collect();
                let [_, at, exp, table] = words[..] else {
                    panic!("{name}: {title}: {level}");
                };
                for address in [at, exp] {
                    assert!(address.len() == 8 && is_hex(address) && address.starts_with("80"));
                }
                assert!((1..=tables.len()).contains(&table.parse().unwrap()));
                codes += 1;
            }
            // Or it works once: what the game must have, and a code.
            if let Some(once) = lines.next_if(|l| l.starts_with("@once ")) {
                let words: Vec<_> = once.split(' ').skip(1).collect();
                let (when, code) = words.split_at(words.len() - 2);
                assert!(!when.is_empty() && code[0].len() == 8 && code[1].len() == 4);
                assert!(TYPES.contains(&&code[0][..2]) && is_hex(code[0]) && is_hex(code[1]));
                for (address, value) in when.iter().map(|w| w.split_once('=').unwrap()) {
                    assert!(address.len() == 8 && is_hex(address) && address.starts_with("80"));
                    assert!(value.len() == 2 && is_hex(value), "{name}: {title}: {once}");
                }
                codes += 1;
            }
            assert!(codes > 0, "{name}: {title} has no codes");
        }
    }
}

#[tokio::test]
async fn serves_its_own_core() {
    let dir = Dir::new("core");
    let (status, _, body) = dir.get("/core/pcsx_rearmed.json").await;
    assert_eq!(status, 200);
    let report: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(report["buildStart"].as_str().unwrap().starts_with("fplay-"));
    assert_eq!(dir.get("/core/pcsx_rearmed-wasm.data").await.0, 200);
    assert!(CORE.starts_with(b"7z"));
}

#[tokio::test]
async fn never_replaces_a_newer_save() {
    let dir = Dir::new("saves");
    let put = async |h: &[(&str, &str)], body| dir.send("PUT", "/saves/ps1/a.srm", h, body).await;
    let (status, headers, _) = put(&[("if-none-match", "*")], "one").await;
    assert_eq!(status, 204);
    let first = headers["etag"].to_str().unwrap();
    assert_eq!(put(&[("if-none-match", "*")], "other").await.0, 412);
    assert_eq!(put(&[("if-match", first)], "second").await.0, 204);
    assert_eq!(put(&[("if-match", first)], "stale").await.0, 412);
    assert_eq!(put(&[], "").await.0, 400);
    assert_eq!(dir.get("/saves/ps1/a.srm").await.2, "second");
    let previous = files::read(dir.0.join("saves/ps1/.a.srm.previous")).unwrap();
    assert_eq!(previous, b"one");
    let (_, _, list) = dir.get("/api/saves").await;
    assert_eq!(list.matches("path").count(), 1);
    assert!(list.contains("\"time\":1"), "{list}");
}

#[tokio::test]
async fn serves_covers_of_its_own_games_only() {
    let dir = Dir::new("art");
    dir.write("roms/ps1/My Own Game (Disc 1).chd", "x");
    dir.write("art/ps1/My Own Game (Disc 1).cover.png", "picture");
    dir.write("art/ps1/My Own Game (Disc 1).hero.png", ""); // there is none
    let get = async |url: &str| dir.get(url).await.0.as_u16();
    let (status, headers, body) = dir.get("/art/ps1/cover/My%20Own%20Game%20(Disc%201)").await;
    assert_eq!((status.as_u16(), body.as_str()), (200, "picture"));
    assert_eq!(headers["content-type"], "image/png");
    assert_eq!(
        get("/art/ps1/scene/My%20Own%20Game%20(Disc%201)").await,
        404
    );
    // Your own picture goes first, for every disc.
    dir.write("art/ps1/My Own Game.cover.jpg", "mine");
    for disc in 1..=2 {
        let url = format!("/art/ps1/cover/My%20Own%20Game%20(Disc%20{disc})");
        let (_, headers, body) = dir.get(&url).await;
        assert_eq!(body, "mine");
        assert_eq!(headers["content-type"], "image/jpeg");
    }
    assert!(dir.get("/art/ps1/about/Grandia").await.2.contains("Justin"));
    // Nothing is downloaded for games that are not here.
    for url in [
        "/art/ps1/cover/Grandia",
        "/art/ps2/cover/Grandia",
        "/art/ps1/other/Grandia",
        "/art/../cover/Grandia",
        "/art/ps1/cover/..%2f..%2fsaves%2fprofile.json",
    ] {
        assert_eq!(get(url).await, 404, "{url}");
    }
    assert_eq!(files::read_dir(dir.0.join("art/ps1")).unwrap().count(), 3);
    assert_eq!(get("/profile").await, 308); // the page that was there before
}

#[tokio::test]
async fn adds_up_what_was_played() {
    let dir = Dir::new("profile");
    let json = [("content-type", "application/json")];
    let post = async |body| dir.send("POST", "/api/profile", &json, body).await;
    assert_eq!(dir.get("/api/profile").await.2, r#"{"games":{}}"#);

    let one =
        r#"{"system":"ps1","name":"A","path":"A.chd","seconds":30,"wins":2,"unlocked":["first"]}"#;
    assert_eq!(post(one).await.0, 200);
    let two = r#"{"system":"ps1","name":"A","path":"A (Disc 2).chd","seconds":12,"unlocked":["first","second"]}"#;
    let (status, _, game) = post(two).await;
    assert_eq!(status, 200);
    let game: serde_json::Value = serde_json::from_str(&game).unwrap();
    assert_eq!(game["seconds"], 42);
    assert_eq!(game["wins"], 2);
    assert_eq!(game["path"], "A (Disc 2).chd");
    assert_eq!(game["unlocked"].as_object().unwrap().len(), 2);

    for bad in [
        r#"{"system":"../x","name":"A","path":"a"}"#,
        r#"{"system":"ps1","name":"","path":"a"}"#,
        r#"{"system":"ps1","name":"A","path":"a","seconds":99999}"#,
        r#"{"system":"ps1","name":"A","path":"a","unlocked":["<b>"]}"#,
    ] {
        assert_eq!(post(bad).await.0, 400, "{bad}");
    }

    // A file that cannot be read is left alone.
    dir.write("saves/profile.json", "{ broken");
    assert_eq!(post(one).await.0, 500);
    let left = files::read(dir.0.join("saves/profile.json")).unwrap();
    assert_eq!(left, b"{ broken");
}

#[test]
fn keeps_two_weeks_of_days_and_the_first_unlock() {
    let day = 24 * 60 * 60;
    let mut profile = profile::Profile::default();
    let played = || profile::Played {
        system: "ps1".into(),
        name: "A".into(),
        path: "a".into(),
        seconds: 60,
        wins: 0,
        unlocked: ["first".to_owned()].into(),
    };
    profile.add(played(), 100 * day);
    profile.add(played(), 113 * day);
    let game = profile.add(played(), 114 * day);
    assert_eq!(game.seconds, 180);
    assert_eq!(game.days.into_keys().collect::<Vec<_>>(), [113, 114]);
    assert_eq!((game.first, game.last), (100 * day, 114 * day));
    assert_eq!(game.unlocked["first"], 100 * day);
}

#[tokio::test]
async fn is_busy_until_the_body_is_sent() {
    let dir = Dir::new("busy");
    let activity = Activity::new();
    let req = Request::builder().uri("/").body(Body::empty()).unwrap();
    let res = app(dir.0.clone(), activity.clone())
        .oneshot(req)
        .await
        .unwrap();
    assert_eq!(activity.open.load(Ordering::SeqCst), 1);
    drop(res);
    assert_eq!(activity.open.load(Ordering::SeqCst), 0);
    activity.idle_for(Duration::from_millis(5)).await;
}

/// Both images hold 100 sectors, filled with the numbers 1 to 100.
#[tokio::test]
async fn unpacks_psp_chd_images() {
    let dir = Dir::new("chd");
    dir.write("roms/psp/dvd.chd", include_bytes!("../testdata/dvd.chd"));
    dir.write("roms/psp/cd.chd", include_bytes!("../testdata/cd.chd"));
    dir.write("roms/psp/broken.chd", "not a chd");
    let (_, _, body) = dir.get("/api/games").await;
    assert!(body.contains("/iso/dvd.chd.iso"));
    for name in ["dvd", "cd"] {
        let url = format!("/iso/{name}.chd.iso");
        let req = Request::builder().uri(&url).body(Body::empty()).unwrap();
        let res = app(dir.0.clone(), Activity::new())
            .oneshot(req)
            .await
            .unwrap();
        let length = res.headers()["content-length"].clone();
        let data = res.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(length.to_str().unwrap(), data.len().to_string(), "{name}");
        assert_eq!(data.len(), 100 * 2048, "{name}");
        assert!(
            data.chunks(2048)
                .zip(1..)
                .all(|(s, n)| s.iter().all(|b| *b == n)),
            "{name}"
        );
        let (_, headers, body) = dir.send("HEAD", &url, &[], "").await;
        assert_eq!((&headers["content-length"], body.as_str()), (&length, ""));
        let tag = headers["etag"].to_str().unwrap();
        let again = dir.send("GET", &url, &[("if-none-match", tag)], "").await;
        assert_eq!(again.0, 304);
    }
    assert_eq!(dir.get("/iso/broken.chd.iso").await.0, 500);
}
