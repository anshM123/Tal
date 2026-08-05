/* Talon — the solar farm at blue hour.
   Rows of tracker tables on torque tubes and piers, a service track, a fence line and
   distant infrastructure. The panel glass is deliberately smooth: at this sun angle the
   array is mostly a mirror of the sky, which is what sells the hour. */

import { merge, roundedBox, cylinder, plane, translate, xform, bakeAO } from '../lib/geo.js';
import { meshFromGeometry } from '../lib/gl.js';
import { PointSystem, LineSystem } from './core.js';
import { m4, trs, hexToLinear, clamp, lerp } from '../lib/m4.js';
import { makeRng, fbm2 } from '../lib/rand.js';

/* --- array layout (metres) --- */
export const FARM = {
  rowGap: 7.4,          // centre-to-centre spacing between rows
  rows: 15,             // rows either side of the inspected one
  tableLen: 12.0,       // along the row
  tableGap: 1.6,
  x0: -90, x1: 150,
  slope: 3.9,           // panel slope length
  tilt: 0.44,           // ~25 degrees
  hubY: 1.85,           // torque-tube height
  inspectRow: 0,        // the row being inspected
};

/* Height of the panel surface at a point, used for clearance and for the shadow. */
export function panelHeight(z) {
  const k = Math.round(z / FARM.rowGap);
  const dz = z - k * FARM.rowGap;
  const half = (FARM.slope * Math.cos(FARM.tilt)) / 2;
  if (Math.abs(dz) > half) return 0;
  return FARM.hubY - dz * Math.tan(FARM.tilt);
}
/* The highest point of a row — the top edge the drone is in danger of clipping. */
export const rowTopY = FARM.hubY + (FARM.slope / 2) * Math.sin(FARM.tilt);
export const rowTopZ = (k) => k * FARM.rowGap - (FARM.slope / 2) * Math.cos(FARM.tilt);

const MAT = {
  glass:  { base: hexToLinear('#04060a'), rough: 0.042, metal: 0.0, rimCol: hexToLinear('#9fd6e8'), rimI: 0.03, ao: 0.5 },
  frame:  { base: hexToLinear('#5e646b'), rough: 0.58, metal: 0.82, rimCol: hexToLinear('#cfe6ee'), rimI: 0.04 },
  steel:  { base: hexToLinear('#43484d'), rough: 0.66, metal: 0.68, rimCol: hexToLinear('#a9c6d2'), rimI: 0.04 },
  dark:   { base: hexToLinear('#1a1c1e'), rough: 0.78, metal: 0.05, rimCol: hexToLinear('#7fa6b6'), rimI: 0.03 },
  earth:  { base: hexToLinear('#100e0c'), rough: 0.95, metal: 0.0, rimCol: hexToLinear('#6d7d88'), rimI: 0.02, ao: 0 },
};
export { MAT as SOLAR_MAT };

function table(len) {
  const parts = [];
  const s = FARM.slope;
  /* glass laminate, tilted about the row axis */
  const g = roundedBox(len, 0.030, s, 0.006, 1);
  xform(g, trs(m4(), 0, FARM.hubY, 0, FARM.tilt, 0, 0));
  /* frame rails around the module edge */
  const fr = [];
  for (const zz of [-s / 2, s / 2]) {
    const r = roundedBox(len, 0.055, 0.05, 0.012, 1);
    translate(r, 0, -0.028, zz);
    fr.push(r);
  }
  for (const xx of [-len / 2, len / 2]) {
    const r = roundedBox(0.05, 0.055, s, 0.012, 1);
    translate(r, xx, -0.028, 0);
    fr.push(r);
  }
  /* module split line down the middle of the table */
  const mid = roundedBox(len, 0.036, 0.05, 0.008, 1);
  const frame = merge(fr.concat([mid]));
  xform(frame, trs(m4(), 0, FARM.hubY, 0, FARM.tilt, 0, 0));
  return { glass: g, frame };
}

export function createSolarFarm(gl, { quality = 2 } = {}) {
  const rng = makeRng(4711);
  const glassParts = [], frameParts = [], steelParts = [], darkParts = [];

  const step = FARM.tableLen + FARM.tableGap;
  const nTables = Math.ceil((FARM.x1 - FARM.x0) / step);
  const rowRange = quality > 1 ? FARM.rows : Math.round(FARM.rows * 0.6);

  for (let k = -rowRange; k <= rowRange; k++) {
    const z = k * FARM.rowGap;
    const far = Math.abs(k);
    /* torque tube runs the length of the row */
    const tube = cylinder(0.11, 0.11, (FARM.x1 - FARM.x0) + 4, 10, true);
    xform(tube, trs(m4(), (FARM.x0 + FARM.x1) / 2, FARM.hubY, z, 0, 0, Math.PI / 2));
    steelParts.push(tube);

    for (let t = 0; t < nTables; t++) {
      const cx = FARM.x0 + t * step + FARM.tableLen / 2;
      const tb = table(FARM.tableLen);
      translate(tb.glass, cx, 0, z);
      translate(tb.frame, cx, 0, z);
      glassParts.push(tb.glass);
      if (far < 7) frameParts.push(tb.frame);

      /* driven pier every other table, with a bearing saddle */
      if (t % 2 === 0) {
        const pier = roundedBox(0.10, FARM.hubY + 0.2, 0.10, 0.02, 1);
        translate(pier, cx - FARM.tableLen / 2, (FARM.hubY - 0.2) / 2, z);
        steelParts.push(pier);
        if (far < 7) {
          const saddle = roundedBox(0.20, 0.13, 0.26, 0.03, 2);
          translate(saddle, cx - FARM.tableLen / 2, FARM.hubY, z);
          darkParts.push(saddle);
        }
      }
    }
    /* string combiner box on the near rows */
    if (far < 5 && k !== 0) {
      const box = roundedBox(0.5, 0.62, 0.28, 0.03, 2);
      translate(box, FARM.x0 + 30 + far * 17, 0.55, z + 1.9);
      darkParts.push(box);
    }
  }

  /* --- distant infrastructure on the horizon --- */
  const distant = [];
  for (let i = 0; i < 9; i++) {
    const x = rng.range(-420, 520), z = rng.range(-560, -260);
    const h = rng.range(16, 34);
    const m = cylinder(0.5, 0.34, h, 6, true);
    translate(m, x, h / 2, z);
    distant.push(m);
    const arm = roundedBox(rng.range(6, 12), 0.5, 0.5, 0.1, 1);
    translate(arm, x, h - 2.5, z);
    distant.push(arm);
    const arm2 = roundedBox(rng.range(5, 9), 0.4, 0.4, 0.1, 1);
    translate(arm2, x, h - 6.5, z);
    distant.push(arm2);
  }
  for (let i = 0; i < 5; i++) {
    const x = rng.range(-300, 420), z = rng.range(-460, -300);
    const b = roundedBox(rng.range(18, 40), rng.range(5, 9), rng.range(12, 22), 0.4, 1);
    translate(b, x, 3.5, z);
    distant.push(b);
  }

  /* --- ground --- */
  const ground = plane(1600, 1600, 1, 1);
  translate(ground, 40, 0, -40);

  /* service track between the array and the horizon */
  const track = roundedBox(520, 0.02, 6.5, 0.02, 1);
  translate(track, 60, 0.012, -(rowRange + 2.2) * FARM.rowGap);
  darkParts.push(track);

  /* fence line */
  const fenceZ = -(rowRange + 4.5) * FARM.rowGap;
  for (let i = 0; i < 60; i++) {
    const post = cylinder(0.05, 0.045, 2.0, 6, true);
    translate(post, -180 + i * 9, 1.0, fenceZ);
    steelParts.push(post);
  }

  const gGlass = merge(glassParts), gFrame = merge(frameParts),
    gSteel = merge(steelParts), gDark = merge(darkParts), gDist = merge(distant);

  const meshes = {
    glass: meshFromGeometry(gl, gGlass),
    frame: meshFromGeometry(gl, gFrame),
    steel: meshFromGeometry(gl, gSteel),
    dark: meshFromGeometry(gl, gDark),
    distant: meshFromGeometry(gl, gDist),
    ground: meshFromGeometry(gl, ground),
  };

  /* sparse scrub between the rows, so the ground is not a bare plane */
  const scrub = new PointSystem(gl, quality > 1 ? 5200 : 2000);
  let n = 0;
  for (let i = 0; i < scrub.capacity; i++) {
    const x = rng.range(-220, 260), z = rng.range(-190, 190);
    if (Math.abs(z % FARM.rowGap) < 1.6) continue;
    scrub.P[n * 3] = x;
    scrub.P[n * 3 + 1] = 0.05 + Math.abs(fbm2(x * 0.09, z * 0.09, 2)) * 0.35;
    scrub.P[n * 3 + 2] = z;
    scrub.M[n * 3] = rng.range(0.10, 0.30);
    scrub.M[n * 3 + 1] = 0;
    scrub.M[n * 3 + 2] = rng.next();
    n++;
  }
  scrub.sync(n);

  const I = trs(m4(), 0, 0, 0, 0, 0, 0);

  return {
    meshes, scrub, FARM,
    draw(stage, o = {}) {
      const op = o.opacity ?? 1;
      stage.beginSurfacePass();
      stage.drawSurface(meshes.ground, I, { ...MAT.earth, opacity: op });
      stage.drawSurface(meshes.distant, I, { ...MAT.dark, opacity: op, ao: 0 });
      stage.drawSurface(meshes.steel, I, { ...MAT.steel, opacity: op, ao: 0 });
      stage.drawSurface(meshes.dark, I, { ...MAT.dark, opacity: op, ao: 0 });
      stage.drawSurface(meshes.frame, I, { ...MAT.frame, opacity: op, ao: 0 });
      stage.drawSurface(meshes.glass, I, { ...MAT.glass, opacity: op });
    },
  };
}
