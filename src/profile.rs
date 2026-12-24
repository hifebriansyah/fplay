//! What was played, for how long, and the achievements, in `saves/profile.json`.
//!
//! Browsers only send what is new since the last time, so two that play at once add
//! up and never replace each other's part.

use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::Path,
};

const DAY: u64 = 24 * 60 * 60;
/// "The past two weeks" on the profile page.
const DAYS: u64 = 14;
/// A browser reports far more often than this.
const MOST_SECONDS: u64 = 60 * 60;

#[derive(Default, Serialize, Deserialize)]
pub struct Profile {
    /// By `ps1/Name`, where all discs of a game have one name, as with memory cards.
    pub games: BTreeMap<String, Game>,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Game {
    /// The disc that was played last, as in the list of games.
    pub path: String,
    pub seconds: u64,
    pub first: u64,
    pub last: u64,
    /// Seconds per day (since 1970) of the past two weeks.
    pub days: BTreeMap<u64, u64>,
    /// Battles won, in games where that can be seen.
    pub wins: u64,
    /// When each achievement was unlocked, in seconds since 1970.
    pub unlocked: BTreeMap<String, u64>,
}

/// What a browser sends.
#[derive(Deserialize)]
pub struct Played {
    pub system: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub seconds: u64,
    #[serde(default)]
    pub wins: u64,
    #[serde(default)]
    pub unlocked: BTreeSet<String>,
}

impl Played {
    pub fn is_valid(&self) -> bool {
        let text = |s: &str| !s.is_empty() && s.len() <= 500 && !s.contains(char::is_control);
        let id = |s: &String| {
            (1..=60).contains(&s.len())
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        };
        matches!(self.system.as_str(), "ps1" | "psp")
            && text(&self.name)
            && text(&self.path)
            && self.seconds <= MOST_SECONDS
            && self.wins <= 1000
            && self.unlocked.len() <= 200
            && self.unlocked.iter().all(id)
    }
}

impl Profile {
    /// No file yet is an empty profile. A broken one is an error, so it is not replaced.
    pub fn read(file: &Path) -> io::Result<Self> {
        match fs::read(file) {
            Ok(data) => Ok(serde_json::from_slice(&data)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    pub fn write(&self, file: &Path) -> io::Result<()> {
        let part = file.with_file_name(".profile.json.part");
        let out = fs::File::create(&part)?;
        serde_json::to_writer(&out, self)?;
        out.sync_all()?;
        fs::rename(part, file)
    }

    pub fn add(&mut self, played: Played, now: u64) -> Game {
        let game = self
            .games
            .entry(format!("{}/{}", played.system, played.name))
            .or_default();
        game.path = played.path;
        game.seconds += played.seconds;
        game.wins += played.wins;
        if game.first == 0 {
            game.first = now;
        }
        game.last = now;
        let today = now / DAY;
        *game.days.entry(today).or_default() += played.seconds;
        game.days.retain(|day, _| day + DAYS > today);
        for id in played.unlocked {
            game.unlocked.entry(id).or_insert(now);
        }
        game.clone()
    }
}
