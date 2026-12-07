// The skyline and the spire on starhermit:scene, ported from the browser
// build's three.js render layer (js/render.js before the port): the tower of
// stone slabs on its plinth, the moving slab with its outline and grounded
// ghost marker, the perfect-window band, trimmed debris, the sky dome,
// skyline, stars and motes, the critically damped camera rise, and the look
// per graphics level from quality.ts. It consumes rules snapshots and never
// mutates rules state.
//
// What changed from three.js, and why:
// - RoundedBoxGeometry (an addon) is starhermit:scene's. r160 scaled scene.environment
//   by material.envMapIntensity: the stones and ground carry the room as envMap.
// - The EffectComposer chain (GTAO, UnrealBloom, OutputPass, the grade
//   ShaderPass, SMAA / FXAA / canvas MSAA) is renderer.ao / bloom / grade /
//   antialias; the grade's GLSL is the built-in display-space grade with the
//   same curve, tints and vignette.
// - The sky dome's GLSL ShaderMaterial is WGSL. The stars' and motes' point
//   shaders (Points take no shader) are PointsMaterial with a soft round
//   map on GPUParticleEmitters: the stars twinkle natively (a phase and a
//   frequency each), at the positions their seed always gave.
// - LineSegments (the moving slab's outline) do not exist: twelve thin boxes
//   of one InstancedMesh along the slab's edges.
// - The skyline's per-face material array (lit windows on the sides only) is
//   one material whose WGSL surface hook drops the windows on roofs.
// - Lights and the fitted shadow box are the page's own values (minor 28).
//   The window texture is a DataTexture (sRGB bytes, as the
//   CanvasTexture with SRGBColorSpace was).
import {
  ACESFilmicToneMapping, AdditiveBlending, BackSide, BoxGeometry, BufferGeometry, Color, CylinderGeometry, DataTexture, DirectionalLight, Fog, Group, HemisphereLight, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PCFSoftShadowMap, PMREMGenerator, PerspectiveCamera, RoomEnvironment, PlaneGeometry, PointsMaterial, RepeatWrapping, RoundedBoxGeometry, SRGBColorSpace, ShaderMaterial, SphereGeometry, TextureLoader, TorusGeometry, Vector3, renderer, scene, tween,
} from "starhermit:scene";
import { GPUParticleEmitter } from "starhermit:particles";
import type { Material, MaterialHooks, Texture } from "starhermit:scene";
import { createRandom, frame as engineFrame } from "starhermit:engine";
import { Rules, type RngStream, type RulesEvent, type Slab, type State, type TowerRecord } from "./classic.ts";
import { MOTE_MAX, STAR_MAX, moteCount, starCount, type Look } from "./quality.ts";

export type Palette = Record<string, number>;

const MU = 1000;
const SLAB_H = 0.42; // world units per slab level
const FRAMING = { dist: 13.5, rise: 6.2, lookDrop: 0.9, angle: 0.74 }; // authored 3/4 framing constants
const KEY_DIR = new Vector3(6, 12, 4).normalize();
const PI = Math.PI;

const camera = new PerspectiveCamera(38, 16 / 9, 0.1, 220);
let look: Look | null = null;
let theme: Palette | null = null;
let decor: RngStream | null = null;
let reducedMotion = false;
let built = false;
let camY = 2.4, camTargetY = 2.4, camVy = 0; // critically damped spring state
let shakeAmp = 0, shakeT = 0;
let time = 0;
let lastState: State | null = null;
let comparison: TowerRecord | null = null;
let framedWidth = 0;

const _m = new Matrix4();
const _tmpCol = new Color();
const _glowCol = new Color();
/** Distinct subtle stone tone per tier so stacked courses read crisply and brighten subtly with height. */
function slabTone(level: number): Color {
  const base = theme ? theme.stone! : 0xbfb4a6;
  const dark = theme ? theme.stoneDark! : 0x8a8078;
  const glow = theme ? theme.glow! : 0xffd9a0;
  _tmpCol.set(base);
  if (level % 2 === 1) _tmpCol.lerp(_glowCol.set(dark), 0.14);
  const climb = Math.min(0.18, level * 0.009);
  if (climb > 0) _tmpCol.lerp(_glowCol.set(glow), climb);
  return _tmpCol;
}

// Deterministic cosmetic PRNG (stars, windows), independent of gameplay streams.
// mulberry32: its sequence is the skyline, stars and windows players see.
function mulberry(seed: number): () => number {
  const r = createRandom(seed, { algorithm: "mulberry32" });
  return () => r.float();
}

// --- lights ----------------------------------------------------------------------
const hemi = new HemisphereLight(0xbfd0e0, 0x3a3450, 0.95);
const keyLight = new DirectionalLight(0xffe0b0, 1.5);
keyLight.shadow.bias = -0.0004;
keyLight.shadow.normalBias = 0.02;
let shadowLevel = -1;
/** The page's key-light shadow box fitted to the tower (base to moving slab) and the plinth near it. */
function fitShadow(level: number): void {
  shadowLevel = level;
  const top = level * SLAB_H + 1;
  const ext = Math.max(4.5, top * 0.55 + 2.5);
  keyLight.target.position.set(0, top * 0.5, 0);
  keyLight.position.copy(KEY_DIR).multiplyScalar(ext + 20).add(keyLight.target.position);
  const sc = keyLight.shadow.camera;
  Object.assign(sc, { left: -ext, right: ext, top: ext, bottom: -ext, near: 1, far: ext * 2 + 40 });
  sc.updateProjectionMatrix();
}
// Cool rim light from behind separates slab silhouettes from the sky.
const rimLight = new DirectionalLight(0x9fc8ff, 0.55);
rimLight.position.set(-7, 6, -9);

// --- stone -------------------------------------------------------------------------
// Authored limestone grain (assets/slab-stone.webp) multiplies the theme's
// stone colour; materials pick the map up once it decodes, and stay flat if
// it fails.
let stoneTex: Texture | null = null;
const plainGeo = new BoxGeometry(1, SLAB_H, 1);
let roundGeo: BufferGeometry = new RoundedBoxGeometry(1, SLAB_H, 1, 2, 0.035);
let roundSegs = 2;
interface Stone { mesh: Mesh; kind: string }
const stones: Stone[] = [];

function stoneKind(): "lambert" | "standard" | "physical" {
  const b = look!.budget;
  if (b.stone === "lambert") return "lambert";
  return look!.detailed ? b.stone : "standard";
}
function newStoneMaterial(color: Color | number, emissive: Color | number, intensity: number): Material {
  const kind = stoneKind();
  if (kind === "lambert") return new MeshLambertMaterial({ color, map: stoneTex, emissive, emissiveIntensity: intensity });
  const opts = {
    color, roughness: look!.detailed ? 0.5 : 0.55, metalness: 0.08, map: stoneTex,
    emissive, emissiveIntensity: intensity, envMapIntensity: 0.35,
  };
  if (kind === "physical") return new MeshPhysicalMaterial({ ...opts, clearcoat: 0.35, clearcoatRoughness: 0.38 });
  return new MeshStandardMaterial(opts);
}
function slabGeometry(): BufferGeometry { return look!.detailed && look!.budget.bevel > 0 ? roundGeo : plainGeo; }
function makeStone(color: number, emissive: number, intensity: number): Mesh {
  const mesh = new Mesh(slabGeometry(), newStoneMaterial(color, emissive, intensity));
  stones.push({ mesh, kind: stoneKind() });
  return mesh;
}
type Lit = MeshStandardMaterial | MeshLambertMaterial;
const lit = (m: Mesh): Lit => m.material as Lit;
/** Every stone mesh on the current tier's geometry and material model, keeping its colours. */
function refreshStone(): void {
  const segs = Math.max(1, look!.budget.bevel);
  if (segs !== roundSegs) {
    const old = roundGeo;
    roundGeo = new RoundedBoxGeometry(1, SLAB_H, 1, segs, 0.035);
    roundSegs = segs;
    old.dispose();
  }
  const kind = stoneKind();
  for (const s of stones) {
    s.mesh.geometry = slabGeometry();
    if (s.kind === kind) continue;
    const old = lit(s.mesh);
    s.mesh.material = newStoneMaterial(old.color.clone(), old.emissive.clone(), old.emissiveIntensity);
    s.kind = kind;
    old.dispose();
  }
}

// --- the sky dome (WGSL port of the browser build's SkyShader) ------------------------
const skyUniforms = {
  uTop: { value: new Color(0x2c3a5e) }, uBot: { value: new Color(0xe8a06a) },
  uGlow: { value: new Color(0xffd9a0) }, uSun: { value: KEY_DIR.clone() },
  uBands: { value: 1 },
  // The bands drift on the engine's clock (frame_time(), host API 1.49) less uOffset; while
  // nothing animates (low tier, Reduced motion) they hold at uFrozen. Written only on a change.
  uRun: { value: 0 }, uOffset: { value: 0 }, uFrozen: { value: 0 },
};
const SKY_FRAGMENT = `
fn fragment(f: Fragment) -> vec4f {
  let d = normalize(f.world - camera_position());
  let h = d.y;
  var col = mix(uniforms.uBot, uniforms.uTop, smoothstep(-0.02, 0.6, h));
  // Below the horizon: fall off into a deep dusk tone so the plinth reads.
  col = mix(col, uniforms.uTop * 0.55, 1.0 - smoothstep(-0.35, 0.0, h));
  // Warm horizon haze and a soft glow toward the key light.
  col = col + uniforms.uBot * 0.3 * exp(-abs(h) * 14.0);
  let sun = max(dot(d, normalize(uniforms.uSun)), 0.0);
  col = col + uniforms.uGlow * (pow(sun, 18.0) * 0.28 + pow(sun, 3.0) * 0.06);
  // Faint drifting cloud bands (static when animation is off).
  let a = atan2(d.z, d.x);
  let t = select(uniforms.uFrozen, frame_time() - uniforms.uOffset, uniforms.uRun > 0.5);
  var band = sin(a * 5.0 + t * 0.03 + sin(h * 14.0 + a * 2.0) * 1.3) * 0.5 + 0.5;
  band = band * smoothstep(0.02, 0.18, h) * (1.0 - smoothstep(0.25, 0.55, h));
  col = mix(col, col * 1.12 + uniforms.uBot * 0.05, band * 0.5 * uniforms.uBands);
  return vec4f(col, 1.0);
}`;
const SKY_FRAGMENT_SIMPLE = `
fn fragment(f: Fragment) -> vec4f {
  let d = normalize(f.world - camera_position());
  let h = d.y;
  var col = mix(uniforms.uBot, uniforms.uTop, smoothstep(-0.02, 0.6, h));
  col = mix(col, uniforms.uTop * 0.55, 1.0 - smoothstep(-0.35, 0.0, h));
  return vec4f(col, 1.0);
}`;
const skyDetailedMat = new ShaderMaterial({
  uniforms: skyUniforms, fragmentShader: SKY_FRAGMENT, side: BackSide, depthWrite: false, fog: false,
});
const skySimpleMat = new ShaderMaterial({
  uniforms: skyUniforms, fragmentShader: SKY_FRAGMENT_SIMPLE, side: BackSide, depthWrite: false, fog: false,
});
const skyDome = new Mesh(new SphereGeometry(150, 16, 8), skyDetailedMat);
skyDome.renderOrder = -10;
skyDome.frustumCulled = false;
skyDome.noAO = true;
/** Start or hold the sky's drift where it is (the clock is the engine's frame().time). */
function runSky(run: boolean): void {
  if ((skyUniforms.uRun.value > 0.5) === run) return;
  const now = engineFrame().time;
  if (run) skyUniforms.uOffset.value = now - skyUniforms.uFrozen.value;
  else skyUniforms.uFrozen.value = now - skyUniforms.uOffset.value;
  skyUniforms.uRun.value = run ? 1 : 0;
}

// --- gameplay objects --------------------------------------------------------------
// Still objects (host API 1.42 `movable`; from 1.49 the sync reads a still object's transform only
// when told it moved: matrixWorldNeedsUpdate): the placed slabs, the plinth, its inlay, the skyline.
const towerGroup = new Group();
towerGroup.movable = false;
const slabMeshes: Mesh[] = []; // one mesh per placed slab (pooled, hidden rather than disposed)
let movingSlab: Mesh;
let lastMovingGlow = -1;
// The moving slab's outline (the browser build's EdgesGeometry lines).
const edgeMat = new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false });
const edges = new InstancedMesh(new BoxGeometry(1, 1, 1), edgeMat, 12);
edges.noAO = true;
edges.visible = false;
const ghostMarker = new Mesh(new PlaneGeometry(1, 1).rotateX(-PI / 2),
  new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false }));
ghostMarker.visible = false;
ghostMarker.noAO = true;
// Clipped 2D overlap shadow directly under the moving slab on the top surface.
const dropShadowMat = new MeshBasicMaterial({ color: 0x090712, transparent: true, opacity: 0.44, depthWrite: false });
const dropShadow = new Mesh(new PlaneGeometry(1, 1).rotateX(-PI / 2), dropShadowMat);
dropShadow.visible = false;
dropShadow.noAO = true;
// Crisp 4-edge target footprint frame around the top slab so edges stay legible on dark themes.
const targetFrameMat = new MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.52, depthWrite: false });
const targetFrame = new InstancedMesh(new BoxGeometry(1, 1, 1), targetFrameMat, 4);
targetFrame.visible = false;
targetFrame.noAO = true;
// Expanding luminous perimeter shockwave on perfect placements and wins.
const ringMat = new MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0, depthWrite: false });
const perfectRing = new InstancedMesh(new BoxGeometry(1, 1, 1), ringMat, 4);
perfectRing.visible = false;
perfectRing.noAO = true;
let ringAnim: { x: number; y: number; z: number; w: number; d: number; t: number; dur: number; maxScale: number } | null = null;
// Hint band: marks the perfect-drop window on the travel axis.
const hintMat = new MeshBasicMaterial({ color: 0x9fffd0, transparent: true, opacity: 0, depthWrite: false });
const hintBand = new Mesh(new PlaneGeometry(1, 1).rotateX(-PI / 2), hintMat);
hintBand.noAO = true;
// Travel-axis guide rail: flashes along the full swing when Hint is explicitly triggered.
const axisRailMat = new MeshBasicMaterial({ color: 0x9fffd0, transparent: true, opacity: 0, depthWrite: false });
const axisRail = new Mesh(new PlaneGeometry(1, 1).rotateX(-PI / 2), axisRailMat);
axisRail.visible = false;
axisRail.noAO = true;
let hintOn = false;
let hintPulse = false;
const orbitRadius = Rules.ORBIT_RADIUS / MU;
const orbitGuide = new Mesh(new TorusGeometry(orbitRadius, 0.028, 5, 80).rotateX(-PI / 2),
  new MeshBasicMaterial({ color: 0x9fffe3, transparent: true, opacity: 0.8, depthWrite: false }));
orbitGuide.visible = false;
orbitGuide.noAO = true;
const crossingMark = new Mesh(new TorusGeometry(0.23, 0.026, 5, 32).rotateX(-PI / 2),
  new MeshBasicMaterial({ color: 0xffe7aa, depthTest: false, depthWrite: false }));
crossingMark.visible = false;
crossingMark.noAO = true;
const comparisonMat = new MeshBasicMaterial({ color: 0xadccff, transparent: true, opacity: 0.42, depthWrite: false });
const districtMat = new MeshStandardMaterial({ color: 0x827a91, roughness: 0.67 });
const lineBox = new BoxGeometry(1, 1, 1);
let comparisonMesh: InstancedMesh | null = null;
let comparisonCapacity = 0;
let districtMesh: InstancedMesh | null = null;
let districtCapacity = 0;
let districtCount = 0;
const groundMat = new MeshStandardMaterial({ color: 0x2f293d, roughness: 0.86, envMapIntensity: 0.3 });
const ground = new Mesh(new CylinderGeometry(10.5, 13, 1.2, 32), groundMat);
ground.position.y = -0.65;
ground.receiveShadow = true;
ground.movable = false;
// Stepped architectural dais beneath the foundation stone.
const daisMat = new MeshStandardMaterial({ color: 0x3b334c, roughness: 0.78, envMapIntensity: 0.35 });
const dais = new Mesh(new CylinderGeometry(4.0, 4.6, 0.14, 32), daisMat);
dais.position.y = -0.07;
dais.receiveShadow = true;
dais.movable = false;
// Luminous inlay rings on the plinth top (visible across tiers; blooms softly on high).
const rimGlowMat = new MeshBasicMaterial({ color: 0xffd9a0 });
const rimGlow = new Mesh(new TorusGeometry(9.8, 0.032, 4, 64), rimGlowMat);
rimGlow.rotation.x = -PI / 2;
rimGlow.position.y = -0.04;
rimGlow.noAO = true;
rimGlow.movable = false;
const rimInnerMat = new MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.22, depthWrite: false });
const rimInner = new Mesh(new TorusGeometry(5.6, 0.022, 4, 48), rimInnerMat);
rimInner.rotation.x = -PI / 2;
rimInner.position.y = -0.035;
rimInner.noAO = true;
rimInner.movable = false;

interface Debris { mesh: Mesh; active: boolean; vx: number; vy: number; vz: number }
const debris: Debris[] = [];
const flashing = new Set<Mesh>();

// --- skyline -------------------------------------------------------------------------
let skyline: InstancedMesh | null = null;
let skylineKey = "";
let windowTex: DataTexture | null = null;
/** Procedural lit windows (64 × 128, sRGB bytes), deterministic. */
function windowTexture(): DataTexture {
  if (windowTex) return windowTex;
  const w = 64, h = 128;
  const px = new Uint8Array(w * h * 4);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const rnd = mulberry(0x77aa);
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 6; col++) {
      if (rnd() >= 0.3) continue;
      const v = 140 + Math.floor(rnd() * 115);
      for (let y = 4 + row * 8; y < 8 + row * 8; y++) {
        for (let x = 5 + col * 10; x < 10 + col * 10; x++) {
          const o = (y * w + x) * 4;
          px[o] = v; px[o + 1] = Math.floor(v * 0.85); px[o + 2] = Math.floor(v * 0.6);
        }
      }
    }
  }
  windowTex = new DataTexture(px, w, h);
  windowTex.colorSpace = SRGBColorSpace;
  return windowTex;
}
// Windows on the sides only (the browser build gave roofs a material without them).
const ROOF_HOOK: MaterialHooks = {
  surface: `
fn surface(s: Surface) -> Surface {
  var o = s;
  o.emissive = s.emissive * (1.0 - step(0.5, abs(s.normal.y)));
  return o;
}`,
};
function buildSkyline(): void {
  if (!look) return;
  const detailed = look.detailed;
  const count = look.budget.skyline;
  if (skyline) { scene.remove(skyline); skyline.material.dispose(); skyline.geometry.dispose(); }
  const rng = decor ?? { next: mulberry(0x51c7) };
  const baseCol = new Color(theme ? theme.skyline! : 0x3a3450).lerp(new Color(theme ? theme.skyTop! : 0x2c3a5e), 0.35);
  const mat = new MeshStandardMaterial({ color: baseCol, roughness: 0.9 });
  if (detailed) {
    mat.emissiveMap = windowTexture();
    mat.emissive.set(theme ? theme.glow! : 0xffd9a0);
    mat.emissiveIntensity = 0.55;
    mat.hooks = ROOF_HOOK;
  }
  const inst = new InstancedMesh(new BoxGeometry(1, 1, 1), mat, count);
  inst.movable = false;
  const baseDepth = 26;
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * PI * 2 + rng.next() * 0.06;
    const r = 34 + rng.next() * 20;
    const h = -1.2 + rng.next() * 4.8;
    const totalH = h + baseDepth;
    _m.makeScale(1.4 + rng.next() * 2.0, totalH, 1.4 + rng.next() * 2.0);
    _m.setPosition(Math.cos(ang) * r, h - totalH / 2, Math.sin(ang) * r);
    inst.setMatrixAt(i, _m);
  }
  inst.instanceMatrix.needsUpdate = true;
  skyline = inst;
  skylineKey = `${detailed}:${count}`;
  scene.add(inst);
}

// --- stars and motes -----------------------------------------------------------------
let dotTex: DataTexture | null = null;
/** A soft round point (the browser build's smoothstep(0.5, 0.05, d) disc). */
function dotTexture(): DataTexture {
  if (dotTex) return dotTex;
  const n = 32;
  const px = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = Math.hypot((x + 0.5) / n - 0.5, (y + 0.5) / n - 0.5);
      const t = Math.min(1, Math.max(0, (0.5 - d) / 0.45));
      const a = Math.round(t * t * (3 - 2 * t) * 255);
      const o = (y * n + x) * 4;
      px[o] = px[o + 1] = px[o + 2] = 255;
      px[o + 3] = a;
    }
  }
  dotTex = new DataTexture(px, n, n);
  return dotTex;
}
// Stars lie where the seed puts them, whichever count the level asks for.
const starAt = new Float32Array(STAR_MAX * 3);
{
  const rnd = mulberry(0x5ba1);
  for (let i = 0; i < STAR_MAX; i++) {
    const ang = rnd() * PI * 2, r = 60 + rnd() * 60;
    starAt[i * 3] = Math.cos(ang) * r;
    starAt[i * 3 + 1] = 12 + Math.pow(rnd(), 0.7) * 70;
    starAt[i * 3 + 2] = Math.sin(ang) * r;
    rnd(); // once each star's phase: the rest of the sequence stays
  }
}
const starMat = new PointsMaterial({ map: dotTexture(), size: 0.5, color: 0xdfe6ff, opacity: 0.85, transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false });
const STAR_LIFE = 3600; // the longest life an emitter gives; setStars starts them again before it ends
const stars = new GPUParticleEmitter({ capacity: STAR_MAX, material: starMat, seed: 0x5ba1, space: "local", life: STAR_LIFE });
let starAge = 0;
/** `count` stars, twinkling 1 − 0.55·w at 0.19–0.51 Hz, or steady when nothing animates. */
function setStars(count: number, twinkling: boolean): void {
  stars.visible = count > 0;
  stars.clear();
  starAge = 0;
  stars.set({ twinkle: twinkling ? { frequency: [0.19, 0.51], opacity: 0.55 } : null });
  for (let i = 0; i < count; i++) {
    stars.burst(1, [starAt[i * 3]!, starAt[i * 3 + 1]!, starAt[i * 3 + 2]!]);
    if (i % 256 === 255) stars.prewarm(0.001); // a step takes at most 256 waiting bursts, the rest are dropped
  }
}
const moteMat = new PointsMaterial({ map: dotTexture(), size: 0.12, color: 0xffd9a0, opacity: 0.55, transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false });
// The motes rise round the tower top, in a band that follows the camera (frame()).
const motes = new GPUParticleEmitter({
  capacity: MOTE_MAX, material: moteMat, seed: 0x5ba1, space: "local", shape: "box", extent: [4.4, 3.5, 4.4],
});
let motesWarmIn = 0;
/** Rising, or still under reduced motion; `count` motes alive at once. */
function setMotes(count: number): void {
  motes.visible = count > 0;
  motes.clear();
  if (!count) { motes.set({ rate: 0 }); return; }
  motes.set(reducedMotion
    ? { velocity: [0, 0, 0], velocitySpread: 0, life: 3600, rate: 0 }
    : { velocity: [0, 0.35, 0], velocitySpread: [0.07, 0.175, 0.07], life: [6, 14], rate: count / 10 });
  if (reducedMotion) motes.burst(count);
  else motesWarmIn = 2; // set() reaches the emitter at the scene's sync, prewarm runs at once: after that
}
stars.frustumCulled = false;

// --- environment ---------------------------------------------------------------------
let envTex: Texture | null = null;
/** The page's RoomEnvironment(renderer) through PMREM (sigma 0.04), made once. */
function buildEnvironment(): void {
  if (envTex) return;
  try {
    const envRoom = new RoomEnvironment(renderer); envRoom.position.y = 0; /* the page's three (pre-r183) builds the room at the origin */ envTex = new PMREMGenerator(renderer).fromScene(envRoom, 0.04).texture;
  } catch (e) {
    console.warn("environment:", e instanceof Error ? e.message : String(e));
  }
}
/** three r160 scaled scene.environment by each material's envMapIntensity; the
 * engine follows r163+, so the stones and the ground take the room as their own envMap. */
function applyEnvMaps(): void {
  const env = look?.reflections ? envTex : null;
  const mats: Material[] = [groundMat, ...stones.map((st) => st.mesh.material as Material)];
  for (const m of mats) if (m instanceof MeshStandardMaterial) m.envMap = env;
}

// --- building ------------------------------------------------------------------------
function build(): void {
  built = true;
  scene.add(hemi, keyLight, keyLight.target, rimLight, skyDome, towerGroup, edges, ghostMarker, dropShadow, targetFrame, perfectRing, hintBand, axisRail, orbitGuide, crossingMark, ground, dais, rimGlow, rimInner, stars, motes);
  // Moving slab: brighter emissive + outline edges (selection language).
  movingSlab = makeStone(0xffffff, 0xffffff, 0.55);
  movingSlab.visible = false;
  scene.add(movingSlab);
  renderer.camera = camera;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  new TextureLoader().loadAsync("assets/slab-stone.webp").then((tex) => {
    tex.colorSpace = SRGBColorSpace;
    tex.wrapS = tex.wrapT = RepeatWrapping;
    tex.anisotropy = 4;
    stoneTex = tex;
    for (const s of stones) lit(s.mesh).map = tex;
  }, () => { /* no texture: the flat stone remains */ });
}

/** The look for the frame's graphics level; cheap when nothing changed. */
export function applyLook(next: Look): void {
  if (look && JSON.stringify(look) === JSON.stringify(next)) return;
  look = next;
  if (!built) build();
  const shadows = next.shadows > 0;
  renderer.shadowMap.enabled = shadows;
  keyLight.castShadow = shadows;
  // Since minor 23 the engine keeps the game's mapSize whatever the level, so the level's size is set here.
  if (shadows) {
    keyLight.shadow.mapSize = next.shadows;
    keyLight.shadow.penumbra = next.detailed ? { angle: 0.7, maxRadius: 0.6 } : null;
  } else {
    keyLight.shadow.penumbra = null;
  }
  for (const s of stones) { s.mesh.castShadow = shadows; s.mesh.receiveShadow = true; }
  if (next.reflections) {
    buildEnvironment();
    scene.environment = envTex;
    hemi.intensity = 0.6;
  } else {
    scene.environment = null;
    hemi.intensity = 0.95;
  }
  refreshStone();
  applyEnvMaps();
  applyBackground();
  if (skylineKey !== `${next.detailed}:${next.budget.skyline}`) buildSkyline();
  setStars(starCount(next), next.animated && !reducedMotion);
  setMotes(moteCount(next));
  // Post effects, as the browser build's composer chain, with the level's effects (levelSettings()):
  // which run, AO's resolution and samples, bloom's resolution. Full-resolution AO (the engine's
  // "high") takes the browser's Ultra denoise radius.
  const ao = next.ao, full = !!ao && ao.resolution >= 1;
  renderer.ao = ao && {
    blendIntensity: 0.7, radius: 0.6, distanceExponent: 1.5, thickness: 1.0, scale: 1.0,
    samples: ao.samples, resolution: ao.resolution,
    denoise: { lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: full ? 6 : 4, rings: 2, samples: ao.denoiseSamples, radiusExponent: 2 },
  };
  // High threshold: only the emissive moving slab, perfect glows and the rim inlay bloom.
  // the page's r160 UnrealBloomPass exactly (model "r160", strength 0.32 as written)
  renderer.bloom = next.bloom === null ? null : { model: "r160", strength: 0.32, radius: 0.4, threshold: 0.92, resolution: next.bloom };
  // The browser build's grade ShaderPass after OutputPass: a gentle S-curve
  // (contrastCurve "s", 0.18 of c²(3−2c)), saturation 1.1,
  // cool shadows / warm highlights, and the vignette.
  renderer.grade = next.grade ? {
    space: "display", contrastCurve: "s", contrast: 0.18, saturation: 1.1,
    shadows: [0.97, 0.98, 1.04], highlights: [1.03, 1.0, 0.97], split: [0.2, 0.8],
    vignette: { amount: 0.24, inner: 0.4, outer: 0.9 },
  } : null;
  renderer.antialias = next.antialias;
  renderer.motionBlur = next.bloom !== null ? { intensity: 0.25, samples: 8, maxPixels: 16, targetFps: 60, camera: false } : null;
}

function applyBackground(): void {
  const detailed = !!look?.detailed;
  skyDome.visible = true;
  skyDome.material = detailed ? skyDetailedMat : skySimpleMat;
  scene.background = null;
  rimGlow.visible = true;
  rimLight.visible = detailed;
}

export function setTheme(palette: Palette, decorRng: RngStream | null): void {
  theme = palette;
  decor = decorRng;
  if (!built) return;
  scene.fog = new Fog(palette.skyBot!, 26, 90);
  hemi.color.set(palette.skyBot!);
  keyLight.color.set(palette.key!);
  rimLight.color.set(palette.skyTop!).lerp(new Color(0xbfd8ff), 0.6);
  groundMat.color.set(palette.ground!).lerp(new Color(palette.stone!), 0.22);
  daisMat.color.set(palette.ground!).lerp(new Color(palette.stone!), 0.34);
  const m = lit(movingSlab);
  m.color.set(palette.glow!);
  m.emissive.set(palette.glow!);
  m.emissiveIntensity = 0.5;
  lastMovingGlow = -1;
  edgeMat.color.set(palette.glow!);
  (ghostMarker.material as MeshBasicMaterial).color.set(palette.glow!);
  targetFrameMat.color.set(palette.glow!);
  ringMat.color.set(palette.glow!);
  rimGlowMat.color.set(palette.glow!).multiplyScalar(1.15);
  rimInnerMat.color.set(palette.glow!);
  skyUniforms.uTop.value.set(palette.skyTop!);
  skyUniforms.uBot.value.set(palette.skyBot!);
  skyUniforms.uGlow.value.set(palette.glow!);
  moteMat.color.set(palette.glow!);
  for (let i = 0; i < slabMeshes.length; i++) {
    lit(slabMeshes[i]!).color.copy(slabTone(i));
    lit(slabMeshes[i]!).emissive.set(palette.glow!);
  }
  const debrisCol = new Color(palette.stone!).lerp(new Color(palette.stoneDark!), 0.5);
  for (const d of debris) lit(d.mesh).color.copy(debrisCol);
  applyBackground();
  buildSkyline();
}

export function setReducedMotion(on: boolean): void {
  if (on === reducedMotion) return;
  reducedMotion = on;
  if (look) { setMotes(moteCount(look)); setStars(starCount(look), look.animated && !on); }
}
export function setHintVisible(on: boolean, pulsing = false): void {
  hintOn = on;
  hintPulse = on && pulsing;
  hintMat.opacity = on ? (pulsing ? 0.68 : 0.30) : 0;
  hintBand.visible = on;
  axisRail.visible = hintPulse;
  if (!hintPulse) axisRailMat.opacity = 0;
}

/** A recorded tower stays frozen during the attempt, including after a new best. */
export function setComparison(record: TowerRecord | null): void {
  districtCount = 0;
  if (districtMesh) districtMesh.visible = false;
  if (record === comparison) return;
  comparison = record;
  if (!record?.slabs.length) {
    if (comparisonMesh) comparisonMesh.visible = false;
    return;
  }
  const required = record.slabs.length * 12;
  if (!comparisonMesh || required > comparisonCapacity) {
    if (comparisonMesh) scene.remove(comparisonMesh);
    comparisonCapacity = Math.max(comparisonCapacity * 2, required);
    comparisonMesh = new InstancedMesh(lineBox, comparisonMat, comparisonCapacity);
    comparisonMesh.noAO = true;
    scene.add(comparisonMesh);
  }
  const outline = comparisonMesh;
  outline.count = required;
  for (let i = 0; i < record.slabs.length; i++) {
    const s = record.slabs[i]!;
    forSlabEdges(new Vector3(s.x / MU - 3.0, i * SLAB_H + SLAB_H / 2, s.z / MU + 1.2), s.w / MU, s.d / MU,
      0.018, (edge, matrix) => outline.setMatrixAt(i * 12 + edge, matrix));
  }
  outline.instanceMatrix.needsUpdate = true;
}

function syncDistrict(spires: Slab[][]): void {
  if (spires.length === districtCount) return;
  districtCount = spires.length;
  if (!spires.length) {
    if (districtMesh) districtMesh.visible = false;
    return;
  }
  const count = spires.reduce((total, spire) => total + spire.length, 0);
  if (!districtMesh || count > districtCapacity) {
    if (districtMesh) scene.remove(districtMesh);
    districtCapacity = Math.max(districtCapacity * 2, count);
    districtMesh = new InstancedMesh(plainGeo, districtMat, districtCapacity);
    scene.add(districtMesh);
  }
  districtMesh.count = count;
  districtMesh.visible = true;
  let slot = 0;
  spires.forEach((spire, i) => {
    const offX = i === 0 ? -2.7 : 1.5;
    const offZ = i === 0 ? 1.5 : -2.7;
    spire.forEach((slab, level) => {
      _m.makeScale(slab.w / MU, 1, slab.d / MU);
      _m.setPosition(offX + slab.x / MU, level * SLAB_H + SLAB_H / 2, offZ + slab.z / MU);
      districtMesh!.setMatrixAt(slot++, _m);
    });
  });
  districtMesh.instanceMatrix.needsUpdate = true;
}

// --- state → scene -----------------------------------------------------------------
/** The tower, the moving slab (closed-form position + interpolation alpha in ticks). */
export function syncState(state: State, alpha: number): void {
  if (!built || !look) return;
  lastState = state;
  syncDistrict(state.completedSpires ?? []);
  if (comparisonMesh) comparisonMesh.visible = !!comparison;
  framedWidth = state.cfg.motion === "orbit" || state.completedSpires || comparison ? 8.2 : 7.0;
  const level = state.slabs.length;
  while (slabMeshes.length < level) {
    const mesh = makeStone(theme ? theme.stone! : 0xbfb4a6, theme ? theme.glow! : 0xffd9a0, 0.12);
    mesh.castShadow = look.shadows > 0;
    mesh.receiveShadow = true;
    towerGroup.add(mesh);
    slabMeshes.push(mesh);
  }
  for (let i = 0; i < slabMeshes.length; i++) {
    const mesh = slabMeshes[i]!;
    if (i >= level) { mesh.visible = false; continue; }
    const s = state.slabs[i]!;
    mesh.visible = true;
    // A still slab moves only when the tower changes (a drop, an undo, a new round): say so then.
    const x = s.x / MU, y = i * SLAB_H + SLAB_H / 2, z = s.z / MU, sx = s.w / MU, sz = s.d / MU;
    const p = mesh.position, k = mesh.scale;
    if (p.x !== x || p.y !== y || p.z !== z || k.x !== sx || k.z !== sz) {
      k.set(sx, 1, sz);
      p.set(x, y, z);
      mesh.matrixWorldNeedsUpdate = true;
      lit(mesh).color.copy(slabTone(i));
    }
    // Don't stomp an in-flight placement flash.
    if (!flashing.has(mesh)) lit(mesh).emissiveIntensity = s.perfect && i > 0 ? 0.45 : 0.12;
  }

  if (state.pending && !state.terminal) {
    const t = state.tick + alpha;
    const top = state.slabs[level - 1]!;
    const tick = Math.floor(t);
    const pos = Rules.positionAt(state.cfg, state.pending, level, tick, top);
    const next = Rules.positionAt(state.cfg, state.pending, level, tick + 1, top);
    const subTick = t - tick;
    const orbit = state.pending.axis === "orbit";
    const sx = top.w / MU, sz = top.d / MU;
    const y = level * SLAB_H + SLAB_H / 2 + 0.28;
    movingSlab.visible = true;
    movingSlab.scale.set(sx, 1, sz);
    movingSlab.position.set((pos.x + (next.x - pos.x) * subTick) / MU, y, (pos.z + (next.z - pos.z) * subTick) / MU);
    const glow = state.pending.keystone ? 0xffd166 : theme?.glow ?? 0xffd9a0;
    if (lastMovingGlow !== glow) {
      lastMovingGlow = glow;
      lit(movingSlab).color.set(glow);
      lit(movingSlab).emissive.set(glow);
      edgeMat.color.set(state.pending.keystone ? 0xfff0a3 : glow);
    }
    placeEdges(movingSlab.position, sx, sz);

    ghostMarker.visible = true;
    ghostMarker.scale.set(sx, 1, sz);
    ghostMarker.position.set(top.x / MU, level * SLAB_H + 0.014, top.z / MU);

    // Clipped 2D overlap shadow on the top slab showing exact landing area.
    const topL = top.x / MU - sx / 2, topR = top.x / MU + sx / 2;
    const topF = top.z / MU - sz / 2, topB = top.z / MU + sz / 2;
    const mvL = movingSlab.position.x - sx / 2, mvR = movingSlab.position.x + sx / 2;
    const mvF = movingSlab.position.z - sz / 2, mvB = movingSlab.position.z + sz / 2;
    const ovL = Math.max(topL, mvL), ovR = Math.min(topR, mvR);
    const ovF = Math.max(topF, mvF), ovB = Math.min(topB, mvB);
    if (ovR > ovL && ovB > ovF) {
      dropShadow.visible = true;
      dropShadow.scale.set(ovR - ovL, 1, ovB - ovF);
      dropShadow.position.set((ovL + ovR) / 2, level * SLAB_H + 0.02, (ovF + ovB) / 2);
    } else {
      dropShadow.visible = false;
    }

    // Crisp 4-edge perimeter outline around the landing top slab for dark-theme alignment.
    placeFrame(targetFrame, top.x / MU, level * SLAB_H + 0.018, top.z / MU, sx, sz, 0.022, 0.016);
    targetFrame.visible = true;

    // Hint band across the travel axis, width = 2 × eps, extending past the slab so the hovering block never hides it.
    const eps = state.cfg.eps / MU;
    hintBand.scale.set(state.pending.axis === "z" ? sx + 0.55 : eps * 2, 1, state.pending.axis === "x" ? sz + 0.55 : eps * 2);
    hintBand.position.set(top.x / MU, level * SLAB_H + 0.032, top.z / MU);
    hintBand.visible = hintOn;
    // Travel-axis guide rail: spans the full ±2.5 swing when Hint is explicitly tapped/pressed.
    if (hintPulse && !orbit) {
      axisRail.scale.set(state.pending.axis === "x" ? 5.2 : 0.09, 1, state.pending.axis === "z" ? 5.2 : 0.09);
      axisRail.position.set(top.x / MU, level * SLAB_H + 0.026, top.z / MU);
      axisRail.visible = true;
    } else {
      axisRail.visible = false;
    }
    // When hints are visibly active, shimmer the band & target frame at the exact perfect-window crossing.
    const inHintWindow = hintOn && Math.abs(movingSlab.position.x - top.x / MU) <= eps && Math.abs(movingSlab.position.z - top.z / MU) <= eps;
    const isGreenTheme = theme?.stone === 0xa4b0ac;
    const baseHintCol = isGreenTheme ? 0xffe49e : 0x9fffd0;
    hintMat.color.set(inHintWindow ? 0xfff7d6 : baseHintCol);
    axisRailMat.color.set(inHintWindow ? 0xfff7d6 : baseHintCol);
    targetFrameMat.opacity = inHintWindow ? 0.96 : 0.52;
    if (hintOn && !hintPulse) hintMat.opacity = inHintWindow ? 0.68 : 0.30;
    orbitGuide.visible = crossingMark.visible = orbit;
    if (orbit) {
      orbitGuide.position.set(top.x / MU + orbitRadius, y - 0.08, top.z / MU);
      crossingMark.position.set(top.x / MU, y - 0.07, top.z / MU);
    }
  } else {
    movingSlab.visible = false;
    edges.visible = false;
    ghostMarker.visible = false;
    dropShadow.visible = false;
    targetFrame.visible = false;
    hintBand.visible = false;
    axisRail.visible = false;
    orbitGuide.visible = crossingMark.visible = false;
  }
  // Camera: rise with the tower via the critically damped spring.
  camTargetY = 2.4 + Math.max(0, level - 4) * SLAB_H;
  if (level !== shadowLevel) fitShadow(level);
}

/** No round: hide the round's objects (the title, the menus). */
export function clearRound(): void {
  for (const m of slabMeshes) m.visible = false;
  movingSlab.visible = edges.visible = ghostMarker.visible = dropShadow.visible = targetFrame.visible = hintBand.visible = axisRail.visible = false;
  perfectRing.visible = false;
  ringAnim = null;
  orbitGuide.visible = crossingMark.visible = false;
  if (comparisonMesh) comparisonMesh.visible = false;
  if (districtMesh) districtMesh.visible = false;
  framedWidth = 0;
  for (const d of debris) { d.active = false; d.mesh.visible = false; }
  camTargetY = 2.4;
}

/** Shows a calm 3-slab preview spire on the central dais for the Slab Materials screen. */
export function showMaterialPreview(): void {
  if (!built || !look) return;
  clearRound();
  while (slabMeshes.length < 3) {
    const mesh = makeStone(theme ? theme.stone! : 0xbfb4a6, theme ? theme.glow! : 0xffd9a0, 0.12);
    mesh.castShadow = look.shadows > 0;
    mesh.receiveShadow = true;
    towerGroup.add(mesh);
    slabMeshes.push(mesh);
  }
  const sizes = [2.2, 2.0, 1.8];
  for (let i = 0; i < 3; i++) {
    const m = slabMeshes[i]!;
    m.visible = true;
    m.scale.set(sizes[i]!, 1, sizes[i]!);
    m.position.set(0, i * SLAB_H + SLAB_H / 2, 0);
    m.matrixWorldNeedsUpdate = true;
    lit(m).color.copy(slabTone(i));
    lit(m).emissive.set(theme ? theme.glow! : 0xffd9a0);
    lit(m).emissiveIntensity = i === 2 ? 0.48 : 0.14;
  }
  camTargetY = 0.2;
}

const EDGE_T = 0.014;
function placeEdges(c: Vector3, w: number, d: number): void {
  forSlabEdges(c, w, d, EDGE_T, (i, matrix) => edges.setMatrixAt(i, matrix));
  edges.instanceMatrix.needsUpdate = true;
  edges.visible = true;
}

function forSlabEdges(c: Vector3, w: number, d: number, thickness: number, putEdge: (i: number, matrix: Matrix4) => void): void {
  const h = SLAB_H;
  let i = 0;
  const put = (x: number, y: number, z: number, sx: number, sy: number, sz: number): void => {
    _m.makeScale(sx, sy, sz);
    _m.setPosition(c.x + x, c.y + y, c.z + z);
    putEdge(i++, _m);
  };
  for (const sy of [-1, 1]) for (const sz of [-1, 1]) put(0, (sy * h) / 2, (sz * d) / 2, w + thickness, thickness, thickness);
  for (const sy of [-1, 1]) for (const sx of [-1, 1]) put((sx * w) / 2, (sy * h) / 2, 0, thickness, thickness, d + thickness);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) put((sx * w) / 2, 0, (sz * d) / 2, thickness, h + thickness, thickness);
}

// --- event effects (pooled, bounded, event-tiered) ----------------------------------------
export function playEvents(events: RulesEvent[]): void {
  if (!built || !look) return;
  for (const ev of events) {
    if (ev.type === "trim") {
      spawnDebris(ev);
      if (!reducedMotion) shakeAmp = Math.min(0.06, 0.02 + (ev.size ?? 0) / 40000);
    } else if (ev.type === "place") {
      if (ev.perfect) {
        flashTop(1.2);
        if (!reducedMotion) triggerPerfectRing(1.65, 0.55);
      }
    } else if (ev.type === "miss") {
      spawnMissDebris(ev);
      if (!reducedMotion) shakeAmp = 0.08;
    } else if (ev.type === "win") {
      shakeAmp = 0;
      flashTop(2.2);
      if (!reducedMotion) triggerPerfectRing(2.15, 0.8);
    }
  }
}

function triggerPerfectRing(maxScale: number, dur: number): void {
  if (!lastState || lastState.slabs.length < 2) return;
  const i = lastState.slabs.length - 1;
  const s = lastState.slabs[i]!;
  ringAnim = { x: s.x / MU, y: i * SLAB_H + SLAB_H / 2, z: s.z / MU, w: s.w / MU, d: s.d / MU, t: 0, dur, maxScale };
  perfectRing.visible = true;
}

function placeFrame(inst: InstancedMesh, x: number, y: number, z: number, w: number, d: number, thick: number, h: number): void {
  _m.makeScale(w + thick, h, thick); _m.setPosition(x, y, z - d / 2); inst.setMatrixAt(0, _m);
  _m.makeScale(w + thick, h, thick); _m.setPosition(x, y, z + d / 2); inst.setMatrixAt(1, _m);
  _m.makeScale(thick, h, d + thick); _m.setPosition(x - w / 2, y, z); inst.setMatrixAt(2, _m);
  _m.makeScale(thick, h, d + thick); _m.setPosition(x + w / 2, y, z); inst.setMatrixAt(3, _m);
  inst.instanceMatrix.needsUpdate = true;
}

function updatePerfectRing(dt: number): void {
  if (!ringAnim) return;
  ringAnim.t += dt;
  const u = Math.min(1, ringAnim.t / ringAnim.dur);
  if (u >= 1) {
    ringAnim = null;
    perfectRing.visible = false;
    return;
  }
  const ease = 1 - Math.pow(1 - u, 3);
  const scale = 1 + (ringAnim.maxScale - 1) * ease;
  ringMat.opacity = 0.92 * (1 - u);
  placeFrame(perfectRing, ringAnim.x, ringAnim.y, ringAnim.z, ringAnim.w * scale, ringAnim.d * scale, 0.055 * (1 - 0.5 * u), 0.04);
}

function flashTop(strength: number): void {
  const n = lastState ? lastState.slabs.length : 0;
  const mesh = slabMeshes[n - 1];
  if (!mesh || !mesh.visible) return;
  const base = lastState!.slabs[n - 1]!.perfect ? 0.45 : 0.12;
  const m = lit(mesh);
  m.emissiveIntensity = strength;
  flashing.add(mesh);
  // easeOutExpo over 1.1 s is the browser build's decay, 0.9 a 60 Hz frame.
  tween(m, { emissiveIntensity: base }, { duration: 1.1, easing: "easeOutExpo", onComplete: () => { flashing.delete(mesh); } });
}

function acquireDebris(): Debris | null {
  if (!look) return null;
  let d = debris.find((x) => !x.active);
  if (!d) {
    if (debris.length >= look.budget.debris) return null; // pooled cap from the budget
    const mesh = makeStone(theme ? theme.stoneDark! : 0x8a8078, 0x000000, 0);
    mesh.castShadow = look.shadows > 0;
    scene.add(mesh);
    d = { mesh, active: false, vx: 0, vy: 0, vz: 0 };
    debris.push(d);
  }
  return d;
}

function spawnDebris(ev: RulesEvent): void {
  if (!lastState) return;
  const d = acquireDebris();
  if (!d) return;
  const s = lastState.slabs[lastState.slabs.length - 1]!;
  const size = (ev.size ?? 0) / MU;
  const side = ev.side ?? 1;
  lit(d.mesh).color.set(theme ? theme.stone! : 0xbfb4a6).lerp(new Color(theme ? theme.stoneDark! : 0x8a8078), 0.5);
  lit(d.mesh).emissive.set(theme ? theme.glow! : 0xffd9a0);
  lit(d.mesh).emissiveIntensity = 0.08;
  d.active = true;
  d.vx = ev.axis === "x" ? side * 2.0 : 0;
  d.vz = ev.axis === "z" ? side * 2.0 : 0;
  d.vy = 1.0;
  d.mesh.visible = true;
  d.mesh.rotation.set(0, 0, 0);
  if (ev.axis === "x") d.mesh.scale.set(size, 1, s.d / MU);
  else d.mesh.scale.set(s.w / MU, 1, size);
  d.mesh.position.set(ev.axis === "x" ? (ev.center ?? 0) / MU : s.x / MU, (ev.level ?? 0) * SLAB_H + SLAB_H / 2,
    ev.axis === "z" ? (ev.center ?? 0) / MU : s.z / MU);
}

/** A missed slab or rejected keystone visibly sails past the spire and tumbles into the mist. */
function spawnMissDebris(ev: RulesEvent): void {
  if (!lastState) return;
  const d = acquireDebris();
  if (!d) return;
  const top = lastState.slabs[lastState.slabs.length - 1]!;
  const dir = (ev.offset ?? 1) >= 0 ? 1 : -1;
  if (ev.keystone) {
    // Muted bronze so the tumbling rejected keystone never competes with the freshly spawned live gold keystone.
    lit(d.mesh).color.set(0x8a6d3b);
    lit(d.mesh).emissive.set(0xffd166);
    lit(d.mesh).emissiveIntensity = 0.08;
  } else {
    lit(d.mesh).color.set(theme ? theme.stone! : 0xbfb4a6).lerp(new Color(theme ? theme.stoneDark! : 0x8a8078), 0.5);
    lit(d.mesh).emissive.set(theme ? theme.glow! : 0xffd9a0);
    lit(d.mesh).emissiveIntensity = 0.1;
  }
  d.active = true;
  d.vx = ev.axis === "z" ? 0 : dir * 2.4;
  d.vz = ev.axis === "z" ? dir * 2.4 : 0;
  d.vy = 0.85;
  d.mesh.visible = true;
  d.mesh.rotation.set(0, 0, 0);
  d.mesh.scale.set(top.w / MU, 1, top.d / MU);
  const px = ev.axis === "x" ? (ev.pos ?? top.x) / MU : top.x / MU;
  const pz = ev.axis === "z" ? (ev.pos ?? top.z) / MU : top.z / MU;
  d.mesh.position.set(px, (ev.level ?? lastState.slabs.length) * SLAB_H + SLAB_H / 2 + 0.28, pz);
}

// --- per frame ---------------------------------------------------------------------------
export function frame(dtRaw: number): void {
  if (!built || !look) return;
  const dt = Math.min(0.1, Math.max(0, dtRaw));
  // Critically damped spring toward camTargetY (interruptible, dt-based).
  const k = 10, c = 2 * Math.sqrt(k);
  const f = -k * (camY - camTargetY) - c * camVy;
  camVy += f * dt; camY += camVy * dt;
  if (reducedMotion) { camY = camTargetY; camVy = 0; }
  let sx = 0, sz = 0;
  if (shakeAmp > 0.0005 && !reducedMotion) {
    shakeT += dt * 40;
    sx = Math.sin(shakeT * 1.3) * shakeAmp;
    sz = Math.cos(shakeT * 1.7) * shakeAmp;
    shakeAmp *= Math.pow(0.02, dt); // fast decay
  }
  // Minor 20+: the camera keeps its own aspect (three's resize set it).
  const fr = engineFrame();
  if (fr.width > 0 && fr.height > 0 && Math.abs(camera.aspect - fr.width / fr.height) > 1e-6) {
    camera.aspect = fr.width / fr.height;
    camera.updateProjectionMatrix();
  }
  const aspect = camera.aspect;
  const extraDistance = framedWidth ? Math.max(0, framedWidth / Math.max(0.42, aspect) - 8.5) : 0;
  const portrait = framedWidth && aspect < 0.8;
  const dist = FRAMING.dist + extraDistance;
  camera.position.set(Math.sin(FRAMING.angle) * dist + sx, camY + FRAMING.rise, Math.cos(FRAMING.angle) * dist + sz);
  camera.lookAt(0, camY - FRAMING.lookDrop + (portrait ? 0.45 : 0), 0);

  // Expanding perfect shockwave ring.
  updatePerfectRing(dt);

  // Debris falls under gravity and tumbles.
  for (const d of debris) {
    if (!d.active) continue;
    d.vy -= 9.8 * dt;
    d.mesh.position.x += d.vx * dt;
    d.mesh.position.z += d.vz * dt;
    d.mesh.position.y += d.vy * dt;
    if (!reducedMotion) {
      d.mesh.rotation.x += 2.6 * dt;
      d.mesh.rotation.z += 1.4 * dt;
    }
    if (d.mesh.position.y < -2.5) { d.active = false; d.mesh.visible = false; }
  }

  // Ambient motion: sky bands drift, stars twinkle, motes rise, the moving slab breathes.
  const animate = look.animated && !reducedMotion;
  if (animate) time += dt;
  skyDome.position.copy(camera.position);
  runSky(animate);
  const bands = look.animated ? 1 : 0;
  if (skyUniforms.uBands.value !== bands) skyUniforms.uBands.value = bands;
  starAge += Math.max(0, dtRaw);
  if (starAge > STAR_LIFE - 60) setStars(starCount(look), animate);
  if (motesWarmIn > 0 && --motesWarmIn === 0) motes.prewarm(14); // as if it had been rising all along
  motes.position.y = camY - 0.5;
  if (movingSlab.visible && !flashing.size) lit(movingSlab).emissiveIntensity = animate ? 0.5 + 0.1 * Math.sin(time * 3.2) : 0.5;
  if (hintOn && hintPulse) {
    const wave = Math.abs(Math.sin(engineFrame().time * 8));
    hintMat.opacity = 0.62 + 0.30 * wave;
    axisRailMat.opacity = 0.28 + 0.24 * wave;
  }
}
