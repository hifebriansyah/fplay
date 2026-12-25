// The PS1's memory, as it is while a game runs. Reading it costs next to nothing.

export const RAM = 0x200000;
const STATE_HEADER = 32 + 4 + 1 + 128 * 96 * 3; // what the core's state has before the RAM
const MARKER = new TextEncoder().encode("STv4 PCSX");
const AGAIN = 5_000; // ms
const startsAt = (data, at) => MARKER.every((byte, i) => data[at + i] === byte);

/** The emulator's memory as it is now. It moves when it grows. */
const heap = () => EJS_emulator.gameManager.Module.HEAPU8;

/** Where the PS1's RAM is in the emulator's memory, found with the help of a state. Null if it is not clear. */
function find() {
  const state = EJS_emulator.gameManager.getState();
  let start = -1;
  for (let at = 0; at < 4096 && start < 0; at++) if (startsAt(state, at)) start = at + STATE_HEADER;
  if (start < 0) return null; // another core
  const ram = state.slice(start, start + RAM);
  const words = new Uint32Array(ram.buffer);
  const all = heap();
  const memory = new Uint32Array(all.buffer, 0, all.length >> 2);
  // Something to look for: a few words that are not a pattern.
  let anchor = 0x4000;
  while (anchor < words.length && !(words[anchor] > 0xffff && words[anchor + 1] > 0xffff && words[anchor] !== words[anchor + 1])) anchor++;
  if (anchor === words.length) return null; // nothing loaded yet
  const found = [];
  for (let i = memory.indexOf(words[anchor]); i >= 0; i = memory.indexOf(words[anchor], i + 1)) {
    const at = (i - anchor) * 4;
    if (memory[i + 1] !== words[anchor + 1] || at < 0) continue;
    if (at >= STATE_HEADER && startsAt(all, at - STATE_HEADER)) continue; // a state, not the game itself
    let same = 0, looks = 0;
    for (let offset = 0; offset < RAM; offset += 997, looks++) same += all[at + offset] === ram[offset];
    if (same / looks > 0.99) found.push(at);
  }
  return found.length === 1 ? found[0] : null;
}

let at = null, next = 0;

/** The RAM of the game that runs, or null while it is not found. It stays where it is. */
export function ram() {
  if (at === null) {
    if (performance.now() < next) return null;
    next = performance.now() + AGAIN;
    at = find();
    if (at === null) return null;
  }
  return heap().subarray(at, at + RAM);
}
