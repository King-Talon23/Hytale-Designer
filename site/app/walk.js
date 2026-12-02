// Walking the character around with the keyboard, moving as it does in game (hymove.js).
import { createMover, FOOT, MOUNT } from './hymove.js';

const U = 64; // scene units to a block
const MOVE_KEYS = ['w', 'a', 's', 'd'],
  HOLD = [...MOVE_KEYS, 'c', ' '];

export function createWalk(app) {
  const { render } = app;
  // ---- W A S D run (Shift sprints, C crouches), Space jumps: held for the full jump, tapped for a short one. On a mount the same keys
  // ride it. 1-6 play the pinned emotes, 0 stops.
  // Not in the Creator or the Animate tab (their letters are tool keys and the figure must stand still there), never while typing.
  const walk = { keys: new Set(), on: false, kind: '', keepYaw: false };
  const movers = { foot: createMover(FOOT), mount: createMover(MOUNT) };
  let mover = movers.foot,
    farTurn = false;
  const riding = () => app.playing?.group === 'Mount';
  function rest() {
    for (const m of Object.values(movers)) m.stop();
    app.st?.drive(null);
    walk.on = false;
    walk.kind = '';
  }
  function walkStop() {
    walk.keys.clear();
    const was = walk.on;
    rest();
    if (!was) return;
    if (app.tab === 'animate' || app.tab === 'creator' || app.ED) {
      app.st.face(0, true);
      return;
    }
    walk.keepYaw = true;
    if (riding()) app.playAnim('Mount', 'Mount_Idle');
    else app.playAnim('Default', 'Idle', 0.5);
  } // let go anywhere: the walk ends
  const walkAllowed = () =>
    !app.ED && app.tab !== 'creator' && app.tab !== 'animate' && app.R && app.st && !document.querySelector('dialog[open]');
  const typing = t => t?.matches?.('input:not([type=range]):not([type=checkbox]),textarea,select,[contenteditable]');
  function start() {
    if (walk.on) return;
    mover = riding() ? movers.mount : movers.foot;
    mover.stop();
    walk.on = true;
    walk.kind = '';
    app.st.onStep(step);
  }
  // the move for what the character is doing, as the game picks it (Server/Models/Human/Player.json, AnimationSets)
  function play(kind, speed, exact) {
    if (walk.kind === kind) return;
    walk.kind = kind;
    const [g, n] = kind.split('/');
    app.playAnim(g, n, speed, false, exact);
  }
  function step(dt) {
    if (!walk.on) return;
    if (!walkAllowed()) {
      walkStop();
      return;
    }
    const k = walk.keys,
      mounted = mover === movers.mount,
      x = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0),
      z = (k.has('w') ? 1 : 0) - (k.has('s') ? 1 : 0),
      crouch = !mounted && k.has('c'),
      sprint = k.has('shift') && z > 0 && !crouch,
      c = app.st.camera.position,
      t = app.st.target ? app.st.target() : { x: 0, z: 0 },
      f = { x: (t.x ?? 0) - c.x, z: (t.z ?? 0) - c.z },
      L = Math.hypot(f.x, f.z) || 1,
      jumps = mover.jumped;
    f.x /= L;
    f.z /= L;
    mover.step(dt, { x, z, fx: f.x, fz: f.z, sprint, crouch, jump: k.has(' ') });
    app.st.drive({ x: mover.vx * U, z: mover.vz * U, h: mover.y * U });
    if (x || z) {
      // W away from the camera, D to its right; going backward the character keeps its back to the camera and steps back
      const mx = f.x * z - f.z * x,
        mz = f.z * z + f.x * x;
      app.st.face(z < 0 ? Math.atan2(-mx, -mz) : Math.atan2(mx, mz));
    }
    if (mover.jumped !== jumps) {
      walk.kind = 'air';
      if (mounted) app.animalAnim(x || z ? 'Jump_Far' : 'Jump', 0.8, true);
      else if (crouch) app.playAnim('Default', 'Jump_Crouch', 1, false, true);
      else if (sprint) app.playAnim('Default', (farTurn = !farTurn) ? 'Jump_Far' : 'Jump_Far2', 0.8, false, true);
      else app.playAnim('Default', 'Jump', x || z ? 0.8 : 1, false, true);
    } else if (mover.ground) {
      const back = z < 0,
        landed = walk.kind === 'air';
      if (landed) walk.kind = '';
      if (mounted) play('Mount/' + (!(x || z) ? 'Mount_Idle' : back ? 'Mount_Run_Backward' : sprint ? 'Mount_Sprint' : 'Mount_Run'));
      else if (x || z)
        play('Default/' + (crouch ? (back ? 'Crouch_Walk_Backward' : 'Crouch_Walk') : back ? 'Run_Backward' : sprint ? 'Sprint' : 'Run'));
      else play(crouch ? 'Default/Crouch' : 'Default/Idle', 0.5);
      // all keys up and at a stand: the keys hand the character back, still facing the way it went
      if (!HOLD.some(h => k.has(h)) && !mover.vx && !mover.vz) {
        rest();
        walk.keepYaw = true;
      }
    }
  }
  addEventListener('keydown', e => {
    if (typing(e.target) || e.altKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    if (!walkAllowed()) {
      if (walk.on) walkStop();
      return;
    }
    if (MOVE_KEYS.includes(key) && !e.ctrlKey) {
      e.preventDefault();
      start();
      walk.keys.add(key);
      return;
    }
    if (key === 'shift' || (key === 'c' && !e.ctrlKey)) {
      if (key === 'c' && riding()) return;
      if (key === 'c') start();
      walk.keys.add(key);
      if (key === 'c' && walk.on) e.preventDefault();
      return;
    } /* C crouches (Ctrl belongs to the browser: Ctrl+W closes the tab) */
    if (e.ctrlKey) return;
    if (key === ' ' && walkJumps() && !e.target.closest?.('button,a,summary,label,input,select,[role=button],[tabindex]')) {
      e.preventDefault();
      start();
      walk.keys.add(key);
      return;
    } // Space jumps (in Animations it plays and pauses, unless the character is walking or riding)
    if (/^[0-6]$/.test(key) && !e.repeat && app.EMOTES) {
      const i = +key - 1,
        k = app.EMOTES[i];
      if (key !== '0' && !k) return;
      /* an empty pin changes nothing, a walk goes on */ walk.keys.clear();
      rest();
      const keepFocus = e.target.closest?.('.animlist button')?.querySelector('span')?.textContent;
      if (keepFocus)
        setTimeout(
          () => [...document.querySelectorAll('.animlist button')].find(b => b.querySelector('span')?.textContent === keepFocus)?.focus(),
          80
        );
      if (key === '0') {
        app.playAnim('Default', 'Idle', 0.5);
        return;
      }
      const [g, n] = k.split('/');
      if (app.playing.group === g && app.playing.name === n) app.playAnim('Default', 'Idle', 0.5);
      else app.playAnim(g, n);
      render();
    } // the same number again stops it
  });
  const walkJumps = () => app.tab !== 'animations' || walk.on || riding();
  addEventListener('keyup', e => {
    walk.keys.delete(e.key.toLowerCase());
    if (walk.on && !walkAllowed()) walkStop();
  }); // let go while walking is off (a dialog): the walk still ends
  addEventListener('blur', () => walk.keys.clear()); // keys let go while the window was away

  return { walk, walkStop, walkJumps };
}
