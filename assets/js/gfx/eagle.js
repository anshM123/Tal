/* Talon — the interceptor.
 *
 * A large raptor, generated the same way everything else on this site is: from
 * parameters, in code, at runtime. Three-segment wings with individually posed
 * remiges, a fanning tail, and feet that open and close — because the catch is
 * the whole point, and a bird that catches something has to have real feet.
 *
 * Frame: +X forward (the direction it is flying), +Y up, +Z starboard.
 * Span 3.3 m tip to tip, body 1.35 m nose to tail base.
 *
 * It appears exactly once.
 */

import { merge, loft, naca4, roundedBox, cylinder, sphere, tube, xform, translate, scaleGeo, bakeAO } from '../lib/geo.js';
import { meshFromGeometry } from '../lib/gl.js';
import { m4, trs, mul, hexToLinear, clamp, lerp, smoothstep } from '../lib/m4.js';
import { fbm1 } from '../lib/rand.js';

/* --- plumage and horn. The only warm colour on the whole site, used once. --- */
const MAT = {
  plume:  { base: hexToLinear('#0c0a08'), rough: 0.74, metal: 0.0, rimCol: hexToLinear('#9d7448'), rimI: 0.055 },
  mantle: { base: hexToLinear('#120e09'), rough: 0.78, metal: 0.0, rimCol: hexToLinear('#a67f52'), rimI: 0.050 },
  remex:  { base: hexToLinear('#0a0908'), rough: 0.58, metal: 0.02, rimCol: hexToLinear('#a67f5a'), rimI: 0.070 },
  beak:   { base: hexToLinear('#26231f'), rough: 0.26, metal: 0.06, rimCol: hexToLinear('#a89880'), rimI: 0.045 },
  cere:   { base: hexToLinear('#7d5a1e'), rough: 0.56, metal: 0.0, rimCol: hexToLinear('#e0b566'), rimI: 0.10 },
  foot:   { base: hexToLinear('#5f4818'), rough: 0.50, metal: 0.0, rimCol: hexToLinear('#e6c070'), rimI: 0.12 },
  talon:  { base: hexToLinear('#0c0b0a'), rough: 0.18, metal: 0.06, rimCol: hexToLinear('#c2ccd4'), rimI: 0.13 },
  eye:    { base: hexToLinear('#0a0806'), rough: 0.05, metal: 0.0, emis: hexToLinear('#7a5220'), emisI: 0.18, rimCol: hexToLinear('#ffd9a0'), rimI: 0.30 },
};
MAT.nape = { base: hexToLinear('#291d0f'), rough: 0.68, metal: 0.0, rimCol: hexToLinear('#a87e44'), rimI: 0.075 };

/* --- skeleton lengths (metres) --- */
const SK = {
  shoulder: [0.05, 0.105, 0.105],   // x, y, |z|
  arm: 0.38, fore: 0.42, hand: 0.24,
  hip: [-0.045, -0.135, 0.060],
  thigh: 0.115, tarsus: 0.235, toe: 0.175, claw: 0.105,
  tailBase: [-0.52, 0.03, 0], rectrix: 0.60,
};

/* the seven visible primaries, as fractions of the canonical feather length */
const PRIM = [0.74, 0.86, 0.96, 1.0, 0.97, 0.88, 0.76];

/* ------------------------------------------------------------------ */
/* geometry helpers                                                     */
/* ------------------------------------------------------------------ */

function clone(g) {
  return {
    position: new Float32Array(g.position), normal: new Float32Array(g.normal),
    uv: new Float32Array(g.uv), aux: new Float32Array(g.aux), index: new Uint32Array(g.index),
  };
}
const mirrored = (g) => scaleGeo(clone(g), 1, 1, -1);

/* A feather: a cambered, tapered blade with a rachis ridge, built along +X with
   its calamus at the origin. Real remiges are asymmetric — narrow leading vane,
   wide trailing vane — and that asymmetry is what makes the slotted tips read. */
function feather({ len = 0.60, wid = 0.052, thick = 0.0075, camber = 0.030, asym = 0.30, tip = 0.10, seg = 14 } = {}) {
  const R = 12;
  const sections = [];
  for (let s = 0; s <= seg; s++) {
    const f = s / seg;
    /* planform: narrow at the calamus, full by a quarter span, tapering to the tip */
    const w = wid * (f < 0.22 ? lerp(0.24, 1.0, smoothstep(0, 0.22, f))
      : lerp(1.0, tip, Math.pow(smoothstep(0.22, 1.0, f), 1.45)));
    const th = thick * lerp(1.0, 0.28, f);
    const y0 = camber * f * f;                     // the whole feather curves upward
    const z0 = -asym * (w - wid * tip);            // leading vane is the narrow one
    const ring = [];
    for (let r = 0; r < R; r++) {
      const a = (r / R) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const z = w * ca;
      /* the rachis is a thickened spine down the middle of an otherwise thin vane */
      const spine = 0.30 + 0.70 * Math.exp(-((z / (0.26 * w + 1e-4)) ** 2));
      ring.push([f * len, y0 + th * sa * spine, z0 + z]);
    }
    sections.push(ring);
  }
  return loft(sections, { closedRing: true, capStart: true, capEnd: true });
}

/* A superelliptic body station. */
function ring(x, w, h, p, yoff, n = 18) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
    const py = Math.sign(s) * Math.pow(Math.abs(s), 2 / p) * h;
    const pz = Math.sign(c) * Math.pow(Math.abs(c), 2 / p) * w;
    out.push([x, yoff + py, pz]);
  }
  return out;
}

/* torso: deep keeled breast, narrow hips, the shape of something built to carry load */
function torso() {
  const st = [
    [-0.56, 0.045, 0.048, 3.0, 0.020],
    [-0.46, 0.082, 0.088, 2.9, 0.010],
    [-0.34, 0.116, 0.126, 2.7, -0.004],
    [-0.20, 0.148, 0.163, 2.6, -0.020],
    [-0.06, 0.168, 0.190, 2.5, -0.036],
    [0.08, 0.172, 0.196, 2.4, -0.042],
    [0.20, 0.158, 0.180, 2.4, -0.030],
    [0.30, 0.130, 0.146, 2.5, -0.006],
    [0.38, 0.100, 0.108, 2.7, 0.024],
    [0.44, 0.078, 0.082, 2.9, 0.052],
  ];
  return loft(st.map(([x, w, h, p, y]) => ring(x, w, h, p, y)), { capStart: true, capEnd: true });
}

/* Scapulars, back coverts and upper-tail coverts. Without these the torso reads as
   a smooth solid; with them it reads as something covered in feathers. */
function bodyCoverts() {
  const parts = [];
  for (const side of [-1, 1]) {
    /* scapulars: the long feathers that bridge the shoulder to the wing */
    for (let i = 0; i < 6; i++) {
      const f = i / 5;
      const len = lerp(0.26, 0.17, f), wid = lerp(0.052, 0.040, f);
      const fe = feather({ len, wid, thick: 0.005, camber: 0.012, asym: 0.16, tip: 0.62, seg: 7 });
      xform(fe, trs(m4(), 0.05 - 0.09 * f, 0.146 - 0.040 * f, side * (0.078 + 0.048 * f),
        side * (0.55 + 0.45 * f), Math.PI - side * (0.20 + 0.14 * f), 0.02 - 0.04 * f));
      parts.push(fe);
    }
    /* two rows of back coverts down the mantle */
    for (let r = 0; r < 2; r++) for (let i = 0; i < 5; i++) {
      const f = i / 4;
      const fe = feather({ len: 0.19 - 0.03 * r, wid: 0.036, thick: 0.005, camber: 0.010, asym: 0.12, tip: 0.55, seg: 6 });
      xform(fe, trs(m4(), 0.02 - 0.36 * f, 0.168 - 0.052 * f - 0.006 * r, side * (0.030 + 0.042 * r),
        side * (0.16 + 0.20 * r), Math.PI - side * 0.16, -0.05));
      parts.push(fe);
    }
  }
  /* upper-tail coverts, which is what the tail actually emerges from */
  for (let i = 0; i < 7; i++) {
    const f = (i - 3) / 3;
    const fe = feather({ len: 0.24 - 0.05 * Math.abs(f), wid: 0.040, thick: 0.005, camber: 0.010, asym: 0.1, tip: 0.6, seg: 6 });
    xform(fe, trs(m4(), -0.40, 0.088 - 0.020 * Math.abs(f), f * 0.038, f * 0.30, Math.PI + f * 0.22, -0.02));
    parts.push(fe);
  }
  return merge(parts);
}

/* neck and head, with the brow ridge that gives a raptor its expression */
function head() {
  const st = [
    [0.34, 0.122, 0.132, 2.6, -0.002],
    [0.39, 0.106, 0.116, 2.7, 0.030],
    [0.44, 0.090, 0.098, 2.8, 0.062],
    [0.495, 0.082, 0.090, 2.8, 0.092],
    [0.545, 0.080, 0.088, 2.7, 0.114],
    [0.590, 0.077, 0.082, 2.6, 0.126],
    [0.625, 0.066, 0.066, 2.6, 0.130],
    [0.650, 0.052, 0.049, 2.7, 0.126],
    [0.665, 0.040, 0.036, 2.8, 0.120],
  ];
  const g = loft(st.map(([x, w, h, p, y]) => ring(x, w, h, p, y)), { capStart: true, capEnd: true });
  /* brow ridges: a supraorbital shelf over each eye */
  const brows = [];
  for (const s of [-1, 1]) {
    const b = roundedBox(0.085, 0.020, 0.030, 0.008, 2);
    xform(b, trs(m4(), 0.610, 0.150, s * 0.056, s * 0.30, 0, -0.16));
    brows.push(b);
  }
  /* hackles: the lanceolate nape feathers that break the neck-to-shoulder line */
  const hk = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const up = Math.cos(a) * 0.5 + 0.5;            // denser and longer over the nape
    const f = feather({ len: 0.13 + 0.07 * up, wid: 0.021, thick: 0.005, camber: 0.012, asym: 0.1, tip: 0.30, seg: 6 });
    xform(f, trs(m4(), 0.455 + 0.02 * up, 0.062 + 0.072 * Math.cos(a), 0.076 * Math.sin(a),
      Math.cos(a) * 0.25, Math.PI - 0.30 - 0.5 * Math.sin(a) * 0, -0.55 - 0.5 * up));
    hk.push(f);
  }
  return { skull: merge([g, ...brows]), hackle: merge(hk) };
}

/* the beak: a hooked upper mandible over a shorter lower one */
function beak() {
  const st = [];
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const f = i / N;
    const x = 0.650 + 0.150 * f;
    /* the hook: straight, then it turns down hard over the last third */
    const drop = 0.086 * Math.pow(smoothstep(0.30, 1.0, f), 1.7);
    const w = 0.046 * (1 - 0.88 * f * f);
    const h = 0.062 * (1 - 0.74 * f);
    st.push(ring(x, w, h, 2.3, 0.108 - drop, 14));
  }
  return loft(st, { capStart: true, capEnd: true });
}
function mandible() {
  const st = [];
  const N = 8;
  for (let i = 0; i <= N; i++) {
    const f = i / N;
    st.push(ring(0.650 + 0.104 * f, 0.034 * (1 - 0.74 * f), 0.026 * (1 - 0.5 * f), 2.4, 0.070 - 0.012 * f, 12));
  }
  return loft(st, { capStart: true, capEnd: true });
}

/* wing segments. Each is the bone plus the feather group that rides on it, so the
   arm carries its coverts and the forearm carries the secondaries. */
function armSegment(len, r0, r1) {
  const st = [];
  for (let i = 0; i <= 6; i++) {
    const f = i / 6;
    st.push(ring(0, lerp(r0, r1, f) * 1.35, lerp(r0, r1, f), 2.4, 0, 10).map(([, y, z]) => [z, y, f * len]));
  }
  return loft(st, { capStart: true, capEnd: true });
}

/* A wing segment as one continuous cambered surface, built from a real airfoil with
   a chord distribution and a scalloped trailing edge. A bird's inner wing is a
   surface, not a stack of separate blades — the separation only matters at the tips,
   and those are the primaries, which are modelled individually. */
function wingPanel({ len, c0, c1, code = '4409', nSpan = 30, scallop = 0.055, scallopN = 8, sweep = 0.22, twist0 = 0, twist1 = -0.06, thick = 1, inb = 0 }) {
  const prof = naca4(code, 16);
  const sections = [];
  for (let i = 0; i <= nSpan; i++) {
    /* each panel starts a little inboard of its joint so the segments overlap
       through a bend instead of opening a wedge */
    const f = lerp(-inb / len, 1, i / nSpan);
    /* the trailing edge scallops once per feather */
    const saw = 1 + scallop * (Math.abs(((f * scallopN) % 1) * 2 - 1) - 0.45);
    const c = lerp(c0, c1, f) * saw;
    const tw = lerp(twist0, twist1, f);
    const dx = -f * len * Math.tan(sweep);
    const ct = Math.cos(tw), st = Math.sin(tw);
    sections.push(prof.map(([px, py]) => {
      const x0 = -px * c, y0 = py * c * thick;
      return [x0 * ct - y0 * st + dx, x0 * st + y0 * ct, f * len];
    }));
  }
  return loft(sections, { closedRing: true, capStart: true, capEnd: true });
}

/* A row of overlapping feathers along a wing segment. The trailing edge scallops
   because each feather narrows toward its tip, which is what a wing actually does. */
function vane({ len, chord0, chord1, count, camber = 0.06, sweep = 0.22, thick = 0.009, over = 1.7, tip = 0.46, drop = 0.10 }) {
  const parts = [];
  const spacing = len / Math.max(1, count - 1);
  for (let i = 0; i < count; i++) {
    const f = count === 1 ? 0 : i / (count - 1);
    const c = lerp(chord0, chord1, f);
    const fe = feather({ len: c, wid: spacing * over * 0.5, thick, camber: camber * c, asym: 0.18, tip, seg: 9 });
    xform(fe, trs(m4(), -0.010, -0.008 - 0.0015 * i, f * len,
      drop + 0.16 * f, Math.PI - sweep - 0.20 * f, 0.03 + 0.06 * f));
    parts.push(fe);
  }
  return merge(parts);
}

/* the foot: four toes, three forward and a hallux behind, each ending in a claw
   that is genuinely curved rather than a cone with a point on it */
function toe(len, r) {
  const pts = [];
  const N = 9;
  for (let i = 0; i <= N; i++) {
    const f = i / N;
    pts.push([f * len, -0.020 * f * f - 0.006 * f, 0]);
  }
  return tube(pts, (t) => r * lerp(1.0, 0.62, t), 8);
}
function claw(len, r) {
  const pts = [];
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const f = i / N;
    const a = f * 1.85;               // just over a quarter turn: the raptor curve
    pts.push([Math.sin(a) * len * 0.72, -(1 - Math.cos(a)) * len * 0.72, 0]);
  }
  return tube(pts, (t) => r * Math.pow(1 - t, 0.62), 8);
}

/* ------------------------------------------------------------------ */
/* the interception path                                                */
/* ------------------------------------------------------------------ */

/* Control points relative to the catch, in metres. The bird comes in from behind
   and above along the row, so the aircraft is between it and the camera for most
   of the descent and the wingspan opens across the frame at the flare. */
const K = [
  [-31.0, 17.5, -10.5],
  [-16.5, 6.60, -5.20],
  [-5.20, 1.55, -0.95],
  [0.0, 0.68, 0.0],
];
const K2 = [
  [0.0, 0.68, 0.0],
  [5.4, 1.9, 0.9],
  [11.0, 5.6, 3.2],
  [16.5, 10.4, 5.6],
];

function bez(P, s, o) {
  const t = 1 - s;
  const a = t * t * t, b = 3 * t * t * s, c = 3 * t * s * s, d = s * s * s;
  o[0] = a * P[0][0] + b * P[1][0] + c * P[2][0] + d * P[3][0];
  o[1] = a * P[0][1] + b * P[1][1] + c * P[2][1] + d * P[3][1];
  o[2] = a * P[0][2] + b * P[1][2] + c * P[2][2] + d * P[3][2];
  return o;
}
function bezD(P, s, o) {
  const t = 1 - s;
  const a = 3 * t * t, b = 6 * t * s, c = 3 * s * s;
  for (let i = 0; i < 3; i++) o[i] = a * (P[1][i] - P[0][i]) + b * (P[2][i] - P[1][i]) + c * (P[3][i] - P[2][i]);
  return o;
}

const _p = new Float32Array(3), _d = new Float32Array(3);

/* u in [0,1]: the stoop, the flare and the catch. u in [1,2]: carrying it away. */
export function eaglePose(u, catchPoint, time = 0) {
  const uu = clamp(u, 0, 2);
  const s0 = clamp(uu, 0, 1);
  const s1 = clamp(uu - 1, 0, 1);

  if (uu <= 1) { bez(K, s0, _p); bezD(K, s0, _d); }
  else { bez(K2, s1, _p); bezD(K2, s1, _d); }

  const pos = [catchPoint[0] + _p[0], catchPoint[1] + _p[1], catchPoint[2] + _p[2]];
  const dl = Math.hypot(_d[0], _d[1], _d[2]) || 1;
  const yaw = Math.atan2(_d[2], _d[0]);
  const pitch = Math.asin(clamp(_d[1] / dl, -1, 1));

  /* --- phases ---
     stoop: wings folded into a teardrop, everything tucked
     flare: wings and tail thrown open, feet swung forward, toes spread
     catch: toes close; the wings hold high
     carry: a slow, heavy wingbeat */
  const flare = smoothstep(0.46, 0.90, s0);
  const grab = smoothstep(0.90, 1.0, s0);
  const carry = uu > 1 ? smoothstep(0, 0.22, s1) : 0;
  const beat = Math.sin(s1 * Math.PI * 3.4);
  const beatAmp = carry * 0.42;

  const flutter = (k) => 0.03 * fbm1(time * 2.2 + k * 5.3, 2);

  const sweep = lerp(lerp(1.06, -0.30, flare), -0.06 + 0.12 * beat, carry);
  const dihedral = lerp(lerp(-0.34, 0.58, flare), 0.26 + beatAmp * beat, carry) + 0.14 * grab;
  const elbow = lerp(lerp(1.62, 0.12, flare), 0.24 - 0.12 * beat, carry);
  const wrist = lerp(lerp(1.05, 0.06, flare), 0.16 - 0.10 * beat, carry);
  const twist = lerp(lerp(0.10, -0.30, flare), -0.12 - 0.20 * beat, carry);
  const spread = lerp(lerp(0.05, 1.0, flare), 0.72, carry);

  return {
    pos, yaw, pitch,
    roll: lerp(-0.22, 0.10, flare) * (1 - carry) + carry * 0.06 * beat,
    wing: { sweep, dihedral, elbow, wrist, twist, spread, flutter },
    tail: { spread: lerp(lerp(0.10, 1.0, flare), 0.45, carry), pitch: lerp(lerp(-0.06, 0.62, flare), 0.10, carry) },
    leg: {
      extend: lerp(lerp(0.02, 1.0, smoothstep(0.54, 0.94, s0)), 0.18, carry),
      splay: lerp(0.05, 0.30, flare) * (1 - carry * 0.7),
      toe: lerp(lerp(0.05, 1.0, smoothstep(0.60, 0.88, s0)), 0.0, grab),
    },
    head: { pitch: lerp(-0.16, -0.44, flare) * (1 - carry) - carry * 0.10, yaw: 0.05 * fbm1(time * 0.8, 2) },
    t: time, u: uu, flare, grab, carry,
  };
}

/* Where the talons are, in the eagle's own frame — the director uses this to hang
   the aircraft under the feet once it has been caught. */
export const FOOT_LOCAL = [SK.hip[0] - 0.10, SK.hip[1] - SK.thigh - SK.tarsus - 0.06, 0];

/* ------------------------------------------------------------------ */
/* build                                                                */
/* ------------------------------------------------------------------ */

export function createEagle(gl, { quality = 2 } = {}) {
  const gBody = merge([torso(), bodyCoverts()]);
  const gHeadParts = head();
  const gHead = gHeadParts.skull;
  const gHackle = gHeadParts.hackle;
  const gBeak = beak();
  const gMand = mandible();

  /* eyes */
  const eyes = [];
  for (const s of [-1, 1]) {
    const e = sphere(0.0135, 14, 10);
    translate(e, 0.626, 0.132, s * 0.060);
    eyes.push(e);
  }

  /* --- wing segments, built for the starboard side then mirrored --- */
  /* One continuous planform across three bones: broad at the shoulder, widest at
     the elbow, tapering to the wrist. The coverts close the top surface. */
  /* One continuous planform across three bones: broad at the shoulder, widest at
     the elbow, tapering to the wrist, then seven slotted primaries. */
  const armR = merge([
    wingPanel({ len: SK.arm, c0: 0.30, c1: 0.46, code: '4411', sweep: 0.02, scallopN: 5, twist1: -0.02, inb: 0.11 }),
    /* tertials: the long feathers that lie back over the body */
    vane({ len: SK.arm * 0.5, chord0: 0.40, chord1: 0.34, count: 3, sweep: 0.62, thick: 0.008, over: 3.0, tip: 0.55, drop: 0.02 }),
  ]);
  const foreR = wingPanel({ len: SK.fore, c0: 0.46, c1: 0.34, code: '4409', sweep: 0.03, scallopN: 9, twist0: -0.02, twist1: -0.08, inb: 0.10 });
  const handR = wingPanel({ len: SK.hand, c0: 0.34, c1: 0.19, code: '4406', sweep: 0.06, scallopN: 5, twist0: -0.08, twist1: -0.16, inb: 0.09 });

  /* --- legs --- */
  const thighR = (() => {
    /* a tapered feathered trouser pointing down */
    const st2 = [];
    for (let i = 0; i <= 6; i++) {
      const f = i / 6;
      const r = lerp(0.075, 0.038, f);
      const rr = ring(0, r, r * 1.05, 2.6, 0, 12);
      st2.push(rr.map(([, y, z]) => [z * 0.9, -f * SK.thigh, y]));
    }
    return loft(st2, { capStart: true, capEnd: true });
  })();
  const tarsusR = (() => {
    const st = [];
    for (let i = 0; i <= 5; i++) {
      const f = i / 5;
      const r = lerp(0.030, 0.026, f);
      const rr = ring(0, r, r, 2.2, 0, 10);
      st.push(rr.map(([, y, z]) => [z, -f * SK.tarsus, y]));
    }
    return loft(st, { capStart: true, capEnd: true });
  })();
  const footR = (() => {
    const pad = sphere(0.040, 12, 8);
    scaleGeo(pad, 1.15, 0.72, 1.0);
    return pad;
  })();

  const gToe = toe(SK.toe, 0.0165);
  const gClaw = claw(SK.claw, 0.0125);
  const gPrim = feather({ len: 0.62, wid: 0.085, thick: 0.009, camber: 0.055, asym: 0.34, tip: 0.24, seg: 15 });
  const gRect = feather({ len: SK.rectrix, wid: 0.080, thick: 0.007, camber: 0.018, asym: 0.10, tip: 0.86, seg: 12 });

  /* a light ambient-occlusion bake on the solid parts only: the feathers are thin
     sheets in open air and would gain nothing from it */
  if (quality > 0) {
    bakeAO([gBody, gHead, gBeak, gMand, gHackle], merge([gBody, gHead, gBeak, gMand]),
      { res: 56, rays: 10, radius: 0.22, strength: 0.8 });
  }

  const meshes = {
    body: meshFromGeometry(gl, gBody),
    head: meshFromGeometry(gl, gHead),
    hackle: meshFromGeometry(gl, gHackle),
    beak: meshFromGeometry(gl, gBeak),
    mand: meshFromGeometry(gl, gMand),
    eyes: meshFromGeometry(gl, merge(eyes)),
    armR: meshFromGeometry(gl, armR), armL: meshFromGeometry(gl, mirrored(armR)),
    foreR: meshFromGeometry(gl, foreR), foreL: meshFromGeometry(gl, mirrored(foreR)),
    handR: meshFromGeometry(gl, handR), handL: meshFromGeometry(gl, mirrored(handR)),
    thighR: meshFromGeometry(gl, thighR), thighL: meshFromGeometry(gl, mirrored(thighR)),
    tarsus: meshFromGeometry(gl, tarsusR),
    foot: meshFromGeometry(gl, footR),
    toe: meshFromGeometry(gl, gToe),
    claw: meshFromGeometry(gl, gClaw),
    prim: meshFromGeometry(gl, gPrim),
    rect: meshFromGeometry(gl, gRect),
  };

  /* --- matrix pool: the whole bird is laid out into this list every frame --- */
  const POOL = [];
  for (let i = 0; i < 96; i++) POOL.push(m4());
  const T = m4(), W = m4(), W2 = m4(), W3 = m4();
  const parts = [];
  let np = 0;
  function push(mesh, mat, m) {
    if (np < POOL.length) { POOL[np].set(m); parts[np] = { mesh, mat, model: POOL[np] }; np++; }
  }

  const root = m4();

  function layout(p) {
    np = 0;
    trs(root, p.pos[0], p.pos[1], p.pos[2], -p.roll, p.yaw, -p.pitch);

    push(meshes.body, MAT.plume, root);
    push(meshes.head, MAT.plume, root);
    push(meshes.hackle, MAT.nape, root);
    push(meshes.beak, MAT.beak, root);
    push(meshes.mand, MAT.beak, root);
    push(meshes.eyes, MAT.eye, root);

    /* --- tail: twelve rectrices fanning from the same point --- */
    const tb = p.tail;
    for (let i = 0; i < 12; i++) {
      const f = (i - 5.5) / 5.5;
      const a = f * (0.08 + tb.spread * 0.40);
      const len = 1 - 0.16 * f * f;
      mul(W, root, trs(T, SK.tailBase[0], SK.tailBase[1] - 0.004 * Math.abs(f), SK.tailBase[2],
        f * 0.16 * tb.spread, Math.PI + a, -tb.pitch - 0.05 * (1 - Math.abs(f)), len, 1, 1));
      push(meshes.rect, MAT.remex, W);
    }

    /* --- wings --- */
    const wg = p.wing;
    for (const side of [1, -1]) {
      const S = side > 0 ? 'R' : 'L';
      /* shoulder */
      mul(W, root, trs(T, SK.shoulder[0], SK.shoulder[1], side * SK.shoulder[2],
        side * wg.dihedral, side * wg.sweep, wg.twist));
      push(meshes['arm' + S], MAT.mantle, W);

      /* elbow */
      mul(W2, W, trs(T, 0, 0, side * SK.arm, side * (wg.elbow * 0.22), side * wg.elbow, wg.twist * 0.5));
      push(meshes['fore' + S], MAT.remex, W2);

      /* wrist */
      mul(W3, W2, trs(T, 0, 0, side * SK.fore, side * (wg.wrist * 0.30), side * wg.wrist, wg.twist * 0.4));
      push(meshes['hand' + S], MAT.remex, W3);

      /* primaries, posed one at a time off the hand */
      for (let i = 0; i < PRIM.length; i++) {
        const f = i / (PRIM.length - 1);
        const fl = wg.flutter(i + (side > 0 ? 0 : 9));
        /* primaries radiate outward and back from the hand; folded, they lie along
           the body, and opening the wing swings them forward into a slotted fan */
        const back = lerp(1.46, 0.92 - 0.66 * f, wg.spread);
        const plan = Math.PI / 2 + back;
        const curl = -(wg.spread * (0.07 + 0.34 * f) + fl);
        mul(W, W3, trs(T,
          0.012 - 0.030 * f, -0.004 + 0.010 * f, side * (SK.hand * (0.24 + 0.72 * f)),
          side * (0.10 + wg.spread * (0.05 + 0.22 * f)) + fl,
          side * plan,
          curl,
          PRIM[i], 1, 1));
        push(meshes.prim, MAT.remex, W);
      }
    }

    /* --- legs and feet --- */
    const lg = p.leg;
    for (const side of [1, -1]) {
      const S = side > 0 ? 'R' : 'L';
      const swing = lerp(1.04, -1.02, lg.extend);       // tucked up under the tail, then thrown forward
      mul(W, root, trs(T, SK.hip[0], SK.hip[1], side * SK.hip[2], side * lg.splay, 0, swing));
      push(meshes['thigh' + S], MAT.plume, W);

      const knee = lerp(2.30, 0.26, lg.extend);          // folded right up, then straightened
      mul(W2, W, trs(T, 0, -SK.thigh, 0, side * lg.splay * 0.5, 0, knee));
      push(meshes.tarsus, MAT.foot, W2);

      mul(W3, W2, trs(T, 0, -SK.tarsus, 0, 0, 0, lerp(0.5, -0.10, lg.extend)));
      push(meshes.foot, MAT.foot, W3);

      /* four toes: three forward, one behind, opening and then closing */
      const TOE = [[-0.52, 1.0], [-0.02, 1.06], [0.50, 0.94], [Math.PI, 0.86]];
      for (let i = 0; i < 4; i++) {
        const [a0, ln] = TOE[i];
        const open = lg.toe;
        const droop = lerp(1.34, 0.10, open);            // closed: curled under. open: reaching
        const spreadA = a0 * lerp(0.55, 1.15, open);
        mul(W, W3, trs(T, 0, -0.014, 0, 0, side * spreadA, droop, ln, 1, 1));
        push(meshes.toe, MAT.foot, W);
        mul(W2, W, trs(T, SK.toe * ln, -0.020 * ln, 0, 0, 0, lerp(1.72, 0.42, open)));
        push(meshes.claw, MAT.talon, W2);
      }
    }
    return np;
  }

  /* Ghosts: two extra passes a few milliseconds back along the path, at low opacity.
     A stooping bird is moving fast enough that a single sharp frame looks wrong. */
  function draw(stage, p, o = {}) {
    const n = layout(p);
    stage.beginSurfacePass();
    const op = o.opacity ?? 1;
    for (let i = 0; i < n; i++) stage.drawSurface(parts[i].mesh, parts[i].model, { ...parts[i].mat, opacity: op });
  }

  function drawBlurred(stage, p, catchPoint, o = {}) {
    const op = o.opacity ?? 1;
    const ghosts = (o.ghosts ?? (quality > 1 ? 2 : 0));
    const speed = smoothstep(0.72, 0.10, Math.abs(p.u - 1));   // fastest mid-stoop
    if (ghosts > 0 && speed > 0.02 && op > 0.2) {
      for (let g = ghosts; g >= 1; g--) {
        const back = eaglePose(p.u - g * 0.022 * speed, catchPoint, p.t);
        const n = layout(back);
        stage.beginSurfacePass();
        const a = op * 0.20 * speed / g;
        for (let i = 0; i < n; i++) stage.drawSurface(parts[i].mesh, parts[i].model, { ...parts[i].mat, opacity: a });
      }
    }
    draw(stage, p, o);
  }

  function shadow(stage, prog, p) {
    layout(p);
    /* only the body and the three wing segments cast — the feathers individually
       would cost more than the shadow is worth */
    for (let i = 0; i < np; i++) {
      const m = parts[i].mesh;
      if (m === meshes.body || m === meshes.armR || m === meshes.armL ||
        m === meshes.foreR || m === meshes.foreL || m === meshes.handR || m === meshes.handL) {
        stage.shadowDraw(prog, m, parts[i].model);
      }
    }
  }

  return { meshes, MAT, layout, draw, drawBlurred, shadow, parts, get count() { return np; } };
}
