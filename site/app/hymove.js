// The game's own movement, on foot and on a mount: how fast each way, how the speed builds and drops, and the jump.
// The numbers are the game's (Server/Entity/MovementConfig/Default.json and Mount.json, gravity from the server's PhysicsConstants);
// how they combine is fitted to a recording of the game played on this PC, since that part is inside the game client.
// Not in the recording, so taken from the files alone: the short jump of a tapped key (jumpCut) and everything on a mount.
const COMMON = {
  walk: 0.3, // Forward/Backward/StrafeWalkSpeedMultiplier
  back: 0.65, // BackwardRunSpeedMultiplier
  strafe: 0.8, // StrafeRunSpeedMultiplier
  crouch: 0.55, // ForwardCrouchSpeedMultiplier
  crouchBack: 0.4,
  crouchStrafe: 0.45,
  accel: 0.1, // Acceleration: the share of the missing speed gained each step (the recordings agree)
  stop: 0.142, // the share of the speed lost each step on the ground with no keys held (measured; the file's VelocityResistance is 0.242)
  landLoss: 0.1, // FallMomentumLoss: the share of the speed lost on landing (the recordings agree)
  comboAir: 1.05, // ComboAirSpeedMultiplier: jumping again straight after landing is this much faster in the air
  comboTime: 0.1, // how soon after landing a jump counts as straight after (measured loosely)
  airAccel: [0.12, 0.046, 1, 3], // the share of the missing speed gained each step in the air, by speed (measured)
  jumpBuffer: 0.3, // JumpBufferDuration: a jump pressed this long before landing still happens
  jumpCut: 35, // VariableJumpFallForce: pulls a rising jump down once the key is let go
  airDrag: [0.96, 0.995, 6, 10], // AirDragMin/Max over AirDragMinSpeed..MaxSpeed
};
export const FOOT = { ...COMMON, base: 5.5, sprint: 1.273, jump: 11.8 };
export const MOUNT = { ...COMMON, base: 8, sprint: 1.65, jump: 14 };
export const GRAVITY = 32; // blocks/s2 (PhysicsConstants.GRAVITY_ACCELERATION)
const STEP = 1 / 60; // the movement is worked out in fixed steps, so it is the same at any frame rate

const ramp = (v, [a, b, lo, hi]) => a + (b - a) * Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1)));

// the speed asked for by the keys, in blocks/s in the looker's own frame: x to its right, z ahead
export function wish(cfg, { x = 0, z = 0, sprint = false, crouch = false, walk = false }) {
  const L = Math.hypot(x, z);
  if (!L) return [0, 0];
  const fwd = crouch ? cfg.crouch : walk ? cfg.walk : sprint && z > 0 ? cfg.sprint : 1,
    back = crouch ? cfg.crouchBack : walk ? cfg.walk : cfg.back,
    side = crouch ? cfg.crouchStrafe : walk ? cfg.walk : cfg.strafe;
  return [(x / L) * side * cfg.base, (z / L) * (z > 0 ? fwd : back) * cfg.base];
}

// one mover: step(dt, input) moves it on; input { x, z, fx, fz, sprint, crouch, walk, jump } (fx, fz: which way ahead is on the ground)
export function createMover(cfg = FOOT) {
  const m = {
    cfg,
    vx: 0, // world velocity, blocks/s
    vz: 0,
    y: 0, // height above the ground, blocks
    vy: 0,
    ground: true,
    jumped: 0, // counts the jumps taken (a new number: a jump just began)
    landed: 0,
    left: 0,
    wantJump: 0,
    wasJump: false,
    sinceLand: 9,
    combo: false,
    one(input) {
      const c = m.cfg,
        [wx, wz] = wish(c, input),
        fx = input.fx || 0,
        fz = input.fz ?? 1,
        tx = fx * wz - fz * wx,
        tz = fz * wz + fx * wx,
        moving = !!(input.x || input.z);
      // a fresh press is remembered for a moment; a held key jumps again on landing, as in game
      if (input.jump && (!m.wasJump || m.ground)) m.wantJump = c.jumpBuffer;
      else m.wantJump = Math.max(0, m.wantJump - STEP);
      m.wasJump = !!input.jump;
      if (m.ground) {
        m.sinceLand += STEP;
        if (m.wantJump > 0) {
          m.wantJump = 0;
          m.vy = c.jump;
          m.ground = false;
          m.combo = m.sinceLand <= c.comboTime;
          m.jumped++;
        } else if (moving) {
          m.vx += (tx - m.vx) * c.accel;
          m.vz += (tz - m.vz) * c.accel;
        } else {
          m.vx *= 1 - c.stop;
          m.vz *= 1 - c.stop;
          if (Math.hypot(m.vx, m.vz) < 0.01) m.vx = m.vz = 0;
        }
      }
      if (!m.ground) {
        const sp = Math.hypot(m.vx, m.vz);
        if (moving) {
          const a = ramp(sp, c.airAccel),
            f = m.combo ? c.comboAir : 1;
          m.vx += (tx * f - m.vx) * a;
          m.vz += (tz * f - m.vz) * a;
        } else {
          const drag = ramp(sp, c.airDrag);
          m.vx *= drag;
          m.vz *= drag;
        }
        // the fall speed first, then the height, 60 times a second: this gives the game's jump to the thousandth of a block
        m.vy -= (GRAVITY + (m.vy > 0 && !input.jump ? c.jumpCut : 0)) * STEP;
        m.y += m.vy * STEP;
        if (m.y <= 0) {
          m.y = 0;
          m.vy = 0;
          m.ground = true;
          m.sinceLand = 0;
          m.vx *= 1 - c.landLoss;
          m.vz *= 1 - c.landLoss;
          m.landed++;
        }
      }
    },
    step(dt, input) {
      m.left += Math.min(dt, 0.25);
      while (m.left >= STEP) {
        m.left -= STEP;
        m.one(input);
      }
    },
    stop() {
      m.vx = m.vz = m.vy = m.y = 0;
      m.ground = true;
      m.wantJump = 0;
      m.left = 0;
      m.sinceLand = 9;
    },
  };
  return m;
}

// Moves that carry the player across the ground in game (walk, run, dash, roll, swim, fly ...). The animation files only hold the
// body motion, so the stage shows the travel itself: the ground slides under the figure, in units a second ([sideways, forward]).
const STILL = new Set(['Poses', 'Emote', 'Taunt', 'Flavor', 'Expressions', 'Climb', 'Mantle']);
export function motionOf(group, n) {
  if (STILL.has(group) || /Idle|Look|Float|Sink|Step_|Interact|Death|Hurt|Wake|Fall|^Jump(_Crouch)?$|^Crouch$/.test(n)) return null;
  const back = /Back(ward)?$/.test(n),
    left = /_Left$/.test(n),
    right = /_Right$/.test(n);
  // exact in-game speeds (blocks/s * 64) from Server/Entity/MovementConfig/Default.json & Mount.json,
  // Server/Item/Items/Glider/Template_Glider.json, and Server/Item/Block/FluidFX/Water.json
  const mount = group === 'Mount' || /^Mount_/.test(n),
    B = 64 * (mount ? 8 : 5.5),
    FLY = 64 * 10.32,
    WET = 0.6;
  let s = /^Dash/.test(n)
    ? 720
    : /^Roll/.test(n)
      ? 380
      : /^Slide/.test(n)
        ? 430
        : /Sprint/.test(n)
          ? B * (mount ? 1.65 : 1.273)
          : /^Glide_Fast/.test(n)
            ? 64 * 14
            : /^Glide/.test(n)
              ? 64 * 11
              : /^Fly_Fast/.test(n)
                ? FLY * 1.273
                : /^Fly_Crouch/.test(n)
                  ? FLY * 0.55
                  : /^Fly/.test(n)
                    ? FLY
                    : /Run_Slow/.test(n)
                      ? (B * 2) / 3
                      : /Run/.test(n)
                        ? B
                        : /Crouch_Walk/.test(n)
                          ? B * 0.55
                          : /Walk/.test(n)
                            ? B * 0.3
                            : /^Jump_Far/.test(n)
                              ? B * 1.273
                              : /^Swim_(Dive_)?Fast/.test(n)
                                ? B * 1.273 * WET
                                : /^Swim(_Backward|_Dive|_Dive_Backward)?$/.test(n)
                                  ? B * WET
                                  : 0;
  if (!s) return null;
  // backward and strafe multipliers from Default.json / Mount.json (walk goes back and sideways at the same 0.3 rate)
  if (back) s *= /Crouch_Walk|Fly_Crouch/.test(n) ? 0.4 / 0.55 : /Run|Fly|Glide|Swim/.test(n) ? 0.65 : /Walk/.test(n) ? 1 : 0.75;
  else if (left || right) s *= /Run/.test(n) ? 0.8 : /Crouch_Walk/.test(n) ? 0.45 / 0.55 : 1;
  return left ? [s, 0] : right ? [-s, 0] : [0, back ? -s : s];
}
