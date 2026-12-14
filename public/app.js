// FrameZero Studio — Main Application (Three.js r170 + Cinema Optical Engine)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

import { SENSORS, ASPECTS, BASIC_PALETTE, nextPillIdentity, RIGS, CAMERA_MOVES, buildMoveKeyframes, safeName, repairProject, captureMoveFrom, applySavedMoveTo, activeCuts, setDuration } from './presets.js';
import { evaluateCameraAt, evaluateObjectPos, runPhysicsAudit, syncMoveKeys, limitsFor, cameraUpAt, smootherstep, momentStatus, rigRegionAt, rigAt, trackedIdAt, shutterWindow, applyBuiltInMoveTo, clamp, len3, sub3 } from './camera_engine.js';
import { renderStateAt, hasObjectKeys, hasChannel, evaluateObject, isAnimated, objectSpeedAt, activityAt, upsertObjectKey, startObjectKeys, starterSize } from './object_engine.js';
import { fitToRig } from './fit_rig.js';
import { KITS, createStarterScene } from './kits.js';
import { buildBody, cueMaterial, poseObject, poseArms, modelsReady } from './object_mesh.js';
import { armsAt } from './actions.js';
import { Timeline, showMenu, closeFloating } from './timeline.js';
import { createDepthMaterial, createBasicPillMaterial, CinemaOpticalPipeline } from './optical_post.js';
import { compilePrompt } from './prompt_compiler.js';
import { initEasyUI } from './easy_ui.js';
import { CurvePanel } from './curve_panel.js';
import { Inspector, movePoints } from './inspector.js';
import { initReference } from './reference.js';
import { initHome, STARTER_CARDS } from './home.js';
import { applyFix, cameraMove, setPoses } from './shot_tools.js';
import { diffProjects, shortList } from './project_diff.js';
import { trailsOf, actionBounds, dotStep, drawTrails, drawPerson, motionMap } from './map_view.js';

// ============================================================================
// STATE
// ============================================================================
let profile = null;
let project = createStarterScene('alley_chase');
let currentT = 0.0;
let isPlaying = false;
let lastFrameMs = performance.now();
let selectedObjId = 'HERO';
let selectedKfIndex = 0;
let pickFocusMode = false;
let gizmoTarget = 'camera'; // 'camera' | 'object'
let currentPromptMode = 'image';

// Live-sync / persistence state
const URLQ = new URLSearchParams(location.search);
const HEADLESS = URLQ.has('headless');            // render.mjs / automated renders: no sync, no autosave
const CLIENT_ID = 'ui_' + Math.random().toString(36).slice(2, 10);
let projVersion = 0;          // bumps on every project mutation (drives caches + timeline redraw)
let awakeUntil = 0;            // full frame rate until this moment, see animate()
let lastSnap = '';            // JSON snapshot of the project as last seen
let syncedSnap = '';          // JSON snapshot last confirmed by the live server
let savedSnap = '';           // JSON snapshot last written to projects/<name>.json
let pendingLabel = '';        // human label for the next undo step / activity entry
let syncTimer = null, autosaveTimer = null;
let pointerDown = false;
let liveConnected = false;
let liveRev = 0;
let shuttle = 0;              // J/L shuttle speed (negative = reverse)
let tabbing = false;          // focus was moved with Tab, so controls keep their native keys (:focus-visible flips on any key press)
window.addEventListener('keydown', (e) => { if (e.key === 'Tab') tabbing = true; }, true);
window.addEventListener('pointerdown', () => { pointerDown = true; tabbing = false; }, true);
window.addEventListener('pointerup', () => { pointerDown = false; }, true);
function noteAction(label) { pendingLabel = label; }

// Shared Single-Context WebGLRenderer (blits cleanly to both Final Shot & Director 3D canvases!)
const glRenderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
glRenderer.setPixelRatio(1);
glRenderer.setSize(1280, 720, false);
glRenderer.outputColorSpace = THREE.SRGBColorSpace;
const optical = new CinemaOpticalPipeline(glRenderer);

// Shared 3D Scene + Director Overlay Group (hidden in Final Shot!)
const scene = new THREE.Scene();
const worldGroup = new THREE.Group();
const directorGroup = new THREE.Group();
scene.add(worldGroup);
scene.add(directorGroup);

// Soft studio lights (only used in Director 3D View & Greybox look; Hybrid Depth is shader-driven)
const hemiLight = new THREE.HemisphereLight(0xdbe8ff, 0x2a2f3a, 1.15);
const dirLight = new THREE.DirectionalLight(0xfff3e0, 1.35);
dirLight.position.set(12, 22, 14);
scene.add(hemiLight, dirLight);

// Ground plane (depth-mapped in Hybrid/Depth, subtle grid in Director View)
const groundGeo = new THREE.PlaneGeometry(240, 240);
groundGeo.rotateX(-Math.PI / 2);
const depthMat = createDepthMaterial(0.6, 26.0);
const greyMat = new THREE.MeshStandardMaterial({ color: 0x7c828d, roughness: 0.88, metalness: 0.0 });
const groundGreyMat = new THREE.MeshStandardMaterial({ color: 0x3b3f47, roughness: 0.95, metalness: 0.0 });
const sketchWhiteMat = new THREE.MeshBasicMaterial({ color: 0xf6f6f4 });
const groundMesh = new THREE.Mesh(groundGeo, depthMat);
worldGroup.add(groundMesh);

// Director-only helpers: Grid, Camera Frustum Helper, 3D Blue Spline Path, Yellow Keyframe Spheres
const gridHelper = new THREE.GridHelper(60, 60, 0x3f475c, 0x20242e);
gridHelper.position.y = 0.01;
directorGroup.add(gridHelper);

const finalCam = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 250);
const camProxy = new THREE.Object3D(); // Gizmo attaches here for moving/rotating camera
directorGroup.add(camProxy);

const camFrustumHelper = new THREE.CameraHelper(finalCam);
directorGroup.add(camFrustumHelper);

const pathLineMat = new THREE.LineBasicMaterial({ color: 0x3b82f6 });
const pathLine = new THREE.Line(new THREE.BufferGeometry(), pathLineMat);
directorGroup.add(pathLine);

const kfMarkersGroup = new THREE.Group();
directorGroup.add(kfMarkersGroup);

// Director Free Camera + OrbitControls + TransformControls
const directorCam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 300);
directorCam.position.set(16, 22, 24);

const finalCanvas = document.getElementById('finalCanvas');
const finalCtx = finalCanvas.getContext('2d');
const directorCanvas = document.getElementById('directorCanvas');
const directorCtx = directorCanvas.getContext('2d');
const planCanvas = document.getElementById('planCanvas');
const planCtx = planCanvas.getContext('2d');

const orbitControls = new OrbitControls(directorCam, directorCanvas);
orbitControls.enableDamping = true;
orbitControls.target.set(0, 1.5, -2);

const transformControls = new TransformControls(directorCam, directorCanvas);
transformControls.setSize(0.75);
const tcHelper = typeof transformControls.getHelper === 'function' ? transformControls.getHelper() : transformControls;
directorGroup.add(tcHelper);

transformControls.addEventListener('dragging-changed', (ev) => {
  orbitControls.enabled = !ev.value;
  if (ev.value) noteAction(gizmoTarget === 'camera' ? (transformControls.mode === 'rotate' ? 'Rotated camera (gizmo)' : 'Moved camera (gizmo)') : `Moved ${project.objects.find(o => o.id === selectedObjId)?.name || 'object'} (gizmo)`);
});
transformControls.addEventListener('objectChange', () => {
  if (!transformControls.dragging) return;
  if (gizmoTarget === 'camera') {
    const p = [camProxy.position.x, Math.max(camFloor(), camProxy.position.y), camProxy.position.z];
    const st = evaluateCameraAt(project, currentT, false);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camProxy.quaternion);
    const dist = Math.max(2.0 * setScale(), st.distToAim);
    const aim = project.trackedSubject ? st.aim : [p[0] + fwd.x * dist, p[1] + fwd.y * dist, p[2] + fwd.z * dist];
    upsertCameraAtPlayhead({ pos: p, aim });
    if (transformControls.mode === 'rotate') {
      // roll = rotation around the camera's own forward axis relative to a level horizon
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camProxy.quaternion);
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camProxy.quaternion);
      const roll = THREE.MathUtils.radToDeg(Math.atan2(-right.y, up.y));
      upsertCameraAtPlayhead({ roll: +roll.toFixed(1) });
    }
  } else if (gizmoTarget === 'object' && selectedObjId) {
    const obj = project.objects.find(o => o.id === selectedObjId);
    const mesh = meshMap.get(selectedObjId);
    if (obj && mesh) {
      if (transformControls.mode === 'rotate') {
        const e = new THREE.Euler().setFromQuaternion(mesh.quaternion, 'YXZ'), deg = THREE.MathUtils.radToDeg;
        turnObject(obj, [deg(e.x), deg(e.y), deg(e.z)]);
      } else {
        const cur = evaluateObjectPos(obj, storyNow(), project.duration), off = mesh.userData.pivot || [0, 0, 0];
        moveObject(obj, [mesh.position.x - off[0] - cur[0], mesh.position.y - off[1] - cur[1], mesh.position.z - off[2] - cur[2]]);
      }
      syncObjectInspector();
      refreshAudit();
    }
  }
});

const storyNow = () => evaluateCameraAt(project, currentT, false).clocks.storyT;
/** Hand distances (drag steps, lowest camera, marker sizes) shrink with a tabletop set. */
const setScale = () => (project.sceneScale === 'tabletop' ? 0.2 : 1);
const camFloor = () => (project.sceneScale === 'tabletop' ? 0.02 : 0.15);
const r3 = (v) => +v.toFixed(3);
/** A hand move: an object with movement points gets (or changes) the point at the red line, any other moves as a whole. */
function moveObject(obj, d) {
  if (hasChannel(obj, 'pos')) {
    const s = storyNow(), cur = evaluateObjectPos(obj, s, project.duration), k = upsertObjectKey(obj, { t: r3(s), pos: cur.map((v, i) => r3(v + d[i])) }, 1.5 / project.fps);
    timeline.selObjKey = { id: obj.id, t: k.t };
  } else {
    obj.posStart = obj.posStart.map((v, i) => r3(v + d[i]));
    obj.posEnd = (obj.posEnd || obj.posStart).map((v, i) => r3(v + d[i]));
  }
}
/** rot in degrees. Objects without movement points can only stand turned around (rotY); tilting them makes a point. */
function turnObject(obj, rot) {
  if (!hasObjectKeys(obj) && Math.abs(rot[0]) < 0.05 && Math.abs(rot[2]) < 0.05) { obj.rotY = +THREE.MathUtils.degToRad(rot[1]).toFixed(4); return; }
  if (!hasObjectKeys(obj)) upsertObjectKey(obj, { t: 0, rot: rot.map(r3) }, 1e-3);
  else if (!hasChannel(obj, 'rot')) { const base = evaluateObject(obj, 0, project.duration).rot.map(r3); if (obj.keyframes[0].t > 0.02) upsertObjectKey(obj, { t: 0, rot: base }, 1e-3); else obj.keyframes[0].rot = base; }
  if (hasObjectKeys(obj)) upsertObjectKey(obj, { t: r3(storyNow()), rot: rot.map(r3) }, 1.5 / project.fps);
}

// Mesh Registry
const meshMap = new Map();
let depthLook = false, plainDepth = false;   // plainDepth: the exported depth map stays pure black and white

// ============================================================================
// BUILD SCENE MESHES FROM project.objects
// ============================================================================
function rebuildWorldMeshes() {
  for (const [, grp] of meshMap) worldGroup.remove(grp);
  meshMap.clear();

  for (const obj of project.objects) {
    const grp = new THREE.Group();
    grp.userData.objId = obj.id;
    const [w, h, d] = obj.size || [1, 1, 1];
    const body = buildBody(obj, grp, greyMat, () => { bumpVersion(); rebuildWorldMeshes(); });   // again once a 3D model has loaded
    grp.add(body);

    // Subtle wireframe edge helper for Sketch look
    if (!grp.userData.animate) {
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(body.geometry, obj.kind === 'mesh' || obj.kind === 'sphere' ? 35 : 1),
        new THREE.LineBasicMaterial({ color: 0x22252c })
      );
      edges.name = 'edges';
      edges.visible = false;
      grp.add(edges);
    }

    // White front-facing dot on Hero Pill (+Z in local space)
    if (obj.kind === 'pill' && obj.facingDot !== false) {
      const doll = obj.body === 'mannequin', dotR = doll ? 0.014 * h : Math.max(0.04, Math.min(w, d) * 0.18);
      const dotMesh = new THREE.Mesh(
        new THREE.SphereGeometry(dotR, 40, 28),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      dotMesh.name = 'facingDot';
      if (doll) dotMesh.position.set(0, h * 0.925, h * 0.061); else dotMesh.position.set(0, h * 0.80, d * 0.5 + dotR * 0.25);
      grp.add(dotMesh);
    }

    // Vehicle wheels
    if (obj.kind === 'vehicle') {
      const wGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 32);
      wGeo.rotateZ(Math.PI / 2);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const wh = new THREE.Mesh(wGeo, new THREE.MeshBasicMaterial({ color: 0x16181d }));
          wh.name = 'wheel';
          wh.position.set(sx * (w * 0.48), 0.32, sz * (d * 0.33));
          grp.add(wh);
        }
      }
    }

    // Store dedicated basic-color pill material on group
    const solid = ownColor(obj);
    grp.userData.basicMat = obj.kind === 'cue' ? cueMaterial(obj) : createBasicPillMaterial(obj.color || '#c96a5b');
    grp.userData.greyMat = obj.kind === 'light' ? new THREE.MeshBasicMaterial({ color: new THREE.Color(obj.color || '#ffffff') })
      : new THREE.MeshStandardMaterial({ color: solid ? new THREE.Color(obj.color || '#c96a5b') : 0x7c828d, roughness: 0.82 });
    if (obj.highlight && solid) {   // the depth look keeps its distances and gains a tint of the object's colour
      const m = grp.userData.tintMat = depthMat.clone();
      m.uniforms = { ...depthMat.uniforms, uTint: { value: new THREE.Color(obj.color || '#c96a5b').lerp(new THREE.Color(1, 1, 1), 0.35) } };   // shares the live range
    }

    worldGroup.add(grp);
    meshMap.set(obj.id, grp);
  }
  applyRenderLook(project.look);
  rebuildObjectListUI();
  updateGizmoAttachment();
}

/** Shown in its own colour (everything else is grey or distance-shaded). */
const ownColor = (o) => o.kind === 'pill' || o.kind === 'cue' || (o.highlight === true && o.kind !== 'light');

let renderPass = 'final';   // 'final' (studio window) | 'director' (3D view) | 'export': decides what renderIn and lights show
function applyRenderLook(look, forDirectorView = false) {
  const effectiveLook = forDirectorView ? 'greybox' : look;
  depthLook = effectiveLook === 'depth';

  if (effectiveLook === 'hybrid' || effectiveLook === 'depth') {
    scene.background = new THREE.Color(0x000000);
    groundMesh.material = depthMat;
  } else if (effectiveLook === 'sketch') {
    scene.background = new THREE.Color(0xf7f7f5);
    groundMesh.material = sketchWhiteMat;
  } else {
    scene.background = new THREE.Color(forDirectorView ? 0x14171f : 0x1a1d24);
    groundMesh.material = groundGreyMat;
  }

  for (const obj of project.objects) {
    const grp = meshMap.get(obj.id);
    if (!grp) continue;
    const body = grp.getObjectByName('body');
    const edges = grp.getObjectByName('edges');
    const dot = grp.getObjectByName('facingDot');

    if (edges) edges.visible = (effectiveLook === 'sketch' && obj.kind !== 'pill' && !obj.highlight);
    if (dot) dot.visible = (effectiveLook !== 'depth' && obj.facingDot !== false);

    if (effectiveLook === 'hybrid') {
      // YOUR "MIDDLE GAP" LOOK: Hero pill/cue in clean basic color; all environment in B&W Depth Mask!
      body.material = ownColor(obj) ? grp.userData.basicMat : depthMat;
    } else if (effectiveLook === 'depth') {
      body.material = (!plainDepth && grp.userData.tintMat) || depthMat;
    } else if (effectiveLook === 'sketch') {
      body.material = ownColor(obj) ? grp.userData.basicMat : sketchWhiteMat;
    } else {
      body.material = obj.kind === 'cue' && obj.shape ? grp.userData.basicMat : grp.userData.greyMat;   // shaped effects fade, which grey paint cannot
    }
    if (grp.userData.arms) for (const s of ['L', 'R']) for (const m of Object.values(grp.userData.arms[s])) m.material = body.material;
  }
}

// ============================================================================
// SYNC 3D SCENE AT ANY TIME `t`
// ============================================================================
/**
 * What is white and what is black in the distance picture. Automatic: follows the camera's distance to its subject every
 * frame. Close-ups (under 1 m) and tabletop scenes switch to a 1/distance curve, which keeps detail within centimetres;
 * the plain linear range turned everything closer than depthNear into flat white.
 */
function depthRange(p, st) {
  if (!p.autoNormalizeDepth) return { near: p.depthNear ?? 0.6, far: p.depthFar ?? 26.0, curve: p.sceneScale === 'tabletop' ? 1 : 0 };
  const d = st.distToAim, far = Math.max(d * 2.8, 12.0), near = p.depthNear ?? 0.6;
  if (p.sceneScale === 'tabletop') return { near: d * 0.55, far: Math.max(d * 5, 2.5), curve: 1 };
  const w = smootherstep((1.0 - d) / 0.4);
  return { near: near + (Math.min(near, d * 0.55) - near) * w, far: far + (Math.max(d * 5, 2.5) - far) * w, curve: w };
}

function setSceneAtTime(t, includeShake = true) {
  const st = evaluateCameraAt(project, t, includeShake);
  const aspect = (ASPECTS[project.aspect] || ASPECTS['16:9']).ratio;

  // Position all objects at Story Time (supports Bullet Time freeze!)
  for (const obj of project.objects) {
    const grp = meshMap.get(obj.id);
    if (!grp) continue;
    const s = renderStateAt(obj, t, st.clocks.storyT, project.duration, renderPass);
    poseObject(grp, obj, s);
    if (grp.userData.arms) poseArms(grp, armsAt(project, obj, st.clocks.storyT));
    if (depthLook && obj.kind === 'cue' && s.opacity < 0.5) grp.visible = false;   // a faint veil has no distance of its own
  }

  // Update Final Camera exact transform, FOV, and Roll
  finalCam.aspect = aspect;
  finalCam.fov = st.fovV;
  const small = project.sceneScale === 'tabletop';
  finalCam.near = small ? 0.01 : 0.1; finalCam.far = small ? 80 : 250;
  finalCam.updateProjectionMatrix();
  finalCam.position.set(st.pos[0], st.pos[1], st.pos[2]);
  finalCam.up.set(...cameraUpAt(project, t, st));   // world up, except when looking (almost) straight down
  finalCam.lookAt(st.aim[0], st.aim[1], st.aim[2]);
  if (Math.abs(st.roll) > 0.001) {
    finalCam.rotateZ(THREE.MathUtils.degToRad(st.roll));
  }
  finalCam.updateMatrixWorld(true);

  // Sync Depth Mask range (auto-normalized per shot or manual)
  const r = depthRange(project, st);
  depthMat.uniforms.uDepthNear.value = r.near;
  depthMat.uniforms.uDepthFar.value = r.far;
  depthMat.uniforms.uCurve.value = r.curve;

  return st;
}

function updateDirectorHelpers(st) {
  if (!transformControls.dragging && gizmoTarget === 'camera') {
    const base = evaluateCameraAt(project, currentT, false);
    camProxy.position.set(base.pos[0], base.pos[1], base.pos[2]);
    camProxy.up.set(...cameraUpAt(project, currentT, base));
    camProxy.lookAt(base.aim[0], base.aim[1], base.aim[2]);
    // Object3D.lookAt points +Z at the target; cameras look down -Z, so flip to match camera convention.
    camProxy.rotateY(Math.PI);
    if (Math.abs(base.roll) > 0.001) camProxy.rotateZ(THREE.MathUtils.degToRad(base.roll));
  }
  camFrustumHelper.update();

  // Rebuild 3D blue camera path line + key spheres only when the project / selection changed
  const sig = `${projVersion}|${selectedKfIndex}`;
  if (pathLine.userData.sig === sig) return;
  pathLine.userData.sig = sig;
  const pts = cameraPathSamples().map(s => new THREE.Vector3(s.pos[0], s.pos[1], s.pos[2]));
  pathLine.geometry.dispose();
  pathLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);

  for (const m of kfMarkersGroup.children) m.material.dispose();
  kfMarkersGroup.clear();
  project.keyframes.forEach((kf, idx) => {
    const m = new THREE.Mesh(kfSphereGeo, new THREE.MeshBasicMaterial({ color: idx === selectedKfIndex ? 0xffffff : 0xe59a3c }));
    m.position.set(kf.pos[0], kf.pos[1], kf.pos[2]);
    m.scale.setScalar(setScale());
    m.userData.kfIndex = idx;
    kfMarkersGroup.add(m);
  });
}

const kfSphereGeo = new THREE.SphereGeometry(0.16, 10, 8);
let pathCache = { v: -1, pts: [] };
function cameraPathSamples() {
  if (pathCache.v === projVersion) return pathCache.pts;
  const samples = Math.min(360, Math.max(60, Math.round(project.duration * 16)));
  const pts = [];
  for (let i = 0; i <= samples; i++) pts.push(evaluateCameraAt(project, (i / samples) * project.duration, false));
  pathCache = { v: projVersion, pts };
  return pts;
}

// ============================================================================
// BLITTING HELPER (Single WebGL Context -> Multiple Canvases!)
// ============================================================================
function ensureGLSize(w, h) {
  if (glRenderer.domElement.width < w || glRenderer.domElement.height < h) {
    glRenderer.setSize(
      Math.max(glRenderer.domElement.width, w),
      Math.max(glRenderer.domElement.height, h),
      false
    );
  }
}

function drawCompositionOverlay(ctx, x, y, w, h, mode) {
  if (!mode || mode === 'none') return;
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (mode === 'thirds') {
    ctx.moveTo(x + w / 3, y); ctx.lineTo(x + w / 3, y + h);
    ctx.moveTo(x + (2 * w) / 3, y); ctx.lineTo(x + (2 * w) / 3, y + h);
    ctx.moveTo(x, y + h / 3); ctx.lineTo(x + w, y + h / 3);
    ctx.moveTo(x, y + (2 * h) / 3); ctx.lineTo(x + w, y + (2 * h) / 3);
  } else if (mode === 'golden') {
    const g1 = 0.382, g2 = 0.618;
    ctx.moveTo(x + w * g1, y); ctx.lineTo(x + w * g1, y + h);
    ctx.moveTo(x + w * g2, y); ctx.lineTo(x + w * g2, y + h);
    ctx.moveTo(x, y + h * g1); ctx.lineTo(x + w, y + h * g1);
    ctx.moveTo(x, y + h * g2); ctx.lineTo(x + w, y + h * g2);
  } else if (mode === 'cross') {
    const cx = x + w / 2, cy = y + h / 2;
    ctx.moveTo(cx - 18, cy); ctx.lineTo(cx + 18, cy);
    ctx.moveTo(cx, cy - 18); ctx.lineTo(cx, cy + 18);
  } else if (mode === 'safe') {
    ctx.rect(x + w * 0.05, y + h * 0.05, w * 0.90, h * 0.90);
    ctx.rect(x + w * 0.10, y + h * 0.10, w * 0.80, h * 0.80);
  }
  ctx.stroke();
  ctx.restore();
}

// ============================================================================
// RENDER ALL 3 VIEWPORTS
// ============================================================================
// Onion skin: ghost frames ±N frames around the playhead in the Final view (red = past, green = future)
const onion = { on: false, frames: 6, canvas: null };
function setOnion(on) {
  onion.on = on;
  document.getElementById('btnOnion')?.classList.toggle('active', on);
  toast(on ? `Onion skin ON (±${onion.frames} frames)` : 'Onion skin OFF');
}
function renderOnionGhosts(rw, rh) {
  if (!onion.on || isPlaying) return null;
  const fps = project.fps || 24;
  const times = [-onion.frames, onion.frames].map(f => currentT + f / fps).filter(t => t >= 0 && t <= project.duration);
  if (!times.length) return null;
  const sig = `${projVersion}|${currentT.toFixed(4)}|${rw}x${rh}|${project.look}`;
  if (onion.sig === sig && onion.canvas) return onion.canvas;   // paused: reuse the cached ghosts
  if (!onion.canvas) onion.canvas = document.createElement('canvas');
  const oc = onion.canvas; oc.width = rw; oc.height = rh;
  const octx = oc.getContext('2d');
  const out = octx.createImageData(rw, rh);
  const tmp = document.createElement('canvas'); tmp.width = rw; tmp.height = rh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  for (const t of times) {
    setSceneAtTime(t, true);
    glRenderer.setRenderTarget(null);
    glRenderer.setViewport(0, 0, rw, rh); glRenderer.setScissor(0, 0, rw, rh); glRenderer.setScissorTest(true);
    glRenderer.clear();
    glRenderer.render(scene, finalCam);
    glRenderer.setScissorTest(false);
    tctx.drawImage(glRenderer.domElement, 0, glRenderer.domElement.height - rh, rw, rh, 0, 0, rw, rh);
    const d = tctx.getImageData(0, 0, rw, rh).data;
    // Edge outline (Sobel-lite on luma + chroma) tinted red (past) / green (future)
    const [cr, cg, cb] = t < currentT ? [255, 96, 84] : [84, 255, 150];
    const L = (i) => d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 + Math.abs(d[i] - d[i + 2]) * 0.6;
    for (let y = 1; y < rh - 1; y++) {
      for (let x = 1; x < rw - 1; x++) {
        const i = (y * rw + x) * 4;
        const gx = L(i + 4) - L(i - 4), gy = L(i + rw * 4) - L(i - rw * 4);
        const g = Math.abs(gx) + Math.abs(gy);
        if (g > 26) {
          const a = Math.min(255, g * 3);
          if (a > out.data[i + 3]) { out.data[i] = cr; out.data[i + 1] = cg; out.data[i + 2] = cb; out.data[i + 3] = a; }
        }
      }
    }
  }
  octx.putImageData(out, 0, 0);
  onion.sig = sig;
  return oc;
}

function renderFrame() {
  let st = setSceneAtTime(currentT, true);

  // --- 1. FINAL SHOT VIEWPORT (Optical DOF + Optional Preview Motion Blur + Aspect Letterbox) ---
  const fWrap = document.getElementById('finalWrap');
  const fw = Math.max(200, fWrap.clientWidth);
  const fh = Math.max(150, fWrap.clientHeight);
  if (finalCanvas.width !== fw || finalCanvas.height !== fh) {
    finalCanvas.width = fw; finalCanvas.height = fh;
  }

  const aspect = (ASPECTS[project.aspect] || ASPECTS['16:9']).ratio;
  let rw = fw, rh = Math.round(fw / aspect);
  if (rh > fh) { rh = fh; rw = Math.round(fh * aspect); }
  const ox = Math.floor((fw - rw) / 2), oy = Math.floor((fh - rh) / 2);

  ensureGLSize(rw, rh);
  renderPass = 'final';
  directorGroup.visible = false;
  applyRenderLook(project.look, false);

  const mbSamples = (project.motionBlurPreview && project.shutterAngle > 0) ? 3 : 1;
  const ghosts = renderOnionGhosts(rw, rh);
  if (ghosts) st = setSceneAtTime(currentT, true);

  optical.renderOpticalFrame(
    scene, finalCam,
    {
      width: rw, height: rh,
      focalLength: st.lens,
      aperture: st.aperture,
      focusDistance: st.focusDist,
      sensorHeight: st.gateHeight,
      dofEnabled: project.dofEnabled,
      depthEps: project.sceneScale === 'tabletop' ? 0.008 : 0.05,
    },
    mbSamples,
    (tSub) => setSceneAtTime(tSub, true),
    currentT,
    1 / (project.fps || 24),
    project.shutterAngle,
    (span) => shutterWindow(project, currentT, span)
  );

  // Blit WebGL bottom-left (0..rw, 0..rh) into Final 2D canvas with clean black letterbox
  finalCtx.fillStyle = '#050608';
  finalCtx.fillRect(0, 0, fw, fh);
  const sy = glRenderer.domElement.height - rh;
  finalCtx.drawImage(glRenderer.domElement, 0, sy, rw, rh, ox, oy, rw, rh);
  if (ghosts) {
    finalCtx.save(); finalCtx.globalAlpha = 0.85;
    finalCtx.drawImage(ghosts, ox, oy); finalCtx.restore();
  }
  reference?.draw(finalCtx, ox, oy, rw, rh);
  drawCompositionOverlay(finalCtx, ox, oy, rw, rh, project.overlay);

  // Border around active aspect frame
  finalCtx.strokeStyle = 'rgba(255,255,255,0.18)';
  finalCtx.strokeRect(ox + 0.5, oy + 0.5, rw - 1, rh - 1);

  // Store active frame rect for mouse/focus picking
  finalCanvas._frameRect = { ox, oy, rw, rh };

  // --- 2. DIRECTOR 3D VIEWPORT ---
  const dWrap = document.getElementById('directorWrap');
  if (dWrap.offsetParent !== null) {
    const dw = Math.max(160, dWrap.clientWidth);
    const dh = Math.max(120, dWrap.clientHeight);
    if (directorCanvas.width !== dw || directorCanvas.height !== dh) {
      directorCanvas.width = dw; directorCanvas.height = dh;
    }
    ensureGLSize(dw, dh);
    directorCam.aspect = dw / dh;
    directorCam.updateProjectionMatrix();
    orbitControls.update();

    renderPass = 'director';
    directorGroup.visible = true;
    updateDirectorHelpers(st);
    applyRenderLook(project.look, true);
    setSceneAtTime(currentT, true);

    glRenderer.setRenderTarget(null);
    glRenderer.setViewport(0, 0, dw, dh);
    glRenderer.setScissor(0, 0, dw, dh);
    glRenderer.setScissorTest(true);
    glRenderer.clear();
    glRenderer.render(scene, directorCam);
    glRenderer.setScissorTest(false);

    const dsy = glRenderer.domElement.height - dh;
    directorCtx.drawImage(glRenderer.domElement, 0, dsy, dw, dh, 0, 0, dw, dh);
    renderPass = 'final';
  }

  // --- 3. TOP-DOWN PLAN VIEW ---
  const pWrap = document.getElementById('planWrap');
  if (pWrap.offsetParent !== null) {
    drawPlanView(st);
  }

  // --- 4. LIVE HUD & TIMECODE ---
  const frameNum = Math.floor(currentT * (project.fps || 24)) + 1;
  document.getElementById('timecode').textContent =
    `${fmtTime(currentT)} / ${fmtTime(project.duration)} · f${String(frameNum).padStart(3, '0')}`;
  updateHud(st);
}

let hudSig = '';
let lastRigNote = '';
function updateRigNote() {
  const r = rigRegionAt(project, currentT);
  const txt = r ? `${project.rigRegions.indexOf(r)}|${r.rig}` : '';
  if (txt !== lastRigNote) { lastRigNote = txt; syncRigUI(); }
}
/** Camera style + shake controls show (and edit) what is in effect at the playhead: the shot's own style, else the project's. */
function syncRigUI() {
  const { rigId, shake: sh = {}, fpvBank, region } = rigAt(project, currentT);
  document.getElementById('rigRegionNote').textContent = region ? '(this part of the timeline)' : '';
  document.getElementById('selRig').value = rigId;
  document.getElementById('sldFpvBank').value = fpvBank || 0;
  document.getElementById('valFpvBank').textContent = `${Math.round((fpvBank || 0) * 100)}%`;
  document.getElementById('chkShake').checked = Boolean(sh.enabled);
  document.getElementById('sldShakeInt').value = sh.intensity ?? 0.14;
  document.getElementById('valShakeInt').textContent = `${Math.round((sh.intensity ?? 0.14) * 100)}%`;
  document.getElementById('sldShakeFreq').value = sh.frequency ?? 1.4;
  document.getElementById('valShakeFreq').textContent = `${(sh.frequency ?? 1.4).toFixed(1)} Hz`;
  document.getElementById('sldShakeBreath').value = sh.breathing ?? 0.08;
  document.getElementById('valShakeBreath').textContent = `${Math.round((sh.breathing ?? 0.08) * 100)}%`;
  document.getElementById('sldShakeBob').value = sh.walkBob ?? 0.05;
  document.getElementById('valShakeBob').textContent = `${Math.round((sh.walkBob ?? 0.05) * 100)}%`;
}
function updateHud(st) {
  updateRigNote();
  const sig = `${projVersion}|${currentT.toFixed(4)}`;
  if (sig === hudSig) return;
  hudSig = sig;
  document.getElementById('hudTelemetry').textContent =
    `${Math.round(st.lens)}mm · f/${st.aperture.toFixed(1)} · ${project.shutterAngle}° · Focus ${st.focusDist.toFixed(2)}m · H ${st.pos[1].toFixed(2)}m` +
    (Math.abs(st.roll) > 0.5 ? ` · Roll ${st.roll.toFixed(0)}°` : '');
  // Live camera dynamics (un-shaken base camera, central difference over one frame)
  const dt = 1 / (project.fps || 24);
  let ta = clamp(currentT - dt, 0, project.duration), tb = clamp(currentT + dt, 0, project.duration);
  const base = evaluateCameraAt(project, currentT, false);
  let a = evaluateCameraAt(project, ta, false), b = evaluateCameraAt(project, tb, false);
  if (a.shotIndex !== base.shotIndex) { a = base; ta = currentT; }   // never measure across a hard cut
  if (b.shotIndex !== base.shotIndex) { b = base; tb = currentT; }
  const span = Math.max(1e-6, tb - ta);
  const vel = len3(sub3(b.pos, a.pos)) / span;
  const fa = new THREE.Vector3(...sub3(a.aim, a.pos)).normalize(), fb = new THREE.Vector3(...sub3(b.aim, b.pos)).normalize();
  const rot = THREE.MathUtils.radToDeg(fa.angleTo(fb)) / span;
  const hero = project.objects.find(o => o.id === trackedIdAt(project, currentT)) || project.objects.find(o => o.kind === 'pill');
  let dHero = null;
  if (hero) { const hp = evaluateObjectPos(hero, st.clocks.storyT, project.duration); dHero = len3(sub3(st.pos, [hp[0], hp[1] + (hero.size?.[1] || 1.8) * 0.5, hp[2]])); }
  const rig = RIGS[st.rig] || RIGS.gimbal;
  const chips = [
    `<span>SHOT ${st.shotIndex + 1}</span>`,
    `<span class="${vel > rig.maxSpeed ? 'hot' : ''}">${vel.toFixed(2)} m/s</span>`,
    `<span class="${rot > rig.maxDegPerS ? 'hot' : ''}">${rot.toFixed(0)}°/s</span>`,
    dHero != null ? `<span>${dHero.toFixed(2)} m to hero</span>` : '',
    `<span>H-FOV ${st.fovH.toFixed(1)}°</span>`,
    `<span>${rig.name}</span>`,
    (Math.abs(st.clocks.storyScale - 1) > 0.01 || Math.abs(st.clocks.camScale - 1) > 0.01)
      ? `<span class="warp">people ${st.clocks.storyScale.toFixed(2)}× · camera ${st.clocks.camScale.toFixed(2)}×</span>` : '',
  ];
  document.getElementById('hudDynamics').innerHTML = chips.join('');
}

// ============================================================================
// TOP-DOWN 2D PLAN VIEW + DRAGGABLE KEYFRAMES
// ============================================================================
let planDragKf = -1;
let planDragObj = null;
let planPan = null;
const planView = { scale: 12, cx: 0, cz: 0 }; // pixels per metre, world centre
function planToScreen(x, z) { return [planCanvas.width * 0.5 + (x - planView.cx) * planView.scale, planCanvas.height * 0.5 + (z - planView.cz) * planView.scale]; }
function planToWorld(sx, sy) { return [planView.cx + (sx - planCanvas.width * 0.5) / planView.scale, planView.cz + (sy - planCanvas.height * 0.5) / planView.scale]; }
let trailCache = { v: -1, trails: null };
function planTrails() { if (trailCache.v !== projVersion) trailCache = { v: projVersion, trails: trailsOf(project, 0, project.duration, dotStep(project, project.duration)) }; return trailCache.trails; }
function fitPlanView() {
  const bounds = actionBounds(project, planTrails()); if (!bounds) return;
  const [minX, maxX, minZ, maxZ] = bounds, pad = Math.max(0.5 * setScale(), Math.max(maxX - minX, maxZ - minZ) * 0.35);
  planView.cx = (minX + maxX) / 2; planView.cz = (minZ + maxZ) / 2;
  const w = Math.max(160, planCanvas.width), h = Math.max(120, planCanvas.height);
  planView.scale = clamp(Math.min(w / Math.max(pad, maxX - minX + pad), h / Math.max(pad, maxZ - minZ + pad)), 3, 420 / setScale());
}

function drawPlanView(st) {
  const wrap = document.getElementById('planWrap');
  const w = Math.max(160, wrap.clientWidth), h = Math.max(120, wrap.clientHeight);
  if (planCanvas.width !== w || planCanvas.height !== h) { planCanvas.width = w; planCanvas.height = h; }
  if (planView.needsFit) { planView.needsFit = false; fitPlanView(); }
  const planScale = planView.scale;
  const toScreen = planToScreen;

  planCtx.fillStyle = '#090b0f';
  planCtx.fillRect(0, 0, w, h);

  // Subtle meter grid
  planCtx.strokeStyle = '#171b24';
  planCtx.lineWidth = 1;
  const gStep = planScale < 6 ? 10 : planScale < 14 ? 2 : planScale < 130 ? 1 : 0.1;
  const [wx0, wz0] = planToWorld(0, 0), [wx1, wz1] = planToWorld(w, h);
  for (let gx = Math.floor(wx0 / gStep) * gStep; gx <= wx1; gx += gStep) {
    const [sx] = toScreen(gx, 0);
    planCtx.strokeStyle = gx === 0 ? '#232a38' : '#151922';
    planCtx.beginPath(); planCtx.moveTo(sx, 0); planCtx.lineTo(sx, h); planCtx.stroke();
  }
  for (let gz = Math.floor(wz0 / gStep) * gStep; gz <= wz1; gz += gStep) {
    const [, sy] = toScreen(0, gz);
    planCtx.strokeStyle = gz === 0 ? '#232a38' : '#151922';
    planCtx.beginPath(); planCtx.moveTo(0, sy); planCtx.lineTo(w, sy); planCtx.stroke();
  }
  planCtx.fillStyle = '#4b5366'; planCtx.font = '10px Consolas, monospace';
  planCtx.fillText(gStep < 1 ? '10 cm grid' : `${gStep} m grid`, 6, h - 6);

  // Draw objects
  for (const obj of project.objects) {
    const p = evaluateObjectPos(obj, st.clocks.storyT, project.duration);
    const [sx, sy] = toScreen(p[0], p[2]);
    const bw = Math.max(4, (obj.size?.[0] || 1) * planScale);
    const bd = Math.max(4, (obj.size?.[2] || 1) * planScale);
    if (obj.kind === 'pill') {
      drawPerson(planCtx, obj, evaluateObject(obj, st.clocks.storyT, project.duration), toScreen, planScale);
    } else if (obj.kind === 'cue') {
      planCtx.fillStyle = '#f5a623';
      planCtx.beginPath(); planCtx.arc(sx, sy, 4, 0, Math.PI * 2); planCtx.fill();
    } else if (obj.kind === 'light') {
      planCtx.strokeStyle = obj.color || '#ffffff'; planCtx.beginPath(); planCtx.arc(sx, sy, 5, 0, Math.PI * 2); planCtx.stroke();
    } else if (obj.kind === 'mesh' || obj.highlight) {
      planCtx.fillStyle = obj.color || '#c96a5b'; planCtx.strokeStyle = '#fff';
      planCtx.fillRect(sx - bw / 2, sy - bd / 2, bw, bd); planCtx.strokeRect(sx - bw / 2, sy - bd / 2, bw, bd);
    } else {
      planCtx.fillStyle = 'rgba(130, 140, 160, 0.25)';
      planCtx.strokeStyle = 'rgba(130, 140, 160, 0.55)';
      planCtx.fillRect(sx - bw / 2, sy - bd / 2, bw, bd);
      planCtx.strokeRect(sx - bw / 2, sy - bd / 2, bw, bd);
    }
  }

  // Trails of the camera (blue) and of everything that moves, with even time dots, and the line of action
  drawTrails(planCtx, project, toScreen, planTrails(), { t: currentT });
  planCtx.lineWidth = 1;

  // Active camera FOV wedge
  const [camX, camY] = toScreen(st.pos[0], st.pos[2]);
  const [aimX, aimY] = toScreen(st.aim[0], st.aim[2]);
  const ang = Math.atan2(aimY - camY, aimX - camX);
  const halfFov = THREE.MathUtils.degToRad(st.fovH * 0.5);
  const coneLen = 42;
  planCtx.fillStyle = 'rgba(229, 154, 60, 0.16)';
  planCtx.beginPath();
  planCtx.moveTo(camX, camY);
  planCtx.lineTo(camX + Math.cos(ang - halfFov) * coneLen, camY + Math.sin(ang - halfFov) * coneLen);
  planCtx.lineTo(camX + Math.cos(ang + halfFov) * coneLen, camY + Math.sin(ang + halfFov) * coneLen);
  planCtx.closePath();
  planCtx.fill();

  // Yellow keyframe diamonds
  project.keyframes.forEach((kf, idx) => {
    const [kx, ky] = toScreen(kf.pos[0], kf.pos[2]);
    planCtx.save();
    planCtx.translate(kx, ky);
    planCtx.rotate(Math.PI / 4);
    planCtx.fillStyle = idx === selectedKfIndex ? '#ffffff' : '#e59a3c'; planCtx.strokeStyle = '#e59a3c';
    if (kf.through) { planCtx.beginPath(); planCtx.arc(0, 0, 3.5, 0, 7); planCtx.stroke(); } else planCtx.fillRect(-4, -4, 8, 8);
    planCtx.restore();
  });

  // Live camera dot
  planCtx.fillStyle = '#ff4d4d';
  planCtx.beginPath(); planCtx.arc(camX, camY, 4.5, 0, Math.PI * 2); planCtx.fill();
}

planCanvas.addEventListener('pointerdown', (e) => {
  const rect = planCanvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  if (e.button === 1 || e.button === 2) { planPan = { x: mx, y: my, cx: planView.cx, cz: planView.cz }; e.preventDefault(); return; }
  planDragKf = -1; planDragObj = null;
  let best = 12;
  project.keyframes.forEach((kf, idx) => {
    const [kx, ky] = planToScreen(kf.pos[0], kf.pos[2]);
    const d = Math.hypot(mx - kx, my - ky);
    if (d < best) { best = d; planDragKf = idx; }
  });
  if (planDragKf >= 0) {
    selectedKfIndex = planDragKf;
    currentT = project.keyframes[planDragKf].t;
    timeline.selKeys = new Set([project.keyframes[planDragKf]]);
    noteAction('Moved camera key (plan)');
    renderTimeline(); syncOpticsUI();
    return;
  }
  // Pills / props: drag their current position (shifts start+end together)
  const st = evaluateCameraAt(project, currentT, false);
  // small things first: a click on the shoe must not grab the backdrop it stands on
  const area = (o) => (['cove', 'plane'].includes(o.kind) ? 1e6 : 0) + (o.size?.[0] || 1) * (o.size?.[2] || 1);
  for (const obj of [...project.objects].sort((a, b) => area(a) - area(b))) {
    if (['cove', 'plane'].includes(obj.kind) && obj.id !== selectedObjId) continue;
    const p = evaluateObjectPos(obj, st.clocks.storyT, project.duration);
    const [sx, sy] = planToScreen(p[0], p[2]);
    const r = Math.max(8, (obj.size?.[0] || 1) * planView.scale * 0.5);
    if (Math.hypot(mx - sx, my - sy) < r) {
      planDragObj = { id: obj.id, w0: planToWorld(mx, my) };
      selectedObjId = obj.id; gizmoTarget = 'object'; updateGizmoAttachment(); rebuildObjectListUI();
      noteAction(`Moved ${obj.name} (plan)`);
      return;
    }
  }
  planPan = { x: mx, y: my, cx: planView.cx, cz: planView.cz };
});
planCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
planCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const rect = planCanvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const [wx, wz] = planToWorld(mx, my);
  planView.scale = clamp(planView.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 2, 120 / setScale());
  const [nx, nz] = planToWorld(mx, my);
  planView.cx += wx - nx; planView.cz += wz - nz;
}, { passive: false });
window.addEventListener('pointermove', (e) => {
  const rect = planCanvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  if (planPan) {
    planView.cx = planPan.cx - (mx - planPan.x) / planView.scale;
    planView.cz = planPan.cz - (my - planPan.y) / planView.scale;
    return;
  }
  if (planDragKf >= 0) {
    const kf = project.keyframes[planDragKf];
    if (kf) {
      const [wx, wz] = planToWorld(mx, my);
      const dx = wx - kf.pos[0], dz = wz - kf.pos[2];
      kf.pos[0] = +wx.toFixed(3); kf.pos[2] = +wz.toFixed(3);
      if (e.shiftKey && !project.trackedSubject) { kf.aim[0] = +(kf.aim[0] + dx).toFixed(3); kf.aim[2] = +(kf.aim[2] + dz).toFixed(3); }
    }
    return;
  }
  if (planDragObj) {
    const obj = project.objects.find(o => o.id === planDragObj.id);
    if (!obj) return;
    const [wx, wz] = planToWorld(mx, my);
    const dx = r3(wx - planDragObj.w0[0]), dz = r3(wz - planDragObj.w0[1]);
    if (dx || dz) { moveObject(obj, [dx, 0, dz]); planDragObj.w0[0] += dx; planDragObj.w0[1] += dz; }
    syncObjectInspector();
  }
});
window.addEventListener('pointerup', () => {
  if (planDragKf >= 0 || planDragObj) refreshAudit();
  planDragKf = -1; planDragObj = null; planPan = null;
});
document.getElementById('btnPlanFit').addEventListener('click', fitPlanView);

// ============================================================================
// FINAL SHOT DIRECT INTERACTION (Pan/Tilt, Dolly, Shift+Zoom, Alt+Click Focus)
// ============================================================================
let finalDragging = false, lastMX = 0, lastMY = 0;

finalCanvas.addEventListener('pointerdown', (e) => {
  const fr = finalCanvas._frameRect, box = finalCanvas.getBoundingClientRect();
  if (fr && reference?.click(((e.clientX - box.left) * finalCanvas.width / box.width - fr.ox) / fr.rw, ((e.clientY - box.top) * finalCanvas.height / box.height - fr.oy) / fr.rh)) return;
  if (pickFocusMode || e.altKey) {
    pickFocusAtMouse(e);
    pickFocusMode = false;
    document.getElementById('btnPickFocus').classList.remove('active');
    return;
  }
  finalDragging = true;
  noteAction(e.button === 2 || e.shiftKey ? 'Trucked camera (final view)' : 'Pan/tilt camera (final view)');
  lastMX = e.clientX; lastMY = e.clientY;
});

window.addEventListener('pointermove', (e) => {
  if (!finalDragging) return;
  const dx = e.clientX - lastMX, dy = e.clientY - lastMY;
  lastMX = e.clientX; lastMY = e.clientY;
  const st = evaluateCameraAt(project, currentT, false);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(finalCam.quaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(finalCam.quaternion);

  if (e.buttons === 2 || e.shiftKey) {
    // Truck / pedestal camera position
    const k = 0.015 * setScale();
    const p = [
      st.pos[0] - right.x * dx * k + up.x * dy * k,
      Math.max(camFloor(), st.pos[1] - right.y * dx * k + up.y * dy * k),
      st.pos[2] - right.z * dx * k + up.z * dy * k,
    ];
    upsertCameraAtPlayhead({ pos: p });
  } else {
    // Pan / tilt aim point (unlocks tracking automatically if dragged)
    project.trackedSubject = null;
    const dist = Math.max(2.0 * setScale(), st.distToAim);
    const aim = [
      st.aim[0] + right.x * dx * 0.004 * dist - up.x * dy * 0.004 * dist,
      st.aim[1] + right.y * dx * 0.004 * dist - up.y * dy * 0.004 * dist,
      st.aim[2] + right.z * dx * 0.004 * dist - up.z * dy * 0.004 * dist,
    ];
    upsertCameraAtPlayhead({ aim });
  }
});
window.addEventListener('pointerup', () => { finalDragging = false; });
finalCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

finalCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const st = evaluateCameraAt(project, currentT, false);
  noteAction(e.shiftKey ? 'Zoomed lens (scroll)' : 'Dollied camera (scroll)');
  if (e.shiftKey) {
    // Shift+Scroll changes focal length
    const nextLens = clamp(st.lens + (e.deltaY < 0 ? 3 : -3), 12, 200);
    upsertCameraAtPlayhead({ lens: nextLens });
    syncOpticsUI();
  } else {
    // Scroll dollies camera forward/backward along view axis
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(finalCam.quaternion);
    const step = (e.deltaY < 0 ? 0.35 : -0.35) * setScale();
    const p = [st.pos[0] + fwd.x * step, Math.max(camFloor(), st.pos[1] + fwd.y * step), st.pos[2] + fwd.z * step];
    upsertCameraAtPlayhead({ pos: p });
  }
}, { passive: false });

function pickFocusAtMouse(e) {
  const rect = finalCanvas.getBoundingClientRect();
  const fr = finalCanvas._frameRect || { ox: 0, oy: 0, rw: finalCanvas.width, rh: finalCanvas.height };
  const scaleX = finalCanvas.width / rect.width, scaleY = finalCanvas.height / rect.height;
  const px = (e.clientX - rect.left) * scaleX - fr.ox;
  const py = (e.clientY - rect.top) * scaleY - fr.oy;
  const ndc = new THREE.Vector2((px / fr.rw) * 2 - 1, -(py / fr.rh) * 2 + 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, finalCam);
  const isShown = (o) => { for (let n = o; n; n = n.parent) if (!n.visible) return false; return true; };
  const hits = ray.intersectObjects(worldGroup.children, true).filter(h => h.object.isMesh && isShown(h.object));
  if (hits.length) {
    // DOF works in view-space Z (distance along the lens axis), not ray length
    const camFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(finalCam.quaternion);
    const viewZ = hits[0].distance * ray.ray.direction.dot(camFwd);
    const d = +clamp(viewZ, project.sceneScale === 'tabletop' ? 0.05 : 0.3, 40).toFixed(project.sceneScale === 'tabletop' ? 3 : 2);
    project.autoFocus = false;
    document.getElementById('chkAutoFocus').checked = false;
    noteAction(`Focus pulled to ${d}m`);
    upsertCameraAtPlayhead({ focusDist: d });
    syncOpticsUI();
    setExportStatus(`Focused lens at ${d}m`);
    toast(`Focused lens at ${d}m`, 'ok');
  }
}

// ============================================================================
// KEYFRAME & TIMELINE OPERATIONS
// ============================================================================
function upsertCameraAtPlayhead(patch = {}, forceNewKey = false) {
  const autoKey = document.getElementById('chkAutoKey').checked;
  if (!pointerDown || !pendingLabel) {
    const k = Object.keys(patch);
    noteAction(forceNewKey && !k.length ? 'Added camera key' : k.includes('lens') ? `Lens ${Math.round(patch.lens)}mm` : k.includes('aperture') ? `Aperture f/${(+patch.aperture).toFixed(1)}`
      : k.includes('focusDist') ? `Focus ${(+patch.focusDist).toFixed(2)}m` : k.includes('roll') ? `Roll ${Math.round(patch.roll)}°` : k.includes('pos') ? 'Moved camera' : k.includes('aim') ? 'Re-aimed camera' : 'Camera key');
  }
  const st = evaluateCameraAt(project, currentT, false);
  let nearIdx = nearestKeyInShot(currentT, 0.08);
  if (project.loop && nearIdx === project.keyframes.length - 1 && nearIdx > 0 && !activeCuts(project).length) nearIdx = 0;

  if (nearIdx >= 0) {
    Object.assign(project.keyframes[nearIdx], patch);
    selectedKfIndex = nearIdx;
  } else if (autoKey || forceNewKey) {
    const newKf = {
      t: +currentT.toFixed(3),
      pos: patch.pos || st.pos.map(v => +v.toFixed(3)),
      aim: patch.aim || st.aim.map(v => +v.toFixed(3)),
      lens: patch.lens ?? +st.lens.toFixed(1),
      roll: patch.roll ?? +st.keyRoll.toFixed(1),
      aperture: patch.aperture ?? +st.aperture.toFixed(1),
      focusDist: patch.focusDist !== undefined ? patch.focusDist : (project.autoFocus ? null : +st.focusDist.toFixed(2)),
      easing: document.getElementById('selEasing').value || 'catmull',
    };
    project.keyframes.push(newKf);
    project.keyframes.sort((a, b) => a.t - b.t);
    selectedKfIndex = project.keyframes.indexOf(newKf);
  } else if (project.keyframes[selectedKfIndex]) {
    Object.assign(project.keyframes[selectedKfIndex], patch);
  }
  syncMoveKeys(project);
  renderTimeline();
  refreshAudit();
}

function shotBounds(t) {
  const cuts = activeCuts(project);
  let start = 0, end = project.duration;
  for (const c of cuts) { if (t >= c - 1e-4) start = c; else { end = c; break; } }
  return { start, end };
}

function nearestKeyInShot(t, tol) {
  const { start, end } = shotBounds(t);
  const isLast = end >= project.duration - 1e-4;
  let best = -1, bestD = tol;
  project.keyframes.forEach((k, i) => {
    const inShot = k.t >= start - 1e-4 && (isLast || k.t < end - 1e-4);
    const d = Math.abs(k.t - t);
    if (inShot && d < bestD) { best = i; bestD = d; }
  });
  return best;
}

function renderTimeline() {
  if (timeline) timeline.dirty = true;
}

// ============================================================================
// PRO NLE TIMELINE (public/timeline.js)
// ============================================================================
const timeline = new Timeline(document.getElementById('tlCanvas'), {
  project: () => project,
  version: () => projVersion,
  currentT: () => currentT,
  seek: (t, opts = {}) => {
    if (opts.scrub) { isPlaying = false; shuttle = 0; updatePlayButton(); }
    currentT = clamp(t, 0, project.duration);
    syncOpticsUI();
  },
  evalCam: (t) => evaluateCameraAt(project, t, false),
  selectedMove: () => timeline?.selMove ?? null,
  moveNeeds: (m) => { const r = easyUI?.audit()?.moves?.find(x => Math.abs(x.t0 - m.key.t) < 0.02); return r && !r.fits && !r.overLimitAllowed && r.minDuration > r.duration ? r.minDuration : null; },
  onPick: (kind, id) => { if (kind === 'action') return inspector?.select('action', id); if (kind) { gizmoTarget = 'camera'; document.getElementById('btnGizmoCam').classList.add('active'); updateGizmoAttachment(); } inspector?.select(kind, id); },
  onRange: (r) => { toast(r ? 'This part now plays in a loop. Esc stops that' : 'The whole take plays again'); },
  retimed: () => { if (currentT > project.duration) currentT = project.duration; rebuildWorldMeshes(); timeline.fit(); },
  makeMove: (sel) => { const l = [...sel].sort((a, b) => a.t - b.t); makeMove(l[0].t, 'path', l.length > 1 ? l.at(-1).t : null); },
  dissolveMove: (m) => { const k = project.keyframes.find(q => q.t === m.key.t); delete k.move; for (const q of project.keyframes) if (q.through && q.t > m.key.t && q.t < m.end.t) { delete q.through; } timeline.selMove = null; inspector.select('key', k.t); timeline.host.commit('Back to ordinary points'); },
  addThrough: () => { upsertCameraAtPlayhead({}, true); const k = project.keyframes[selectedKfIndex]; k.through = true; timeline.host.commit('Added a pass-through point'); },
  wake: () => wake(),
  selectKey: (idx) => { if (idx >= 0) { selectedKfIndex = idx; syncOpticsUI(); } },
  selectedKey: () => selectedKfIndex,
  selectObject: (id) => { selectedObjId = id; gizmoTarget = 'object'; document.getElementById('btnGizmoCam').classList.remove('active'); updateGizmoAttachment(); rebuildObjectListUI(); inspector?.select('object', id); },
  shotBounds: (t) => shotBounds(t),
  live: (label) => { noteAction(label); bumpVersion(); },
  selectedObject: () => selectedObjId,
  commit: (label) => { syncMoveKeys(project); noteAction(label); bumpVersion(); refreshAudit(); syncOpticsUI(); scheduleSync(true); },
  addKey: () => { noteAction('Added camera key'); upsertCameraAtPlayhead({}, true); },
  addCut: () => addHardCutAtPlayhead(),
  play: () => { if (!isPlaying) togglePlay(); },
  toast: (m) => toast(m),
  onZoom: (z) => { const el = document.getElementById('tlZoom'); el.value = String(Math.round(Math.log(z) / Math.log(40) * 100)); },
});

// ---------------------------------------------------------------- the picked thing, the speed graph, reference pictures
const hostBase = {
  project: () => project, version: () => projVersion, currentT: () => currentT, seek: (t) => timeline.host.seek(t, { scrub: true }), commit: (l) => timeline.host.commit(l), live: (l) => timeline.host.live(l), toast: (m, k) => toast(m, k), wake: () => wake(),
  selectedMove: () => timeline.selMove, selectedObject: () => selectedObjId, picture: (f) => timeline.picture(f),
  /** Runs one of the shared operations on the project. done(result) may return a sentence for the person. */
  apply: (fn, label, done = null) => {
    let r; try { r = fn(structuredClone(project)); } catch (e) { toast(escapeHtml(e.message), 'warn'); return false; }
    adoptEdit(r.project, label); const say = done?.(r); if (say) toast(escapeHtml(say), 'ok'); return true;
  },
};
function adoptEdit(next, label) { project = repairProject(next); currentT = Math.min(currentT, project.duration); rebuildWorldMeshes(); timeline.host.commit(label); renderTimeline(); }
async function uploadStill(file) { const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('The picture could not be read')); r.readAsDataURL(file); }); const d = await (await fetch('/api/stills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: file.name, data }) })).json(); if (!d.ok) throw new Error(d.error); return d.file; }
const roundable = () => project.objects.find(o => o.id === project.trackedSubject) || project.objects.find(o => o.kind === 'pill') || project.objects.find(o => o.highlight);
/** Points from t0 to the next one (or to t1) become one named move. */
function makeMove(t0, type, t1 = null) {
  const { start, end } = shotBounds(t0), to = t1 ?? project.keyframes.find(k => k.t > t0 + 1e-3 && !k.through && (k.t < end - 1e-3 || end >= project.duration - 1e-3))?.t; void start;
  if (to == null) return toast('There is no later camera point in this shot. Move the red line and save another view first');
  if (hostBase.apply((p) => movePoints(p, t0, to, type, roundable()?.id), type === 'orbit' ? 'Circle around it' : 'One move', (r) => `One move now: ${r.move.name}, up to ${r.move.peakSpeed} m per second`)) { timeline.pickMove(t0); }
}
const graph = new CurvePanel(document.getElementById('graphWrap'), { ...hostBase, timeline, selectMove: (t) => timeline.pickMove(t), onToggle: (on) => { timeline.compact = on; document.getElementById('btnGraph').classList.toggle('active', on); try { localStorage.setItem('framezero_graph', on ? '1' : '0'); } catch { /* private window */ } timeline.dirty = true; wake(); } });
const inspector = new Inspector(document.getElementById('inspector'), {
  ...hostBase, graph: (c) => graph.open(true, c), makeMove, roundable, rebuild: () => rebuildWorldMeshes(), audit: () => easyUI?.audit(), pickAction: (id) => { timeline.selAction = id; timeline.dirty = true; },
  isMoving: (id) => { const o = project.objects.find(x => x.id === id); return hasChannel(o, 'pos'); },
  loop: (t0, t1) => { timeline.range = { t0, t1 }; currentT = t0; timeline.dirty = true; if (!isPlaying) togglePlay(); },
  savePose: (t) => { const name = `View ${(project.poses || []).length + 1}`; hostBase.apply((p) => setPoses(p, { save: [{ name, t }] }), `Saved "${name}"`, () => `Saved as “${name}”. Claude can use it by that name`); },
});
const reference = HEADLESS ? null : initReference({ ...hostBase, uploadStill });
/** One-click fixes of the camera check. */
function fixIssue(d, how) {
  if (how === 'around') return hostBase.apply((p) => cameraMove(p, { type: 'orbit', around: d.objectId, from: { t: d.segment[0] }, to: { t: d.segment[1] }, t0: d.segment[0], t1: d.segment[1], direction: 'shortest' }), 'Goes around it now', (r) => `The camera now goes around (${r.move.sweepDeg}°), never closer than ${r.move.closest?.metres ?? '?'} m`);
  return hostBase.apply((p) => applyFix(p, { how, t: d.t, object: d.objectId }), 'Fixed a camera note', (r) => r.fixed);
}
/** F: brings the picked thing into the map. */
function framePlanOn() {
  const o = project.objects.find(x => x.id === selectedObjId), m = timeline.selMove != null, trail = planTrails().objects.find(x => x.o.id === selectedObjId);
  if (m || !o) { planView.needsFit = true; return; }
  const pts = trail ? trail.pts.map(p => p.pos) : [evaluateObjectPos(o, storyNow(), project.duration)], xs = pts.map(p => p[0]), zs = pts.map(p => p[2]), pad = Math.max(0.6 * setScale(), Math.max(...(o.size || [1]).filter((_, i) => i !== 1)) * 2.4);
  planView.cx = (Math.min(...xs) + Math.max(...xs)) / 2; planView.cz = (Math.min(...zs) + Math.max(...zs)) / 2; planView.scale = clamp(Math.min(planCanvas.width / (Math.max(...xs) - Math.min(...xs) + pad), planCanvas.height / (Math.max(...zs) - Math.min(...zs) + pad)), 3, 420 / setScale());
}

// What changed while the person was not looking
let lastSeen = null;
function noteRemoteChange(before, meta) {
  if (before.name !== project.name) { hideChanges(); return; }   // another project was opened
  lastSeen ||= before; const d = diffProjects(lastSeen, project), n = d.added.length + d.removed.length + d.changed.length; if (!n) return hideChanges();
  document.getElementById('changeText').innerHTML = `<b>${meta.source === 'mcp' ? 'Claude' : 'Another window'}</b> changed ${n} thing${n === 1 ? '' : 's'}`;
  document.getElementById('changeList').innerHTML = shortList([...d.added.map(x => `Added: ${x}`), ...d.changed.map(x => `Changed: ${x}`), ...d.removed.map(x => `Removed: ${x}`)], 30).map(x => `<li>${escapeHtml(x)}</li>`).join('');
  document.getElementById('changeBar').style.display = '';
}
function hideChanges() { lastSeen = null; document.getElementById('changeBar').style.display = 'none'; document.getElementById('changeList').hidden = true; }

function bumpVersion() {
  projVersion++;
  wake();
  if (timeline) timeline.dirty = true;
}

// ============================================================================
// HIGH-RES IN-BROWSER EXPORTERS (2K/4K Still PNG, Pure Depth, 12-Panel Sheet, WebM, Offline MP4)
// ============================================================================
/**
 * Renders one clean optical frame (no HUD / overlays / director helpers) at exactly width x height and
 * hands the WebGL canvas to `consume` BEFORE the renderer is resized back (resizing clears it).
 * opts: { look, motionBlur (default true), dof (default project.dofEnabled) }
 */
function renderOffscreen(t, width, height, opts, consume) {
  const prevLook = project.look;
  if (opts.look) project.look = opts.look;

  const prevW = glRenderer.domElement.width, prevH = glRenderer.domElement.height;
  glRenderer.setSize(width, height, false);
  directorGroup.visible = false;
  renderPass = 'export';
  plainDepth = Boolean(opts.plainDepth);
  applyRenderLook(project.look, false);

  try {
    const st = setSceneAtTime(t, true);
    const samples = (opts.motionBlur !== false && project.shutterAngle > 0) ? shutterSamplesFor(t, width, height) : 1;
    optical.renderOpticalFrame(
      scene, finalCam,
      {
        width, height,
        focalLength: st.lens,
        aperture: st.aperture,
        focusDistance: st.focusDist,
        sensorHeight: st.gateHeight,
        dofEnabled: opts.dof ?? project.dofEnabled,
        depthEps: project.sceneScale === 'tabletop' ? 0.008 : 0.05,
      },
      samples,
      (tSub) => setSceneAtTime(tSub, true),
      t,
      1 / (project.fps || 24),
      project.shutterAngle,
      (span) => shutterWindow(project, t, span)
    );
    return consume(glRenderer.domElement);
  } finally {
    project.look = prevLook;
    renderPass = 'final'; plainDepth = false;
    glRenderer.setSize(prevW, prevH, false);
    applyRenderLook(project.look, false);
  }
}

/**
 * Sub-frames needed so neighbouring motion-blur copies sit <= ~3 px apart (measured on 1080-line frames and
 * scaled with resolution) — 9 for calm frames, up to 64 for whips, where 9 copies show as visible steps.
 * Measures real screen motion over the open shutter: a grid of scene points plus every object's corners.
 */
function shutterSamplesFor(t, width, height) {
  const half = 0.5 * (1 / (project.fps || 24)) * Math.min(1, (project.shutterAngle || 0) / 360);
  const st0 = setSceneAtTime(t, true);
  finalCam.updateMatrixWorld(true);
  const grid = [];
  for (const x of [-0.9, 0, 0.9]) for (const y of [-0.9, 0, 0.9]) {
    const dir = new THREE.Vector3(x, y, 0.5).unproject(finalCam).sub(finalCam.position).normalize();
    for (const d of [st0.focusDist, 30]) grid.push(dir.clone().multiplyScalar(d).add(finalCam.position));
  }
  const project2D = (tt) => {
    const st = setSceneAtTime(Math.max(0, tt), true);
    finalCam.updateMatrixWorld(true);
    const pts = grid.map(p => p.clone());
    for (const o of project.objects || []) {
      if (o.kind === 'cue') continue;
      const [w, h, dz] = o.size || [0.5, 1.8, 0.5], grp = hasObjectKeys(o) && meshMap.get(o.id);
      if (grp) {   // keyed objects also turn and grow: measure their real corners
        grp.updateMatrixWorld(true);
        for (const x of [-w / 2, w / 2]) for (const y of [0, h]) for (const z of [-dz / 2, dz / 2]) pts.push(new THREE.Vector3(x, y, z).applyMatrix4(grp.matrixWorld));
        continue;
      }
      const p = evaluateObjectPos(o, st.clocks.storyT, project.duration);
      for (const dx of [-w / 2, w / 2]) for (const y of [0, h]) pts.push(new THREE.Vector3(p[0] + dx, p[1] + y, p[2]));
    }
    return pts.map(p => {
      const inFront = p.clone().applyMatrix4(finalCam.matrixWorldInverse).z < -0.15;
      const n = p.project(finalCam);
      return inFront && Math.abs(n.x) < 1.3 && Math.abs(n.y) < 1.3 ? [n.x * width / 2, n.y * height / 2] : null;
    });
  };
  const [wa, wb] = shutterWindow(project, t, half * 2);
  const a = project2D(wa), m = project2D((wa + wb) / 2), b = project2D(wb);
  setSceneAtTime(t, true);
  let px = 0;
  for (let i = 0; i < a.length; i++) if (a[i] && m[i] && b[i]) px = Math.max(px, Math.hypot(m[i][0] - a[i][0], m[i][1] - a[i][1]) + Math.hypot(b[i][0] - m[i][0], b[i][1] - m[i][1]));
  const step = 3 * Math.max(1, Math.min(width, height) / 1080);
  return Math.max(9, Math.min(64, Math.ceil(px / step) + 1));
}

function renderOffscreenDataURL(t, width, height, overrideLook = null, useFullMotionBlur = true, dof = undefined) {
  return renderOffscreen(t, width, height, { look: overrideLook, motionBlur: useFullMotionBlur, dof, plainDepth: overrideLook === 'depth' }, (glCanvas) => {
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = width; tmpCanvas.height = height;
    tmpCanvas.getContext('2d').drawImage(glCanvas, 0, 0, width, height, 0, 0, width, height);
    return tmpCanvas.toDataURL('image/png');
  });
}

/** "<project>_t03-25s_<tag>.<ext>" — the time keeps stills of different moments apart. */
function exportName(tag, ext, t = null) {
  const base = [...safeName(project.name || 'shot')].slice(0, 32).join('');
  return `${base}${t === null ? '' : `_t${t.toFixed(2).padStart(5, '0').replace('.', '-')}s`}_${tag}.${ext}`;
}

/** Browser download + copy in exports/. Resolves to the saved path, or null when the local copy failed. */
async function triggerDownload(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  try {
    const res = await fetch('/api/export-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, dataUrl }),
    });
    const data = await res.json();
    return data.ok ? data.path : null;
  } catch { return null; }
}

function reportSaved(filename, savedPath) {
  if (savedPath) { setExportStatus(`Saved ${savedPath}`); toast('Saved. Press “Open my saved files” in 3 Export to see it', 'ok'); }
  else { setExportStatus(`Downloaded ${filename} (could not save a copy in exports/)`); toast('Downloaded, but could not save a copy in exports/', 'warn'); }
}

function exportStill(scale = 2, overrideLook = null) {
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const longEdge = scale >= 4 ? 3840 : 2048;
  const w = asp.ratio >= 1 ? longEdge : Math.round(longEdge * asp.ratio);
  const h = asp.ratio >= 1 ? Math.round(longEdge / asp.ratio) : longEdge;
  const pureDepth = overrideLook === 'depth';
  setExportStatus(pureDepth ? `Making the depth map (${w}×${h})…` : `Making the picture (${w}×${h})…`);
  requestAnimationFrame(async () => {
    const t = currentT;
    const url = pureDepth
      ? renderOffscreenDataURL(t, w, h, 'depth', false, false)
      : renderOffscreenDataURL(t, w, h, overrideLook, true);
    const tag = overrideLook || project.look;
    const fname = exportName(`${tag}_${w}x${h}`, 'png', t);
    reportSaved(fname, await triggerDownload(url, fname));
  });
}

function exportFramesSheet() {
  setExportStatus('Making the storyboard…');
  return buildFramesSheetDataURL().then(async (url) => {
    const fname = exportName('frames_sheet_12', 'png');
    reportSaved(fname, await triggerDownload(url, fname));
  });
}

/** Storyboard sheet: 12 even steps, or the given times. Each panel says when it is, what moves, and whether the rig can do it. */
function buildFramesSheetCanvas(wanted = null, cols = 4) {
  const count = wanted?.length || 12, rows = Math.ceil(count / (cols = Math.min(cols, count)));
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const tw = 480, th = Math.round(tw / asp.ratio);
  const pad = 12, labelH = 46;
  const sheet = document.createElement('canvas');
  sheet.width = cols * (tw + pad) + pad;
  sheet.height = rows * (th + labelH + pad) + pad;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#0d0f14';
  ctx.fillRect(0, 0, sheet.width, sheet.height);

  const panels = [];
  {
    for (let i = 0; i < count; i++) {
    const t = wanted ? clamp(wanted[i], 0, project.duration) : (i / (count - 1)) * project.duration;
    const st = evaluateCameraAt(project, t, false);
        const col = i % cols, row = Math.floor(i / cols);
        const x = pad + col * (tw + pad);
        const y = pad + row * (th + labelH + pad);
        renderOffscreen(t, tw, th, { look: null, motionBlur: false }, (gl) => { ctx.drawImage(gl, 0, 0, gl.width, gl.height, x, y, tw, th); });
        ctx.fillStyle = '#181c24';
        ctx.fillRect(x, y + th, tw, labelH);
        ctx.fillStyle = '#e59a3c';
        ctx.font = 'bold 13px monospace';
        ctx.fillText(`#${i + 1}  ${t.toFixed(2)}s`, x + 8, y + th + 17);
        ctx.fillStyle = '#cfd5e6';
        ctx.font = '12px monospace';
        ctx.fillText(`S${st.shotIndex + 1} · ${Math.round(st.lens)}mm · f/${st.aperture.toFixed(1)} · H ${st.pos[1].toFixed(1)}m${st.clocks.storyScale < 0.95 ? ` · ${st.clocks.storyScale.toFixed(2)}×` : ''}`, x + 112, y + th + 17);
        const rig = momentStatus(project, t), doing = (project.objects || []).filter(o => hasObjectKeys(o) && o.kind !== 'light').map(o => [o.id, o.kind === 'cue' ? (renderStateAt(o, t, st.clocks.storyT, project.duration, 'export').visible ? 'showing' : null) : activityAt(o, st.clocks.storyT)])
          .concat((project.objects || []).filter(o => o.kind === 'cue' && !hasObjectKeys(o) && renderStateAt(o, t, st.clocks.storyT, project.duration, 'export').visible).map(o => [o.id, 'showing'])).filter(([, a]) => a).map(([id, a]) => `${id}: ${a}`);
        const mark = (project.markers || []).find(m => Math.abs(m.t - t) < 0.02)?.label;
        ctx.font = '12px monospace';
        ctx.fillStyle = rig.ok ? '#7ee2b8' : '#ff6b6b';
        const status = rig.ok ? 'rig ok' : `TOO FAST ${rig.over.join(' ')}`;
        ctx.fillText(status, x + 8, y + th + 36);
        ctx.fillStyle = '#cfd5e6';
        ctx.fillText([mark && `"${mark}"`, ...doing].filter(Boolean).join('  '), x + 18 + ctx.measureText(status).width, y + th + 36, tw - 30 - ctx.measureText(status).width);
        if (!rig.ok) { ctx.strokeStyle = '#ff3b3b'; ctx.lineWidth = 4; ctx.strokeRect(x - 2, y - 2, tw + 4, th + labelH + 4); }
        panels.push({ t: +t.toFixed(3), rigOk: rig.ok, ...(rig.ok ? {} : { over: rig.over }), ...(doing.length ? { objects: doing } : {}), ...(mark ? { marker: mark } : {}) });
    }
  }
  return { sheet, panels };
}
const buildFramesSheetDataURL = async () => { await modelsReady(); return buildFramesSheetCanvas().sheet.toDataURL('image/png'); };

/**
 * One picture of any project for the server (Claude's inline images). job: { mode: still | depth | sheet | preview, t, width,
 * height, times, inlineWidth }. Returns base64 { png (the full file), jpeg (small, to look at), width, height, panels }.
 */
async function takePicture(proj, job) {
  loadProject(proj);
  await modelsReady(); rebuildWorldMeshes();
  let full, panels;
  if (job.mode === 'motion') return motionPictures(job);
  if (job.mode === 'sheet') ({ sheet: full, panels } = buildFramesSheetCanvas(job.times?.length ? job.times : null, job.times?.length === 2 ? 2 : job.times?.length <= 9 && job.times?.length !== 4 && job.times?.length !== 8 ? 3 : 4));
  else {
    full = document.createElement('canvas'); full.width = job.width; full.height = job.height;
    renderOffscreen(job.t || 0, job.width, job.height, { look: job.mode === 'depth' ? 'depth' : null, motionBlur: job.mode === 'still', dof: job.mode === 'depth' ? false : undefined, plainDepth: job.mode === 'depth' }, (gl) => { full.getContext('2d').drawImage(gl, 0, 0, gl.width, gl.height, 0, 0, full.width, full.height); });
  }
  const strip = (url) => url.slice(url.indexOf(',') + 1), out = { width: full.width, height: full.height, panels };
  if (job.file !== false) out.png = strip(full.toDataURL('image/png'));
  if (job.inlineWidth) {
    const k = Math.min(1, job.inlineWidth / Math.max(full.width, full.height)), small = document.createElement('canvas');
    small.width = Math.round(full.width * k); small.height = Math.round(full.height * k);
    const c = small.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(full, 0, 0, small.width, small.height);
    out.jpeg = strip(small.toDataURL('image/jpeg', 0.86));
  }
  return out;
}

/** A stretch of movement as pictures: strip of moments, map with trails, frames for a small GIF. */
async function motionPictures(job) {
  const t0 = clamp(job.t0 || 0, 0, project.duration), t1 = clamp(job.t1 ?? project.duration, t0 + 0.04, project.duration), n = clamp(job.panels || 8, 3, 12), times = Array.from({ length: n }, (_, i) => +(t0 + (t1 - t0) * i / (n - 1)).toFixed(3));
  const code = (c, q = 0.84) => { const u = c.toDataURL('image/jpeg', q); return u.slice(u.indexOf(',') + 1); }, shrink = (c, w) => { const s = document.createElement('canvas'); s.width = Math.min(w, c.width); s.height = Math.round(c.height * s.width / c.width); const x = s.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, s.width, s.height); return s; };
  const { sheet } = buildFramesSheetCanvas(times, n <= 6 ? 3 : 4), map = document.createElement('canvas'); map.width = 900; map.height = 640; motionMap(map, project, t0, t1);
  const frames = []; let fps = 0;
  if (job.gif) {
    fps = t1 - t0 > 6 ? 8 : 15; const asp = ASPECTS[project.aspect] || ASPECTS['16:9'], w = asp.ratio >= 1 ? 360 : Math.round(360 * asp.ratio), h = Math.round(w / asp.ratio), c = document.createElement('canvas'); c.width = w & ~1; c.height = h & ~1;
    const total = Math.min(120, Math.max(2, Math.round((t1 - t0) * fps)));
    for (let i = 0; i < total; i++) { renderOffscreen(t0 + (t1 - t0) * i / (total - 1), c.width, c.height, { motionBlur: false, dof: false }, (gl) => { c.getContext('2d').drawImage(gl, 0, 0, gl.width, gl.height, 0, 0, c.width, c.height); }); frames.push(code(c, 0.8)); }
  }
  return { strip: code(shrink(sheet, 1280)), map: code(map), times, frames, fps };
}

let webmBusy = false;
async function recordWebMVideo() {
  if (webmBusy) return;
  const btn = document.getElementById('btnExpWebM');
  webmBusy = btn.disabled = true;
  try { await recordWebM(); }
  catch (err) { setExportStatus(`WebM failed: ${err.message}`); }
  finally { webmBusy = btn.disabled = false; }
}

async function recordWebM() {
  if (typeof MediaRecorder === 'undefined') { setExportStatus('WebM recording is not supported in this browser'); return; }
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const w = asp.w, h = asp.h;
  const fps = project.fps || 24;
  const t0 = Number(document.getElementById('expStart').value || 0);
  const t1 = Math.min(project.duration, Number(document.getElementById('expEnd').value || project.duration));
  if (!(t1 > t0)) { setExportStatus(`Nothing to record: the end (${t1}s) must be after the start (${t0}s).`); return; }
  const total = Math.max(1, Math.round((t1 - t0) * fps));
  const wasPlaying = isPlaying;
  isPlaying = false;

  // Pass 1: render every frame (full adaptive shutter blur + DOF) to compressed blobs. Render time no longer
  // affects video timing, so slow GPUs can't stretch / stutter the WebM.
  const frames = [];
  for (let i = 0; i < total; i++) {
    const tt = t0 + i / fps;
    const blob = await new Promise(res => renderOffscreen(tt, w, h, {}, (glCanvas) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(glCanvas, 0, 0, w, h, 0, 0, w, h);
      c.toBlob(res, 'image/png');
    }));
    frames.push(blob);
    if (i % 6 === 0) { setExportStatus(`Rendering WebM frames ${i + 1}/${total}...`); await new Promise(r => setTimeout(r, 0)); }
  }

  // Pass 2: real-time playback into MediaRecorder with frame-accurate scheduling
  const recCanvas = document.createElement('canvas');
  recCanvas.width = w; recCanvas.height = h;
  const rctx = recCanvas.getContext('2d');
  const stream = recCanvas.captureStream(0);
  const track = stream.getVideoTracks()[0];
  const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m));
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise(resolve => { recorder.onstop = resolve; });

  setExportStatus(`Encoding ${total} frames (${w}×${h} WebM, ${(total / fps).toFixed(2)}s)...`);
  let next = await createImageBitmap(frames[0]);
  recorder.start();
  const startMs = performance.now();
  for (let i = 0; i < total; i++) {
    const bmp = next;
    rctx.drawImage(bmp, 0, 0, w, h);
    track.requestFrame?.();
    bmp.close();
    next = i + 1 < total ? await createImageBitmap(frames[i + 1]) : null;
    const wait = startMs + ((i + 1) * 1000) / fps - performance.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }
  recorder.stop();
  await done;
  isPlaying = wasPlaying;

  const blob = new Blob(chunks, { type: 'video/webm' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = exportName(project.look, 'webm');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  setExportStatus(`Saved ${a.download}`);
}

let mp4RenderId = null;   // set while this tab waits for its own MP4 render

function showRenderProgress({ id, done, total }) {
  if (id !== mp4RenderId) return;
  setExportStatus(done < total ? `Making your video: ${Math.floor((done / total) * 100)}% (picture ${done} of ${total})` : 'Finishing the video file…');
}

async function triggerOfflineFlipbookMP4() {
  if (mp4RenderId) return;
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const t0 = Number(document.getElementById('expStart').value || 0);
  const t1 = Math.min(project.duration, Number(document.getElementById('expEnd').value || project.duration));
  if (!(t1 > t0)) { setExportStatus(`Nothing to render: the end (${t1}s) must be after the start (${t0}s).`); return; }
  const btn = document.getElementById('btnExpOfflineMP4');
  mp4RenderId = `${CLIENT_ID}-${Date.now()}`;
  btn.disabled = true;
  setExportStatus('Preparing your video. This can take a few minutes; you can keep working…');
  try {
    const res = await fetch('/api/render-offline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, mode: 'mp4', start: t0, end: t1, width: asp.w, height: asp.h, source: 'ui', renderId: mp4RenderId }),
    });
    const data = await res.json();
    if (data.ok) { setExportStatus(`Video ready: ${data.output}`); toast('Video ready. Press “Open my saved files” to see it', 'ok'); }
    else setExportStatus(`Error: ${data.error}`);
  } catch (err) {
    setExportStatus(`The video could not be made: the studio did not answer (${err.message})`);
  } finally {
    mp4RenderId = null;
    btn.disabled = false;
  }
}

// ============================================================================
// UI WIRING & INSPECTORS
// ============================================================================
function setExportStatus(msg) {
  document.getElementById('exportStatus').textContent = msg;
}

let easyUI = null;   // easy_ui.js: start screen, help, Claude panel, camera check
const KIND_NAMES = { pill: 'Person', box: 'Wall / box', pillar: 'Pillar', cone: 'Tree', vehicle: 'Vehicle', cue: 'Effect', cylinder: 'Round block', sphere: 'Ball', plane: 'Flat surface', cove: 'Backdrop', mesh: '3D model', light: 'Light' };
const SHAPE_NAMES = { '': 'Flash ball', sphere: 'Glowing ball', box: 'Glowing box', strip: 'Glowing strip', disc: 'Glowing disc', ring: 'Shockwave ring', burst: 'Particle burst', cone: 'Light beam' };
const LIGHT_NAMES = { key: 'Main light', rim: 'Light from behind', strip: 'Light strip', fill: 'Soft fill light' };
function fmtTime(s) {
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(2).padStart(5, '0');
  return `${String(m).padStart(2, '0')}:${sec}`;
}

function refreshAudit() {
  const a = runPhysicsAudit(project);
  easyUI?.onAudit(a);
}

/** "Fix the speed for me" in the camera check. Returns what is left to say, in plain words. */
function fitRig() {
  const r = fitToRig(project);
  syncMoveKeys(project);
  noteAction('Made the camera move possible'); bumpVersion(); renderTimeline(); syncOpticsUI(); refreshAudit();
  if (!r.changes.length) return 'Nothing had to change.';
  return r.fits ? `Done. The camera now tops out at ${r.after.maxSpeed} m per second and ${r.after.maxRot}° per second.`
    : 'Calmer now, but still too fast in places. Make the video longer or the move shorter.';
}

/** Shots can follow their own person; change what is in effect at the playhead, or the click would seem to do nothing. */
function followSubject(id) {
  const region = rigRegionAt(project, currentT);
  if (region && region.track !== undefined) region.track = id; else project.trackedSubject = id;
  rebuildObjectListUI();
}

function rebuildObjectListUI() {
  const list = document.getElementById('objectList');
  list.innerHTML = '';
  for (const obj of project.objects) {
    const row = document.createElement('div');
    row.className = 'obj-item' + (obj.id === selectedObjId ? ' active' : '');
    const isTracked = trackedIdAt(project, currentT) === obj.id;
    row.innerHTML = `
      <span class="obj-dot" style="background:${hasOwnColor(obj) ? obj.color || '#c96a5b' : '#8b92a6'}"></span>
      <span class="obj-name">${escapeHtml(obj.name)}${isTracked ? ' <span title="The camera follows this">🎯</span>' : ''}</span>
      <span class="obj-kind">${KIND_NAMES[obj.kind] || obj.kind}</span>
    `;
    row.addEventListener('click', () => {
      selectedObjId = obj.id;
      gizmoTarget = 'object';
      document.getElementById('btnGizmoCam').classList.remove('active');
      updateGizmoAttachment();
      rebuildObjectListUI();
      syncObjectInspector();
      timeline.selMove = null; timeline.selAction = null; inspector.select('object', obj.id);
    });
    row.addEventListener('dblclick', () => {
      followSubject(obj.id);
    });
    list.appendChild(row);
  }
  syncObjectInspector();
}

const hasOwnColor = (o) => ['pill', 'cue', 'light'].includes(o.kind) || o.highlight === true;
const el = (id) => document.getElementById(id);
const setFields = (ids, values) => ids.forEach((id, i) => { if (document.activeElement !== el(id)) el(id).value = r3(values[i]); });
/** Position, turn and points of the selected object: these follow the red line. */
let inspectorSig = '';
function syncObjectLive() {
  const obj = project.objects.find(o => o.id === selectedObjId);
  if (!obj || !hasObjectKeys(obj)) { inspectorSig = ''; return; }
  const sig = `${projVersion}|${obj.id}|${currentT}`;
  if (sig === inspectorSig) return;
  inspectorSig = sig;
  const s = evaluateObject(obj, storyNow(), project.duration);
  setFields(['objKX', 'objKY', 'objKZ'], s.pos); setFields(['objRX', 'objRY', 'objRZ'], s.rot);
}

function syncObjectInspector() {
  const panel = document.getElementById('objectInspector');
  const obj = project.objects.find(o => o.id === selectedObjId);
  if (!obj) { panel.style.display = 'none'; return; }
  panel.style.display = 'block';
  document.getElementById('objName').value = obj.name;
  document.getElementById('objColor').value = obj.color || '#c96a5b';
  const show = (id, on, as = 'block') => { el(id).style.display = on ? as : 'none'; };
  show('objColorRow', hasOwnColor(obj));
  show('objOwnColorRow', !['pill', 'cue', 'light'].includes(obj.kind), 'flex');
  el('objHighlight').checked = obj.highlight === true;
  const choices = obj.kind === 'cue' ? SHAPE_NAMES : obj.kind === 'light' ? LIGHT_NAMES : null;
  show('objShapeRow', choices);
  if (choices) {
    el('objShapeLabel').textContent = obj.kind === 'cue' ? 'Effect shape' : 'Kind of light (a guide for you and the AI prompt, never in the picture)';
    el('objShape').innerHTML = Object.entries(choices).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    el('objShape').value = obj.kind === 'cue' ? obj.shape || '' : obj.light || 'key';
  }
  show('objSidesRow', obj.kind === 'cylinder');
  if (document.activeElement !== el('objSides')) el('objSides').value = obj.sides || 64;
  show('objShowRow', obj.kind !== 'light', '');   // '' keeps pro-only hiding in charge
  el('objRenderIn').value = obj.renderIn || 'both';
  const keyed = hasObjectKeys(obj);
  show('objKeyedRow', keyed);
  show('btnObjStill', keyed, '');
  document.querySelectorAll('.obj-line').forEach(x => { x.style.display = keyed && hasChannel(obj, 'pos') ? 'none' : 'block'; });
  el('objSizeLabel').textContent = obj.shape === 'ring' ? 'Size: first radius, thickness, last radius (m)' : obj.shape === 'burst' ? 'Size: spread, height, particle size (m)' : 'Size: width, height, depth (m)';
  inspectorSig = ''; syncObjectLive();
  document.getElementById('objDotRow').style.display = obj.kind === 'light' ? 'none' : 'flex';
  document.getElementById('objFacingDot').parentElement.style.display = obj.kind === 'pill' ? '' : 'none';
  document.getElementById('objCueRow').style.display = obj.kind === 'cue' ? 'block' : 'none';
  document.getElementById('objFacingDot').checked = obj.facingDot !== false;
  [document.getElementById('objSX').value, document.getElementById('objSY').value, document.getElementById('objSZ').value] = obj.posStart;
  [document.getElementById('objEX').value, document.getElementById('objEY').value, document.getElementById('objEZ').value] = obj.posEnd;
  [document.getElementById('objW').value, document.getElementById('objH').value, document.getElementById('objD').value] = obj.size;
  if (obj.kind === 'cue') {
    document.getElementById('objCueStart').value = obj.cueStart ?? 0;
    document.getElementById('objCueEnd').value = obj.cueEnd ?? 0.5;
  }
}

function updateGizmoAttachment() {
  if (gizmoTarget === 'camera') {
    transformControls.attach(camProxy);
  } else {
    const grp = meshMap.get(selectedObjId);
    if (grp) transformControls.attach(grp);
    else transformControls.attach(camProxy);
  }
}

function syncCompBar() {
  document.querySelectorAll('#compAspects .seg').forEach(b => b.classList.toggle('active', b.dataset.asp === project.aspect));
  const ov = document.getElementById('compOverlay'); if (ov && ov.value !== (project.overlay || 'none')) ov.value = project.overlay || 'none';
}
/** Image Comp exports also put the matching zero-drift image prompt on the clipboard (one click → PNG + prompt). */
function compExport(scale, look) {
  // copy first, inside the click gesture (clipboard needs user activation), then render
  copyText(compilePrompt(project, currentT, 'image', profile), `Image prompt copied · rendering ${look === 'depth' ? 'Pure Depth' : scale === 4 ? '4K' : '2K'} PNG…`);
  exportStill(scale, look);
}
function syncOpticsUI() {
  syncCompBar();
  const st = evaluateCameraAt(project, currentT, false);
  const nameEl = document.getElementById('projectName');
  if (document.activeElement !== nameEl) nameEl.value = project.name || 'untitled';   // never retype under the user's cursor
  document.getElementById('selAspect').value = project.aspect;
  document.getElementById('selOverlay').value = project.overlay || 'thirds';
  document.getElementById('selSensor').value = project.sensor || 'full_frame';
  syncRigUI();
  const durEl = document.getElementById('selDuration'), dur = String(project.duration);
  if (durEl.value !== dur) {
    if (![...durEl.options].some(o => o.value === dur)) {   // lengths set by Claude or a file are not all in the list
      durEl.querySelector('[data-custom]')?.remove();
      const o = new Option(`${dur}s`, dur); o.dataset.custom = '1'; durEl.prepend(o);
    }
    durEl.value = dur;
  }
  document.getElementById('expEnd').value = String(project.duration);

  document.getElementById('sldLens').value = Math.round(st.lens);
  document.getElementById('valLens').textContent = `${Math.round(st.lens)}mm`;
  document.getElementById('sldAperture').value = st.aperture.toFixed(1);
  document.getElementById('valAperture').textContent = `f/${st.aperture.toFixed(1)}`;
  document.getElementById('sldFocusDist').value = st.focusDist.toFixed(1);
  document.getElementById('valFocusDist').textContent = `${st.focusDist.toFixed(2)}m`;
  document.getElementById('sldRoll').value = Math.round(st.keyRoll ?? st.roll);
  document.getElementById('valRoll').textContent = `${Math.round(st.keyRoll ?? st.roll)}°`;

  document.getElementById('chkDof').checked = project.dofEnabled !== false;
  document.getElementById('chkAutoFocus').checked = project.autoFocus !== false;
  document.getElementById('chkAutoDepth').checked = project.autoNormalizeDepth !== false;
  document.getElementById('sldDepthFar').value = project.depthFar ?? 26;
  document.getElementById('valDepthFar').textContent = `${project.depthFar ?? 26}m`;
  document.getElementById('sldDepthNear').value = project.depthNear ?? 0.6;
  document.getElementById('valDepthNear').textContent = `${project.depthNear ?? 0.6}m`;
  document.getElementById('chkLoop').checked = project.loop === true;
  { const lim = limitsFor(project, rigAt(project, currentT).rigDef);
    for (const [id, key] of [['limSpeed', 'maxSpeed'], ['limTurn', 'maxDegPerS']]) { el(id).placeholder = lim[key]; if (document.activeElement !== el(id)) el(id).value = project.rigLimits?.[key] ?? ''; } }
  document.getElementById('chkTabletop').checked = project.sceneScale === 'tabletop';
  document.getElementById('chkMbPreview').checked = Boolean(project.motionBlurPreview);

  if (project.keyframes[selectedKfIndex]) {
    document.getElementById('selEasing').value = project.keyframes[selectedKfIndex].easing || 'catmull';
  }

  document.querySelectorAll('#lookBtns .seg').forEach(b => b.classList.toggle('active', b.dataset.look === project.look));
  document.getElementById('badgeLook').textContent = { hybrid: 'Hybrid', depth: 'Depth', greybox: 'Grey', sketch: 'Sketch' }[project.look] || project.look;
  document.querySelectorAll('#shutterChips .chip').forEach(c => c.classList.toggle('active', Number(c.dataset.shutter) === project.shutterAngle));
}

function initStaticUI() {
  // Populate Rigs dropdown
  const selRig = document.getElementById('selRig');
  for (const [k, r] of Object.entries(RIGS)) {
    const opt = document.createElement('option');
    opt.value = k; opt.textContent = r.name;
    selRig.appendChild(opt);
  }

  // Populate Basic Color swatches
  const swWrap = document.getElementById('paletteSwatches');
  BASIC_PALETTE.forEach(c => {
    const s = document.createElement('div');
    s.className = 'swatch'; s.style.background = c.hex; s.title = c.name;
    s.addEventListener('click', () => {
      const obj = project.objects.find(o => o.id === selectedObjId);
      if (!obj) return;
      obj.color = c.hex;
      document.getElementById('objColor').value = c.hex;
      rebuildWorldMeshes();
    });
    swWrap.appendChild(s);
  });

  // Populate 12 Built-in Camera Moves
  const moveList = document.getElementById('moveList');
  CAMERA_MOVES.forEach(m => {
    const item = document.createElement('div');
    item.className = 'move-item';
    item.innerHTML = `<div><strong>${m.name}</strong><span class="move-meta">${m.desc}</span></div><span class="obj-kind">${RIGS[m.rig]?.name.replace(/ \(.*/, '') || m.rig}</span>`;
    item.addEventListener('click', () => applyBuiltInMove(m));
    moveList.appendChild(item);
  });

  // Tabs
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('pane-' + btn.dataset.tab).classList.add('active');
    });
  });

  // Layout switcher
  document.querySelectorAll('#layoutBtns .seg').forEach(btn => {
    btn.addEventListener('click', () => setLayout(btn.dataset.layout));
  });

  // Look switcher
  document.querySelectorAll('#lookBtns .seg').forEach(btn => {
    btn.addEventListener('click', () => {
      project.look = btn.dataset.look;
      applyRenderLook(project.look);
      syncOpticsUI();
    });
  });

  // Add Objects
  document.querySelectorAll('[data-add]').forEach(btn => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.add;
      const id = `${kind.toUpperCase()}_${Date.now().toString().slice(-3)}`;
      const defaults = {
        pill:    { name: 'Hero Pill',  size: [0.5, 1.8, 0.36], color: '#c96a5b', posStart: [0, 0, 0], posEnd: [0, 0, -4], facingDot: true },
        box:     { name: 'Wall / Box', size: [3, 4, 3],        color: '#888888', posStart: [4, 0, -3], posEnd: [4, 0, -3] },
        pillar:  { name: 'Pillar',     size: [0.4, 4, 0.4],    color: '#888888', posStart: [-2.5, 0, -2], posEnd: [-2.5, 0, -2] },
        cone:    { name: 'Pine Tree',  size: [1.8, 5, 1.8],    color: '#888888', posStart: [3, 0, -6], posEnd: [3, 0, -6] },
        vehicle: { name: 'Vehicle',    size: [1.85, 1.45, 4.3],color: '#888888', posStart: [2.5, 0, -2], posEnd: [2.5, 0, -8] },
        cue:     { name: 'VFX Flash',  size: [0.65, 0.65, 0.65], color: '#f5a623', posStart: [0, 1.5, -2], posEnd: [0, 1.5, -2], cueStart: +currentT.toFixed(2), cueEnd: +(currentT + 0.3).toFixed(2) },
      }[kind];
      if (kind === 'pill') Object.assign(defaults, nextPillIdentity(project.objects));
      if (project.sceneScale === 'tabletop') {
        defaults.size = starterSize(kind, null, true);
        for (const k of ['posStart', 'posEnd']) defaults[k] = defaults[k].map(v => +(v * 0.2).toFixed(3));
      }
      project.objects.push({ id, kind, rotY: 0, ...defaults });
      selectedObjId = id;
      rebuildWorldMeshes();
    });
  });
  /** New object standing next to whatever the scene is about, at a size that fits the scene. */
  const addObject = (kind, name, extra = {}) => {
    const hero = project.objects.find(o => o.id === trackedIdAt(project, currentT)), at = hero ? evaluateObjectPos(hero, storyNow(), project.duration) : [0, 0, 0], k = setScale();
    const size = starterSize(kind, extra.shape, project.sceneScale === 'tabletop');
    const pos = kind === 'cove' ? [0, 0, 0] : kind === 'plane' ? [0, 0, 0] : kind === 'light' ? [at[0] + 2 * k, 2 * k + at[1], at[2] + 2 * k] : kind === 'cue' ? at : [at[0] + 1.2 * k, 0, at[2]];
    const id = `${kind.toUpperCase()}_${Date.now().toString().slice(-5)}`;
    project.objects.push({ id, kind, name, rotY: 0, size, color: '#888888', posStart: pos.map(r3), posEnd: pos.map(r3), ...extra });
    selectedObjId = id;
    noteAction(`Added ${name}`);
    rebuildWorldMeshes(); refreshAudit();
  };
  const under = (b) => { const r = b.getBoundingClientRect(); return [r.left, r.bottom + 2]; };
  el('btnAddShape').addEventListener('click', (e) => showMenu([
    { label: 'Round block', action: () => addObject('cylinder', 'Round block', { sides: 64 }) },
    { label: 'Hexagon block', action: () => addObject('cylinder', 'Hexagon block', { sides: 6 }) },
    { label: 'Ball', action: () => addObject('sphere', 'Ball') },
    { label: 'Flat surface', action: () => addObject('plane', 'Flat surface') },
    { label: 'Studio backdrop', action: () => addObject('cove', 'Studio backdrop') },
    { label: 'Light (guide only, not in the picture)', action: () => addObject('light', 'Main light', { light: 'key', color: '#ffe9c9' }) },
    { sep: true },
    { label: '3D model from a file…  (GLB, glTF, OBJ)', action: () => el('fileImportModel').click() },
  ], ...under(e.currentTarget)));
  el('btnAddEffect').addEventListener('click', (e) => showMenu(['ring', 'burst', 'strip', 'disc', 'cone', 'sphere', 'box'].map(shape => ({
    label: SHAPE_NAMES[shape],
    action: () => addObject('cue', SHAPE_NAMES[shape], { shape, color: shape === 'ring' ? '#d8cfc0' : '#f5a623', cueStart: r3(currentT), cueEnd: r3(Math.min(project.duration, currentT + (['ring', 'burst'].includes(shape) ? 0.75 : 2))) }),
  })), ...under(e.currentTarget)));
  el('fileImportModel').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = no; r.readAsDataURL(f); });
      const m = await (await fetch('/api/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: f.name, data }) })).json();
      if (!m.ok) throw new Error(m.error);
      const L = project.sceneScale === 'tabletop' ? 0.3 : 1;
      addObject('mesh', f.name.replace(/\.[^.]+$/, '').slice(0, 40), { model: m.model, size: m.proportions.map(v => +(v * L).toFixed(4)), color: '#c96a5b' });
      toast(`Added the 3D model. Its longest side is ${L * 100} cm; change the size on the left if needed`, 'ok');
    } catch (err) { toast(`Could not add the 3D model: ${escapeHtml(err.message || 'the studio did not answer')}`, 'warn'); }
  });

  // Object inspector live bindings
  const bindObjField = (elId, fn) => document.getElementById(elId).addEventListener('input', (e) => {
    const obj = project.objects.find(o => o.id === selectedObjId);
    if (!obj) return;
    fn(obj, e.target);
    rebuildWorldMeshes();
  });
  bindObjField('objName', (o, el) => { o.name = el.value; });
  bindObjField('objColor', (o, el) => { o.color = el.value; });
  bindObjField('objFacingDot', (o, el) => { o.facingDot = el.checked; });
  bindObjField('objSX', (o, el) => { o.posStart[0] = +el.value; });
  bindObjField('objSY', (o, el) => { o.posStart[1] = +el.value; });
  bindObjField('objSZ', (o, el) => { o.posStart[2] = +el.value; });
  bindObjField('objEX', (o, el) => { o.posEnd[0] = +el.value; });
  bindObjField('objEY', (o, el) => { o.posEnd[1] = +el.value; });
  bindObjField('objEZ', (o, el) => { o.posEnd[2] = +el.value; });
  bindObjField('objW', (o, el) => { o.size[0] = Math.max(0.005, +el.value); });
  bindObjField('objH', (o, el) => { o.size[1] = Math.max(0.002, +el.value); });
  bindObjField('objD', (o, el) => { o.size[2] = Math.max(0.005, +el.value); });
  bindObjField('objHighlight', (o, el) => { o.highlight = el.checked; if (el.checked && (!o.color || o.color === '#888888')) o.color = '#c96a5b'; });
  bindObjField('objShape', (o, el) => {
    if (o.kind === 'light') { o.light = el.value; return; }
    const was = JSON.stringify(o.size) === JSON.stringify(starterSize('cue', o.shape, project.sceneScale === 'tabletop'));
    if (o.name === SHAPE_NAMES[o.shape || '']) o.name = SHAPE_NAMES[el.value];
    if (el.value) o.shape = el.value; else delete o.shape;
    if (was || ['ring', 'burst'].includes(el.value)) o.size = starterSize('cue', o.shape, project.sceneScale === 'tabletop');   // their three numbers mean something else
  });
  el('objSides').addEventListener('change', (e) => { const o = project.objects.find(x => x.id === selectedObjId); if (o) { o.sides = clamp(Math.round(+e.target.value) || 64, 3, 64); rebuildWorldMeshes(); } });
  bindObjField('objRenderIn', (o, el) => { if (el.value === 'both') delete o.renderIn; else o.renderIn = el.value; });
  ['objKX', 'objKY', 'objKZ'].forEach((id, i) => bindObjField(id, (o, f) => {
    if (f.value === '' || !Number.isFinite(+f.value)) return;
    const cur = evaluateObjectPos(o, storyNow(), project.duration);
    moveObject(o, [0, 1, 2].map(c => (c === i ? +f.value - cur[c] : 0)));
  }));
  ['objRX', 'objRY', 'objRZ'].forEach((id, i) => bindObjField(id, (o, f) => {
    if (f.value === '' || !Number.isFinite(+f.value)) return;
    const rot = evaluateObject(o, storyNow(), project.duration).rot.slice(); rot[i] = +f.value;
    turnObject(o, rot);
  }));
  el('btnObjPoint').addEventListener('click', () => { if (selectedObjId) { timeline.addObjectPoint(selectedObjId, currentT); syncObjectInspector(); toast('Point added. Move the red line, then drag the object to where it should be by then', 'ok'); } });
  el('btnObjStill').addEventListener('click', () => { timeline.clearObjectPoints(selectedObjId); syncObjectInspector(); });
  for (const [id, key] of [['limSpeed', 'maxSpeed'], ['limTurn', 'maxDegPerS']]) el(id).addEventListener('change', (e) => {
    const lim = { ...(project.rigLimits || {}) };
    if (+e.target.value > 0) lim[key] = +e.target.value; else delete lim[key];
    if (Object.keys(lim).length) project.rigLimits = lim; else delete project.rigLimits;
    noteAction('Changed the camera limits'); refreshAudit();
  });
  el('chkLoop').addEventListener('change', (e) => {
    if (e.target.checked) project.loop = true; else delete project.loop;
    syncMoveKeys(project); noteAction(e.target.checked ? 'Endless loop on' : 'Endless loop off'); renderTimeline(); refreshAudit();
    if (e.target.checked && activeCuts(project).length) toast('This video has several shots. The loop then jumps from the last shot to the first, like a cut', '');
  });
  el('chkTabletop').addEventListener('change', (e) => {
    if (e.target.checked) project.sceneScale = 'tabletop'; else delete project.sceneScale;
    noteAction(e.target.checked ? 'Tabletop size' : 'Normal size'); planView.needsFit = true; pathLine.userData.sig = ''; refreshAudit();
  });
  el('sldDepthNear').addEventListener('input', (e) => {
    project.autoNormalizeDepth = false; project.depthNear = Math.min(+e.target.value, (project.depthFar ?? 26) - 0.1);
    syncOpticsUI();
  });
  bindObjField('objCueStart', (o, el) => { o.cueStart = +el.value; });
  bindObjField('objCueEnd', (o, el) => { o.cueEnd = +el.value; });

  document.getElementById('btnDeleteObj').addEventListener('click', () => {
    project.objects = project.objects.filter(o => o.id !== selectedObjId);
    if (project.trackedSubject === selectedObjId) project.trackedSubject = null;
    selectedObjId = project.objects[0]?.id || null;
    rebuildWorldMeshes();
  });
  document.getElementById('btnTrackSelected').addEventListener('click', () => {
    if (selectedObjId) followSubject(selectedObjId);
  });
  document.getElementById('btnClearTrack').addEventListener('click', () => {
    followSubject(null);
  });

  // Optics & Rig bindings
  document.getElementById('selAspect').addEventListener('change', (e) => { project.aspect = e.target.value; });
  document.getElementById('selOverlay').addEventListener('change', (e) => { project.overlay = e.target.value; });
  document.getElementById('selSensor').addEventListener('change', (e) => { project.sensor = e.target.value; });
  document.getElementById('chkAutoDepth').addEventListener('change', (e) => { project.autoNormalizeDepth = e.target.checked; });
  document.getElementById('sldDepthFar').addEventListener('input', (e) => {
    project.autoNormalizeDepth = false;
    document.getElementById('chkAutoDepth').checked = false;
    project.depthFar = Math.max(+e.target.value, (project.depthNear ?? 0.6) + 0.1);
    document.getElementById('valDepthFar').textContent = `${project.depthFar}m`;
  });

  document.getElementById('sldLens').addEventListener('input', (e) => {
    upsertCameraAtPlayhead({ lens: +e.target.value });
    document.getElementById('valLens').textContent = `${e.target.value}mm`;
  });
  document.querySelectorAll('#primeChips .chip').forEach(c => {
    c.addEventListener('click', () => {
      upsertCameraAtPlayhead({ lens: +c.dataset.mm });
      syncOpticsUI();
    });
  });

  document.getElementById('chkDof').addEventListener('change', (e) => { project.dofEnabled = e.target.checked; });
  document.getElementById('sldAperture').addEventListener('input', (e) => {
    upsertCameraAtPlayhead({ aperture: +e.target.value });
    document.getElementById('valAperture').textContent = `f/${(+e.target.value).toFixed(1)}`;
  });
  document.getElementById('chkAutoFocus').addEventListener('change', (e) => { project.autoFocus = e.target.checked; });
  document.getElementById('sldFocusDist').addEventListener('input', (e) => {
    project.autoFocus = false;
    document.getElementById('chkAutoFocus').checked = false;
    upsertCameraAtPlayhead({ focusDist: +e.target.value });
    document.getElementById('valFocusDist').textContent = `${(+e.target.value).toFixed(2)}m`;
  });

  document.querySelectorAll('#shutterChips .chip').forEach(c => {
    c.addEventListener('click', () => {
      project.shutterAngle = +c.dataset.shutter;
      syncOpticsUI();
    });
  });
  document.getElementById('chkMbPreview').addEventListener('change', (e) => { project.motionBlurPreview = e.target.checked; });

  document.getElementById('selRig').addEventListener('change', (e) => {
    const r = RIGS[e.target.value], region = rigRegionAt(project, currentT);
    if (region) { region.rig = e.target.value; delete region.shake; delete region.fpvBank; }   // the style's own shake and banking apply
    else project.rig = e.target.value;
    if (r && !region) {
      project.shake = { ...project.shake, ...r.shake };
      project.fpvBank = r.fpvBank;
    }
    syncOpticsUI();
    refreshAudit();
  });
  document.getElementById('selEasing').addEventListener('change', (e) => {
    if (project.keyframes[selectedKfIndex]) {
      project.keyframes[selectedKfIndex].easing = e.target.value;
      renderTimeline();
      refreshAudit();
    }
  });
  document.getElementById('sldRoll').addEventListener('input', (e) => {
    upsertCameraAtPlayhead({ roll: +e.target.value });
    document.getElementById('valRoll').textContent = `${e.target.value}°`;
  });
  document.getElementById('sldFpvBank').addEventListener('input', (e) => {
    (rigRegionAt(project, currentT) || project).fpvBank = +e.target.value;
    document.getElementById('valFpvBank').textContent = `${Math.round(+e.target.value * 100)}%`;
  });

  // Shake sliders
  const bindShake = (id, key, fmt) => document.getElementById(id).addEventListener('input', (e) => {
    const region = rigRegionAt(project, currentT), v = e.target.type === 'checkbox' ? e.target.checked : +e.target.value;
    if (region) region.shake = { ...(region.shake || {}), [key]: v }; else project.shake[key] = v;
    if (fmt) fmt(v);
  });
  bindShake('chkShake', 'enabled');
  bindShake('sldShakeInt', 'intensity', v => { document.getElementById('valShakeInt').textContent = `${Math.round(v * 100)}%`; });
  bindShake('sldShakeFreq', 'frequency', v => { document.getElementById('valShakeFreq').textContent = `${v.toFixed(1)} Hz`; });
  bindShake('sldShakeBreath', 'breathing', v => { document.getElementById('valShakeBreath').textContent = `${Math.round(v * 100)}%`; });
  bindShake('sldShakeBob', 'walkBob', v => { document.getElementById('valShakeBob').textContent = `${Math.round(v * 100)}%`; });

  // Viewport buttons
  document.getElementById('btnOnion').addEventListener('click', () => setOnion(!onion.on));
  document.getElementById('btnPickFocus').addEventListener('click', (e) => {
    pickFocusMode = !pickFocusMode;
    e.target.classList.toggle('active', pickFocusMode);
  });
  document.getElementById('btnLookAt').addEventListener('click', lookAtTrackedSubject);
  document.getElementById('btnLevelRoll').addEventListener('click', () => { upsertCameraAtPlayhead({ roll: 0 }); syncOpticsUI(); });
  document.getElementById('btnGizmoMove').addEventListener('click', () => setGizmoMode('translate'));
  document.getElementById('btnFrameSel').addEventListener('click', () => frameDirectorOn(gizmoTarget === 'camera' ? 'camera' : selectedObjId));
  document.getElementById('btnGizmoRot').addEventListener('click', () => setGizmoMode('rotate'));
  document.getElementById('btnGizmoCam').addEventListener('click', () => {
    gizmoTarget = 'camera';
    document.getElementById('btnGizmoCam').classList.add('active');
    updateGizmoAttachment();
  });

  // Timeline toolbar buttons
  document.getElementById('btnPlay').addEventListener('click', togglePlay);
  document.getElementById('btnPrevF').addEventListener('click', () => stepFrame(-1));
  document.getElementById('btnNextF').addEventListener('click', () => stepFrame(1));
  document.getElementById('btnAddKey').addEventListener('click', () => upsertCameraAtPlayhead({}, true));
  document.getElementById('btnDelKey').addEventListener('click', () => timeline.deleteSelectedKeys());
  document.getElementById('btnAddCut').addEventListener('click', addHardCutAtPlayhead);
  document.getElementById('btnClearCuts').addEventListener('click', () => {
    const cuts = activeCuts(project);
    if (!cuts.length) return;
    const nearest = cuts.reduce((b, c) => Math.abs(c - currentT) < Math.abs(b - currentT) ? c : b, cuts[0]);
    project.cuts = project.cuts.filter(c => c !== nearest);
    noteAction(`Removed cut @ ${nearest.toFixed(2)}s`);
    renderTimeline(); refreshAudit();
  });
  document.getElementById('btnAddBullet').addEventListener('click', () => addTimeWarp('Bullet Time', 0.08, 1.0, 2.5));
  document.getElementById('btnAddSlowMo').addEventListener('click', () => addTimeWarp('Slow-Mo 0.25x', 0.25, 0.35, 2.0));
  document.getElementById('btnAddHoldCam').addEventListener('click', () => addTimeWarp('Hold Camera', 1.0, 0.0, 2.0));
  document.getElementById('selDuration').addEventListener('change', (e) => {
    noteAction(`Timeline duration ${e.target.value}s`);
    setDuration(project, +e.target.value);
    syncMoveKeys(project);
    timeline.fit();
    currentT = clamp(currentT, 0, project.duration);
    document.getElementById('expEnd').value = String(project.duration);
    renderTimeline(); refreshAudit();
  });

  // Header & Export actions
  const nameEl = document.getElementById('projectName');
  nameEl.addEventListener('change', () => { renaming = renameProject(nameEl.value); });   // on commit: per-letter renames autosaved half-typed names
  nameEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') nameEl.blur();
    else if (e.key === 'Escape') { nameEl.value = project.name; nameEl.blur(); }
  });
  document.getElementById('btnSaveProject').addEventListener('click', () => saveProjectToServer(false));
  document.getElementById('btnProjects').addEventListener('click', openProjectDrawer);
  document.getElementById('btnCloseDrawer').addEventListener('click', closeProjectDrawer);
  document.getElementById('projectDrawer').addEventListener('pointerdown', (e) => { if (e.target.id === 'projectDrawer') closeProjectDrawer(); });
  document.getElementById('btnNewProject').addEventListener('click', createNewProject);
  document.getElementById('newProjName').addEventListener('keydown', (e) => { if (e.key === 'Enter') createNewProject(); });
  document.getElementById('btnUndo').addEventListener('click', () => liveHistory('undo'));
  document.getElementById('btnRedo').addEventListener('click', () => liveHistory('redo'));
  document.getElementById('btnImageComp').addEventListener('click', () => setImageComp(!document.body.classList.contains('image-comp')));
  document.getElementById('tlZoom').addEventListener('input', (e) => timeline.setZoom(timeline.fitPx() * Math.pow(40, +e.target.value / 100), currentT));
  document.getElementById('btnTlFit').addEventListener('click', () => { timeline.fit(); document.getElementById('tlZoom').value = '0'; });
  document.getElementById('chkSnap').addEventListener('change', (e) => { timeline.snap = e.target.checked; timeline.dirty = true; });
  document.querySelectorAll('#compAspects .seg').forEach(b => b.addEventListener('click', () => { noteAction(`Aspect ${b.dataset.asp}`); project.aspect = b.dataset.asp; syncOpticsUI(); }));
  document.getElementById('compOverlay').addEventListener('change', (e) => { project.overlay = e.target.value; syncOpticsUI(); });
  document.getElementById('compStill2K').addEventListener('click', () => compExport(2, null));
  document.getElementById('compStill4K').addEventListener('click', () => compExport(4, null));
  document.getElementById('compDepth').addEventListener('click', () => compExport(2, 'depth'));
  document.getElementById('compPrompt').addEventListener('click', () => copyText(compilePrompt(project, currentT, 'image', profile), 'Image prompt copied'));
  document.getElementById('compExit').addEventListener('click', () => setImageComp(false));
  document.getElementById('btnQuickStill').addEventListener('click', () => exportStill(2, null));
  document.getElementById('btnExpStill2K').addEventListener('click', () => exportStill(2, null));
  document.getElementById('btnExpStill4K').addEventListener('click', () => exportStill(4, null));
  document.getElementById('btnExpPureDepth').addEventListener('click', () => exportStill(2, 'depth'));
  document.getElementById('btnExpSheet').addEventListener('click', exportFramesSheet);
  document.getElementById('btnExpWebM').addEventListener('click', recordWebMVideo);
  document.getElementById('btnExpOfflineMP4').addEventListener('click', triggerOfflineFlipbookMP4);

  document.getElementById('btnDownloadJSON').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${project.name || 'project'}.json`; a.click();
  });
  document.getElementById('fileImportJSON').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    e.target.value = '';   // picking the same file again must fire again
    f.text().then(txt => {
      let pj;
      try { pj = repairProject(JSON.parse(txt)); } catch { toast(`"${escapeHtml(f.name)}" is not a FrameZero project`, 'warn'); return; }
      return switchToProject(pj, `Imported ${f.name}`);
    });
  });

  // Save custom move
  document.getElementById('btnSaveMove').addEventListener('click', saveCustomMove);

  // Prompt Compiler Modal
  document.getElementById('btnOpenPrompt').addEventListener('click', () => {
    document.getElementById('promptModal').style.display = 'flex';
    refreshPromptModal();
  });
  document.getElementById('btnClosePrompt').addEventListener('click', () => {
    document.getElementById('promptModal').style.display = 'none';
  });
  document.querySelectorAll('#promptModeBtns .seg').forEach(btn => {
    btn.addEventListener('click', () => {
      currentPromptMode = btn.dataset.pmode;
      document.querySelectorAll('#promptModeBtns .seg').forEach(b => b.classList.toggle('active', b === btn));
      refreshPromptModal();
    });
  });
  document.getElementById('btnCopyPrompt').addEventListener('click', () => {
    copyText(document.getElementById('promptOutput').value, 'Prompt copied');
    document.getElementById('btnCopyPrompt').textContent = 'Copied!';
    setTimeout(() => { document.getElementById('btnCopyPrompt').textContent = 'Copy prompt'; }, 1200);
  });

  // Generic undo labels for every sidebar control (captured before the control's own handler runs)
  const labelFor = (el) => {
    const row = el.closest('.slider-row, .field, .field-row, .section');
    const txt = (row?.querySelector('label')?.childNodes[0]?.textContent || row?.querySelector('.section-title')?.textContent || el.id || 'Edit').trim();
    return txt.replace(/\s+/g, ' ').slice(0, 48);
  };
  for (const evName of ['input', 'change']) {
    document.querySelector('.workspace').addEventListener(evName, (e) => { if (e.target.matches('input, select')) noteAction(labelFor(e.target)); }, true);
  }
  document.querySelector('.workspace').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-look], button[data-shutter], button[data-mm], button[data-add], .swatch');
    if (b) noteAction(b.dataset.look ? `Look: ${b.dataset.look}` : b.dataset.shutter ? `Shutter ${b.dataset.shutter}°` : b.dataset.mm ? `Prime ${b.dataset.mm}mm` : b.dataset.add ? `Added ${b.dataset.add}` : 'Pill colour');
  }, true);

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const el = e.target, tag = el.tagName;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const isText = tag === 'TEXTAREA' || el.isContentEditable || (tag === 'INPUT' && !['range', 'checkbox', 'radio', 'color', 'button', 'file'].includes(el.type));
    if (mod && k === 's') { e.preventDefault(); if (isText) el.blur(); saveProjectToServer(false); return; }   // blur commits the field first
    if (isText) return;
    // A slider / list / checkbox keeps focus after a mouse click; shortcuts must still work. Keyboard users keep native keys.
    if (tag === 'INPUT' && el.type === 'range' && /^(Arrow|Home|End|Page)/.test(e.key)) return;
    if (!mod && (tag === 'SELECT' || (tag === 'INPUT' && k === ' ')) && tabbing) return;
    if (mod && k === 'z') { e.preventDefault(); liveHistory(e.shiftKey ? 'redo' : 'undo'); return; }
    if (mod && k === 'y') { e.preventDefault(); liveHistory('redo'); return; }
    if (mod && k === 'c') { if (timeline.copyKeys()) e.preventDefault(); return; }
    if (mod && k === 'v') { if (timeline.pasteKeys()) e.preventDefault(); return; }
    if (mod) return;
    if (e.code === 'Space') { e.preventDefault(); shuttle = 0; togglePlay(); }
    else if (k === 'j') { shuttle = shuttle > 0 ? 0 : Math.max(-8, (shuttle || 0) === 0 ? -1 : shuttle * 2); setPlaying(shuttle !== 0); }
    else if (k === 'l') { shuttle = shuttle < 0 ? 0 : Math.min(8, (shuttle || 0) === 0 ? 1 : shuttle * 2); setPlaying(shuttle !== 0); }
    else if (k === 'k') { if (isPlaying) { shuttle = 0; setPlaying(false); } else { noteAction('Added camera key'); upsertCameraAtPlayhead({}, true); } }
    else if (k === 'c') addHardCutAtPlayhead();
    else if (k === 'w') setGizmoMode('translate');
    else if (k === 'e') setGizmoMode('rotate');
    else if (k === 't') lookAtTrackedSubject();
    else if (k === 'i') setImageComp(!document.body.classList.contains('image-comp'));
    else if (k === 'p') openProjectDrawer();
    else if (k === 'm') { const m = timeline.addMarker(currentT); toast(`Marker "${escapeHtml(m.label)}" @ ${currentT.toFixed(2)}s`); }
    else if (e.key === '[') timeline.jumpMarker(-1);
    else if (e.key === ']') timeline.jumpMarker(1);
    else if (k === 'o') setOnion(!onion.on);
    else if (k === 'f' && e.shiftKey) { timeline.fit(); document.getElementById('tlZoom').value = '0'; }
    else if (k === 'f') framePlanOn();
    else if (k === 'g') graph.open(!graph.isOpen);
    else if (k === 'r') reference?.toggle();
    else if (e.key === '.') frameDirectorOn(gizmoTarget === 'camera' ? 'camera' : selectedObjId);
    else if (k === 'escape') { if (timeline.range) { timeline.range = null; timeline.dirty = true; } if (document.body.classList.contains('image-comp')) setImageComp(false); closeProjectDrawer(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); timeline.deleteSelectedKeys(); }
    else if (e.key === 'Home') { currentT = 0; syncOpticsUI(); }
    else if (e.key === 'End') { currentT = project.duration; syncOpticsUI(); }
    else if (k === '1') setLayout('studio');
    else if (k === '2') setLayout('split');
    else if (k === '3') setLayout('final');
    else if (e.key === 'ArrowLeft') stepFrame(e.shiftKey ? -(project.fps || 24) : -1);
    else if (e.key === 'ArrowRight') stepFrame(e.shiftKey ? (project.fps || 24) : 1);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); jumpKey(e.key === 'ArrowUp' ? -1 : 1); }
  });
}

function setLayout(mode) {
  const grid = document.getElementById('viewportGrid');
  grid.className = `viewports layout-${mode}`;
  document.querySelectorAll('#layoutBtns .seg').forEach(b => b.classList.toggle('active', b.dataset.layout === mode));
}

function setGizmoMode(mode) {
  transformControls.setMode(mode);
  document.getElementById('btnGizmoMove').classList.toggle('active', mode === 'translate');
  document.getElementById('btnGizmoRot').classList.toggle('active', mode === 'rotate');
}

function togglePlay() { shuttle = 0; setPlaying(!isPlaying); }
function setPlaying(on) {
  isPlaying = on;
  if (!on) currentT = Math.round(currentT * (project.fps || 24)) / (project.fps || 24); // land on a frame
  updatePlayButton();
  lastFrameMs = performance.now();
  if (!on) syncOpticsUI();
}
function updatePlayButton() {
  const b = document.getElementById('btnPlay');
  b.textContent = isPlaying ? (shuttle && Math.abs(shuttle) !== 1 ? `${shuttle > 0 ? '▶' : '◀'} ${Math.abs(shuttle)}×` : shuttle < 0 ? '◀ Rev' : 'Pause') : 'Play';
}

function stepFrame(delta) {
  isPlaying = false; shuttle = 0;
  updatePlayButton();
  const fps = project.fps || 24;
  currentT = clamp(Math.round(currentT * fps + delta) / fps, 0, project.duration);
  timeline.ensureVisible(currentT);
  syncOpticsUI();
}

function jumpKey(dir) {
  const ks = project.keyframes.map(k => k.t);
  const next = dir > 0 ? ks.find(t => t > currentT + 1e-3) : [...ks].reverse().find(t => t < currentT - 1e-3);
  if (next == null) return;
  currentT = next; selectedKfIndex = project.keyframes.findIndex(k => k.t === next);
  timeline.ensureVisible(currentT);
  syncOpticsUI(); renderTimeline();
}

function lookAtTrackedSubject() {
  const target = project.objects.find(o => o.id === project.trackedSubject) ||
                 project.objects.find(o => o.kind === 'pill');
  if (!target) return;
  const st = evaluateCameraAt(project, currentT, false);
  const p = evaluateObjectPos(target, st.clocks.storyT, project.duration);
  noteAction(`Look at ${target.name}`);
  upsertCameraAtPlayhead({ aim: [p[0], p[1] + (target.size?.[1] || 1.8) * 0.68, p[2]] });
}

function addHardCutAtPlayhead() {
  if (currentT < 0.2 || currentT > project.duration - 0.2) return;
  const fps = project.fps || 24;
  const tCut = +(Math.round(currentT * fps) / fps).toFixed(3);
  if ((project.cuts || []).some(c => Math.abs(c - tCut) < 0.05)) return;
  currentT = tCut;
  project.cuts = [...new Set([...(project.cuts || []), tCut])].sort((a, b) => a - b);
  upsertCameraAtPlayhead({}, true);
  noteAction(`Hard cut @ ${tCut.toFixed(2)}s`);
  renderTimeline(); refreshAudit();
}

function addTimeWarp(name, storyScale, camScale, len) {
  const t0 = +clamp(currentT, 0.1, project.duration - 0.5).toFixed(2);
  const t1 = +clamp(t0 + len, t0 + 0.4, project.duration - 0.1).toFixed(2);
  project.timeWarps = project.timeWarps || [];
  project.timeWarps.push({ id: 'w_' + Date.now(), name, t0, t1, storyScale, camScale, blend: 0.25 });
  project.timeWarps.sort((a, b) => a.t0 - b.t0);
  noteAction(`Added ${name} ${t0}–${t1}s`);
  renderTimeline();
}

/** [t0, t1] of the shot under the playhead. A playhead exactly on a cut belongs to the NEW shot (that is what it shows). */
function shotAtPlayhead() {
  const cuts = [0, ...activeCuts(project), project.duration];
  let i = cuts.length - 2;
  while (i > 0 && currentT < cuts[i] - 1e-3) i--;
  return [cuts[i], cuts[i + 1]];
}

function applyBuiltInMove(moveDef) {
  const [t0, t1] = shotAtPlayhead();
  const r = applyBuiltInMoveTo(project, moveDef.id, t0, t1, {
    lens: Number(document.getElementById('sldLens').value || 35),
    aperture: Number(document.getElementById('sldAperture').value || 2.8),
  });
  if (r.fit < 0.98) toast(`${moveDef.name}: made ${Math.round((1 - r.fit) * 100)}% smaller so a real camera could do it in this time`);
  noteAction(`Applied move: ${moveDef.name}`);
  syncOpticsUI(); renderTimeline(); refreshAudit();
}

function saveCustomMove() {
  const name = document.getElementById('saveMoveName').value.trim();
  if (!name) return;
  const [t0, t1] = shotAtPlayhead();
  const item = { name, ...captureMoveFrom(project, t0, t1) };
  if (!item.keyframes.length) { toast('This shot has no camera points to save', 'warn'); return; }
  profile = profile || { savedMoves: [] };
  profile.savedMoves = [...(profile.savedMoves || []).filter(m => m.name !== name), item];
  localStorage.setItem('framezero_saved_moves', JSON.stringify(profile.savedMoves));
  fetch('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile) }).catch(() => {});
  document.getElementById('saveMoveName').value = '';
  renderSavedMovesUI();
  toast(`Saved move "${escapeHtml(name)}" (${item.keyframes.length} camera points)`, 'ok');
}

function renderSavedMovesUI() {
  const wrap = document.getElementById('savedMoveList');
  wrap.innerHTML = '';
  const list = profile?.savedMoves || JSON.parse(localStorage.getItem('framezero_saved_moves') || '[]');
  list.forEach(m => {
    const el = document.createElement('div');
    el.className = 'move-item';
    el.title = 'Click: apply to the shot under the playhead';
    el.innerHTML = `<span>${escapeHtml(m.name)}</span><span class="obj-kind">${m.keyframes?.length || 0} keys</span>`;
    el.addEventListener('click', () => {
      const [t0, t1] = shotAtPlayhead();
      try { applySavedMoveTo(project, m, t0, t1); } catch (err) { toast(escapeHtml(err.message), 'warn'); return; }
      if (RIGS[m.rig]) {
        if (!activeCuts(project).length) project.rig = m.rig;
        else project.rigRegions = (project.rigRegions || []).filter(r => r.t1 <= t0 + 1e-3 || r.t0 >= t1 - 1e-3)
          .concat({ id: `rig_${Math.round(t0 * 1000)}`, t0, t1, rig: m.rig }).sort((a, b) => a.t0 - b.t0);
      }
      noteAction(`Applied move: ${m.name}`);
      syncOpticsUI(); renderTimeline(); refreshAudit();
    });
    wrap.appendChild(el);
  });
}

function refreshPromptModal() {
  document.getElementById('promptOutput').value = compilePrompt(project, currentT, currentPromptMode, profile);
}

// ============================================================================
// SAVE / AUTOSAVE / DIRTY STATE
// ============================================================================
let saveQueue = Promise.resolve(), renaming = null;
/** Saves run one after another, each with the newest state: a save asked for during another one is never dropped. */
function saveProjectToServer(auto = false) {
  if (HEADLESS) return Promise.resolve(false);
  return (saveQueue = saveQueue.then(() => writeProject(auto)));
}

/** A name no saved project uses yet, so starting or renaming a project can never overwrite another one. */
async function freeName(name) {
  try { return (await (await fetch(`/api/free-name?name=${encodeURIComponent(name)}`)).json()).name || name; } catch { return name; }
}

async function renameProject(raw) {
  const nameEl = document.getElementById('projectName');
  const before = project.name, want = raw.trim();
  const same = (a, b) => safeName(a).toLowerCase() === safeName(b).toLowerCase();
  const name = !want ? before : same(want, before) ? want : await freeName(want);
  if (project.name === before && name !== before) {
    project.name = name;
    noteAction(`Renamed to "${name}"`);
    if (!same(name, want)) toast(`"${escapeHtml(want)}" is already a saved project. Named this one "${escapeHtml(name)}"`, 'warn');
  }
  if (document.activeElement !== nameEl) nameEl.value = project.name;
}

async function writeProject(auto) {
  await renaming;   // a name typed just before pressing Save counts
  const snap = JSON.stringify(project);
  if (auto && snap === savedSnap) return true;
  setSaveState('saving', auto ? 'Auto-saving…' : 'Saving…');
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(project.name || 'untitled')}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: snap,
    });
    const d = await res.json();
    if (!d.ok) throw new Error(d.error || 'save failed');
    savedSnap = snap;
    const hhmm = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const current = JSON.stringify(project) === snap;
    setSaveState(current ? 'saved' : 'dirty', current ? `${auto ? 'Auto-saved' : 'Saved'} ${hhmm}` : '● Unsaved');
    if (!auto) toast(`Project “${escapeHtml(project.name)}” saved`, 'ok');
    if (document.getElementById('projectDrawer').style.display !== 'none') refreshProjectList();
    return true;
  } catch (err) {
    localStorage.setItem('framezero_last_project', snap);
    setSaveState('error', 'Save failed');
    toast(`Save failed (${escapeHtml(err.message)}) — kept a copy in browser storage`, 'warn');
    return false;
  }
}

function setSaveState(kind, text) {
  const el = document.getElementById('saveState');
  el.className = `save-state ${kind}`;
  el.textContent = text;
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    if (pointerDown) return scheduleAutosave();
    if (lastSnap !== savedSnap) saveProjectToServer(true);
  }, 2500);
}

// ============================================================================
// LIVE TWO-WAY SYNC (SSE in, REST out) — Claude MCP ⇄ this tab ⇄ other tabs
// ============================================================================
let eventSource = null, serverBuild = null;
/** After an update the studio restarts under an open window: load the new window code too, once the work in it is handed over. */
async function reloadIfUpdated() {
  const build = await fetch('/api/health').then(r => r.json()).then(d => d.build).catch(() => null);
  if (!build) return;
  if (serverBuild === null) { serverBuild = build; return; }
  if (build === serverBuild) return;
  if (lastSnap !== syncedSnap) await flushSync();
  location.reload();
}
function connectLive() {
  if (HEADLESS || typeof EventSource === 'undefined') return;
  eventSource = new EventSource(`/api/live/events?clientId=${CLIENT_ID}&kind=studio`);
  eventSource.addEventListener('hello', (e) => {
    const d = JSON.parse(e.data);
    setLiveStatus(true, d);
    reloadIfUpdated();
    (d.activity || []).forEach(a => addActivity(a, false));
    if (d.project && d.rev > liveRev) {
      // Server already has a live project (from MCP or another tab) → adopt it
      if (JSON.stringify(d.project) !== lastSnap) applyRemoteProject(d.project, d, false);
      liveRev = d.rev;
    } else if (!d.project) {
      freeName(project.name).then(n => { project.name = n; syncOpticsUI(); pushLive('Opened studio', false); });
    }
  });
  eventSource.addEventListener('project', (e) => {
    const d = JSON.parse(e.data);
    setLiveStatus(true, d);
    liveRev = Math.max(liveRev, d.rev);
    const snap = JSON.stringify(d.project);
    if (d.clientId === CLIENT_ID) {                        // our own echo
      // our own undo / redo: the server decided the new state, so adopt it (silently — liveHistory toasts)
      if (d.history && snap !== lastSnap) applyRemoteProject(d.project, d, false);
      syncedSnap = snap; return;
    }
    if (snap === lastSnap) { syncedSnap = snap; return; }
    applyRemoteProject(d.project, d, true);
  });
  eventSource.addEventListener('activity', (e) => addActivity(JSON.parse(e.data), true));
  eventSource.addEventListener('render', (e) => showRenderProgress(JSON.parse(e.data)));
  eventSource.addEventListener('claude', (e) => easyUI?.onClaudeInfo(JSON.parse(e.data)));
  eventSource.addEventListener('presence', (e) => setLiveStatus(true, JSON.parse(e.data)));
  eventSource.addEventListener('profile', (e) => { profile = JSON.parse(e.data); renderSavedMovesUI(); });
  eventSource.addEventListener('projects', () => { if (document.getElementById('projectDrawer').style.display !== 'none') refreshProjectList(); });
  eventSource.onerror = () => setLiveStatus(false);
}

function applyRemoteProject(next, meta, announce) {
  const keepT = currentT, before = project;
  if (announce && meta?.source === 'mcp') home?.close();   // Claude is working: show it
  const prevName = project.name;
  project = repairProject(structuredClone(next));
  lastSnap = JSON.stringify(project);
  syncedSnap = lastSnap;
  currentT = clamp(keepT, 0, project.duration);
  if (!project.keyframes[selectedKfIndex]) selectedKfIndex = Math.max(0, project.keyframes.length - 1);
  if (!project.objects.some(o => o.id === selectedObjId)) selectedObjId = project.trackedSubject || project.objects[0]?.id || null;
  timeline.resetSelection();
  bumpVersion();
  rebuildWorldMeshes();
  syncOpticsUI();
  refreshAudit();
  if (prevName !== project.name) savedSnap = '';
  setSaveState(lastSnap === savedSnap ? 'saved' : 'dirty', lastSnap === savedSnap ? 'Saved' : '● Unsaved');
  if (lastSnap !== savedSnap) scheduleAutosave();
  if (announce && meta) {
    const who = meta.source === 'mcp' ? 'Claude' : meta.source === 'ui' ? 'Other window' : 'Studio';
    toast(`<b>${who}:</b> ${escapeHtml(meta.label || 'Updated project')}`, meta.source === 'mcp' ? 'mcp' : '');
    if (meta.source === 'mcp') easyUI?.onClaudeWork();
    pulseBadge();
    noteRemoteChange(before, meta);
  }
}

function scheduleSync(immediate = false) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    if (pointerDown) return scheduleSync();   // one undo step per gesture: wait for pointer-up
    if (lastSnap !== syncedSnap) pushLive(pendingLabel || 'Edit');
  }, immediate ? 30 : 320);
}

async function pushLive(label, history = true) {
  if (HEADLESS) return;
  const snap = JSON.stringify(project);
  pendingLabel = '';
  try {
    const res = await fetch('/api/live', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: JSON.parse(snap), source: 'ui', label, clientId: CLIENT_ID, history }),
    });
    const d = await res.json();
    if (d.ok) { syncedSnap = snap; liveRev = d.rev; setLiveStatus(true, d); }
  } catch { setLiveStatus(false); }
}

async function flushSync() {
  clearTimeout(syncTimer);
  if (lastSnap !== syncedSnap) await pushLive(pendingLabel || 'Edit');
}

async function liveHistory(dir) {
  if (HEADLESS) return;
  await flushSync();
  try {
    const res = await fetch(`/api/live/${dir}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'ui', clientId: CLIENT_ID }) });
    const d = await res.json();
    if (!d.ok) { toast(dir === 'undo' ? 'Nothing to undo' : 'Nothing to redo'); return; }
    if (d.project && JSON.stringify(d.project) !== lastSnap) applyRemoteProject(d.project, null, false);
    setLiveStatus(true, d);
    hideChanges();
    toast(`${dir === 'undo' ? 'Undo' : 'Redo'}: ${escapeHtml(d.reverted || '')}`);
  } catch { toast('The studio is not running. Open FrameZero Studio from the desktop again', 'warn'); }
}

let liveInfo = {};
function setLiveStatus(on, info = null) {
  liveConnected = on;
  if (info) liveInfo = { ...liveInfo, ...info };
  easyUI?.onServer(on);
  document.getElementById('btnUndo').disabled = on && liveInfo.canUndo === false;
  document.getElementById('btnRedo').disabled = on && liveInfo.canRedo === false;
  if (info?.undoLabel !== undefined) document.getElementById('btnUndo').title = `Undo${info.undoLabel ? `: ${info.undoLabel}` : ''} (Ctrl+Z)`;
}

function pulseBadge() {
  const b = document.getElementById('mcpBadge');
  b.classList.add('pulse');
  setTimeout(() => b.classList.remove('pulse'), 900);
}

const activityItems = [];
function addActivity(item, live) {
  activityItems.push(item);
  if (activityItems.length > 120) activityItems.shift();
  const list = document.getElementById('activityList');
  const el = document.createElement('div');
  el.className = 'act-item';
  const src = item.source === 'mcp' ? 'mcp' : item.source === 'ui' ? 'ui' : 'sys';
  el.innerHTML = `<time>${new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time><span class="src ${src}">${src === 'mcp' ? 'Claude' : src === 'ui' ? 'You' : 'System'}</span>${escapeHtml(item.text)}`;
  list.prepend(el);
  while (list.children.length > 120) list.lastChild.remove();
  if (live && item.source === 'mcp' && !/^(Objects|Camera|Optics|Applied|Camfix|Rig|Time warps|Notes|Cuts|Keyframes|New project|Loaded|Undo|Redo)/.test(item.text)) {
    toast(`<b>Claude:</b> ${escapeHtml(item.text)}`, 'mcp');
  }
}

function toast(html, kind = '') {
  const wrap = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = html;
  wrap.appendChild(el);
  while (wrap.children.length > 4) wrap.firstChild.remove();
  setTimeout(() => { el.style.transition = 'opacity 0.3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 320); }, kind === 'warn' ? 5200 : 3200);
}

function escapeHtml(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function copyText(text, msg) {
  const done = () => toast(msg, 'ok');
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); } catch { toast('Copy blocked by the browser', 'warn'); }
  ta.remove();
}

// ============================================================================
// PROJECT MANAGER DRAWER
// ============================================================================
const STARTERS = [
  { id: 'alley_chase', name: 'Chase scene', meta: '12 s, 3 shots, bullet time' },
  { id: 'product_comp', name: 'Product photo', meta: 'Portrait picture (4:5)' },
  { id: 'dialogue_two', name: 'Two people talking', meta: 'Over the shoulder, 2 shots' },
  { id: 'product_tabletop', name: 'Product video', meta: '10 s, product on a plinth' },
  { id: 'minimal_void', name: 'Empty stage', meta: 'One person, nothing else' },
  ...KITS,
];
void STARTER_CARDS;

const startFromExample = (id, name) => switchToProject(createStarterScene(id), `Opened example: ${name}`, 'untouched');

function openProjectDrawer() {
  document.getElementById('projectDrawer').style.display = 'block';
  refreshProjectList();
  const sl = document.getElementById('starterList');
  sl.innerHTML = '';
  for (const st of STARTERS) {
    const c = document.createElement('div');
    c.className = 'proj-card';
    c.innerHTML = `<span class="pname">${st.name}</span><span class="pmeta">${st.meta}</span><span class="pact"><button class="btn btn-xs">Load</button></span>`;
    c.addEventListener('click', () => { startFromExample(st.id, st.name); closeProjectDrawer(); });
    sl.appendChild(c);
  }
}
function closeProjectDrawer() { document.getElementById('projectDrawer').style.display = 'none'; }

let projListSeq = 0, projListSig = '';
async function refreshProjectList() {
  const list = document.getElementById('projectList');
  const seq = ++projListSeq;
  try {
    const d = await (await fetch('/api/projects')).json();
    if (seq !== projListSeq) return;                       // a newer refresh is already on its way
    const sig = JSON.stringify([project.name, d.items]);
    if (sig === projListSig && list.childElementCount) return;  // unchanged: keep cards (and an armed "Sure?") alive
    projListSig = sig;
    list.innerHTML = '';
    if (!d.items?.length) { list.innerHTML = '<div class="empty-hint">No saved projects yet — press Save or wait for auto-save.</div>'; return; }
    for (const it of d.items) {
      const c = document.createElement('div');
      c.className = 'proj-card' + (it.name === project.name ? ' current' : '');
      const when = new Date(it.mtime).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      c.innerHTML = `<span class="pname">${escapeHtml(it.name)}</span>
        <span class="pmeta">${it.corrupt ? '⚠ unreadable JSON' : `${it.duration} s · ${it.aspect} · ${it.shots} shot${it.shots === 1 ? '' : 's'} · ${when}`}</span>
        <span class="pact"><button class="btn btn-xs" data-a="open">Open</button><button class="btn btn-xs" data-a="dup" title="Duplicate">⧉</button><button class="btn btn-xs danger" data-a="del" title="Move to projects/.trash">🗑</button></span>`;
      c.addEventListener('click', async (e) => {
        const act = e.target.dataset.a || 'open';
        if (act === 'open') {
          let pj;
          try { pj = repairProject(await (await fetch(`/api/projects/${encodeURIComponent(it.name)}`)).json()); }
          catch { toast(`Could not open "${escapeHtml(it.name)}": the file is damaged. It was left as it is.`, 'warn'); return; }
          if (safeName(pj.name) !== it.name) pj.name = it.name;   // file copied or renamed by hand: save back to the file that was opened
          switchToProject(pj, `Opened project "${it.name}"`, 'disk');
          closeProjectDrawer();
        } else if (act === 'dup') {
          const r = await (await fetch(`/api/projects/${encodeURIComponent(it.name)}/duplicate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
          toast(r.ok ? `Duplicated → ${r.name}` : `Duplicate failed: ${r.error}`, r.ok ? 'ok' : 'warn');
          refreshProjectList();
        } else if (act === 'del') {
          if (c.dataset.armed !== '1') { c.dataset.armed = '1'; e.target.textContent = 'Sure?'; setTimeout(() => { c.dataset.armed = ''; e.target.textContent = '🗑'; }, 2500); return; }
          const r = await (await fetch(`/api/projects/${encodeURIComponent(it.name)}`, { method: 'DELETE' })).json();
          toast(r.ok ? `Deleted "${it.name}". A copy is kept in projects/.trash` : `Delete failed: ${r.error}`, r.ok ? '' : 'warn');
          refreshProjectList();
        }
      });
      list.appendChild(c);
    }
  } catch {
    if (seq !== projListSeq) return;
    projListSig = '';
    list.innerHTML = '<div class="empty-hint">The studio is not running. Open FrameZero Studio from the desktop again.</div>';
  }
}

/** from: 'new' saves by itself soon · 'disk' is already saved · 'untouched' (starter) becomes a file at the first edit or Save */
async function switchToProject(pj, label, from = 'new') {
  if (!HEADLESS && JSON.stringify(project) !== savedSnap && !(await saveProjectToServer(true))) {   // never lose work when switching
    toast(`"${escapeHtml(project.name)}" could not be saved, so it stays open`, 'warn');
    return;
  }
  if (from !== 'disk') pj.name = await freeName(pj.name);
  loadProject(pj);
  if (from !== 'new') { savedSnap = lastSnap; setSaveState('saved', from === 'disk' ? 'Saved' : 'Not edited yet'); }
  else { savedSnap = ''; setSaveState('dirty', '● Unsaved'); scheduleAutosave(); }
  pushLive(label);
  toast(escapeHtml(label), 'ok');
}

async function createNewProject() {
  const input = document.getElementById('newProjName');
  const name = safeName(await freeName(safeName(input.value.trim() || `shot_${new Date().toISOString().slice(5, 16).replace(/[-:T]/g, '')}`)));
  const pj = createStarterScene(document.getElementById('newProjStarter').value);
  pj.name = name;
  input.value = '';
  closeProjectDrawer();   // before the awaits: closing after the save would shut a drawer the user just reopened
  await switchToProject(pj, `New project "${name}"`);
  await saveProjectToServer(true);
}

// ============================================================================
// IMAGE COMP MODE (distraction-free)
// ============================================================================
let layoutBeforeComp = 'studio';
function setImageComp(on) {
  const body = document.body;
  if (on === body.classList.contains('image-comp')) return;
  if (on) {
    layoutBeforeComp = document.getElementById('viewportGrid').className.match(/layout-(\w+)/)?.[1] || 'studio';
    isPlaying = false; updatePlayButton();
    body.classList.add('image-comp');
    setLayout('final');
  } else {
    body.classList.remove('image-comp');
    setLayout(layoutBeforeComp);
  }
  syncOpticsUI();
}

// ============================================================================
// DIRECTOR VIEW: click to select pill / prop / camera / key sphere
// ============================================================================
let dirDown = null;
directorCanvas.addEventListener('pointerdown', (e) => { dirDown = { x: e.clientX, y: e.clientY, b: e.button }; });
directorCanvas.addEventListener('pointerup', (e) => {
  if (!dirDown || dirDown.b !== 0 || Math.hypot(e.clientX - dirDown.x, e.clientY - dirDown.y) > 4 || transformControls.dragging) { dirDown = null; return; }
  dirDown = null;
  const r = directorCanvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, directorCam);
  // camera proxy / frustum: pick if the ray passes near the camera position
  const camPos = new THREE.Vector3().copy(camProxy.position);
  const camHitDist = ray.ray.distanceToPoint(camPos);
  const keyHits = ray.intersectObjects(kfMarkersGroup.children, false);
  const objHits = ray.intersectObjects(worldGroup.children, true).filter(h => h.object.isMesh && h.object !== groundMesh);
  const camDist = camPos.distanceTo(ray.ray.origin);
  if (keyHits.length && (!objHits.length || keyHits[0].distance < objHits[0].distance)) {
    const idx = keyHits[0].object.userData.kfIndex;
    selectedKfIndex = idx; currentT = project.keyframes[idx].t;
    timeline.selKeys = new Set([project.keyframes[idx]]);
    gizmoTarget = 'camera'; document.getElementById('btnGizmoCam').classList.add('active'); updateGizmoAttachment();
    syncOpticsUI(); renderTimeline();
    return;
  }
  if (camHitDist < Math.max(0.35, camDist * 0.025) && (!objHits.length || camDist < objHits[0].distance)) {
    gizmoTarget = 'camera'; document.getElementById('btnGizmoCam').classList.add('active'); updateGizmoAttachment();
    toast('Camera selected. W: move, E: turn');
    return;
  }
  if (objHits.length) {
    let o = objHits[0].object;
    while (o && !o.userData.objId) o = o.parent;
    if (o?.userData.objId) {
      selectedObjId = o.userData.objId;
      gizmoTarget = 'object';
      document.getElementById('btnGizmoCam').classList.remove('active');
      updateGizmoAttachment(); rebuildObjectListUI();
      document.querySelector('.tab[data-tab="scene"]').click();
    }
  }
});

// ============================================================================
// PROJECT LOAD
// ============================================================================
function loadProject(nextProj, { preserveTime = false } = {}) {
  project = repairProject(structuredClone(nextProj));
  project.shake = { enabled: false, intensity: 0.14, frequency: 1.4, breathing: 0.08, walkBob: 0.05, seed: 42, ...(project.shake || {}) };
  currentT = preserveTime ? clamp(currentT, 0, project.duration) : 0;
  selectedObjId = project.trackedSubject || project.objects[0]?.id || null;
  selectedKfIndex = 0;
  lastSnap = JSON.stringify(project);
  timeline.resetSelection(); timeline.range = null; hideChanges(); inspector.select(null);
  timeline.fit();
  bumpVersion();
  rebuildWorldMeshes();
  syncOpticsUI();
  renderTimeline();
  refreshAudit();
  planView.needsFit = true;
  if (project.sceneScale === 'tabletop') { directorCam.position.set(1.5, 1.7, 2.1); orbitControls.target.set(0, 0.3, 0); }   // the default view is metres away
  else if (directorCam.position.length() < 4) { directorCam.position.set(16, 22, 24); orbitControls.target.set(0, 1.5, -2); }
}

// ============================================================================
// HEADLESS / EXTERNAL API (render.mjs, tests, MCP bridge)
// ============================================================================
window.FRAMEZERO_API = {
  loadProject: (proj) => { loadProject(proj); renderFrame(); return true; },
  getProject: () => structuredClone(project),
  renderFrameDataURL: (t, w, h, fullMB = true) => renderOffscreenDataURL(t, w, h, null, fullMB),
  renderDepthDataURL: (t, w, h) => renderOffscreenDataURL(t, w, h, 'depth', false, false),
  takePicture,
  ready: () => modelsReady(),   // imported 3D models are loaded
  renderSheetDataURL: () => buildFramesSheetDataURL(),
  getState: () => ({
    t: currentT, rev: liveRev, version: projVersion, live: liveConnected, playing: isPlaying, selectedKfIndex, selectedObjId,
    saveState: document.getElementById('saveState').textContent, imageComp: document.body.classList.contains('image-comp'), onion: onion.on,
    camera: evaluateCameraAt(project, currentT, false), audit: runPhysicsAudit(project),
  }),
  setTime: (t) => { currentT = clamp(t, 0, project.duration); syncOpticsUI(); renderFrame(); return currentT; },
  timeline: () => timeline,
  graph: { open: (on = true, c = 'speed') => { graph.open(on, c); graph.draw(); }, read: () => graph.read(), handle: (t) => graph.handle(t) },
  inspector: () => inspector, reference: () => reference,
  flushSync: () => flushSync(),
  save: () => saveProjectToServer(false),
};

// Test / automation helpers (screen-space positions of 3D things)
/** Director view: orbit to frame an object (or the camera) from a clear high three-quarter angle. */
function frameDirectorOn(id) {
  const target = new THREE.Vector3();
  let size = 2;
  if (id === 'camera' || !id) { target.copy(camProxy.position); size = 3; }
  else {
    const g = meshMap.get(id), o = project.objects.find(x => x.id === id);
    if (!g || !o) return;
    target.copy(g.position); target.y += (o.size?.[1] || 1) * 0.5;
    size = Math.max(1.5 * setScale(), ...(o.size || [1, 1, 1]));
  }
  const dir = new THREE.Vector3().subVectors(directorCam.position, orbitControls.target);
  dir.y = 0; if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
  dir.normalize();
  const dist = size * 3.2 + 3 * setScale();
  directorCam.position.copy(target).addScaledVector(dir, dist * 0.55).add(new THREE.Vector3(0, dist * 0.85, 0));
  orbitControls.target.copy(target);
  orbitControls.update();
}

window.FRAMEZERO_DEBUG = {
  frameDirectorOn,
  directorScreenOf(kind, id) {
    const v = new THREE.Vector3();
    if (kind === 'camera') v.copy(camProxy.position);
    else {
      const g = meshMap.get(id); const o = project.objects.find(x => x.id === id);
      v.copy(g.position); v.y += (o?.size?.[1] || 1) * 0.5;
    }
    v.project(directorCam);
    const r = directorCanvas.getBoundingClientRect();
    return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
  },
  planScreenOfObject(id) {
    const r = planCanvas.getBoundingClientRect(), p = evaluateObjectPos(project.objects.find(o => o.id === id), storyNow(), project.duration), [x, y] = planToScreen(p[0], p[2]);
    return { x: r.left + x, y: r.top + y };
  },
  planScreenOfKey(i) {
    const k = project.keyframes[i];
    const [sx, sy] = planToScreen(k.pos[0], k.pos[2]);
    const r = planCanvas.getBoundingClientRect();
    return { x: r.left + sx * r.width / planCanvas.width, y: r.top + sy * r.height / planCanvas.height };
  },
};

// ============================================================================
// BOOT & MAIN LOOP
// ============================================================================
let profileReady = Promise.resolve();
async function openSaved(name) {
  try { const pj = repairProject(await (await fetch(`/api/projects/${encodeURIComponent(name)}`)).json()); if (safeName(pj.name) !== name) pj.name = name; if (pj.name === project.name && JSON.stringify(pj) === lastSnap) return; await switchToProject(pj, `Opened project "${name}"`, 'disk'); }
  catch { toast(`Could not open "${escapeHtml(name)}": the file is damaged. It was left as it is.`, 'warn'); }
}
const home = HEADLESS ? null : initHome({ toast: (m, k) => toast(m, k), profile: () => profile, setProfile: (p) => { profile = p; }, project: () => project, projectName: () => project.name, uploadStill, startFrom: startFromExample, openProjects: openProjectDrawer, openSaved,
  open: async (p, label, from) => { await switchToProject(p, label, from); await saveProjectToServer(true); } });
easyUI = HEADLESS ? null : initEasyUI({ home, fixIssue, toast, copyText, escapeHtml, startFrom: startFromExample, openProjects: openProjectDrawer, timeline, fitRig, seek: (t) => { setPlaying(false); currentT = clamp(t, 0, project.duration); timeline.ensureVisible(currentT); syncOpticsUI(); } });
initStaticUI();
document.getElementById('btnHome').addEventListener('click', () => home.open());
document.getElementById('btnGraph').addEventListener('click', () => graph.open(!graph.isOpen));
document.getElementById('btnGraphClose').addEventListener('click', () => graph.open(false));
document.getElementById('btnChangeClose').addEventListener('click', hideChanges);
document.getElementById('btnChangeShow').addEventListener('click', () => { const l = document.getElementById('changeList'); l.hidden = !l.hidden; });
document.getElementById('btnChangeUndo').addEventListener('click', () => liveHistory('undo'));
try { if (localStorage.getItem('framezero_graph') === '1' && !HEADLESS) graph.open(true); } catch { /* private window */ }
profileReady = fetch('/api/profile')
  .then(r => r.ok ? r.json() : null)
  .then(p => { if (p) { profile = p; renderSavedMovesUI(); } })
  .catch(() => { renderSavedMovesUI(); });

loadProject(project);
lastSnap = JSON.stringify(project);
syncedSnap = HEADLESS ? lastSnap : '';
setSaveState('dirty', '● Unsaved');
setLiveStatus(false);
connectLive();
profileReady.then(() => easyUI?.maybeWelcome(profile?.startWith));

// Full frame rate while something can change, 4 redraws a second otherwise: an idle window must not heat the laptop or
// slow down a video render on the same graphics chip.
let lastDrawMs = 0, drawnT = -1;
function wake() { awakeUntil = performance.now() + 1200; }   // long enough for the 3D view's damped motion to settle
for (const ev of ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'input', 'change', 'click', 'resize', 'focus']) {
  window.addEventListener(ev, wake, { capture: true, passive: true });
}

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, (now - lastFrameMs) / 1000);
  lastFrameMs = now;
  if (isPlaying) {
    currentT += dt * (shuttle || 1);
    const part = timeline.range;   // a looped stretch plays round and round
    if (part && shuttle >= 0 && (currentT > part.t1 || currentT < part.t0 - 0.05)) currentT = part.t0;
    if (currentT > project.duration) currentT = shuttle > 1 ? project.duration : 0;
    if (currentT < 0) { currentT = 0; if (shuttle < 0) { shuttle = 0; setPlaying(false); } }
    if (shuttle > 1 && currentT >= project.duration) { shuttle = 0; setPlaying(false); }
    timeline.ensureVisible(currentT);
  }
  // Change detection: catches every mutation path (UI, gizmos, plan, timeline) in one place
  const snap = JSON.stringify(project);
  if (snap !== lastSnap) {
    lastSnap = snap;
    bumpVersion();
    if (!HEADLESS) {
      scheduleSync();
      if (snap !== savedSnap) { setSaveState('dirty', '● Unsaved'); scheduleAutosave(); }
    }
  }
  if (!isPlaying && currentT === drawnT && performance.now() > awakeUntil && now - lastDrawMs < 250) return;
  lastDrawMs = now; drawnT = currentT;
  renderFrame();
  timeline.draw(); graph.draw(); inspector.draw(); reference?.update();
  syncObjectLive();
}
wake();
requestAnimationFrame(animate);
