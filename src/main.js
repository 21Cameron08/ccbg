import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Input } from './input.js';
import { Player } from './player.js';
import { GameCamera } from './camera.js';
import { GameAudio } from './audio.js';
import { setupArena, bakeEnvironment, makeBlob } from './arena.js';
import { BALL_R } from './dribble.js';
import { clamp } from './util.js';

const params = new URLSearchParams(location.search);
const TEST = params.has('test');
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
const files = { arena: 'assets/arena.glb', player: 'assets/player.glb', ball: 'assets/ball.glb' };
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

let player, blobPlayer, blobBall, ready = false, started = false;

async function boot() {
  try {
    const remap = await fetch(base + 'assets/models.json').then((r) => (r.ok ? r.json() : {}));
    Object.assign(files, remap);
  } catch (e) { /* no remap: use the defaults */ }
  const [arena, playerGltf, ballGltf, seats] = await Promise.all([
    load('arena'), load('player'), load('ball'),
    fetch(base + 'assets/seats.json').then((r) => r.json()),
  ]);
  setupArena(scene, renderer, arena, seats);

  const ball = ballGltf.scene.children[0];
  ball.castShadow = true;
  ball.material.envMapIntensity = 0.9;
  ball.material.normalScale.set(0.8, 0.8);
  scene.add(ball);

  player = new Player(playerGltf.scene, ball);
  player.pos.set(-2.2, 0, 1.6);
  scene.add(player.group);

  blobPlayer = makeBlob(1.5);
  blobBall = makeBlob(0.5);
  scene.add(blobPlayer, blobBall);

  // settle the pose, then bake reflections of the empty gym
  for (let i = 0; i < 30; i++) player.update(1 / 60, { x: 0, z: 0 }, false);
  bakeEnvironment(scene, renderer, [player.group, ball, blobPlayer, blobBall]);
  gameCam.update(0, player);
  renderer.compile(scene, gameCam.camera);
  ready = true;
  $('status').textContent = 'Movement and dribbling build';
  $('bar').style.visibility = 'hidden';
  $('go').hidden = false;
  $('gate').classList.add('live');
  $('go').focus();
}

function start() {
  if (started || !ready) return;
  started = true;
  audio.start();
  $('gate').classList.add('gone');
  canvas.focus();
  setTimeout(() => $('keys').classList.add('dim'), 9000);
}
$('go').addEventListener('click', start);
window.addEventListener('keydown', (e) => { if (e.code === 'Enter' || e.code === 'Space') start(); });

// --------------------------------------------------------------- touch ---
const stickEl = $('stick'), turboEl = $('turbo');
const touch = { id: null, ox: 0, oy: 0, x: 0, y: 0, sprintId: null };
window.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch' || !started) return;
  document.body.classList.add('touch');
  if (e.clientX > window.innerWidth * 0.62 && e.clientY > window.innerHeight * 0.45) {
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
};
window.addEventListener('pointerup', endTouch);
window.addEventListener('pointercancel', endTouch);

// ----------------------------------------------------------------- loop ---
const wish = { x: 0, z: 0 };
let last = performance.now();

function step(dt, mx, my, sprint) {
  const d = gameCam.def;
  wish.x = d.right.x * mx + d.forward.x * my;
  wish.z = d.right.z * mx + d.forward.z * my;
  player.update(dt, wish, sprint);
  for (const ev of player.events) {
    if (ev.type === 'bounce') audio.bounce(ev.strength);
    else if (ev.type === 'step') audio.step(ev.strength);
    else if (ev.type === 'squeak') audio.squeak(ev.strength);
  }
  blobPlayer.position.set(player.pos.x, 0.006, player.pos.z);
  const bh = player.ballPos.y - BALL_R;
  blobBall.position.set(player.ballPos.x, 0.007, player.ballPos.z);
  const s = 1 + bh * 1.4;
  blobBall.scale.set(s, s, 1);
  blobBall.material.opacity = clamp(1 - bh * 0.75, 0.15, 1);
  gameCam.update(dt, player);
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!ready) return;
  let dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  input.update(dt);
  if (started) {
    if (input.hit('KeyC')) { $('camName').textContent = gameCam.cycle(); }
    if (input.hit('KeyM')) audio.setMuted(!audio.muted);
    if (input.hit('KeyH')) $('keys').classList.toggle('dim');
  }
  let mx = input.move.x, my = input.move.y, sprint = input.sprint;
  if (touch.id !== null) { mx = touch.x; my = touch.y; }
  if (touch.sprintId !== null) sprint = true;
  if (!started) { mx = my = 0; sprint = false; }
  const n = dt > 1 / 45 ? 2 : 1;
  for (let i = 0; i < n; i++) step(dt / n, mx, my, sprint);
  input.endFrame();
  renderer.render(scene, gameCam.camera);
}

boot().then(() => {
  if (TEST) {
    // deterministic stepping hooks for automated checks
    started = true;
    $('gate').classList.add('gone');
    window.__game = {
      player, gameCam, scene, renderer, THREE,
      advance(seconds, mx = 0, my = 0, sprint = false, hz = 120) {
        const n = Math.round(seconds * hz);
        for (let i = 0; i < n; i++) step(1 / hz, mx, my, sprint);
        renderer.render(scene, gameCam.camera);
      },
      sim(seconds, mx = 0, my = 0, sprint = false, hz = 120) {
        const n = Math.max(1, Math.round(seconds * hz));
        for (let i = 0; i < n; i++) step(1 / hz, mx, my, sprint);
      },
      view(pos, look, fov = 35) {
        const c = gameCam.camera;
        c.fov = fov; c.updateProjectionMatrix();
        c.position.set(...pos); c.lookAt(...look);
        renderer.render(scene, c);
      },
    };
  } else {
    requestAnimationFrame((t) => { last = t; frame(t); });
  }
}).catch((err) => {
  console.error(err);
  $('status').textContent = 'The gym failed to load. Reload the page to try again.';
});
