/* Talon — the film.
 *
 * Scroll position is time. Every act is a pure function of scroll, so scrolling
 * backwards runs the simulation backwards; nothing is triggered, everything is
 * evaluated. One continuous journey: a solar array at last light, an aircraft that
 * loses its pose estimate over the glass, the interception, and then the system
 * that makes sure it does not happen twice.
 */

import { createStage, LineSystem, PointSystem, Ribbon } from './gfx/core.js';
import { createAircraft } from './gfx/aircraft.js';
import { createSolarFarm, FARM, rowTopY, rowTopZ } from './gfx/solar.js';
import { createEagle, eaglePose, FOOT_LOCAL } from './gfx/eagle.js';
import { createTunnel, createRail, TUNNEL, RAILWAY } from './gfx/corridors.js';
import { createField, createCausal, createVault, createLoop, STATION, COL } from './gfx/systems.js';
import { simulate, lerpAt, INCIDENT, STACKS, RANGE, AXES } from './sim/flight.js';
import { simulateHover, HOVER, TUNE, PANEL, CATCH_GAP, EDGE_Z, EDGE_Y } from './sim/hover.js';
import { buildFailureSpace } from './sim/scenarios.js';
import { Labels, Hud, buildAxes, buildLadder, buildChain, buildDelta, buildGates, buildBudget } from './ui/hud.js';
import { m4, trs, mul, v3, clamp, lerp, smoothstep, smootherstep, damp, easeInOut, easeOut, easeOutQuint, hexToLinear } from './lib/m4.js';
import { makeRng, fbm1 } from './lib/rand.js';

const html = document.documentElement;
const QS0 = new URLSearchParams(location.search);

const BUILD = '2026-08-05 · interception';
window.__talonBuild = BUILD;
console.info('[Talon] build ' + BUILD);
const stamp = document.getElementById('fps-note');
if (stamp) stamp.textContent = 'Build ' + BUILD;

/* Three presentations, not two:
     film   — the full scroll film with eased camera moves and idle animation
     calm   — the same scene, but nothing moves on its own: no easing, no idle motion
     static — no canvas at all; an ordinary document */
const osReduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MODES = ['film', 'calm', 'static'];
function readPref() {
  const q = QS0.get('motion');
  if (q === '1' || q === 'film') return 'film';
  if (q === '0' || q === 'static') return 'static';
  if (q === 'calm') return 'calm';
  try { const v = localStorage.getItem('talon-motion'); if (MODES.includes(v)) return v; } catch (e) { /* private mode */ }
  return osReduce ? 'calm' : 'film';
}
const MODE = readPref();

function setMotion(v) {
  try { localStorage.setItem('talon-motion', v); } catch (e) { /* ignore */ }
  location.href = location.pathname + '?motion=' + v;
}

/* ---------------------------------------------------------------- */
/* simulation first — the copy depends on it                          */
/* ---------------------------------------------------------------- */

/* the incident over the array */
const HOV = simulateHover({});
const HREC = HOV.rec;
const CI = HOV.catchIndex;
const T_CATCH = HREC.t[CI];
const CATCH_AT = [HREC.x[CI], HREC.y[CI], HREC.z[CI]];

/* the same aircraft with the corrected configuration: the estimator is gated on its
   own confidence, so the bias never gets the authority to fly the aircraft off station */
const HOV_OK = (() => {
  const saved = Object.assign({}, TUNE);
  Object.assign(TUNE, { anti: 0.30, decayDepth: 0.40, biasBase: -0.26, biasStep: 0.30, altBias: 0.20, velNoise: 0.22 });
  const r = simulateHover({});
  Object.assign(TUNE, saved);
  return r;
})();

/* the corridor model still drives the analysis half of the film */
const RUN_FAIL = simulate(INCIDENT, STACKS.incumbent, { dt: 0.02 });
const RUN_PASS = simulate(INCIDENT, STACKS.candidate, { dt: 0.02 });
const FS = buildFailureSpace({ count: MODE === 'static' ? 700 : MODE === 'calm' ? 1400 : 2200 });

const EV = HOV.events;
const CHAIN = [
  { t: EV.degraded, text: 'Pose confidence falls below 0.55 — the array stops providing trackable features', fail: 0 },
  { t: EV.drift, text: 'Lateral estimate acquires a bias; the aircraft leaves station believing it is holding', fail: 0 },
  { t: EV.sinking, text: 'Altitude estimate biased high — collective quietly reduced', fail: 0 },
  { t: EV.correct, text: 'Tracker re-anchors; perceived error changes sign and the controller commands full correction', fail: 0 },
  { t: EV.brink, text: 'Rolled disc loses lift — bank angle and sink rate increase together', fail: 0 },
  { t: T_CATCH, text: 'Rotor tip within 0.16 m of the panel surface', fail: 1 },
].filter((c) => c.t >= 0).sort((a, b) => a.t - b.t);

const DELTA_ROWS = [
  { label: 'Confidence floor to accept a pose update', a: 'none', b: '0.55' },
  { label: 'Velocity estimate trust under low confidence', a: 'full', b: 'gated' },
  { label: 'Lateral bias observer', a: 'off', b: 'on' },
  { label: 'Altitude source when pose degrades', a: 'fused', b: 'ranger only' },
  { label: 'Bank authority under degraded pose', a: '45°', b: '12°' },
];

const GATE_ROWS = [
  { label: 'Target failure — incumbent v27.4' },
  { label: 'Target failure — candidate v27.5' },
  { label: 'Regression sweep' },
  { label: 'Release gate' },
];

const el = {
  axes: document.getElementById('axes-list'),
  ladder: document.getElementById('ladder'),
  chain: document.getElementById('chain'),
  delta: document.getElementById('delta'),
  gates: document.getElementById('gates'),
  budget: document.getElementById('budget'),
  failMeta: document.getElementById('failure-meta'),
  catchT: document.getElementById('catch-t'),
  returnTag: document.getElementById('return-tag'),
};
buildAxes(el.axes, FS);
const ladderRows = buildLadder(el.ladder, FS) || [];
const chainRows = buildChain(el.chain, CHAIN) || [];
const deltaRows = buildDelta(el.delta, DELTA_ROWS) || [];
const gateRows = buildGates(el.gates, GATE_ROWS) || [];
const budget = buildBudget(el.budget);

if (el.failMeta) {
  const items = [
    ['Event', 'Rotor tip clearance', true],
    ['Station', 'array 07, row 14', false],
    ['Clearance', `${HREC.clear[CI].toFixed(2)} m`, true],
    ['Bank angle', `${Math.abs(HREC.roll[CI] * 57.2958).toFixed(0)}°`, false],
    ['Sink rate', `${Math.abs(HREC.sink[CI]).toFixed(2)} m/s`, false],
    ['Mission time', `T+${T_CATCH.toFixed(2)} s`, false],
  ];
  el.failMeta.innerHTML = items.map(([k, v, f]) => `<div><dt>${k}</dt><dd class="${f ? 'is-fail' : ''}">${v}</dd></div>`).join('');
}
if (el.catchT) el.catchT.textContent = `T+${T_CATCH.toFixed(2)} s`;
if (el.returnTag) el.returnTag.textContent = `Candidate active — ${STACKS.candidate.id}`;

/* ---------------------------------------------------------------- */
/* static presentation                                                */
/* ---------------------------------------------------------------- */
function goStatic(reason, detail) {
  html.dataset.mode = 'static';
  ladderRows.forEach((r) => (r.dataset.on = '1'));
  chainRows.forEach((r) => (r.dataset.on = '1'));
  deltaRows.forEach((r) => (r.dataset.on = '1'));
  gateRows.forEach((r, i) => {
    r.dataset.on = '1';
    r.dataset.r = i === 0 ? 'fail' : 'pass';
    r.querySelector('.gate__v').textContent = i === 0 ? 'FAIL' : 'PASS';
  });
  if (budget) { budget.bar.style.setProperty('--v', '0.62'); budget.val.textContent = '62% of allowance'; }
  document.querySelectorAll('.act__hold').forEach((h) => h.style.setProperty('--rev', '1'));
  console.info('[Talon] static presentation:', reason, detail || '');

  const box = document.createElement('div');
  box.className = 'fallback';
  if (reason === 'motion') {
    box.innerHTML = `<p class="fallback__t">You are reading the plain document version of this page.</p>
      <p class="fallback__d">The figures, the causal chain, the reduction ladder and the release gates below are still computed by the live model.</p>
      <button class="btn" type="button" data-motion="film">Run the full experience</button>`;
  } else {
    box.innerHTML = `<p class="fallback__t">This browser could not start WebGL2, so the flight is not running.</p>
      <p class="fallback__d">${detail ? String(detail).slice(0, 220) : 'No WebGL2 context was available.'}</p>
      <p class="fallback__d">Hardware acceleration may be disabled. In Chrome, check <b>chrome://gpu</b>; the site needs WebGL2 with a working GPU backend.</p>`;
  }
  const btn = box.querySelector('[data-motion]');
  if (btn) btn.addEventListener('click', () => setMotion(btn.dataset.motion));
  const film = document.getElementById('film');
  if (film) film.parentNode.insertBefore(box, film);
}

const canvas = document.getElementById('gl');
let stage = null, glError = null;
if (canvas && MODE !== 'static') {
  try {
    stage = createStage(canvas, { quality: 2 });
    if (!stage) glError = 'This browser did not provide a WebGL2 context.';
  } catch (e) {
    glError = (e && e.message) ? e.message : String(e);
    console.error('[Talon] renderer init failed', e);
    stage = null;
  }
}

/* ---------------------------------------------------------------- */
/* environment presets                                               */
/* ---------------------------------------------------------------- */
const SKY = {
  blue: { zenith: [0.010, 0.024, 0.072], horizon: [0.085, 0.115, 0.170], ground: [0.012, 0.013, 0.016], sunDir: [-0.855, 0.104, -0.507], sunCol: [0.95, 0.42, 0.17], haze: 0.45 },
  dark: { zenith: [0.0030, 0.0040, 0.0065], horizon: [0.0075, 0.0090, 0.0130], ground: [0.0028, 0.0030, 0.0038], sunDir: [-0.855, 0.104, -0.507], sunCol: [0.10, 0.06, 0.03], haze: 0.16 },
  dusk: { zenith: [0.006, 0.014, 0.040], horizon: [0.042, 0.052, 0.080], ground: [0.008, 0.009, 0.011], sunDir: [-0.90, 0.055, -0.42], sunCol: [0.62, 0.26, 0.10], haze: 0.36 },
  void: { zenith: [0.0016, 0.0022, 0.0038], horizon: [0.0030, 0.0040, 0.0062], ground: [0.0014, 0.0016, 0.0022], sunDir: [0.22, 0.62, 0.42], sunCol: [0.05, 0.06, 0.07], haze: 0.0 },
};
const LIT = {
  farm: { l0d: [-0.855, 0.104, -0.507], l0c: hexToLinear('#ffb877').map((v) => v * 3.1), l1d: [0.10, 1.0, 0.15], l1c: hexToLinear('#7ea6cc').map((v) => v * 0.85), l2d: [0.55, -0.65, 0.52], l2c: hexToLinear('#4a5a68').map((v) => v * 0.28) },
  tunnel: { l0d: [-0.4, 0.5, -0.76], l0c: hexToLinear('#ffcf9f').map((v) => v * 0.10), l1d: [0.10, 1.0, 0.15], l1c: hexToLinear('#8fb0c8').map((v) => v * 0.10), l2d: [0.55, -0.65, 0.52], l2c: hexToLinear('#4a5a68').map((v) => v * 0.06) },
  rail: { l0d: [-0.90, 0.055, -0.42], l0c: hexToLinear('#ffb070').map((v) => v * 1.35), l1d: [0.10, 1.0, 0.15], l1c: hexToLinear('#7ea6cc').map((v) => v * 0.62), l2d: [0.55, -0.65, 0.52], l2c: hexToLinear('#46545f').map((v) => v * 0.22) },
  system: { l0d: [-0.42, 0.72, 0.55], l0c: hexToLinear('#9fc4d8').map((v) => v * 1.05), l1d: [0.10, 1.0, 0.15], l1c: hexToLinear('#4d6c86').map((v) => v * 0.55), l2d: [0.55, -0.62, -0.52], l2c: hexToLinear('#2c3a46').map((v) => v * 0.5) },
};

if (MODE === 'static') goStatic('motion');
else if (!stage) goStatic('webgl', glError);
else boot();

/* ---------------------------------------------------------------- */
function boot() {
  const gl = stage.gl;
  const QS = new URLSearchParams(location.search);
  const isMobile = matchMedia('(max-width: 860px)').matches || innerWidth < 760;
  let quality = QS.has('q') ? +QS.get('q') : (isMobile ? 1 : 2);
  const dprCap = QS.has('dpr') ? +QS.get('dpr') : null;
  const CALM = MODE === 'calm';
  const SNAP = QS.has('snap') || CALM;
  const IDLE = CALM ? 0 : 1;
  stage.quality = quality;

  const aircraft = createAircraft(gl);
  const farm = createSolarFarm(gl, { quality });
  const eagle = createEagle(gl, { quality });
  const tunnel = createTunnel(gl, { quality });
  const rail = createRail(gl, { quality });
  const field = createField(gl, FS, { quality });
  const causal = createCausal(gl);
  const vault = createVault(gl);
  const loop = createLoop(gl);

  const labels = new Labels(document.getElementById('labels'));
  const hud = new Hud(document.getElementById('hud'));
  const hudEl = document.getElementById('hud');
  const scrim = document.getElementById('scrim');
  const stagenote = document.getElementById('stagenote');
  const nav = document.getElementById('nav');

  const flown = new Ribbon(gl, 320);

  /* repair distribution: variations generated around the minimal counterexample */
  const repairOrigin = [2400, 30, 0];
  const repairFan = (() => {
    const rng = makeRng(5150);
    const polys = [];
    for (let i = 0; i < 200; i++) {
      const a = rng.range(0, Math.PI * 2), b = Math.acos(rng.range(-1, 1));
      const r = rng.range(28, 150);
      const dx = Math.sin(b) * Math.cos(a), dy = Math.cos(b) * 0.55, dz = Math.sin(b) * Math.sin(a);
      const K = 6;
      const p = new Float32Array((K + 1) * 3);
      for (let k = 0; k <= K; k++) {
        const uu = k / K, e = easeOut(uu);
        p[k * 3] = repairOrigin[0] + dx * r * e;
        p[k * 3 + 1] = repairOrigin[1] + dy * r * e;
        p[k * 3 + 2] = repairOrigin[2] + dz * r * e;
      }
      polys.push({ pts: p, meta: [i / 200, 0, rng.next()] });
    }
    return new LineSystem(gl, polys);
  })();

  /* ---------------- scroll ---------------- */
  const acts = [...document.querySelectorAll('.act')].map((node) => ({
    node, id: node.dataset.act, top: 0, height: 1,
    hold: node.querySelector('.act__hold') || node.querySelector('.wrap'),
  }));

  function measure() {
    for (const a of acts) {
      const r = a.node.getBoundingClientRect();
      a.top = r.top + scrollY;
      a.height = a.node.offsetHeight;
    }
  }

  let scrollY = window.scrollY, scrollSmooth = scrollY, scrollVel = 0;

  /* ---------------- scene state ---------------- */
  const S = {
    hrec: HREC, hf: 0, frozen: 0,
    farm: 0, tunnel: 0, rail: 0, eagleU: -1, carried: 0,
    ac: 1, acReveal: 1, rpm: 0, acX: 0, acY: 0, acZ: 0, acRoll: 0, acPitch: 0, acYaw: 0, acFree: 0,
    field: 0, fieldRank: 1e9, fieldScan: -1e9, fieldDens: 0,
    causal: 0, causalPulse: -1, repair: 0, vault: 0, vaultTrace: 0, sweep: 0, channel: 0, budget: 0,
    loop: 0, loopPulse: 0, trail: 0,
    hud: 0, scrim: 1, note: 0, fogK: 0.0009, exposure: 1.15, bloom: 0.22, fade: 1,
    dofAmt: 0, dofFocus: 12, dofRange: 55,
    sky: SKY.blue, lit: LIT.farm, lampI: 1, shadow: 0,
    instr: 0, gate: [-1, -1, -1, -1], sweepPct: 0, ladderStage: -1, deltaStage: 0,
    side: 0, shiftX: 0, shiftY: 0, stack: STACKS.incumbent, dust: 0,
  };

  const cam = { pos: v3(0, 0, 0), target: v3(0, 0, 0), fov: 38, stiff: 6 };
  const camGoal = { pos: v3(0, 0, 0), target: v3(0, 0, 0), fov: 38 };
  let camInit = false;

  const setPose = (px, py, pz, tx, ty, tz, fov, stiff = 5.5) => {
    camGoal.pos[0] = px; camGoal.pos[1] = py; camGoal.pos[2] = pz;
    camGoal.target[0] = tx; camGoal.target[1] = ty; camGoal.target[2] = tz;
    /* a portrait viewport sees far less horizontally at the same vertical field, so
       narrow screens get a wider lens rather than a cropped composition */
    camGoal.fov = isNarrow ? Math.min(74, fov * 1.24) : fov;
    cam.stiff = stiff;
  };
  const lerpPose = (a, b, t) => {
    const e = smootherstep(0, 1, clamp(t, 0, 1));
    setPose(
      lerp(a[0], b[0], e), lerp(a[1], b[1], e), lerp(a[2], b[2], e),
      lerp(a[3], b[3], e), lerp(a[4], b[4], e), lerp(a[5], b[5], e),
      lerp(a[6], b[6], e), a[7] !== undefined ? lerp(a[7], b[7] ?? a[7], e) : 5.5,
    );
  };

  /* sample the hover record at a fractional index */
  const HK = ['x', 'y', 'z', 'roll', 'pitch', 'yaw', 'conf', 'bias', 'residual', 'clear', 'sink', 't', 'rollCmd'];
  const _hs = {};
  function hoverAt(rec, f) {
    const n = rec.n;
    const i0 = clamp(Math.floor(f), 0, n - 1), i1 = clamp(i0 + 1, 0, n - 1);
    const w = clamp(f - i0, 0, 1);
    for (const k of HK) _hs[k] = lerp(rec[k][i0], rec[k][i1], w);
    return _hs;
  }
  const hIndexAt = (rec, t) => clamp(t / rec.dt, 0, rec.n - 1);

  const IDX = {
    settle: hIndexAt(HREC, 3.6),
    drift1: hIndexAt(HREC, 9.2),
    dep1: hIndexAt(HREC, 11.3),
  };

  const EM = m4(), EO = m4(), M = m4(), M2 = m4(), I = trs(m4(), 0, 0, 0, 0, 0, 0);
  const eagleRoot = (p) => trs(EM, p.pos[0], p.pos[1], p.pos[2], -p.roll, p.yaw, -p.pitch);

  /* ---------------------------------------------------------------- */
  /* the acts                                                          */
  /* ---------------------------------------------------------------- */
  const ACTS = {
    /* --- 01 the array at last light --- */
    hero(u) {
      S.side = -1; S.shiftX = -0.24; S.shiftY = -0.18;
      S.farm = 1; S.hf = 0; S.rpm = smoothstep(0.1, 0.6, u);
      S.acReveal = smoothstep(0.0, 0.30, u);
      S.note = 0;
      S.scrim = 0.52; S.hud = 0; S.shadow = 1;
      S.dofAmt = lerp(0.55, 0.18, u); S.dofRange = 90;
      const s = hoverAt(HREC, 0);
      const e = easeInOut(u);
      const az = lerp(0.34, 0.62, e), d = lerp(38, 15, e), ey = lerp(0.105, 0.095, e);
      setPose(
        s.x + Math.cos(az) * d * Math.cos(ey), s.y + Math.sin(ey) * d + lerp(1.4, 0.6, e), s.z + Math.sin(az) * d * Math.cos(ey),
        s.x + lerp(5, 0.4, e), s.y - lerp(0.9, 0.20, e), s.z,
        lerp(30, 34, e), 3.2,
      );
      S.dofFocus = d;
    },

    /* --- 02 holding station --- */
    station(u) {
      S.side = -1; S.shiftX = -0.26; S.shiftY = -0.10;
      S.farm = 1; S.shadow = 1;
      S.hf = lerp(0, IDX.settle, easeInOut(u));
      S.rpm = 1; S.hud = smoothstep(0.25, 0.75, u); S.instr = u > 0.5 ? 1 : 0;
      S.scrim = 0.46; S.note = smoothstep(0.05, 0.35, u) * (1 - smoothstep(0.6, 0.85, u));
      S.dofAmt = 0.22; S.dofRange = 70;
      const s = hoverAt(HREC, S.hf);
      const e = easeInOut(u);
      const az = lerp(0.62, 0.98, e), d = lerp(15, 11.0, e);
      setPose(
        s.x + Math.cos(az) * d, s.y + 1.5, s.z + Math.sin(az) * d,
        s.x + 0.3, s.y - 0.35, s.z,
        34, 3.6,
      );
      S.dofFocus = d;
    },

    /* --- 03 the estimate starts to drift --- */
    drift(u) {
      S.side = -1; S.shiftX = -0.26; S.shiftY = -0.06;
      S.farm = 1; S.shadow = 1;
      S.hf = lerp(IDX.settle, IDX.drift1, u);
      S.rpm = 1; S.hud = 1; S.instr = 1; S.scrim = 0.42;
      S.trail = smoothstep(0.15, 0.5, u);
      S.dofAmt = 0.26; S.dofRange = 60;
      const s = hoverAt(HREC, S.hf);
      const e = easeInOut(u);
      const az = lerp(0.98, 1.26, e), d = lerp(11.0, 8.4, e);
      setPose(
        s.x + Math.cos(az) * d, s.y + lerp(1.5, 0.9, u), s.z + Math.sin(az) * d,
        s.x + 0.2, s.y - 0.55, s.z + 0.2,
        lerp(34, 38, u), 4.0,
      );
      S.dofFocus = d;
    },

    /* --- 04 the correction that makes it worse --- */
    depart(u) {
      S.side = 1; S.shiftX = 0.24; S.shiftY = -0.02;
      S.farm = 1; S.shadow = 1;
      S.hf = lerp(IDX.drift1, IDX.dep1, u);
      S.rpm = 1; S.hud = 1; S.instr = 1; S.scrim = 0.40; S.trail = 1;
      S.dofAmt = 0.32; S.dofRange = 46;
      const s = hoverAt(HREC, S.hf);
      const e = easeInOut(u);
      const az = lerp(1.26, 1.50, e), d = lerp(8.4, 5.8, e);
      setPose(
        s.x + Math.cos(az) * d, s.y + lerp(0.9, 0.25, u), s.z + Math.sin(az) * d,
        s.x, s.y - 0.35, s.z + 0.1,
        lerp(38, 42, u), 4.4,
      );
      S.dofFocus = d;
    },

    /* --- 05 the brink: the last third of a second --- */
    brink(u) {
      S.side = 0; S.shiftX = 0; S.shiftY = -0.24;
      S.farm = 1; S.shadow = 1;
      const e = easeOutQuint(u);
      S.hf = lerp(IDX.dep1, CI, e);
      S.rpm = 1; S.hud = 1 - smoothstep(0.6, 0.95, u); S.instr = 1; S.scrim = 0.34; S.trail = 1;
      S.frozen = smoothstep(0.86, 1.0, u);
      S.dofAmt = 0.42; S.dofRange = 26;
      const s = hoverAt(HREC, S.hf);
      /* down at panel level, looking along the row, the glass in the foreground */
      const az = lerp(1.50, 1.62, e), d = lerp(5.8, 3.9, e);
      setPose(
        s.x + Math.cos(az) * d, lerp(s.y + 0.25, EDGE_Y + 0.95, e), s.z + Math.sin(az) * d,
        s.x - 0.15, lerp(s.y - 0.35, s.y - 0.28, e), s.z - 0.30,
        lerp(42, 46, e), 4.8,
      );
      S.dofFocus = d;
    },

    /* --- 06 the interception --- */
    catch(u) {
      S.side = 0; S.shiftX = 0; S.shiftY = -0.30;
      S.farm = 1; S.shadow = 1;
      S.hf = CI; S.frozen = 1; S.rpm = 1; S.hud = 0; S.instr = 1; S.scrim = 0.30; S.trail = 0.6;
      /* the stoop decelerates into the catch, then the frame very nearly stops */
      const stoop = clamp(u / 0.78, 0, 1);
      S.eagleU = 1 - Math.pow(1 - stoop, 2.1);
      S.dofAmt = 0.30; S.dofRange = 34;
      const eg = eaglePose(S.eagleU, CATCH_AT, stage.time);
      const s = hoverAt(HREC, CI);
      const e = easeInOut(stoop);
      const hold = smoothstep(0.78, 1.0, u);
      const az = lerp(1.62, 1.86, e), d = lerp(3.9, 4.4, e);
      setPose(
        s.x + Math.cos(az) * d, lerp(EDGE_Y + 0.95, s.y + 0.75, e) + hold * 0.18, s.z + Math.sin(az) * d,
        lerp(s.x - 0.15, s.x - 0.9, hold * 0.5), s.y + lerp(-0.28, 0.12, e), s.z - 0.25,
        lerp(46, 43, e), lerp(4.4, 2.2, hold),
      );
      S.dofFocus = d;
    },

    /* --- 07 carried away, and the frame goes dark --- */
    lift(u) {
      S.side = 0; S.shiftX = 0; S.shiftY = -0.18;
      S.farm = 1; S.shadow = 1;
      S.hf = CI; S.frozen = 1; S.rpm = lerp(1, 0.08, smoothstep(0.1, 0.5, u));
      S.hud = 0; S.instr = 0; S.scrim = 0.34;
      const e = easeInOut(clamp(u / 0.82, 0, 1));
      S.eagleU = lerp(1, 2, e);
      S.carried = 1;
      const eg = eaglePose(S.eagleU, CATCH_AT, stage.time);
      /* the camera holds, then closes until a wing crosses the lens and the frame goes */
      const rush = smoothstep(0.58, 0.94, u);
      const d = lerp(lerp(4.4, 3.6, e), 0.95, rush), az = lerp(1.86, 2.55, e);
      setPose(
        eg.pos[0] + Math.cos(az) * d - 1.2, eg.pos[1] - lerp(0.2, 1.1, e), eg.pos[2] + Math.sin(az) * d,
        eg.pos[0] + 0.6, eg.pos[1] + 0.1, eg.pos[2],
        lerp(40, 58, e), 3.0,
      );
      S.dofAmt = 0.34; S.dofFocus = d; S.dofRange = 20;
      S.fade = 1 - smoothstep(0.84, 0.99, u);
    },

    /* --- 08 the tunnel --- */
    tunnel(u) {
      S.side = -1; S.shiftX = -0.22; S.shiftY = -0.04;
      S.tunnel = 1; S.dust = 1; S.sky = SKY.dark; S.lit = LIT.tunnel;
      S.exposure = 1.24; S.bloom = 0.30; S.fogK = 0.0125; S.scrim = 0.40;
      S.shadow = 0; S.acFree = 1; S.rpm = 1; S.hud = 0; S.instr = 0;
      S.fade = smoothstep(0.0, 0.10, u) * (1 - smoothstep(0.93, 1.0, u));
      const x = lerp(TUNNEL.x0 + 14, TUNNEL.x1 - 26, easeInOut(u));
      const c = TUNNEL.path(x), cb = TUNNEL.path(x - 7.5), ahead = TUNNEL.path(x + 9);
      S.acX = x; S.acY = c.y + 1.62; S.acZ = c.z + 0.10;
      S.acRoll = (ahead.z - c.z) * 0.035;
      S.acYaw = Math.atan2(ahead.z - c.z, 9);
      S.acPitch = -0.06;
      setPose(
        x - 7.5, cb.y + 1.86, cb.z - 0.30,
        x + 6, c.y + 1.42, ahead.z * 0.6 + c.z * 0.4,
        50, 3.0,
      );
      S.dofAmt = 0.30; S.dofFocus = 9; S.dofRange = 40;
    },

    /* --- 09 the rail corridor --- */
    rail(u) {
      S.side = 1; S.shiftX = 0.22; S.shiftY = -0.06;
      S.rail = 1; S.sky = SKY.dusk; S.lit = LIT.rail;
      S.exposure = 1.16; S.bloom = 0.24; S.fogK = 0.0038; S.scrim = 0.40;
      S.shadow = 0; S.acFree = 1; S.rpm = 1; S.hud = 0; S.instr = 0;
      S.fade = smoothstep(0.0, 0.06, u);
      const x = lerp(RAILWAY.x0 + 20, RAILWAY.x1 - 60, easeInOut(u));
      const c = RAILWAY.path(x), ahead = RAILWAY.path(x + 24);
      S.acX = x; S.acY = c.y + 5.4 + Math.sin(u * 5.0) * 0.35; S.acZ = c.z - 1.2;
      S.acYaw = Math.atan2(ahead.z - c.z, 24);
      S.acRoll = (ahead.z - c.z) * 0.02; S.acPitch = -0.07;
      const e = easeInOut(u);
      const d = lerp(26, 12, e);
      setPose(
        x - d, c.y + lerp(9.5, 6.6, e), c.z + lerp(11, 5.4, e),
        x + 16, c.y + 4.4, ahead.z - 1.0,
        lerp(40, 46, e), 2.8,
      );
      S.dofAmt = 0.26; S.dofFocus = d + 6; S.dofRange = 90;
    },

    /* --- 10 DISCOVER --- */
    discover(u) {
      S.side = -1; S.shiftX = -0.28; S.shiftY = 0;
      S.sky = SKY.void; S.lit = LIT.system; S.exposure = 2.7; S.bloom = 0.34; S.fogK = 0.00042;
      S.ac = 0; S.scrim = 0.42; S.shadow = 0;
      S.field = smoothstep(0.02, 0.30, u);
      S.fieldDens = smoothstep(0.18, 0.5, u) * (1 - smoothstep(0.62, 0.86, u));
      S.fieldScan = u < 0.55 ? lerp(-260, 260, u / 0.55) : -1e9;
      const red = smoothstep(0.55, 0.96, u);
      S.fieldRank = red > 0 ? lerp(1e9, 0.006, smoothstep(0, 1, red)) : 1e9;
      S.ladderStage = red > 0.02 ? red * (FS.rungs.length - 0.001) : -1;
      const O = STATION.field;
      lerpPose(
        [O[0] - 250, O[1] + 150, 560, O[0], O[1], O[2], 44, 3.2],
        [O[0] + 30, O[1] + 46, 285, O[0], O[1], O[2], 30, 3.2],
        easeInOut(u),
      );
    },

    /* --- 11 IMPROVE --- */
    improve(u) {
      S.side = 1; S.shiftX = 0.28; S.shiftY = 0;
      S.sky = SKY.void; S.lit = LIT.system; S.exposure = 2.7; S.bloom = 0.34; S.fogK = 0.00042;
      S.ac = 0; S.scrim = 0.42; S.shadow = 0;
      S.causal = smoothstep(0.02, 0.22, u) * (1 - smoothstep(0.64, 0.82, u));
      S.causalPulse = u < 0.64 ? smoothstep(0.12, 0.60, u) : -1;
      S.repair = smoothstep(0.66, 0.95, u);
      S.deltaStage = smoothstep(0.70, 1.0, u);
      const C = STATION.causal;
      if (u < 0.64) {
        lerpPose(
          [C[0], C[1] + 34, 168, C[0], C[1] + 2, C[2], 36, 3.2],
          [C[0] - 40, C[1] + 14, 104, C[0] + 16, C[1], C[2], 34, 3.2],
          easeInOut(u / 0.64),
        );
      } else {
        lerpPose(
          [C[0] - 40, C[1] + 14, 104, C[0] + 16, C[1], C[2], 34, 3.0],
          [repairOrigin[0] - 90, repairOrigin[1] + 60, 250, repairOrigin[0], repairOrigin[1], repairOrigin[2], 40, 3.0],
          easeInOut((u - 0.64) / 0.36),
        );
      }
    },

    /* --- 12 VERIFY --- */
    verify(u) {
      S.side = -1; S.shiftX = -0.28; S.shiftY = 0;
      S.sky = SKY.void; S.lit = LIT.system; S.exposure = 2.7; S.bloom = 0.34; S.fogK = 0.00042;
      S.ac = 0; S.scrim = 0.42; S.shadow = 0;
      S.vault = smoothstep(0.02, 0.20, u);
      S.vaultTrace = smoothstep(0.12, 0.40, u);
      S.gate[0] = u > 0.30 ? 0 : -1;
      S.gate[1] = u > 0.44 ? 1 : -1;
      S.sweep = smoothstep(0.52, 0.86, u);
      S.sweepPct = S.sweep;
      S.gate[2] = u > 0.52 ? (S.sweep >= 1 ? 1 : 2) : -1;
      S.gate[3] = u > 0.90 ? 1 : -1;
      S.channel = smoothstep(0.80, 0.96, u);
      S.budget = S.channel * 0.16;
      const V = STATION.vault;
      lerpPose(
        [V[0] - 250, V[1] + 90, 430, V[0], V[1], V[2], 38, 3.0],
        [V[0] - 150, V[1] + 8, 286, V[0] - 6, V[1] - 8, V[2], 34, 3.0],
        easeInOut(u),
      );
    },

    /* --- 13 DEPLOY --- */
    deploy(u) {
      S.side = 0; S.shiftX = 0; S.shiftY = 0.12;
      S.sky = SKY.void; S.lit = LIT.system; S.exposure = 2.7; S.bloom = 0.36; S.fogK = 0.00042;
      S.ac = 0; S.scrim = 0.38; S.shadow = 0;
      S.loop = smoothstep(0.02, 0.28, u);
      S.loopPulse = stage.time * 0.14 + u * 1.6;
      const L = STATION.loop;
      lerpPose(
        [L[0], L[1] + 165, 260, L[0], L[1], L[2], 42, 3.0],
        [L[0], L[1] + 92, 190, L[0], L[1], L[2], 38, 3.0],
        easeInOut(u),
      );
      S.fade = 1 - smoothstep(0.94, 1.0, u);
    },

    platform(u) {
      S.sky = SKY.void; S.lit = LIT.system; S.exposure = 2.7; S.fogK = 0.00042;
      S.ac = 0; S.scrim = 0.86; S.shadow = 0;
      S.loop = 0.35; S.loopPulse = stage.time * 0.14 + 2.0;
      const L = STATION.loop;
      setPose(L[0] + lerp(-40, 40, u), L[1] + 120, 240, L[0], L[1], L[2], 44, 1.6);
    },
    audience(u) {
      S.sky = SKY.void; S.lit = LIT.system; S.exposure = 2.7; S.fogK = 0.00042;
      S.ac = 0; S.scrim = 0.86; S.shadow = 0;
      S.loop = 0.22; S.loopPulse = stage.time * 0.14 + 3.0;
      const L = STATION.loop;
      setPose(L[0] + lerp(40, 90, u), L[1] + 96, 210, L[0], L[1], L[2], 44, 1.6);
      S.fade = 1 - smoothstep(0.90, 1.0, u);
    },

    /* --- 16 the same flight, with the improvement in --- */
    return(u) {
      S.side = -1; S.shiftX = -0.26; S.shiftY = -0.10;
      S.farm = 1; S.shadow = 1; S.stack = STACKS.candidate;
      S.hrec = HOV_OK.rec;
      S.hf = lerp(0, HOV_OK.rec.n - 1, easeInOut(u));
      S.rpm = 1; S.hud = smoothstep(0.1, 0.4, u); S.instr = 1; S.scrim = 0.44;
      S.fade = smoothstep(0, 0.08, u);
      S.trail = smoothstep(0.1, 0.4, u);
      const s = hoverAt(S.hrec, S.hf);
      const e = easeInOut(u);
      const az = lerp(1.55, 2.35, e), d = lerp(10.5, 16, e);
      setPose(
        s.x + Math.cos(az) * d, s.y + lerp(1.2, 3.4, e), s.z + Math.sin(az) * d,
        s.x + 0.4, s.y - 0.3, s.z,
        lerp(36, 32, e), 3.2,
      );
      S.dofAmt = 0.22; S.dofFocus = d; S.dofRange = 80;
    },

    /* --- 17 close --- */
    cta(u) {
      S.side = 0; S.shiftX = 0; S.shiftY = -0.16;
      S.farm = 1; S.shadow = 1; S.stack = STACKS.candidate;
      S.hrec = HOV_OK.rec;
      S.hf = HOV_OK.rec.n - 1;
      S.rpm = 1; S.hud = 0; S.instr = 0; S.scrim = 0.62; S.note = smoothstep(0.3, 0.7, u);
      const s = hoverAt(S.hrec, S.hf);
      const e = easeInOut(u);
      const az = lerp(2.35, 2.62, e), d = lerp(16, 62, e);
      setPose(
        s.x + Math.cos(az) * d * 0.92, s.y + lerp(3.4, 15, e), s.z + Math.sin(az) * d * 0.92,
        s.x + lerp(0.4, 22, e), s.y - lerp(0.3, 3.2, e), s.z,
        lerp(32, 30, e), 2.4,
      );
      S.dofAmt = lerp(0.22, 0.5, e); S.dofFocus = d; S.dofRange = 120;
    },
  };

  /* ---------------------------------------------------------------- */
  let W = innerWidth, H = innerHeight, DPR = 1, isNarrow = false;
  let last = performance.now(), frameAvg = 16, low = 0;

  function resize() {
    W = innerWidth; H = innerHeight; isNarrow = W < 900;
    DPR = dprCap !== null ? dprCap : Math.min(window.devicePixelRatio || 1, quality > 1 ? 1.75 : 1.25);
    stage.resize(W, H, DPR);
    measure();
  }
  addEventListener('resize', resize, { passive: true });
  addEventListener('scroll', () => { scrollY = window.scrollY; }, { passive: true });
  resize();

  let camShiftX = 0, camShiftY = 0;
  const SCRATCH_A = new Float32Array(320 * 3);

  function frame(now) {
    const dtRaw = Math.min(0.05, (now - last) / 1000);
    last = now;
    frameAvg = frameAvg * 0.92 + dtRaw * 1000 * 0.08;
    stage.time += dtRaw * IDLE;

    if (!QS.has('q') && frameAvg > 27 && quality > 0) { low++; if (low > 90) { quality--; stage.quality = quality; low = 0; resize(); } }
    else if (frameAvg < 15 && low > 0) low--;

    const prev = scrollSmooth;
    scrollSmooth = SNAP ? scrollY : damp(scrollSmooth, scrollY, 7.5, dtRaw);
    scrollVel = (scrollSmooth - prev) / Math.max(1e-4, dtRaw);

    /* defaults each frame */
    S.farm = 0; S.tunnel = 0; S.rail = 0; S.eagleU = -1; S.carried = 0; S.dust = 0;
    S.field = 0; S.causal = 0; S.repair = 0; S.vault = 0; S.loop = 0; S.channel = 0; S.sweep = 0;
    S.ac = 1; S.hud = 0; S.instr = 0; S.frozen = 0; S.acReveal = 1; S.acFree = 0; S.trail = 0;
    S.gate = [-1, -1, -1, -1]; S.fieldRank = 1e9; S.fieldScan = -1e9; S.fieldDens = 0;
    S.budget = 0; S.ladderStage = -1; S.deltaStage = 0; S.causalPulse = -1; S.vaultTrace = 0;
    S.side = 0; S.shiftX = 0; S.shiftY = 0; S.note = 0; S.fade = 1; S.shadow = 0;
    S.sky = SKY.blue; S.lit = LIT.farm; S.exposure = 1.15; S.bloom = 0.22; S.fogK = 0.0009;
    S.dofAmt = 0; S.stack = STACKS.incumbent; S.hrec = HREC;

    let activeIdx = 0;
    for (let i = 0; i < acts.length; i++) if (scrollSmooth + 1 >= acts[i].top) activeIdx = i;
    const A = acts[activeIdx];
    const span = Math.max(1, A.height);
    const u = clamp((scrollSmooth - A.top) / span, 0, 1);
    const fn = ACTS[A.id];
    if (fn) fn(u, stage.time);

    for (let i = 0; i < acts.length; i++) {
      const a = acts[i];
      const holdEl = a.hold;
      if (!holdEl) continue;
      let rv = 0;
      if (i === activeIdx) rv = smoothstep(0.015, 0.13, u) * (1 - smoothstep(a.id === 'cta' ? 0.62 : 0.88, a.id === 'cta' ? 0.82 : 1.0, u));
      if (a.rv !== rv) { holdEl.style.setProperty('--rev', rv.toFixed(3)); a.rv = rv; }
      const live = rv > 0.01 ? '1' : '0';
      if (holdEl.dataset.live !== live) holdEl.dataset.live = live;
    }

    updateWidgets(A.id);

    if (!camInit || SNAP) { cam.pos.set(camGoal.pos); cam.target.set(camGoal.target); cam.fov = camGoal.fov; camInit = true; }
    const k = 1 - Math.exp(-cam.stiff * dtRaw);
    for (let i = 0; i < 3; i++) {
      cam.pos[i] += (camGoal.pos[i] - cam.pos[i]) * k;
      cam.target[i] += (camGoal.target[i] - cam.target[i]) * k;
    }
    cam.fov += (camGoal.fov - cam.fov) * k;
    stage.cam.pos.set(cam.pos); stage.cam.target.set(cam.target); stage.cam.fov = cam.fov;
    camShiftX = SNAP ? (isNarrow ? 0 : S.shiftX) : damp(camShiftX, isNarrow ? 0 : S.shiftX, 3.2, dtRaw);
    camShiftY = SNAP ? (isNarrow ? 0 : S.shiftY) : damp(camShiftY, isNarrow ? 0 : S.shiftY, 3.2, dtRaw);
    stage.cam.shift[0] = camShiftX; stage.cam.shift[1] = camShiftY;
    stage.cam.near = S.tunnel > 0.5 ? 0.06 : 0.30; stage.cam.far = 6000;
    stage.updateCamera();

    /* environment */
    const sk = stage.sky, tg = S.sky;
    for (const key of ['zenith', 'horizon', 'ground', 'sunDir', 'sunCol']) {
      for (let i = 0; i < 3; i++) sk[key][i] = SNAP ? tg[key][i] : damp(sk[key][i], tg[key][i], 5, dtRaw);
    }
    sk.haze = SNAP ? tg.haze : damp(sk.haze, tg.haze, 5, dtRaw);
    const L3 = stage.lights, lt = S.lit;
    for (const key of ['l0d', 'l0c', 'l1d', 'l1c', 'l2d', 'l2c']) {
      for (let i = 0; i < 3; i++) L3[key][i] = SNAP ? lt[key][i] : damp(L3[key][i], lt[key][i], 5, dtRaw);
    }
    stage.fog.k = SNAP ? S.fogK : damp(stage.fog.k, S.fogK, 4, dtRaw);
    stage.grade.bloom = SNAP ? S.bloom : damp(stage.grade.bloom, S.bloom, 4, dtRaw);
    stage.grade.exposure = SNAP ? S.exposure : damp(stage.grade.exposure, S.exposure, 4, dtRaw);
    stage.grade.fade = SNAP ? S.fade : damp(stage.grade.fade, S.fade, 9, dtRaw);
    stage.dof.amount = SNAP ? S.dofAmt : damp(stage.dof.amount, S.dofAmt, 4, dtRaw);
    stage.dof.focus = SNAP ? S.dofFocus : damp(stage.dof.focus, S.dofFocus, 4, dtRaw);
    stage.dof.range = S.dofRange;

    render(dtRaw);
    requestAnimationFrame(frame);
  }

  /* ---------------------------------------------------------------- */
  function render(dt) {
    const s = hoverAt(S.hrec, S.hf);

    /* where the aircraft is, and how it is oriented */
    let ax = s.x, ay = s.y, az = s.z, aroll = -s.roll, ayaw = s.yaw, apitch = -s.pitch;
    if (S.acFree) { ax = S.acX; ay = S.acY; az = S.acZ; aroll = -S.acRoll; ayaw = S.acYaw; apitch = -S.acPitch; }

    let egPose = null;
    if (S.eagleU >= 0) {
      egPose = eaglePose(S.eagleU, CATCH_AT, stage.time);
      if (S.carried) {
        /* the aircraft hangs from the talons, dead, swinging a little */
        const root = eagleRoot(egPose);
        const sway = Math.sin(stage.time * 1.6) * 0.10;
        mul(M2, root, trs(EO, FOOT_LOCAL[0] + 0.05, FOOT_LOCAL[1] - 0.18, 0, sway, 0.10, 0.22));
        ax = M2[12]; ay = M2[13]; az = M2[14];
        aroll = sway; ayaw = egPose.yaw + 0.10; apitch = 0.22;
      }
    }

    if (S.trail > 0.001) {
      const n = Math.min(300, Math.max(2, Math.floor(S.hf / 3)));
      for (let i = 0; i < n; i++) {
        const q = hoverAt(S.hrec, (i / (n - 1)) * S.hf);
        SCRATCH_A[i * 3] = q.x; SCRATCH_A[i * 3 + 1] = q.y; SCRATCH_A[i * 3 + 2] = q.z;
      }
      flown.set(SCRATCH_A, n, [0, 0, 0]);
    }

    aircraft.tick(dt * (1 - S.frozen * 0.96), {
      rpm: S.rpm,
      gimbal: Math.sin(stage.time * 0.5) * 0.08 + clamp(s.bias, -3, 3) * 0.12,
      reveal: S.acReveal, opacity: 1,
    });

    /* ---- shadow pass ---- */
    if (S.shadow > 0.5 && S.farm > 0.002 && quality > 0) {
      const sp = stage.beginShadowPass([ax, 1.4, az], 34);
      stage.shadowDraw(sp, farm.meshes.glass, I);
      stage.shadowDraw(sp, farm.meshes.frame, I);
      stage.shadowDraw(sp, farm.meshes.steel, I);
      if (S.ac > 0.002) {
        trs(M, ax, ay, az, aroll, ayaw, apitch);
        stage.shadowDraw(sp, aircraft.meshes.shell, M);
        stage.shadowDraw(sp, aircraft.meshes.carbon, M);
      }
      if (egPose) eagle.shadow(stage, sp, egPose);
      stage.endShadowPass();
    } else {
      stage.shadow.on = 0;
    }

    /* ---- draw ---- */
    stage.clear(0, 0, 0);
    stage.drawSky();

    if (S.farm > 0.002) farm.draw(stage, { opacity: S.farm });
    if (S.tunnel > 0.002) tunnel.draw(stage, { opacity: S.tunnel, lamp: S.lampI });
    if (S.rail > 0.002) rail.draw(stage, { opacity: S.rail, signals: 1 });

    if (S.ac > 0.002) {
      trs(M, ax, ay, az, aroll, ayaw, apitch);
      aircraft.draw(stage, M, { reveal: S.acReveal, opacity: S.ac });
    }
    if (egPose) eagle.drawBlurred(stage, egPose, CATCH_AT, { ghosts: quality > 1 ? 2 : 0 });

    if (S.causal > 0.002) {
      stage.beginSurfacePass();
      for (let i = 0; i < causal.nodes.length; i++) {
        const nd = causal.nodes[i];
        const on = S.causalPulse >= 0 ? clamp((S.causalPulse * causal.nodes.length) - i, 0, 1) : 0;
        trs(M, nd.p[0], nd.p[1], nd.p[2], 0, 0, 0);
        stage.drawSurface(causal.plateMesh, M, {
          base: hexToLinear('#151a1f'), rough: 0.42, metal: 0.25, opacity: S.causal,
          rimCol: i === causal.nodes.length - 1 ? COL.fail : COL.sig, rimI: 0.06 + on * 0.5,
          emis: i === causal.nodes.length - 1 ? COL.fail : COL.sig, emisI: on * 0.06,
        });
      }
    }
    if (S.vault > 0.002) {
      stage.beginSurfacePass();
      stage.drawSurface(vault.mesh, I, {
        base: hexToLinear('#161b21'), rough: 0.62, metal: 0.12, opacity: S.vault,
        rimCol: COL.sig, rimI: 0.045, ao: 1,
      });
    }
    if (S.loop > 0.002) {
      stage.beginSurfacePass();
      for (const st of loop.stations) {
        const d = Math.abs(((S.loopPulse % 1) + 1) % 1 - st.t);
        const near = 1 - smoothstep(0, 0.09, Math.min(d, 1 - d));
        trs(M, st.p[0], st.p[1], st.p[2], 0, 0, Math.PI * 0.25);
        stage.drawSurface(loop.markerMesh, M, {
          base: hexToLinear('#12171c'), rough: 0.4, metal: 0.3, opacity: S.loop,
          rimCol: COL.sig, rimI: 0.08 + near * 0.7, emis: COL.sig, emisI: near * 0.10,
        });
      }
    }

    /* ---- additive layers ---- */
    stage.additive();
    const L = stage.beginLinePass();
    const px = (n) => (n * DPR) / stage.h;
    const setA = (v) => L.set('uAlpha', v * 0.40);

    if (S.trail > 0.002) {
      const c = S.stack === STACKS.candidate ? COL.pass : COL.warn;
      L.set('uWidth', px(1.4)); setA(0.5 * S.trail);
      L.set('uColA', c); L.set('uColB', c);
      flown.draw(L);
    }
    if (S.rail > 0.002) {
      L.set('uWidth', px(1.3)); setA(0.55);
      L.set('uColA', COL.dim); L.set('uColB', COL.dim);
      rail.wireSys.draw(L);
    }
    if (S.field > 0.002) {
      L.set('uWidth', px(1.15)); setA(0.5 * S.field);
      L.set('uColA', COL.pass); L.set('uColB', COL.fail);
      L.set('uRankCut', S.fieldRank); L.set('uRankSoft', 0.06);
      L.set('uWindow', [-0.01, lerp(0.02, 1.01, smoothstep(0, 0.7, S.field))]);
      if (S.fieldScan > -1e8) { L.set('uScan', S.fieldScan); L.set('uScanW', 46); L.set('uScanCol', COL.sig); }
      field.lines.draw(L);
      L.set('uScanW', 0); L.set('uRankCut', 1e9); L.set('uWindow', [-0.01, 1.01]);
    }
    if (S.causal > 0.002) {
      L.set('uWidth', px(1.4)); setA(0.55 * S.causal);
      L.set('uColA', COL.sig); L.set('uColB', COL.sig);
      causal.edges.draw(L);
      if (S.causalPulse >= 0) {
        const pw = 0.16, c = clamp(S.causalPulse, 0, 1);
        setA(1.0 * S.causal);
        L.set('uColA', COL.warn); L.set('uColB', COL.warn);
        L.set('uRankCut', c + 0.001); L.set('uRankSoft', 0.001);
        L.set('uWindow', [Math.max(0, (c * causal.nodes.length % 1) - pw), (c * causal.nodes.length % 1) + pw]);
        causal.edges.draw(L);
        L.set('uRankCut', 1e9); L.set('uWindow', [-0.01, 1.01]);
      }
    }
    if (S.repair > 0.002) {
      L.set('uWidth', px(1.05)); setA(0.42 * S.repair);
      L.set('uColA', COL.sig); L.set('uColB', COL.sig);
      L.set('uWindow', [-0.01, lerp(0.02, 1.01, S.repair)]);
      L.set('uRankCut', S.repair); L.set('uRankSoft', 0.25);
      repairFan.draw(L);
      L.set('uRankCut', 1e9); L.set('uWindow', [-0.01, 1.01]);
    }
    if (S.vault > 0.002 && S.vaultTrace > 0.002) {
      L.set('uWidth', px(1.0)); setA(0.10 * clamp(S.vaultTrace, 0, 1) * S.vault);
      L.set('uColA', COL.sig); L.set('uColB', COL.sig);
      vault.traces.draw(L);
    }
    if (S.channel > 0.002) {
      L.set('uWidth', px(1.3)); setA(0.7 * S.channel);
      L.set('uColA', COL.warn); L.set('uColB', COL.warn);
      L.set('uDash', 22); L.set('uDashPhase', -stage.time * 0.5);
      vault.channel.draw(L);
      L.set('uDash', 0);
    }
    if (S.loop > 0.002) {
      L.set('uWidth', px(1.2)); setA(0.32 * S.loop);
      L.set('uColA', COL.sig); L.set('uColB', COL.sig);
      loop.ring.draw(L);
      const c = ((S.loopPulse * 0.85) % 1 + 1) % 1;
      setA(1.0 * S.loop); L.set('uWidth', px(2.2));
      L.set('uWindow', [c - 0.035, c + 0.035]);
      loop.ring.draw(L);
      L.set('uWindow', [-0.01, 1.01]);
    }

    /* ---- points ---- */
    const PP = stage.beginPointPass();
    const setP = (v) => PP.set('uAlpha', v * 0.44);
    if (S.farm > 0.002) {
      PP.set('uWorld', 1); PP.set('uSizeClamp', [0.4, 9]);
      PP.set('uColA', [0.055, 0.050, 0.040]); PP.set('uColB', [0.040, 0.038, 0.032]);
      setP(0.9 * S.farm); PP.set('uSquare', 1);
      farm.scrub.draw(PP);
    }
    if (S.dust > 0.002) {
      PP.set('uWorld', 1); PP.set('uSizeClamp', [0.3, 2.4]);
      PP.set('uColA', [0.85, 0.72, 0.52]); PP.set('uColB', [0.45, 0.40, 0.32]);
      setP(0.13 * S.dust); PP.set('uSquare', 0);
      tunnel.dust.draw(PP);
    }
    if (S.rail > 0.002) {
      PP.set('uWorld', 1); PP.set('uSizeClamp', [0.4, 8]);
      PP.set('uColA', [0.055, 0.052, 0.050]); PP.set('uColB', [0.035, 0.034, 0.033]);
      setP(1.1 * S.rail); PP.set('uSquare', 1);
      rail.stones.draw(PP);
    }
    if (S.fieldDens > 0.002) {
      PP.set('uWorld', 1); PP.set('uSizeClamp', [2, 90]);
      PP.set('uColA', COL.fail); PP.set('uColB', COL.fail);
      setP(0.05 * S.fieldDens); PP.set('uSquare', 0);
      field.dens.draw(PP);
    }
    if (S.sweep > 0.002) {
      const n = Math.floor(S.sweep * vault.RES);
      for (let i = 0; i < vault.RES; i++) vault.results.M[i * 3 + 1] = i < n ? (i % 97 === 13 ? 1 : 0) : 0;
      vault.results.mesh.update('aMeta', vault.results.M, vault.results.count * 3);
      PP.set('uWorld', 0); PP.set('uSizeClamp', [1, 12]);
      PP.set('uColA', COL.ok); PP.set('uColB', COL.warn);
      setP(0.62); PP.set('uSquare', 1);
      const saved = vault.results.count;
      vault.results.count = Math.max(1, n);
      vault.results.draw(PP);
      vault.results.count = saved;
    }
    if (S.rpm > 0.02 && S.ac > 0.002) {
      trs(M, ax, ay, az, aroll, ayaw, apitch);
      aircraft.drawDiscs(stage, M, S.ac);
    }
    stage.opaque();
    stage.post();

    updateOverlay(s, dt);
  }

  /* ---------------------------------------------------------------- */
  function updateOverlay(s, dt) {
    hudEl.style.setProperty('--hud', S.hud.toFixed(3));
    scrim.style.setProperty('--scrim', S.scrim.toFixed(3));
    scrim.style.setProperty('--side-l', S.side < 0 ? '1' : '0');
    scrim.style.setProperty('--side-r', S.side > 0 ? '1' : '0');
    if (stagenote) stagenote.style.setProperty('--note', S.note ? String(S.note) : '0');
    nav.classList.toggle('is-instr', S.instr > 0.5);

    let state = 'nominal', label = 'NOMINAL';
    if (S.stack === STACKS.candidate) { state = s.t > 6 ? 'verified' : 'nominal'; label = s.t > 6 ? 'VERIFIED' : 'NOMINAL'; }
    else if (S.frozen > 0.4) { state = 'failed'; label = 'IMMINENT CONTACT'; }
    else if (s.clear < 1.2) { state = 'failed'; label = 'CLEARANCE'; }
    else if (s.conf < 0.35) { state = 'degraded'; label = 'POSE DEGRADED'; }
    else if (s.residual > 0.35) { state = 'degraded'; label = 'HIGH RESIDUAL'; }
    hud.setState(state, label);
    hud.setSim(S.stack === STACKS.candidate ? 'SIM 01 · REPLAY · v27.5' : 'SIM 01 · ARRAY 07 · ROW 14');
    hud.setTime(s.t);
    hud.updateHover({
      y: s.y, speed: HOVER.speed, sink: s.sink, conf: s.conf, bias: s.bias,
      residual: s.residual, clear: s.clear,
      locLabel: s.conf > 0.6 ? 'VIO + GNSS' : s.conf > 0.3 ? 'VIO DEGRADED' : 'VIO LOST',
      locLevel: s.conf > 0.6 ? '' : s.conf > 0.3 ? 'warn' : 'fail',
    }, dt);

    /* projected labels */
    labels.hideAll();
    if (S.farm > 0.5 && S.hud > 0.3) {
      labels.set('row', [s.x + 7, PANEL.hubY + 1.1, rowTopZ(0)], 1,
        { text: 'ROW 14', sub: 'inspected', cls: 'sig', tick: true });
      if (s.clear < 2.4) {
        labels.set('clr', [s.x, s.y - 0.7, s.z + 1.1], 1,
          { text: 'CLEARANCE', sub: `${s.clear.toFixed(2)} m`, cls: s.clear < 0.8 ? 'fail' : 'warn', tick: true });
      }
    }
    if (S.field > 0.35) {
      const pr = FS.embed.primary;
      const sc = field.scale;
      const O = STATION.field;
      const axl = (kk) => AXES.find((a) => a.key === kk).label;
      labels.set('ax0', [O[0] + sc * 1.15, O[1], O[2]], 1, { text: axl(pr[0]), cls: 'sig', tick: true });
      labels.set('ax1', [O[0], O[1] + sc * 0.72, O[2]], 1, { text: axl(pr[1]), cls: 'sig', tick: true });
      labels.set('ax2', [O[0], O[1], O[2] + sc * 1.15], 1, { text: axl(pr[2]), cls: 'sig', tick: true });
      if (S.fieldRank < 0.02) {
        const idx = field.order[0];
        labels.set('mincx', [field.centres[idx * 3], field.centres[idx * 3 + 1] + 8, field.centres[idx * 3 + 2]], 1,
          { text: 'MINIMAL COUNTEREXAMPLE', sub: FS.reduction.essential.map((kk) => axl(kk)).join(' · '), cls: 'fail', tick: true });
      }
    }
    if (S.causal > 0.35) {
      for (let i = 0; i < causal.nodes.length; i++) {
        const nd = causal.nodes[i];
        const on = S.causalPulse >= 0 ? clamp((S.causalPulse * causal.nodes.length) - i, 0, 1) : 0;
        labels.set('cn' + i, [nd.p[0], nd.p[1] + 9, nd.p[2]], 1,
          { text: nd.label, sub: on > 0.4 ? nd.sub : '', cls: i === causal.nodes.length - 1 ? 'fail' : (on > 0.4 ? 'warn' : 'sig'), tick: false });
      }
    }
    if (S.repair > 0.35) {
      labels.set('rep', [repairOrigin[0], repairOrigin[1] + 90, repairOrigin[2]], 1,
        { text: 'CORRECTIVE DISTRIBUTION', sub: 'variations around the counterexample', cls: 'sig', tick: true });
    }
    if (S.vault > 0.3) {
      labels.set('vault', [STATION.vault[0], STATION.vault[1] + vault.H * 0.5 + 34, STATION.vault[2]], 1,
        { text: 'PROTECTED EVALUATION', sub: 'scenarios the repair process cannot see', cls: 'sig', tick: false });
      if (S.gate[0] === 0) labels.set('vi', [STATION.vault[0] - vault.R - 26, STATION.vault[1] + 16, STATION.vault[2] + 40], 1, { text: 'v27.4 · FAIL', cls: 'fail', tick: true });
      if (S.gate[1] === 1) labels.set('vc', [STATION.vault[0] - vault.R - 26, STATION.vault[1] - 6, STATION.vault[2] + 40], 1, { text: 'v27.5 · PASS', cls: 'pass', tick: true });
      if (S.sweep > 0.02) labels.set('vs', [STATION.vault[0] - 96, STATION.vault[1] - vault.H * 0.5 - 30, STATION.vault[2] + 74], 1,
        { text: 'REGRESSION SWEEP', sub: `${Math.floor(S.sweep * vault.RES)} / ${vault.RES}`, cls: S.sweep >= 1 ? 'pass' : 'warn', tick: true });
    }
    if (S.channel > 0.3) {
      labels.set('chan', [STATION.vault[0] + vault.R + 110, STATION.vault[1] + 12, STATION.vault[2]], 1,
        { text: 'CONSTRAINED FEEDBACK', sub: 'the only thing allowed out', cls: 'warn', tick: true });
    }
    if (S.loop > 0.35) {
      for (const st of loop.stations) {
        const d = Math.abs(((S.loopPulse * 0.85 % 1) + 1) % 1 - st.t);
        const near = 1 - smoothstep(0, 0.10, Math.min(d, 1 - d));
        labels.set('ls' + st.label, [st.p[0], st.p[1] + 13, st.p[2]], 1, { text: st.label, cls: near > 0.4 ? 'sig' : '', tick: false });
      }
    }
    labels.render(stage.cam.viewProj, W, H, dt);
  }

  /* ---------------------------------------------------------------- */
  function updateWidgets(actId) {
    if (S.ladderStage >= 0) {
      for (let i = 0; i < ladderRows.length; i++) ladderRows[i].dataset.on = i <= Math.floor(S.ladderStage + 0.15) ? '1' : '0';
    } else {
      for (const r of ladderRows) r.dataset.on = '0';
    }
    if (actId === 'improve') {
      const c = clamp(S.causalPulse, 0, 1);
      for (let i = 0; i < chainRows.length; i++) chainRows[i].dataset.on = (c * chainRows.length) > i + 0.25 ? '1' : '0';
    } else {
      for (const r of chainRows) r.dataset.on = '0';
    }
    /* the chain and the change set occupy the same space: only one is ever live */
    if (el.chain && el.delta) {
      const showDelta = S.deltaStage > 0.02;
      el.chain.style.display = showDelta ? 'none' : '';
      el.delta.style.display = showDelta ? '' : 'none';
    }
    for (let i = 0; i < deltaRows.length; i++) deltaRows[i].dataset.on = (S.deltaStage * deltaRows.length) > i ? '1' : '0';
    for (let i = 0; i < gateRows.length; i++) {
      const g = S.gate[i];
      gateRows[i].dataset.on = g >= 0 ? '1' : '0';
      const v = gateRows[i].querySelector('.gate__v');
      if (g === 1) { gateRows[i].dataset.r = 'pass'; v.textContent = i === 2 ? `PASS · ${vault.RES}` : 'PASS'; }
      else if (g === 0) { gateRows[i].dataset.r = 'fail'; v.textContent = 'FAIL'; }
      else if (g === 2) { gateRows[i].dataset.r = 'run'; v.textContent = `${Math.floor(S.sweepPct * vault.RES)} / ${vault.RES}`; }
      else { gateRows[i].dataset.r = 'idle'; v.textContent = '—'; }
    }
    if (budget) {
      budget.bar.style.setProperty('--v', S.budget.toFixed(3));
      budget.val.textContent = S.budget < 0.02 ? 'sealed' : `${Math.round(S.budget * 74)}% of allowance`;
    }
  }

  if (CALM) {
    const bar = document.createElement('div');
    bar.className = 'motionbar mono';
    bar.innerHTML = `<span>Reduced motion — nothing moves on its own</span>
      <button type="button" data-motion="film">Full experience</button>
      <button type="button" data-motion="static">Plain document</button>
      <button type="button" data-dismiss aria-label="Dismiss">&times;</button>`;
    bar.addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.dismiss !== undefined) { bar.remove(); try { sessionStorage.setItem('talon-bar', '0'); } catch (err) { /* ignore */ } }
      else setMotion(t.dataset.motion);
    });
    let hidden = false;
    try { hidden = sessionStorage.getItem('talon-bar') === '0'; } catch (e) { /* ignore */ }
    if (!hidden) document.body.appendChild(bar);
  }

  if (QS.has('debug')) {
    window.__talon = { S, stage, cam, camGoal, acts, aircraft, farm, eagle, tunnel, rail, field, vault, loop, HOV, HOV_OK, CATCH_AT };
  }
  requestAnimationFrame((t) => { last = t; measure(); frame(t); });
  addEventListener('load', measure);
  setTimeout(measure, 400);
}
