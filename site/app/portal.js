// The strip: the character walks a straight flat lane through the biome's land, the land moving with the walk.
// At the lane's left and right edges a pair of portals loops the lane back onto itself.
// At the lane's front and back ends a pair of portals opens into the next and previous biomes in the same zone,
// showing the neighbor biome's land, sky and fog through the doorway and swapping seamlessly when the camera crosses.
// Going through: only the camera passing through a bubble carries the view across. A camera swung past an edge anywhere else is
// behind that portal, and through its back it sees the land beyond the other edge, as a real doorway would show.
import * as THREE from '../vendor/three.module.min.js';
import { STRIP_END, STRIP_BAND } from './worldgen.js';

export function makeSkyFog(bd, radius, fogNear, fogFar) {
  const top = new THREE.Color(bd.top),
    hor = new THREE.Color(bd.fog),
    g = new THREE.SphereGeometry(radius, 48, 24),
    p = g.attributes.position,
    cols = [];
  for (let i = 0; i < p.count; i++) {
    const c = hor.clone().lerp(top, Math.pow(Math.max(0, p.getY(i) / radius), 0.5));
    cols.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const s = new THREE.Mesh(
    g,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false, transparent: true })
  );
  s.renderOrder = -2;
  return { sky: s, fog: new THREE.Fog(hor, fogNear, fogFar), fogColor: hor.clone() };
}

const VERT = [
  'varying vec2 vUv; varying float vFacing;',
  'void main() {',
  '  vUv = uv;',
  '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
  // how squarely the camera looks at the bubble: seen edge-on, its ring fades so it never shows as a line standing in the field
  '  vFacing = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));',
  '  gl_Position = projectionMatrix * mv;',
  '}',
].join('\n');
const FRAG = [
  'uniform sampler2D map; uniform sampler2D ring; uniform sampler2D swirl; uniform sampler2D warp;',
  'uniform vec2 size; uniform float open; uniform float swirlA; uniform float time; uniform float aspect;',
  'varying vec2 vUv; varying float vFacing;',
  'vec2 turn(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }',
  'void main() {',
  '  vec2 p = (vUv - 0.5) * 2.0;', // the oval fills the quad: 1 where it meets the quad's sides
  '  float a = atan(p.y, p.x * aspect);',
  '  float r = length(p);',
  '  float R = max(0.001, 0.62 * open * (1.0 + 0.02 * sin(a * 7.0 + time * 2.3)));',
  '  float face = smoothstep(0.12, 0.5, vFacing);',
  // the game's portal ring, its band centred on the bubble's edge, turning slowly
  '  vec4 rc = texture2D(ring, 0.5 + turn(p, time * 0.35) / R * 0.3);', // the ring's band just inside to well outside the edge
  // the seam, always drawn: a bright line on the edge in a soft blue glow, flickering a little along the rim as the game's portals do
  '  float e = abs(r - R);',
  '  float flick = 0.8 + 0.2 * sin(a * 13.0 - time * 5.0) * sin(a * 5.0 + time * 2.0);',
  '  float line = exp(-e * 90.0) * flick, glow = exp(-e * 16.0) * 0.55 * flick;',
  '  vec3 seamC = vec3(0.85, 0.97, 1.0) * line + vec3(0.35, 0.7, 1.0) * glow;',
  '  float seamA = clamp(line + glow, 0.0, 1.0) * face * min(1.0, open * 3.0);',
  '  vec3 ringC = rc.rgb * rc.a * face + seamC * face;',
  '  if (r > R) {',
  '    float aOut = max(rc.a * face * min(1.0, open * 3.0), seamA);',
  '    if (aOut < 0.02) discard;',
  '    gl_FragColor = vec4(rc.rgb * rc.a * 1.2 + seamC, aOut);',
  '    #include <colorspace_fragment>',
  '    return;',
  '  }',
  // inside: the far side, rippling with the game's distortion map toward the rim, a swirl while it opens, and the ring over it
  '  vec2 w = texture2D(warp, vUv * 1.3 + vec2(time * 0.02, time * 0.013)).rg - 0.5;',
  '  vec2 q = gl_FragCoord.xy + w * size.y * 0.035 * smoothstep(R * 0.45, R, r);',
  '  vec3 c = texture2D(map, q / size).rgb;',
  '  vec4 sw = texture2D(swirl, 0.5 + turn(p / R, -time * 2.5) * 0.5);',
  '  c = mix(c, vec3(0.55, 0.8, 1.0), clamp(sw.a * dot(sw.rgb, vec3(0.333)) * swirlA * 1.6, 0.0, 1.0));',
  '  gl_FragColor = vec4(c + ringC, smoothstep(0.04, 0.22, vFacing));', // edge-on it fades, never a streak of the far side
  '  #include <colorspace_fragment>',
  '}',
].join('\n');

const backOut = k => 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2; // eases in with a little overshoot

// sky: () => the sky dome; who: () => the objects that are the character (figure, mount, shadow); art: path -> Promise<texture>
// portals: optional { prefetch(dir), get(dir), cross(dir), drop(dir), cull(world, far) } for cross-biome end portals
export function createStrip({ scene, cam, renderer, BLOCK, width = 90, length = 640, endLength = STRIP_END, sky, who, art, portals }) {
  const OPEN_D = 10 * BLOCK,
    CLOSE_D = 14 * BLOCK,
    PW = 28 * BLOCK,
    PH = 20 * BLOCK,
    MID = PH * 0.3,
    AX = ['x', 'z'];
  const P = [0, 0]; // the character's place on the lane: across (x) and along (z), in scene units
  let world = null,
    t = 0,
    camGap = Infinity,
    lastY = 0; // how high the camera was last frame
  const size = new THREE.Vector2(),
    plane = new THREE.Plane(),
    plane2 = new THREE.Plane(),
    V = new THREE.Vector3(),
    N = new THREE.Vector3(),
    tex = (bytes, w = 1) => {
      const d = new THREE.DataTexture(new Uint8Array(bytes), w, 1);
      d.needsUpdate = true;
      return d;
    },
    uniforms = { ring: { value: tex([0, 0, 0, 0]) }, swirl: { value: tex([0, 0, 0, 0]) }, warp: { value: tex([128, 128, 128, 255]) } };
  // the game's own portal art, from the player's files (the bubble works without it, plainer)
  for (const [k, path] of [
    ['ring', 'Particles/Textures/Circles/Portal_Blue.png'],
    ['swirl', 'Particles/Textures/Circles/Portal_Wind_Hollow.png'],
    ['warp', 'Particles/Textures/Circles/Portal_Round_Distortion.png'],
  ])
    art(path)
      .then(tx => {
        tx.wrapS = tx.wrapT = k === 'warp' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        tx.colorSpace = k === 'warp' ? THREE.NoColorSpace : THREE.SRGBColorSpace;
        tx.needsUpdate = true;
        uniforms[k].value = tx;
      })
      .catch(() => {});
  const shader = map =>
    new THREE.ShaderMaterial({
      uniforms: {
        ...uniforms,
        map: { value: map },
        size: { value: size },
        open: { value: 0 },
        swirlA: { value: 0 },
        time: { value: 0 },
        aspect: { value: PW / PH },
      },
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      vertexShader: VERT,
      fragmentShader: FRAG,
    });
  const geo = new THREE.PlaneGeometry(PW, PH);
  // one portal of a pair: axis i (0: the lane's left (s -1) and right (s 1) edges; 1: its back and front ends). Through the one at
  // side s is the land moved s lane-widths (or lane-lengths) over. Its bubble stands where the character is along the edge.
  const portal = (i, s, cross) => {
    const rt = new THREE.WebGLRenderTarget(4, 4, { samples: 4 }),
      mat = shader(rt.texture),
      mesh = new THREE.Mesh(geo, mat);
    const place = m => {
      m.rotation.y = i ? 0 : Math.PI / 2; // facing across its edge
      m.visible = false;
      m.frustumCulled = false;
      scene.add(m);
      return m;
    };
    place(mesh).renderOrder = 5;
    // the doorway seen again through itself (side portals only)
    const rt2 = cross ? null : new THREE.WebGLRenderTarget(4, 4, { samples: 4 }),
      nest = cross ? [] : [rt2, rt].map(r => place(new THREE.Mesh(geo, shader(r.texture))));
    return { i, s, w: PW, h: PH, rt, rt2, mat, mesh, nest, want: false, o: 0, shownR: 0 };
  };
  // only left/right edges use looping side portals; front/back biome transitions use seamless terrain dithering along z
  const LEN = length * BLOCK,
    END_HALF = (endLength / 2) * BLOCK,
    END_SPAN = endLength * BLOCK,
    END_BAND = STRIP_BAND * BLOCK,
    SWEEP = 2.5; // a neighbour biome just ready comes in from the haze to its border over this many seconds, never all at once
  let seedZ = 0,
    lastDt = 0;
  // the push: a camera trailing the character toward a side portal is drawn in close as the character reaches the edge, so it goes
  // through the bubble right behind the character (PUSH_D past the edge) and never stays on the lane watching through the doorway;
  // on the far side it eases back out to where the player had it. pushK: how much of its own distance the camera is at now
  const PUSH_D = 3.5 * BLOCK,
    PUSH_IN = 5 * BLOCK,
    PUSH_MIN = 3 * BLOCK,
    pushD = new THREE.Vector3(),
    pushT = new THREE.Vector3(),
    pushB = new THREE.Vector3();
  let pushK = 1;
  const push = (dt, vx, a) => {
    cam.getWorldDirection(pushD);
    const h2 = pushD.x * pushD.x + pushD.z * pushD.z,
      t = h2 > 1e-4 ? -(cam.position.x * pushD.x + cam.position.z * pushD.z) / h2 : 0;
    if (t <= 0) return;
    // what the camera looks at (on the character's upright line), and where the camera is without the push
    pushT.copy(cam.position).addScaledVector(pushD, t);
    pushB.copy(cam.position).sub(pushT).divideScalar(pushK);
    let kt = 1;
    for (const s of [-1, 1]) {
      const d = s * P[0] - a.half,
        lag = -s * pushB.x;
      if (lag > PUSH_D && (d > 0 ? a.through === s || s * vx > 0 : d > -PUSH_IN && s * vx > 0))
        kt = Math.min(kt, 1 + (PUSH_D / lag - 1) * sm(1 + d / PUSH_IN));
    }
    kt = Math.min(1, Math.max(kt, PUSH_MIN / pushB.length()));
    // on its way back out the camera never backs over the edge it came in by (it would be behind that portal, looking at the far
    // side's land, or go back through): it keeps ahead of that edge, so it draws back only as fast as the character walks on
    for (const s of [-1, 1]) {
      const lag = -s * pushB.x;
      if (lag > 0 && pushK < 0.999) kt = Math.min(kt, Math.max(pushK, (s * P[0] + a.half - 0.75 * BLOCK) / lag));
    }
    pushK += (kt - pushK) * (1 - Math.exp(-dt * 8));
    cam.position.copy(pushT).addScaledVector(pushB, pushK);
  };
  const axes = [{ w: width, i: 0 }].map(({ w, i }) => ({
    i,
    half: (w / 2) * BLOCK,
    span: w * BLOCK,
    behind: 0,
    through: 0,
    last: 0,
    lastU: 0,
    pair: [-1, 1].map(s => portal(i, s, false)),
  }));
  const all = axes.flatMap(a => a.pair);
  // the part of the screen a portal covers, in pixels of the drawing buffer (null when off screen), so its view is drawn only there
  const box = (mesh, w = PW, h = PH) => {
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (const [u, v] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ]) {
      V.set(u * w * 0.5, v * h * 0.5, 0)
        .applyMatrix4(mesh.matrixWorld)
        .project(cam);
      if (V.z > 1) return [0, 0, size.x, size.y];
      x0 = Math.min(x0, V.x);
      y0 = Math.min(y0, V.y);
      x1 = Math.max(x1, V.x);
      y1 = Math.max(y1, V.y);
    }
    if (x1 < -1 || x0 > 1 || y1 < -1 || y0 > 1) return null;
    const a = Math.max(0, Math.floor(((x0 + 1) / 2) * size.x) - 2),
      b = Math.max(0, Math.floor(((y0 + 1) / 2) * size.y) - 2);
    return [
      a,
      b,
      Math.min(size.x, Math.ceil(((x1 + 1) / 2) * size.x) + 2) - a,
      Math.min(size.y, Math.ceil(((y1 + 1) / 2) * size.y) + 2) - b,
    ];
  };
  const only = keep => {
    const shown = scene.children.map(c => c.visible);
    scene.children.forEach(c => (c.visible = !!((keep.includes(c) || c.isLight) && c.visible))); // lights stay, or what is drawn is black
    return () => scene.children.forEach((c, i) => (c.visible = shown[i]));
  };
  // is a point (scene units; u along the edge from the bubble's middle) inside the open bubble, as seen square on?
  const inBubble = (y, u, r) => Math.hypot(u / (PW / 2), (y - MID) / (PH / 2)) < r * 0.95;
  const camAt = () => [cam.position.x, cam.position.z]; // the camera, relative to the character

  const setClip = (w, min, max, off, seed, band) => {
    const c = w?.userData.clip;
    if (!c) return;
    c.min.value = min;
    c.max.value = max;
    c.off.value = off;
    c.seed.value = seed;
    c.band.value = band;
  };
  const sm = v => (v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v));
  const blendBiomes = () => {
    if (!portals) return;
    // (during a change of place only the neighbours that rise in its wave show: sl.waved, figure.js setBackdrop)
    const inWave = !!portals.inWave?.(),
      hide = !world || !!world.userData.isFalling?.(),
      far = scene.fog ? scene.fog.far : END_SPAN * 4,
      L = {},
      E = {};
    // the lands in sight down the lane: each neighbour (d -1, 1), and the biome beyond it (-2, 2) once that neighbour stands.
    // E: where each one's land starts (scene units along the lane, from the lane's middle): its border, or on its way there
    for (const d of [-1, 1, -2, 2]) {
      const sl = portals.get(d);
      if (!sl?.ready || (inWave && !sl.waved) || (d % 2 === 0 && !L[d / 2])) continue;
      const at = END_HALF + (Math.abs(d) - 1) * END_SPAN;
      if (!hide) sl.inK = Math.min(1, (sl.inK || 0) + lastDt / SWEEP);
      L[d] = sl;
      E[d] = at + Math.max(0, far - Math.sign(d) * P[1] - at) * (1 - sm(sl.inK || 0));
    }
    // (one got ready out of sight, 3 biomes off, is simply there when a crossing brings it into sight)
    for (const d of [-3, 3]) if (portals.get(d)?.ready) portals.get(d).inK = 1;
    if (world) setClip(world, L[-1] && !hide ? -E[-1] : -1e9, L[1] && !hide ? E[1] : 1e9, 0, seedZ, END_BAND);
    const fNext = !hide && L[1] ? sm((P[1] - (END_HALF - END_BAND * 0.5)) / END_BAND) : 0,
      fPrev = !hide && L[-1] ? sm((-P[1] - (END_HALF - END_BAND * 0.5)) / END_BAND) : 0;
    for (const d of [-2, -1, 1, 2]) {
      const sl = portals.get(d),
        f = d === 1 ? fNext : d === -1 ? fPrev : 0;
      if (!sl?.ready) continue;
      if (hide || !L[d]) {
        if (sl.world.parent) scene.remove(sl.world);
        if (sl.sky.parent) scene.remove(sl.sky);
        continue;
      }
      if (!sl.world.parent) scene.add(sl.world);
      sl.world.position.set(-P[0], 0, -P[1] + d * END_SPAN);
      sl.world.updateMatrixWorld();
      portals.syncNear?.(world, sl.world);
      if (scene.fog) portals.cull?.(sl.world, scene.fog.far);
      // from its own border out to the next biome's, or to the haze
      const out = L[2 * d] ? E[2 * d] : 1e9;
      setClip(sl.world, d > 0 ? E[d] : -out, d > 0 ? out : -E[d], d * END_SPAN, seedZ, END_BAND);
      if (f > 0.002) {
        if (!sl.sky.parent) scene.add(sl.sky);
        sl.sky.renderOrder = -1;
        sl.sky.material.opacity = f;
      } else if (sl.sky.parent) scene.remove(sl.sky);
    }
    const baseFog = portals.fogColor?.();
    if (!hide && scene.fog && baseFog) {
      scene.fog.color.copy(baseFog);
      if (fNext > 0 && L[1].fogColor) scene.fog.color.lerp(L[1].fogColor, fNext);
      else if (fPrev > 0 && L[-1].fogColor) scene.fog.color.lerp(L[-1].fogColor, fPrev);
    }
  };
  return {
    attach(w) {
      world = w;
      P[0] = P[1] = 0;
      seedZ = 0;
      pushK = 1;
      camGap = Infinity;
      const c = camAt();
      for (const a of axes) Object.assign(a, { behind: 0, through: 0, last: c[a.i], lastU: c[1 - a.i] });
      for (const p of all) {
        Object.assign(p, { want: false, o: 0, shownR: 0 });
        p.mesh.visible = false;
        for (const m of p.nest) m.visible = false;
      }
      lastY = cam.position.y;
      if (world) {
        world.position.set(0, 0, 0);
        setClip(world, -1e9, 1e9, 0, 0, END_BAND);
      }
    },
    step(dt, vx, vz) {
      t += dt;
      lastDt = dt;
      if (!world || world.userData.isFalling?.()) {
        camGap = Infinity;
        for (const p of all) p.mesh.visible = false;
        blendBiomes();
        return;
      }
      P[0] += vx * dt;
      P[1] += vz * dt;
      // along the lane (z): seamlessly dither into the next/previous biome in the same zone (no end portals!)
      if (portals) {
        // both neighbours are got ready as soon as this land stands (the one ahead first), then the biome beyond the one ahead: each
        // stands on the horizon long before the character reaches it, and a border crossed brings nothing new into sight nearby
        // wait until the wave finishes before prefetching neighbours one at a time, so the biome-switch wave stays smooth
        if (world.userData.landGroup && !portals.inWave?.()) {
          const a = P[1] >= 0 ? 1 : -1,
            done = d => !portals.get(d) || portals.get(d).ready;
          portals.prefetch(a);
          if (done(a)) portals.prefetch(-a);
          if (done(a) && done(-a)) portals.prefetch(2 * a);
          // (and the one after that, kept ready out of sight: at the next border it is the far one, in place at once)
          if (done(a) && done(-a) && done(2 * a)) portals.prefetch(3 * a);
          if (done(a) && done(-a) && done(2 * a) && done(3 * a)) portals.prefetch(-2 * a);
        }
        if (P[1] > END_HALF && portals.get(1)?.ready) {
          const nw = portals.cross(1);
          if (nw) {
            world = nw;
            P[1] -= END_SPAN;
            seedZ += endLength;
          }
        } else if (P[1] < -END_HALF && portals.get(-1)?.ready) {
          const nw = portals.cross(-1);
          if (nw) {
            world = nw;
            P[1] += END_SPAN;
            seedZ -= endLength;
          }
        } else if (Math.abs(P[1]) > LEN / 2) P[1] -= Math.sign(P[1]) * LEN;
      } else if (Math.abs(P[1]) > LEN / 2) P[1] -= Math.sign(P[1]) * LEN;
      push(dt, vx, axes[0]);
      const c = camAt();
      camGap = Infinity;
      for (const a of axes) {
        const i = a.i,
          was = a.last,
          side = s => a.pair[s < 0 ? 0 : 1];
        const across = s => {
          P[i] -= s * a.span;
          const from = side(s),
            to = side(-s);
          to.o = Math.max(to.o, from.o);
          to.want = true;
          return true;
        };
        let ca = P[i] + c[i];
        // side portals: the camera past an edge follows the character or crosses through an open bubble
        for (const s of [-1, 1]) {
          const past = s * ca > a.half,
            wasPast = s * was > a.half,
            charPast = s * P[i] > a.half;
          if (charPast && !a.through && a.behind !== s) a.through = s;
          else if (!charPast && a.through === s) a.through = 0;
          if (a.behind === s) {
            if (!past) a.behind = 0;
            else if (charPast && across(s)) a.behind = 0;
          } else if (a.behind === 0 && past && a.through === s) {
            if (across(s)) a.through = 0;
          } else if (a.behind === 0 && past) {
            const f = wasPast ? 1 : (s * a.half - was) / (ca - was || 1),
              y = lastY + (cam.position.y - lastY) * f,
              u = a.lastU + (c[1 - i] - a.lastU) * f,
              p = side(s);
            const hit = a.half - s * P[i] < OPEN_D && p.o > 0.6 && inBubble(y, u, p.shownR);
            if (hit) across(s);
            else a.behind = s;
          }
        }
        ca = P[i] + c[i];
        a.last = ca;
        a.lastU = c[1 - i];
        for (const p of a.pair) {
          const charDist = a.half - p.s * P[i];
          if (charDist < OPEN_D) p.want = true;
          else if (charDist > CLOSE_D) p.want = false;
          p.o = Math.max(0, Math.min(1, p.o + (p.want ? dt / 0.75 : -dt / 0.4)));
          const k = Math.max(0, (p.o - 0.15) / 0.85),
            open = p.o <= 0 ? 0 : p.o < 0.15 ? 0.05 + 0.04 * Math.sin(t * 55) : backOut(k);
          p.shownR = 0.62 * open;
          const u = p.mat.uniforms;
          u.open.value = open;
          u.swirlA.value = p.o > 0 ? 1 - Math.min(1, Math.max(0, (p.o - 0.35) / 0.55)) : 0;
          u.time.value = t;
          p.mesh.visible = p.o > 0;
          p.mesh.position.set(0, MID, 0);
          p.mesh.position[AX[i]] = p.s * a.half - P[i];
          for (const m of p.nest) for (const key of ['open', 'swirlA', 'time']) m.material.uniforms[key].value = u[key].value;
          if (p.o > 0) camGap = Math.min(camGap, a.half - p.s * ca);
        }
      }
      lastY = cam.position.y;
      world.position.set(-P[0], 0, -P[1]);
      blendBiomes();
    },
    // before the frame is drawn: the view through each open portal, drawn into a picture the bubble shows. It is the scene with the land
    // moved a lane over, cut at the portal so only what lies beyond it shows. From in front (the lane side) the character shows there
    // too, where the lane puts it; from behind, the bubble shows the land beyond the other edge and hides what stands behind it
    before() {
      const shown = all.filter(p => p.mesh.visible);
      if (!world || world.userData.isFalling?.() || !shown.length) return;
      renderer.getDrawingBufferSize(size);
      const before = renderer.getRenderTarget(),
        clip = renderer.clippingPlanes,
        auto = renderer.autoClear,
        s = sky(),
        me = who().filter(Boolean);
      scene.updateMatrixWorld();
      const boxes = shown.map(p => box(p.mesh, p.w, p.h));
      shown.forEach(p => (p.mesh.visible = false));
      renderer.autoClear = false;
      // the view k lanes over through the portal at X (scene units on its axis), into rt within the box b: the sky whole, then the land
      // and the characters (from in front: the one crossing over and its repeats a lane apart) cut at the portal
      const view = (p, k, X, rt, b, front) => {
        const ax = AX[p.i],
          ci = p.i ? 2 : 0,
          step = p.s * axes[p.i].span,
          camSide = Math.sign(cam.position[ax] - X) || 1;
        plane.set(N.set(0, 0, 0).setComponent(ci, -camSide), camSide * X);
        renderer.setRenderTarget(rt);
        renderer.setScissor(b[0], b[1], b[2], b[3]);
        renderer.clear();
        // (the neighbour biomes' lands move over with it, or the two would no longer fit together at their border)
        const lands = [
          world,
          ...[-2, -1, 1, 2]
            .map(d => portals?.get(d))
            .filter(sl => sl?.ready && sl.world.parent)
            .map(sl => sl.world),
        ];
        for (const w of lands) w.position[ax] += k * step;
        if (s) {
          const back = only([s]);
          renderer.clippingPlanes = [];
          renderer.render(scene, cam);
          back();
        }
        const hide = only(scene.children.filter(c => c !== s && !me.includes(c)));
        renderer.clippingPlanes = [plane];
        renderer.render(scene, cam);
        hide();
        if (front && me.length) {
          // each repeat of the character shows only between this portal and the next one on (beyond that it is the next view's)
          plane2.set(N.set(0, 0, 0).setComponent(ci, camSide), -camSide * (X + step));
          renderer.clippingPlanes = [plane, plane2];
          const back = only(me);
          for (let j = 0; j <= k; j++) {
            me.forEach(c => (c.position[ax] += j * step));
            renderer.render(scene, cam);
            me.forEach(c => (c.position[ax] -= j * step));
          }
          back();
        }
        for (const w of lands) w.position[ax] -= k * step;
      };
      // a nested bubble drawn into rt over what is there, hidden behind whatever stands in front of it
      const overlay = (m, rt) => {
        renderer.setRenderTarget(rt);
        renderer.clippingPlanes = [];
        m.visible = true;
        const back = only([m]);
        renderer.render(scene, cam);
        back();
        m.visible = false;
      };
      renderer.setScissorTest(true);
      shown.forEach((p, n) => {
        const b = boxes[n];
        if (!b) return;
        for (const r of [p.rt, p.rt2]) if (r && (r.width !== size.x || r.height !== size.y)) r.setSize(size.x, size.y);
        const ax = AX[p.i],
          X0 = p.mesh.position[ax],
          front = (Math.sign(cam.position[ax] - X0) || 1) === -p.s;
        view(p, 1, X0, p.rt, b, front);
        if (!front) return;
        // the doorway again, a lane further on, with the view two lanes over in it; and a lane further still, its seam only
        const [n2, n3] = p.nest;
        for (const [m, d] of [
          [n2, 1],
          [n3, 2],
        ]) {
          m.position.copy(p.mesh.position);
          m.position[ax] += d * p.s * axes[p.i].span;
          m.updateMatrixWorld();
        }
        const b2 = box(n2);
        if (!b2) return;
        view(p, 2, n2.position[ax], p.rt2, b2, true);
        overlay(n3, p.rt2);
        renderer.setScissor(b2[0], b2[1], b2[2], b2[3]);
        overlay(n2, p.rt);
      });
      renderer.setScissorTest(false);
      renderer.clippingPlanes = clip;
      renderer.autoClear = auto;
      renderer.setRenderTarget(before);
      shown.forEach(p => (p.mesh.visible = true));
    },
    // the camera's near cut must stay closer than the portal, or the bubble is cut away just as the camera reaches it
    nearCap: () => Math.max(0.5, camGap * 0.5),
    where: () => [P[0] / BLOCK, P[1] / BLOCK],
    state: () => ({
      behind: axes[0].behind,
      open: axes[0].pair.map(p => +p.o.toFixed(2)),
      end: axes[1]
        ? {
            behind: axes[1].behind,
            open: axes[1].pair.map(p => +p.o.toFixed(2)),
          }
        : null,
    }),
  };
}
