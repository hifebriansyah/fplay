// Mods: what fplay changes for one game. Nothing on the disc is touched.
//
// `widescreen` uses fplay's own build of the PS1 core (see cores/README.md), which
// shows what the game draws beside its screen. It also needs the game to draw
// there, which is set up per game in that core. `sharp` is how much finer 3D gets,
// in times the PS1's resolution. The smooth and sharp pictures then also round the
// edges in the textures themselves, before they are drawn. `between` draws one
// more picture between every two of the game, for 60 a second.
//
// That picture is always a little wider than 16:9. The page cuts off the sides, down
// to 16:9, 4:3 or the shape of the window. Nothing is ever stretched. `drawn` is the
// shape (width / height) of what the core draws, `original` of the game's own screen;
// both as in the core.

const GAMES = [
  { title: /^thousand arms\b/i, system: "ps1", widescreen: { sharp: "3x", between: true, drawn: 448 / 240, original: 4 / 3 } },
  // 352 x 224 pixels, 64 more on each side, each 7/8 as wide as it is high
  { title: /^grandia\b/i, system: "ps1", widescreen: { sharp: "3x", between: true, drawn: (480 * 7) / 8 / 224, original: (352 * 7) / 8 / 224 } },
];

const OPTION = "pcsx_rearmed_widescreen";
const BETWEEN = "pcsx_rearmed_widescreen_between";
const SMOOTH = "pcsx_rearmed_widescreen_smooth";
const SHARPEST = "4x"; // as fine as those textures, so none of their pixels are left out
const CHOICE = "fplay:shape";

// What the button goes through. "Full" is the shape of the screen, or the window.
const SHAPES = [
  { name: "Full", title: "Fill the screen", ratio: ({ drawn, original }, width, height) => Math.min(drawn, Math.max(original, width / height)) },
  { name: "16:9", title: "Widescreen, 16:9", ratio: () => 16 / 9 },
  { name: "4:3", title: "As on the PlayStation, 4:3", ratio: ({ original }) => original },
];

export class Mods {
  constructor({ system, title }) {
    this.game = GAMES.find((game) => game.system === system && game.title.test(title)) ?? {};
  }

  /** The EmulatorJS settings, before it starts. */
  config() {
    if (!this.game.widescreen) return {};
    return {
      EJS_paths: {
        "pcsx_rearmed.json": "/core/pcsx_rearmed.json",
        "pcsx_rearmed-wasm.data": "/core/pcsx_rearmed-wasm.data",
      },
      EJS_defaultOptions: { [OPTION]: this.game.widescreen.sharp, pcsx_rearmed_rgb32_output: "enabled", [BETWEEN]: this.game.widescreen.between ? "enabled" : "disabled" },
    };
  }

  /** Whether the core itself can round the edges in textures. */
  get finer() { return Boolean(this.game.widescreen); }

  /** Called when the look of the picture changes. */
  setFilter(filter) {
    this.filter = filter;
    if (!this.running) return;
    EJS_emulator.changeSettingOption(SMOOTH, filter.smooth ? "enabled" : "disabled");
    EJS_emulator.changeSettingOption(OPTION, filter.sharp ? SHARPEST : this.game.widescreen.sharp);
  }

  /** Once the game runs: the button. */
  start() {
    if (!this.game.widescreen) return;
    this.running = true;
    this.setFilter(this.filter);

    const button = document.querySelector("#shape");
    let shape = SHAPES.find(({ name }) => name === localStorage.getItem(CHOICE)) ?? SHAPES[0];
    const show = () => {
      button.textContent = shape.name;
      button.title = shape.title;
      button.setAttribute("aria-label", `Screen shape: ${shape.title}`);
      this.fit(shape);
    };
    button.addEventListener("mousedown", (event) => event.preventDefault()); // keep the keyboard on the game
    button.addEventListener("click", () => {
      shape = SHAPES[(SHAPES.indexOf(shape) + 1) % SHAPES.length];
      localStorage.setItem(CHOICE, shape.name);
      show();
    });
    new ResizeObserver(() => this.fit(shape)).observe(EJS_emulator.canvas.parentElement);
    show();
    button.hidden = false;
  }

  /** Makes the shape as large as it can be, and hides what the core draws outside it. */
  fit(shape) {
    const { canvas } = EJS_emulator;
    const { clientWidth: width, clientHeight: height } = canvas.parentElement;
    if (!width || !height) return;
    const { widescreen } = this.game;
    const ratio = shape.ratio(widescreen, width, height);
    const h = Math.min(height, Math.round(width / ratio));
    const w = Math.round(h * widescreen.drawn);
    const cut = Math.max(0, (w - h * ratio) / 2);
    Object.assign(canvas.style, {
      position: "absolute",
      width: `${w}px`,
      height: `${h}px`,
      left: `${Math.round((width - w) / 2)}px`,
      top: `${height > width ? 0 : Math.round((height - h) / 2)}px`, // upright phone: the buttons are below
      clipPath: cut >= 1 ? `inset(0 ${cut}px)` : "",
    });
  }
}
