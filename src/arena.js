import * as THREE from 'three';
import { Net } from './net.js';
import { HOOPS } from './ballphys.js';

/**
 * Turn an exported arena scene into a lit, game-ready set. Everything that belongs to the
 * building (shell, seats, its lights) hangs off one group, so a building can be swapped out whole.
 * look: the arena's lighting and colours (see arenas.js).
 */
export function setupArena(scene, renderer, arena, seats, look) {
  const group = new THREE.Group();
  group.name = 'Arena';
  scene.add(group);
  const root = arena.scene;
  group.add(root);
  const SEAT_COLORS = look.seatColors.map((c) => new THREE.Color(c));
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  let seatProto = null;
  const nets = [];

  root.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      for (const key of ['map', 'emissiveMap']) {
        if (m[key]) m[key].anisotropy = maxAniso;
      }
      if (m.name === 'CourtWood') {
        m.roughness = look.court[0];
        m.metalness = 0.0;
        m.envMapIntensity = look.court[1];
      }
      if (m.name === 'BackboardGlass' || m.name === 'Net') {
        m.transparent = true;
        m.depthWrite = false;
        m.side = THREE.DoubleSide;
      }
      if (m.name === 'Net') m.alphaTest = 0.35, m.transparent = false, m.depthWrite = true;
    }
    const n = o.name;
    if (n.startsWith('Court')) o.receiveShadow = true;
    if (n.startsWith('Hoops')) { o.castShadow = true; o.receiveShadow = true; }
    if (n.startsWith('ArenaShell')) o.receiveShadow = false;
    if (n.startsWith('SeatProto')) seatProto = o;
    if (n.startsWith('Net_')) nets.push(o);
  });

  // instanced seating
  if (seatProto && seats) {
    const { stride, count, data } = seats;
    seatProto.parent.remove(seatProto);
    const mat = seatProto.material.clone();
    mat.roughness = 0.62;
    const mesh = new THREE.InstancedMesh(seatProto.geometry, mat, count);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1, 1, 1);
    const up = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const k = i * stride;
      p.set(data[k], data[k + 1], data[k + 2]);
      q.setFromAxisAngle(up, data[k + 3]);
      m4.compose(p, q, s);
      mesh.setMatrixAt(i, m4);
      // slight per-seat tone variation so the bowl doesn't look flat
      const h = Math.sin(i * 12.9898) * 43758.5453;
      const v = 0.9 + 0.2 * (h - Math.floor(h));
      c.copy(SEAT_COLORS[data[k + 4]]).multiplyScalar(v);
      mesh.setColorAt(i, c);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.name = 'Seats';
    group.add(mesh);
  }

  // ---- lighting: even house lights with one crisp overhead key
  const hemi = new THREE.HemisphereLight(look.hemi[0], look.hemi[1], look.hemi[2]);
  group.add(hemi);
  const key = new THREE.DirectionalLight(look.key[0], look.key[1]);
  key.position.set(...look.key[2]);
  key.target.position.set(0, 0, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  const sc = key.shadow.camera;
  sc.left = -19; sc.right = 19; sc.top = 11.5; sc.bottom = -11.5; sc.near = 5; sc.far = 40;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 3.5;
  group.add(key, key.target);
  for (const [color, power, pos] of look.fills) {
    const fill = new THREE.DirectionalLight(color, power);
    fill.position.set(...pos);
    group.add(fill);
  }

  // the modelled nets only lend their mesh to the cloth ones
  nets.forEach((n) => { n.visible = false; });
  return { group, key, netSource: nets[0] || null, env: null };
}

/** Hanging nets that react to the ball: one pair serves every building. */
export function makeNets(scene, source) {
  return HOOPS.map((h) => {
    const net = new Net(h.cx, h.cz, source);
    scene.add(net.mesh);
    return net;
  });

}

/** Bake the arena into an environment map so the hardwood and ball pick up its glow. */
export function bakeEnvironment(scene, renderer, hide = []) {
  const vis = hide.map((o) => o.visible);
  hide.forEach((o) => { o.visible = false; });
  scene.environment = null;
  const rt = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
  const cam = new THREE.CubeCamera(0.3, 120, rt);
  cam.position.set(0, 2.2, 0);
  scene.add(cam);
  cam.update(renderer, scene);
  scene.remove(cam);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromCubemap(rt.texture).texture;
  pmrem.dispose();
  rt.dispose();
  scene.environment = env;
  hide.forEach((o, i) => { o.visible = vis[i]; });
  return env;
}

/** Soft contact shadow blob (many overhead lights = a diffuse dark pool under everything). */
export function makeBlob(size) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(0.45, 'rgba(0,0,0,0.28)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.006;
  mesh.renderOrder = 2;
  return mesh;
}
