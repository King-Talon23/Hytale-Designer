// Works out a background's land away from the page, so a change of place never stalls the stage: from the biome tile, the height,
// surface blocks and water of the land round the character's level clearing in rings that get coarser further out, the land's faces
// ready to draw (one set of arrays per block face), and where the tile's trees stand. The last few places are kept, so going back
// to one is instant.
import { loose, makeTerrain, makePattern, findSite, makeCovers, STRIP_END, STRIP_BAND } from './worldgen.js';
import { BLOCKS } from './scene-data.js';

const NONE = -32768,
  BLOCK = 64,
  SKIRT = 12, // a ring's outer columns hang this many blocks of side down, so no crack shows where it meets the next ring
  LIFT = 0.004, // the land's tops sit a hair above the sliding clearing's, so the two never flicker where they overlap
  KEEP = 6; // places kept
const smooth = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const kept = new Map();

self.onmessage = async e => {
  const { id, key } = e.data;
  try {
    // plain patches are kept by the page, so only the land is kept here (and in the browser's storage, saved)
    const keep = key && e.data.type !== 'plain',
      sk = keep && storeKey(e.data);
    let out = keep && kept.get(key);
    if (out) kept.delete(key);
    else if (keep) out = await saved(sk);
    const fresh = !out;
    if (fresh) out = e.data.type === 'plain' ? plainPatch(e.data) : build(e.data);
    if (keep) {
      kept.set(key, out);
      while (kept.size > KEEP) kept.delete(kept.keys().next().value);
    }
    // the arrays are copied here and handed over whole (not copied again on the page's side, where a big land took ~0.1 s to unpack on
    // a slow computer); the kept one stays here
    const give = [],
      dup = v =>
        ArrayBuffer.isView(v)
          ? (give.push((v = v.slice()).buffer), v)
          : v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dup(x)]))
            : v;
    self.postMessage({ ...dup(out), id }, give);
    if (fresh && keep) save(sk, out); // after it is handed over, so saving never holds the page up
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};

// ---- worked-out land saved in the browser (IndexedDB), packed into one buffer and gzipped (about 6 MB a place on the strip), so
// a place seen before, even in an earlier visit to the site, skips the working out. The key carries a fingerprint of the code and
// the settings, so a change to either never serves an old land
const SAVED = 64, // shares kept (a place is several, one per worker)
  hash = t => {
    let h = 2166136261;
    for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
  };
let codeMark = null,
  dbp = null;
const storeKey = d => {
  codeMark ||= hash([build, makeTerrain, makePattern, makeCovers, findSite, Faces, STRIP_END, STRIP_BAND].map(String).join());
  const sizes = Object.entries(d.files || {}).map(([k, t]) => k + ':' + t.length);
  return (
    d.key +
    '|' +
    codeMark +
    '|' +
    hash(JSON.stringify([d.opt, d.tile?.length, sizes, d.patterns?.map(p => [p.prefabs, String(p.json).length])]))
  );
};
const db = () =>
  (dbp ||= new Promise(ok => {
    try {
      const r = indexedDB.open('hd-land', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('land');
        r.result.createObjectStore('used'); // when each was last used, apart from the big land itself
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(null);
    } catch {
      ok(null);
    }
  }));
const req = r => new Promise((ok, no) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => no(r.error))));
const zip = async (buf, how) => new Response(new Blob([buf]).stream().pipeThrough(how)).arrayBuffer();
function pack(out) {
  const arrs = [],
    walk = v =>
      ArrayBuffer.isView(v)
        ? { $: v.constructor.name, i: arrs.push(v) - 1 }
        : v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v,
    head = new TextEncoder().encode(JSON.stringify(walk(out))),
    at = [];
  let n = (8 + head.length + 7) & ~7;
  for (const a of arrs) at.push(n), (n = (n + a.byteLength + 7) & ~7);
  const buf = new Uint8Array(n),
    dv = new DataView(buf.buffer);
  dv.setUint32(0, head.length, true);
  buf.set(head, 8);
  arrs.forEach((a, i) => buf.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at[i]));
  dv.setUint32(4, arrs.length, true);
  return { buf: buf.buffer, at, sizes: arrs.map(a => a.length) };
}
function unpack({ buf, at, sizes }) {
  const n = new DataView(buf).getUint32(0, true),
    head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n))),
    walk = v =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? '$' in v && 'i' in v
          ? new self[v.$](buf, at[v.i], sizes[v.i])
          : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
        : v;
  return walk(head);
}
async function saved(k) {
  try {
    const d = await db();
    if (!d) return null;
    const r = await req(d.transaction('land').objectStore('land').get(k));
    if (!r) return null;
    const out = unpack({ ...r, buf: await zip(r.gz, new DecompressionStream('gzip')) });
    d.transaction('used', 'readwrite').objectStore('used').put(Date.now(), k); // (kept longest: the ones used last)
    return out;
  } catch {
    return null;
  }
}
async function save(k, out) {
  try {
    const d = await db();
    if (!d || typeof CompressionStream === 'undefined') return;
    const { buf, at, sizes } = pack(out),
      gz = await zip(buf, new CompressionStream('gzip')),
      tx = d.transaction(['land', 'used'], 'readwrite'),
      st = tx.objectStore('land'),
      u = tx.objectStore('used');
    st.put({ gz, at, sizes }, k);
    u.put(Date.now(), k);
    const [ks, ts] = await Promise.all([req(u.getAllKeys()), req(u.getAll())]);
    if (ks.length > SAVED)
      for (const i of ks
        .map((_, i) => i)
        .sort((p, q) => ts[p] - ts[q])
        .slice(0, ks.length - SAVED)) {
        st.delete(ks[i]);
        u.delete(ks[i]);
      }
  } catch {
    /* no room, or no storage in this browser: it is worked out again next time */
  }
}

// faces gathered per material: 'Name|top|variant', 'Name|side', 'water', 'lava'
// the faces by key, in typed arrays that grow by doubling (pushing into plain arrays was most of the worker's time).
// chunk(z): on the strip each key is split into stretches down the lane ('key#n'), so the page can leave out the ones in the haze.
// Packed small (20 bytes a corner, not 31; corners and normals in fours, which the graphics card takes as they are): corners in 20ths of a block (the page scales the mesh up; tops lose the LIFT hair, which
// the page adds back as the mesh's height), texture repeats, column middles in half blocks
// The formats are ones graphics cards read as they are (on Windows, Edge converts any other first): corners and middles as 16-bit
// fractions of their range (scaled back up on the page), repeats as half floats (exact for whole numbers up to 2048)
const PS = BLOCK / 20,
  CS = BLOCK / 2,
  half = n => (n ? ((Math.floor(Math.log2(n)) + 15) << 10) | Math.round((n / 2 ** Math.floor(Math.log2(n)) - 1) * 1024) : 0);
class Faces {
  constructor(chunk) {
    this.m = new Map();
    this.chunk = chunk;
  }
  quad(k, a, b, c, d, n, us, vs, cell) {
    if (this.chunk) k += '#' + this.chunk(cell[1]);
    let q = this.m.get(k);
    if (!q)
      this.m.set(
        k,
        (q = { n: 0, pos: new Int16Array(1536), uv: new Uint16Array(768), nor: new Int8Array(1536), cell: new Int16Array(768) })
      );
    if (q.n + 6 > q.uv.length / 2) {
      const grow = A => {
        const B = new A.constructor(A.length * 2);
        B.set(A);
        return B;
      };
      q.pos = grow(q.pos);
      q.uv = grow(q.uv);
      q.nor = grow(q.nor);
      q.cell = grow(q.cell);
    }
    const P = q.pos,
      U = q.uv,
      N = q.nor,
      C = q.cell,
      v = q.n;
    let o = v * 4;
    for (const p of [a, b, c, a, c, d])
      (P[o] = Math.round(p[0] / PS)), (P[o + 1] = Math.round(p[1] / PS)), (P[o + 2] = Math.round(p[2] / PS)), (o += 4);
    const hu = half(us),
      hv = half(vs);
    U.set([0, 0, hu, 0, hu, hv, 0, 0, hu, hv, 0, hv], v * 2);
    const cx = Math.round(cell[0] / CS),
      cz = Math.round(cell[1] / CS);
    for (let i = 0; i < 6; i++) {
      (N[(v + i) * 4] = n[0] * 127), (N[(v + i) * 4 + 1] = n[1] * 127), (N[(v + i) * 4 + 2] = n[2] * 127);
      (C[(v + i) * 2] = cx), (C[(v + i) * 2 + 1] = cz);
    }
    q.n += 6;
  }
  out() {
    const o = {};
    for (const [k, q] of this.m)
      o[k] = { pos: q.pos.slice(0, q.n * 4), uv: q.uv.slice(0, q.n * 2), nor: q.nor.slice(0, q.n * 4), cell: q.cell.slice(0, q.n * 2) };
    return o;
  }
}
const tops = n => {
  const c = BLOCKS[n]?.cube;
  return !c ? 0 : Array.isArray(c.top) ? c.top.length : 1;
};

// a tile's parsed files and terrain, kept for the few places in use (the plain patch and the land both need them)
const parsed = new Map();
// passing: a look-in for the page's background work, which must not push out the places in use
function terrainOf(tile, texts, passing) {
  let p = parsed.get(tile);
  if (!p) {
    const files = {};
    for (const [k, t] of Object.entries(texts)) files[k] = loose(t);
    const tileJ = loose(tile);
    p = { files, tileJ, T: makeTerrain(tileJ, files), covers: makeCovers(tileJ, files, { known: n => !!BLOCKS[n] }) };
    if (passing) return p;
    parsed.set(tile, p);
    while (parsed.size > KEEP) parsed.delete(parsed.keys().next().value);
  }
  return p;
}
// the top block a column shows: the first of its layers that is a cube block
const topOf = (L, fallback) => L.find(l => l[0] !== 'Empty' && tops(l[0]))?.[0] || fallback;

// the plain: its 128 x 128 repeating patch laid round the spot, each column with the game's own top block and the plant (cover) on it
function plainPatch({ tile, files: texts, opt, warm }) {
  const { T, covers } = terrainOf(tile, texts, warm),
    { ox, oz, S0, rim } = opt.site,
    ground = tops(rim) ? rim : opt.ground,
    P = 128,
    sym = v => (v >= P / 2 ? v - P : v),
    names = [ground],
    idx = new Map([[ground, 0]]),
    id = n => (idx.has(n) ? idx.get(n) : (idx.set(n, names.length), names.push(n), names.length - 1)),
    G = new Uint8Array(P * P),
    C = new Uint8Array(P * P);
  for (let pz = 0; pz < P; pz++)
    for (let px = 0; px < P; px++) {
      const x = ox + sym(px),
        z = oz + sym(pz),
        top = topOf(T.layers(x, z), ground),
        c = covers(x, z, S0, top);
      G[pz * P + px] = id(top);
      if (c) C[pz * P + px] = id(c) + 1;
    }
  return { names, ground: G, covers: C };
}

function build({ tile, files: texts, patterns, opt }) {
  const t0 = performance.now();
  const { files, T, covers } = terrainOf(tile, texts);
  const { FIX, BL, levels, treeR, ground, under, fallback, strip, period, part, water, bank } = opt;
  // part {w, W}: this worker's share when the land is split over W workers: bands of 32 blocks down z, every W-th one; a row's
  // neighbours are worked out too (its sides need their heights). The page joins the shares (terrain.js plan)
  const own = z => !part || ((Math.floor((z + 10240) / 32) % part.W) + part.W) % part.W === part.w;
  // the strip's land repeats along the lane every period blocks (its end portals loop it): z folded into one period, and the
  // last stretch before its end eased into the land at its start, so the two meet without a seam
  const PER = period || 0,
    fold = z => (PER ? ((((z + PER / 2) % PER) + PER) % PER) - PER / 2 : z),
    SEAM = 24;
  // river scenes carve a vertical channel alongside the strip; shore scenes keep the strip pure sand and put ocean water on the side terrain
  const TAU = Math.PI * 2,
    bendZ = z => Math.sin((TAU * z * 5) / (PER || 640)),
    wet = strip && water?.kind === 'river' ? (x, z) => Math.abs(x - 12 - 4 * bendZ(z)) < 5 : null,
    shoreWater = strip && water?.kind === 'shore' ? (x, z) => x > FIX + 4 * bendZ(z) : null,
    deep = water?.depth || 2;
  // how far a column is from the level ground: from the clearing's middle, or (the strip) from the lane's middle line
  const away = (lx, lz) => (strip ? Math.abs(lx) : Math.hypot(lx, lz));
  const fluidAt = (x, z, top) => {
    let lvl = NONE,
      kind = 0,
      block = null;
    for (const f of T.fluids) {
      if (!f.ok(x, z)) continue;
      const l = Math.floor(f.level(x, z));
      if (l >= top && l + 1 > lvl) {
        lvl = l + 1;
        kind = f.kind === 'lava' ? 2 : f.kind === 'block' ? 3 : 1;
        block = f.block;
      }
    }
    return [lvl, kind, block];
  };
  const site = opt.site || findSite(T, { FIX, ground }),
    { ox, oz, S0 } = site;
  const names = [],
    idx = new Map(),
    nameId = n => (idx.has(n) ? idx.get(n) : (idx.set(n, names.length), names.push(n), names.length - 1));
  nameId(tops(site.rim) ? site.rim : ground);
  nameId(under);
  // the rock under a column's own layers. (Its place in names was once taken as 2: where the tile's rock is also its rim or under
  // block there is no third name, and every deep cliff side was left out, the sky showing through the hills)
  const FILL = nameId(T.fill);
  // one column of land, in the clearing's terms (heights from its surface), eased into the clearing's level near it.
  // far: deep in the haze, where each layer's plain block stands in for the patches its masks would make
  const border = strip && period ? { at: STRIP_END / 2, core: STRIP_BAND / 2 + 3, ease: 28 } : null;
  // the strip's biome borders (border {at, core, ease}, blocks): where this land ends and the next biome's begins the two are
  // mixed column by column (terrain.js ditherMat), so there both must stand at the same height, or the gaps between their columns
  // show the sky. Within core blocks of a border every land takes the same gentle rise (worked out from x alone, level on the lane)
  // and has no water; it eases back into its own height over the next ease blocks
  const shared = lx => Math.round(smooth((Math.abs(lx) - FIX) / BL) * 2 * (Math.sin(lx * 0.043) + Math.sin(lx * 0.0171 + 2)));
  const meet = (lx, u, c) => {
    if (!border) return c;
    const w = smooth(1 - (Math.abs(Math.abs(u) - border.at) - border.core) / border.ease);
    if (w <= 0) return c;
    c[0] = Math.round(c[0] * (1 - w) + shared(lx) * w);
    if (w >= 1 || c[4] <= c[0]) {
      c[4] = NONE;
      c[5] = 0;
    }
    return c;
  };
  const column = (lx, lz, far) => {
    if (!PER) return column0(lx, lz, far);
    const u = fold(lz),
      w = smooth((u - (PER / 2 - SEAM)) / SEAM);
    if (w <= 0) return meet(lx, u, column0(lx, u, far));
    const a = column0(lx, u, far),
      b = column0(lx, u - PER, far),
      c = (w < 0.5 ? a : b).slice();
    c[0] = Math.round(a[0] * (1 - w) + b[0] * w);
    if (c[4] !== NONE) c[4] = Math.max(c[0], c[4]);
    return c;
  };
  const column0 = (lx, lz, far) => {
    const x = ox + lx,
      z = oz + lz,
      d = away(lx, lz);
    if (wet && d <= FIX && wet(lx, lz)) {
      return [-deep, nameId(water.bed || ground), nameId(under), Math.max(1, deep - 1), 0, 1];
    }
    if (shoreWater && shoreWater(lx, lz)) {
      const dep = Math.min(deep, Math.max(1, Math.round((lx - (FIX + 4 * bendZ(lz))) * 0.5)));
      return [-dep, nameId(water.bed || ground), nameId(under), Math.max(1, dep - 1), 0, 1];
    }
    const top = T.top(x, z),
      k = smooth((d - FIX) / BL);
    let [wl, wk, wb] = fluidAt(x, z, top);
    let h = top + 1 - S0,
      L = T.layers(x, z, far);
    if (wk === 3) {
      // a solid "water" (glacier ice, cooled magma) is just ground of that block
      h = wl - S0;
      L = [[wb, 1]];
      wl = NONE;
      wk = 0;
    }
    h = Math.round(h * k);
    if (strip && d <= FIX) wl = NONE;
    const first = L.find(l => l[0] !== 'Empty' && tops(l[0])),
      rest = L.filter(l => l !== first && l[0] !== 'Empty' && tops(l[0]));
    let topB = first ? first[0] : names[0],
      underB = rest.length ? rest[0][0] : first && first[1] > 1 ? first[0] : under,
      underN = rest.length
        ? Math.min(
            12,
            rest.reduce((t, l) => t + l[1], 0)
          )
        : 3;
    if (strip && bank && d <= FIX) {
      topB = ground;
      underB = under;
      underN = Math.max(underN, deep);
    }
    return [h, nameId(topB), nameId(underB), underN, wl === NONE ? NONE : Math.max(h, wl - S0), wk];
  };
  const grids = [];
  let prevE = 0,
    prevEZ = 0;
  // a ring: [cell size, half its size across, half along (the strip's rings are long bands down the lane; others square). On the
  // strip only one lane length of each is worked out: the land repeats, so the page lays that piece end to end down the band
  const ZL = PER ? levels[levels.length - 1][2] || treeR : 0;
  for (const [s, E, EZ0 = E] of levels) {
    const EZ = PER ? PER / 2 : EZ0;
    const last = E === levels[levels.length - 1][1],
      nx = (2 * E) / s,
      nz = (2 * EZ) / s,
      H = new Int16Array(nx * nz).fill(NONE),
      TOP = new Uint8Array(nx * nz),
      UND = new Uint8Array(nx * nz),
      UN = new Uint8Array(nx * nz),
      WL = new Int16Array(nx * nz).fill(NONE),
      WK = new Uint8Array(nx * nz);
    const row = j => -EZ + (PER ? ((j % nz) + nz) % nz : j) * s,
      need = j => own(row(j)) || own(row(j - 1)) || own(row(j + 1));
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        if (part && !need(j)) break;
        const x0 = -E + i * s,
          z0 = -EZ + j * s;
        if (prevE && x0 >= -prevE && x0 + s - 1 <= prevE - 1 && z0 >= -prevEZ && z0 + s - 1 <= prevEZ - 1) continue; // the finer ring has it
        const cx = x0 + (s - 1) / 2,
          cz = z0 + (s - 1) / 2;
        if (!prevE && !strip && Math.hypot(cx, cz) < FIX - 0.5) continue; // the clearing (the strip's lane is land of its own)
        if (last && !PER && Math.hypot(cx, cz) > E + s) continue; // the outermost ring is round: past it is the haze
        const c = column(Math.round(cx), Math.round(cz), s >= 4),
          k = j * nx + i;
        H[k] = c[0];
        TOP[k] = c[1];
        UND[k] = c[2];
        UN[k] = c[3];
        WL[k] = c[4];
        WK[k] = c[5];
      }
    grids.push({ s, E, EZ, nx, nz, H, TOP, UND, UN, WL, WK });
    prevE = E;
    prevEZ = EZ;
  }
  // the faces: a column's top, and its sides where a neighbour is lower (its top block's side, the blocks under it, then rock);
  // every face carries the middle of its column, so a change of place lifts each column whole
  const CH = 32, // the strip's stretches (blocks down the lane): the page draws only those the haze leaves in sight
    F = new Faces(PER ? z => Math.max(0, Math.min(PER / CH - 1, Math.floor((z / BLOCK + PER / 2) / CH))) : part ? () => part.w : null);
  // how high the land stands at a block, whichever ring holds it (the finest that reaches there); null past the last ring
  const landAt = (x, z) => {
    for (const G of grids) {
      if (Math.abs(x) > G.E - 0.5 || (!PER && Math.abs(z) > G.EZ - 0.5)) continue;
      const i = Math.floor((x + G.E) / G.s),
        j0 = Math.floor((z + G.EZ) / G.s),
        j = PER ? ((j0 % G.nz) + G.nz) % G.nz : j0,
        v = G.H[j * G.nx + i];
      // (a column another worker's share holds is worked out here as that worker does)
      return v !== NONE ? v : column(Math.round(-G.E + i * G.s + (G.s - 1) / 2), Math.round(-G.EZ + j * G.s + (G.s - 1) / 2), G.s >= 4)[0];
    }
    return null;
  };
  for (const L of grids) {
    const { s, E, EZ, nx, nz, H, TOP, UND, UN, WL, WK } = L,
      at = (i, j) => {
        if (PER) j = ((j % nz) + nz) % nz; // the piece repeats along the lane: past one end is its other end
        return i < 0 || j < 0 || i >= nx || j >= nz ? NONE : H[j * nx + i];
      };
    for (let j = 0; j < nz; j++) {
      if (!own(-EZ + j * s)) continue;
      const z0 = -EZ + j * s - 0.5,
        z1 = z0 + s;
      for (let i = 0; i < nx; ) {
        const k = j * nx + i,
          h = H[k];
        if (h === NONE) {
          i++;
          continue;
        }
        const top = names[TOP[k]],
          v = s === 1 ? ((i * 7 + j * 13) & 0xff) % tops(top) : 0;
        // out past the change-of-place wave (cells of 8) a run of cells at one height, block and water is one quad; nearer, one per cell
        let r = 1;
        while (s >= 8 && i + r < nx && H[k + r] === h && TOP[k + r] === TOP[k] && WL[k + r] === WL[k]) r++;
        const x0 = -E + i * s - 0.5,
          x1 = x0 + r * s,
          y = (h + LIFT) * BLOCK,
          mid = [((x0 + x1) / 2) * BLOCK, ((z0 + z1) / 2) * BLOCK];
        F.quad(
          top + '|top|' + v,
          [x0 * BLOCK, y, z1 * BLOCK],
          [x1 * BLOCK, y, z1 * BLOCK],
          [x1 * BLOCK, y, z0 * BLOCK],
          [x0 * BLOCK, y, z0 * BLOCK],
          [0, 1, 0],
          r * s,
          s,
          mid
        );
        if (WL[k] !== NONE && WL[k] > h) {
          const wy = (WL[k] - 0.15) * BLOCK;
          F.quad(
            WK[k] === 2 ? 'lava' : 'water',
            [x0 * BLOCK, wy, z1 * BLOCK],
            [x1 * BLOCK, wy, z1 * BLOCK],
            [x1 * BLOCK, wy, z0 * BLOCK],
            [x0 * BLOCK, wy, z0 * BLOCK],
            [0, 1, 0],
            r * s,
            s,
            mid
          );
        }
        for (let q = 0; q < r; q++) {
          const ii = i + q,
            kk = k + q,
            cx0 = -E + ii * s - 0.5,
            cx1 = cx0 + s,
            own = r === 1 ? mid : [(cx0 + s / 2) * BLOCK, ((z0 + z1) / 2) * BLOCK];
          for (const [di, dj, a, b, nrm] of [
            [1, 0, [cx1, z1], [cx1, z0], [1, 0, 0]],
            [-1, 0, [cx0, z0], [cx0, z1], [-1, 0, 0]],
            [0, 1, [cx0, z1], [cx1, z1], [0, 0, 1]],
            [0, -1, [cx1, z0], [cx0, z0], [0, 0, -1]],
          ]) {
            let hn = at(ii + di, j + dj);
            if (hn === NONE) {
              if (s === 1 && !strip && ii + di >= 0 && j + dj >= 0 && ii + di < nx && j + dj < nz)
                hn = 0; // the clearing
              else {
                // another ring's land: the side goes down to the lowest of its columns along this edge, as far as a cliff there is
                // tall (a fixed depth left the sky showing under a steep hill that crossed from one ring into the next)
                hn = h;
                for (let q2 = 0; q2 < s; q2++) {
                  const v = landAt(cx0 + 0.5 + (di ? (di > 0 ? s : -1) : q2), z0 + 0.5 + (dj ? (dj > 0 ? s : -1) : q2));
                  hn = v === null ? h - SKIRT : Math.min(hn, v);
                }
              }
            }
            if (hn >= h) continue;
            for (const [lo0, hi0, blk] of [
              [h - 1, h, TOP[kk]],
              [h - 1 - UN[kk], h - 1, UND[kk]],
              [hn, h - 1 - UN[kk], FILL],
            ]) {
              const lo = Math.max(lo0, hn),
                hi = Math.min(hi0, h);
              if (hi <= lo) continue;
              F.quad(
                names[blk] + '|side',
                [a[0] * BLOCK, lo * BLOCK, a[1] * BLOCK],
                [b[0] * BLOCK, lo * BLOCK, b[1] * BLOCK],
                [b[0] * BLOCK, hi * BLOCK, b[1] * BLOCK],
                [a[0] * BLOCK, hi * BLOCK, a[1] * BLOCK],
                nrm,
                s,
                hi - lo,
                own
              );
            }
          }
        }
        i += r;
      }
    }
  }
  // trees: every pattern's points round the clearing, each a prefab picked by the point's own number, standing on the land
  const trees = [],
    plant = (lx, lz, pick, r) => {
      // on the strip a tree in the first period stands again a period on and back, all along the lane
      const M = PER ? Math.ceil(ZL / PER) : 0;
      let c0 = null; // (the land repeats, so a tree's column is the same in every period: worked out once)
      for (let m = -M; m <= M; m++) {
        const z = lz + m * PER,
          d = PER ? Math.max(Math.abs(lx), 0) : Math.hypot(lx, z);
        if (d > treeR || Math.abs(z) > (PER ? ZL : Infinity) || away(lx, z) < FIX + pick.reach + 2) continue;
        const c = PER ? (c0 ||= column(lx, z, d > 192)) : column(lx, z, d > 192);
        if (c[4] !== NONE) continue; // no trees standing in water
        trees.push(lx, z, c[0], pick.i, Math.floor(((r * 7919) % 1) * 4));
      }
    };
  patterns.forEach(p => {
    const pat = makePattern(typeof p.json === 'string' ? loose(p.json) : p.json, files, T),
      tot = p.prefabs.reduce((t, q) => t + q.w, 0);
    const zr = PER ? PER / 2 : treeR;
    for (const [x, z, r] of pat.points(ox - treeR, oz - zr, ox + treeR, oz + zr)) {
      const lx = x - ox,
        lz = z - oz;
      if ((PER && (lz < -PER / 2 || lz >= PER / 2)) || !own(lz)) continue;
      let u = r * tot,
        pick = p.prefabs[p.prefabs.length - 1];
      for (const q of p.prefabs)
        if ((u -= q.w) <= 0) {
          pick = q;
          break;
        }
      plant(lx, lz, pick, r);
    }
  });
  // a place whose tile grows no trees on its surface keeps the hand-picked ones, spread as thickly as the old ring had them
  if (!trees.length && fallback?.prefabs.length && fallback.count) {
    const cell = 1 / Math.sqrt(fallback.count / 9300);
    for (let gz = PER ? -PER / 2 : -treeR; gz < (PER ? PER / 2 : treeR + 1e-9); gz += cell)
      for (let gx = -treeR; gx <= treeR; gx += cell) {
        const hh = Math.sin(gx * 12.9898 + gz * 78.233) * 43758.5453,
          r = hh - Math.floor(hh),
          lx = Math.round(gx + (r - 0.5) * cell * 0.8),
          lz = Math.round(gz + (((r * 97) % 1) - 0.5) * cell * 0.8),
          pick = fallback.prefabs[Math.floor(((r * 31) % 1) * fallback.prefabs.length)];
        if (own(lz)) plant(lx, lz, pick, r);
      }
  }
  // the plants on the land near the plain, the game's way (see makeCovers)
  const L0 = grids[0],
    land = [],
    // where the page lays the strip's piece: every lane length out to the band's ends (just the one piece elsewhere)
    K = PER ? Math.ceil((ZL - PER / 2) / PER) : 0,
    copies = Array.from({ length: 2 * K + 1 }, (_, i) => (i - K) * PER),
    wetTot = (water?.plants || []).reduce((t, p) => t + p[1], 0),
    pickWet = (x, z) => {
      const fz = fold(z);
      let h = (Math.imul(x | 0, 374761393) + Math.imul(fz | 0, 668265263)) ^ 0x5bf03635;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      const r = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
      if (r >= (water.density || 0)) return null;
      let u = ((r / water.density) * wetTot) % wetTot;
      for (const [n, w] of water.plants) if ((u -= w) <= 0) return n;
      return water.plants[0][0];
    };
  for (let j = 0; j < L0.nz; j++)
    for (let i = 0; i < L0.nx; i++) {
      const k = j * L0.nx + i,
        x = -L0.E + i,
        z = -L0.EZ + j,
        d = Math.hypot(x, z);
      if (!own(z) || L0.H[k] === NONE || (strip ? Math.abs(x) > opt.coverR : d < FIX || d > opt.coverR)) continue;
      if (L0.WL[k] !== NONE) {
        if ((wet || shoreWater) && wetTot) {
          const wp = pickWet(x, z);
          if (wp) for (const o of copies) if (Math.abs(o) <= PER) land.push(x, z + o, L0.H[k], nameId(wp));
        }
        continue;
      }
      if (shoreWater && Math.abs(x) <= FIX) continue;
      // the strip's plants repeat with its land
      const c = covers(ox + x, oz + fold(z), L0.H[k] + S0, names[L0.TOP[k]]);
      if (c) for (const o of copies) if (Math.abs(o) <= PER) land.push(x, z + o, L0.H[k], nameId(c));
    }
  return {
    ox,
    oz,
    S0,
    rim: names[0],
    names,
    covers: new Int16Array(land),
    faces: F.out(),
    trees: new Float32Array(trees),
    copies: PER ? copies : null,
    stretch: PER ? { per: PER, ch: CH } : null,
    ms: performance.now() - t0,
  };
}
