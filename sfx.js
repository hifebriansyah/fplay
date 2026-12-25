// The soft tick on the home page when another thing gets the focus, by key, controller or
// mouse. It is made here, so there is no file to load.

const KEY = "fplay:sfx";
const GAP = 40; // ms: a mouse that sweeps over many things should tick, not buzz
const LATE = 120; // ms: the browser may take a moment to allow sound; later than this is odd

let audio, last = 0;

export const sounds = {
  get on() { return localStorage.getItem(KEY) !== "off"; },
  set on(yes) { localStorage.setItem(KEY, yes ? "on" : "off"); },
};

/** One tick, a little higher for small things such as an achievement. */
export async function tick(small = false) {
  const asked = performance.now();
  if (!sounds.on || asked - last < GAP) return;
  last = asked;
  audio ??= new AudioContext({ latencyHint: "interactive" });
  if (audio.state !== "running") {
    await audio.resume(); // waits for the first click or key
    if (performance.now() - asked > LATE) return;
  }
  const now = audio.currentTime, pitch = small ? 880 : 620;
  const tone = new OscillatorNode(audio, { type: "sine", frequency: pitch });
  const volume = new GainNode(audio, { gain: 0 });
  tone.frequency.exponentialRampToValueAtTime(pitch * 0.72, now + 0.06);
  volume.gain.setValueAtTime(0, now);
  volume.gain.linearRampToValueAtTime(small ? 0.06 : 0.09, now + 0.004);
  volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
  tone.connect(volume).connect(audio.destination);
  tone.start(now);
  tone.stop(now + 0.09);
}
