// Play time and achievements, while a game runs.
//
// Twice a second this reads the game's memory where the emulator keeps it, which costs
// next to nothing. The time counts while the game runs and can be seen: not in a pause,
// and not in a hidden tab. What is new goes to the server, which adds it up.

import { Memory, achievementsOf, icon } from "/achievements.js";
import { ram } from "/ram.js";

const EVERY = 500; // ms
const REPORT = 30_000;
const SETTLE = 2_000; // after a save was loaded, before anything counts again
const TIMES = 3; // looks in a row that must agree
const JUMP = 15 * 60; // frames of the game's clock between two looks: then another save was loaded
const BATTLE = 2_000; // EXP that comes in within this time is from one battle
const SHOW = 7_000;

export class Progress {
  /** `cheating` answers whether a cheat is on. */
  constructor({ game, name, cheating }) {
    Object.assign(this, { game, name, cheating });
    this.set = achievementsOf(game.system, game.title);
    this.unlocked = new Set();
    this.fresh = { seconds: 0, wins: 0, unlocked: new Set(this.kept()) };
    this.wins = 0;
    this.toasts = [];
  }

  /** Once the game runs. */
  async start() {
    const manager = EJS_emulator.gameManager;
    const loadState = manager.loadState.bind(manager);
    manager.loadState = (state) => { this.forget(); return loadState(state); };
    this.forget();

    let last = performance.now(), reported = last;
    setInterval(() => {
      const now = performance.now();
      if (!EJS_emulator.paused && !document.hidden) {
        this.fresh.seconds += Math.min(now - last, 2 * EVERY) / 1000;
        if (this.ready) this.look(now);
      }
      last = now;
      if (now - reported >= REPORT) { reported = now; this.report(); }
    }, EVERY);
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.report(); });

    if (!this.set) return;
    const res = await fetch("/api/profile").catch(() => null);
    const known = res?.ok ? (await res.json()).games[`${this.game.system}/${this.name}`] : null;
    for (const id of [...Object.keys(known?.unlocked ?? {}), ...this.fresh.unlocked]) this.unlocked.add(id);
    this.wins = known?.wins ?? 0;
    this.ready = true;
  }

  // --- Looking at the game -------------------------------------------------

  /** What was seen before no longer counts: another save, or a cheat. */
  forget() {
    this.no = new Set(); // achievements that were seen as not reached
    this.yes = new Map(); // and how often in a row as reached
    this.exp = null;
    this.won = null; // when EXP came in that is not counted yet
    this.clock = null;
    this.since = performance.now();
  }

  look(now) {
    if (this.cheating()) {
      if (!this.told) EJS_emulator.displayMessage("No achievements while cheats are on", 4000);
      this.told = true;
      return this.forget();
    }
    this.told = false;
    if (this.clock === null && now - this.since < SETTLE) return;
    const bytes = ram();
    if (!bytes) return;
    const memory = new Memory(bytes, this.wins + this.fresh.wins);
    const { set } = this;
    const clock = set.clock(memory);
    if (this.clock !== null && (clock < this.clock || clock - this.clock > JUMP)) this.forget();
    this.clock = clock;
    if (now - this.since < SETTLE) return;
    if (!set.playing(memory)) { this.exp = this.won = null; return; }

    if (set.exp) this.battle(memory, now);
    for (const one of set.list) {
      if (this.unlocked.has(one.id)) continue;
      if (!one.when(memory)) {
        this.no.add(one.id);
        this.yes.delete(one.id);
      } else if (one.total || this.no.has(one.id)) {
        const times = (this.yes.get(one.id) ?? 0) + 1;
        this.yes.set(one.id, times);
        if (times >= TIMES) this.unlock(one);
      }
    }
  }

  /**
   * More EXP for somebody means a battle was won. It counts once no more comes in. If it
   * came from loading a save, the game's clock jumps too, and forget() drops it.
   */
  battle(memory, now) {
    const exp = this.set.exp(memory);
    if (this.exp?.some((before, i) => exp[i] > before)) this.won = now;
    this.exp = exp;
    if (this.won === null || now - this.won < BATTLE) return;
    this.won = null;
    this.fresh.wins++;
    memory.wins++;
  }

  unlock(one) {
    this.unlocked.add(one.id);
    this.fresh.unlocked.add(one.id);
    this.keep();
    this.report();
    this.toasts.push(one);
    if (this.toasts.length === 1) this.toast();
  }

  // --- The server ----------------------------------------------------------

  /** Unlocks the server has not answered for stay in this browser until it does. */
  get key() { return `fplay:unlocked:${this.game.system}/${this.name}`; }
  kept() { try { return JSON.parse(localStorage.getItem(this.key)) ?? []; } catch { return []; } }
  keep() {
    const ids = [...this.fresh.unlocked, ...this.sending?.unlocked ?? []];
    if (ids.length) localStorage.setItem(this.key, JSON.stringify(ids));
    else localStorage.removeItem(this.key);
  }

  /** Sends what is new. One at a time: what comes in meanwhile goes with the next one. */
  report() {
    return this.reporting ??= this.send().catch(console.warn).finally(() => { this.reporting = null; });
  }

  async send() {
    const seconds = Math.min(Math.floor(this.fresh.seconds), 3600);
    const wins = Math.min(this.fresh.wins, 1000);
    const { unlocked } = this.fresh;
    if (!seconds && !wins && !unlocked.size) return;
    this.sending = { unlocked };
    this.fresh = { seconds: this.fresh.seconds - seconds, wins: this.fresh.wins - wins, unlocked: new Set() };
    this.wins += wins;
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        keepalive: true, // also while the page closes
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ system: this.game.system, name: this.name, path: this.game.path, seconds, wins, unlocked: [...unlocked] }),
      });
      if (!res.ok) throw new Error(`/api/profile: ${res.status}`);
    } catch (error) {
      this.fresh.seconds += seconds;
      this.fresh.wins += wins;
      this.wins -= wins;
      for (const id of unlocked) this.fresh.unlocked.add(id);
      throw error;
    } finally {
      this.sending = null;
      this.keep();
    }
  }

  // --- The message ---------------------------------------------------------

  toast() {
    const box = document.querySelector("#toast");
    const [{ name, text, icon: picture }] = this.toasts;
    box.querySelector(".icon").replaceChildren(icon(picture));
    box.querySelector("b").textContent = name;
    box.querySelector("small").textContent = text;
    box.showPopover(); // above everything, also in full screen
    setTimeout(() => {
      box.hidePopover();
      this.toasts.shift();
      if (this.toasts.length) setTimeout(() => this.toast(), 400);
    }, SHOW);
  }
}
