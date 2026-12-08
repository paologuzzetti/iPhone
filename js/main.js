import * as THREE from 'three';
import { generate, levelParams, dailyParams, addLocks, blocker, DIFFICULTIES, SHAPES, vec } from './logic.js';

// ---------------------------------------------------------------- stato
const VERSION = 12; // mostrata in "Come si gioca"
const STORE_KEY = 'frecce3d.v1';
const save = (() => {
  const s = { diff: 'normale', levels: {}, sound: true, locks: false, perfect: false, fog: false, daily: { streak: 0, last: null, times: {} } };
  try { Object.assign(s, JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); } catch (e) { /* vuoto */ }
  s.levels = { facile: 1, normale: 1, difficile: 1, esperto: 1, ...s.levels };
  s.daily = { streak: 0, last: null, times: {}, ...s.daily };
  // Facile non è più in elenco: chi era lì passa a Normale
  if (!DIFFICULTIES[s.diff] || s.diff === 'facile') s.diff = 'normale';
  return s;
})();
const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(save)); } catch (e) { /* vuoto */ } };

// Partita in corso: frecce già liberate, vite, suggerimenti e vista.
// Salvata a ogni mossa e quando l'app va in sospensione, così alla riapertura
// (anche se iOS ha chiuso l'app) si riparte esattamente da dove si era.
// Un salvataggio per ogni difficoltà e uno per la sfida del giorno.
const PROG_KEY = 'frecce3d.progress.v2';
const progStore = () => { try { return JSON.parse(localStorage.getItem(PROG_KEY) || '{}') || {}; } catch (e) { return {}; } };
const writeStore = (st) => { try { localStorage.setItem(PROG_KEY, JSON.stringify(st)); } catch (e) { /* vuoto */ } };
const loadProgress = (slot) => progStore()[slot] || null;
// conversione dal salvataggio della versione precedente (una sola partita)
try {
  const old = JSON.parse(localStorage.getItem('frecce3d.progress.v1') || 'null');
  if (old && old.diff) {
    const st = progStore();
    if (!st[old.diff]) { st[old.diff] = old; st.last = old.diff; writeStore(st); }
  }
  localStorage.removeItem('frecce3d.progress.v1');
} catch (e) { /* vuoto */ }
const clearProgress = (slot) => { const st = progStore(); delete st[slot]; if (st.last === slot) delete st.last; writeStore(st); };

// giorno locale: chiave "AAAA-MM-GG" e numero progressivo
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayNum = (d = new Date()) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
const fmtTime = (t) => { t = Math.floor(t); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
// cosa si sta giocando: livello normale o sfida del giorno
let daily = false;
const curSlot = () => (daily ? 'daily' : save.diff);
const curLevel = () => (daily ? dayNum() : save.levels[save.diff]);

const MAX_HEARTS = 3;
const LOCK_COLOR = '#9a6410'; // frecce col lucchetto: ambra scuro
const FOG_K = 0.095; // nebbia: raggio di visibilità, in proporzione alla distanza della vista
const HINTS_PER_LEVEL = 3;
const ARROW_COLOR = '#25333a'; // tutte uguali: niente aiuti dal colore

let game = null; // { board, arrows, occ, items, remaining, hearts, hints, playing }

// ---------------------------------------------------------------- three.js
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 3));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 500);
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.5);
sun.position.set(-3, 5, 6);
camera.add(sun);
scene.add(camera);

const pivot = new THREE.Group(); // ruota con le dita
scene.add(pivot);
let content = null; // figlio di pivot, contiene solido + frecce, spostato di -dims/2
let boxMesh = null;
const DEFAULT_Q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.55, -0.65, 0, 'XYZ'));
let baseDist = 12, zoom = 1, zoomMin = 0.3;
let panGoal = null; // spostamento automatico della vista
const ZOOM_MAX = 1.6;
let targetQ = null; // rotazione automatica (suggerimento / riallinea)

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  fitCamera();
}
function fitCamera() {
  if (!game) return;
  const [X, Y, Z] = game.board.dims;
  const radius = 0.5 * Math.hypot(X, Y, Z);
  const vf = THREE.MathUtils.degToRad(camera.fov);
  const hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
  baseDist = (radius / Math.sin(Math.min(vf, hf) / 2)) * 1.08;
  // da vicino la faccia più grande riempie lo schermo: le frecce si toccano facilmente
  zoomMin = Math.min(0.6, (radius + 2) / baseDist);
}
window.addEventListener('resize', resize);

// ---------------------------------------------------------------- texture casella
// Una sola mattonella ripetuta su ogni casella della superficie.
function tileTexture() {
  const px = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = px;
  const g = cv.getContext('2d');
  g.fillStyle = '#efe6d6';
  g.fillRect(0, 0, px, px);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
let TILE = null;

// Superficie del solido: un quadrato per ogni casella.
function buildSurface(board) {
  const pos = [], nor = [], uv = [], idx = [];
  for (const cell of board.cells) {
    const a = vec.axisOf(cell.n);
    const u = [0, 0, 0]; u[(a + 1) % 3] = 0.5;
    const n = cell.n;
    const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const base = pos.length / 3;
    for (const [su, sv, tu, tv] of [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]]) {
      pos.push(cell.c[0] + u[0] * su + v[0] * sv, cell.c[1] + u[1] * su + v[1] * sv, cell.c[2] + u[2] * su + v[2] * sv);
      nor.push(n[0], n[1], n[2]);
      uv.push(tu, tv);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// ---------------------------------------------------------------- geometria frecce
const W = 0.26;     // larghezza del corpo
const LIFT = 0.012; // distacco dalla superficie

const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const sameN = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

// Percorso completo: corpo della freccia + strada fino al bordo + uscita nel vuoto.
function buildTrack(board, arrow) {
  const segs = [];
  const cs = arrow.cells.map((id) => board.cells[id]);
  const push = (a, b, n, edgeA = false, edgeB = false) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segs.push({ a: V(a), b: V(b), n: V(n), len, edgeA, edgeB });
  };
  const H = cs[cs.length - 1];
  const rp = board.rayPath(H.id, arrow.dir);
  const path = cs.concat(rp.cells.map((id) => board.cells[id]));
  for (let i = 0; i < path.length - 1; i++) {
    const A = path[i], B = path[i + 1];
    if (sameN(A.n, B.n)) push(A.c, B.c, A.n);
    else {
      // spigolo (sporgente o rientrante): il punto d'incontro è sullo spigolo
      const d = [B.c[0] - A.c[0], B.c[1] - A.c[1], B.c[2] - A.c[2]];
      d[vec.axisOf(A.n)] = 0;
      const e = vec.add(A.c, d);
      push(A.c, e, A.n, false, true);
      push(e, B.c, B.n, true, false);
    }
  }
  const L = path[path.length - 1];
  const edgeP = vec.add(L.c, vec.scale(rp.dir, 0.5));
  push(L.c, edgeP, L.n);
  const bodyLen = cs.length - 1;
  push(edgeP, vec.add(edgeP, vec.scale(rp.dir, bodyLen + 6)), L.n);
  let s = 0;
  for (const sg of segs) { sg.s0 = s; s += sg.len; }
  return { segs, bodyLen, exitDist: rp.cells.length + 0.5 };
}

const _d = new THREE.Vector3(), _side = new THREE.Vector3(), _lift = new THREE.Vector3();
function buildArrowGeometry(track, s) {
  const s1 = s, s2 = s + track.bodyLen;
  const pos = [];
  let head = null;
  const quad = (p1, p2, p3, p4) => pos.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z,
    p1.x, p1.y, p1.z, p3.x, p3.y, p3.z, p4.x, p4.y, p4.z);
  for (const sg of track.segs) {
    const a0 = Math.max(s1, sg.s0), b0 = Math.min(s2, sg.s0 + sg.len);
    if (b0 < a0 - 1e-9) continue;
    _d.subVectors(sg.b, sg.a).normalize();
    const pa = sg.a.clone().addScaledVector(_d, a0 - sg.s0);
    const pb = sg.a.clone().addScaledVector(_d, b0 - sg.s0);
    const capA = a0 > sg.s0 + 1e-6 ? true : !sg.edgeA;
    const capB = b0 < sg.s0 + sg.len - 1e-6 ? true : !sg.edgeB;
    _side.crossVectors(_d, sg.n).multiplyScalar(W / 2);
    _lift.copy(sg.n).multiplyScalar(LIFT);
    const A = pa.clone().addScaledVector(_d, capA ? -W / 2 : 0).add(_lift);
    const B = pb.clone().addScaledVector(_d, capB ? W / 2 : 0).add(_lift);
    quad(A.clone().sub(_side), A.clone().add(_side), B.clone().add(_side), B.clone().sub(_side));
    head = { p: pb, d: _d.clone(), n: sg.n };
  }
  if (head) {
    const { p, d, n } = head;
    const side = new THREE.Vector3().crossVectors(d, n).multiplyScalar(0.3);
    const l = n.clone().multiplyScalar(LIFT * 1.6);
    const tip = p.clone().addScaledVector(d, 0.4).add(l);
    const base = p.clone().addScaledVector(d, -0.1).add(l);
    const b1 = base.clone().add(side), b2 = base.clone().sub(side);
    pos.push(tip.x, tip.y, tip.z, b1.x, b1.y, b1.z, b2.x, b2.y, b2.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------- livello
// I livelli grandi richiedono un attimo: si mostra "Costruisco il livello…"
// e l'ultimo livello generato resta in memoria (ricomincia = istantaneo).
let genCache = { key: null, data: null };
let loadToken = 0;
function loadLevel(z = 1) {
  const level = curLevel();
  const key = `${curSlot()}:${level}:${save.locks ? 'L' : ''}`;
  const token = ++loadToken;
  if (genCache.key === key) { buildLevel(level, genCache.data, z); return; }
  $('loading').classList.add('show');
  setTimeout(() => {
    const p = daily ? dailyParams(level) : levelParams(level, save.diff);
    const data = { p, ...generate(p) };
    addLocks(data.board, data.arrows, p.seed, save.locks ? p.lockFrac : 0);
    genCache = { key, data };
    if (token === loadToken) buildLevel(level, data, z);
    $('loading').classList.remove('show');
  }, 50);
}

function buildLevel(level, { p, board, arrows }, z) {
  const occ = new Int32Array(board.cells.length).fill(-1);
  arrows.forEach((a) => a.cells.forEach((c) => (occ[c] = a.id)));

  if (content) {
    pivot.remove(content);
    content.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach((m) => { if (m.map && m.map !== TILE) m.map.dispose(); m.dispose(); }); });
  }
  content = new THREE.Group();
  const [X, Y, Z] = board.dims;
  content.position.set(-X / 2, -Y / 2, -Z / 2);
  pivot.add(content);

  TILE = TILE || tileTexture();
  const surf = buildSurface(board);
  boxMesh = new THREE.Mesh(surf, new THREE.MeshLambertMaterial({ map: TILE }));
  content.add(boxMesh);
  // spigoli del solido in evidenza
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(surf, 30),
    new THREE.LineBasicMaterial({ color: 0x3a4b4f, transparent: true, opacity: 0.45 }));
  content.add(edges);

  const items = arrows.map((a, i) => {
    const track = buildTrack(board, a);
    const color = new THREE.Color(a.lock ? LOCK_COLOR : ARROW_COLOR);
    const mat = new THREE.MeshLambertMaterial({
      color, side: THREE.DoubleSide, transparent: true, emissive: new THREE.Color(0x000000),
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(buildArrowGeometry(track, 0), mat);
    content.add(mesh);
    const pts = new Float32Array(a.cells.length * 3);
    a.cells.forEach((c, k) => pts.set(board.cells[c].c, k * 3));
    const it = { a, track, mesh, mat, base: color.clone(), s: 0, state: 'idle', anim: null, flash: 0, hint: false, pts, fade: 1, fogA: 1, badge: null, badgeN: -1 };
    if (a.lock) {
      // targhetta col lucchetto sopra la casella centrale della freccia
      const mid = board.cells[a.cells[Math.floor(a.cells.length / 2)]];
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }));
      sp.position.set(mid.c[0] + mid.n[0] * 0.75, mid.c[1] + mid.n[1] * 0.75, mid.c[2] + mid.n[2] * 0.75);
      sp.scale.set(1.35, 1.35, 1);
      sp.renderOrder = 2;
      content.add(sp);
      it.badge = sp;
    }
    return it;
  });

  const maxHearts = save.perfect ? 1 : MAX_HEARTS;
  game = { level, diff: curSlot(), daily, sig: levelSig(arrows), shapeName: SHAPES[p.shapeKey].label, board, arrows, occ, items,
    remaining: arrows.length, maxHearts, hearts: maxHearts, hints: HINTS_PER_LEVEL, playing: true, moving: 0, elapsed: 0, focus: null };
  pivot.quaternion.copy(DEFAULT_Q);
  zoom = z; targetQ = null; panGoal = null;
  camera.position.x = 0; camera.position.y = 0;
  fitCamera();
  // riprende la partita salvata, se è proprio questo livello
  const pr = loadProgress(game.diff);
  if (pr && pr.level === level && pr.sig === game.sig) {
    pr.removed.forEach((id) => {
      const it = items[id];
      if (!it || it.state === 'gone') return;
      it.state = 'gone';
      it.mesh.visible = false;
      it.a.cells.forEach((c) => (occ[c] = -1));
      game.remaining--;
    });
    game.maxHearts = pr.maxHearts || game.maxHearts;
    game.hearts = Math.min(pr.hearts, game.maxHearts);
    game.hints = pr.hints;
    game.elapsed = pr.elapsed || 0;
    if (z === 1 && pr.q) { pivot.quaternion.fromArray(pr.q); zoom = pr.zoom || 1; }
  }
  camera.position.z = baseDist * zoom;
  updateLocks();
  updateHud();
}
// impronta del livello: se la generazione cambiasse, il salvataggio vecchio si ignora
function levelSig(arrows) {
  let h = arrows.length;
  arrows.forEach((a) => a.cells.forEach((c) => { h = (h * 31 + c) | 0; }));
  return h;
}
function saveProgress() {
  if (!game || !game.playing || isHome()) return;
  const removed = game.items.filter((it) => it.state === 'leaving' || it.state === 'gone').map((it) => it.a.id);
  const st = progStore();
  st[game.diff] = { level: game.level, sig: game.sig, removed, hearts: game.hearts, maxHearts: game.maxHearts, hints: game.hints,
    elapsed: Math.round(game.elapsed), q: pivot.quaternion.toArray(), zoom };
  st.last = game.diff;
  writeStore(st);
}
// frecce liberate finora (quelle che stanno volando via contano già)
const freedCount = () => game.arrows.length - game.remaining;
const lockLeft = (it) => it.a.lock - freedCount();
// aggiorna numeri e colori dei lucchetti
function updateLocks() {
  for (const it of game.items) {
    if (!it.badge) continue;
    const n = lockLeft(it);
    if (n <= 0) {
      content.remove(it.badge);
      it.badge.material.map?.dispose(); it.badge.material.dispose();
      it.badge = null;
      it.base.set(ARROW_COLOR);
      continue;
    }
    if (n === it.badgeN) continue;
    it.badgeN = n;
    it.badge.material.map?.dispose();
    it.badge.material.map = badgeTexture(n);
    it.badge.material.needsUpdate = true;
  }
}
function badgeTexture(n) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  // arco del lucchetto
  g.strokeStyle = '#ffd166'; g.lineWidth = 13;
  g.beginPath(); g.arc(64, 46, 25, Math.PI, 0); g.lineTo(89, 60); g.moveTo(39, 46); g.lineTo(39, 60); g.stroke();
  // corpo con il numero
  g.fillStyle = '#ffd166';
  g.beginPath(); g.roundRect(14, 52, 100, 68, 16); g.fill();
  g.fillStyle = '#3a2600';
  g.font = `800 ${n >= 100 ? 44 : 54}px -apple-system, Helvetica, Arial, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(n), 64, 88);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------- input
const pointers = new Map();
let drag = null;
let velocity = { x: 0, y: 0 };
const qTmp = new THREE.Quaternion();
const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0);

function rotateBy(dx, dy) {
  // più lenta quando si è vicini, per una rotazione precisa
  const k = 0.0085 * THREE.MathUtils.clamp(camera.position.z / baseDist, 0.3, 1);
  qTmp.setFromAxisAngle(AY, dx * k); pivot.quaternion.premultiply(qTmp);
  qTmp.setFromAxisAngle(AX, dy * k); pivot.quaternion.premultiply(qTmp);
}

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  targetQ = null;
  velocity = { x: 0, y: 0 };
  if (pointers.size === 1) drag = { x0: e.clientX, y0: e.clientY, moved: false, t: performance.now() };
  else if (pointers.size === 2) {
    const m = midpoint();
    drag = { pinch: pinchDist(), zoom0: camera.position.z / baseDist, mx: m.x, my: m.y, moved: true };
    panGoal = null;
  }
});
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p || !drag) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size >= 2 && drag.pinch) {
    // zoom verso il punto tra le due dita + spostamento della vista
    const m = midpoint();
    zoomAt(m.x, m.y, drag.zoom0 * (drag.pinch / pinchDist()));
    panBy(m.x - drag.mx, m.y - drag.my);
    drag.mx = m.x; drag.my = m.y;
    return;
  }
  if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 7) drag.moved = true;
  if (drag.moved) {
    rotateBy(dx, dy);
    velocity = { x: dx, y: dy };
  }
});
const endPointer = (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (drag && !drag.moved && pointers.size === 0 && e.type === 'pointerup') tap(e.clientX, e.clientY);
  if (pointers.size === 0) drag = null;
  else if (pointers.size === 1) { const [q] = pointers.values(); drag = { x0: q.x, y0: q.y, moved: true }; velocity = { x: 0, y: 0 }; }
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  panGoal = null;
  zoomAt(e.clientX, e.clientY, (camera.position.z / baseDist) * Math.exp(e.deltaY * 0.0015));
}, { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

function midpoint() {
  const [a, b] = [...pointers.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
// Profondità indicativa della superficie verso la telecamera.
const surfaceDepth = () => (game ? Math.min(...game.board.dims) / 2 : 0);
function zoomAt(px, py, z) {
  zoom = THREE.MathUtils.clamp(z, zoomMin, ZOOM_MAX);
  const oldD = camera.position.z, newD = baseDist * zoom;
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  const nx = (px / window.innerWidth) * 2 - 1, ny = -(py / window.innerHeight) * 2 + 1;
  camera.position.x += nx * t * camera.aspect * (oldD - newD);
  camera.position.y += ny * t * (oldD - newD);
  camera.position.z = newD;
  clampPan();
}
function panBy(dx, dy) {
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  const k = (Math.max(0.5, camera.position.z - surfaceDepth()) * t) / (window.innerHeight / 2);
  camera.position.x -= dx * k;
  camera.position.y += dy * k;
  clampPan();
}
function clampPan() {
  if (!game) return;
  const r = 0.5 * Math.hypot(...game.board.dims);
  camera.position.x = THREE.MathUtils.clamp(camera.position.x, -r, r);
  camera.position.y = THREE.MathUtils.clamp(camera.position.y, -r, r);
}
function pinchDist() {
  const [a, b] = [...pointers.values()];
  return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
}

const raycaster = new THREE.Raycaster();
function tap(x, y) {
  if (!game || !game.playing || isHome()) return;
  const cell = pickCell(x, y);
  if (cell < 0) return;
  const id = game.occ[cell];
  if (id < 0) return;
  if (game.items[id].fogA < 0.5) return; // nella nebbia non si tocca
  activate(game.items[id]);
}
// Casella della superficie sotto il punto (x, y) dello schermo, o -1.
function pickCell(x, y) {
  const ndc = new THREE.Vector2((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObject(boxMesh, false)[0];
  if (!hit) return -1;
  const p = content.worldToLocal(hit.point.clone());
  const n = hit.face.normal.toArray().map(Math.round);
  const c = [0, 1, 2].map((k) => n[k] !== 0 ? Math.round(p.getComponent(k)) : Math.floor(p.getComponent(k)) + 0.5);
  return game.board.cellAt(c, n);
}

// ---------------------------------------------------------------- regole
function activate(it) {
  if (it.state !== 'idle') return;
  unlockAudio();
  clearHint();
  if (it.a.lock && lockLeft(it) > 0) {
    // lucchetto: piccolo scatto, nessuna vita persa
    const n = lockLeft(it);
    it.state = 'bumping';
    it.anim = { t: 0, reach: 0.25 };
    game.moving++;
    it.flash = 0.6;
    sfx('lock');
    toast(`Lucchetto: libera ancora ${n} frecc${n === 1 ? 'ia' : 'e'}`);
    return;
  }
  const b = blocker(game.board, game.occ, it.a);
  if (!b) {
    it.a.cells.forEach((c) => (game.occ[c] = -1));
    it.state = 'leaving';
    it.anim = { v: 7 };
    game.remaining--;
    game.moving++;
    sfx('ok');
    updateLocks();
    updateHud();
    saveProgress();
  } else {
    it.state = 'bumping';
    it.anim = { t: 0, reach: b.dist + 0.3 };
    game.moving++;
    const other = game.items[b.arrow];
    other.flash = 1;
    it.flash = 1;
    game.hearts--;
    sfx('bad');
    buzz();
    updateHud(true);
    saveProgress();
    if (game.hearts <= 0) {
      game.playing = false;
      clearProgress(game.diff);
      const msg = game.maxHearts === 1 ? 'Modalità perfetto: basta un errore.\nRiprova il livello!' : 'Le frecce si sono scontrate troppe volte.\nRiprova il livello!';
      setTimeout(() => showModal(game.maxHearts === 1 ? 'Scontro!' : 'Vite finite', msg, [
        { label: 'Riprova', cls: 'primary', fn: () => { hideModal(); loadLevel(); } },
        { label: 'Menu', cls: 'ghost', fn: () => { hideModal(); goHome(); } },
      ], true), 700);
    }
  }
}

function checkWin() {
  if (game.remaining === 0 && game.moving === 0 && game.playing) {
    game.playing = false;
    sfx('win');
    const lost = Math.min(3, game.maxHearts - game.hearts);
    const stars = '★'.repeat(3 - lost) + '☆'.repeat(lost);
    clearProgress(game.diff);
    if (game.daily) { dailyWin(stars); return; }
    const lv = game.level;
    save.levels[save.diff] = lv + 1;
    persist();
    setTimeout(() => showModal(`Livello ${lv} completato!`, `${stars}\n${game.arrows.length} frecce liberate`, [
      { label: 'Livello successivo', cls: 'primary', fn: () => { hideModal(); loadLevel(); } },
      { label: 'Menu', cls: 'ghost', fn: () => { hideModal(); goHome(); } },
    ], true), 350);
  }
}

function dailyWin(stars) {
  const d = save.daily, today = dayKey();
  const y = new Date(); y.setDate(y.getDate() - 1);
  const first = d.last !== today;
  if (first) d.streak = d.last === dayKey(y) ? d.streak + 1 : 1;
  d.last = today;
  const t = Math.round(game.elapsed);
  const prev = d.times[today];
  d.times[today] = prev ? Math.min(prev, t) : t;
  // tiene solo gli ultimi 60 giorni
  Object.keys(d.times).sort().slice(0, -60).forEach((k) => delete d.times[k]);
  persist();
  const rec = prev && t < prev ? '\nNuovo record di oggi!' : prev ? `\nMiglior tempo di oggi: ${fmtTime(prev)}` : '';
  setTimeout(() => showModal('Sfida del giorno completata!',
    `${stars}\nTempo: ${fmtTime(t)}${rec}\nSerie: ${d.streak} giorn${d.streak === 1 ? 'o' : 'i'} di fila\n\nDomani una nuova sfida.`, [
      { label: 'Menu', cls: 'primary', fn: () => { hideModal(); goHome(); } },
    ], true), 350);
}

// ---------------------------------------------------------------- suggerimento
function useHint() {
  if (!game || !game.playing || game.hints <= 0) return;
  const free = game.items.filter((it) => it.state === 'idle' && !(it.a.lock && lockLeft(it) > 0) && !blocker(game.board, game.occ, it.a));
  if (!free.length) return;
  // preferisce una freccia già visibile verso la telecamera
  const camDir = new THREE.Vector3(0, 0, 1);
  const score = (it) => {
    const head = game.board.cells[it.a.cells[it.a.cells.length - 1]];
    return V(head.n).applyQuaternion(pivot.quaternion).dot(camDir);
  };
  free.sort((x, y) => score(y) - score(x));
  const it = free[0];
  clearHint();
  it.hint = true;
  game.hints--;
  updateHud();
  saveProgress();
  // ruota il solido per mostrare la faccia con la punta
  const head = game.board.cells[it.a.cells[it.a.cells.length - 1]];
  const nWorld = V(head.n).applyQuaternion(pivot.quaternion).normalize();
  const want = new THREE.Vector3(0.15, 0.35, 1).normalize();
  zoom = 1; panGoal = { x: 0, y: 0 };
  if (nWorld.dot(want) < 0.8) {
    targetQ = new THREE.Quaternion().setFromUnitVectors(nWorld, want).multiply(pivot.quaternion);
  }
}
function clearHint() { game?.items.forEach((it) => (it.hint = false)); }

// ---------------------------------------------------------------- loop
let last = performance.now();
const RED = new THREE.Color('#ff2d3d');
const HINT = new THREE.Color('#ff8a5b');
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  // inerzia e rotazioni automatiche
  if (!drag) {
    if (targetQ) {
      pivot.quaternion.slerp(targetQ, 1 - Math.pow(0.002, dt));
      if (pivot.quaternion.angleTo(targetQ) < 0.002) targetQ = null;
    } else if (Math.abs(velocity.x) + Math.abs(velocity.y) > 0.05) {
      rotateBy(velocity.x, velocity.y);
      const f = Math.pow(0.02, dt);
      velocity.x *= f; velocity.y *= f;
    } else if (isHome()) {
      qTmp.setFromAxisAngle(AY, dt * 0.35); pivot.quaternion.premultiply(qTmp);
    }
  }
  const dist = baseDist * zoom;
  const yOff = isHome() ? -baseDist * 0.16 : 0;
  pivot.position.y += (-yOff - pivot.position.y) * (1 - Math.pow(0.001, dt));
  if (pointers.size < 2) camera.position.z += (dist - camera.position.z) * (1 - Math.pow(0.0005, dt));
  if (panGoal) {
    const f = 1 - Math.pow(0.0005, dt);
    camera.position.x += (panGoal.x - camera.position.x) * f;
    camera.position.y += (panGoal.y - camera.position.y) * f;
  }

  if (game) {
    const playingNow = game.playing && !isHome() && $('modal').classList.contains('hidden');
    if (game.daily && playingNow) {
      game.elapsed += dt;
      const sec = Math.floor(game.elapsed);
      if (sec !== game.shownSec) { game.shownSec = sec; $('diff-label').textContent = fmtTime(sec); }
    }
    updateFog(dt);
    for (const it of game.items) {
      if (it.state === 'leaving') {
        it.anim.v = Math.min(38, it.anim.v + 60 * dt);
        it.s += it.anim.v * dt;
        const t = it.track;
        const fade = (it.s - t.exitDist) / (t.bodyLen + 2.5);
        it.fade = 1 - THREE.MathUtils.clamp(fade, 0, 1);
        rebuild(it);
        if (fade >= 1) {
          it.state = 'gone';
          it.mesh.visible = false;
          game.moving--;
          checkWin();
        }
      } else if (it.state === 'bumping') {
        const a = it.anim;
        a.t += dt;
        const go = Math.max(0.12, a.reach / 14);
        const ret = 0.28;
        if (a.t < go) { const u = a.t / go; it.s = a.reach * u * u; }
        else if (a.t < go + ret) { const u = (a.t - go) / ret; it.s = a.reach * (1 - (1 - (1 - u) * (1 - u))); }
        else { it.s = 0; it.state = 'idle'; it.anim = null; game.moving--; }
        rebuild(it);
      }
      // colore: lampeggio rosso / pulsazione suggerimento
      if (it.flash > 0) it.flash = Math.max(0, it.flash - dt * 1.6);
      if (it.state !== 'gone') {
        const op = it.fade * it.fogA;
        it.mat.opacity = op;
        it.mesh.visible = op > 0.01;
        if (it.badge) { it.badge.material.opacity = it.fogA; it.badge.visible = it.fogA > 0.01; }
        it.mat.color.copy(it.base).lerp(RED, Math.min(1, it.flash * 1.4));
        if (it.hint) {
          const k = 0.5 + 0.5 * Math.sin(now / 160);
          it.mat.color.lerp(HINT, 0.35 + 0.65 * k);
        }
      }
    }
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
// Nebbia: si vedono solo le frecce vicine al punto del solido al centro dello schermo.
const _fp = new THREE.Vector3();
function updateFog(dt) {
  const on = save.fog && !isHome();
  if (!on) { if (game.fogOn) game.items.forEach((it) => (it.fogA = 1)); game.fogOn = false; return; }
  game.fogOn = true;
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
  const hit = raycaster.intersectObject(boxMesh, false)[0];
  if (hit) {
    content.worldToLocal(_fp.copy(hit.point));
    if (!game.focus) game.focus = _fp.clone();
    else game.focus.lerp(_fp, 1 - Math.pow(0.0001, dt));
  }
  if (!game.focus) { game.focus = new THREE.Vector3(...game.board.dims.map((v) => v / 2)); }
  const f = game.focus, R2 = Math.max(3.5, FOG_K * camera.position.z);
  for (const it of game.items) {
    if (it.state === 'gone') continue;
    if (it.hint) { it.fogA = 1; continue; }
    let m = Infinity;
    const p = it.pts;
    for (let k = 0; k < p.length; k += 3) {
      const dx = p[k] - f.x, dy = p[k + 1] - f.y, dz = p[k + 2] - f.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < m) m = d;
    }
    it.fogA = THREE.MathUtils.clamp(1 - (Math.sqrt(m) - R2) / 1.5, 0, 1);
  }
}
function rebuild(it) {
  it.mesh.geometry.dispose();
  it.mesh.geometry = buildArrowGeometry(it.track, it.s);
}

// ---------------------------------------------------------------- audio
let actx = null;
function unlockAudio() {
  if (actx || !save.sound) return;
  try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { actx = null; }
}
function tone(freq, start, dur, type = 'sine', vol = 0.18, slide = 0) {
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, actx.currentTime + start);
  if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, actx.currentTime + start + dur);
  g.gain.setValueAtTime(0.0001, actx.currentTime + start);
  g.gain.exponentialRampToValueAtTime(vol, actx.currentTime + start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + start + dur);
  o.connect(g).connect(actx.destination);
  o.start(actx.currentTime + start); o.stop(actx.currentTime + start + dur + 0.02);
}
function sfx(kind) {
  if (!save.sound) return;
  unlockAudio();
  if (!actx) return;
  if (actx.state === 'suspended') actx.resume();
  if (kind === 'ok') tone(520 + Math.random() * 80, 0, 0.16, 'triangle', 0.16, 1.9);
  else if (kind === 'bad') { tone(150, 0, 0.22, 'sawtooth', 0.12, 0.6); }
  else if (kind === 'lock') { tone(880, 0, 0.06, 'square', 0.06); tone(660, 0.07, 0.08, 'square', 0.06); }
  else if (kind === 'win') [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.11, 0.3, 'triangle', 0.15));
}
function buzz() { try { navigator.vibrate?.(60); } catch (e) { /* vuoto */ } }

// ---------------------------------------------------------------- UI
const $ = (id) => document.getElementById(id);
const HEART = '<svg viewBox="0 0 24 24" class="heart"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.8 4.5c2.1 0 3.6 1.2 5.2 3 1.6-1.8 3.1-3 5.2-3 3.8 0 5.9 3.9 4.4 7.3C19.5 16.4 12 21 12 21z"/></svg>';

function updateHud(lostHeart = false) {
  if (!game) return;
  $('level-name').textContent = game.daily ? 'Sfida del giorno' : `Livello ${game.level}`;
  $('shape-name').textContent = game.shapeName + (save.fog ? ' · nebbia' : '');
  $('remaining').textContent = game.remaining;
  $('diff-label').textContent = game.daily ? fmtTime(game.elapsed) : DIFFICULTIES[save.diff].label;
  const hearts = $('hearts');
  hearts.innerHTML = HEART.repeat(game.maxHearts);
  [...hearts.children].forEach((h, i) => {
    if (i >= game.hearts) h.classList.add('lost');
    if (lostHeart && i === game.hearts) h.classList.add('pop');
  });
  $('hint-count').textContent = game.hints;
  $('hint').disabled = game.hints <= 0;
}

function showModal(title, text, actions, center = false) {
  $('modal-title').textContent = title;
  const p = $('modal-text');
  p.textContent = text;
  p.classList.toggle('center', center);
  const box = $('modal-actions');
  box.innerHTML = '';
  for (const a of actions) {
    if (a.node) { box.appendChild(a.node); continue; }
    const b = document.createElement('button');
    b.className = `btn ${a.cls || ''}`;
    b.textContent = a.label;
    b.onclick = a.fn;
    box.appendChild(b);
  }
  $('modal').classList.remove('hidden');
}
function hideModal() { $('modal').classList.add('hidden'); }

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}

const isHome = () => !$('home').classList.contains('hidden');
function goHome() {
  daily = false;
  $('hud').classList.add('hidden');
  $('home').classList.remove('hidden');
  refreshHome();
  loadLevel(1.25);
}
function startGame(isDaily = false) {
  daily = isDaily;
  unlockAudio();
  $('home').classList.add('hidden');
  $('hud').classList.remove('hidden');
  loadLevel();
}
function refreshHome() {
  document.querySelectorAll('.diff-picker button').forEach((b) => b.classList.toggle('on', b.dataset.diff === save.diff));
  $('play').textContent = `Gioca · Livello ${save.levels[save.diff]}`;
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', !!save[c.dataset.opt]));
  const d = save.daily, t = d.times[dayKey()];
  const y = new Date(); y.setDate(y.getDate() - 1);
  const streak = d.last === dayKey() || d.last === dayKey(y) ? d.streak : 0;
  $('daily-sub').textContent = (t ? `Fatta oggi in ${fmtTime(t)}` : 'Da fare oggi') + (streak ? ` · serie ${streak} 🔥` : '');
}

document.querySelectorAll('.diff-picker button').forEach((b) => b.addEventListener('click', () => {
  save.diff = b.dataset.diff; persist(); refreshHome(); loadLevel(1.25);
}));
$('play').onclick = () => startGame(false);
$('daily').onclick = () => startGame(true);
document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
  const k = c.dataset.opt;
  save[k] = !save[k]; persist(); refreshHome();
  const msg = {
    locks: save.locks ? 'Lucchetti attivi (da livello 3)' : 'Lucchetti disattivati',
    perfect: save.perfect ? 'Perfetto: un solo errore e si ricomincia' : 'Perfetto disattivato',
    fog: save.fog ? 'Nebbia: vedi solo le frecce al centro' : 'Nebbia disattivata',
  };
  toast(msg[k]);
  if (k === 'locks') loadLevel(1.25); // aggiorna l'anteprima
}));
$('back').onclick = goHome;
$('hint').onclick = useHint;
$('recenter').onclick = () => { targetQ = DEFAULT_Q.clone(); zoom = 1; panGoal = { x: 0, y: 0 }; };
$('restart').onclick = () => {
  if (!game || !game.playing) return;
  showModal('Ricominciare il livello?', 'Le frecce liberate finora torneranno al loro posto e ripartirai con tutte le vite.', [
    { label: 'Ricomincia', cls: 'primary', fn: () => { hideModal(); clearProgress(game.diff); loadLevel(); toast('Livello ricominciato'); } },
    { label: 'Annulla', cls: 'ghost', fn: hideModal },
  ], true);
};

const HOWTO = 'Ogni freccia scorre solo nel verso in cui punta.\n\n' +
  '• Trascina con un dito per ruotare il solido.\n' +
  '• Pizzica con due dita per ingrandire e trascina con due dita per spostare la vista.\n' +
  '• Tocca una freccia: scorre sulla superficie (salendo anche sulle pareti interne) e vola via dal primo spigolo sporgente, se la strada è libera.\n' +
  '• Se incontra un\'altra freccia si scontra e perdi una vita.\n' +
  '• Le frecce possono piegarsi e girare attorno agli spigoli.\n' +
  '• Con i Lucchetti attivi, le frecce col lucchetto si aprono solo dopo aver liberato il numero di frecce indicato: toccarle prima non costa vite.\n' +
  '• Libera tutte le frecce per completare il livello. Ogni livello ha sempre una soluzione.\n' +
  '• Andando avanti i solidi cambiano forma e i livelli diventano più difficili.\n\n' +
  'Varianti (tutte spente = gioco classico)\n' +
  '• Lucchetti: dal livello 3 alcune frecce sono bloccate da un lucchetto numerato.\n' +
  '• Perfetto: una sola vita, al primo scontro si ricomincia.\n' +
  '• Nebbia: vedi solo le frecce vicine al centro dello schermo; ruota e ingrandisci per esplorare.\n' +
  '• Sfida del giorno: un livello nuovo ogni giorno, con tempo e serie di giorni consecutivi.\n' +
  '• Esperto: solidi più grandi con gallerie e ponti, da 400 a 800 frecce.';
$('howto-btn').onclick = () => showModal('Come si gioca', HOWTO + `\n\nVersione ${VERSION}`, [{ label: 'Ho capito', cls: 'primary', fn: hideModal }]);

$('settings-btn').onclick = () => {
  const mkRow = (label, key, after) => {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span>${label}</span>`;
    const sw = document.createElement('button');
    sw.className = `switch ${save[key] ? 'on' : ''}`;
    sw.setAttribute('aria-label', label);
    sw.onclick = () => { save[key] = !save[key]; persist(); sw.classList.toggle('on', save[key]); after?.(); };
    row.appendChild(sw);
    return { node: row };
  };
  showModal('Impostazioni', '', [
    mkRow('Suoni', 'sound', () => { if (save.sound) unlockAudio(); }),
    mkRow('Lucchetti', 'locks', () => toast('Vale dal prossimo livello')),
    mkRow('Nebbia', 'fog', () => updateHud()),
    mkRow('Perfetto (1 vita)', 'perfect', () => toast('Vale dal prossimo livello')),
    { label: 'Come si gioca', fn: () => showModal('Come si gioca', HOWTO + `\n\nVersione ${VERSION}`, [{ label: 'Chiudi', cls: 'primary', fn: hideModal }]) },
    { label: 'Azzera progressi', cls: 'ghost', fn: () => {
      save.levels = { ...save.levels, normale: 1, difficile: 1, esperto: 1 }; persist(); writeStore({}); hideModal(); loadLevel(); toast('Progressi azzerati');
    } },
    { label: 'Chiudi', cls: 'primary', fn: hideModal },
  ]);
};

// accesso per test automatici
window.__frecce = { get game() { return game; }, camera, get content() { return content; }, tapCell(id) { activate(game.items[game.occ[id]]); }, pickCell };

// ---------------------------------------------------------------- avvio
resize();
// se c'era una partita a metà sul livello attuale, si rientra direttamente in gioco
{
  const st = progStore();
  const pr = st.last && st[st.last];
  if (pr && st.last === 'daily' && pr.level === dayNum()) startGame(true);
  else if (pr && st.last === save.diff && pr.level === save.levels[save.diff]) startGame(false);
  else goHome();
}
// salva anche la vista quando l'app va in sospensione o viene chiusa
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProgress(); });
window.addEventListener('pagehide', saveProgress);
requestAnimationFrame(frame);

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // quando arriva una versione nuova la pagina si ricarica da sola
  // (la partita in corso è salvata, quindi si riprende dallo stesso punto)
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    saveProgress();
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      reg.update().catch(() => {});
      // ricontrolla anche quando l'app torna in primo piano
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    })
    .catch(() => {});
}
