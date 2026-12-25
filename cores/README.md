# The PS1 core with widescreen

`pcsx_rearmed-wide.data` is EmulatorJS's `pcsx_rearmed` core with `widescreen.patch`,
packed as EmulatorJS expects. `build.sh` makes it again. Only games listed in
`mods.js` use it; all others run the unchanged core from `vendor/`.

**How it works.** The normal renderer keeps drawing into the PS1's video memory, so
the game notices nothing. Each drawing command is also drawn a second time by
`plugins/gpulib/wide.c`, on a picture with 64 more columns on both sides and up to
four times as fine. That picture is shown, and `mods.js` cuts it to the shape the player
chose. Nothing is stretched: whatever the game
places beside its own screen becomes visible. Menus and other 2D screens keep their
4:3 layout, and videos are shown as the usual 4:3 picture.

**Finer textures.** From 2x on, each texture can first be redrawn four times as large
with the xBR rules, which follow edges in pixel art. The results are kept until the
video memory they came from changes.

**Pictures in between.** The commands of the last two pictures are kept. When the game
shows a new one, shapes with the same texture are paired up and drawn once more on
their way from one place to the other. If too few match, as when the scene changes,
the new picture is shown directly. A figure whose drawing has another size is only moved,
by its feet. A shape with a corner that stayed is not a figure: it is a window that opens,
or a line of text that got a letter.
A game can load the textures of its next picture before it shows this one, so video
memory is kept as it was when the picture was drawn.

**Changes of scene.** For a fade or the start of a battle, the game copies its screen to
another place in video memory and draws it from there, whole or in pieces. The wide
picture is kept with such a copy and drawn instead, sides included.

**Per game.** Most games skip what is outside their screen, so there is nothing to
show there. `wide_patch` in `wide.c` changes the code in the game's memory that decides
this, and changes it back when widescreen is off. The disc is never changed. A game can
have several copies of that code: Thousand Arms loads another one for the world map. So
it is searched for by its instructions, all the time, and not at fixed addresses. To add
a game: find its checks, add how to recognise them, build, and add the game to `mods.js`,
with the shape of its picture.

A game is told by its screen mode, in `layouts` in `wide.c`: how large its picture is,
where the second one lies in video memory, and how wide a pixel is. Thousand Arms has
320 x 240 pixels and the second picture below the first. Grandia has 352 x 224 and the
second one beside the first. For Grandia only:

- A picture with few shapes at an angle (`SOLID`) is a menu or a map: its sides stay black.
- A battle arena is a painting of which a part fills the screen. More of it is drawn at
  the sides, and mirrored where it ends (`draw_painting`).
- Rain, skies and painted walls are rows of large tiles. The first and the last tile are
  mirrored at the sides (`tile_row`).

**Licence.** The core is GPL-2.0 and the RetroArch frontend GPL-3.0. Their source is
at the commits in `build.sh`; the patch is under the same licence as the core.
