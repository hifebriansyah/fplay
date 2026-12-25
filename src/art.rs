//! The cover, a picture and a description of each game, in `art/<system>/`.
//!
//! What is missing is downloaded the first time a browser asks for it, so a new game
//! needs nothing but its disc. Pictures come from libretro-thumbnails, whose names are in
//! `names/`, and descriptions from Wikipedia. curl does the downloading: it is there
//! already, and a TLS library would only be needed for this.

use crate::{internal, url_path};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

const PICTURES: &str = "https://raw.githubusercontent.com/libretro-thumbnails";
const GRIDS: &str = "https://www.steamgriddb.com/api/v2";
const WIKIPEDIA: &str = "https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2\
    &generator=search&gsrlimit=8&prop=extracts&exintro=1&explaintext=1&exlimit=8";
/// A description is cut after the sentence that passes this many characters.
const ENOUGH: usize = 260;

/// For the names of files that are being downloaded.
static NUMBER: AtomicU32 = AtomicU32::new(0);

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Cover,
    Scene,
    About,
}

impl Kind {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "cover" => Some(Self::Cover),
            "scene" => Some(Self::Scene),
            "about" => Some(Self::About),
            _ => None,
        }
    }

    /// What SteamGridDB has of it: tall covers, and wide pictures called heroes.
    fn grid(self) -> Option<&'static str> {
        match self {
            Self::Cover => Some("poster"),
            Self::Scene => Some("hero"),
            Self::About => None,
        }
    }

    /// What to ask SteamGridDB for, the best first. Not every game has a hero; then a wide
    /// cover will do as a background, better one without the name on it.
    fn wanted(self) -> &'static [&'static str] {
        match self {
            Self::Cover => {
                &["grids/game/{id}?dimensions=600x900&styles=alternate,blurred,material"]
            }
            Self::Scene => &[
                "heroes/game/{id}?styles=alternate,blurred,material",
                "grids/game/{id}?dimensions=920x430&styles=no_logo",
                "grids/game/{id}?dimensions=920x430&styles=alternate,blurred,material",
            ],
            Self::About => &[],
        }
    }

    /// The file of a game, next to those of the other games.
    pub fn file(self, title: &str) -> String {
        match self {
            Self::Cover => format!("{title}.cover.png"),
            Self::Scene => format!("{title}.hero.png"),
            Self::About => format!("{title}.about.json"),
        }
    }
}

/// Your own picture, `<title>.cover.jpg` and the like. All discs can share one, without
/// the disc in its name.
pub fn own(dir: &Path, kind: Kind, title: &str) -> Option<PathBuf> {
    let kind = match kind {
        Kind::Cover => "cover",
        Kind::Scene => "scene",
        Kind::About => return None,
    };
    let disc = title.to_lowercase().rfind(" (dis");
    let all_discs = disc.and_then(|at| title.get(..at));
    // `<title>.cover.png` is the one that was downloaded, so it comes after these.
    ["jpg", "webp", "png"]
        .into_iter()
        .flat_map(|e| [Some(title).filter(|_| e != "png"), all_discs].map(|name| (name, e)))
        .filter_map(|(name, e)| Some(format!("{}.{kind}.{e}", name?)))
        .map(|name| dir.join(name))
        .find(|file| fs::metadata(file).is_ok_and(|m| m.len() > 0))
}

/// What came from SteamGridDB, in any of the formats it has.
pub fn grid(dir: &Path, kind: Kind, title: &str) -> Option<PathBuf> {
    let name = kind.grid()?;
    ["png", "jpg", "webp"]
        .map(|e| dir.join(format!("{title}.{name}.{e}")))
        .into_iter()
        .find(|file| file.exists())
}

/// The key for SteamGridDB, from `.env`. Read each time, so adding it needs no restart.
fn key(root: &Path) -> Option<String> {
    let env = fs::read_to_string(root.join(".env")).ok()?;
    let value = env
        .lines()
        .find_map(|line| line.trim().strip_prefix("STEAMGRIDDB_API_KEY="))?
        .trim_matches(['"', '\'', ' ']);
    // It becomes part of what curl reads, so nothing that means something there.
    let plain = !value.is_empty() && value.bytes().all(|b| b.is_ascii_alphanumeric());
    plain.then(|| value.to_owned())
}

#[derive(Deserialize)]
struct Grid<T> {
    data: Vec<T>,
}

#[derive(Deserialize)]
struct GridGame {
    id: u64,
    name: String,
    /// Seconds since 1970.
    release_date: Option<i64>,
}

#[derive(Deserialize)]
struct GridPicture {
    url: String,
    mime: String,
    #[serde(default)]
    language: String,
}

/// The game with this name. If there are several, one from the days of the console.
fn choose_game(system: &str, title: &str, games: Vec<GridGame>) -> Option<u64> {
    let wanted = words(title);
    let years = if system == "ps1" {
        1994..=2004
    } else {
        2004..=2014
    };
    games
        .into_iter()
        .filter(|g| words(&g.name) == wanted)
        .min_by_key(|g| {
            let year = g.release_date.map(|t| 1970 + t / 31_556_952);
            !year.is_some_and(|y| years.contains(&y))
        })
        .map(|g| g.id)
}

/// The first is the one people like best. In English if there is one.
fn choose_picture(pictures: Vec<GridPicture>) -> Option<(String, &'static str)> {
    pictures
        .into_iter()
        .filter_map(|p| {
            let format = match p.mime.as_str() {
                "image/png" => "png",
                "image/jpeg" => "jpg",
                "image/webp" => "webp",
                _ => return None,
            };
            let here = p.url.starts_with("https://") && p.url.contains(".steamgriddb.com/");
            here.then_some((p.language != "en", p.url, format))
        })
        .min_by_key(|(foreign, ..)| *foreign)
        .map(|(_, url, format)| (url, format))
}

/// Gets a tall cover or a background from SteamGridDB, if there is a key. An empty file
/// means it has none.
pub async fn fetch_grid(
    root: &Path,
    dir: &Path,
    system: &str,
    kind: Kind,
    title: &str,
) -> io::Result<()> {
    let Some(name) = kind.grid() else {
        return Ok(());
    };
    let Some(key) = key(root) else {
        return Ok(());
    };
    fs::create_dir_all(dir)?;
    let part = dir.join(format!(".{}.part", NUMBER.fetch_add(1, Ordering::Relaxed)));
    let done = async {
        let search = url_path(Path::new(&words_as_written(title))).replace('/', "%2F");
        let url = format!("{GRIDS}/search/autocomplete/{search}");
        let games: Grid<GridGame> = ask(&url, &key, &part).await?;
        let mut found = None;
        if let Some(id) = choose_game(system, title, games.data) {
            for what in kind.wanted() {
                let what = what.replace("{id}", &id.to_string());
                let url = format!("{GRIDS}/{what}&types=static&nsfw=false&humor=false");
                let pictures: Grid<GridPicture> = ask(&url, &key, &part).await?;
                found = choose_picture(pictures.data);
                if found.is_some() {
                    break;
                }
            }
        }
        let Some((url, format)) = found else {
            fs::write(&part, "")?;
            return Ok("png");
        };
        // The picture itself is for everyone: the key stays out of it.
        match curl(&url, None, &part).await? {
            200 if fs::metadata(&part)?.len() > 0 => Ok(format),
            status => Err(io::Error::other(format!("{url}: {status}"))),
        }
    }
    .await;
    let done = done.and_then(|e| fs::rename(&part, dir.join(format!("{title}.{name}.{e}"))));
    if done.is_err() {
        let _ = fs::remove_file(&part);
    }
    done
}

async fn ask<T: DeserializeOwned>(url: &str, key: &str, part: &Path) -> io::Result<T> {
    match curl(url, Some(key), part).await? {
        200 => Ok(serde_json::from_slice(&fs::read(part)?)?),
        status => Err(io::Error::other(format!("{url}: {status}"))),
    }
}

/// The words of a name without what is in brackets. File names write `:` and `&` in
/// several ways and move "The" to the end, so those do not count.
fn words(name: &str) -> Vec<String> {
    let mut depth = 0;
    let plain: String = name
        .chars()
        .map(|c| match c {
            '(' | '[' => {
                depth += 1;
                ' '
            }
            ')' | ']' => {
                depth -= 1;
                ' '
            }
            '\'' | '’' | '.' => '\0', // Baldur's, Baldurs
            _ if depth > 0 => ' ',
            c => c,
        })
        .filter(|c| *c != '\0')
        .collect::<String>()
        .to_lowercase();
    plain
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !matches!(*w, "" | "the" | "a" | "an" | "and"))
        .map(str::to_owned)
        .collect()
}

/// What is in brackets: the region, the disc, the version.
fn tags(name: &str) -> Vec<String> {
    name.split(['(', '['])
        .skip(1)
        .filter_map(|part| part.split([')', ']']).next())
        .flat_map(|part| part.split(','))
        .map(|tag| tag.trim().to_lowercase())
        .collect()
}

/// The name in `names` for the same game: the same region and disc if the title says
/// them, else the American one.
fn find<'a>(title: &str, names: &'a str) -> Option<&'a str> {
    let (wanted, wanted_tags) = (words(title), tags(title));
    if wanted.is_empty() {
        return None;
    }
    let start = wanted[0].as_str();
    names
        .lines()
        // Most names are left out by this, without splitting them up.
        .filter(|name| name.to_lowercase().replace(['\'', '.'], "").contains(start))
        .filter(|name| words(name) == wanted)
        .min_by_key(|name| {
            let tags = tags(name);
            let missing = wanted_tags.iter().filter(|t| !tags.contains(t)).count();
            let region = ["usa", "world", "europe", "japan"]
                .iter()
                .position(|r| tags.iter().any(|t| t == r))
                .unwrap_or(9);
            let extra = tags.iter().filter(|t| !wanted_tags.contains(t)).count();
            (missing, region, extra, *name)
        })
}

fn names(system: &str) -> (&'static str, &'static str) {
    match system {
        "ps1" => ("Sony_-_PlayStation", include_str!("../names/ps1.txt")),
        _ => (
            "Sony_-_PlayStation_Portable",
            include_str!("../names/psp.txt"),
        ),
    }
}

/// Downloads to `file`. Returns the HTTP status. The key goes in through stdin, as other
/// programs can see the arguments.
async fn curl(url: &str, key: Option<&str>, file: &Path) -> io::Result<u16> {
    let mut curl = Command::new("curl")
        .args(["-sS", "--max-time", "20", "--max-filesize", "10M"])
        .args(["-A", "fplay", "-w", "%{http_code}", "-o"])
        .arg(file)
        .arg(url)
        .args(["--config", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    if let Some(mut stdin) = curl.stdin.take() {
        let key = key.map(|key| format!("header = \"Authorization: Bearer {key}\"\n"));
        stdin.write_all(key.unwrap_or_default().as_bytes()).await?;
    }
    let out = curl.wait_with_output().await?;
    if !out.status.success() {
        let error = String::from_utf8_lossy(&out.stderr);
        return Err(io::Error::other(error.trim().to_owned()));
    }
    let status = String::from_utf8_lossy(&out.stdout);
    status.trim().parse().map_err(io::Error::other)
}

#[derive(Serialize)]
struct About {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

/// What fplay itself tells about a game.
pub fn story(title: &str) -> Option<String> {
    let stories: BTreeMap<String, String> =
        serde_json::from_str(include_str!("../names/stories.json")).ok()?;
    let wanted = words(title);
    let (_, text) = stories
        .into_iter()
        .find(|(name, _)| words(name) == wanted)?;
    serde_json::to_string(&About { text, url: None }).ok()
}

#[derive(Deserialize)]
struct Found {
    query: Option<Query>,
    error: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Query {
    pages: Vec<Page>,
}

#[derive(Deserialize)]
struct Page {
    title: String,
    index: i64,
    #[serde(default)]
    extract: String,
}

/// Whether a sentence tells the story, and not who made the game and when it came out.
fn tells(sentence: &str) -> bool {
    let sentence = sentence.to_lowercase();
    [
        "the story",
        "the plot",
        "takes place",
        "follows",
        "set in",
        "is set",
        "player controls",
        "players control",
        "protagonist",
        "assume the role",
        "takes the role",
        "in which",
        "quest",
    ]
    .iter()
    .any(|words| sentence.contains(words))
        && ![
            "was released",
            "were released",
            "sold",
            "sales",
            "scenario",
            "critic",
            "review",
            "remake",
        ]
        .iter()
        .any(|words| sentence.contains(words))
}

/// The sentences of a text. A full stop in a name (`Dr. Light`) ends none.
fn sentences(text: &str) -> Vec<&str> {
    let mut all = Vec::new();
    let mut from = 0;
    for (at, _) in text.match_indices(". ") {
        let word = text[from..at].rsplit(' ').next().unwrap_or("");
        let short = [
            "Dr", "Mr", "Mrs", "Ms", "St", "Jr", "vs", "No", "Inc", "Ltd", "Co",
        ];
        if word.chars().count() > 1 && !short.contains(&word) {
            all.push(&text[from..=at]);
            from = at + 2;
        }
    }
    all.push(&text[from..]);
    all
}

/// The part that tells the story if there is one, else the beginning. Without brackets
/// that hold the Japanese name or nothing.
fn shorten(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(open) = rest.find('(') {
        let Some(close) = rest[open..].find(')').map(|at| open + at + 1) else {
            break;
        };
        let inside = &rest[open + 1..close - 1];
        let foreign = |c: char| ('\u{3000}'..'\u{a000}').contains(&c);
        if inside.trim().is_empty() || inside.contains(foreign) {
            out += rest[..open].trim_end();
        } else {
            out += &rest[..close];
        }
        rest = &rest[close..];
    }
    out += rest;
    let text = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let all = sentences(&text);
    let start = all.iter().position(|s| tells(s)).unwrap_or(0);
    let mut short = String::new();
    for (i, sentence) in all[start..].iter().enumerate() {
        let on_topic = start == 0 || i == 0 || tells(sentence);
        if short.len() >= ENOUGH || (!on_topic && short.len() >= ENOUGH / 2) {
            break;
        }
        if i > 0 {
            short.push(' ');
        }
        short += sentence;
    }
    short
}

/// The page about this very game: not a sequel, nor the series if there is a choice.
fn choose(title: &str, mut pages: Vec<Page>) -> Option<About> {
    let wanted = words(title);
    pages.retain(|p| words(&p.title) == wanted && p.extract.contains("game"));
    let series = |p: &Page| {
        let start: String = p.extract.chars().take(250).collect();
        start.contains("series of") || start.contains("franchise")
    };
    let page = pages.into_iter().min_by_key(|p| (series(p), p.index))?;
    Some(About {
        text: shorten(&page.extract),
        url: Some(format!(
            "https://en.wikipedia.org/wiki/{}",
            url_path(Path::new(&page.title.replace(' ', "_")))
        )),
    })
}

/// Gets one file of a game. An empty file means there is none, so it is not asked for
/// again. Without a connection nothing is written, and the next visit tries again.
pub async fn fetch(system: &str, kind: Kind, title: &str, file: &Path) -> io::Result<()> {
    let url = if kind == Kind::About {
        let name = words_as_written(title);
        let console = if system == "ps1" {
            "PlayStation"
        } else {
            "PSP"
        };
        let search = url_path(Path::new(&format!("{name} {console} video game")));
        format!("{WIKIPEDIA}&gsrsearch={}", search.replace('&', "%26"))
    } else {
        let (repo, names) = names(system);
        let Some(name) = find(title, names) else {
            return Ok(()); // the next version may know it
        };
        let name = url_path(Path::new(name));
        format!("{PICTURES}/{repo}/master/Named_Boxarts/{name}.png")
    };
    let dir = file.parent().unwrap_or(Path::new(""));
    fs::create_dir_all(dir)?;
    // Two browsers may ask at the same time: each has its own part, and the last one stays.
    let part = dir.join(format!(".{}.part", NUMBER.fetch_add(1, Ordering::Relaxed)));
    // Wikipedia's search is sometimes too busy for a moment.
    let mut tries = if kind == Kind::About { 3 } else { 1 };
    let done = loop {
        let done = match curl(&url, None, &part).await {
            Ok(200) => keep(kind, title, &part),
            Ok(404) => fs::write(&part, ""),
            Ok(status) => Err(io::Error::other(format!("{url}: {status}"))),
            Err(error) => Err(error),
        };
        tries -= 1;
        if done.is_ok() || tries == 0 {
            break done;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    };
    let done = done.and_then(|()| fs::rename(&part, file));
    if done.is_err() {
        let _ = fs::remove_file(&part);
    }
    done
}

/// The title without what is in brackets, for a search.
fn words_as_written(title: &str) -> String {
    title
        .split(['(', '['])
        .next()
        .unwrap_or(title)
        .trim()
        .to_owned()
}

/// Checks what was downloaded, and makes a description of a search.
fn keep(kind: Kind, title: &str, part: &Path) -> io::Result<()> {
    let data = fs::read(part)?;
    if kind != Kind::About {
        return if data.starts_with(b"\x89PNG") {
            Ok(())
        } else {
            Err(io::Error::other("not a picture"))
        };
    }
    let found: Found = serde_json::from_slice(&data)?;
    if let Some(error) = found.error {
        return Err(io::Error::other(error.to_string()));
    }
    let about = choose(title, found.query.map_or(Vec::new(), |q| q.pages));
    fs::write(
        part,
        about.map_or(Ok(Vec::new()), |a| serde_json::to_vec(&a))?,
    )
}

/// Only worth a line in the log: the page does without.
pub fn report(error: io::Error) {
    let _ = internal(error);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_cover_of_a_game() {
        let ps1 = |title| find(title, names("ps1").1).unwrap_or("none");
        for (title, name) in [
            ("Grandia (Disc 1)", "Grandia (USA) (Disc 1)"),
            ("Grandia (Disc 2)", "Grandia (USA) (Disc 2)"),
            ("Grandia (Japan) (Disc 1)", "Grandia (Japan) (Disc 1)"),
            (
                "Castlevania - Symphony of the Night",
                "Castlevania - Symphony of the Night (USA)",
            ),
            (
                "Castlevania Symphony of The Night",
                "Castlevania - Symphony of the Night (USA)",
            ),
            (
                "The Legend of Dragoon (Disc 3)",
                "Legend of Dragoon, The (USA, Canada) (Disc 3)",
            ),
            (
                "Final Fantasy VII (Disc 1)",
                "Final Fantasy VII (USA) (Disc 1)",
            ),
            ("Tony Hawks Pro Skater 2", "Tony Hawk's Pro Skater 2 (USA)"),
            ("My Own Game", "none"),
            ("(Disc 1)", "none"),
        ] {
            assert_eq!(ps1(title), name, "{title}");
        }
        assert_eq!(
            find("Crisis Core - Final Fantasy VII", names("psp").1),
            Some("Crisis Core - Final Fantasy VII (USA)")
        );
    }

    #[test]
    fn chooses_a_poster_of_the_right_game() {
        let games = r#"{"success":true,"data":[
            {"id":1,"name":"Grandia II","release_date":965260800,"types":[],"verified":true},
            {"id":2,"name":"Grandia","release_date":1571097600},
            {"id":3,"name":"Grandia","release_date":882403200},
            {"id":4,"name":"Grandia","release_date":null}]}"#;
        let games: Grid<GridGame> = serde_json::from_str(games).unwrap();
        assert_eq!(choose_game("ps1", "Grandia (Disc 1)", games.data), Some(3));
        let pictures = r#"{"data":[
            {"url":"https://cdn2.steamgriddb.com/a.webp","mime":"image/webp","language":"ja"},
            {"url":"https://example.com/b.png","mime":"image/png","language":"en"},
            {"url":"https://cdn2.steamgriddb.com/c.png","mime":"image/png","language":"en"}]}"#;
        let pictures: Grid<GridPicture> = serde_json::from_str(pictures).unwrap();
        let (url, format) = choose_picture(pictures.data).unwrap();
        assert_eq!(
            (url.as_str(), format),
            ("https://cdn2.steamgriddb.com/c.png", "png")
        );
        assert_eq!(choose_picture(Vec::new()), None);
    }

    #[test]
    fn describes_the_game_and_not_its_series() {
        let page = |index, title: &str, extract: &str| Page {
            title: title.into(),
            index,
            extract: extract.into(),
        };
        let pages = vec![
            page(1, "Grandia II", "Grandia II is a game."),
            page(
                2,
                "Grandia",
                "Grandia (グランディア, Gurandia) is a series of games.",
            ),
            page(
                3,
                "Grandia (video game)",
                "Grandia () is a game (1997).\nIt is long.",
            ),
        ];
        let about = choose("Grandia (Disc 1)", pages).unwrap();
        assert_eq!(about.text, "Grandia is a game (1997). It is long.");
        assert!(about.url.unwrap().ends_with("/Grandia_(video_game)"));
        assert!(choose("Grandia", vec![page(1, "Lunar", "A game.")]).is_none());
        let long = format!("{}. Second one here. Third.", "x".repeat(ENOUGH));
        assert_eq!(shorten(&long).len(), ENOUGH + 1);
        let text = "Tale is a 1997 game by Someone. It was released twice. The story follows \
                    Dr. Light, who lost a cat. He finds two. It sold a million copies.";
        assert!(shorten(text).starts_with("The story follows Dr. Light, who lost a cat. He"));
        assert!(story("Grandia (USA) (Disc 2)").unwrap().contains("Justin"));
        assert!(story("Grandia II").is_none());
    }
}
