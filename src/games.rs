//! Finds the games in roms/ps1 and roms/psp, and writes the cue sheets that PS1
//! disc images need.

use crate::{etag, url_path};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

const MAX_DEPTH: usize = 4;

#[derive(Serialize)]
pub struct Track {
    pub name: String,
    pub url: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct Game {
    pub system: &'static str,
    /// Path below roms/<system>, which identifies the game.
    pub path: String,
    pub title: String,
    pub format: String,
    pub size: u64,
    /// What EmulatorJS loads: the image itself, or a cue sheet.
    pub url: String,
    /// The images the cue sheet refers to.
    pub tracks: Vec<Track>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

fn extension(path: &Path) -> String {
    path.extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

fn walk(dir: &Path, depth: usize, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        // Follows symlinks, so images can be kept on another disk.
        if path.is_dir() {
            if depth > 1 {
                walk(&path, depth - 1, files);
            }
        } else {
            files.push(path);
        }
    }
}

/// The file name in a cue sheet's `FILE "name" BINARY` line.
fn cue_file(line: &str) -> Option<&str> {
    let line = line.trim();
    let rest = line
        .get(..5)
        .filter(|k| k.eq_ignore_ascii_case("FILE "))
        .and(line.get(5..))?
        .trim();
    let name = match rest.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next()?,
        None => rest.rsplit_once(' ').map_or(rest, |(name, _)| name),
    };
    name.rsplit(['/', '\\']).next()
}

struct Cue {
    text: String,
    tracks: Vec<PathBuf>,
    missing: Option<String>,
}

/// Reads a cue sheet and renames its images to track01.bin, track02.bin and so
/// on: the page stores them under those names, whatever they are called on disk.
fn read_cue(path: &Path) -> io::Result<Cue> {
    let source = String::from_utf8_lossy(&fs::read(path)?).into_owned();
    let dir = path.parent().unwrap_or(Path::new(""));
    let siblings: Vec<PathBuf> = fs::read_dir(dir)?.flatten().map(|e| e.path()).collect();
    let mut cue = Cue {
        text: String::new(),
        tracks: Vec::new(),
        missing: None,
    };
    for line in source.trim_start_matches('\u{feff}').lines() {
        let Some(name) = cue_file(line) else {
            cue.text += line;
            cue.text += "\r\n";
            continue;
        };
        let found = siblings.iter().find(|p| {
            p.file_name()
                .is_some_and(|f| f.to_string_lossy().to_lowercase() == name.to_lowercase())
        });
        match found {
            Some(file) => cue.tracks.push(file.clone()),
            None => {
                cue.missing.get_or_insert_with(|| name.to_owned());
                cue.tracks.push(dir.join(name));
            }
        }
        cue.text += &format!("FILE \"track{:02}.bin\" BINARY\r\n", cue.tracks.len());
    }
    Ok(cue)
}

/// The track mode of an image with raw 2352-byte sectors. None if it has plain
/// 2048-byte ones: the core opens those itself, but not through a cue sheet.
fn raw_mode(image: &Path) -> io::Result<Option<&'static str>> {
    let mut head = [0; 16];
    File::open(image)?.read_exact(&mut head)?;
    let raw = head[0] == 0 && head[1..11].iter().all(|b| *b == 0xff) && head[11] == 0;
    Ok(raw.then_some(if head[15] == 1 {
        "MODE1/2352"
    } else {
        "MODE2/2352"
    }))
}

/// A cue sheet for a single raw image that came without one.
fn make_cue(image: &Path) -> io::Result<String> {
    let mode = raw_mode(image)?.ok_or(io::ErrorKind::InvalidData)?;
    Ok(format!(
        "FILE \"track01.bin\" BINARY\r\n  TRACK 01 {mode}\r\n    INDEX 01 00:00:00\r\n"
    ))
}

/// The cue sheet for a .cue file or a single image.
pub fn cue_text(path: &Path) -> io::Result<String> {
    if extension(path) == "cue" {
        Ok(read_cue(path)?.text)
    } else {
        make_cue(path)
    }
}

fn track(root: &Path, system: &str, number: usize, path: &Path) -> Track {
    let meta = fs::metadata(path).ok();
    Track {
        name: format!("track{number:02}.bin"),
        url: disc_url(root, system, path),
        size: meta.map_or(0, |m| m.len()),
    }
}

/// The version in the URL changes with the file, so browsers can keep it forever.
fn disc_url(root: &Path, system: &str, path: &Path) -> String {
    let version = fs::metadata(path).map(|m| etag(&m)).unwrap_or_default();
    let relative = path.strip_prefix(root).unwrap_or(path);
    format!(
        "/disc/{system}/{}?v={}",
        url_path(relative),
        version.trim_matches('"')
    )
}

fn game(root: &Path, system: &'static str, path: &Path) -> Option<Game> {
    let format = extension(path);
    let relative = path.strip_prefix(root).ok()?;
    let mut game = Game {
        system,
        path: relative.to_string_lossy().into_owned(),
        title: path.file_stem()?.to_string_lossy().replace('_', " "),
        size: fs::metadata(path).ok()?.len(),
        url: disc_url(root, system, path),
        tracks: Vec::new(),
        problem: None,
        format,
    };
    if system == "psp" && game.format == "chd" {
        game.url = format!("/iso/{}.iso", url_path(relative));
    }
    let needs_cue = match game.format.as_str() {
        "cue" => true,
        "bin" | "img" | "iso" => matches!(raw_mode(path), Ok(Some(_))),
        _ => false,
    };
    if system == "ps1" && needs_cue {
        game.url = format!("/cue/{}.cue", url_path(relative));
        let files = if game.format == "cue" {
            let cue = read_cue(path).ok()?;
            game.problem = cue.missing.map(|name| format!("Missing file: {name}"));
            cue.tracks
        } else {
            vec![path.to_owned()]
        };
        for (i, file) in files.iter().enumerate() {
            game.tracks.push(track(root, system, i + 1, file));
        }
        game.size = game.tracks.iter().map(|t| t.size).sum();
    }
    Some(game)
}

pub fn list(roms: &Path) -> Vec<Game> {
    let mut games = Vec::new();
    for (system, formats) in [
        ("ps1", &["cue", "chd", "bin", "img", "iso", "pbp"][..]),
        ("psp", &["iso", "cso", "chd", "pbp"][..]),
    ] {
        let root = roms.join(system);
        let mut files = Vec::new();
        walk(&root, MAX_DEPTH, &mut files);
        // Tracks of a cue sheet are not games of their own.
        let tracks: HashSet<PathBuf> = files
            .iter()
            .filter(|p| system == "ps1" && extension(p) == "cue")
            .filter_map(|p| read_cue(p).ok())
            .flat_map(|cue| cue.tracks)
            .collect();
        games.extend(
            files
                .iter()
                .filter(|p| formats.contains(&extension(p).as_str()) && !tracks.contains(*p))
                .filter_map(|p| game(&root, system, p)),
        );
    }
    games.sort_by_cached_key(|g| (g.system, g.title.to_lowercase()));
    games
}
