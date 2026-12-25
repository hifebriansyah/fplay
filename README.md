# fplay

Play PS1 and PSP games in the browser, served from mf-asus. The emulators
([EmulatorJS](https://emulatorjs.org) 4.2.3) run in the browser. The server is a
small Rust program that only hands out files and keeps saves.

There is no login. Keep it on a trusted network.

## Open it

- **PS1:** <http://mf-asus.local:3003>, from any device on the network.
- **PSP and PS1:** <https://mf.situs.id:3443>, from any device on the network, in Chrome,
  Edge or Firefox. The PSP emulator needs `SharedArrayBuffer`, which browsers only allow
  on HTTPS or localhost.

The browser counts the two as different sites, but both use the saves on the server.

### HTTPS

`mf.situs.id` is a DNS record on Cloudflare (DNS only, not proxied) with mf-asus's address
at home, `192.168.0.42`. Nothing is open to the internet. The router has to keep giving
mf-asus that address. Looking up the name needs internet; without it, use a tunnel for PSP
games: `ssh -N -L 3013:localhost:3003 mf@mf-asus.local`, then <http://localhost:3013>.

[Caddy](https://caddyserver.com) answers on mf-asus and passes everything on: port 3443 to
fplay, 3442 to fanime. It gets the certificate from Let's Encrypt and renews it by itself,
proving through Cloudflare's DNS that the domain is ours. It has to keep running, and takes
about 55 MB of RAM. `caddy/` has copies of its two files. To set it up again:

1. Download Caddy with the plugin `github.com/caddy-dns/cloudflare` from
   <https://caddyserver.com/download> to `~/caddy/caddy`, and put `caddy/Caddyfile` next to it.
2. Put `CLOUDFLARE_DNS_TOKEN=...` in `~/caddy/.env`: a token that can edit the DNS of
   `situs.id`. Only you should be able to read the file (`chmod 600`).
3. Copy `caddy/caddy.service` to `~/.config/systemd/user/`, then
   `systemctl --user daemon-reload && systemctl --user enable --now caddy`.

If something is wrong: `journalctl --user -u caddy -n 30`.

## Choose a game

There is one page, like SteamOS: a row of covers, and below it the game you are on, with
its description, play time and achievements. The game played last is in front.

| | Keyboard | Controller | Mouse, touch |
|---|---|---|---|
| Browse | ← → | D-pad or left stick | Move over a cover, or swipe |
| Play | Enter or X | Cross or Start | Click the cover |
| Achievements | ↓ | ↓ | Move over one, or tap it |
| Search | / | | The search field |
| Sounds on or off | M | | The speaker button |

- The game starts right away, without another button.
- Browsers only allow sound after a click or a key. After choosing a game with a controller
  alone, it plays without sound until you click or press a key once. A line at the top says so.
- A soft tick is heard when another game or achievement gets the focus, also with the mouse.
  It is made in `sfx.js`, without a sound file, and starts after the first click or key too.

### Covers and descriptions

They come by themselves. The first time the page shows a new game, the server downloads a tall
cover and a wide background (a hero, else a 920×430 cover) from
[SteamGridDB](https://www.steamgriddb.com), and what the
game's page on Wikipedia (CC BY-SA 4.0) says about the story. They stay in `art/`,
so this needs internet only once per game. Commit them there when you like: then mf-asus gets
the same ones with the next deploy.

SteamGridDB needs a free key: sign in there, make one under Preferences, API, and put it in
`.env`, next to this file. `.env.example` has the name. Git ignores `.env`, so it has to be
copied to `~/fplay/.env` on mf-asus. No restart is needed.

Without a key, or for a game SteamGridDB does not have, the cover comes from
[libretro-thumbnails](https://github.com/libretro-thumbnails), and the background is that
cover, blurred.

- The game is found by its file name. `names/` has the names of all 10,000 libretro covers.
  Upper and lower case, `The`, punctuation and `(Disc 1)` do not matter. Without a region in
  the name, such as `(Europe)`, the American cover is used.
- The page cuts the black bar with the name of the console off libretro's covers: on the
  left of American PS1 covers, at the bottom of European ones, at the top of PSP ones.
  Covers without a bar stay whole.
- **A nicer picture**, such as a tall poster: save it as `art/ps1/<name>.cover.jpg` (or
  `.webp`), and `.scene.jpg` for the background. It goes before the downloaded one. Without
  `(Disc 1)` in the name it counts for all discs. Grandia, Thousand Arms and Symphony of
  the Night have one like this. Commit them, so mf-asus gets them too.
- **A better description**: add it to `names/stories.json`, which goes before Wikipedia.
- No cover? Then the card shows the name. Rename the file, or use your own picture.
- A wrong or old one: delete the file in `art/`, and it is downloaded again.
- `./names.sh` updates the names, for games that were added there later.

## Add games

Everything goes in `~/fplay` on mf-asus. Reload the page to see new games, with their covers.

| Folder | Files |
|---|---|
| `roms/ps1/` | `.chd`, `.cue` with its `.bin` files, a lone `.bin`, `.iso` |
| `roms/psp/` | `.iso`, `.cso`, `.chd` |
| `bios/` | PS1 BIOS, for example `scph5501.bin` |

```sh
scp "Game.chd" mf@mf-asus.local:fplay/roms/ps1/
```

Subfolders are fine. A PS1 `.bin` that is part of a `.cue` is not listed on its own.
If you rename a `.bin`, change its name in the `.cue` too: the list shows which
file a `.cue` is missing.

**BIOS:** use your own dump, named as usual: `scph1001.bin` or `scph5501.bin`
(US), `scph5502.bin` (Europe), `scph5500.bin` (Japan). The emulator picks one by
the region of the game. Without any, a built-in replacement is used and some games
do not start. The PSP needs no BIOS.

**PS1 emulators:** `pcsx_rearmed` is the default. `mednafen_psx_hw` is more exact
but slower, and can be chosen in the settings menu during a game. It needs a BIOS
named `scph5500.bin`, `scph5501.bin` or `scph5502.bin`, matching the game's region.

**Games on several discs:** each disc is its own entry. If the names differ only
in `(Disc 1)`, `(Disc 2)`, they share a memory card. Save, go back, and start the
next disc.

## Controller

A PlayStation or Xbox controller works in the browser: press any button on it once.
On the Mac, [DS4Mac](https://github.com/hifebriansyah/ds4mac) can run next to it if
its **fplay** profile is chosen. Its other profiles press keys that mean something
else here.

## Start before the download is done

A PS1 game starts after the first few MB. The rest downloads while you play, from the
place the game is reading. The ring under the filter button shows how much is there
and the speed, and goes away when everything is there. A yellow ring means the server
does not answer. When the game needs a part that is missing, it freezes until that
part is there: 0.1 to 0.3 s over Wi-Fi, at most 5 s when the server is gone.

The browser keeps the last three PS1 games, also half downloaded ones, so the next
start continues there. The code is in `disc.js`. PSP games still download completely
before they start.

## Smooth or sharp picture

The round button at the top right of the player goes through three looks. The choice
counts for every game in that browser.

- **Smooth** (sparkles), on at first: rounds the stair-steps on edges (SABR). Its edges
  are soft, more so on a large screen.
- **Sharp HD** (HD): rounds them too, but an edge is only one pixel of the screen wide,
  and shades of nearly the same colour flow into each other. The code is in `filters.js`.
- **Original pixels**

For another look, choose a shader in the settings menu: the button then has that one in
the place of Smooth.

Both filters work on the finished picture, so they add no detail. Drawing PS1 games in
a higher resolution needs `mednafen_psx_hw` and its BIOS. Raising the PSP's internal
resolution made no visible difference in our test, and froze the game when changed
while playing.

## Mods

Games fplay has mods for get a second round button, **Mods**, which opens a window with
a switch for each. The game waits while it is open. The choices are kept per game in that
browser, the shape of the picture for all games together.

| | Thousand Arms | Grandia |
|---|---|---|
| Widescreen: Full, 16:9 or 4:3 | yes | yes |
| HD textures | yes | yes |
| 60 pictures a second | yes | yes |
| Dungeon map | yes | |

**Dungeon map.** In towns, Thousand Arms has a map on Triangle, but not in dungeons. This one
shows every other room at the bottom left (on touch screens at the top left): where one can
walk, with a dot for you, and up is where the camera looks. It hides in talks, menus, battles
and on the world map. It draws the floor the game itself keeps in memory, so a room is
complete from the start; ways out are not marked. For the US version. See `roommap.js`.

### Widescreen

The shape of the picture:

- **Full**: fills the window, or the whole screen in full screen. On a Mac with a notch
  that is the part below it, which is all macOS gives a browser. Works for every shape
  from 4:3 to a little wider than 16:9; beyond that there are black bars.
- **16:9**
- **4:3**: what the PS1 showed, with the finer picture below. In Grandia a little wider,
  1.38:1, so nothing is cut off.

How it looks:

- 3D scenes show more on the left and the right. Nothing is stretched.
- Menus, text boxes and videos keep their 4:3 layout.
- 3D is drawn three times as fine as on a PS1. Smooth and Sharp HD also round the
  edges in characters, text and textures before they are drawn.
- Sharp HD draws four times as fine, as fine as those textures. At three times, every
  fourth of their pixels is left out, which makes the strokes of letters uneven. It
  needs about a fifth more computing power.
- The game makes 30 pictures a second. The player draws one more between every two,
  with everything halfway, for 60. The game runs at its own speed, and the picture is
  1/60 second later.

The disc is not changed, and saves work with and without it. How it works and how to
add a game: [cores/README.md](cores/README.md). Known: at the castle gate the sky is
a picture as wide as a PS1 screen, so there is plain blue beside it. In Grandia, battle
arenas, skies and some walls are paintings; where one ends, its edge is mirrored. Rooms
that are built only as wide as a PS1 screen end in black, as the game made them.

## Cheats

The Cheats button (the smiley) in the player's menu bar opens a list you can search, for
the US versions of:

| Game | Cheats |
|---|---|
| Castlevania: Symphony of the Night | 363 |
| Grandia | 300 |
| Thousand Arms | 360 |

- Cheats are off when a game starts. Tick what you want and close the window.
- They change the game's memory, so what they did is in your saves too. Save to a slot
  first. Some old codes can freeze a game or its story, so use a few at a time.
- Switching off a cheat stops it, but level 99 stays level 99. Only the game's own
  instructions, such as for walking through walls, are put back.
- In Thousand Arms, **Reset level to match EXP** puts a character's level back to what
  their EXP says, once, from the game's own tables. Level 99 only changes the number: HP and
  the other stats do not grow with it, and a reset does not add the growth that was missed.
- In Thousand Arms, **Go to the world map now** (under General) uses the game's own way out,
  so you stand in front of the town or cave you were in. It works once each time you tick it,
  and cannot be ticked in a battle or on the map. Save to a slot first: the story may not
  expect you to leave, for example in the middle of a scene.
- **Type a code** opens the emulator's own menu, for other GameShark codes. Codes with
  `??` are not in the lists, because they need a value you choose.

Not every code was tried. For each game some were tested, and the addresses were compared
with the game's memory. Four Symphony of the Night codes that did not fit this version
were left out.

The lists are in `cheats/`, as text. To add a game: make a list, name it in `LISTS` in
`cheats.js` and in `CHEATS` in `src/main.rs`. The codes come from the
[libretro database](https://github.com/libretro/libretro-database) (CC BY-SA 4.0), the
[DuckStation cheat database](https://github.com/duckstation/chtdb) and
[Almar's Guides](https://almarsguides.com).

## Play time and achievements

The page with the covers shows the time played (in all and in the past two weeks) and the
achievements of each game. Hidden ones, which tell something about the story, show what they
are when you press them.

Time counts while a game runs and its tab can be seen. Pausing or hiding the tab stops
it. All discs of a game count as one, and so do all browsers.

These games have achievements, for the US versions:

| Game | Achievements |
|---|---|
| Castlevania: Symphony of the Night | 40 |
| Grandia | 25 |
| Thousand Arms | 24 |

- Grandia follows its HD Remaster on Steam: 15 achievements have the same name there, with
  the share of Steam players who have them. "Besties" and "Spaced Out" have a slightly
  different condition. Steam's other 21 are left out, mostly boss fights and mini-games,
  because it is not known where the game keeps them. The other lists are made in the same way.
- One unlocks when it happens while you play. A save where it already happened does not
  unlock it, and neither does anything while a cheat is on.
- Without a connection an unlock stays in the browser, and is sent the next time the game
  runs.
- They need the `pcsx_rearmed` emulator, which is the default.

How it works: twice a second `progress.js` reads the game's memory inside the emulator,
which takes about 0.01 ms, and compares it with the conditions in `achievements.js`. The
server adds up what browsers send in `saves/profile.json`. The conditions were tried by
changing the memory, not by playing the games to the end, so some may not work as
described.

To add a game: write a set in `achievements.js` with the addresses, for example from its
cheats, and name it in `SETS`.

## Speed

VSync is on, which is smoothest, and on screens faster than 60 Hz the emulator skips the
refreshes it does not need. It goes off while the screen refreshes less than 60 times a
second, as when the browser saves battery, so games keep full speed. A choice in the
settings menu wins, and is remembered for that game.

## Make images smaller

The browser downloads the whole image and keeps it in RAM, so smaller images are
complete sooner and use less memory.
The loading screen shows the size, speed and time left.

PS1, `.cue` and `.bin` to `.chd`, with `chdman` (`sudo apt install mame-tools`, or
`brew install rom-tools` on the Mac):

```sh
chdman createcd -i "Game.cue" -o "Game.chd"
```

PSP, `.iso` to `.cso` (`sudo apt install ciso`):

```sh
ciso 9 "Game.iso" "Game.cso"
```

For PSP, prefer `.cso` over `.chd`. The PSP emulator in EmulatorJS 4.2.3 is built
without CHD support, so the server unpacks a `.chd` while sending it. That saves
disk space, but not download time or browser RAM.

## Saves

- PS1 memory cards and PSP save data are copied to `saves/` on mf-asus every 10
  seconds, when the tab is hidden, and when you go back to the list. They are
  loaded from there when a game starts, in any browser.
- The save state and load state buttons open eight slots per game, each with a
  picture and the time, also in `saves/`. The emulator's own quick save slots stay in
  memory and are lost on leaving.
- The **Auto** slot is saved every 5 seconds while playing, and when you go back to
  the list. On a slow network it is saved less often. When a game starts, a bar offers
  to continue from it. Until you choose (or for a minute) Auto is left alone. After
  that the Auto of the time before is kept as **Auto, last time**, so starting a game
  from the beginning does not lose it. Doing that twice does.
- States are compressed and sent by a separate thread (`states.js`), so saving does
  not disturb the game. One takes about 2 MB for PS1 and less than 1 MB for a small
  PSP program. They belong to the emulator core that made them.
- A save made in another browser is never overwritten. If two browsers changed the
  same save, the one on the server is used and the other is kept next to it as
  `<name>.conflict-<time>`.
- The version before the last one is kept as `.<name>.previous`.
- A PSP save deleted inside a game comes back until it is also deleted in
  `saves/psp/memstick/`.

`roms/`, `bios/`, `saves/` and `.env` are inside the checkout but ignored by git. Never run
`git clean -x` there: it would delete them.

## Caching

- Emulator files and disc images have a version in their URL, so the browser keeps
  them without asking again. EmulatorJS also stores images up to 1 GB in IndexedDB.
  Clear them with its cache manager button.
- Everything has an `ETag`, so a file that did change is downloaded again.
- A content security policy blocks every other host. EmulatorJS would otherwise
  contact its CDN. Only the server itself goes online, for covers and descriptions.

## RAM

systemd listens on port 3003 and starts the server when a browser connects. The
server stops after 5 minutes without requests, so it uses no RAM when nobody plays.

Measured on mf-asus: 3.7 MB (RSS) after starting, 4.2 MB after sending a 600 MB
disc, and at most 4.9 MB while unpacking a PSP `.chd`.

## Deploy

Push to `main`, then:

```sh
ssh mf@mf-asus.local '~/fplay/deploy.sh'
```

It pulls the latest commit, downloads missing EmulatorJS files (checked against
`vendor.sha256`), tests, builds and restarts. If the new build does not answer, it
puts the previous one back. Do not edit files in `~/fplay`: the script refuses to
run over local changes.

Logs: `journalctl --user -u fplay -n 50`

## Develop

Needs Rust 1.93 or newer.

```sh
./vendor.sh   # EmulatorJS files, 25 MB
cargo run     # http://127.0.0.1:3003, with roms/, bios/ and saves/ in this folder
cargo test
```

| File | What it is |
|---|---|
| `src/main.rs` | Server, caching, saves, stopping when idle |
| `src/profile.rs` | Play time and achievements, `saves/profile.json` |
| `caddy/` | HTTPS on mf-asus: copies of Caddy's config and service |
| `.env.example` | The names of the keys that go in `.env` |
| `src/art.rs` | Finds and downloads covers, pictures and descriptions |
| `names/`, `names.sh` | The names of all covers, how to update them, and fplay's own descriptions |
| `src/games.rs` | Finds games and writes cue sheets |
| `src/chd_iso.rs` | Unpacks PSP `.chd` images |
| `index.html`, `play.html`, `disc.js`, `states.js`, `mods.js`, `roommap.js`, `ram.js`, `cheats.js`, `sfx.js` | The page with the covers and its sounds, the player, disc streaming, save states, mods per game, the dungeon map, reading a game's memory, and cheats, built into the binary |
| `progress.js`, `achievements.js` | Counting time and seeing achievements, and what they are |
| `cheats/` | The cheats of each game |
| `cores/` | fplay's PS1 core with widescreen, its changes and how to build it |
| `vendor.sh`, `vendor.sha256` | Downloads EmulatorJS, with checksums |
| `fplay.socket`, `fplay.service` | The systemd user units |
| `deploy.sh` | Pull, build and restart on mf-asus |
| `testdata/` | Two tiny CHD images for the tests, with generated content |

| Variable | Default | |
|---|---|---|
| `FPLAY_ROOT` | `.` | Folder with `vendor`, `roms`, `bios` and `saves` |
| `FPLAY_ADDR` | `127.0.0.1:3003` | Address, when not started by systemd |
| `FPLAY_IDLE_SECONDS` | never | Stop after this many quiet seconds, only under systemd |
