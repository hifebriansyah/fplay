// Cheats: a list per game in cheats/, and the window to switch them on and off.
//
// The emulator's own menu is kept for codes the player types. It is not used for the
// lists, for two reasons: they have hundreds of cheats, and when one is switched off
// the core "restores" a value it never read. So here every change gives the core a
// new list, with only the cheats that are on.
//
// A list is a text file: `= Group`, then a name with its codes below it. `@code` says
// where the game's own instructions are. A cheat that changes those would stay after
// it is switched off, so the instructions are put back then.
//
// `@level <level> <EXP> <table>` in place of codes puts a level back to what the EXP says,
// once. `@exp <table> ...` is the EXP that each level needs. `@once <address>=<value> ...
// <code>` gives a code for a moment, if the game has those values just then.

const LISTS = [
  { title: /^castlevania\b.*symphony of the night/i, file: "castlevania-symphony-of-the-night" },
  { title: /^grandia\b(?! ii| xtreme)/i, file: "grandia" },
  { title: /^thousand arms\b/i, file: "thousand-arms" },
];
const OTHER_REGION = /\((europe|japan|germany|france|italy|spain|e|j)\b/i; // the codes are for the US discs
const RAM = 0x200000;
const STATE_HEADER = 32 + 4 + 1 + 128 * 96 * 3; // what the core's state has before the RAM
const FRAMES = 500; // ms, plenty for the core to run the codes once

const hex = (value, digits) => value.toString(16).toUpperCase().padStart(digits, "0");

export function parse(text) {
  const groups = [], ranges = [], tables = {};
  let cheat = null;
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("@code ")) {
      ranges.push(...line.slice(6).split(" ").map((range) => range.split("-").map((end) => parseInt(end, 16))));
    } else if (line.startsWith("@exp ")) {
      const [table, ...needed] = line.slice(5).split(" ").map(Number);
      tables[table] = needed;
    } else if (line.startsWith("@level ")) {
      const [level, exp, table] = line.slice(7).split(" ");
      cheat.level = { at: parseInt(level.slice(2), 16), exp: parseInt(exp.slice(2), 16), needed: tables[table] };
    } else if (line.startsWith("@once ")) {
      const words = line.slice(6).split(" ");
      cheat.once = {
        when: words.slice(0, -2).map((word) => word.split("=").map((n) => parseInt(n, 16) % 0x1000000)),
        code: words.slice(-2).join(" "),
      };
    } else if (line.startsWith("= ")) {
      groups.push({ name: line.slice(2), cheats: [] });
    } else if (/^[0-9A-F]{8} [0-9A-F]{4}$/.test(line)) {
      cheat.codes.push(line);
    } else {
      groups.at(-1).cheats.push(cheat = { name: line, codes: [], on: false });
    }
  }
  return { groups, ranges };
}

export class Cheats {
  constructor({ system, title }) {
    this.system = system;
    this.file = system === "ps1" && !OTHER_REGION.test(title) && LISTS.find((list) => list.title.test(title))?.file;
    this.groups = [];
    this.ranges = [];
    this.undo = [];
    this.dialog = document.querySelector("#cheats");
  }

  get active() { return this.groups.flatMap((group) => group.cheats).filter((cheat) => cheat.on); }

  /** Whether any cheat is on, from the list or typed. */
  get on() { return this.active.length > 0 || EJS_emulator.cheats.some((cheat) => cheat.checked); }

  /** Once the game runs. */
  async start() {
    if (this.system !== "ps1") return;
    const emulator = EJS_emulator;
    // The emulator's own menu, for codes the player typed, goes through apply() too.
    const update = emulator.updateCheatUI.bind(emulator);
    emulator.cheatChanged = () => this.apply();
    emulator.updateCheatUI = () => { update(); this.apply(); };
    if (!this.file) return;

    const res = await fetch(`/cheats/${this.file}.txt`);
    if (!res.ok) throw new Error(`Cheats: ${res.status}`);
    Object.assign(this, parse(await res.text()));
    this.build();
    emulator.elements.bottomBar.cheat[0].addEventListener("click", (event) => {
      event.stopImmediatePropagation();
      this.open();
    }, { capture: true });
  }

  /** Gives the core the cheats that are on. */
  apply() {
    const { functions } = EJS_emulator.gameManager;
    const typed = EJS_emulator.cheats.filter((cheat) => cheat.checked).map((cheat) => cheat.code);
    functions.resetCheat();
    [...this.undo, ...this.active.map((cheat) => cheat.codes.join("\n")), ...typed]
      .forEach((code, i) => functions.setCheat(i, 1, code));
  }

  // --- Putting instructions back -------------------------------------------

  /** The game's RAM, or null for a core whose states look different. */
  ram() {
    const state = EJS_emulator.gameManager.getState();
    const name = new TextEncoder().encode("STv4 PCSX");
    for (let at = 0; at < 4096; at++) {
      if (name.every((byte, i) => state[at + i] === byte)) return state.subarray(at + STATE_HEADER, at + STATE_HEADER + RAM);
    }
    return null;
  }

  /** The instructions a cheat changes: address, size, and the new value. */
  changes(cheat) {
    return cheat.codes.flatMap((code, i) => {
      const type = code.slice(0, 2), at = parseInt(code.slice(2, 8), 16);
      if ((type !== "80" && type !== "30") || cheat.codes[i - 1]?.startsWith("50")) return [];
      if (!this.ranges.some(([from, to]) => at >= from % 0x1000000 && at <= to % 0x1000000)) return [];
      const size = type === "80" ? 2 : 1;
      return [{ at, size, value: parseInt(code.slice(9), 16) & (size === 2 ? 0xffff : 0xff) }];
    });
  }

  key(at) { return `fplay:code:${this.file}:${hex(at, 6)}`; }

  switch(cheat, on) {
    if (cheat.on === on) return;
    const changes = this.changes(cheat);
    if (on && changes.length) {
      const ram = this.ram();
      for (const { at, size, value } of ram ? changes : []) {
        const now = ram[at] | (size === 2 ? ram[at + 1] << 8 : 0);
        // A state saved with the cheat on has the new value already. What was there before
        // is then known from the last time, also after a reload.
        if (now !== value) localStorage.setItem(this.key(at), now);
      }
    }
    cheat.on = on;
    if (on) return;
    for (const { at, size, value } of changes) {
      const before = localStorage.getItem(this.key(at));
      if (before === null) continue;
      const [when, put] = size === 2 ? ["D0", "80"] : ["E0", "30"];
      // Only where the cheat's value still is: the game may have loaded something else there.
      this.undo.push(`${when}${hex(at, 6)} ${hex(value, 4)}\n${put}${hex(at, 6)} ${hex(Number(before), 4)}`);
    }
  }

  /** Puts levels back to what the EXP says. This is done once, so the game can go on from there. */
  resetLevels() {
    const cheats = this.active.filter((cheat) => cheat.level);
    const ram = cheats.length ? this.ram() : null;
    for (const cheat of cheats) {
      cheat.on = false;
      if (!ram) continue;
      const { at, exp, needed } = cheat.level;
      const has = new DataView(ram.buffer, ram.byteOffset + exp, 4).getUint32(0, true);
      const level = needed.filter((exp) => exp <= has).length;
      // Only while the wrong level is there, so it never holds back a real level up.
      if (ram[at] !== level) this.undo.push(`E0${hex(at, 6)} ${hex(ram[at], 4)}\n30${hex(at, 6)} ${hex(level, 4)}`);
    }
  }

  /** Gives the codes that work once, unless the game is somewhere else by now. */
  runOnce() {
    for (const cheat of this.active.filter((cheat) => cheat.once)) {
      cheat.on = false;
      if (!this.possible(cheat)) continue;
      const [at, value] = cheat.once.when[0];
      this.undo.push(`E0${hex(at, 6)} ${hex(value, 4)}\n${cheat.once.code}`);
    }
  }

  possible(cheat, ram = this.ram()) {
    return ram !== null && cheat.once.when.every(([at, value]) => ram[at] === value);
  }

  /** The cheats that would work against this one: a level is reset, or it is always 99. */
  against(cheat) {
    const all = this.groups.flatMap((group) => group.cheats);
    const sets = (one, at) => one.codes.some((code) => code.startsWith(`30${hex(at, 6)}`));
    return all.filter((other) => (cheat.level && sets(other, cheat.level.at)) || (other.level && sets(cheat, other.level.at)));
  }

  // --- The window ----------------------------------------------------------

  open() {
    const emulator = EJS_emulator;
    const wasPaused = emulator.paused;
    emulator.pause(true);
    this.undo = [];
    this.dialog.addEventListener("close", () => {
      this.resetLevels();
      this.runOnce();
      this.show();
      this.apply();
      if (!wasPaused) emulator.play(true);
      if (this.undo.length) {
        // The game has to run in between. Then they go, as some would do it again later.
        let ran = false;
        const clear = () => {
          if (this.dialog.open) return;
          if (ran && !emulator.paused) {
            this.undo = [];
            return this.apply();
          }
          ran = !emulator.paused;
          setTimeout(clear, FRAMES);
        };
        clear();
      }
      emulator.elements.parent.focus();
      if (this.typed) emulator.cheatMenu.style.display = "";
      this.typed = false;
    }, { once: true });
    const once = this.groups.flatMap((group) => group.cheats).filter((cheat) => cheat.once);
    const ram = once.length ? this.ram() : null;
    for (const cheat of once) cheat.box.disabled = !this.possible(cheat, ram);
    this.dialog.showModal();
  }

  build() {
    const make = (tag, props, ...children) => {
      const element = Object.assign(document.createElement(tag), props);
      element.append(...children);
      return element;
    };
    const { dialog } = this;
    const search = dialog.querySelector("input[type=search]");
    const total = dialog.querySelector(".total");
    const off = dialog.querySelector(".off");
    const none = dialog.querySelector(".none");

    const sections = this.groups.map((group) => {
      const count = make("small", {});
      const rows = group.cheats.map((cheat) => {
        const box = cheat.box = make("input", { type: "checkbox" });
        box.addEventListener("change", () => {
          this.switch(cheat, box.checked);
          if (box.checked) for (const other of this.against(cheat)) this.switch(other, false);
          show();
        });
        return { cheat, box, row: make("label", {}, box, cheat.name) };
      });
      const element = make("details", {}, make("summary", {}, group.name, count), ...rows.map(({ row }) => row));
      return { group, count, rows, element };
    });
    dialog.querySelector(".list").replaceChildren(...sections.map(({ element }) => element));

    const show = this.show = () => {
      for (const { group, count, rows } of sections) {
        for (const { cheat, box } of rows) box.checked = cheat.on;
        const on = group.cheats.filter((cheat) => cheat.on).length;
        count.textContent = on ? `${on} on` : group.cheats.length;
        count.classList.toggle("on", on > 0);
      }
      const on = this.active.length;
      total.textContent = on ? `${on} on` : "All off";
      off.disabled = !on;
    };
    const filter = () => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      let found = 0;
      for (const { group, rows, element } of sections) {
        let here = 0;
        for (const { cheat, row } of rows) {
          const text = `${group.name} ${cheat.name}`.toLowerCase();
          row.hidden = !words.every((word) => text.includes(word));
          if (!row.hidden) here++;
        }
        element.hidden = !here;
        element.open = words.length > 0;
        found += here;
      }
      none.hidden = found > 0;
    };
    search.addEventListener("input", filter);
    off.addEventListener("click", () => {
      for (const { rows } of sections) for (const { cheat } of rows) this.switch(cheat, false);
      show();
    });
    dialog.querySelector(".typed").addEventListener("click", () => { this.typed = true; dialog.close(); });
    dialog.querySelector(".close").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
    show();
  }
}
