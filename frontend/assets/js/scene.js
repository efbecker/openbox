// Cena 3D procedural: piso elevado, fileiras, racks e equipamentos são
// gerados a partir do inventário.  Nada é modelado à mão: um rack de 48U e
// um servidor de 2U nascem da mesma caixa unitária, escalada.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { U_MM } from './model.js';
import { mix, ramp, THERMAL, LOAD } from './layers.js';

const U = U_MM / 1000;          // metros por U
const PLINTH = 0.1;             // base do rack
const HEADER = 0.1;             // faixa superior (onde vai a etiqueta)
const RACK_W = 0.6;
const SLOT_D = 1.2;             // profundidade reservada por fileira
const COLD = 1.2, HOT = 1.2;    // largura dos corredores (2 placas de piso)
const DOOR_GAP = 0.05;          // da porta até o trilho frontal

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3();
const tmpC = new THREE.Color();

function rackHeight(r) { return PLINTH + r.uHeight * U + HEADER; }

// ---------- texturas desenhadas em canvas ----------
function canvasTex(w, h, draw, { repeat, srgb = true } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  t.anisotropy = 8;
  return t;
}

const floorTileTex = (perforated) => canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = perforated ? '#2a2f33' : '#26282a'; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#151617'; g.lineWidth = 6; g.strokeRect(0, 0, w, h);
  g.strokeStyle = '#34373a'; g.lineWidth = 2; g.strokeRect(5, 5, w - 10, h - 10);
  if (perforated) {
    g.fillStyle = '#1a1d20';
    for (let y = 22; y < h - 16; y += 14) for (let x = 22; x < w - 16; x += 14) { g.beginPath(); g.arc(x, y, 3.2, 0, 7); g.fill(); }
  }
});

// Frente genérica: baias de disco à esquerda e grade de ventilação vertical.
// Como o desenho é vertical, esticar para 1U ou 10U não deforma a leitura.
const faceTex = () => canvasTex(512, 64, (g, w, h) => {
  g.fillStyle = '#c9cbc8'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#8f928f';
  for (let i = 0; i < 10; i++) g.fillRect(24 + i * 22, 8, 17, h - 16);
  g.fillStyle = '#a9aca9';
  for (let x = 270; x < 470; x += 6) g.fillRect(x, 10, 3, h - 20);
  g.fillStyle = '#7d807d'; g.fillRect(0, 0, 10, h); g.fillRect(w - 10, 0, 10, h);
});

const meshTex = () => canvasTex(128, 128, (g, w, h) => {
  g.fillStyle = '#16181a'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#2a2d30';
  for (let y = 4; y < h; y += 8) for (let x = (y / 8) % 2 ? 8 : 4; x < w; x += 8) g.fillRect(x, y, 3, 3);
}, { repeat: [3, 18] });

// ---------- atlas de etiquetas em uma única malha ----------
function buildLabels(items) {
  const PX = 600; // px por metro
  const W = 2048;
  let x = 0, y = 0, shelf = 0;
  const placed = items.map((it) => {
    const pw = Math.ceil(it.w * PX), ph = Math.ceil(it.h * PX);
    if (x + pw > W) { x = 0; y += shelf + 2; shelf = 0; }
    const p = { ...it, px: x, py: y, pw, ph };
    x += pw + 2; shelf = Math.max(shelf, ph);
    return p;
  });
  const H = THREE.MathUtils.ceilPowerOfTwo(y + shelf + 2);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  for (const p of placed) {
    if (p.bg) { g.fillStyle = p.bg; g.fillRect(p.px, p.py, p.pw, p.ph); }
    g.fillStyle = p.fg; g.textBaseline = 'middle';
    const fs = Math.round(p.ph * (p.scale || 0.62));
    g.font = `${p.weight || 600} ${fs}px "IBM Plex Sans Condensed", "Arial Narrow", sans-serif`;
    g.textAlign = p.align || 'center';
    const tx = p.align === 'left' ? p.px + p.ph * 0.25 : p.px + p.pw / 2;
    g.fillText(p.text, tx, p.py + p.ph / 2 + fs * 0.04);
    if (p.small) {
      g.font = `500 ${Math.round(fs * 0.62)}px "IBM Plex Mono", monospace`;
      g.textAlign = 'right'; g.fillText(p.small, p.px + p.pw - p.ph * 0.25, p.py + p.ph / 2);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const pos = [], uv = [], idx = [];
  const v = new THREE.Vector3();
  placed.forEach((p, i) => {
    const corners = [[-0.5, 0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]];
    for (const [cx, cy] of corners) {
      v.set(cx * p.w, cy * p.h, 0).applyMatrix4(p.matrix);
      pos.push(v.x, v.y, v.z);
      uv.push((p.px + (cx + 0.5) * p.pw) / W, 1 - (p.py + (0.5 - cy) * p.ph) / H);
    }
    const o = i * 4; idx.push(o, o + 2, o + 1, o + 2, o + 3, o + 1);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  return new THREE.Mesh(geo, mat);
}

function instanced(count, material, { shadows = true } = {}) {
  const m = new THREE.InstancedMesh(unitBox, material, Math.max(1, count));
  m.count = count;
  m.castShadow = shadows; m.receiveShadow = shadows;
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return m;
}

export class DatacenterScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.localClippingEnabled = true;
    // Plano de corte: ao focar um rack, a fileira da frente é "serrada" fora,
    // como num corte de planta, para a câmera enxergar a face inteira.
    this.cut = new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e6);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#121315');
    this.scene.fog = new THREE.Fog('#121315', 28, 70);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 200);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 0.8;
    this.controls.maxDistance = 45;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener('change', () => { this.dirty = true; });

    const hemi = new THREE.HemisphereLight('#dfe4e8', '#2a2a2a', 1.7);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight('#fff3e2', 1.6);
    key.position.set(-8, 16, 10);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    this.key = key;
    this.scene.add(key, key.target);
    const fill = new THREE.DirectionalLight('#bcd3ff', 0.45);
    fill.position.set(10, 6, -12);
    this.scene.add(fill);

    this.tex = { tile: floorTileTex(false), perf: floorTileTex(true), face: faceTex(), mesh: meshTex() };
    this.mats = {
      shell: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.55, metalness: 0.35 }),
      glass: new THREE.MeshStandardMaterial({ color: '#1c2a30', roughness: 0.08, metalness: 0.2, transparent: true, opacity: 0.22, depthWrite: false }),
      rear: new THREE.MeshStandardMaterial({ map: this.tex.mesh, color: '#ffffff', roughness: 0.8, metalness: 0.3, transparent: true, opacity: 0.88 }),
      body: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6, metalness: 0.25 }),
      face: new THREE.MeshStandardMaterial({ map: this.tex.face, color: '#ffffff', roughness: 0.55, metalness: 0 }),
      led: new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }),
      strip: new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }),
      tape: new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false, transparent: true, opacity: 0.9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }),
      free: new THREE.MeshBasicMaterial({ color: '#4fd27f', transparent: true, opacity: 0.32, depthWrite: false, toneMapped: false }),
      column: new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4, transparent: true, opacity: 0.85, emissive: '#000000' }),
      hit: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
    };
    for (const k of ['shell', 'glass', 'rear', 'body', 'face', 'led', 'strip', 'free', 'column']) this.mats[k].clippingPlanes = [this.cut];

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2(9, 9);
    this.room = null;
    this.layer = null;
    this.ctx = {};
    this.listeners = {};
    this.tween = null;
    this.dirty = true;
    this.hover = null;
    this.selected = null;
    this.selectedDevice = null;

    this._bindPointer();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    this.renderer.setAnimationLoop((t) => this._frame(t));
  }

  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  emit(ev, ...a) { (this.listeners[ev] || []).forEach((f) => f(...a)); }

  // ---------- montagem da sala ----------
  setRoom(location, ctx) {
    this.ctx = ctx;
    if (this.room) { this.scene.remove(this.room.group); this._dispose(this.room.group); }
    const group = new THREE.Group();
    const rows = location.rows;
    const n = Math.max(...rows.map((r) => r.racks.reduce((m, k) => Math.max(m, k.pos), 0)));
    const rowLen = n * RACK_W;

    // Disposição: pares de fileiras frente a frente no corredor frio,
    // costas com costas no corredor quente.
    const placements = new Map();
    const rowInfo = [];
    let z = 0;
    rows.forEach((row, i) => {
      const facesPlus = i % 2 === 0;
      const front = facesPlus ? z + SLOT_D : z;
      rowInfo.push({ row, z0: z, z1: z + SLOT_D, facesPlus, front });
      for (const r of row.racks) {
        const x = (r.pos - 1 - (n - 1) / 2) * RACK_W;
        placements.set(r.id, { x, zFront: front, rotY: facesPlus ? 0 : Math.PI, dir: facesPlus ? 1 : -1 });
      }
      z += SLOT_D + (i === rows.length - 1 ? 0 : facesPlus ? COLD : HOT);
    });
    const zMid = z / 2;
    for (const p of placements.values()) p.zFront -= zMid;
    rowInfo.forEach((ri) => { ri.z0 -= zMid; ri.z1 -= zMid; ri.front -= zMid; });
    const depth = z;

    // Piso elevado + piso perfurado nos corredores frios.
    const fw = Math.ceil((rowLen + 6) / 0.6) * 0.6, fd = Math.ceil((depth + 6) / 0.6) * 0.6;
    const tile = this.tex.tile.clone(); tile.needsUpdate = true; tile.repeat.set(fw / 0.6, fd / 0.6);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(fw, fd), new THREE.MeshStandardMaterial({ map: tile, roughness: 0.92, metalness: 0.05 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
    group.add(floor);
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(fw + 40, fd + 40), new THREE.MeshStandardMaterial({ color: '#17181a', roughness: 1 }));
    slab.rotation.x = -Math.PI / 2; slab.position.y = -0.01;
    group.add(slab);
    const labels = [];
    for (let i = 0; i + 1 < rowInfo.length; i++) {
      const a = rowInfo[i], b = rowInfo[i + 1];
      const cold = a.facesPlus;
      const zc = (a.z1 + b.z0) / 2, w = b.z0 - a.z1;
      if (cold) {
        const perf = this.tex.perf.clone(); perf.needsUpdate = true; perf.repeat.set(rowLen / 0.6, w / 0.6);
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(rowLen, w), new THREE.MeshStandardMaterial({ map: perf, roughness: 0.9 }));
        strip.rotation.x = -Math.PI / 2; strip.position.set(0, 0.001, zc); strip.receiveShadow = true;
        group.add(strip);
      }
      for (const side of [-1, 1]) {
        labels.push({ text: cold ? 'corredor frio' : 'corredor quente', w: 1.5, h: 0.26, fg: cold ? 'rgba(140,190,230,.55)' : 'rgba(230,150,110,.5)', weight: 500,
          matrix: new THREE.Matrix4().compose(new THREE.Vector3(side * (rowLen / 2 + 1.0), 0.004, zc), new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, side * Math.PI / 2)), new THREE.Vector3(1, 1, 1)) });
      }
    }
    for (const ri of rowInfo) {
      const zc = (ri.z0 + ri.z1) / 2;
      for (const side of [-1, 1]) {
        labels.push({ text: ri.row.name, w: 0.7, h: 0.7, fg: '#f2c318', scale: 0.86, weight: 600,
          matrix: new THREE.Matrix4().compose(new THREE.Vector3(side * (rowLen / 2 + 0.75), 0.004, zc), new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)), new THREE.Vector3(1, 1, 1)) });
      }
    }

    // Racks (peças instanciadas para todas as unidades da sala de uma vez).
    const racks = location.racks.filter((r) => placements.has(r.id));
    const shell = instanced(racks.length * 8, this.mats.shell);
    const glass = instanced(racks.length, this.mats.glass, { shadows: false });
    const rear = instanced(racks.length, this.mats.rear);
    const strip = instanced(racks.length, this.mats.strip, { shadows: false });
    const tape = instanced(racks.length, this.mats.tape, { shadows: false });
    const hit = instanced(racks.length, this.mats.hit, { shadows: false });
    const devs = racks.flatMap((r) => r.devices);
    const body = instanced(devs.length, this.mats.body);
    body.receiveShadow = false;
    const face = instanced(devs.length, this.mats.face, { shadows: false });
    const led = instanced(devs.length * 2, this.mats.led, { shadows: false });
    const freeBlocks = racks.flatMap((r) => r.freeBlocks.map((b) => ({ r, b })));
    const free = instanced(freeBlocks.length, this.mats.free, { shadows: false });
    const column = instanced(racks.length, this.mats.column);
    free.visible = false; column.visible = false;

    const rackMat = new Map();
    let si = 0;
    const put = (mesh, i, base, cx, cy, cz, sx, sy, sz) => {
      tmpM.compose(tmpP.set(cx, cy, cz), tmpQ.identity(), tmpS.set(sx, sy, sz));
      mesh.setMatrixAt(i, tmpM.premultiply(base));
    };
    racks.forEach((r, i) => {
      const p = placements.get(r.id);
      const D = r.depthMm / 1000, H = rackHeight(r);
      const base = new THREE.Matrix4().compose(new THREE.Vector3(p.x, 0, p.zFront), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, p.rotY, 0)), new THREE.Vector3(1, 1, 1));
      rackMat.set(r.id, { base, D, H, p });
      const planned = r.status === 'planned';
      const shellCol = planned ? '#3d4247' : '#1d1f22';
      const parts = [
        [-RACK_W / 2 + 0.01, H / 2, -D / 2, 0.02, H, D],          // lateral esquerda
        [RACK_W / 2 - 0.01, H / 2, -D / 2, 0.02, H, D],           // lateral direita
        [0, H - 0.015, -D / 2, RACK_W, 0.03, D],                  // teto
        [0, PLINTH / 2, -D / 2, RACK_W - 0.04, PLINTH, D - 0.04], // base
        [0, H - HEADER / 2, -0.01, RACK_W - 0.04, HEADER - 0.03, 0.02], // faixa frontal
        [-0.24, PLINTH + (H - PLINTH - HEADER) / 2, -DOOR_GAP, 0.018, H - PLINTH - HEADER, 0.02], // trilho
        [0.24, PLINTH + (H - PLINTH - HEADER) / 2, -DOOR_GAP, 0.018, H - PLINTH - HEADER, 0.02],
        [-(RACK_W / 2 - 0.03), PLINTH + (H - PLINTH - HEADER) / 2, -0.004, 0.035, H - PLINTH - HEADER, 0.03], // dobradiça
      ];
      for (const [cx, cy, cz, sx, sy, sz] of parts) {
        put(shell, si, base, cx, cy, cz, sx, sy, sz);
        shell.setColorAt(si, tmpC.set(sy === H - PLINTH - HEADER && sx < 0.02 ? '#5a5e62' : shellCol));
        si++;
      }
      const doorH = H - PLINTH - HEADER;
      put(glass, i, base, 0.01, PLINTH + doorH / 2, -0.004, RACK_W - 0.06, doorH, 0.008);
      put(rear, i, base, 0, PLINTH + doorH / 2, -D + 0.01, RACK_W - 0.04, doorH, 0.015);
      rear.setColorAt(i, tmpC.set(planned ? '#6c7277' : '#ffffff'));
      put(strip, i, base, 0, H + 0.008, -0.04, RACK_W - 0.06, 0.016, 0.05);
      put(tape, i, base, 0, 0.003, 0.16, RACK_W - 0.08, 0.002, 0.12);
      put(hit, i, base, 0, H / 2, -D / 2, RACK_W, H, D);
      put(column, i, base, 0, H + 0.02, -D / 2, 0.001, 0.001, 0.001);

      // Etiquetas da frente e de trás.
      for (const back of [false, true]) {
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(0, H - HEADER / 2 - 0.0, back ? -D - 0.002 : 0.002),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, back ? Math.PI : 0, 0)), new THREE.Vector3(1, 1, 1)).premultiply(base);
        labels.push({ text: r.name, small: `${r.uHeight}U`, w: 0.42, h: 0.055, bg: '#dcddd7', fg: '#121212', align: 'left', scale: 0.78, matrix: m });
      }
    });

    // Equipamentos.
    const devIndex = new Map();
    let li = 0;
    this.ledMap = [];
    devs.forEach((d, i) => {
      const { base, D } = rackMat.get(d.rack.id);
      const h = d.uHeight * U - 0.003;
      const y = PLINTH + (d.position - 1) * U + h / 2 + 0.0015;
      const depth = d.fullDepth ? Math.min(D - 0.22, 0.78) : 0.32;
      const front = d.face === 'front' || d.fullDepth;
      const z0 = front ? -DOOR_GAP - 0.006 : -D + 0.11 + depth;
      put(body, i, base, 0, y, z0 - depth / 2, 0.44, h, depth);
      // Frente do equipamento voltada para o lado em que está montado.
      const fz = front ? -DOOR_GAP : -D + 0.11 - 0.004;
      put(face, i, base, 0, y, fz, 0.482, h, 0.006);
      for (let k = 0; k < 2; k++) {
        put(led, li, base, 0.2 - k * 0.018, y + Math.min(h / 2 - 0.01, 0.012), fz + (front ? 0.004 : -0.004), 0.008, 0.006, 0.004);
        this.ledMap.push(d);
        li++;
      }
      devIndex.set(d.id, i);
    });

    freeBlocks.forEach(({ r, b: [a, z2] }, i) => {
      const { base, D } = rackMat.get(r.id);
      const h = (z2 - a + 1) * U - 0.004;
      put(free, i, base, 0, PLINTH + (a - 1) * U + h / 2 + 0.002, -D / 2, 0.44, h, D * 0.72);
    });

    // Leitos de cabos sobre as fileiras: amarelo = fibra, preto = cobre.
    const trayMat = new THREE.MeshStandardMaterial({ color: '#e1b10e', roughness: 0.6, clippingPlanes: [this.cut] });
    const ladderMat = new THREE.MeshStandardMaterial({ color: '#1b1c1e', roughness: 0.7, metalness: 0.4, clippingPlanes: [this.cut] });
    const maxH = Math.max(...racks.map(rackHeight));
    for (const ri of rowInfo) {
      const zc = (ri.z0 + ri.z1) / 2;
      const fiber = new THREE.Mesh(unitBox, trayMat);
      fiber.scale.set(rowLen + 0.6, 0.06, 0.16);
      fiber.position.set(0, maxH + 0.38, ri.front + (ri.facesPlus ? -0.75 : 0.75));
      fiber.castShadow = true;
      const ladder = new THREE.Mesh(unitBox, ladderMat);
      ladder.scale.set(rowLen + 0.6, 0.035, 0.3);
      ladder.position.set(0, maxH + 0.2, ri.front + (ri.facesPlus ? -1.0 : 1.0));
      ladder.castShadow = true;
      group.add(fiber, ladder);
    }

    // Mapa térmico do piso (camada térmica).
    const heat = this._heatPlane(racks, placements, rowLen, depth);
    heat.visible = false;
    group.add(heat);

    const labelMesh = buildLabels(labels);
    labelMesh.material.clippingPlanes = [this.cut];
    group.add(shell, glass, rear, strip, tape, body, face, led, free, column, hit, labelMesh);
    for (const m of [shell, rear, body, face, led, strip, tape, free, column]) if (m.instanceColor) m.instanceColor.needsUpdate = true;

    // Contorno de seleção e de hover.
    const edges = new THREE.EdgesGeometry(unitBox);
    const selBox = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: '#f2c318', toneMapped: false, depthTest: false, transparent: true }));
    const hovBox = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: '#e8eae4', toneMapped: false, transparent: true, opacity: 0.6, depthTest: false }));
    const devBox = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: '#ffffff', toneMapped: false, depthTest: false }));
    selBox.renderOrder = hovBox.renderOrder = devBox.renderOrder = 10;
    selBox.visible = hovBox.visible = devBox.visible = false;
    selBox.matrixAutoUpdate = hovBox.matrixAutoUpdate = devBox.matrixAutoUpdate = false;
    group.add(selBox, hovBox, devBox);

    this.scene.add(group);
    this.room = { location, group, racks, devs, rackMat, placements, devIndex, freeBlocks, rowInfo,
      mesh: { shell, glass, rear, strip, tape, hit, body, face, led, free, column, heat }, selBox, hovBox, devBox,
      bounds: { w: rowLen, d: depth, h: maxH } };

    const s = Math.max(rowLen, depth) * 0.75 + 4;
    Object.assign(this.key.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 60 });
    this.key.shadow.camera.updateProjectionMatrix();

    this.selected = null; this.selectedDevice = null; this.hover = null; this.openRack = null;
    if (this.layer) this.applyLayer(this.layer);
    this.dirty = true;
  }

  _heatPlane(racks, placements, w, d) {
    const S = 80; // px por metro
    const W = Math.ceil((w + 2) * S), H = Math.ceil((d + 2) * S);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.globalCompositeOperation = 'lighter';
    const toPx = (x, z) => [(x + (w + 2) / 2) * S, (z + (d + 2) / 2) * S];
    for (const r of racks) {
      if (r.inletC == null) continue;
      const p = placements.get(r.id);
      const D = r.depthMm / 1000;
      // Frente: ar de entrada.  Trás: exaustão, mais quente.
      for (const [off, temp, rad, a] of [[0.55, r.inletC, 0.75, 0.55], [-(D + 0.5), r.inletC + 8 + r.drawW / 1500, 0.7, 0.32]]) {
        const [px, py] = toPx(p.x, p.zFront + off * p.dir);
        const col = new THREE.Color(ramp(THERMAL, temp));
        const gr = g.createRadialGradient(px, py, 0, px, py, rad * S);
        const rgb = `${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)}`;
        gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr; g.fillRect(px - rad * S, py - rad * S, rad * S * 2, rad * S * 2);
      }
    }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w + 2, d + 2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3 }));
    m.rotation.x = -Math.PI / 2; m.position.y = 0.006;
    return m;
  }

  // ---------- camadas ----------
  applyLayer(layer) {
    this.layer = layer;
    if (!this.room) return;
    const { racks, devs, mesh, rackMat } = this.room;
    const ctx = this.ctx;
    racks.forEach((r, i) => {
      const col = layer.rack(r, ctx);
      mesh.strip.setColorAt(i, tmpC.set(col));
      mesh.tape.setColorAt(i, tmpC.set(col));
      if (layer.columns) {
        const { base, D, H } = rackMat.get(r.id);
        const h = Math.max(0.002, (r.drawW / 1000) * 0.06);
        tmpM.compose(tmpP.set(0, H + 0.03 + h / 2, -D / 2), tmpQ.identity(), tmpS.set(0.34, h, 0.34));
        mesh.column.setMatrixAt(i, tmpM.premultiply(base));
        mesh.column.setColorAt(i, tmpC.set(r.budgetW ? ramp(LOAD, r.drawW / r.budgetW) : '#444'));
      }
    });
    this.failedLeds = [];
    devs.forEach((d, i) => {
      const col = layer.device(d, ctx);
      mesh.face.setColorAt(i, tmpC.set(col));
      mesh.body.setColorAt(i, tmpC.set(mix(col, '#000000', 0.45)));
    });
    this.ledMap.forEach((d, i) => {
      const c = layer.led(d, ctx);
      // LED apagado = cinza escuro (instância continua, só muda a cor).
      mesh.led.setColorAt(i, tmpC.set(c || '#1a1a1a'));
      if (c && d.status === 'failed') this.failedLeds.push(i);
    });
    mesh.free.visible = !!layer.freeSlabs;
    mesh.column.visible = !!layer.columns;
    mesh.heat.visible = !!layer.floor;
    mesh.glass.visible = !layer.freeSlabs;
    for (const k of ['strip', 'tape', 'face', 'body', 'led', 'column']) {
      if (mesh[k].instanceColor) mesh[k].instanceColor.needsUpdate = true;
    }
    mesh.column.instanceMatrix.needsUpdate = true;
    this.dirty = true;
  }

  // ---------- seleção e câmera ----------
  _boxMatrix(r, inset = 0.03) {
    const { base, D, H } = this.room.rackMat.get(r.id);
    return new THREE.Matrix4().compose(new THREE.Vector3(0, H / 2, -D / 2), new THREE.Quaternion(), new THREE.Vector3(RACK_W + inset, H + inset, D + inset)).premultiply(base);
  }

  setHover(target) {
    if (!this.room) return;
    const r = target?.rack;
    const { hovBox } = this.room;
    if (r && r !== this.selected) { hovBox.matrix.copy(this._boxMatrix(r, 0.02)); hovBox.visible = true; }
    else hovBox.visible = false;
    this.dirty = true;
  }

  select(rack, { fly = true, rear = false } = {}) {
    if (!this.room) return;
    this.selected = rack;
    const { selBox } = this.room;
    if (rack) {
      selBox.matrix.copy(this._boxMatrix(rack, 0.05));
      selBox.visible = true;
      this.room.hovBox.visible = false;
      this._openDoors(rack);
      if (fly) this.flyToRack(rack, rear);
    } else {
      this._openDoors(null);
      selBox.visible = false;
      this.cut.constant = 1e6;
    }
    this.selectDevice(null);
    this.dirty = true;
  }

  // O rack em foco fica de portas abertas (instâncias da porta com escala zero).
  _openDoors(rack) {
    const { glass, rear } = this.room.mesh;
    if (this.openRack != null) {
      glass.setMatrixAt(this.openRack, this.doorSave[0]);
      rear.setMatrixAt(this.openRack, this.doorSave[1]);
    }
    this.openRack = null;
    if (rack) {
      const i = this.room.racks.indexOf(rack);
      const a = new THREE.Matrix4(), b = new THREE.Matrix4();
      glass.getMatrixAt(i, a); rear.getMatrixAt(i, b);
      this.doorSave = [a, b];
      const zero = new THREE.Matrix4().makeScale(0, 0, 0);
      glass.setMatrixAt(i, zero); rear.setMatrixAt(i, zero);
      this.openRack = i;
    }
    glass.instanceMatrix.needsUpdate = true;
    rear.instanceMatrix.needsUpdate = true;
  }

  selectDevice(dev) {
    if (!this.room) return;
    this.selectedDevice = dev;
    const { devBox, rackMat } = this.room;
    if (!dev) { devBox.visible = false; this.dirty = true; return; }
    const { base, D } = rackMat.get(dev.rack.id);
    const h = dev.uHeight * U;
    const y = PLINTH + (dev.position - 1) * U + h / 2;
    const depth = dev.fullDepth ? Math.min(D - 0.22, 0.78) : 0.32;
    const front = dev.face === 'front' || dev.fullDepth;
    const zc = front ? -DOOR_GAP - depth / 2 : -D + 0.11 + depth / 2;
    devBox.matrix.compose(new THREE.Vector3(0, y, zc), new THREE.Quaternion(), new THREE.Vector3(0.5, h + 0.004, depth + 0.02)).premultiply(base);
    devBox.visible = true;
    this.dirty = true;
  }

  flyToRack(rack, rear = false) {
    const { p, D, H } = this.room.rackMat.get(rack.id);
    const dir = p.dir * (rear ? -1 : 1);
    const zFace = rear ? p.zFront - p.dir * D : p.zFront;
    this.cut.normal.set(0, 0, -dir);
    this.cut.constant = dir * zFace + 0.6;
    const target = new THREE.Vector3(p.x, H * 0.5, zFace - dir * 0.3);
    const pos = new THREE.Vector3(p.x + 1.1, H * 0.62, zFace + dir * 3.6);
    this.flyTo(pos, target);
  }

  overview() {
    if (!this.room) return;
    this.cut.constant = 1e6;
    const { w, d } = this.room.bounds;
    // Enquadra a esfera que envolve a sala.
    const rad = Math.hypot(w, d) / 2 + 1.2;
    const dist = rad / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.82;
    const dir = new THREE.Vector3(-0.42, 0.72, 0.56).normalize();
    this.flyTo(dir.multiplyScalar(dist), new THREE.Vector3(0, 0.3, 0));
  }

  topView() {
    if (!this.room) return;
    this.cut.constant = 1e6;
    const { w, d } = this.room.bounds;
    this.flyTo(new THREE.Vector3(0, Math.max(w, d) * 1.15 + 3, 0.01), new THREE.Vector3(0, 0, 0));
  }

  aisleView() {
    if (!this.room) return;
    this.cut.constant = 1e6;
    const ri = this.room.rowInfo;
    if (ri.length < 2) return this.overview();
    const zc = (ri[0].z1 + ri[1].z0) / 2;
    const { w } = this.room.bounds;
    this.flyTo(new THREE.Vector3(-w / 2 - 1.6, 1.65, zc), new THREE.Vector3(w / 2, 1.0, zc));
  }

  flyTo(pos, target, ms = 900) {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.tween = { from: this.camera.position.clone(), fromT: this.controls.target.clone(), pos, target, t0: performance.now(), ms: reduce ? 1 : ms };
  }

  // ---------- picking ----------
  _bindPointer() {
    let down = null;
    this.canvas.addEventListener('pointermove', (e) => {
      const rct = this.canvas.getBoundingClientRect();
      this.pointer.set(((e.clientX - rct.left) / rct.width) * 2 - 1, -((e.clientY - rct.top) / rct.height) * 2 + 1);
      this.pointerPx = [e.clientX, e.clientY];
      this.needPick = true;
    });
    this.canvas.addEventListener('pointerleave', () => { this.pointer.set(9, 9); this.needPick = true; });
    this.canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const rct = this.canvas.getBoundingClientRect();
      this.pointer.set(((e.clientX - rct.left) / rct.width) * 2 - 1, -((e.clientY - rct.top) / rct.height) * 2 + 1);
      this.emit('pick', this.pick());
    });
  }

  pick() {
    if (!this.room || Math.abs(this.pointer.x) > 1) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const { body, hit } = this.room.mesh;
    const hits = this.raycaster.intersectObjects([body, hit], false).filter((h) => this.cut.distanceToPoint(h.point) >= 0);
    if (!hits.length) return null;
    const devHit = hits.find((h) => h.object === body);
    const rackHit = hits.find((h) => h.object === hit);
    // Equipamento só conta se estiver à frente (ou dentro) do rack atingido.
    if (devHit && (!rackHit || devHit.distance - rackHit.distance < 1.4)) {
      const d = this.room.devs[devHit.instanceId];
      return { rack: d.rack, device: d };
    }
    return rackHit ? { rack: this.room.racks[rackHit.instanceId], device: null } : null;
  }

  // ---------- laço ----------
  // Desloca o centro óptico para o meio da área livre entre os painéis.
  setInsets(left = 0, right = 0) {
    this.insets = [left, right];
    this._resize();
  }

  _resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    const [l, r] = this.insets || [0, 0];
    const off = (l - r) / 2;
    if (off) this.camera.setViewOffset(w, h, -off, 0, w, h); else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  _frame(t) {
    if (this.canvas.clientWidth !== this.renderer.domElement.width / this.renderer.getPixelRatio()) this._resize();
    if (this.tween) {
      const k = Math.min(1, (performance.now() - this.tween.t0) / this.tween.ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      this.camera.position.lerpVectors(this.tween.from, this.tween.pos, e);
      this.controls.target.lerpVectors(this.tween.fromT, this.tween.target, e);
      if (k >= 1) this.tween = null;
      this.dirty = true;
    }
    this.controls.update();
    if (this.needPick) {
      this.needPick = false;
      const h = this.pick();
      const key = h ? `${h.rack.id}:${h.device?.id || ''}` : '';
      if (key !== this.hoverKey) { this.hoverKey = key; this.setHover(h); this.emit('hover', h, this.pointerPx); }
      else if (h) this.emit('hovermove', this.pointerPx);
    }
    // LEDs de falha piscam.
    if (this.room && this.failedLeds?.length) {
      const on = Math.floor(t / 450) % 2 === 0;
      if (on !== this.blinkOn) {
        this.blinkOn = on;
        for (const i of this.failedLeds) this.room.mesh.led.setColorAt(i, tmpC.set(on ? '#ff4a35' : '#2a0c08'));
        this.room.mesh.led.instanceColor.needsUpdate = true;
        this.dirty = true;
      }
    }
    if (this.dirty) { this.renderer.render(this.scene, this.camera); this.dirty = false; this.emit('render'); }
  }

  _dispose(obj) {
    obj.traverse((o) => {
      if (o.geometry && o.geometry !== unitBox) o.geometry.dispose();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (Object.values(this.mats).includes(m)) continue;
          if (m.map && !Object.values(this.tex).includes(m.map)) m.map.dispose();
          m.dispose();
        }
      }
      if (o.isInstancedMesh) o.dispose();
    });
  }
}
