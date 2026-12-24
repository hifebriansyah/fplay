// The "Sharp HD" picture: a filter for RetroArch's GLSL shaders, next to the ones that
// come with EmulatorJS.
//
// SABR, the "Smooth" picture, spreads every edge over most of a console pixel, so the
// larger the screen, the softer it looks. Here an edge is one pixel of the screen wide.
//
// - REDRAW finds the edges with the xBR rules (after Hyllian), which follow the lines in
//   pixel art, and draws them at the resolution of the screen. Between them, pixels of
//   nearly the same colour flow into each other.
// - SHARPEN is for games with fplay's own PS1 core. That applies the same rules to each
//   texture before it draws, so this only has to bring the fine picture to the screen.

export const SHARP = "Sharp HD"; // also its name in the settings menu

const VERTEX = `
#if defined(VERTEX)
#if __VERSION__ >= 130
#define COMPAT_VARYING out
#define COMPAT_ATTRIBUTE in
#else
#define COMPAT_VARYING varying
#define COMPAT_ATTRIBUTE attribute
#endif
COMPAT_ATTRIBUTE vec4 VertexCoord;
COMPAT_ATTRIBUTE vec4 TexCoord;
COMPAT_VARYING vec4 TEX0;
uniform mat4 MVPMatrix;
void main() {
  gl_Position = MVPMatrix * VertexCoord;
  TEX0 = vec4(TexCoord.xy, 0.0, 0.0);
}
#elif defined(FRAGMENT)
#ifdef GL_ES
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
#endif
#if __VERSION__ >= 130
#define COMPAT_VARYING in
#define COMPAT_TEXTURE texture
out vec4 FragColor;
#else
#define COMPAT_VARYING varying
#define COMPAT_TEXTURE texture2D
#define FragColor gl_FragColor
#endif
uniform sampler2D Texture;
uniform vec2 OutputSize, TextureSize, InputSize;
COMPAT_VARYING vec4 TEX0;

// The pixel at p, counted in pixels. The texture can be larger than the picture in it.
vec3 at(vec2 p) {
  return COMPAT_TEXTURE(Texture, (clamp(p, vec2(0.0), InputSize - 1.0) + 0.5) / TextureSize).rgb;
}
`;

const REDRAW = `${VERTEX}
// how different two colours look, 0 to 1 and a little over
float df(vec3 a, vec3 b) {
  vec3 d = a - b;
  return abs(dot(d, vec3(0.299, 0.587, 0.114))) + abs(dot(d, vec3(-0.169, -0.331, 0.5)))
    + abs(dot(d, vec3(0.5, -0.419, -0.081)));
}
#define SAME(a, b) (df(a, b) < 0.002)
#define LIKE(a, b) (df(a, b) < 0.25)

void main() {
  vec2 pos = TEX0.xy * TextureSize, p = floor(pos), q = pos - p - 0.5;
  vec3 e = at(p), color = vec3(0.0);
  float scale = max(OutputSize.y / InputSize.y, 1.0), sum = 0.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y)), a = abs(q - o);
      vec3 n = at(p + o);
      // a quadratic B-spline, without the colours on the other side of an edge
      vec2 w = mix(0.5 * (1.5 - a) * (1.5 - a), 0.75 - a * a, step(a, vec2(0.5)));
      float part = w.x * w.y * (1.0 - smoothstep(0.05, 0.16, df(e, n)));
      color += part * n;
      sum += part;
    }
  color /= sum;
  vec2 right = vec2(1.0, 0.0), down = vec2(0.0, 1.0);
  // the lower right corner, then the picture turned by a quarter, three times
  for (int k = 0; k < 4; k++) {
    vec3 f = at(p + right), h = at(p + down);
    if (!SAME(e, f) && !SAME(e, h)) {
      vec3 i = at(p + right + down), c = at(p + right - down), g = at(p + down - right);
      vec3 d = at(p - right), b = at(p - down);
      vec3 f4 = at(p + 2.0 * right), h5 = at(p + 2.0 * down);
      vec3 i4 = at(p + 2.0 * right + down), i5 = at(p + right + 2.0 * down);
      float across = df(e, c) + df(e, g) + df(i, h5) + df(i, f4) + 4.0 * df(h, f);
      float along = df(h, d) + df(h, i5) + df(f, i4) + df(f, b) + 4.0 * df(e, i);
      if (across <= along) {
        float x = dot(q, right), y = dot(q, down), part;
        if (across < along && ((!LIKE(f, b) && !LIKE(h, d)) || (LIKE(e, i) && !LIKE(f, i4) && !LIKE(h, i5))
            || LIKE(e, g) || LIKE(e, c))) {
          float flat_ = df(f, g), steep = df(h, c);
          // how far behind the edge this is, at 45 degrees or closer to an axis
          part = (x + y - 0.5) * 0.707;
          if (2.0 * flat_ <= steep && !SAME(e, g) && !SAME(d, g))
            part = max(part, (y + 0.5 * x - 0.25) * 0.894);
          if (flat_ >= 2.0 * steep && !SAME(e, c) && !SAME(b, c))
            part = max(part, (x + 0.5 * y - 0.25) * 0.894);
        } else
          part = (x + y - 0.75) * 0.707;
        vec3 other = df(e, f) <= df(e, h) ? f : h;
        color = mix(color, other, clamp(part * scale + 0.5, 0.0, 1.0) * smoothstep(0.03, 0.12, df(e, other)));
      }
    }
    vec2 turn = right; right = down; down = -turn;
  }
  FragColor = vec4(color, 1.0);
}
#endif
`;

const SHARPEN = `${VERTEX}
vec4 weights(float t) { // Catmull-Rom
  return vec4(((-0.5 * t + 1.0) * t - 0.5) * t, (1.5 * t - 2.5) * t * t + 1.0,
    ((-1.5 * t + 2.0) * t + 0.5) * t, (0.5 * t - 0.5) * t * t);
}

void main() {
  vec2 pos = TEX0.xy * TextureSize - 0.5, p = floor(pos), t = pos - p;
  vec4 wx = weights(t.x), wy = weights(t.y);
  vec3 sum = vec3(0.0), low = vec3(1.0), high = vec3(0.0);
  for (int y = 0; y < 4; y++) {
    float w = y == 0 ? wy.x : y == 1 ? wy.y : y == 2 ? wy.z : wy.w;
    vec2 row = p + vec2(0.0, float(y) - 1.0);
    vec3 a = at(row - vec2(1.0, 0.0)), b = at(row), c = at(row + vec2(1.0, 0.0)), d = at(row + vec2(2.0, 0.0));
    sum += w * (wx.x * a + wx.y * b + wx.z * c + wx.w * d);
    low = min(low, min(min(a, b), min(c, d)));
    high = max(high, max(max(a, b), max(c, d)));
  }
  // Steeper between the darkest and the lightest colour around, but only where they
  // are far apart, so shades stay smooth. Never beyond them, so no halos.
  vec3 range = high - low, middle = 0.5 * (low + high);
  float scale = OutputSize.y / InputSize.y;
  vec3 steep = 1.0 + clamp(scale, 0.6, 2.0) * smoothstep(0.1, 0.5, range);
  FragColor = vec4(clamp(middle + (sum - middle) * steep, low, high), 1.0);
}
#endif
`;

const text = (value) => ({ type: "text", value });

/** For EJS_shaders. `fine` is whether the core already draws finer textures. */
export function filters(fine) {
  return {
    [SHARP]: {
      shader: text("shaders = 1\nshader0 = sharp.glsl\nfilter_linear0 = false\n"),
      resources: [{ name: "sharp.glsl", ...text(fine ? SHARPEN : REDRAW) }],
    },
  };
}
