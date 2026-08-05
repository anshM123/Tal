/* Talon — station-keeping failure over a solar array.
 *
 * A real and well-known failure mode: visual-inertial odometry over a large specular
 * surface. As the sun drops, the panels stop providing trackable texture and start
 * providing moving reflections instead. Pose confidence decays, the lateral estimate
 * acquires a bias, and the controller flies the aircraft off station while believing it
 * is holding position. Correcting a biased estimate produces overshoot; overshoot takes
 * the aircraft over more glass, which costs more confidence. It is a positive feedback
 * loop, and it ends with a rolled multirotor that is also sinking, because a rolled
 * rotor disc supports less than its own weight.
 *
 * Everything the site shows during the failure is integrated here.
 */

import { clamp, lerp, smoothstep } from '../lib/m4.js';
import { fbm1 } from '../lib/rand.js';

export const TUNE = {
  kp: 1.8, kd: 1.35, anti: 3.0, aero: 0.22, altBias: 1.6, alt: 0.30, integ: 0.06,
  decayA: 3.6, decayB: 12.0, decayDepth: 0.86,
  biasBase: -1.15, biasStep: 1.45, anchorHz: 0.45,
  estW0: 42, estW1: 1.8, attK: 12.0, attD: 5.4, velNoise: 0.9,
};

export const HOVER = {
  station: { x: 4, y: 4.60, z: 0.35 }, // commanded hold point above the inspected row
  speed: 1.35,                        // slow translation along the row while inspecting
  g: 9.81,
  armR: 0.93,                         // rotor centre radius, for tip clearance
  propR: 0.42,
  duration: 15.0,
};

/* Panel geometry, mirrored from gfx/solar.js so the physics and the scene agree. */
export const PANEL = { rowGap: 7.4, tilt: 0.44, hubY: 1.85, slope: 3.9 };
const HALF = (PANEL.slope / 2) * Math.cos(PANEL.tilt);
export const EDGE_Z = -(PANEL.slope / 2) * Math.cos(PANEL.tilt);
export const EDGE_Y = PANEL.hubY + (PANEL.slope / 2) * Math.sin(PANEL.tilt);

/* Surface height of whichever row is under a given lateral position. */
export function surfaceY(z) {
  const k = Math.round(z / PANEL.rowGap);
  const dz = z - k * PANEL.rowGap;
  if (Math.abs(dz) > HALF) return 0;
  return PANEL.hubY - dz * Math.tan(PANEL.tilt);
}

/* Shortest distance from the four rotor tips to the array, including the raised edge. */
export function clearanceAt(y, z, roll) {
  let best = 1e9;
  const c = Math.cos(roll), s = Math.sin(roll);
  for (const side of [-1, 1]) {
    /* rotor tip in the roll plane; +Y up, +Z starboard */
    const ly = 0, lz = side * (HOVER.armR + HOVER.propR);   // the swept disc, not the hub
    const ty = y + (ly * c - lz * s);
    const tz = z + (ly * s + lz * c);
    /* distance to the panel plane of the nearest row */
    const k = Math.round(tz / PANEL.rowGap);
    const dz = tz - k * PANEL.rowGap;
    let d;
    if (Math.abs(dz) <= HALF) {
      const sy = PANEL.hubY - dz * Math.tan(PANEL.tilt);
      d = (ty - sy) * Math.cos(PANEL.tilt);
    } else {
      /* outside the table: distance to the nearest raised edge line */
      const ez = k * PANEL.rowGap + Math.sign(dz) * HALF;
      const ey = PANEL.hubY - Math.sign(dz) * HALF * Math.tan(PANEL.tilt);
      d = Math.hypot(ty - ey, tz - ez);
    }
    best = Math.min(best, d);
  }
  return best;
}

/* The interception happens the moment the projected impact stops being recoverable.
   This is the gap, in metres, at which the record stops and the eagle takes over. */
export const CATCH_GAP = 0.16;

export function simulateHover({ dt = 0.02, seed = 0 } = {}) {
  const n = Math.ceil(HOVER.duration / dt) + 2;
  const rec = {
    n: 0, dt,
    t: new Float32Array(n), x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
    roll: new Float32Array(n), pitch: new Float32Array(n), yaw: new Float32Array(n),
    conf: new Float32Array(n), bias: new Float32Array(n), residual: new Float32Array(n),
    clear: new Float32Array(n), rollCmd: new Float32Array(n), sink: new Float32Array(n),
  };

  let t = 0;
  let x = HOVER.station.x, y = HOVER.station.y, z = HOVER.station.z;
  let vz = 0, vy = 0;
  let roll = 0, rollRate = 0, rollLag = 0, rateLag = 0;
  let integ = 0;

  const ev = { drift: -1, correct: -1, degraded: -1, sinking: -1, brink: -1 };
  let minClear = 1e9;

  for (let i = 0; i < n; i++) {
    /* --- pose confidence: healthy, then decaying once the array goes specular --- */
    const decay = smoothstep(TUNE.decayA, TUNE.decayB, t);
    const flicker = 0.06 * fbm1(t * 2.3 + seed, 3);
    const conf = clamp(0.97 - decay * TUNE.decayDepth + flicker, 0.02, 1);

    /* --- estimator: low confidence lets a lateral bias accumulate, and it jumps
           whenever the tracker re-anchors on a different reflection. The jumps are
           the dangerous part: each one is a step change in the perceived position
           error, and the controller answers a step with everything it has. --- */
    const anchor = Math.floor(t * TUNE.anchorHz);
    const step = fbm1(anchor * 3.7 + 0.5 + seed, 2);
    const bias = (1 - conf) * (TUNE.biasBase + TUNE.biasStep * step);

    /* The velocity estimate degrades with confidence too. Past roughly half confidence
       the damping term changes sign: the loop stops removing energy and starts adding
       it, and station keeping becomes a slowly growing oscillation. */
    const vNoise = TUNE.velNoise * (1 - conf) * fbm1(t * 3.1 + seed * 1.7 + 11.0, 3);
    const vzHat = (vz + vNoise) * (1 - TUNE.anti * (1 - conf));

    const zHat = z + bias;
    const err = HOVER.station.z - zHat;
    integ = clamp(integ + err * dt * conf, -2.5, 2.5);
    const aCmd = clamp(TUNE.kp * err - TUNE.kd * vzHat + TUNE.integ * integ, -8.5, 8.5);
    /* A multirotor banks into the acceleration it wants: the leading side drops. */
    const rollCmd = clamp(Math.atan(aCmd / HOVER.g), -0.78, 0.78);

    /* --- attitude: the inner loop closes on the *estimated* attitude, and the estimate
           comes from the same fusion the odometry is poisoning. As confidence falls the
           estimator bandwidth collapses, which is the same thing as adding phase lag to
           the fastest loop on the aircraft. Past a point the lag exceeds the loop's phase
           margin and the roll axis becomes a growing oscillation: a real, recognisable
           failure, and the reason a degrading multirotor twitches before it departs. --- */
    const wEst = lerp(TUNE.estW1, TUNE.estW0, conf);
    rollLag += wEst * (roll - rollLag) * dt;
    rateLag += wEst * (rollRate - rateLag) * dt;

    const rollAcc = TUNE.attK * (rollCmd - rollLag) - TUNE.attD * rateLag;
    rollRate += rollAcc * dt;
    rollRate *= 1 - 0.5 * dt;
    roll += rollRate * dt;
    roll = clamp(roll, -1.05, 1.05);

    /* --- translation: lateral acceleration is g·tan(roll) --- */
    const az = HOVER.g * Math.tan(roll);
    vz += az * dt;
    vz *= 1 - TUNE.aero * dt;          // aerodynamic damping
    z += vz * dt;

    /* --- altitude: a rolled disc carries less than its weight, so it sinks --- */
    const lift = Math.cos(roll);
    /* the altitude loop is honest but slow, and it cannot keep up once the disc tilts */
    /* altitude comes from the same degraded estimator: it believes it is higher than
       it is, so it quietly reduces collective while the disc is already tilted */
    const yHat = y + (1 - conf) * TUNE.altBias;
    const collective = 1.0 + TUNE.alt * clamp((HOVER.station.y - yHat) * 0.7, -0.8, 0.8);
    const ay = HOVER.g * (collective * lift - 1.0);
    vy += ay * dt;
    vy *= 1 - 0.9 * dt;
    y += vy * dt;

    x += HOVER.speed * dt;

    const clear = clearanceAt(y, z, roll);
    if (t > 2) minClear = Math.min(minClear, clear);
    const residual = Math.abs(rollCmd - roll) + Math.abs(vz) * 0.25;

    if (ev.drift < 0 && Math.abs(z - HOVER.station.z) > 0.35) ev.drift = t;
    if (ev.correct < 0 && t > 4 && Math.abs(rollCmd) > 0.22) ev.correct = t;
    if (ev.degraded < 0 && conf < 0.55) ev.degraded = t;
    if (ev.sinking < 0 && y < HOVER.station.y - 0.8) ev.sinking = t;
    if (ev.brink < 0 && clear < 0.9) ev.brink = t;

    const k = rec.n++;
    rec.t[k] = t; rec.x[k] = x; rec.y[k] = y; rec.z[k] = z;
    rec.roll[k] = roll; rec.rollCmd[k] = rollCmd;
    rec.pitch[k] = -0.05 - 0.03 * Math.sin(t * 0.7);
    rec.yaw[k] = 0.04 * fbm1(t * 0.6 + 3.1, 2);
    rec.conf[k] = conf; rec.bias[k] = bias; rec.residual[k] = residual;
    rec.clear[k] = clear; rec.sink[k] = vy;

    if (clear <= 0.0 && t > 8) break;   // contact — the record is cut before this anyway
    t += dt;
  }

  /* The catch is not a scripted beat: it is the instant of closest approach that the
     run actually produced. Everything after it would have been a collision, so the
     record ends there and the interception takes over. */
  let ci = -1, best = 1e9, bi = rec.n - 1;
  for (let i = 0; i < rec.n; i++) {
    if (rec.t[i] < 8) continue;
    if (rec.clear[i] < best) { best = rec.clear[i]; bi = i; }
    if (ci < 0 && rec.clear[i] <= CATCH_GAP) ci = i;
  }
  if (ci < 0) ci = bi;
  rec.n = ci + 1;

  return { rec, events: ev, minClear: rec.clear[ci], catchIndex: ci };
}
