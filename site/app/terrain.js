// The far land of a background as meshes: the terrain worker's rings of columns (finer near the clearing, coarser further out) turned
// into one geometry per block face kind, the tile's trees as their own block models (hidden faces left out), and far trees as
// pictures of those models that turn to face the camera.
import * as THREE from '../vendor/three.module.min.js';

const BLOCK = 64;
// the land's corners are 16-bit fractions of 32767 20ths of a block (terrain-worker.js Faces): the mesh is scaled up by this
export const LAND_UNIT = (BLOCK / 20) * 32767;
export const LIFT = 0.004; // the land's tops sit a hair above the sliding clearing's, so the two never flicker where they overlap

// building a new place's land is long work on the page's own thread: it stops every few ms to let a frame be drawn, so the
// change-of-place wave keeps playing smoothly while the land is put together
let since = 0;
export async function breathe() {
  if (performance.now() - since < 6) return;
  await (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise(r => setTimeout(r, 0)));
  since = performance.now();
}

// the land's numbers, worked out in workers: a land is split over several (each a share of bands down z, terrain-worker.js build),
// which work at once and are joined here; a plain patch goes to the first
const POOL = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency || 4) - 1));
let workers = [],
  seq = 0;
const waiting = new Map();
function ask(w, msg) {
  if (!workers[w]) {
    /* global TERRAIN_WORKER */
    // (the built site names the worker's file by its contents: TERRAIN_WORKER, set by dev/tools/build.mjs)
    const file = typeof TERRAIN_WORKER === 'string' ? TERRAIN_WORKER : './terrain-worker.js',
      wk = new Worker(new URL(file, import.meta.url), { type: 'module' });
    wk.onmessage = e => {
      const q = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (q) e.data.error ? q[1](new Error(e.data.error)) : q[0](e.data);
    };
    wk.onerror = e => {
      for (const [id, q] of waiting) if (q[2] === w) q[1](new Error(e.message || 'terrain worker failed')), waiting.delete(id);
      workers[w] = null;
    };
    workers[w] = wk;
  }
  const id = ++seq;
  return new Promise((ok, no) => {
    waiting.set(id, [ok, no, w]);
    workers[w].postMessage({ ...msg, id });
  });
}
export async function plan(msg) {
  if (msg.type === 'plain' || POOL < 2) return ask(0, msg);
  const rs = await Promise.all(
    Array.from({ length: POOL }, (_, w) =>
      ask(w, { ...msg, key: msg.key && msg.key + '|' + w + '/' + POOL, opt: { ...msg.opt, part: { w, W: POOL } } })
    )
  );
  // joined: the faces stay in their shares ('key#n', joined into one geometry per key in land()), the plants' block names made one list
  const names = [...rs[0].names],
    at = new Map(names.map((n, i) => [n, i])),
    covers = new Int16Array(rs.reduce((t, r) => t + r.covers.length, 0)),
    trees = new Float32Array(rs.reduce((t, r) => t + r.trees.length, 0));
  let c = 0,
    t = 0;
  for (const r of rs) {
    const id = r.names.map(n => (at.has(n) ? at.get(n) : (at.set(n, names.length), names.push(n), names.length - 1)));
    covers.set(r.covers, c);
    for (let i = c + 3; i < c + r.covers.length; i += 4) covers[i] = id[covers[i]];
    c += r.covers.length;
    trees.set(r.trees, t);
    t += r.trees.length;
  }
  return { ...rs[0], names, covers, trees, faces: Object.assign({}, ...rs.map(r => r.faces)), ms: Math.max(...rs.map(r => r.ms)) };
}

const repeat = mat => {
  for (const m of Array.isArray(mat) ? mat : [mat])
    if (m.map && m.map.wrapS !== THREE.RepeatWrapping) {
      m.map.wrapS = m.map.wrapT = THREE.RepeatWrapping;
      m.map.needsUpdate = true;
    }
  return mat;
};

// faces split into shares ('key#n': the strip's stretches down the lane, or the workers' shares): each key's shares joined in order,
// with where each starts (only a strip's stretches use that, to leave out the ones in the haze). list: several such sets, whose
// shares of a stretch go together
function joinShares(list) {
  const by = new Map();
  for (const faces of list)
    for (const [k, f] of Object.entries(faces)) {
      const [key, c] = k.split('#'),
        parts = by.get(key) || by.set(key, []).get(key);
      (parts[+(c || 0)] ||= []).push(f);
    }
  const out = {};
  for (const [key, parts] of by) {
    const n = parts.length;
    if (n === 1 && parts[0]?.length === 1) {
      out[key] = parts[0][0];
      continue;
    }
    const at = new Uint32Array(n + 1),
      all = parts.flat().filter(f => f),
      len = all.reduce((t, f) => t + f.uv.length / 2, 0),
      one = all[0],
      j = { at };
    for (const [a, w] of [
      ['pos', 4],
      ['uv', 2],
      ['nor', 4],
      ['cell', 2],
    ])
      j[a] = new one[a].constructor(len * w);
    let v = 0;
    for (let c = 0; c < n; c++) {
      at[c] = v;
      for (const f of parts[c] || []) {
        j.pos.set(f.pos, v * 4);
        j.uv.set(f.uv, v * 2);
        j.nor.set(f.nor, v * 4);
        j.cell.set(f.cell, v * 2);
        v += f.uv.length / 2;
      }
    }
    at[n] = v;
    out[key] = j;
  }
  return out;
}

// the land: the worker's faces ('Name|top|variant', 'Name|side', 'water', 'lava') as meshes on the blocks' own materials, packed small
// (terrain-worker.js Faces): corners in 20ths of a block, scaled up by the mesh, and raised the LIFT hair the packing leaves off
// parts(name) -> the block's [{ geo, mat }] (mat: [+x, -x, top, bottom, +z, -z] for a cube)
// data.copies (the strip): the faces are one lane length of land, laid again at each of these z offsets (blocks); the copies share
// the piece's geometry, each with its own column middles so the change-of-place wave still runs outward over them
// a new mesh's arrays sent to the graphics card now, by drawing it once into a 1-pixel target with a plain material: done one mesh at
// a time between frames as a land is put together, so the frame the land joins the scene has nothing left to send
let warmS = null,
  warmT = null,
  warmC = null;
export function warmUp(renderer, o) {
  if (!renderer || o.parent) return;
  if (!warmS) {
    warmS = new THREE.Scene();
    warmS.overrideMaterial = new THREE.MeshBasicMaterial();
    warmT = new THREE.WebGLRenderTarget(1, 1);
    warmC = new THREE.Camera();
  }
  const cull = o.frustumCulled,
    was = renderer.getRenderTarget();
  o.frustumCulled = false;
  warmS.add(o);
  renderer.setRenderTarget(warmT);
  renderer.render(warmS, warmC);
  renderer.setRenderTarget(was);
  warmS.remove(o);
  o.frustumCulled = cull;
}
export async function land(data, { parts, water, lava, renderer, clipU = null }) {
  const g = new THREE.Group(),
    copies = data.copies || [0];
  for (const [k, f] of Object.entries(joinShares([].concat(data.faces)))) {
    let mat = null;
    if (k === 'water') mat = water ? (await water())[0].mat : null;
    else if (k === 'lava') mat = lava ? (await lava())[0].mat : null;
    else {
      const [name, kind, v] = k.split('|'),
        p = await parts(name).catch(() => null);
      if (p && Array.isArray(p[0].mat)) mat = kind === 'top' ? p[+v % p.length].mat[2] : p[0].mat[0];
    }
    if (!mat) {
      // (never left out silently: a block with no material once left every deep cliff side out, and the sky showed through)
      console.warn('land: no material for', k);
      continue;
    }
    await breathe();
    const pos = new THREE.BufferAttribute(f.pos, 4, true),
      uv = new THREE.Float16BufferAttribute(f.uv, 2),
      nor = new THREE.BufferAttribute(f.nor, 4, true);
    // the column middles are shared too: each copy's own offset down the lane is added in the wave's shader (figure.js landDz)
    const cell = new THREE.BufferAttribute(f.cell, 2, true);
    let sphere = null;
    for (const o of copies) {
      const geo = new THREE.BufferGeometry(),
        dz = o * BLOCK;
      geo.setAttribute('position', pos);
      geo.setAttribute('uv', uv);
      geo.setAttribute('normal', nor);
      geo.setAttribute('landC', cell);
      // its bounds: all the land round the middle (working them out ran over every corner of a big land in one go)
      if (!sphere) sphere = new THREE.Sphere(new THREE.Vector3(), (4096 * BLOCK) / LAND_UNIT);
      geo.boundingSphere = sphere.clone();
      const m = new THREE.Mesh(geo, clipU ? ditherMat(repeat(mat), clipU, dz) : repeat(mat));
      if (f.at && data.stretch) m.userData.zs = { at: f.at, dz, ...data.stretch }; // where each stretch's faces start (figure.js hideFar)
      m.position.set(0, LIFT * BLOCK, dz);
      m.scale.setScalar(LAND_UNIT);
      m.userData.landDz = dz;
      m.updateMatrix();
      m.matrixAutoUpdate = false;
      m.userData.ownGeo = true;
      m.userData.land = true;
      if (o === copies[0]) warmUp(renderer, m); // (the copies share its arrays)
      g.add(m);
    }
  }
  return g;
}

// ---- the strip: drawing only what the haze leaves in sight
// its land is laid five lanes long, each copy's faces in order down the lane (land): of each only the stretch nearer the camera
// than the haze's far edge (far) is drawn (past that the haze hides it whole), and of the trees (inLane) only the run of them there
export function hideFar(w, cam, far) {
  const g = w?.userData.landGroup;
  if (!g) return;
  const cz = cam.position.z - w.position.z - g.position.z,
    first = (z, v) => {
      let lo = 0,
        hi = z.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (z[mid] < v) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
  for (const m of g.children) {
    const t = m.userData.win;
    if (t) {
      // the trees: the run of them in sight packed to the front of the instances
      const a = first(t.z, cz - far - t.reach),
        b = first(t.z, cz + far + t.reach);
      if (a !== t.a || b !== t.b) {
        m.instanceMatrix.array.set(t.all.subarray(a * 16, b * 16));
        m.instanceMatrix.needsUpdate = true;
        m.count = b - a;
        t.a = a;
        t.b = b;
      }
      m.visible = b > a;
    }
    const r = m.userData.zs;
    if (!r) continue;
    const { at, dz, per, ch } = r,
      n = at.length - 1,
      c0 = Math.max(0, Math.floor(((cz - far - dz) / BLOCK + per / 2 - 8) / ch)),
      c1 = Math.min(n - 1, Math.floor(((cz + far - dz) / BLOCK + per / 2 + 8) / ch));
    m.visible = c0 <= c1 && at[c1 + 1] > at[c0];
    if (m.visible) m.geometry.setDrawRange(at[c0], at[c1 + 1] - at[c0]);
  }
}
// a strip tree model's instances (matrices ms, reach in blocks), in order down the lane so hideFar can draw just a run of them
export function inLane(im, ms, reach) {
  const n = ms.length,
    z = new Float32Array(n),
    o = new Uint32Array(n),
    all = im.instanceMatrix.array;
  for (let i = 0; i < n; i++) {
    z[i] = ms[i].elements[14];
    o[i] = i;
  }
  o.sort((a, b) => z[a] - z[b]);
  for (let i = 0; i < n; i++) all.set(ms[o[i]].elements, i * 16);
  im.instanceMatrix.needsUpdate = true;
  im.userData.win = { all: all.slice(), z: z.map((_, i) => z[o[i]]), reach: reach * BLOCK, a: 0, b: n };
  return im;
}

// ---- trees
const FACES = [
  // [normal, four corners (from the block's foot centre, in blocks), material slot]
  [
    [1, 0, 0],
    [
      [0.5, 0, 0.5],
      [0.5, 0, -0.5],
      [0.5, 1, -0.5],
      [0.5, 1, 0.5],
    ],
    0,
  ],
  [
    [-1, 0, 0],
    [
      [-0.5, 0, -0.5],
      [-0.5, 0, 0.5],
      [-0.5, 1, 0.5],
      [-0.5, 1, -0.5],
    ],
    1,
  ],
  [
    [0, 1, 0],
    [
      [-0.5, 1, 0.5],
      [0.5, 1, 0.5],
      [0.5, 1, -0.5],
      [-0.5, 1, -0.5],
    ],
    2,
  ],
  [
    [0, -1, 0],
    [
      [-0.5, 0, -0.5],
      [0.5, 0, -0.5],
      [0.5, 0, 0.5],
      [-0.5, 0, 0.5],
    ],
    3,
  ],
  [
    [0, 0, 1],
    [
      [-0.5, 0, 0.5],
      [0.5, 0, 0.5],
      [0.5, 1, 0.5],
      [-0.5, 1, 0.5],
    ],
    4,
  ],
  [
    [0, 0, -1],
    [
      [0.5, 0, -0.5],
      [-0.5, 0, -0.5],
      [-0.5, 1, -0.5],
      [0.5, 1, -0.5],
    ],
    5,
  ],
];
// one prefab as a single geometry with a group per material, standing on its trunk's foot; faces between two cubes left out
export async function treeModel(prefab, { parts, turnOf, known }) {
  const blocks = prefab.blocks.filter(b => known(b.name)),
    trunks = blocks.filter(b => /Trunk|Log|Stem|Wood/.test(b.name)),
    lift = trunks.length ? -Math.min(...trunks.map(b => b.y)) : -Math.min(0, ...blocks.map(b => b.y)),
    cubeAt = new Set(), // cube blocks by place, as one number (a string key per face was most of a tree's time)
    at = (x, y, z) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512),
    list = await Promise.all(blocks.map(async b => ({ b, p: await parts(b.name).catch(() => null) })));
  for (const { b, p } of list) if (p && Array.isArray(p[0].mat)) cubeAt.add(at(b.x, b.y + lift, b.z));
  const byMat = new Map(),
    add = (mat, pos, nor, uv) => {
      let q = byMat.get(mat);
      if (!q) byMat.set(mat, (q = { pos: [], nor: [], uv: [] }));
      q.pos.push(...pos);
      q.nor.push(...nor);
      q.uv.push(...uv);
    },
    V = new THREE.Vector3(),
    N = new THREE.Vector3(),
    M = new THREE.Matrix4();
  let reach = 0,
    tall = 0;
  for (const { b, p } of list) {
    if (!p) continue;
    await breathe();
    const y = b.y + lift,
      q = b.rotation ? turnOf(b.rotation) : null;
    reach = Math.max(reach, Math.hypot(b.x, b.z) + 0.5);
    tall = Math.max(tall, y + 1);
    if (Array.isArray(p[0].mat)) {
      const mats = p[0].mat;
      for (const [n, corners, slot] of FACES) {
        N.set(...n);
        if (q) N.applyQuaternion(q);
        const dx = Math.round(N.x),
          dy = Math.round(N.y),
          dz = Math.round(N.z),
          nb = cubeAt.has(at(b.x + dx, y + dy, b.z + dz));
        if (nb) continue;
        const pos = [],
          nor = [];
        for (const c of [0, 1, 2, 0, 2, 3]) {
          V.set(corners[c][0], corners[c][1] - 0.5, corners[c][2]);
          if (q) V.applyQuaternion(q);
          pos.push((V.x + b.x) * BLOCK, (V.y + 0.5 + y) * BLOCK, (V.z + b.z) * BLOCK);
          nor.push(Math.round(N.x * 127), Math.round(N.y * 127), Math.round(N.z * 127));
        }
        add(mats[slot], pos, nor, [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
      }
    } else {
      // a block model: its own baked geometry, turned and moved into place
      const g = p[0].geo,
        P = g.attributes.position,
        U = g.attributes.uv,
        Nn = g.attributes.normal,
        I = g.index;
      M.makeRotationFromQuaternion(q || new THREE.Quaternion()).setPosition(b.x * BLOCK, y * BLOCK, b.z * BLOCK);
      const pos = [],
        nor = [],
        uv = [],
        count = I ? I.count : P.count;
      for (let t = 0; t < count; t++) {
        const ix = I ? I.getX(t) : t;
        V.fromBufferAttribute(P, ix).applyMatrix4(M);
        pos.push(V.x, V.y, V.z);
        N.fromBufferAttribute(Nn, ix);
        if (q) N.applyQuaternion(q);
        nor.push(Math.round(N.x * 127), Math.round(N.y * 127), Math.round(N.z * 127));
        uv.push(U.getX(ix), U.getY(ix));
      }
      add(p[0].mat, pos, nor, uv);
    }
  }
  const geo = new THREE.BufferGeometry(),
    mats = [],
    n = [...byMat.values()].reduce((t, q) => t + q.pos.length / 3, 0),
    pos = new Float32Array(n * 3),
    nor = new Int8Array(n * 3),
    uv = new Float32Array(n * 2);
  let v = 0;
  for (const [mat, q] of byMat) {
    geo.addGroup(v, q.pos.length / 3, mats.length);
    mats.push(mat);
    pos.set(q.pos, v * 3);
    nor.set(q.nor, v * 3);
    uv.set(q.uv, v * 2);
    v += q.pos.length / 3;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3, true));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return { geo, mats, reach, tall };
}

// a picture of a tree model from the side, lit as the stage is, on a see-through background
const LIGHT = (() => {
  const s = new THREE.Scene();
  s.add(new THREE.AmbientLight(0xffffff, 1.25));
  const l = new THREE.DirectionalLight(0xfff4e0, 2.9);
  l.position.set(30, 170, 140);
  s.add(l);
  return s;
})();
export function picture(renderer, model) {
  const bb = model.geo.boundingBox,
    w = 2 * Math.max(-bb.min.x, bb.max.x, -bb.min.z, bb.max.z) + BLOCK * 0.2,
    h = bb.max.y - Math.min(0, bb.min.y) + BLOCK * 0.2,
    px = 128,
    tw = Math.max(16, Math.min(256, Math.round((px * w) / h / 4) * 4)),
    rt = new THREE.WebGLRenderTarget(tw, px, { samples: 0 }),
    cam = new THREE.OrthographicCamera(-w / 2, w / 2, h, 0, 1, 40 * BLOCK),
    mesh = new THREE.Mesh(model.geo, model.mats);
  rt.texture.generateMipmaps = true;
  rt.texture.minFilter = THREE.LinearMipmapLinearFilter;
  rt.texture.magFilter = THREE.NearestFilter;
  mesh.position.set(0, -Math.min(0, bb.min.y) + BLOCK * 0.1, 0); // the trunk in the middle of the picture, as the picture turns round it
  cam.position.set(0, 0, 20 * BLOCK);
  cam.lookAt(0, 0, 0);
  LIGHT.add(mesh);
  const before = renderer.getRenderTarget(),
    clear = renderer.getClearAlpha(),
    col = renderer.getClearColor(new THREE.Color());
  renderer.setRenderTarget(rt);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(LIGHT, cam);
  renderer.setRenderTarget(before);
  renderer.setClearColor(col, clear);
  LIGHT.remove(mesh);
  return { rt, w, h, foot: Math.min(0, bb.min.y) - BLOCK * 0.1 };
}
// far trees: one flat picture per tree, standing on its foot and turned round the up axis to face the camera
export function billboards(pic, matrices) {
  const geo = new THREE.PlaneGeometry(pic.w, pic.h).translate(0, pic.h / 2 + pic.foot, 0),
    mat = new THREE.MeshBasicMaterial({ map: pic.rt.texture, alphaTest: 0.5, side: THREE.DoubleSide });
  mat.userData.billboard = true;
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace(
      '#include <project_vertex>',
      [
        'vec4 bbC = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);',
        'vec3 bbD = cameraPosition - bbC.xyz;',
        'bbD.y = 0.0;',
        'bbD = normalize(bbD + vec3(1e-4, 0.0, 0.0));',
        'float bbS = length(instanceMatrix[0].xyz);',
        'vec4 mvPosition = viewMatrix * vec4(bbC.xyz + vec3(bbD.z, 0.0, -bbD.x) * transformed.x * bbS + vec3(0.0, transformed.y * bbS, 0.0), 1.0);',
        'gl_Position = projectionMatrix * mvPosition;',
      ].join('\n')
    );
  };
  mat.customProgramCacheKey = () => 'billboard';
  const im = new THREE.InstancedMesh(geo, mat, matrices.length);
  matrices.forEach((m, i) => im.setMatrixAt(i, m));
  im.instanceMatrix.needsUpdate = true;
  im.frustumCulled = false;
  im.userData.own = true;
  im.userData.sharedPicture = true; // the picture itself is kept for the next time this tree is needed
  return im;
}

// ---- the strip's plants making way (figure.js)
// a strip land plant's material: the same rule as the plain's plants in layout() (live), worked out on the card because the strip
// lays its land many times down the lane. A plant sinks out of the clearing round the character (uNearClear blocks), the camera's
// lens and any set piece; one nearer the camera than the character whose box covers the character's on screen (uNearMe) shrinks,
// down to below the sight line to the feet. The character stands at the middle (the strip slides its land under it)
export const NEAR_RECTS = 8;
// how gently plants make way (live and strip): fades in blocks; margin/ramp: how far off the character on screen a shrink starts
export const MAKE_WAY = { clear: 3, lens: 3, margin: 0.12, ramp: 0.32, rect: 1.5, side: 1.5 };
export function nearPlant(m, U, bb) {
  const c = m.clone(),
    tall = bb.max.y / BLOCK,
    wide = Math.max(-bb.min.x, bb.max.x, -bb.min.z, bb.max.z) / BLOCK,
    f = v => v.toFixed(4),
    size = { value: new THREE.Vector2(tall, wide) }; // a uniform, not written into the shader: one shader for every plant and tree
  c.userData = { ...m.userData, nearPlant: true };
  c.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U, { uNearSize: size });
    sh.vertexShader =
      'uniform vec2 uNearSize; uniform vec3 uNearCam; uniform float uNearClear; uniform float uNearBody; uniform vec4 uNearMe; uniform float uNearMeOn;\n' +
      'uniform vec4 uNearRects[' +
      NEAR_RECTS +
      ']; uniform int uNearRectN;\n' +
      'float nearE(float v) { return smoothstep(0.0, 1.0, v); }\n' +
      // a box (blocks) on screen as [x0, y0, x1, y1] in -1..1; ok false when part of it is behind the camera (onScreen())
      'vec4 nearBox(vec3 a, vec3 b, out bool ok) { vec4 r = vec4(1e9, 1e9, -1e9, -1e9); ok = true;\n' +
      '  for (int i = 0; i < 8; i++) { vec3 q = vec3(i % 2 == 0 ? a.x : b.x, (i / 2) % 2 == 0 ? a.y : b.y, i / 4 == 0 ? a.z : b.z);\n' +
      '    vec4 h = projectionMatrix * viewMatrix * vec4(q * ' +
      f(BLOCK) +
      ', 1.0);\n' +
      '    if (h.w <= 0.0 || h.z / h.w > 1.0) ok = false;\n' +
      '    vec2 n = h.xy / h.w; r.xy = min(r.xy, n); r.zw = max(r.zw, n); }\n' +
      '  return r; }\n' +
      sh.vertexShader.replace(
        '#include <begin_vertex>',
        [
          '#include <begin_vertex>',
          '#ifdef USE_INSTANCING',
          'vec3 nearO = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz / ' + f(BLOCK) + ';',
          'vec3 nearC = uNearCam / ' + f(BLOCK) + ';',
          'float nearT = uNearSize.x, nearW = uNearSize.y;',
          'float nearX = nearO.x, nearY = nearO.y, nearZ = nearO.z;',
          'float nearK = min(nearE((length(nearO.xz) - uNearClear) / ' +
            f(MAKE_WAY.clear) +
            '), nearE((length(nearO.xz - nearC.xz) - 1.2) / ' +
            f(MAKE_WAY.lens) +
            '));',
          'float nearS = 1.0;',
          'float nearL = max(length(nearC.xz), 1.0);',
          'if (uNearMeOn > 0.5) {',
          '  float t = (nearX * nearC.x + nearZ * nearC.z) / (nearL * nearL);',
          '  float side = nearW + uNearBody + 2.0 + ' + f(MAKE_WAY.side) + ' - abs(nearX * nearC.z - nearZ * nearC.x) / nearL;',
          '  if (t > 0.0 && t < 1.0 && side > 0.0) {',
          '    bool ok;',
          '    vec4 pr = nearBox(vec3(nearX - nearW, nearY, nearZ - nearW), vec3(nearX + nearW, nearY + nearT, nearZ + nearW), ok);',
          '    float o = ok ? min(min(pr.z, uNearMe.z) - max(pr.x, uNearMe.x), min(pr.w, uNearMe.w) - max(pr.y, uNearMe.y)) : 1.0;',
          '    nearS = 1.0 - (1.0 - max(0.15, min(1.0, (t * nearC.y - nearY - 0.1) / max(nearT, 0.01)))) * nearE((o + ' +
            f(MAKE_WAY.margin) +
            ') / ' +
            f(MAKE_WAY.ramp) +
            ') * nearE(side / ' +
            f(MAKE_WAY.side) +
            ') * nearE(t / 0.1) * nearE((1.0 - t) / 0.1);',
          '  }',
          '}',
          'for (int i = 0; i < ' + NEAR_RECTS + '; i++) { if (i >= uNearRectN) break; vec4 r = uNearRects[i];',
          '  float out_ = max(max(r.x - 0.6 - nearX, nearX - r.z - 0.6), max(r.y - 0.6 - nearZ, nearZ - r.w - 0.6));',
          '  nearK = min(nearK, nearE(out_ / ' + f(MAKE_WAY.rect) + ')); }',
          'transformed *= nearK < 0.02 ? 0.0 : nearS;',
          'transformed.y -= (1.0 - nearK) * 2.2 * ' + f(BLOCK) + ';',
          '#endif',
        ].join('\n')
      );
  };
  c.customProgramCacheKey = () => 'near';
  return c;
}

// smooth block-grid z-dither clip for seamless biome-to-biome borders along the strip:
// clipU = { uClipMin, uClipMax, uClipOff, uClipSeed, uClipBand } (in scene units, except uClipSeed in blocks)
const CLIP_MID = (32 * 32767).toFixed(1);
export function ditherMat(m, clipU, dz = 0) {
  const c = m.clone(),
    own = m.userData.billboard || m.userData.nearPlant ? m.onBeforeCompile : null;
  c.userData = { ...m.userData, dither: true, ownCompile: own };
  c.onBeforeCompile = (sh, r) => {
    own?.call(m, sh, r);
    Object.assign(sh.uniforms, {
      uClipMin: clipU.min,
      uClipMax: clipU.max,
      uClipOff: clipU.off,
      uClipSeed: clipU.seed,
      uClipBand: clipU.band,
      uClipDz: { value: dz },
    });
    sh.vertexShader =
      'uniform float uClipMin; uniform float uClipMax; uniform float uClipOff; uniform float uClipSeed; uniform float uClipBand; uniform float uClipDz;\n' +
      '#ifndef USE_INSTANCING\nattribute vec2 landC;\n#endif\n' +
      sh.vertexShader.replace(
        '#include <begin_vertex>',
        [
          '#include <begin_vertex>',
          '#ifdef USE_INSTANCING',
          'vec2 ditherXZ = vec2(instanceMatrix[3].x, instanceMatrix[3].z);',
          '#else',
          'vec2 ditherXZ = vec2(landC.x * ' + CLIP_MID + ', landC.y * ' + CLIP_MID + ' + uClipDz);',
          '#endif',
          'float ditherZ = ditherXZ.y + uClipOff;',
          // (a column's middle is on a whole or half block: the quarter block added keeps it clear of the edge between two cells,
          // where the two lands' rounding put some columns in neither land, or both)
          'float ditherH = fract(sin(dot(floor((vec2(ditherXZ.x, ditherZ) + 16.0) / 64.0) + vec2(0.0, uClipSeed), vec2(12.9898, 78.233))) * 43758.5453);',
          'float ditherOut = 0.0;',
          'if (uClipMax < 1e8) {',
          '  float tHi = clamp((ditherZ - (uClipMax - uClipBand * 0.5)) / uClipBand, 0.0, 1.0);',
          '  if (ditherH < tHi) ditherOut = 1.0;',
          '}',
          'if (uClipMin > -1e8) {',
          '  float tLo = clamp((ditherZ - (uClipMin - uClipBand * 0.5)) / uClipBand, 0.0, 1.0);',
          '  if (ditherH >= tLo) ditherOut = 1.0;',
          '}',
          'if (ditherOut > 0.5) transformed = vec3(0.0, -1e6, 0.0);',
        ].join('\n')
      );
  };
  c.customProgramCacheKey = () => (m.userData.billboard ? 'dither-bb' : m.userData.nearPlant ? 'dither-near' : 'dither');
  return c;
}
