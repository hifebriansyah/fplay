// A map of the room in Thousand Arms. The game has one for its towns only, but it keeps
// the floor of every room in memory, to know where one can walk. That is drawn here.

import { Memory } from "/achievements.js";
import { ram } from "/ram.js";

const EVERY = 100; // ms
const AGAIN = 3_000; // ms until the floor is read again, in case it was still loading
const SETTLE = 2_000;
const WIDEST = 9_000; // of a larger room, only this far around the player

// Where the game (US, SLUS-00845 and SLUS-00858) keeps things.
const PART = 0x5fa18, FIELD = 0x10; // which part of the game runs: a town or dungeon
const ACTION = 0x5fa1c; // 0 while one can walk: no menu, talk or scene
const PLACE = 0x5fa22;
const FLOOR = 0x9b45c; // points to a 3D model in Sony's TMD format
const PLAYER = 0x9a2f8; // x, y, z
const EYE = 0x506e8, TARGET = 0x506f4; // of the camera
const OWN_MAPS = 11, OWN_MAP_SIZES = 0x8c65c, OWN_MAP_LISTS = 0x8c630;

// The shapes in the model, by kind: where the corners are in it, its size, how many corners.
const SHAPES = new Map([
  [0x21, [8, 16, 3]], [0x31, [16, 24, 3]], [0x25, [20, 28, 3]], [0x35, [28, 36, 3]],
  [0x29, [8, 16, 4]], [0x39, [20, 28, 4]], [0x2d, [24, 32, 4]], [0x3d, [36, 44, 4]],
]);
const BLOCKED = 0x8000;

const inRam = (at) => at >= 0x80000000 && at < 0x80200000;
const s16 = (m, at) => m.view.getInt16(at & 0x1fffff, true);
const s32 = (m, at) => m.view.getInt32(at & 0x1fffff, true);

/** Whether the game itself has a map here, with the triangle button. */
function hasOwnMap(m) {
  const place = m.u16(PLACE);
  for (let i = 0; i < OWN_MAPS; i++) {
    const list = m.u32(OWN_MAP_LISTS + 4 * i);
    for (let k = 0; k < m.u8(OWN_MAP_SIZES + i); k++) if (m.u16(list + 2 * k) === place) return true;
  }
  return false;
}

/** The shapes one can walk on, each a list of [x, z]. Null if this is not a floor. */
export function floorOf(m) {
  const model = m.u32(FLOOR);
  if (!inRam(model)) return null;
  const count = m.u32(model + 8), base = model + 12;
  if (!count || count > 2000 || !inRam(base + 28 * count)) return null;
  const floor = [];
  for (let i = 0; i < count; i++) {
    const part = base + 28 * i;
    const corners = base + m.u32(part), many = m.u32(part + 4);
    let at = base + m.u32(part + 16);
    for (let left = m.u32(part + 20); left > 0; left--) {
      if (!inRam(at)) return null;
      const head = m.u32(at);
      const shape = SHAPES.get((head >>> 24) & 0xfd);
      if (!shape) return null;
      const [first, size, n] = shape;
      if (!(head & BLOCKED)) {
        const points = [];
        for (let k = 0; k < n; k++) {
          const corner = m.u16(at + first + 2 * k);
          if (corner >= many) return null;
          points.push([s16(m, corners + 8 * corner), s16(m, corners + 8 * corner + 4)]);
        }
        if (n === 4) points.push(points.splice(2, 1)[0]); // 0 1 3 2 goes around it
        floor.push(points);
      }
      at += size;
    }
  }
  return floor.length ? floor : null;
}

/** The floor as something to draw, with its middle and size. */
function drawing(floor) {
  const area = new Path2D(), walls = new Path2D();
  const edges = new Map();
  let [left, right, near, far] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const points of floor) {
    points.forEach(([x, z], i) => {
      area[i ? "lineTo" : "moveTo"](x, z);
      left = Math.min(left, x); right = Math.max(right, x);
      near = Math.min(near, z); far = Math.max(far, z);
      const next = points[(i + 1) % points.length];
      const ends = [`${x},${z}`, `${next}`].sort().join(" ");
      edges.set(ends, edges.has(ends) ? null : [x, z, ...next]);
    });
    area.closePath();
  }
  // An edge with floor on one side only is a wall, or a way out.
  for (const edge of edges.values()) {
    if (!edge) continue;
    walls.moveTo(edge[0], edge[1]);
    walls.lineTo(edge[2], edge[3]);
  }
  return { area, walls, x: (left + right) / 2, z: (near + far) / 2, radius: Math.hypot(right - left, far - near) / 2 };
}

export class RoomMap {
  constructor(canvas) {
    this.canvas = canvas;
    this.angle = 0;
  }

  set on(on) {
    clearInterval(this.timer);
    this.canvas.hidden = true;
    this.room = null;
    if (on) this.timer = setInterval(() => this.look(), EVERY);
    this.since = performance.now();
  }

  look() {
    if (document.hidden || EJS_emulator.paused) return;
    const now = performance.now();
    if (now - this.since < SETTLE) return; // the game may only just have started
    const bytes = ram();
    const m = bytes && new Memory(bytes);
    const walking = m && m.u32(PART) === FIELD && m.u32(ACTION) === 0;
    if (walking) this.read(m, now);
    this.canvas.hidden = !walking || !this.room?.floor;
    if (!this.canvas.hidden) this.draw(m);
  }

  read(m, now) {
    const model = m.u32(FLOOR);
    const id = [m.u16(PLACE), model, inRam(model) && m.u32(model + 8), inRam(model) && m.u32(model + 28)].join();
    if (this.room?.id === id && now - this.room.read < AGAIN) return;
    const floor = hasOwnMap(m) ? null : floorOf(m);
    this.room = { id, read: now, floor: floor && drawing(floor) };
  }

  draw(m) {
    const { canvas } = this;
    const { floor } = this.room;
    const size = canvas.clientWidth, sharp = devicePixelRatio;
    if (canvas.width !== Math.round(size * sharp)) canvas.width = canvas.height = Math.round(size * sharp);
    const [x, z] = [s32(m, PLAYER), s32(m, PLAYER + 8)];
    const [dx, dz] = [s32(m, TARGET) - s32(m, EYE), s32(m, TARGET + 8) - s32(m, EYE + 8)];
    if (Math.hypot(dx, dz) > 50) this.angle = Math.atan2(dx, dz);

    const whole = floor.radius <= WIDEST;
    const middle = whole ? floor : { x, z };
    const scale = (size / 2 - 10) / Math.min(floor.radius, WIDEST);
    const sin = Math.sin(this.angle) * scale, cos = Math.cos(this.angle) * scale;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.translate(size / 2, size / 2);
    ctx.save();
    ctx.transform(cos, -sin, -sin, -cos, 0, 0); // up is where the camera looks
    ctx.translate(-middle.x, -middle.z);
    ctx.fillStyle = "#a5b4fc66";
    ctx.fill(floor.area);
    ctx.strokeStyle = "#eef0ff";
    ctx.lineWidth = 1.5 / scale;
    ctx.lineCap = "round";
    ctx.stroke(floor.walls);
    ctx.restore();
    ctx.beginPath();
    ctx.arc((x - middle.x) * cos - (z - middle.z) * sin, -(x - middle.x) * sin - (z - middle.z) * cos, 5, 0, 2 * Math.PI);
    ctx.fillStyle = "#fbbf24";
    ctx.strokeStyle = "#18171c";
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
  }
}
