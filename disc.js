// Plays a disc while it is still downloading.
//
// The emulator reads the disc as a file in memory. Here that file starts almost
// empty and is filled in the background, from the place the game reads last. When
// the game wants a part that is not there yet, that part is fetched at once. The
// emulator cannot wait for a promise, so this blocks the page for a moment.
//
// Finished blocks are kept in IndexedDB. The next start uses those first.

const UNIT = 64 * 1024; // the smallest part that is there or not
const BLOCK = 32; // units per stored block (2 MB)
const RUN = 128; // most units per background request (8 MB)
const AHEAD = 64; // units after the reading place that should be there (4 MB)
const HEAD = 48; // units to have before starting (3 MB)
const TAIL = 16; // and the end (1 MB), where a .chd keeps its index
const PATIENCE = 5000; // ms to keep trying for a part the game waits for
const KEEP = 3; // games to keep in this browser

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** Blocks of discs in IndexedDB. Without it (a private window, a full disk) nothing is kept. */
class Store {
  static async open() {
    try {
      const request = indexedDB.open("fplay-discs", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("blocks"); // [url, number] -> bytes
        request.result.createObjectStore("games"); // game -> { urls, used }
      };
      return new Store(await done(request));
    } catch (error) {
      console.warn("Discs are not kept in this browser", error);
      return null;
    }
  }

  constructor(db) { this.db = db; }

  table(name, mode = "readonly") { return this.db.transaction(name, mode).objectStore(name); }

  /** Remembers that this game is played now, and drops old versions and games not played lately. */
  async use(game, urls) {
    await done(this.table("games", "readwrite").put({ urls, used: Date.now() }, game));
    const names = await done(this.table("games").getAllKeys());
    const games = (await done(this.table("games").getAll())).map((g, i) => ({ ...g, name: names[i] }));
    games.sort((a, b) => b.used - a.used);
    for (const { name } of games.slice(KEEP)) await done(this.table("games", "readwrite").delete(name));
    const wanted = new Set(games.slice(0, KEEP).flatMap((g) => g.urls));
    const stored = new Set((await done(this.table("blocks").getAllKeys())).map(([url]) => url));
    for (const url of stored) {
      if (!wanted.has(url)) await done(this.table("blocks", "readwrite").delete(IDBKeyRange.bound([url], [url, []])));
    }
  }

  async numbers(url) {
    return (await done(this.table("blocks").getAllKeys(IDBKeyRange.bound([url], [url, []])))).map((key) => key[1]);
  }
  get(url, number) { return done(this.table("blocks").get([url, number])); }
  put(url, number, data) { return done(this.table("blocks", "readwrite").put(data, [url, number])); }
}

/** One file of a disc. */
class Part {
  constructor(disc, { url, size }) {
    Object.assign(this, { disc, url, size, cursor: 0 });
    this.data = new Uint8Array(size);
    this.units = Math.ceil(size / UNIT);
    this.have = new Uint8Array(this.units);
    this.missing = this.units;
    this.kept = new Set();
  }

  /** Marks the units that are completely inside these bytes. */
  mark(from, to) {
    const last = to >= this.size ? this.units : Math.floor(to / UNIT);
    for (let unit = Math.ceil(from / UNIT); unit < last; unit++) {
      if (this.have[unit]) continue;
      this.have[unit] = 1;
      this.missing--;
      this.disc.loaded += Math.min(UNIT, this.size - unit * UNIT);
      this.keep(Math.floor(unit / BLOCK));
    }
  }

  keep(number) {
    const { store } = this.disc;
    const from = number * BLOCK;
    if (!store || this.kept.has(number) || this.have.subarray(from, from + BLOCK).includes(0)) return;
    this.kept.add(number);
    store.put(this.url, number, this.data.slice(from * UNIT, (from + BLOCK) * UNIT)).catch((error) => {
      console.warn("The disc is no longer kept in this browser", error);
      this.disc.store = null;
    });
  }

  async restore() {
    const { store } = this.disc;
    for (const number of await store?.numbers(this.url) ?? []) {
      const from = number * BLOCK * UNIT;
      const data = await store.get(this.url, number);
      if (data?.length !== Math.min(BLOCK * UNIT, this.size - from)) continue;
      this.data.set(data, from);
      this.kept.add(number);
      this.mark(from, from + data.length);
    }
  }

  nextMissing(unit) {
    const next = this.have.indexOf(0, unit);
    return next < 0 ? this.have.indexOf(0) : next;
  }

  /** Downloads the missing units from here on, up to one run. */
  async fetch(first, limit = RUN) {
    let end = first;
    while (end < this.units && !this.have[end] && end - first < limit) end++;
    const start = first * UNIT;
    const stop = Math.min(end * UNIT, this.size);
    const abort = new AbortController();
    const run = this.disc.run = { part: this, first, end, abort };
    // no-store: Chrome lets only one request at a time write a file to its cache,
    // so a blocking request for another part would wait for this one.
    const res = await fetch(this.url, { headers: { Range: `bytes=${start}-${stop - 1}` }, signal: abort.signal, cache: "no-store" });
    if (res.status !== 206) throw new Error(`${this.url}: ${res.status}`);
    let place = start;
    for (const reader = res.body.getReader(); ;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      this.data.set(chunk.value, place);
      const from = Math.floor(place / UNIT) * UNIT;
      place += chunk.value.length;
      run.first = Math.floor(place / UNIT);
      this.disc.received += chunk.value.length;
      this.mark(from, place);
    }
    if (place !== stop) throw new Error(`${this.url} was cut off`);
  }

  /** Gets one unit while the emulator waits. */
  fetchNow(unit) {
    const began = performance.now();
    const start = unit * UNIT;
    const stop = Math.min(start + UNIT, this.size);
    for (;;) {
      try {
        const request = new XMLHttpRequest();
        request.open("GET", this.url, false);
        request.setRequestHeader("Range", `bytes=${start}-${stop - 1}`);
        // A blocking request can only return text. This keeps every byte as it is.
        request.overrideMimeType("text/plain; charset=x-user-defined");
        request.send();
        const text = request.response;
        if (request.status !== 206 || text.length !== stop - start) throw new Error(`${this.url}: ${request.status}`);
        for (let i = 0; i < text.length; i++) this.data[start + i] = text.charCodeAt(i);
        break;
      } catch (error) {
        if (performance.now() - began < PATIENCE) continue;
        console.error(error);
        return false;
      }
    }
    this.disc.received += stop - start;
    this.mark(start, stop);
    this.disc.waits.push({ at: began, ms: performance.now() - began, unit });
    return true;
  }

  /** The emulator is about to read these bytes. Returns whether they are there. */
  need(from, to) {
    const last = Math.floor((Math.min(to, this.size) - 1) / UNIT);
    for (let unit = Math.floor(from / UNIT); unit <= last; unit++) {
      if (!this.have[unit] && !this.fetchNow(unit)) return false;
    }
    if (this.missing) this.disc.follow(this, last);
    return true;
  }

  /** Puts the file into the emulator's file system. */
  attach(FS, path) {
    FS.writeFile(path, new Uint8Array(0));
    const { node } = FS.lookupPath(path);
    const { read } = node.stream_ops;
    node.contents = this.data;
    node.usedBytes = this.size;
    node.stream_ops = {
      ...node.stream_ops,
      read: (stream, buffer, offset, length, position) => {
        if (position < this.size && length && !this.need(position, position + length)) throw new FS.ErrnoError(29); // EIO
        return read(stream, buffer, offset, length, position);
      },
    };
  }
}

export class Disc {
  /** files: [{ url, size }], in the order they should download */
  constructor(files) {
    this.size = files.reduce((sum, file) => sum + file.size, 0);
    this.loaded = 0; // bytes that are there
    this.received = 0; // bytes that came over the network
    this.waits = []; // times the game had to wait
    this.offline = false;
    this.moved = 0;
    this.parts = files.map((file) => new Part(this, file));
    this.current = this.parts[0];
  }

  get complete() { return this.loaded === this.size; }

  /** Gets what this browser kept, and then the parts every game starts with. */
  async prepare(game, onStart) {
    this.store = await Store.open();
    try {
      await this.store?.use(game, this.parts.map((part) => part.url));
      for (const part of this.parts) await part.restore();
    } catch (error) {
      console.warn("The kept disc could not be read", error);
      this.store = null;
    }
    const first = this.parts[0];
    const { units } = first;
    const ranges = [[0, Math.min(HEAD, units)], [Math.max(HEAD, units - TAIL), units]];
    const missing = ranges.flatMap(([from, end]) => [...first.have.subarray(from, end)]).filter((there) => !there).length;
    onStart(missing * UNIT);
    for (const [from, end] of ranges) {
      for (let unit = from; unit < end; unit++) if (!first.have[unit]) await first.fetch(unit, end - unit);
    }
  }

  /** Downloads everything that is still missing. */
  async download() {
    while (!this.complete) {
      const part = this.current.missing ? this.current : this.parts.find((p) => p.missing);
      const run = part.nextMissing(part.cursor);
      try {
        await part.fetch(run);
        this.offline = false;
      } catch (error) {
        if (error.name === "AbortError") continue; // the game went somewhere else
        console.warn(error);
        this.offline = true;
        await sleep(2000);
      }
    }
    this.offline = false;
  }

  /** Points the background download at the place the game is reading. */
  follow(part, unit) {
    this.current = part;
    part.cursor = unit;
    const { run } = this;
    if (!run || run.abort.signal.aborted) return;
    const next = part.have.indexOf(0, unit);
    if (next < 0 || next - unit > AHEAD) return; // enough is there
    if (run.part === part && run.first <= next && next < run.end && next - run.first < AHEAD) return; // on its way
    const now = performance.now();
    if (now - this.moved < 500) return; // do not jump back and forth
    this.moved = now;
    run.abort.abort();
  }
}
