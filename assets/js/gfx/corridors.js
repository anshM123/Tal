/* Talon — the two environments the aircraft flies after the interception.
 *
 * A concrete utility tunnel, then a rail and power corridor. Both are places where
 * autonomy is genuinely useful and genuinely hard: no sky, no GNSS, no room for
 * error, and infrastructure that has to be inspected whether or not the light is
 * good. They are built the same way as everything else here — from parameters.
 *
 * Lighting inside the tunnel is baked per vertex into the aux.y channel and
 * multiplied by the material's `lamp` colour in the surface shader, so the pools of
 * light from the bulkhead fittings are real falloff from real fixture positions
 * rather than a fog trick.
 */

import { merge, loft, roundedBox, cylinder, sphere, plane, translate, xform, scaleGeo, bakeAO } from '../lib/geo.js';
import { meshFromGeometry } from '../lib/gl.js';
import { LineSystem, PointSystem } from './core.js';
import { m4, trs, hexToLinear, clamp, lerp, smoothstep } from '../lib/m4.js';
import { makeRng, fbm1, fbm2 } from '../lib/rand.js';

/* ------------------------------------------------------------------ */
/* shared                                                               */
/* ------------------------------------------------------------------ */

const MAT = {
  concrete: { base: hexToLinear('#4b483f'), rough: 0.88, metal: 0.0, rimCol: hexToLinear('#8fa2ab'), rimI: 0.030 },
  screed:   { base: hexToLinear('#464339'), rough: 0.92, metal: 0.0, rimCol: hexToLinear('#7d8f98'), rimI: 0.022 },
  galv:     { base: hexToLinear('#3c4045'), rough: 0.62, metal: 0.30, rimCol: hexToLinear('#8ea3ad'), rimI: 0.018 },
  conduit:  { base: hexToLinear('#26282a'), rough: 0.70, metal: 0.15, rimCol: hexToLinear('#7d939d'), rimI: 0.018 },
  duct:     { base: hexToLinear('#494d51'), rough: 0.60, metal: 0.55, rimCol: hexToLinear('#a8bcc6'), rimI: 0.050 },
  lampBody: { base: hexToLinear('#26282a'), rough: 0.55, metal: 0.2, rimCol: hexToLinear('#9fb4bd'), rimI: 0.05 },
  lampLens: { base: hexToLinear('#0b0c0d'), rough: 0.30, metal: 0.0, emis: hexToLinear('#ffd9a8'), emisI: 5.2 },
  hazard:   { base: hexToLinear('#5a4a20'), rough: 0.72, metal: 0.05, rimCol: hexToLinear('#e0c07a'), rimI: 0.06 },

  ballast:  { base: hexToLinear('#1a1918'), rough: 0.95, metal: 0.0, rimCol: hexToLinear('#7d8b93'), rimI: 0.020 },
  railHead: { base: hexToLinear('#4e5257'), rough: 0.26, metal: 0.88, rimCol: hexToLinear('#b6cad4'), rimI: 0.040 },
  railWeb:  { base: hexToLinear('#33302c'), rough: 0.78, metal: 0.35, rimCol: hexToLinear('#93a6b0'), rimI: 0.035 },
  sleeper:  { base: hexToLinear('#2a2723'), rough: 0.92, metal: 0.0, rimCol: hexToLinear('#8496a0'), rimI: 0.022 },
  mast:     { base: hexToLinear('#2e3237'), rough: 0.62, metal: 0.55, rimCol: hexToLinear('#a6bfca'), rimI: 0.055 },
  cabinet:  { base: hexToLinear('#2a2d30'), rough: 0.70, metal: 0.12, rimCol: hexToLinear('#8ea7b2'), rimI: 0.040 },
  pipe:     { base: hexToLinear('#2b2d2f'), rough: 0.70, metal: 0.30, rimCol: hexToLinear('#8ba0aa'), rimI: 0.025 },
  earth:    { base: hexToLinear('#141311'), rough: 0.96, metal: 0.0, rimCol: hexToLinear('#6f7d86'), rimI: 0.015, ao: 0 },
  signalRed:   { base: hexToLinear('#0c0a0a'), rough: 0.3, metal: 0, emis: hexToLinear('#ff3a24'), emisI: 3.4 },
  signalGreen: { base: hexToLinear('#0a0c0a'), rough: 0.3, metal: 0, emis: hexToLinear('#2fe07a'), emisI: 3.0 },
};
export { MAT as CORRIDOR_MAT };

/* Bake point lights into aux.y. Deterministic, done once, and it is the reason the
   tunnel has pools of light instead of a uniform grey wash. */
function bakeLamps(geos, lamps, { falloff = 0.52, ambient = 0.05, clampTo = 3.2 } = {}) {
  for (const g of geos) {
    const p = g.position, n = g.normal;
    const cnt = p.length / 3;
    if (!g.aux || g.aux.length !== cnt * 3) g.aux = new Float32Array(cnt * 3).fill(1);
    for (let i = 0; i < cnt; i++) {
      let sum = ambient;
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      const nx = n[i * 3], ny = n[i * 3 + 1], nz = n[i * 3 + 2];
      for (const L of lamps) {
        const dx = L[0] - x, dy = L[1] - y, dz = L[2] - z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > 900) continue;
        const d = Math.sqrt(d2) + 1e-3;
        const ndl = Math.max(0, (dx * nx + dy * ny + dz * nz) / d);
        sum += (L[3] ?? 1) * ndl / (1 + falloff * d2 * 0.09);
      }
      g.aux[i * 3 + 1] = Math.min(clampTo, sum);
    }
  }
  return geos;
}

/* ------------------------------------------------------------------ */
/* the tunnel                                                           */
/* ------------------------------------------------------------------ */

export const TUNNEL = {
  x0: -20, x1: 190,
  w: 2.35,          // half-width of the bore
  wall: 2.15,       // springing line: where the arch starts
  bay: 2.60,        // formwork ring spacing
  lampGap: 8.5,
  path(x) {         // the bore does not run straight: the camera has to weave
    return {
      z: 5.6 * Math.sin((x + 30) * 0.0165) + 1.9 * Math.sin(x * 0.043 + 1.1),
      y: 0.9 * Math.sin(x * 0.021 + 0.4),
    };
  },
};

function boreProfile(inset) {
  const pts = [];
  const w = TUNNEL.w - inset, h = TUNNEL.wall;
  const N = 16;
  pts.push([-w, 0.02]);
  pts.push([w, 0.02]);
  pts.push([w, h]);
  for (let i = 1; i < N; i++) {
    const a = (i / N) * Math.PI;
    pts.push([w * Math.cos(a), h + w * Math.sin(a)]);
  }
  pts.push([-w, h]);
  return pts;
}

/* Sweep a closed 2-D profile (z,y) along the bore centreline. Everything in the
   tunnel is built this way, so nothing has a visible segment seam. */
function sweep(profileFn, { x0, x1, n, inward = false }) {
  const sections = [];
  for (let i = 0; i <= n; i++) {
    const x = lerp(x0, x1, i / n);
    const c = TUNNEL.path(x);
    sections.push(profileFn(x).map(([z, y]) => [x, y + c.y, z + c.z]));
  }
  const g = loft(sections, { closedRing: true, capStart: !inward, capEnd: !inward });
  return g;
}

const rect = (z0, z1, y0, y1) => [[z0, y0], [z1, y0], [z1, y1], [z0, y1]];
function circ(cz, cy, r, n = 10) {
  const o = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; o.push([cz + Math.cos(a) * r, cy + Math.sin(a) * r]); }
  return o;
}

export function createTunnel(gl, { quality = 2 } = {}) {
  const rng = makeRng(60317);
  const step = quality > 1 ? 1.30 : 2.6;
  const nx = Math.round((TUNNEL.x1 - TUNNEL.x0) / step);
  const SW = { x0: TUNNEL.x0, x1: TUNNEL.x1, n: nx };

  /* --- the bore: a swept shell with a formwork ring every bay --- */
  const shell = sweep((x) => {
    const phase = ((x % TUNNEL.bay) + TUNNEL.bay) % TUNNEL.bay;
    return boreProfile(phase < 0.20 ? -0.055 : 0);
  }, { ...SW, inward: true });
  /* we stand inside the shell, so its normals face in. The winding is already
     correct for that; only the lofted normals need reversing. */
  for (let i = 0; i < shell.normal.length; i++) shell.normal[i] = -shell.normal[i];

  const floorParts = [], serviceParts = [], galvParts = [], hazardParts = [];
  const lampBodies = [], lampLenses = [], lamps = [];

  /* walkway kerb along the left, drainage channel on the right */
  floorParts.push(sweep(() => rect(-TUNNEL.w + 0.04, -TUNNEL.w + 0.66, -0.06, 0.19), SW));
  serviceParts.push(sweep(() => rect(TUNNEL.w - 0.54, TUNNEL.w - 0.30, -0.05, 0.052), SW));

  /* --- services: cable trays, conduits, a ventilation duct at the crown --- */
  for (const [ty, tw] of [[1.62, 0.42], [1.32, 0.34]]) {
    const z0 = -TUNNEL.w + 0.30 - tw / 2, z1 = -TUNNEL.w + 0.30 + tw / 2;
    galvParts.push(sweep(() => rect(z0, z1, ty, ty + 0.05), SW));
    galvParts.push(sweep(() => rect(z1 - 0.03, z1, ty, ty + 0.10), SW));
    galvParts.push(sweep(() => rect(z0, z0 + 0.03, ty, ty + 0.10), SW));
  }
  for (const [cy, cz, cr] of [[1.02, 0.26, 0.055], [0.86, 0.26, 0.045], [1.02, 0.40, 0.038], [0.70, 0.30, 0.032]]) {
    serviceParts.push(sweep(() => circ(TUNNEL.w - cz, cy, cr, 8), SW));
  }
  const dz = 0.78, dy = TUNNEL.wall + TUNNEL.w - 0.52;
  galvParts.push(sweep(() => circ(dz, dy, 0.30, 14), SW));

  /* hangers and bulkhead fittings, on the bay pitch */
  for (let x = TUNNEL.x0 + 3; x < TUNNEL.x1; x += TUNNEL.bay) {
    const c = TUNNEL.path(x);
    for (const s2 of [-0.26, 0.26]) {
      const h = roundedBox(0.045, 0.62, 0.045, 0.01, 1);
      translate(h, x, c.y + dy + 0.30, c.z + dz + s2);
      galvParts.push(h);
    }
  }

  let li = 0;
  for (let x = TUNNEL.x0 + 6; x < TUNNEL.x1; x += TUNNEL.lampGap, li++) {
    const c = TUNNEL.path(x);
    const side = li % 2 ? 1 : -1;
    const lz = c.z + side * (TUNNEL.w - 0.16);
    const ly = c.y + TUNNEL.wall + 0.30;
    const body = roundedBox(0.46, 0.15, 0.13, 0.03, 2);
    xform(body, trs(m4(), x, ly, lz, side * 0.42, 0, 0));
    lampBodies.push(body);
    const lens = roundedBox(0.38, 0.05, 0.10, 0.02, 1);
    xform(lens, trs(m4(), x, ly - 0.078, lz - side * 0.048, side * 0.42, 0, 0));
    lampLenses.push(lens);
    /* a couple of fittings are dark: infrastructure is never fully maintained */
    if ((li % 7) !== 3) lamps.push([x, ly - 0.15, lz - side * 0.11, 1.0]);
  }

  /* clearance markings at the tightest sections */
  for (let x = TUNNEL.x0 + 24; x < TUNNEL.x1; x += 36) {
    const c = TUNNEL.path(x);
    for (const s2 of [-1, 1]) {
      const m = roundedBox(0.09, 0.58, 0.04, 0.01, 1);
      translate(m, x, c.y + 1.05, c.z + s2 * (TUNNEL.w - 0.03));
      hazardParts.push(m);
    }
  }

  const gShell = shell;
  const gFloor = merge(floorParts);
  const gService = merge(serviceParts);
  const gGalv = merge(galvParts);
  const gHazard = merge(hazardParts);
  const gLampBody = merge(lampBodies);
  const gLampLens = merge(lampLenses);

  bakeLamps([gShell, gFloor, gService, gGalv, gHazard, gLampBody], lamps, { ambient: 0.030 });

  const meshes = {
    shell: meshFromGeometry(gl, gShell),
    floor: meshFromGeometry(gl, gFloor),
    service: meshFromGeometry(gl, gService),
    galv: meshFromGeometry(gl, gGalv),
    hazard: meshFromGeometry(gl, gHazard),
    lampBody: meshFromGeometry(gl, gLampBody),
    lampLens: meshFromGeometry(gl, gLampLens),
  };

  /* airborne dust, which is what actually reads as "underground" */
  const dust = new PointSystem(gl, quality > 1 ? 3200 : 1100);
  for (let i = 0; i < dust.capacity; i++) {
    const x = rng.range(TUNNEL.x0, TUNNEL.x1);
    const c = TUNNEL.path(x);
    dust.P[i * 3] = x;
    dust.P[i * 3 + 1] = c.y + rng.range(0.15, TUNNEL.wall + TUNNEL.w - 0.3);
    dust.P[i * 3 + 2] = c.z + rng.range(-TUNNEL.w + 0.15, TUNNEL.w - 0.15);
    dust.M[i * 3] = rng.range(0.004, 0.016);
    dust.M[i * 3 + 1] = 0;
    dust.M[i * 3 + 2] = rng.next();
  }
  dust.sync(dust.capacity);

  const I = trs(m4(), 0, 0, 0, 0, 0, 0);
  const LAMPCOL = hexToLinear('#ffd0a2').map((v) => v * 1.05);

  return {
    meshes, dust, TUNNEL, lamps,
    draw(stage, o = {}) {
      const op = o.opacity ?? 1;
      const li2 = o.lamp ?? 1;
      const lamp = [LAMPCOL[0] * li2, LAMPCOL[1] * li2, LAMPCOL[2] * li2];
      const half = [lamp[0] * 0.45, lamp[1] * 0.45, lamp[2] * 0.45];
      stage.beginSurfacePass();
      stage.drawSurface(meshes.shell, I, { ...MAT.concrete, opacity: op, lamp, ao: 0 });
      stage.drawSurface(meshes.floor, I, { ...MAT.screed, opacity: op, lamp, ao: 0 });
      stage.drawSurface(meshes.service, I, { ...MAT.conduit, opacity: op, lamp, ao: 0 });
      stage.drawSurface(meshes.galv, I, { ...MAT.galv, opacity: op, lamp: half, ao: 0 });
      stage.drawSurface(meshes.hazard, I, { ...MAT.hazard, opacity: op, lamp, ao: 0 });
      stage.drawSurface(meshes.lampBody, I, { ...MAT.lampBody, opacity: op, lamp: half, ao: 0 });
      stage.drawSurface(meshes.lampLens, I, { ...MAT.lampLens, opacity: op, emisI: MAT.lampLens.emisI * li2, ao: 0 });
    },
  };
}

/* ------------------------------------------------------------------ */
/* the rail and power corridor                                          */
/* ------------------------------------------------------------------ */

export const RAILWAY = {
  x0: -60, x1: 300,
  gauge: 1.435,
  trackZ: [-2.6, 2.6],
  sleeper: 0.63,
  path(x) { return { z: 7.5 * Math.sin((x + 40) * 0.0042), y: 0 }; },
};

function railProfile(scale = 1) {
  /* a real 60E1-ish section: head, web, foot */
  const s = scale;
  return [
    [-0.037 * s, 0], [0.037 * s, 0], [0.037 * s, 0.012 * s], [0.014 * s, 0.030 * s],
    [0.0105 * s, 0.118 * s], [0.0180 * s, 0.132 * s], [0.0360 * s, 0.140 * s],
    [0.0360 * s, 0.160 * s], [0.0180 * s, 0.172 * s], [-0.0180 * s, 0.172 * s],
    [-0.0360 * s, 0.160 * s], [-0.0360 * s, 0.140 * s], [-0.0180 * s, 0.132 * s],
    [-0.0105 * s, 0.118 * s], [-0.014 * s, 0.030 * s], [-0.037 * s, 0.012 * s],
  ];
}

export function createRail(gl, { quality = 2 } = {}) {
  const rng = makeRng(20481);
  const step = quality > 1 ? 3.0 : 6.0;
  const nx = Math.round((RAILWAY.x1 - RAILWAY.x0) / step);

  /* --- ballast prism --- */
  const ballastSections = [];
  for (let i = 0; i <= nx; i++) {
    const x = lerp(RAILWAY.x0, RAILWAY.x1, i / nx);
    const c = RAILWAY.path(x);
    ballastSections.push([
      [x, c.y - 0.9, c.z - 9.6], [x, c.y - 0.02, c.z - 6.2], [x, c.y + 0.30, c.z - 5.4],
      [x, c.y + 0.30, c.z + 5.4], [x, c.y - 0.02, c.z + 6.2], [x, c.y - 0.9, c.z + 9.6],
    ]);
  }
  const gBallast = loft(ballastSections, { closedRing: true });

  /* --- sleepers and rails --- */
  const sleeperParts = [], railHeadParts = [], railWebParts = [], fittingParts = [];
  for (let x = RAILWAY.x0; x < RAILWAY.x1; x += RAILWAY.sleeper) {
    const c = RAILWAY.path(x);
    for (const tz of RAILWAY.trackZ) {
      const s = roundedBox(0.26, 0.20, 2.55, 0.02, 1);
      translate(s, x, c.y + 0.36, c.z + tz);
      sleeperParts.push(s);
    }
  }
  for (const tz of RAILWAY.trackZ) for (const side of [-1, 1]) {
    const sec = [];
    for (let i = 0; i <= nx; i++) {
      const x = lerp(RAILWAY.x0, RAILWAY.x1, i / nx);
      const c = RAILWAY.path(x);
      sec.push(railProfile(1).map(([z, y]) => [x, c.y + 0.46 + y, c.z + tz + side * RAILWAY.gauge / 2 + z]));
    }
    const g = loft(sec, { closedRing: true, capStart: true, capEnd: true });
    railHeadParts.push(g);
  }

  /* --- catenary masts, cantilevers and the contact wire --- */
  const mastParts = [], cabParts = [], pipeParts = [];
  const wires = [];
  for (let x = RAILWAY.x0 + 10; x < RAILWAY.x1; x += 32) {
    const c = RAILWAY.path(x);
    const mz = c.z + 8.2;
    const m = roundedBox(0.28, 8.4, 0.28, 0.04, 2);
    translate(m, x, c.y + 4.2, mz);
    mastParts.push(m);
    for (let b = 0; b < 4; b++) {
      const br = roundedBox(0.10, 0.10, 0.9, 0.02, 1);
      xform(br, trs(m4(), x, c.y + 1.4 + b * 1.9, mz, 0, 0, 0.0));
      mastParts.push(br);
    }
    const base = roundedBox(0.62, 0.42, 0.62, 0.04, 2);
    translate(base, x, c.y + 0.2, mz);
    mastParts.push(base);
    /* cantilever reaching over the near track */
    const arm = roundedBox(0.10, 0.10, 6.4, 0.02, 1);
    translate(arm, x, c.y + 7.6, mz - 3.2);
    mastParts.push(arm);
    const stay = roundedBox(0.08, 0.08, 4.4, 0.02, 1);
    xform(stay, trs(m4(), x, c.y + 6.6, mz - 2.2, 0.42, 0, 0));
    mastParts.push(stay);
    const reg = roundedBox(0.07, 0.62, 0.07, 0.015, 1);
    translate(reg, x, c.y + 7.2, mz - 5.9);
    mastParts.push(reg);
  }
  /* contact and catenary wires as instanced lines */
  for (const [wy, sag] of [[6.85, 0.0], [7.85, 0.42]]) {
    const n = 220;
    const pts = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = lerp(RAILWAY.x0, RAILWAY.x1, i / (n - 1));
      const c = RAILWAY.path(x);
      const span = ((x - RAILWAY.x0 - 10) % 32) / 32;
      pts[i * 3] = x;
      pts[i * 3 + 1] = c.y + wy + sag * Math.sin(span * Math.PI) * -1;
      /* stagger: the contact wire zig-zags across the pantograph */
      pts[i * 3 + 2] = c.z + 2.3 + (wy < 7 ? 0.22 * Math.sin(span * Math.PI * 2) : 0);
    }
    wires.push({ pts, meta: [0, 0, 0] });
  }
  const wireSys = new LineSystem(gl, wires);

  /* --- lineside equipment: relay cabinets, point machines, signals --- */
  const signalParts = [], lensRed = [], lensGreen = [];
  for (let i = 0; i < 14; i++) {
    const x = RAILWAY.x0 + 20 + i * 21 + rng.range(-4, 4);
    const c = RAILWAY.path(x);
    const z = c.z + (i % 2 ? -7.4 : 7.6);
    const cab = roundedBox(0.9, 1.35, 0.62, 0.04, 2);
    translate(cab, x, c.y + 0.68, z);
    cabParts.push(cab);
    const roof = roundedBox(1.05, 0.07, 0.76, 0.02, 1);
    translate(roof, x, c.y + 1.39, z);
    cabParts.push(roof);
  }
  for (let i = 0; i < 6; i++) {
    const x = RAILWAY.x0 + 46 + i * 44;
    const c = RAILWAY.path(x);
    const z = c.z - 6.6;
    const post = cylinder(0.10, 0.09, 4.6, 10, true);
    translate(post, x, c.y + 2.3, z);
    signalParts.push(post);
    const head = roundedBox(0.34, 0.86, 0.30, 0.04, 2);
    translate(head, x, c.y + 4.9, z);
    signalParts.push(head);
    const lens = cylinder(0.085, 0.085, 0.05, 12, true);
    xform(lens, trs(m4(), x - 0.19, c.y + 5.16, z, 0, 0, Math.PI / 2));
    (i % 3 === 0 ? lensRed : lensGreen).push(lens);
    const lens2 = cylinder(0.085, 0.085, 0.05, 12, true);
    xform(lens2, trs(m4(), x - 0.19, c.y + 4.74, z, 0, 0, Math.PI / 2));
    (i % 3 === 0 ? lensGreen : lensRed).push(lens2);
  }
  /* point machine and switch blades where the second track diverges */
  {
    const x = RAILWAY.x0 + 168;
    const c = RAILWAY.path(x);
    const pm = roundedBox(1.5, 0.45, 0.55, 0.04, 2);
    translate(pm, x, c.y + 0.62, c.z + RAILWAY.trackZ[1] + 1.75);
    cabParts.push(pm);
    for (let k = 0; k < 10; k++) {
      const rod = roundedBox(0.07, 0.07, 1.5, 0.015, 1);
      translate(rod, x - 0.6 + k * 0.14, c.y + 0.52, c.z + RAILWAY.trackZ[1] + 0.9);
      cabParts.push(rod);
    }
  }

  /* --- a pipeline run on trestles alongside, and an overbridge --- */
  for (let x = RAILWAY.x0; x < RAILWAY.x1; x += 4.0) {
    const c = RAILWAY.path(x);
    const t = roundedBox(0.16, 1.5, 0.16, 0.02, 1);
    translate(t, x, c.y + 0.75, c.z - 12.5);
    pipeParts.push(t);
    const cap = roundedBox(0.4, 0.12, 1.1, 0.02, 1);
    translate(cap, x, c.y + 1.52, c.z - 12.5);
    pipeParts.push(cap);
  }
  for (const [pz, pr] of [[-12.2, 0.30], [-12.9, 0.22]]) {
    const sec = [];
    for (let i = 0; i <= nx; i++) {
      const x = lerp(RAILWAY.x0, RAILWAY.x1, i / nx);
      const c = RAILWAY.path(x);
      const ringPts = [];
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        ringPts.push([x, c.y + 1.72 + Math.sin(a) * pr, c.z + pz + Math.cos(a) * pr]);
      }
      sec.push(ringPts);
    }
    pipeParts.push(loft(sec, { closedRing: true, capStart: true, capEnd: true }));
  }
  {
    const x = RAILWAY.x0 + 232;
    const c = RAILWAY.path(x);
    const deck = roundedBox(7.2, 0.95, 42, 0.10, 2);
    translate(deck, x, c.y + 9.4, c.z);
    mastParts.push(deck);
    const para = roundedBox(7.4, 1.1, 0.35, 0.05, 2);
    translate(para, x, c.y + 10.4, c.z - 21);
    mastParts.push(para);
    const para2 = roundedBox(7.4, 1.1, 0.35, 0.05, 2);
    translate(para2, x, c.y + 10.4, c.z + 21);
    mastParts.push(para2);
    for (const az of [-14.5, 14.5]) {
      const ab = roundedBox(7.6, 9.0, 3.4, 0.12, 2);
      translate(ab, x, c.y + 4.5, c.z + az * 1.28);
      mastParts.push(ab);
    }
  }

  /* --- ground --- */
  const ground = plane(1400, 1400, 1, 1);
  translate(ground, 120, -0.92, 0);

  const gSleeper = merge(sleeperParts), gRail = merge(railHeadParts),
    gMast = merge(mastParts), gCab = merge(cabParts.concat(signalParts)), gPipe = merge(pipeParts);

  const meshes = {
    ballast: meshFromGeometry(gl, gBallast),
    sleeper: meshFromGeometry(gl, gSleeper),
    rail: meshFromGeometry(gl, gRail),
    mast: meshFromGeometry(gl, gMast),
    cab: meshFromGeometry(gl, gCab),
    pipe: meshFromGeometry(gl, gPipe),
    ground: meshFromGeometry(gl, ground),
    lensRed: meshFromGeometry(gl, merge(lensRed)),
    lensGreen: meshFromGeometry(gl, merge(lensGreen)),
  };

  /* ballast stones, so the bed is not a smooth prism */
  const stones = new PointSystem(gl, quality > 1 ? 5200 : 1800);
  let n = 0;
  for (let i = 0; i < stones.capacity; i++) {
    const x = rng.range(RAILWAY.x0, RAILWAY.x1);
    const c = RAILWAY.path(x);
    const z = c.z + rng.range(-7.4, 7.4);
    stones.P[n * 3] = x;
    stones.P[n * 3 + 1] = c.y + 0.30 - Math.max(0, Math.abs(z - c.z) - 5.4) * 0.26 + rng.range(-0.02, 0.05);
    stones.P[n * 3 + 2] = z;
    stones.M[n * 3] = rng.range(0.035, 0.085);
    stones.M[n * 3 + 1] = 0;
    stones.M[n * 3 + 2] = rng.next();
    n++;
  }
  stones.sync(n);

  const I = trs(m4(), 0, 0, 0, 0, 0, 0);

  return {
    meshes, stones, wireSys, RAILWAY,
    draw(stage, o = {}) {
      const op = o.opacity ?? 1;
      stage.beginSurfacePass();
      stage.drawSurface(meshes.ground, I, { ...MAT.earth, opacity: op });
      stage.drawSurface(meshes.ballast, I, { ...MAT.ballast, opacity: op, ao: 0 });
      stage.drawSurface(meshes.sleeper, I, { ...MAT.sleeper, opacity: op, ao: 0 });
      stage.drawSurface(meshes.pipe, I, { ...MAT.pipe, opacity: op, ao: 0 });
      stage.drawSurface(meshes.mast, I, { ...MAT.mast, opacity: op, ao: 0 });
      stage.drawSurface(meshes.cab, I, { ...MAT.cabinet, opacity: op, ao: 0 });
      stage.drawSurface(meshes.rail, I, { ...MAT.railHead, opacity: op, ao: 0 });
      const si = o.signals ?? 1;
      stage.drawSurface(meshes.lensRed, I, { ...MAT.signalRed, opacity: op, emisI: MAT.signalRed.emisI * si, ao: 0 });
      stage.drawSurface(meshes.lensGreen, I, { ...MAT.signalGreen, opacity: op, emisI: MAT.signalGreen.emisI * si, ao: 0 });
    },
  };
}
