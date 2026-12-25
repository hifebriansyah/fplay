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
//
// `map` draws a map of the room, see roommap.js.
//
// The Mods button opens a window with a switch for each. The choices are kept per game
// in this browser, the shape of the picture for all games together.

import { RoomMap } from "/roommap.js";

const GAMES = [
  { title: /^thousand arms\b/i, name: "thousand-arms", system: "ps1", map: true, widescreen: { sharp: "3x", between: true, drawn: 448 / 240, original: 4 / 3 } },
  // 352 x 224 pixels, 64 more on each side, each 7/8 as wide as it is high
  { title: /^grandia\b/i, name: "grandia", system: "ps1", widescreen: { sharp: "3x", between: true, drawn: (480 * 7) / 8 / 224, original: (352 * 7) / 8 / 224 } },
];

const OPTION = "pcsx_rearmed_widescreen";
const BETWEEN = "pcsx_rearmed_widescreen_between";
const SMOOTH = "pcsx_rearmed_widescreen_smooth";
const SHARPEST = "4x"; // as fine as those textures, so none of their pixels are left out
const CHOICE = "fplay:shape";

// "Full" is the shape of the screen, or the window.
const SHAPES = [
  { name: "Full", title: "Fill the screen", ratio: ({ drawn, original }, width, height) => Math.min(drawn, Math.max(original, width / height)) },
  { name: "16:9", title: "Widescreen, 16:9", ratio: () => 16 / 9 },
  { name: "4:3", title: "As on the PlayStation, 4:3", ratio: ({ original }) => original },
];

const SWITCHES = [
  { id: "textures", name: "HD textures", text: "Rounds the edges in characters, text and textures. Needs the Smooth or Sharp HD picture." },
  { id: "between", name: "60 pictures a second", text: "Draws one more picture between every two, so movement is smoother." },
  { id: "map", name: "Dungeon map", text: "Shows the room you are in at the bottom left. In a town, press Triangle for the game's own map." },
];

export class Mods {
  constructor({ system, title }) {
    this.game = GAMES.find((game) => game.system === system && game.title.test(title)) ?? {};
    const { widescreen, map, name } = this.game;
    const has = { textures: widescreen, between: widescreen?.between, map };
    this.switches = SWITCHES.filter(({ id }) => has[id]);
    this.key = `fplay:mods:${name}`;
    let kept;
    try { kept = JSON.parse(localStorage.getItem(this.key)); } catch { /* then all are on */ }
    this.on = Object.fromEntries(this.switches.map(({ id }) => [id, kept?.[id] !== false]));
  }

  /** The EmulatorJS settings, before it starts. */
  config() {
    if (!this.game.widescreen) return {};
    return {
      EJS_paths: {
        "pcsx_rearmed.json": "/core/pcsx_rearmed.json",
        "pcsx_rearmed-wasm.data": "/core/pcsx_rearmed-wasm.data",
      },
      EJS_defaultOptions: { [OPTION]: this.game.widescreen.sharp, pcsx_rearmed_rgb32_output: "enabled", [BETWEEN]: this.on.between ? "enabled" : "disabled" },
    };
  }

  /** Whether the core itself can round the edges in textures. */
  get finer() { return Boolean(this.game.widescreen); }

  /** Called when the look of the picture changes. */
  setFilter(filter) {
    this.filter = filter;
    if (!this.running) return;
    EJS_emulator.changeSettingOption(SMOOTH, filter.smooth && this.on.textures ? "enabled" : "disabled");
    EJS_emulator.changeSettingOption(OPTION, filter.sharp ? SHARPEST : this.game.widescreen.sharp);
  }

  /** Makes a switch do what it says. */
  apply(id) {
    if (id === "textures") this.setFilter(this.filter);
    if (id === "between") EJS_emulator.changeSettingOption(BETWEEN, this.on.between ? "enabled" : "disabled");
    if (id === "map") this.map.on = this.on.map;
  }

  /** Once the game runs: the button and its window. */
  start() {
    if (!this.game.widescreen) return;
    this.running = true;
    this.shape = SHAPES.find(({ name }) => name === localStorage.getItem(CHOICE)) ?? SHAPES[0];
    if (this.game.map) {
      const canvas = document.querySelector("#map");
      EJS_emulator.elements.parent.append(canvas); // so it is there in full screen too
      this.map = new RoomMap(canvas);
    }
    for (const { id } of this.switches) this.apply(id);
    new ResizeObserver(() => this.fit(this.shape)).observe(EJS_emulator.canvas.parentElement);
    this.fit(this.shape);
    this.build();
  }

  build() {
    const make = (tag, props, ...children) => {
      const element = Object.assign(document.createElement(tag), props);
      element.append(...children);
      return element;
    };
    const dialog = document.querySelector("#mods");
    const shapes = SHAPES.map((shape) => {
      const radio = make("input", { type: "radio", name: "shape", checked: shape === this.shape });
      radio.addEventListener("change", () => {
        this.shape = shape;
        localStorage.setItem(CHOICE, shape.name);
        this.fit(shape);
      });
      return make("label", { title: shape.title }, radio, make("span", {}, shape.name));
    });
    const switches = this.switches.map(({ id, name, text }) => {
      const box = make("input", { type: "checkbox", checked: this.on[id] });
      box.addEventListener("change", () => {
        this.on[id] = box.checked;
        localStorage.setItem(this.key, JSON.stringify(this.on));
        this.apply(id);
      });
      return make("label", {}, box, make("span", {}, name, make("small", {}, text)));
    });
    dialog.querySelector(".list").replaceChildren(
      make("fieldset", {}, make("legend", {}, "Widescreen"), make("div", {}, ...shapes)),
      ...switches,
    );

    const button = document.querySelector("#open-mods");
    button.addEventListener("mousedown", (event) => event.preventDefault()); // keep the keyboard on the game
    button.addEventListener("click", () => {
      const emulator = EJS_emulator;
      const wasPaused = emulator.paused;
      emulator.pause(true);
      dialog.addEventListener("close", () => {
        if (!wasPaused) emulator.play(true);
        emulator.elements.parent.focus();
      }, { once: true });
      dialog.showModal();
    });
    dialog.querySelector(".close").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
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
