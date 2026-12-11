import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Input } from './input.js';
import { Player } from './player.js';
import { Defender, setLevel, DEF } from './defender.js';
import { Versus } from './versus.js';
import { GameCamera, CAMERAS } from './camera.js';
import { GameAudio } from './audio.js';
import { Menu } from './menu.js';
import { setupArena, bakeEnvironment, makeBlob } from './arena.js';
import { BALL_R } from './dribble.js';
import { MOVE, HOP } from './moves.js';
import { clamp, saturate } from './util.js';

const params = new URLSearchParams(location.search);
const TEST = params.has('test');
const TEST_MENU = params.get('test') === 'menu';     // keep the menu and the real loop, with the test hooks
const $ = (id) => document.getElementById(id);
const canvas = $('game');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05060a);
const gameCam = new GameCamera(1);
const input = new Input(window);
const audio = new GameAudio();

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  gameCam.camera.aspect = w / h;
  gameCam.camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ------------------------------------------------------------- loading ---
const base = import.meta.env.BASE_URL;
// models default to files beside the page; a hosted build can remap them in assets/models.json
const files = { arena: 'assets/arena.glb', player: 'assets/player.glb', defender: 'assets/defender.glb', ball: 'assets/ball.glb' };
const resolveUrl = (u) => (/^(\/|https?:)/.test(u) ? u : base + u);
const progress = {};
function setProgress() {
  const vals = Object.values(progress);
  const p = vals.length ? vals.reduce((a, b) => a + b, 0) / Object.keys(files).length : 0;
  $('bar').firstElementChild.style.width = `${Math.round(p * 100)}%`;
}
const loader = new GLTFLoader();
const load = (key) => new Promise((resolve, reject) => {
  loader.load(resolveUrl(files[key]), resolve, (e) => {
    if (e.total) { progress[key] = e.loaded / e.total; setProgress(); }
  }, reject);
});

let player, defender, versus, blobPlayer, blobDef, blobBall, nets = [], ready = false;
// 'boot' while loading, 'menu' on the main menu (the gym idles behind it), 'play', 'pause'
let mode = 'boot';
const HOME = { x: -2.2, z: 1.6 };

async function boot() {
  try {
    const remap = await fetch(base + 'assets/models.json').then((r) => (r.ok ? r.json() : {}));
    Object.assign(files, remap);
  } catch (e) { /* no remap: use the defaults */ }
  const [arena, playerGltf, defGltf, ballGltf, seats] = await Promise.all([
    load('arena'), load('player'), load('defender'), load('ball'),
    fetch(base + 'assets/seats.json').then((r) => r.json()),
  ]);
  nets = setupArena(scene, renderer, arena, seats).nets;

  const ball = ballGltf.scene.children[0];
  ball.castShadow = true;
  ball.material.envMapIntensity = 0.9;
  ball.material.normalScale.set(0.8, 0.8);
  scene.add(ball);

  player = new Player(playerGltf.scene, ball);
  player.pos.set(HOME.x, 0, HOME.z);
  scene.add(player.group);

  // the visiting defender waits out of sight until a one-on-one starts
  defender = new Defender(defGltf.scene);
  defender.reset(6, 0, -Math.PI / 2);
  defender.update(1 / 60, player, false);
  defender.group.visible = false;
  scene.add(defender.group);
  versus = new Versus(player, defender);

  blobPlayer = makeBlob(1.5);
  blobDef = makeBlob(1.5);
  blobDef.visible = false;
  blobBall = makeBlob(0.5);
  scene.add(blobPlayer, blobDef, blobBall);

  // settle the pose, then bake reflections of the empty gym
  for (let i = 0; i < 30; i++) player.update(1 / 60, { x: 0, z: 0 }, false);
  bakeEnvironment(scene, renderer, [player.group, defender.group, ball, blobPlayer, blobDef, blobBall]);
  defender.group.visible = true;
  renderer.compile(scene, gameCam.camera);
  defender.group.visible = false;
  gameCam.update(0, player);
  renderer.compile(scene, gameCam.camera);
  ready = true;
  mode = 'menu';
  menu.show('main');
}

// ---------------------------------------------------------------- menu ---
const settings = { sound: 'on', camera: 'broadcast', hints: 'fade', level: 'normal' };
const OPTIONS = {
  sound: { on: 'On', off: 'Off' },
  camera: Object.fromEntries(Object.entries(CAMERAS).map(([k, c]) => [k, c.label])),
  hints: { fade: 'Fade out', always: 'Always on', off: 'Off' },
  level: { easy: 'Walk-on', normal: 'Starter', hard: 'Star' },
};
let hintTimer = 0;
/** Put the control hints back on screen, the way the settings say. */
function showHints(seconds = 9) {
  const el = $('keys');
  clearTimeout(hintTimer);
  el.classList.toggle('off', settings.hints === 'off');
  el.classList.remove('dim');
  if (settings.hints === 'fade') hintTimer = setTimeout(() => el.classList.add('dim'), seconds * 1000);
}
function applySetting(name) {
  if (name === 'sound') audio.setMuted(settings.sound === 'off');
  else if (name === 'camera') {
    gameCam.setMode(settings.camera);
    $('camName').textContent = gameCam.def.label;
    if (mode === 'pause') { gameCam.snap = true; gameCam.update(0, player); }     // show it behind the pause menu
  } else if (name === 'hints') showHints();
  else if (name === 'level') setLevel(settings.level);
}
/** Which device is in the player's hands: swaps every key hint on the page. */
function setDevice(pad) {
  input.usedGamepad = pad;
  if (pad === padHints) return;
  padHints = pad;
  document.body.classList.toggle('pad', pad);
  if (mode === 'play') showHints(14);
}

const menu = new Menu($('menu'), {
  label: (name) => OPTIONS[name][settings[name]],
  opt(name, dir) {
    const keys = Object.keys(OPTIONS[name]);
    settings[name] = keys[(keys.indexOf(settings[name]) + dir + keys.length) % keys.length];
    applySetting(name);
  },
  act(name) {
    if (name === 'play') play('shoot');
    else if (name === 'to11' || name === 'free') play(name);
    else if (name === 'again') { mode = 'menu'; play(game); }
    else if (name === 'versus') menu.show(name, true);
    else if (name === 'resume') play();
    else if (name === 'pause') pause();
    else if (name === 'quit') quit();
    else if (name === 'controls' || name === 'settings') menu.show(name, true);
  },
  device: (kind) => setDevice(kind === 'pad'),
});
const syncMenu = () => {
  document.body.classList.toggle('menu-open', menu.open);
  $('menu').classList.toggle('paused', mode === 'pause' || mode === 'final');
};

/**
 * Onto the floor. kind 'shoot' (shootaround), 'to11' or 'free' (one on one) starts that from
 * the main menu; no kind comes back from a pause.
 */
function play(kind) {
  if (!ready || mode === 'play' || mode === 'final') return;
  audio.start();
  const fresh = mode === 'menu';
  if (fresh) {
    game = kind || 'shoot';
    if (game === 'shoot') versus.end(); else versus.start(game);
    setScore();
    callEl.classList.remove('on');
  }
  mode = 'play';
  menu.close();
  syncMenu();
  shootArmed = false;               // the button that chose this must be let go before it can shoot
  if (fresh) { gameCam.snap = true; showHints(); }
  last = performance.now();
  canvas.focus();
}
function pause() {
  if (mode !== 'play') return;
  mode = 'pause';
  for (const id of ['id', 'sprintId', 'shootId']) if (touch[id] !== null) endTouch({ pointerId: touch[id] });
  menu.show('pause');
  syncMenu();
}
function quit() {
  versus.end();
  game = 'shoot';
  setScore();
  callEl.classList.remove('on');
  wipeEl.style.opacity = 0;
  player.reset(HOME.x, HOME.z);
  postKey = false;
  meter.shot = null;
  meterEl.classList.remove('on');
  mode = 'menu';
  menu.show('main');
  syncMenu();
}

// ----------------------------------------------------------- one on one ---
const scoreEl = $('score'), callEl = $('call'), wipeEl = $('wipe');
let game = 'shoot';             // 'shoot' | 'to11' | 'free'
let callTimer = 0;
const MODE_NAME = { shoot: 'shootaround', to11: '1 v 1 \u00b7 game to 11', free: '1 v 1 \u00b7 unlimited' };
/** Repaint the scoreboard. */
function setScore() {
  const on = game !== 'shoot', st = versus.stats;
  scoreEl.hidden = !on;
  $('modeName').textContent = MODE_NAME[game];
  if (!on) return;
  $('scPts').textContent = st.pts;
  $('scStops').textContent = st.stops;
  $('scMid').textContent = game === 'to11' ? 'To 11' : `Poss ${st.poss}`;
}
/** A word in the middle of the screen: +2, STEAL, BLOCKED. */
function call(text, tone) {
  callEl.textContent = text;
  callEl.className = `call on ${tone || ''}`;
  clearTimeout(callTimer);
  callTimer = setTimeout(() => callEl.classList.remove('on'), 1300);
}
function gameOver() {
  const st = versus.stats;
  const pct = st.fga ? Math.round(100 * st.fgm / st.fga) : 0;
  $('finalLine').textContent = `${st.pts} points in ${st.poss} possessions`;
  $('finalStats').textContent = `${st.fgm} of ${st.fga} shooting (${pct}%) \u00b7 ${st.twos} from deep \u00b7 ${st.stops} stops: ${st.dreb} rebounds, ${st.steals} steals, ${st.blocks} blocks`;
  mode = 'final';
  versus.wipe = 0;
  wipeEl.style.opacity = 0;
  callEl.classList.remove('on');
  meter.shot = null;
  meterEl.classList.remove('on');
  for (const id of ['id', 'sprintId', 'shootId']) if (touch[id] !== null) endTouch({ pointerId: touch[id] });
  menu.show('final');
  syncMenu();
}

window.addEventListener('keydown', (e) => {
  audio.resume();
  if (menu.open) {
    if (menu.key(e)) e.preventDefault();
  } else if (mode === 'play' && !e.repeat && (e.code === 'Escape' || e.code === 'KeyP')) pause();
});
window.addEventListener('pointerdown', () => audio.resume());
$('menuBtn').addEventListener('click', pause);
// leaving the tab mid-play pauses the game
document.addEventListener('visibilitychange', () => { if (document.hidden && !TEST) pause(); });

// --------------------------------------------------------------- touch ---
const stickEl = $('stick'), turboEl = $('turbo'), shootEl = $('shootBtn'), postEl = $('postBtn');
const touch = { id: null, ox: 0, oy: 0, x: 0, y: 0, sprintId: null, shootId: null };
const over = (el, e, pad = 16) => {
  const r = el.getBoundingClientRect();
  return e.clientX > r.left - pad && e.clientX < r.right + pad && e.clientY > r.top - pad && e.clientY < r.bottom + pad;
};
window.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  document.body.classList.add('touch');
  if (mode !== 'play' || e.target.closest('#menuBtn')) return;
  if (over(postEl, e, 8)) postKey = !postKey;
  else if (over(shootEl, e)) {
    touch.shootId = e.pointerId;
    shootEl.classList.add('on');
  } else if (over(turboEl, e)) {
    touch.sprintId = e.pointerId;
    turboEl.classList.add('on');
  } else if (touch.id === null) {
    touch.id = e.pointerId; touch.ox = e.clientX; touch.oy = e.clientY; touch.x = touch.y = 0;
    stickEl.style.display = 'block';
    stickEl.style.left = `${e.clientX}px`; stickEl.style.top = `${e.clientY}px`;
    stickEl.firstElementChild.style.transform = '';
  }
});
window.addEventListener('pointermove', (e) => {
  if (e.pointerId !== touch.id) return;
  let dx = (e.clientX - touch.ox) / 54, dy = (e.clientY - touch.oy) / 54;
  const m = Math.hypot(dx, dy);
  if (m > 1) { dx /= m; dy /= m; }
  touch.x = dx; touch.y = -dy;
  stickEl.firstElementChild.style.transform = `translate(${dx * 34}px, ${dy * 34}px)`;
});
const endTouch = (e) => {
  if (e.pointerId === touch.id) { touch.id = null; touch.x = touch.y = 0; stickEl.style.display = 'none'; }
  if (e.pointerId === touch.sprintId) { touch.sprintId = null; turboEl.classList.remove('on'); }
  if (e.pointerId === touch.shootId) { touch.shootId = null; shootEl.classList.remove('on'); }
};
window.addEventListener('pointerup', endTouch);
window.addEventListener('pointercancel', endTouch);

// --------------------------------------------------------- shot meter ---
const meterEl = $('meter'), meterTrack = $('meterTrack'), meterFill = $('meterFill'), meterTick = $('meterTick'), meterLabel = $('meterLabel');
const meter = { shot: null, judged: false, hold: 0, green: 0 };
const _mp = new THREE.Vector3(), _mr = new THREE.Vector3();
const ZONE = { good: 'var(--good)', mid: 'var(--mid)', bad: 'var(--bad)' };

function updateMeter(dt) {
  const sh = player.shot || (player.lay && !player.lay.dunk ? player.lay : null);      // a dunk needs no timing
  const fresh = sh && sh !== meter.shot;
  if (fresh || (sh && Math.abs(sh.win.green - meter.green) > 0.0008)) {
    // paint the release windows for this distance; a hand in the face squeezes the green as it arrives
    meter.shot = sh;
    meter.green = sh.win.green;
    const T = sh.auto - sh.t0, c = (sh.ideal - sh.t0) / T, g = sh.win.green / T, y = sh.win.yellow / T;
    const pc = (v) => `${(clamp(v, 0, 1) * 100).toFixed(1)}%`;
    meterTrack.style.background = `linear-gradient(to top, ${ZONE.bad} ${pc(c - y)}, ${ZONE.mid} ${pc(c - y)} ${pc(c - g)}, ${ZONE.good} ${pc(c - g)} ${pc(c + g)}, ${ZONE.mid} ${pc(c + g)} ${pc(c + y)}, ${ZONE.bad} ${pc(c + y)})`;
  }
  if (fresh) {
    meter.judged = false;
    // in 1 v 1 it rides on the side of the shooter the defender is not on
    _mr.setFromMatrixColumn(gameCam.camera.matrixWorld, 0);
    const dfx = defender.pos.x - player.pos.x, dfz = defender.pos.z - player.pos.z;
    meter.side = game !== 'shoot' && Math.hypot(dfx, dfz) < 3 && dfx * _mr.x + dfz * _mr.z > 0 ? -1 : 1;
    meterEl.className = meter.side < 0 ? 'meter on flip' : 'meter on';
    meterLabel.textContent = '';
  }
  const m = meter.shot;
  if (!m) return;
  const f = saturate(((m.up === null ? m.t : m.up) - m.t0) / (m.auto - m.t0));
  meterTick.style.bottom = `${f * 100}%`;
  meterFill.style.bottom = `${f * 100}%`;
  if (m.judge && !meter.judged) {
    meter.judged = true;
    meter.hold = 1.35;
    const z = m.judge.zone, early = m.err < 0;
    meterEl.classList.add(z);
    meterLabel.textContent = z === 'green' ? 'PERFECT'
      : z === 'yellow' ? (early ? 'SLIGHTLY EARLY' : 'SLIGHTLY LATE')
        : (m.judge.sev > 0.6 ? 'VERY ' : '') + (early ? 'EARLY' : 'LATE');
    if (versus.active) {
      const c = m.judge.contest || 0, note = document.createElement('small');
      note.textContent = c > 0.62 ? 'Smothered' : c > 0.3 ? 'Contested' : 'Open';
      meterLabel.appendChild(note);
    }
  }
  if (meter.judged) {
    meter.hold -= dt;
    if (meter.hold <= 0) { meterEl.classList.remove('on'); meter.shot = null; return; }
  }
  // ride beside the shooter's shoulder on screen
  const cam = gameCam.camera;
  _mr.setFromMatrixColumn(cam.matrixWorld, 0);
  _mp.set(player.pos.x, 1.3 + player.jumpY * 0.6, player.pos.z).addScaledVector(_mr, 0.62 * (meter.side || 1)).project(cam);
  meterEl.style.transform = `translate(${((_mp.x + 1) / 2 * window.innerWidth).toFixed(1)}px, ${((1 - _mp.y) / 2 * window.innerHeight).toFixed(1)}px)`;
}

// ----------------------------------------------------------------- loop ---
const wish = { x: 0, z: 0 };
let last = performance.now();
let shootArmed = false;
let postKey = false;            // keyboard / touch post-up is a toggle; the gamepad's is a hold
let padHints = false;

/** A right-stick flick (screen right / up) seen from the player: his left+, his forward+. */
function flick(fx, fy, mod) {
  const wx = gameCam.right.x * fx + gameCam.forward.x * fy;
  const wz = gameCam.right.z * fx + gameCam.forward.z * fy;
  const sh = Math.sin(player.heading), ch = Math.cos(player.heading);
  player.stick(wx * ch - wz * sh, wx * sh + wz * ch, mod);
}

const ballVel = { x: 0, y: 0, z: 0 };
let ended = false;              // the game just ended: show the final screen after this frame
function step(dt, mx, my, sprint, shoot, post = false) {
  wish.x = gameCam.right.x * mx + gameCam.forward.x * my;
  wish.z = gameCam.right.z * mx + gameCam.forward.z * my;
  player.update(dt, wish, sprint, shoot, post);
  for (const ev of player.events) {
    switch (ev.type) {
      case 'bounce': audio.bounce(ev.strength); break;
      case 'step': audio.step(ev.strength); break;
      case 'squeak': audio.squeak(ev.strength); break;
      case 'hop': audio.squeak(ev.strength); break;
      case 'dunk': audio.rim(1); audio.board(0.7); break;
      case 'grab': audio.rim(0.5); break;
      case 'rim': audio.rim(ev.strength); break;
      case 'board': audio.board(ev.strength); break;
      case 'pad': audio.pad(ev.strength); break;
      case 'score': audio.swish(ev.clean ? 1 : 0.55); break;
      default: break;
    }
  }
  if (versus.active) {
    versus.update(dt);
    for (const ev of versus.events) {
      if (ev.type === 'call') call(ev.text, ev.tone);
      else if (ev.type === 'sound') {
        if (ev.name === 'step') audio.step(ev.strength * 0.7);
        else if (ev.name === 'squeak') audio.squeak(ev.strength);
        else if (ev.name === 'slap') audio.pad(ev.strength);
        else if (ev.name === 'bump') audio.pad(ev.strength * 0.5);
      } else if (ev.type === 'check') { gameCam.snap = true; postKey = false; shootArmed = false; meter.shot = null; meterEl.classList.remove('on'); }
      else if (ev.type === 'over') ended = true;
    }
    if (versus.events.length) setScore();
    wipeEl.style.opacity = versus.wipe.toFixed(3);
    blobDef.position.set(defender.pos.x, 0.006, defender.pos.z);
    const ds = 1 + defender.jumpY * 0.5;
    blobDef.scale.set(ds, ds, 1);
    blobDef.material.opacity = clamp(1 - defender.jumpY * 0.9, 0.4, 1);
  }
  blobDef.visible = versus.active;
  const loose = player.mode === 'free' && !(player.free && player.free.away);
  if (loose) { ballVel.x = player.ballVel.x; ballVel.y = player.ballVel.y; ballVel.z = player.ballVel.z; }
  for (const net of nets) net.update(dt, loose ? player.ballPos : null, ballVel);
  blobPlayer.position.set(player.pos.x, 0.006, player.pos.z);
  const ps = 1 + player.jumpY * 0.5;
  blobPlayer.scale.set(ps, ps, 1);
  blobPlayer.material.opacity = clamp(1 - player.jumpY * 0.9, 0.4, 1);
  const bh = player.ballPos.y - BALL_R;
  blobBall.position.set(player.ballPos.x, 0.007, player.ballPos.z);
  const s = 1 + bh * 1.4;
  blobBall.scale.set(s, s, 1);
  blobBall.material.opacity = clamp(1 - bh * 0.75, 0.15, 1);
  if (mode !== 'menu') gameCam.update(dt, player, Math.hypot(mx, my));
}

// the main menu's camera: a slow walk around the player, who sits right of the menu column
const attract = { a: 0.9, right: new THREE.Vector3(), look: new THREE.Vector3() };
const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function attractCam(dt) {
  const cam = gameCam.camera, R = 7.6, fov = 32;
  if (!calm) attract.a += dt * 0.07;
  const c = Math.cos(attract.a), sn = Math.sin(attract.a);
  if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
  cam.position.set(player.pos.x + c * R, 1.85, player.pos.z + sn * R);
  // looking past his shoulder pushes him toward the right of a wide screen
  const shift = cam.aspect > 1.15 ? R * Math.tan(fov * Math.PI / 360) * cam.aspect * 0.4 : 0;
  attract.right.set(sn, 0, -c);
  attract.look.set(player.pos.x, 1.2, player.pos.z).addScaledVector(attract.right, -shift);
  cam.lookAt(attract.look);
}

/** One frame of input and simulation. */
function tick(dt) {
  input.update(dt);
  const playing = mode === 'play';
  if (playing) {
    if (input.hit('KeyC')) { gameCam.cycle(); settings.camera = gameCam.mode; $('camName').textContent = gameCam.def.label; }
    if (input.hit('KeyM')) { settings.sound = settings.sound === 'on' ? 'off' : 'on'; applySetting('sound'); }
    if (input.hit('KeyH')) $('keys').classList.toggle('dim');
    if (input.flick) flick(input.flick.x, input.flick.y, input.mod);
    if (input.hit('KeyJ')) player.move('cross');
    if (input.hit('KeyK')) player.move('legs');
    if (input.hit('KeyL')) player.move('back');
    if (input.hit('KeyQ')) player.hopMove('side', 1);
    if (input.hit('KeyE')) player.hopMove('side', -1);
    if (input.hit('KeyX')) player.hopMove('back');
    if (input.hit('KeyF')) postKey = !postKey;
    // show the hints for whatever is in the player's hands
    if (input.usedGamepad !== padHints) setDevice(input.usedGamepad);
  }
  let mx = input.move.x, my = input.move.y, sprint = input.sprint, shoot = input.shoot && shootArmed;
  if (touch.id !== null) { mx = touch.x; my = touch.y; }
  if (touch.sprintId !== null) sprint = true;
  if (touch.shootId !== null) shoot = true;
  let post = postKey || input.post;
  if (!playing) { mx = my = 0; sprint = false; shoot = false; post = false; }
  // the key that opens the gym must be let go before it can shoot
  if (playing && !input.shoot) shootArmed = true;
  const n = dt > 1 / 45 ? 2 : 1;
  for (let i = 0; i < n; i++) step(dt / n, mx, my, sprint, shoot, post);
  // the toggle lets go by itself once he is no longer posting: a shot went up, or he left the block
  if (postKey && !player.posting && !player.hop) postKey = false;
  postEl.classList.toggle('on', player.posting);
  if (mode === 'menu') attractCam(dt);
  updateMeter(dt);
  input.endFrame();
  if (ended) { ended = false; gameOver(); }
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!ready) return;
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  menu.update();
  // a paused game holds still: only the menu listens
  if (mode === 'pause' || mode === 'final') { input.update(dt); input.endFrame(); } else tick(dt);
  renderer.render(scene, gameCam.camera);
}

boot().then(() => {
  if (TEST) {
    // deterministic stepping hooks for automated checks
    if (!TEST_MENU) { mode = 'play'; menu.close(); gameCam.snap = true; }
    window.__game = {
      player, defender, versus, gameCam, scene, renderer, THREE, nets, flick, MOVE, HOP, tick, input, menu, settings, audio,
      get mode() { return mode; },
      get game() { return game; },
      start(kind) { mode = 'menu'; play(kind); },
      setLevel, DEF,
      advance(seconds, mx = 0, my = 0, sprint = false, shoot = false, hz = 120, post = false) {
        const n = Math.round(seconds * hz);
        for (let i = 0; i < n; i++) step(1 / hz, mx, my, sprint, shoot, post);
        updateMeter(seconds);
        if (ended) { ended = false; gameOver(); }
        renderer.render(scene, gameCam.camera);
      },
      sim(seconds, mx = 0, my = 0, sprint = false, shoot = false, hz = 120, post = false) {
        const n = Math.max(1, Math.round(seconds * hz));
        for (let i = 0; i < n; i++) step(1 / hz, mx, my, sprint, shoot, post);
      },
      render() { renderer.render(scene, gameCam.camera); },
      view(pos, look, fov = 35) {
        const c = gameCam.camera;
        c.fov = fov; c.updateProjectionMatrix();
        c.position.set(...pos); c.lookAt(...look);
        renderer.render(scene, c);
      },
    };
  }
  syncMenu();
  if (!TEST || TEST_MENU) requestAnimationFrame((t) => { last = t; frame(t); });
}).catch((err) => {
  console.error(err);
  $('status').textContent = 'The gym failed to load. Reload the page to try again.';
});
