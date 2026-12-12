import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Input } from './input.js';
import { Player, setObstacles } from './player.js';
import { Defender, setLevel, DEF } from './defender.js';
import { Versus } from './versus.js';
import { OffBall } from './offball.js';
import { GameCamera, CAMERAS } from './camera.js';
import { GameAudio } from './audio.js';
import { Menu } from './menu.js';
import { setupArena, makeNets, bakeEnvironment, makeBlob } from './arena.js';
import { ARENAS, arenaById } from './arenas.js';
import { LOOK_OPTIONS, DEFAULT_LOOK, LOOK_LIVE, applyLook } from './look.js';
import { setVenue } from './ballphys.js';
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
const offBall = new OffBall();           // moves whichever Orbiter does not have the ball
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
const files = {
  arena: 'assets/arena.glb', gym: 'assets/gym.glb', player: 'assets/player.glb', mate: 'assets/mate.glb', defender: 'assets/defender.glb', defender2: 'assets/defender2.glb', ball: 'assets/ball.glb',
  seats: 'assets/seats.json', gymSeats: 'assets/gym_seats.json',
};
for (const a of ARENAS) a.shots.forEach((k, i) => { files[k] = `assets/arenas/${a.id}-${i + 1}.jpg`; });
const resolveUrl = (u) => (/^(\/|https?:)/.test(u) ? u : base + u);
const progress = {};
function setProgress() {
  const vals = Object.values(progress);
  const p = vals.length ? vals.reduce((a, b) => a + b, 0) / 6 : 0;        // six models open the game
  $('bar').firstElementChild.style.width = `${Math.round(p * 100)}%`;
}
const loader = new GLTFLoader();
const load = (key) => new Promise((resolve, reject) => {
  loader.load(resolveUrl(files[key]), resolve, (e) => {
    if (e.total) { progress[key] = e.loaded / e.total; setProgress(); }
  }, reject);
});

// `player` is whoever the controls drive: they follow the ball between `you` (My Player) and `mate`
let player, you, mate, defender, defender2, defenders = [], versus, ball, blobPlayer, blobMate, blobDef, blobDef2, blobBall, nets = [], ready = false;
// 'boot' while loading, 'menu' on the main menu (the gym idles behind it), 'play', 'pause'
let mode = 'boot';
const HOME = { x: -2.2, z: 1.6 };
const MATE_SPOT = { x: -8.0, z: -4.4 };         // the far wing, where the teammate waits for the ball

async function boot() {
  try {
    const remap = await fetch(base + 'assets/models.json').then((r) => (r.ok ? r.json() : {}));
    Object.assign(files, remap);
  } catch (e) { /* no remap: use the defaults */ }
  if (!ARENAS.some((a) => a.id === settings.arena)) settings.arena = ARENAS[0].id;
  const [playerGltf, defGltf, ballGltf, mateGltf, def2Gltf] = await Promise.all([
    load('player'), load('defender'), load('ball'), load('mate'), load('defender2'), fetchArena(settings.arena),
  ]);

  ball = ballGltf.scene.children[0];
  ball.castShadow = true;
  ball.material.envMapIntensity = 0.9;
  ball.material.normalScale.set(0.8, 0.8);
  scene.add(ball);

  player = you = new Player(playerGltf.scene, ball);
  player.pos.set(HOME.x, 0, HOME.z);
  scene.add(player.group);

  // the second Orbiter comes out for a shootaround
  mate = new Player(mateGltf.scene, ball);
  mate.reset(MATE_SPOT.x, MATE_SPOT.z, Math.PI / 2, true);
  scene.add(mate.group);

  // the visiting defenders wait out of sight until a game starts
  defender = new Defender(defGltf.scene);
  defender2 = new Defender(def2Gltf.scene);
  defenders = [defender, defender2];
  defenders.forEach((d, i) => {
    d.reset(6, i * 2, -Math.PI / 2);
    d.update(1 / 60, player, false);
    d.group.visible = false;
    scene.add(d.group);
  });
  versus = new Versus([you, mate], defenders);

  blobPlayer = makeBlob(1.5);
  blobMate = makeBlob(1.5);
  blobDef = makeBlob(1.5);
  blobDef2 = makeBlob(1.5);
  blobDef.visible = blobDef2.visible = false;
  blobBall = makeBlob(0.5);
  scene.add(blobPlayer, blobMate, blobDef, blobDef2, blobBall);

  // settle the pose, then open the building
  dress();
  for (let i = 0; i < 30; i++) player.update(1 / 60, { x: 0, z: 0 }, false);
  await useArena(settings.arena);
  for (const d of defenders) d.group.visible = true;
  renderer.compile(scene, gameCam.camera);
  for (const d of defenders) d.group.visible = false;
  setTeam(false);
  gameCam.update(0, player);
  renderer.compile(scene, gameCam.camera);
  ready = true;
  mode = 'menu';
  menu.show('main');
}

// -------------------------------------------------------------- arenas ---
const settings = { sound: 'on', camera: 'broadcast', hints: 'fade', level: 'normal', arena: params.get('arena') || ARENAS[0].id, ...DEFAULT_LOOK };
const venues = {};              // id -> the built set, once it has been opened
const pending = {};             // id -> its files on the way
/** Start (or join) the download of a building's model and seat map. */
function fetchArena(id) {
  const a = arenaById(id);
  if (!pending[id]) {
    pending[id] = Promise.all([load(a.model), fetch(resolveUrl(files[a.seats])).then((r) => r.json())])
      .catch((e) => { delete pending[id]; throw e; });
  }
  return pending[id];
}
/** Move the game into a building: its set, lights, reflections, cameras, walls and sound. */
async function useArena(id) {
  const a = arenaById(id);
  const [gltf, seats] = await fetchArena(a.id);
  if (!venues[a.id]) venues[a.id] = setupArena(scene, renderer, gltf, seats, a.look);
  const v = venues[a.id];
  for (const [k, o] of Object.entries(venues)) {
    o.group.visible = k === a.id;
    // only the building in use keeps its big shadow map
    if (k !== a.id && o.key.shadow.map) { o.key.shadow.map.dispose(); o.key.shadow.map = null; }
  }
  if (!nets.length) nets = makeNets(scene, v.netSource);
  if (!v.env) v.env = bakeEnvironment(scene, renderer, [you.group, mate.group, defender.group, defender2.group, ball, blobPlayer, blobMate, blobDef, blobDef2, blobBall]);
  scene.environment = v.env;
  scene.environmentIntensity = a.look.env;
  renderer.toneMappingExposure = a.look.exposure;
  gameCam.setVenue(a.cam);
  setVenue(a.hoops, a.walls);
  setObstacles(a.obstacles);
  audio.setRoom(a.room);
  settings.arena = a.id;
  for (const el of document.querySelectorAll('[data-venue]')) el.textContent = el.dataset.venue === 'full' ? `${a.name} \u00b7 ${a.place}` : a.name;
  paintArenaRows();
}

// the Arenas screen: a row per building, and a card about whichever row is lit
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const arenaList = $('arenaList'), arenaCard = $('arenaCard');
for (const a of [...ARENAS].reverse()) {
  arenaList.insertAdjacentHTML('afterbegin',
    `<div class="item arena" role="menuitem" data-act="arena" data-arena="${a.id}"><img alt="" width="96" height="54"><span class="an">${esc(a.name)}<small>${esc(a.team)}</small></span><em></em></div>`);
}
let arenaBusy = null, arenaShown = null, arenaPics = false;
function paintArenaRows() {
  for (const row of arenaList.querySelectorAll('.arena')) {
    const id = row.dataset.arena;
    row.classList.toggle('here', id === settings.arena);
    row.lastElementChild.textContent = arenaBusy === id ? 'Opening\u2026' : id === settings.arena ? 'Playing here' : 'Play here';
  }
}
/** Fill the card with one building: snapshots, the facts, and the stories. */
function showArena(id) {
  if (!arenaPics) {
    arenaPics = true;
    for (const row of arenaList.querySelectorAll('.arena')) row.firstElementChild.src = resolveUrl(files[arenaById(row.dataset.arena).shots[0]]);
  }
  if (arenaShown === id) return;
  arenaShown = id;
  const a = arenaById(id);
  const facts = [
    ['Home of', a.team], ['School', `${a.school}, est. ${a.founded}`], ['Where', a.city], ['Conference', a.conference],
    ['Opened', a.opened], ['Seats', a.capacity.toLocaleString('en-US')], ['Known as', a.aka], ['Their game', a.style],
  ];
  arenaCard.innerHTML = `<div class="shots">${a.shots.map((k) => `<img alt="" src="${esc(resolveUrl(files[k]))}">`).join('')}</div>`
    + `<h3>${esc(a.name)}<span class="sw">${a.colors.map(([n, c]) => `<i style="background:${c}" title="${esc(n)}"></i>`).join('')}${esc(a.colors.map((c) => c[0]).join(' / '))}</span></h3>`
    + `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
    + `<h4>The school</h4><p>${esc(a.lore.school)}</p><h4>The building</h4><p>${esc(a.lore.arena)}</p>`;
  arenaCard.style.borderTopColor = a.colors[0][1];
}
async function chooseArena(id) {
  if (arenaBusy || id === settings.arena) return;
  arenaBusy = id;
  paintArenaRows();
  try {
    await useArena(id);
    setTeam(false);
    renderer.compile(scene, gameCam.camera);
  } catch (e) {
    console.error(e);
  }
  arenaBusy = null;
  paintArenaRows();
}

/**
 * Everyone to their spots. on: the teammate is on the floor (a shootaround, or two on two);
 * otherwise it is just you, with the ball.
 */
function setTeam(on) {
  player = you;
  you.mate = on ? mate : null;
  mate.mate = on ? you : null;
  mate.group.visible = blobMate.visible = on;
  document.body.classList.toggle('team', on);
  you.reset(HOME.x, HOME.z);
  mate.reset(MATE_SPOT.x, MATE_SPOT.z, Math.atan2(HOME.x - MATE_SPOT.x, HOME.z - MATE_SPOT.z), true);
  offBall.reset(mate);
}

// ---------------------------------------------------------------- menu ---
const OPTIONS = {
  sound: { on: 'On', off: 'Off' },
  camera: Object.fromEntries(Object.entries(CAMERAS).map(([k, c]) => [k, c.label])),
  hints: { fade: 'Fade out', always: 'Always on', off: 'Off' },
  level: { easy: 'Walk-on', normal: 'Starter', hard: 'Star' },
  ...LOOK_OPTIONS,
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
  else if (name in LOOK_OPTIONS) dress();
}
/** Put the chosen gear on the player, and grey out color rows for pieces he is not wearing. */
function dress() {
  applyLook(you.group, settings);
  for (const [name, live] of Object.entries(LOOK_LIVE)) {
    const row = document.querySelector(`.item[data-opt="${name}"]`);
    if (row) row.classList.toggle('na', !live(settings));
  }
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
  act(name, item) {
    if (name === 'play') play('shoot');
    else if (name === 'arenas') { menu.show(name, true); fetchArena(ARENAS.find((a) => a.id !== settings.arena).id).catch(() => {}); }
    else if (name === 'arena') chooseArena(item.dataset.arena);
    else if (name === 'to11' || name === 'free' || name === 'two11' || name === 'twofree') play(name);
    else if (name === 'again') { mode = 'menu'; play(game); }
    else if (name === 'versus' || name === 'versus2') menu.show(name, true);
    else if (name === 'resume') play();
    else if (name === 'pause') pause();
    else if (name === 'quit') quit();
    else if (name === 'controls' || name === 'settings' || name === 'player') menu.show(name, true);
  },
  focus(screen, item) {
    if (screen === 'arenas') showArena(item.dataset.arena || arenaShown || settings.arena);
    attract.part = screen === 'player' ? item.dataset.part || 'body' : null;
  },
  device: (kind) => setDevice(kind === 'pad'),
});
const syncMenu = () => {
  document.body.classList.toggle('menu-open', menu.open);
  $('menu').classList.toggle('paused', mode === 'pause' || mode === 'final');
};

/**
 * Onto the floor. kind 'shoot' (shootaround), 'to11' or 'free' (one on one), 'two11' or
 * 'twofree' (two on two) starts that from the main menu; no kind comes back from a pause.
 */
function play(kind) {
  if (!ready || mode === 'play' || mode === 'final') return;
  audio.start();
  const fresh = mode === 'menu';
  if (fresh) {
    game = kind || 'shoot';
    const two = TWOS.has(game);
    setTeam(game === 'shoot' || two);
    if (game === 'shoot') versus.end(); else versus.start(game === 'to11' || game === 'two11' ? 'to11' : 'free', two);
    setScore();
    callEl.classList.remove('on');
  }
  mode = 'play';
  menu.close();
  syncMenu();
  shootArmed = false;               // the button that chose this must be let go before it can shoot
  passSkip = true;                  // and the same press is not a pass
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
  setTeam(false);
  postKey = false;
  meter.shot = null;
  meterEl.classList.remove('on');
  mode = 'menu';
  menu.show('main');
  syncMenu();
}

// ----------------------------------------------------------- one on one ---
const scoreEl = $('score'), callEl = $('call'), wipeEl = $('wipe');
let game = 'shoot';             // 'shoot' | 'to11' | 'free' (one on one) | 'two11' | 'twofree' (two on two)
let callTimer = 0;
const TWOS = new Set(['two11', 'twofree']);
const MODE_NAME = {
  shoot: 'shootaround', to11: '1 v 1 \u00b7 game to 11', free: '1 v 1 \u00b7 unlimited',
  two11: '2 v 2 \u00b7 game to 11', twofree: '2 v 2 \u00b7 unlimited',
};
/** Repaint the scoreboard. */
function setScore() {
  const on = game !== 'shoot', st = versus.stats;
  scoreEl.hidden = !on;
  $('modeName').textContent = MODE_NAME[game];
  if (!on) return;
  $('scPts').textContent = st.pts;
  $('scStops').textContent = st.stops;
  $('scMid').textContent = versus.kind === 'to11' ? 'To 11' : `Poss ${st.poss}`;
  $('scWho').textContent = versus.two ? 'Orbiters' : 'You';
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
  $('finalStats').textContent = `${st.fgm} of ${st.fga} shooting (${pct}%) \u00b7 ${st.twos} from deep${versus.two ? ` \u00b7 ${st.ast} assist${st.ast === 1 ? '' : 's'}` : ''} \u00b7 ${st.stops} stops: ${st.dreb} rebounds, ${st.steals} steals, ${st.blocks} blocks`;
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
const stickEl = $('stick'), turboEl = $('turbo'), shootEl = $('shootBtn'), postEl = $('postBtn'), passEl = $('passBtn'), flashEl = $('flashBtn');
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
  else if (over(flashEl, e, 6)) { flashKey = !flashKey; flashEl.classList.toggle('on', flashKey); }
  else if (player.mate && over(passEl, e, 8)) player.pass();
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
    let dfx = 0, dfz = 0, dfd = 3;
    for (const d of versus.active ? versus.D : []) {
      const x = d.pos.x - player.pos.x, z = d.pos.z - player.pos.z, l = Math.hypot(x, z);
      if (l < dfd) { dfd = l; dfx = x; dfz = z; }
    }
    meter.side = dfx * _mr.x + dfz * _mr.z > 0 ? -1 : 1;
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
let passSkip = false;
let postKey = false;            // keyboard / touch post-up is a toggle; the gamepad's is a hold
let flashKey = false;           // touch: dunks are cock-backs while this is on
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
function hear(events) {
  for (const ev of events) {
    switch (ev.type) {
      case 'bounce': audio.bounce(ev.strength); break;
      case 'step': audio.step(ev.strength); break;
      case 'squeak': audio.squeak(ev.strength); break;
      case 'hop': audio.squeak(ev.strength); break;
      case 'dunk': audio.rim(1); audio.board(ev.two || ev.cock ? 1 : 0.7); break;
      case 'grab': audio.rim(0.5); break;
      case 'rim': audio.rim(ev.strength); break;
      case 'board': audio.board(ev.strength); break;
      case 'pad': audio.pad(ev.strength); break;
      case 'score': audio.swish(ev.clean ? 1 : 0.55); break;
      case 'catch': if (ev.pass) audio.pad(0.32); break;
      default: break;
    }
  }
}
function step(dt, mx, my, sprint, shoot, post = false, flashy = false) {
  wish.x = gameCam.right.x * mx + gameCam.forward.x * my;
  wish.z = gameCam.right.z * mx + gameCam.forward.z * my;
  // whoever has the ball moves first; his teammate then sees where it went
  const other = player.mate;
  player.update(dt, wish, sprint, shoot, post, flashy);
  hear(player.events);
  if (other) {
    offBall.update(dt, other, player, versus.active ? versus.D.find((d) => d.man === other) : null);
    other.update(dt, offBall.wish, offBall.sprint);
    hear(other.events);
    // the controls follow the ball; whoever gave it up goes to work without it
    if (player.mode === 'off' && other.mode !== 'off') {
      offBall.reset(player, other.events.some((ev) => ev.type === 'catch' && ev.pass));
      player = other; postKey = false;
      player.dest = null;
    }
    // two bodies, two spots on the floor: the one without the ball gives way
    const off = player.mate, sx = off.pos.x - player.pos.x, sz = off.pos.z - player.pos.z, sd = Math.hypot(sx, sz);
    if (sd < 0.62 && sd > 1e-3 && !off.airborne && !player.airborne) {
      off.pos.x += sx / sd * (0.62 - sd); off.pos.z += sz / sd * (0.62 - sd);
    }
    blobMate.position.set(mate.pos.x, 0.006, mate.pos.z);
    const ms = 1 + mate.jumpY * 0.5;
    blobMate.scale.set(ms, ms, 1);
    blobMate.material.opacity = clamp(1 - mate.jumpY * 0.9, 0.4, 1);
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
      } else if (ev.type === 'check') {
        // the ball goes back to My Player at the top
        if (player !== you) { player = you; offBall.reset(mate); }
        gameCam.snap = true; postKey = false; shootArmed = false; meter.shot = null; meterEl.classList.remove('on');
      } else if (ev.type === 'over') ended = true;
    }
    if (versus.events.length) setScore();
    wipeEl.style.opacity = versus.wipe.toFixed(3);
    for (const [d, blob] of [[defender, blobDef], [defender2, blobDef2]]) {
      blob.position.set(d.pos.x, 0.006, d.pos.z);
      const ds = 1 + d.jumpY * 0.5;
      blob.scale.set(ds, ds, 1);
      blob.material.opacity = clamp(1 - d.jumpY * 0.9, 0.4, 1);
    }
  }
  blobDef.visible = versus.active;
  blobDef2.visible = versus.active && versus.two;
  const loose = player.mode === 'free' && !(player.free && player.free.away);
  if (loose) { ballVel.x = player.ballVel.x; ballVel.y = player.ballVel.y; ballVel.z = player.ballVel.z; }
  for (const net of nets) net.update(dt, loose ? player.ballPos : null, ballVel);
  blobPlayer.position.set(you.pos.x, 0.006, you.pos.z);
  const ps = 1 + you.jumpY * 0.5;
  blobPlayer.scale.set(ps, ps, 1);
  blobPlayer.material.opacity = clamp(1 - you.jumpY * 0.9, 0.4, 1);
  const bh = player.ballPos.y - BALL_R;
  blobBall.position.set(player.ballPos.x, 0.007, player.ballPos.z);
  const s = 1 + bh * 1.4;
  blobBall.scale.set(s, s, 1);
  blobBall.material.opacity = clamp(1 - bh * 0.75, 0.15, 1);
  if (mode !== 'menu') gameCam.update(dt, player, Math.hypot(mx, my));
}

// the main menu's camera: a slow walk around the player, who sits right of the menu column.
// On the My Player screen it comes in close on whatever the lit row dresses.
const SHOTS = {
  menu: { R: 7.6, h: 1.85, y: 1.2 },
  body: { R: 4.6, h: 1.3, y: 1.0 },
  arm: { R: 3.3, h: 1.45, y: 1.22 },
  leg: { R: 3.3, h: 0.8, y: 0.55 },
  feet: { R: 2.2, h: 0.5, y: 0.16 },
  head: { R: 2.2, h: 1.75, y: 1.66 },
};
const attract = { a: 0.9, R: 7.6, h: 1.85, y: 1.2, t: 0, part: null, right: new THREE.Vector3(), look: new THREE.Vector3() };
const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function attractCam(dt) {
  const cam = gameCam.camera, fov = 32;
  const shot = SHOTS[attract.part] || SHOTS.menu;
  const k = 1 - Math.exp(-4.5 * dt);
  attract.R += (shot.R - attract.R) * k;
  attract.h += (shot.h - attract.h) * k;
  attract.y += (shot.y - attract.y) * k;
  if (attract.part) {
    // dressing him: stay in front and sway from one side to the other, so every piece comes into view
    attract.t += dt;
    const front = Math.PI / 2 - player.heading + (calm ? 0.45 : 0.85 * Math.sin(attract.t * 0.55));
    let d = (front - attract.a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2; else if (d < -Math.PI) d += Math.PI * 2;
    attract.a += d * (1 - Math.exp(-3.5 * dt));
  } else if (!calm) attract.a += dt * 0.07;
  const R = attract.R, c = Math.cos(attract.a), sn = Math.sin(attract.a);
  if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
  cam.position.set(player.pos.x + c * R, attract.h, player.pos.z + sn * R);
  // looking past his shoulder pushes him toward the right of a wide screen
  const shift = cam.aspect > 1.15 ? R * Math.tan(fov * Math.PI / 360) * cam.aspect * 0.4 : 0;
  attract.right.set(sn, 0, -c);
  attract.look.set(player.pos.x, attract.y, player.pos.z).addScaledVector(attract.right, -shift);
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
    if (input.hit('KeyI') && !passSkip) player.pass();
    passSkip = false;
    // show the hints for whatever is in the player's hands
    if (input.usedGamepad !== padHints) setDevice(input.usedGamepad);
  }
  let mx = input.move.x, my = input.move.y, sprint = input.sprint, shoot = input.shoot && shootArmed;
  if (touch.id !== null) { mx = touch.x; my = touch.y; }
  if (touch.sprintId !== null) sprint = true;
  if (touch.shootId !== null) shoot = true;
  let post = postKey || input.post;
  // LT / G held (or the touch toggle): a dunk becomes a cock-back
  const flashy = playing && (input.mod || input.keys.has('KeyG') || flashKey);
  if (!playing) { mx = my = 0; sprint = false; shoot = false; post = false; }
  // the key that opens the gym must be let go before it can shoot
  if (playing && !input.shoot) shootArmed = true;
  const n = dt > 1 / 45 ? 2 : 1;
  for (let i = 0; i < n; i++) step(dt / n, mx, my, sprint, shoot, post, flashy);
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
get player() { return player; }, you, mate, setTeam, offBall, defender, defender2, defenders, versus, gameCam, scene, renderer, THREE, get nets() { return nets; }, ball, flick, MOVE, HOP, tick, input, menu, settings, audio,
      get mode() { return mode; },
      get game() { return game; },
      start(kind) { mode = 'menu'; play(kind); },
      setLevel, DEF, useArena, ARENAS, venues, attract, dress,
      advance(seconds, mx = 0, my = 0, sprint = false, shoot = false, hz = 120, post = false, flashy = false) {
        const n = Math.round(seconds * hz);
        for (let i = 0; i < n; i++) step(1 / hz, mx, my, sprint, shoot, post, flashy);
        updateMeter(seconds);
        if (ended) { ended = false; gameOver(); }
        renderer.render(scene, gameCam.camera);
      },
      sim(seconds, mx = 0, my = 0, sprint = false, shoot = false, hz = 120, post = false, flashy = false) {
        const n = Math.max(1, Math.round(seconds * hz));
        for (let i = 0; i < n; i++) step(1 / hz, mx, my, sprint, shoot, post, flashy);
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
