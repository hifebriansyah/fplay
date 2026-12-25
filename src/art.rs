//! The cover, a picture and a description of each game, in `art/<system>/`.
//!
//! What is missing is downloaded the first time a browser asks for it, so a new game
//! needs nothing but its disc. Pictures come from libretro-thumbnails, whose names are in
//! `names/`, and descriptions from Wikipedia. curl does the downloading: it is there
//! already, and a TLS library would only be needed for this.

use crate::{internal, url_path};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::Path,
    process::Stdio,
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};
use tokio::process::Command;

const PICTURES: &str = "https://raw.githubusercontent.com/libretro-thumbnails";
const WIKIPEDIA: &str = "https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2\
    &generator=search&gsrlimit=8&prop=extracts&exintro=1&explaintext=1&exlimit=8";
/// A description is cut after the sentence that passes this many characters.
const ENOUGH: usize = 260;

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

    /// The file of a game, next to those of the other games.
    pub fn file(self, title: &str) -> String {
        match self {
            Self::Cover => format!("{title}.cover.png"),
            Self::Scene => format!("{title}.scene.png"),
            Self::About => format!("{title}.about.json"),
        }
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

/// Downloads to `file`. Returns the HTTP status.
async fn curl(url: &str, file: &Path) -> io::Result<u16> {
    let out = Command::new("curl")
        .args(["-sS", "--max-time", "20", "--max-filesize", "10M"])
        .args(["-A", "fplay", "-w", "%{http_code}", "-o"])
        .arg(file)
        .arg(url)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output()
        .await?;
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
    url: String,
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

/// Without brackets that hold the Japanese name or nothing, and only the first sentences.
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
    let end = text
        .match_indices(". ")
        .map(|(at, _)| at + 1)
        .find(|at| *at >= ENOUGH);
    text[..end.unwrap_or(text.len())].to_owned()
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
        url: format!(
            "https://en.wikipedia.org/wiki/{}",
            url_path(Path::new(&page.title.replace(' ', "_")))
        ),
    })
}

/// Gets one file of a game. An empty file means there is none, so it is not asked for
/// again. Without a connection nothing is written, and the next visit tries again.
pub async fn fetch(system: &str, kind: Kind, title: &str, file: &Path) -> io::Result<()> {
    static NUMBER: AtomicU32 = AtomicU32::new(0);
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
        let folder = if kind == Kind::Cover {
            "Named_Boxarts"
        } else {
            "Named_Snaps"
        };
        let name = url_path(Path::new(name));
        format!("{PICTURES}/{repo}/master/{folder}/{name}.png")
    };
    let dir = file.parent().unwrap_or(Path::new(""));
    fs::create_dir_all(dir)?;
    // Two browsers may ask at the same time: each has its own part, and the last one stays.
    let part = dir.join(format!(".{}.part", NUMBER.fetch_add(1, Ordering::Relaxed)));
    // Wikipedia's search is sometimes too busy for a moment.
    let mut tries = if kind == Kind::About { 3 } else { 1 };
    let done = loop {
        let done = match curl(&url, &part).await {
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
        assert!(about.url.ends_with("/Grandia_(video_game)"));
        assert!(choose("Grandia", vec![page(1, "Lunar", "A game.")]).is_none());
        let long = format!("{}. Second. Third.", "x".repeat(ENOUGH));
        assert_eq!(shorten(&long).len(), ENOUGH + 1);
    }
}
