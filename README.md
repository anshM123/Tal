# Talon.

The website for Talon — the continuous improvement system for autonomous flight.

A scroll-driven, single-scene WebGL film. Scroll position is time: an inspection multirotor
holds station over a solar array at last light, loses its pose estimate over the glass, banks
and sinks until a rotor tip is 0.16 m from a panel — and is caught. Then the same aircraft
flies a utility tunnel and a rail corridor while the system that found the failure, fixed it,
proved the fix and released it is shown end to end.

**Zero dependencies. No build step. No bundler. No package manager.** Clone it, open
`index.html`, or push it to GitHub Pages. Everything — the renderer, the aircraft, the array,
the bird, the tunnel, the physics and every figure — is generated in code at runtime.

---

## The thing that makes it not a landing page

Nothing on the homepage is keyframed. The incident is what happens when you run a model of a
multirotor holding station over a specular surface, in
[`assets/js/sim/hover.js`](assets/js/sim/hover.js):

| Stage | What it actually does |
| --- | --- |
| Perception | Pose confidence decays as the array stops providing trackable texture and starts providing moving reflections |
| Estimation | A lateral bias grows with lost confidence and steps whenever the tracker re-anchors; the velocity estimate degrades with it |
| Control | A saturating PD+I lateral controller banks into the acceleration it commands, with a second-order attitude loop closed on the degraded estimate |
| Flight | Lateral acceleration is g·tan(roll); a rolled disc carries less than its own weight, so the aircraft banks and sinks together |

Run it and this is the run you get:

```
T+ 3.60   pose confidence begins to decay over the array
T+ 7.90   lateral estimate biased; the aircraft leaves station believing it is holding
T+ 8.54   altitude estimate biased high — collective quietly reduced
T+10.42   tracker re-anchors; perceived error changes sign, full correction commanded
T+11.40   rolled disc loses lift — bank angle and sink rate increase together
T+11.74   rotor tip 0.16 m from the panel surface
```

The moment the record stops is not a scripted beat: it is the first frame at which the
projected impact is no longer recoverable, computed from the run. That is when the eagle
arrives. Change a gain in `hover.js` and the interception happens somewhere else.

The analysis half of the film is driven by a second model, the corridor traversal in
[`assets/js/sim/flight.js`](assets/js/sim/flight.js), and everything derived from it is
computed in your browser when the page loads:

* **The failure space.** ~2,200 operating conditions are sampled across eight dimensions and
  each one is executed. The failing regions in the scenario cloud are emergent, not drawn.
* **The counterexample.** The minimal failing scenario is produced by actual delta debugging —
  greedily relaxing each dimension back to nominal while the failure survives.
* **The causal chain.** The timestamps are the event times the simulation recorded.
* **The plots on `/system`.** Drawn from the simulator, not traced by hand.

---

## Running it

```bash
# any static server; ES modules need http(s), not file://
python3 -m http.server 8080
# then open http://localhost:8080
```

### GitHub Pages

Push to a repository and enable Pages on the branch root. `.nojekyll` is included so the
`assets/` directory is served as-is. All paths are relative, so it works at a repository
subpath (`user.github.io/repo/`) without configuration.

---

## Architecture

```
index.html            the film — 17 acts, one continuous journey
system.html           workflow and architecture, with live figures
research.html         SEAL: the protected-evaluation research direction
company.html          mission, positioning, audience
contact.html          request access
assets/
  css/
    base.css          design tokens, typography, nav, footer
    home.css          the film: acts, HUD, instrumentation
    pages.css         editorial inner pages
  js/
    lib/
      m4.js           mat4/vec3 maths, easing, splines, colour
      geo.js          procedural geometry + a voxel ambient-occlusion baker
      gl.js           WebGL2 wrapper: programs, VAO meshes, instancing, render targets
      rand.js         seeded PRNG and value noise
    sim/
      hover.js        the station-keeping failure over the array
      flight.js       the corridor autonomy simulation
      scenarios.js    failure-space search, sensitivity, delta debugging
    gfx/
      core.js         renderer: sky, GGX surface shader, shadows, DOF, HDR post
      aircraft.js     the multirotor, built from NACA blade sections
      solar.js        the array at blue hour
      eagle.js        the interceptor
      corridors.js    the utility tunnel and the rail corridor
      systems.js      scenario field, causal graph, protected evaluation, loop
    ui/
      hud.js          telemetry, projected labels, data-driven copy blocks
      nav.js          navigation and the optional synthesised sound
    home.js           the director: scroll → time → camera → scene state
    pages.js          figures for the inner pages
```

### Renderer

Hand-written WebGL2. No engine.

* **Sky** — an analytic sky function shared between the background pass and the image-based
  lighting, so the array reflects the sky it is actually standing under.
* **Surface shading** — Cook–Torrance GGX with Smith visibility and Schlick Fresnel, three
  analytic lights, sky ambient, an environment specular term, exponential depth fog.
* **Shadows** — a fitted orthographic sun shadow map with 3×3 PCF and front-face culling, so
  the aircraft and the bird lay real shadows across the panels.
* **Baked light** — the tunnel's bulkhead fittings are baked per vertex into a spare attribute
  channel and multiplied in the shader, which is why the pools of light have real falloff from
  real fixture positions instead of being a fog trick.
* **Ambient occlusion** — baked at load by rasterising the model into a voxel occupancy grid
  and marching a golden-spiral hemisphere of rays per vertex.
* **Depth of field** — a depth-texture render target and a separable blur, focused by the
  director on whatever the shot is about.
* **Lines** — polylines expanded to constant-pixel-width quads in the vertex shader and drawn
  with instancing. One draw call renders the entire scenario cloud (~2,200 trajectories).
* **Points** — instanced sprites sized either in metres or in CSS pixels, resolution-independent.
* **Post** — HDR half-float target, threshold bright pass, separable blur at two scales, ACES
  tonemapping, vignette, dither, restrained radial chromatic aberration.
* **Camera** — a physical lens shift, so the subject can sit off-centre for the copy without
  tilting the camera.

### The aircraft

A heavy-lift industrial inspection multirotor, generated from parameters, not imported:

* X-frame with four tapered arms, 0.93 m motor radius, 0.84 m rotors — 2.7 m tip to tip
* Blades lofted from genuine **NACA 0012** sections with real chord taper and twist; adjacent
  rotors counter-rotate and blur into swept discs with RPM
* Satin black composite shells over graphite structure, machined aluminium fittings, hatch
  seams, countersunk fastener rings, a finned avionics heat sink, recessed stereo housings, a
  downward rangefinder, and one very small mark on the deck
* Attitude follows the simulation: it banks into lateral acceleration, as a multirotor must

### The interceptor

A large raptor, generated the same way. Three-segment wings built from a real airfoil with a
chord distribution and a scalloped trailing edge, seven individually posed primaries per wing,
twelve fanning rectrices, scapulars and coverts over the torso, and feet with four toes and
four curved talons that open on the approach and close on the catch. It appears exactly once.

### Scroll choreography

There is no animation library and nothing is triggered. Every act is a pure function of scroll
position, so scrolling backwards runs the simulation backwards, and any scroll position renders
exactly one state. Camera poses are damped toward per-act goals with a stiffness that gives the
movement mass.

---

## Accessibility and performance

There are three presentations, not two.

| Mode | What runs |
| --- | --- |
| `film` | The full scroll film: eased camera moves, idle animation, everything |
| `calm` | The same 3D scene, but nothing moves on its own — no easing, no idle motion. Every change is caused directly by the reader's own scrolling |
| `static` | No canvas; an ordinary document |

* `prefers-reduced-motion` selects **calm**, not static. The setting asks for less autonomous
  movement, not for less content, so the work stays visible and the clock simply stops. A small
  bar offers the full experience or the plain document, and the choice is remembered.
* If WebGL2 is unavailable the static presentation is used and the notice reports why.
* Half-float render targets fall back to 8-bit if `EXT_color_buffer_float` is missing.
* All navigation, buttons and form fields are ordinary HTML elements with visible focus states.
* Adaptive quality: sustained slow frames step down the post chain and pixel ratio. Narrow
  screens get a wider lens, fewer particles and no lens shift.
* Sound is off by default, synthesised (no audio files), and the site is designed to be equally
  good muted.

### Debug parameters

| Query | Effect |
| --- | --- |
| `?q=0` / `?q=1` / `?q=2` | Pin the post-processing quality tier |
| `?dpr=1` | Pin the device pixel ratio |
| `?snap=1` | Disable scroll and camera easing (deterministic frames for capture) |
| `?debug=1` | Expose `window.__talon` with the scene state, stage and camera |
| `?motion=film` / `calm` / `static` | Force a presentation, overriding the OS reduced-motion setting |

---

## Notes on content

Every figure, margin, version identifier and scenario count on this site is produced by the
demonstration models running in the browser. There are no customer results, case studies,
benchmarks, testimonials or deployment statistics anywhere in this repository, and SEAL is
presented as an active research direction with no results claimed.

The contact form is a static build with no backend: it composes the request in the visitor's
mail client. Replace the handler in `assets/js/pages.js` to point at a real endpoint.

Typography is Archivo and IBM Plex Mono, loaded from Google Fonts with a system fallback stack;
the site degrades gracefully offline.

---

## Licence

MIT. See [LICENSE](LICENSE).
