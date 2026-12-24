// Save state slots: eight to save in, and two that fill themselves.
//
// "Auto" is saved every few seconds. When a game is started again, the Auto of the
// time before moves to "Auto, last time" first, so an intro never replaces it.
// States are stored compressed on the server, each with a small picture.

const SLOTS = 8;
const EVERY = 5_000;
const GRACE = 60_000; // time to choose "Continue" before Auto is used again
const AUTO = "auto";
const LAST = "auto-last";

const label = (slot) => slot === AUTO ? "Auto" : slot === LAST ? "Auto, last time" : `Slot ${slot}`;
const when = (seconds) => new Date(seconds * 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** States from before the slots are not compressed. */
const unpack = async (data) => data[0] === 0x1f && data[1] === 0x8b
  ? new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
  : data;

// Compressing takes 50 ms or more, long enough to see and hear, so another thread does it.
const worker = new Worker(URL.createObjectURL(new Blob([`
  onmessage = async ({ data: { id, url, state } }) => {
    try {
      const body = await new Response(new Blob([state]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
      const res = await fetch(url, { method: "PUT", body });
      postMessage({ id, error: res.ok ? null : url + ": " + res.status });
    } catch (error) {
      postMessage({ id, error: String(error) });
    }
  };
`], { type: "text/javascript" })));
const sending = new Map();
let sent = 0;
worker.addEventListener("message", ({ data: { id, error } }) => {
  const { resolve, reject } = sending.get(id);
  sending.delete(id);
  if (error) reject(new Error(error)); else resolve();
});
/** Compresses and stores a state. The state can't be used after this. */
const send = (url, state) => new Promise((resolve, reject) => {
  sending.set(++sent, { resolve, reject });
  worker.postMessage({ id: sent, url: new URL(url, location.href).href, state }, [state.buffer]);
});

/** A small picture of `source`, and whether there is anything on it. */
async function picture(source) {
  const image = await createImageBitmap(source, { resizeWidth: 240 });
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  image.close();
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const empty = !data.some((value, i) => i % 4 < 3 && value > 8);
  return { empty, blob: await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8)) };
}

export class States {
  constructor({ system, name, saveUrl }) {
    Object.assign(this, { system, name, saveUrl });
    this.dialog = document.querySelector("#states");
    this.offer = document.querySelector("#continue");
    this.dialog.addEventListener("click", (event) => { if (event.target === this.dialog) this.dialog.close(); });
    this.dialog.querySelector(".close").addEventListener("click", () => this.dialog.close());
    // The buttons in the emulator's menu bar
    window.EJS_onLoadState = () => this.choose("load");
  }

  base() { return `${this.system}/states/${this.name}.${EJS_emulator.getCore()}`; }
  /** Slot 1 has the name of the single state from before the slots. */
  key(slot) { return `${this.base()}${slot === 1 ? "" : `.${slot}`}.state`; }
  url(slot) { return this.saveUrl(this.key(slot)); }

  /** The game's picture, without the 60 ms the emulator's own screenshot takes. */
  async look() {
    let shot;
    // The canvas is only filled for a part of each frame, so an empty one can mean "too late".
    for (let i = 0; i < 8; i++) {
      await new Promise(requestAnimationFrame);
      shot = await picture(EJS_emulator.canvas);
      if (!shot.empty) return this.seen = shot.blob;
    }
    // A paused game draws nothing. What Auto saw last is a few seconds old at most.
    return EJS_emulator.paused && this.seen || shot.blob;
  }

  async list() {
    const res = await fetch("/api/saves");
    if (!res.ok) throw new Error(`/api/saves: ${res.status}`);
    const saves = new Map((await res.json()).map((save) => [save.path, save]));
    return new Map([AUTO, LAST, ...Array.from({ length: SLOTS }, (_, i) => i + 1)].map((slot) => {
      const picture = saves.get(`${this.key(slot)}.jpg`);
      return [slot, { slot, save: saves.get(this.key(slot)), picture: picture && `${this.url(slot)}.jpg?v=${encodeURIComponent(picture.version)}` }];
    }));
  }

  async put(slot, state, shot) {
    await send(this.url(slot), state);
    // A state without a picture still works.
    await fetch(`${this.url(slot)}.jpg`, { method: "PUT", body: shot }).catch(console.warn);
  }

  async load(slot) {
    const res = await fetch(this.url(slot));
    if (!res.ok) throw new Error(`${this.url(slot)}: ${res.status}`);
    EJS_emulator.gameManager.loadState(await unpack(new Uint8Array(await res.arrayBuffer())));
    this.offer.hidden = true;
    if (slot === AUTO) this.fresh = false; // playing on from Auto, so it may be replaced
    this.started = 0;
  }

  // --- Choosing a slot -----------------------------------------------------

  async choose(mode) {
    if (this.dialog.open) return;
    const emulator = EJS_emulator;
    const wasPaused = emulator.paused;
    const state = mode === "save" ? emulator.gameManager.getState() : null;
    const shot = mode === "save" ? await this.look() : null;
    const slots = await this.list().catch(() => null);
    if (!slots) return emulator.displayMessage("The server does not answer");
    emulator.pause(true);
    this.dialog.querySelector("h2").textContent = mode === "save" ? "Save to a slot" : "Load a slot";
    const cards = [...slots.values()].filter(({ slot }) => mode === "load" || typeof slot === "number");
    this.dialog.querySelector(".slots").replaceChildren(...cards.map((card) => this.card(card, mode, async () => {
      this.dialog.close();
      try {
        if (mode === "save") await this.put(card.slot, state, shot);
        else await this.load(card.slot);
        emulator.displayMessage(`${label(card.slot)} ${mode === "save" ? "saved" : "loaded"}`);
      } catch (error) {
        console.error(error);
        emulator.displayMessage(`${label(card.slot)} could not be ${mode === "save" ? "saved" : "loaded"}`);
      }
    })));
    this.dialog.addEventListener("close", () => {
      if (!wasPaused) emulator.play(true);
      emulator.elements.parent.focus();
    }, { once: true });
    this.dialog.showModal();
  }

  card({ slot, save, picture }, mode, use) {
    const button = document.createElement("button");
    button.type = "button";
    button.disabled = mode === "load" && !save;
    const frame = document.createElement("span");
    frame.className = "picture";
    if (picture) {
      const image = new Image();
      image.src = picture;
      image.alt = "";
      frame.append(image);
    }
    const title = document.createElement("b");
    title.textContent = label(slot);
    const time = document.createElement("small");
    time.textContent = save ? when(save.time) : "Empty";
    button.append(frame, title, time);
    button.addEventListener("click", () => {
      if (mode === "save" && save && !button.classList.contains("sure")) {
        this.dialog.querySelector(".sure")?.classList.remove("sure");
        button.classList.add("sure");
        time.textContent = "Press again to replace";
        button.addEventListener("blur", () => { button.classList.remove("sure"); time.textContent = when(save.time); }, { once: true });
        return;
      }
      use();
    });
    return button;
  }

  // --- Auto ----------------------------------------------------------------

  /** Offers to continue, and starts saving to Auto. */
  async start() {
    this.fresh = true; // Auto on the server is from another time
    this.started = performance.now();
    setInterval(() => this.auto(), EVERY);
    // The emulator's own save button takes a screenshot first, which never comes while paused.
    EJS_emulator.elements.bottomBar.saveState[0].addEventListener("click", (event) => {
      event.stopImmediatePropagation();
      this.choose("save");
    }, { capture: true });
    const slots = await this.list().catch(() => null);
    const last = slots?.get(AUTO);
    if (slots && !last.save) this.started = 0; // nothing to continue from
    if (!last?.save) return;
    this.offer.querySelector("small").textContent = when(last.save.time);
    this.offer.querySelector("img").hidden = !last.picture;
    if (last.picture) this.offer.querySelector("img").src = last.picture;
    const [yes, no] = this.offer.querySelectorAll("button");
    yes.addEventListener("click", () => {
      EJS_emulator.elements.parent.focus();
      this.load(AUTO).catch((error) => {
        console.error(error);
        EJS_emulator.displayMessage("Auto could not be loaded");
      });
    });
    no.addEventListener("click", () => {
      this.offer.hidden = true;
      this.started = 0;
      EJS_emulator.elements.parent.focus();
    });
    this.offer.hidden = false;
    setTimeout(() => { this.offer.hidden = true; }, GRACE);
  }

  /** Saves to Auto. A slow network makes this happen less often, it does not pile up. */
  auto() {
    const waiting = this.started && performance.now() - this.started < GRACE;
    if (waiting || EJS_emulator.paused || document.hidden) return this.saving;
    return this.saving ??= this.saveAuto()
      .then(() => { this.failed = false; })
      .catch((error) => {
        console.warn(error);
        if (!this.failed) EJS_emulator.displayMessage("Auto save does not reach the server");
        this.failed = true;
      })
      .finally(() => { this.saving = null; });
  }

  async saveAuto() {
    const state = EJS_emulator.gameManager.getState();
    const shot = await this.look();
    if (this.fresh) await this.keepLast();
    await this.put(AUTO, state, shot);
  }

  async keepLast() {
    for (const end of ["", ".jpg"]) {
      const old = await fetch(this.url(AUTO) + end);
      if (old.status === 404) continue;
      if (!old.ok) throw new Error(`Auto: ${old.status}`);
      const res = await fetch(this.url(LAST) + end, { method: "PUT", body: await old.blob() });
      if (!res.ok) throw new Error(`${LAST}: ${res.status}`);
    }
    this.fresh = false;
  }
}
