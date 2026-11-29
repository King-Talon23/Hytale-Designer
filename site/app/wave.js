// The change-of-place wave's materials (figure.js setBackdrop): copies of block materials whose vertex shader sinks or raises each
// block on the wave's clocks (REV: the page's uniforms; uWaveT for the plain, uLandT for the land, uFarT for the far land)
import { LAND_UNIT } from './terrain.js';
// the wave: every block of a side is drawn with a copy of its material that scales each block (instance) by the wave's clock at its
// distance; block materials are shared between places, so the copies are what differ. When it has passed, the old place goes
// the land's packing (terrain-worker.js Faces): its middles are fractions of 32767 half blocks, its corners of LAND_UNIT; DROP: 4 blocks
const MID = (32 * 32767).toFixed(1),
  DROP = (256 / LAND_UNIT).toFixed(9);
export const WAVE_LAG = 0.12; // the new block starts this much after the old one, so the two never sit the same size in the same place
// lc: the land's own clock (REV.lt), which starts when the new land is ready, so a land still being worked out never holds up the plain;
// and REV.ft for the far land (see figure.js joinFar)
export const waveMat = (m, inside, lc, dz, REV) => {
  const c = m.clone(),
    own = m.userData.billboard || m.userData.nearPlant ? m.onBeforeCompile : null;
  c.defines = { ...(c.defines || {}), [inside ? 'WAVE_IN' : 'WAVE_OUT']: '', ...(lc ? { WAVE_LC: '' } : {}) };
  c.onBeforeCompile = (sh, r) => {
    own?.call(m, sh, r);
    Object.assign(sh.uniforms, {
      uWaveT: REV.t,
      uWaveSpread: REV.spread,
      uWaveEdge: REV.edge,
      uWaveDur: REV.dur,
      uLandEdge: REV.landEdge,
      uLandExtra: REV.landExtra,
      uLandT: REV.lt,
      uFarT: REV.ft,
      uFarIn: REV.farIn,
      uLandDz: { value: dz },
    });
    sh.vertexShader =
      'uniform float uWaveT; uniform float uLandT; uniform float uFarT; uniform vec2 uFarIn; uniform float uLandDz; uniform float uWaveSpread; uniform float uWaveEdge; uniform float uWaveDur; uniform float uLandEdge; uniform float uLandExtra;\n' +
      '#ifndef USE_INSTANCING\nattribute vec2 landC;\n#endif\n' +
      sh.vertexShader.replace(
        '#include <begin_vertex>',
        [
          '#include <begin_vertex>',
          '#ifdef USE_INSTANCING',
          'vec3 waveC = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;',
          '#else',
          'vec3 waveC = (modelMatrix * vec4(position, 1.0)).xyz;',
          'bool waveLand = landC != vec2(0.0);', // the land: each column moves whole, timed by its middle
          // (packed: middles in half blocks; uLandDz: a strip copy's place down the lane)
          'if (waveLand) waveC = vec3(landC.x * ' + MID + ', 0.0, landC.y * ' + MID + ' + uLandDz);',
          '#endif',
          'float waveJ = fract(sin(dot(floor(waveC.xz / 64.0), vec2(12.9898, 78.233))) * 43758.5453);',
          'float waveD = length(waveC.xz);',
          // past the plain the wave carries on over the land, out to uLandEdge, taking uLandExtra seconds more
          'float waveS = uWaveSpread * pow(clamp(waveD / uWaveEdge, 0.0, 1.0), 0.6) + uLandExtra * clamp((waveD - uWaveEdge) / (uLandEdge - uWaveEdge), 0.0, 1.0) + (waveD < uLandEdge ? waveJ * ' +
            WAVE_LAG +
            ' : 0.0);',
          '#ifdef WAVE_LC',
          '#ifdef USE_INSTANCING',
          'vec2 waveF = waveC.xz;',
          '#else',
          'vec2 waveF = landC * ' + MID + ';',
          '#endif',
          // the far land (past the finest ring, uFarIn) is worked out after the near land, and has a clock of its own (figure.js joinFar)
          'float waveT = abs(waveF.x) > uFarIn.x || abs(waveF.y) > uFarIn.y ? uFarT : uLandT;',
          '#else',
          'float waveT = uWaveT;',
          '#endif',
          '#ifdef WAVE_IN',
          'float waveK = clamp((waveT - waveS - ' + WAVE_LAG + ') / uWaveDur, 0.0, 1.0);',
          'float waveE = waveK <= 0.0 ? 0.0 : 1.0 + 2.70158 * pow(waveK - 1.0, 3.0) + 1.70158 * pow(waveK - 1.0, 2.0);',
          '#else',
          'float waveK = clamp((waveT - waveS) / uWaveDur, 0.0, 1.0);',
          'float waveE = 1.0 - waveK * waveK * (3.0 - 2.0 * waveK);',
          '#endif',
          '#ifdef USE_INSTANCING',
          'transformed *= waveE;',
          '#else',
          // (the land drops 4 blocks, in its packed units)
          'transformed.y = waveE <= 0.0 ? -1e6 : waveLand ? transformed.y - (1.0 - waveE) * ' + DROP + ' : transformed.y * waveE;',
          '#endif',
        ].join('\n')
      );
  };
  c.customProgramCacheKey = () =>
    'wave' + (inside ? 'in' : 'out') + (own ? 'bb' + (m.customProgramCacheKey?.() || '') : '') + (lc ? 'lc' : '');
  return c;
}; /* a new block grows from its foot with a little overshoot; an old one shrinks smoothly away */
