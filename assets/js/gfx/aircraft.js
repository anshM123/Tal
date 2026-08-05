/* Talon — the aircraft.
 * A heavy-lift industrial inspection multirotor: X-frame, four tapered arms, four motor pods
 * turning twisted NACA 0012 blades, a two-axis gimballed EO head, a lidar puck and arch gear.
 * Everything is generated from engineering-plausible parameters. Nothing is imported.
 * Frame: +X forward, +Y up, +Z starboard. 2.7 m tip to tip, matching the simulation's semi-span.
 */

import { merge, loft, naca4, roundedBox, cylinder, sphere, xform, translate, disc, bakeAO } from '../lib/geo.js';
import { meshFromGeometry } from '../lib/gl.js';
import { m4, trs, mul, hexToLinear, clamp, lerp } from '../lib/m4.js';

/* --- airframe geometry (metres) --- */
const ARM_R = 0.93;          // motor centre, measured from the vehicle centre
const ARM_A = Math.PI / 4;   // X configuration
const PROP_R = 0.42;         // 0.84 m disc — heavy lift
const MOTOR_Y = 0.052;
const HUB_Y = 0.118;
const POD = [0, 1, 2, 3].map((i) => {
  const a = ARM_A + i * (Math.PI / 2);
  return { x: Math.cos(a) * ARM_R, z: Math.sin(a) * ARM_R, a, dir: i % 2 ? 1 : -1 };
});

/* A real industrial airframe: satin black composite shells, graphite structure,
   machined aluminium fittings, and nothing that glows for decoration. */
const MAT = {
  /* woven carbon under a satin clearcoat — dark, but it holds a soft sheen */
  carbon:  { base: hexToLinear('#0a0c0d'), rough: 0.42, metal: 0.04, rimCol: hexToLinear('#6f8593'), rimI: 0.03 },
  /* moulded body panels, very slightly lighter so the silhouette reads */
  shell:   { base: hexToLinear('#101213'), rough: 0.34, metal: 0.05, rimCol: hexToLinear('#7f95a2'), rimI: 0.035 },
  /* machined and anodised fittings */
  alu:     { base: hexToLinear('#565c63'), rough: 0.44, metal: 0.86, rimCol: hexToLinear('#b8ccd6'), rimI: 0.035 },
  /* textured polymer: housings, cable runs, vents */
  polymer: { base: hexToLinear('#0b0d0f'), rough: 0.72, metal: 0.02, rimCol: hexToLinear('#5f7581'), rimI: 0.04 },
  glass:   { base: hexToLinear('#04070b'), rough: 0.045, metal: 0.10, opacity: 0.95, rimCol: hexToLinear('#a9e4f2'), rimI: 0.16 },
  /* rotor blades: matte composite, slight sheen along the leading edge */
  blade:   { base: hexToLinear('#0b0d0e'), rough: 0.38, metal: 0.06, rimCol: hexToLinear('#8aa2b0'), rimI: 0.055 },
  /* the only emissive part on the aircraft, and it is a navigation strobe */
  led:     { base: hexToLinear('#08090b'), rough: 0.4, metal: 0, emis: hexToLinear('#c8e6f0'), emisI: 1.5 },
  mark:    { base: hexToLinear('#23272a'), rough: 0.55, metal: 0.0, rimCol: hexToLinear('#7f97a6'), rimI: 0.03 },
};

/* ---- chassis: lofted superellipse sections, wider than tall ---- */
function chassis() {
  const stations = [
    [-0.330, 0.070, 0.056, 3.2], [-0.300, 0.128, 0.092, 3.0], [-0.235, 0.170, 0.116, 2.9],
    [-0.120, 0.192, 0.130, 2.8], [0.010, 0.196, 0.133, 2.8], [0.130, 0.188, 0.128, 2.9],
    [0.235, 0.162, 0.112, 3.0], [0.310, 0.116, 0.084, 3.2], [0.352, 0.066, 0.052, 3.5],
  ];
  const N = 20;
  const sections = stations.map(([x, w, h, p]) => {
    const ring = [];
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      const py = Math.sign(s) * Math.pow(Math.abs(s), 2 / p) * h;
      const pz = Math.sign(c) * Math.pow(Math.abs(c), 2 / p) * w;
      ring.push([x, py * (py < 0 ? 0.82 : 1), pz]);
    }
    return ring;
  });
  return loft(sections, { closedRing: true, capStart: true, capEnd: true });
}

/* ---- tapered arm running out to a motor pod ---- */
function arm(len) {
  const g = cylinder(0.042, 0.031, len, 14, true);
  xform(g, trs(m4(), len / 2, 0, 0, 0, 0, -Math.PI / 2));
  return g;
}

function motorPod() {
  const parts = [];
  parts.push(cylinder(0.056, 0.052, 0.062, 22, true));
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const f = roundedBox(0.007, 0.048, 0.016, 0.002, 2);
    xform(f, trs(m4(), Math.cos(a) * 0.058, 0, Math.sin(a) * 0.058, 0, -a, 0));
    parts.push(f);
  }
  const bell = cylinder(0.044, 0.030, 0.028, 20, true);
  translate(bell, 0, 0.044, 0);
  parts.push(bell);
  const shaft = cylinder(0.008, 0.008, 0.03, 8, true);
  translate(shaft, 0, 0.064, 0);
  parts.push(shaft);
  return merge(parts);
}

/* ---- real propeller section: twisted NACA 0012 ---- */
function propBlade({ R = PROP_R, root = 0.045 } = {}) {
  const prof = naca4('0012', 14);
  const S = 9;
  const sections = [];
  for (let i = 0; i < S; i++) {
    const u = i / (S - 1);
    const r = lerp(root, R, u);
    const chord = lerp(0.118, 0.062, Math.pow(u, 0.7)) * (u > 0.93 ? 0.5 : 1);
    const twist = lerp(0.46, 0.10, u);
    const c = Math.cos(twist), s = Math.sin(twist);
    sections.push(prof.map(([px, py]) => {
      const x0 = (px - 0.32) * chord, y0 = py * chord;
      return [x0 * c - y0 * s, x0 * s + y0 * c, r];
    }));
  }
  return loft(sections, { closedRing: true, capStart: true, capEnd: true });
}

export function createAircraft(gl) {
  const carbonParts = [], shellParts = [], aluParts = [], polyParts = [], glassParts = [];

  shellParts.push(chassis());

  /* top deck: battery pack, lidar puck, GNSS mast */
  const battery = roundedBox(0.31, 0.090, 0.27, 0.024, 3);
  translate(battery, -0.03, 0.150, 0);
  carbonParts.push(battery);
  const batteryLip = roundedBox(0.20, 0.014, 0.16, 0.006, 2);
  translate(batteryLip, -0.03, 0.196, 0);
  aluParts.push(batteryLip);

  const puck = cylinder(0.062, 0.058, 0.036, 24, true);
  translate(puck, 0.170, 0.152, 0);
  polyParts.push(puck);
  const puckBand = cylinder(0.064, 0.064, 0.013, 24, false);
  translate(puckBand, 0.170, 0.156, 0);
  glassParts.push(puckBand);

  const mast = cylinder(0.011, 0.009, 0.135, 10, true);
  translate(mast, -0.24, 0.235, 0);
  polyParts.push(mast);
  const gnss = cylinder(0.048, 0.046, 0.016, 18, true);
  translate(gnss, -0.24, 0.308, 0);
  shellParts.push(gnss);

  /* arms, shoulder clamps, motor pods, cable runs */
  const armLen = ARM_R - 0.135;
  for (const p of POD) {
    const a = arm(armLen);
    xform(a, trs(m4(), Math.cos(p.a) * 0.135, MOTOR_Y, Math.sin(p.a) * 0.135, 0, -p.a, 0));
    carbonParts.push(a);

    const shoulder = roundedBox(0.11, 0.085, 0.085, 0.022, 3);
    xform(shoulder, trs(m4(), Math.cos(p.a) * 0.155, MOTOR_Y, Math.sin(p.a) * 0.155, 0, -p.a, 0));
    shellParts.push(shoulder);

    /* cable run taped along the top of each arm */
    const cable = cylinder(0.009, 0.009, armLen * 0.86, 8, true);
    xform(cable, trs(m4(), Math.cos(p.a) * (0.135 + armLen * 0.45), MOTOR_Y + 0.038, Math.sin(p.a) * (0.135 + armLen * 0.45), 0, -p.a, -Math.PI / 2));
    polyParts.push(cable);

    const mount = roundedBox(0.115, 0.042, 0.098, 0.016, 3);
    xform(mount, trs(m4(), p.x, MOTOR_Y + 0.012, p.z, 0, -p.a, 0));
    shellParts.push(mount);

    const pod = motorPod();
    translate(pod, p.x, MOTOR_Y + 0.055, p.z);
    aluParts.push(pod);

    /* arm-tip navigation strobe housing */
    const strobe = cylinder(0.013, 0.011, 0.014, 10, true);
    translate(strobe, p.x, MOTOR_Y - 0.026, p.z);
    polyParts.push(strobe);
  }

  /* arch landing gear */
  for (const zs of [-1, 1]) {
    const skid = roundedBox(0.70, 0.038, 0.036, 0.014, 2);
    translate(skid, 0.02, -0.335, zs * 0.30);
    carbonParts.push(skid);
    for (const xs of [-0.20, 0.24]) {
      const leg = roundedBox(0.034, 0.250, 0.032, 0.013, 2);
      xform(leg, trs(m4(), xs, -0.215, zs * 0.24, zs * -0.28, 0, 0));
      carbonParts.push(leg);
      const foot = roundedBox(0.058, 0.034, 0.058, 0.014, 2);
      translate(foot, xs, -0.100, zs * 0.175);
      shellParts.push(foot);
    }
  }

  /* underside sensor bay + status light */
  const bay = roundedBox(0.22, 0.055, 0.20, 0.02, 3);
  translate(bay, -0.06, -0.115, 0);
  polyParts.push(bay);
  const ledGeo = sphere(0.009, 12, 8);
  translate(ledGeo, -0.35, 0.055, 0);

  /* gimbal yoke under the nose (the roll stage is fixed; the head pans and tilts) */
  const yoke = roundedBox(0.030, 0.115, 0.175, 0.012, 3);
  translate(yoke, 0.245, -0.115, 0);
  aluParts.push(yoke);
  for (const zs of [-1, 1]) {
    const yokeArm = roundedBox(0.028, 0.090, 0.024, 0.010, 2);
    translate(yokeArm, 0.245, -0.175, zs * 0.082);
    aluParts.push(yokeArm);
  }

  /* rear antennae */
  for (const zs of [-1, 1]) {
    const ant = roundedBox(0.010, 0.115, 0.007, 0.003, 2);
    xform(ant, trs(m4(), -0.36, -0.075, zs * 0.075, zs * 0.32, 0, 0.42));
    polyParts.push(ant);
  }

  /* cooling vents */
  for (let i = 0; i < 4; i++) for (const zs of [-1, 1]) {
    const v = roundedBox(0.011, 0.030, 0.005, 0.0015, 2);
    translate(v, -0.16 + i * 0.026, 0.030, zs * 0.192);
    polyParts.push(v);
  }

  /* --- mechanical detail: seams, fasteners, heat sink, service hatch --- */
  /* the hatch seam that splits the upper and lower shells */
  for (const zs of [-1, 1]) {
    const seam = roundedBox(0.52, 0.006, 0.010, 0.002, 1);
    translate(seam, 0.02, 0.052, zs * 0.176);
    polyParts.push(seam);
  }
  const noseSeam = roundedBox(0.010, 0.006, 0.30, 0.002, 1);
  translate(noseSeam, 0.246, 0.048, 0);
  polyParts.push(noseSeam);

  /* countersunk fasteners around the battery deck and shoulders */
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const f = cylinder(0.0075, 0.0075, 0.005, 8, true);
    translate(f, -0.03 + Math.cos(a) * 0.175, 0.196, Math.sin(a) * 0.152);
    aluParts.push(f);
  }
  for (const p of POD) for (const d of [-1, 1]) {
    const f = cylinder(0.0065, 0.0065, 0.005, 8, true);
    translate(f, Math.cos(p.a) * 0.155 - Math.sin(p.a) * d * 0.030,
      MOTOR_Y + 0.044, Math.sin(p.a) * 0.155 + Math.cos(p.a) * d * 0.030);
    aluParts.push(f);
  }

  /* avionics heat sink on the rear deck */
  for (let i = 0; i < 9; i++) {
    const fin = roundedBox(0.006, 0.030, 0.13, 0.002, 1);
    translate(fin, -0.145 + i * 0.0125, 0.118, 0);
    aluParts.push(fin);
  }

  /* forward obstacle-sensing stereo pair, recessed into the nose */
  for (const zs of [-1, 1]) {
    const housing = roundedBox(0.028, 0.042, 0.046, 0.010, 2);
    translate(housing, 0.318, -0.010, zs * 0.072);
    polyParts.push(housing);
    const lens = cylinder(0.015, 0.014, 0.008, 14, true);
    xform(lens, trs(m4(), 0.331, -0.010, zs * 0.072, 0, 0, Math.PI / 2));
    glassParts.push(lens);
  }
  /* downward range finder */
  const rangefinder = cylinder(0.019, 0.017, 0.016, 14, true);
  translate(rangefinder, -0.06, -0.143, 0.055);
  polyParts.push(rangefinder);

  /* a very small raised mark on the port shoulder — the only branding on the aircraft */
  const markPlate = roundedBox(0.052, 0.003, 0.016, 0.001, 1);
  translate(markPlate, -0.075, 0.118, -0.148);
  const markGeo = markPlate;

  const gCarbon = merge(carbonParts), gShell = merge(shellParts), gAlu = merge(aluParts),
    gPoly = merge(polyParts), gGlass = merge(glassParts), gMark = markGeo;
  /* occlusion is baked against the whole airframe, so parts shadow each other */
  bakeAO([gCarbon, gShell, gAlu, gPoly, gGlass, gMark], merge([gCarbon, gShell, gAlu, gPoly]),
    { res: 80, rays: 15, radius: 0.30, strength: 0.95 });

  const gimbalHead = merge([
    roundedBox(0.115, 0.105, 0.100, 0.022, 3),
    (() => { const g = cylinder(0.042, 0.040, 0.026, 20, true); xform(g, trs(m4(), 0.062, 0.006, 0, 0, 0, Math.PI / 2)); return g; })(),
  ]);
  bakeAO([gimbalHead], gimbalHead, { res: 32, rays: 8, radius: 0.08, strength: 0.7 });

  const meshes = {
    carbon: meshFromGeometry(gl, gCarbon),
    shell: meshFromGeometry(gl, gShell),
    alu: meshFromGeometry(gl, gAlu),
    poly: meshFromGeometry(gl, gPoly),
    glass: meshFromGeometry(gl, gGlass),
    mark: meshFromGeometry(gl, gMark),
    led: meshFromGeometry(gl, ledGeo),
    blade: meshFromGeometry(gl, propBlade()),
    hub: meshFromGeometry(gl, merge([
      cylinder(0.030, 0.022, 0.030, 16, true),
      (() => { const g = cylinder(0.014, 0.012, 0.012, 10, true); translate(g, 0, 0.020, 0); return g; })(),
    ])),
    disc: meshFromGeometry(gl, disc(PROP_R + 0.006, 48)),
    gimbal: meshFromGeometry(gl, gimbalHead),
    lens: meshFromGeometry(gl, (() => { const g = cylinder(0.034, 0.031, 0.010, 20, true); xform(g, trs(m4(), 0.078, 0.006, 0, 0, 0, Math.PI / 2)); return g; })()),
  };

  const T = m4(), W = m4();
  const state = { rpm: 0, gimbal: 0, reveal: 1, opacity: 1, spin: 0 };

  function tick(dt, s) {
    Object.assign(state, s);
    state.spin += state.rpm * dt * 34;
  }

  function draw(stage, model, over = {}) {
    stage.beginSurfacePass();
    const rev = over.reveal ?? state.reveal;
    const op = over.opacity ?? state.opacity;
    const base = { reveal: rev, opacity: op };

    stage.drawSurface(meshes.shell, model, { ...MAT.shell, ...base });
    stage.drawSurface(meshes.carbon, model, { ...MAT.carbon, ...base });
    stage.drawSurface(meshes.alu, model, { ...MAT.alu, ...base });
    stage.drawSurface(meshes.poly, model, { ...MAT.polymer, ...base });
    stage.drawSurface(meshes.glass, model, { ...MAT.glass, ...base, opacity: op });
    stage.drawSurface(meshes.mark, model, { ...MAT.mark, ...base });
    stage.drawSurface(meshes.led, model, { ...MAT.led, ...base, emisI: MAT.led.emisI * (over.ledI ?? 1) });

    /* the gimbal head pans and tilts independently of airframe attitude, as a real one does */
    const pan = state.gimbal * 0.55;
    const tilt = -0.22 + Math.sin(state.gimbal * 1.7) * 0.05;
    mul(W, model, trs(T, 0.245, -0.222, 0, 0, pan, tilt));
    stage.drawSurface(meshes.gimbal, W, { ...MAT.polymer, ...base });
    stage.drawSurface(meshes.lens, W, { ...MAT.glass, ...base, opacity: op });

    /* rotors: adjacent discs counter-rotate */
    const blur = clamp(state.rpm, 0, 1);
    for (let i = 0; i < POD.length; i++) {
      const p = POD[i];
      mul(W, model, trs(T, p.x, HUB_Y, p.z, 0, 0, 0));
      stage.drawSurface(meshes.hub, W, { ...MAT.alu, ...base });
      for (let b = 0; b < 2; b++) {
        mul(W, model, trs(T, p.x, HUB_Y, p.z, 0, state.spin * p.dir + b * Math.PI + i * 0.7, 0));
        stage.drawSurface(meshes.blade, W, { ...MAT.blade, ...base, opacity: op * (1 - blur * 0.62) });
      }
    }
  }

  /* the translucent swept disc a spinning rotor actually reads as */
  function drawDiscs(stage, model, alphaMul = 1) {
    stage.beginSurfacePass();
    const a = clamp(state.rpm, 0, 1) * 0.085 * alphaMul;
    if (a <= 0.004) return;
    for (const p of POD) {
      mul(W, model, trs(T, p.x, HUB_Y, p.z, 0, 0, 0));
      stage.drawSurface(meshes.disc, W, { base: hexToLinear('#9fd6e4'), rough: 0.9, metal: 0, opacity: a, rimI: 0, reveal: 1, ao: 0 });
    }
  }

  return { draw, drawDiscs, tick, state, meshes, MAT, POD, PROP_R };
}
