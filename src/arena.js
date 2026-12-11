import * as THREE from 'three';
import { Net } from './net.js';
import { HOOPS } from './ballphys.js';

const SEAT_COLORS = [
  new THREE.Color('#1b55c0'),   // lower bowl: Orbiters blue
  new THREE.Color('#22252c'),   // balcony: charcoal
];

/** Turn the exported arena scene into a lit, game-ready set. */
export function setupArena(scene, renderer, arena, seats) {
  const root = arena.scene;
  scene.add(root);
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
        m.roughness = 0.3;
        m.metalness = 0.0;
        m.envMapIntensity = 1.15;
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
    scene.add(mesh);
  }

  // ---- lighting: bright, even house lights with one crisp overhead key
  const hemi = new THREE.HemisphereLight(0xe6edff, 0x58412c, 1.25);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff4e2, 2.3);
  key.position.set(-5, 26, 7);
  key.target.position.set(0, 0, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  const sc = key.shadow.camera;
  sc.left = -19; sc.right = 19; sc.top = 11.5; sc.bottom = -11.5; sc.near = 5; sc.far = 40;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 3.5;
  scene.add(key, key.target);
  const fillA = new THREE.DirectionalLight(0xdfe8ff, 0.75);
  fillA.position.set(14, 18, -16);
  const fillB = new THREE.DirectionalLight(0xfff0dc, 0.55);
  fillB.position.set(-16, 14, 18);
  scene.add(fillA, fillB);

  // hanging nets that react to the ball
  const source = nets[0] || null;
  nets.forEach((n) => { n.visible = false; });
  const cloth = HOOPS.map((h) => {
    const net = new Net(h.cx, h.cz, source);
    scene.add(net.mesh);
    return net;
  });

  return { nets: cloth, key };
}

/** Bake the arena into an environment map so the hardwood and ball pick up its glow. */
export function bakeEnvironment(scene, renderer, hide = []) {
  const vis = hide.map((o) => o.visible);
  hide.forEach((o) => { o.visible = false; });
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
  scene.environmentIntensity = 0.55;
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
