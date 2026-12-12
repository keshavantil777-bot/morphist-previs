// FrameZero Studio — Main Application (Three.js r170 + Cinema Optical Engine)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

import { SENSORS, ASPECTS, BASIC_PALETTE, RIGS, CAMERA_MOVES, buildMoveKeyframes, createStarterScene } from './presets.js';
import { evaluateCameraAt, evaluateObjectPos, runPhysicsAudit, clamp, len3, sub3 } from './camera_engine.js';
import { createDepthMaterial, createBasicPillMaterial, CinemaOpticalPipeline } from './optical_post.js';
import { compilePrompt } from './prompt_compiler.js';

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
});
transformControls.addEventListener('objectChange', () => {
  if (!transformControls.dragging) return;
  if (gizmoTarget === 'camera') {
    const p = [camProxy.position.x, Math.max(0.15, camProxy.position.y), camProxy.position.z];
    const st = evaluateCameraAt(project, currentT, false);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camProxy.quaternion);
    const dist = Math.max(2.0, st.distToAim);
    const aim = project.trackedSubject ? st.aim : [p[0] + fwd.x * dist, p[1] + fwd.y * dist, p[2] + fwd.z * dist];
    upsertCameraAtPlayhead({ pos: p, aim });
  } else if (gizmoTarget === 'object' && selectedObjId) {
    const obj = project.objects.find(o => o.id === selectedObjId);
    const mesh = meshMap.get(selectedObjId);
    if (obj && mesh) {
      // The mesh sits at its story-time position (lerp of start->end), so shift BOTH ends by the drag delta.
      const cur = evaluateObjectPos(obj, evaluateCameraAt(project, currentT, false).clocks.storyT, project.duration);
      const d = [mesh.position.x - cur[0], mesh.position.y - cur[1], mesh.position.z - cur[2]];
      obj.posStart = obj.posStart.map((v, i) => +(v + d[i]).toFixed(3));
      obj.posEnd = (obj.posEnd || obj.posStart).map((v, i) => +(v + d[i]).toFixed(3));
      syncObjectInspector();
      refreshAudit();
    }
  }
});

// Mesh Registry
const meshMap = new Map();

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
    let geo;

    if (obj.kind === 'pill') {
      const r = Math.max(0.05, Math.min(w, d) * 0.5);
      const cylLen = Math.max(0.02, h - 2 * r);
      geo = new THREE.CapsuleGeometry(r, cylLen, 10, 20);
      geo.translate(0, h * 0.5, 0);
    } else if (obj.kind === 'pillar') {
      geo = new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, 14);
      geo.translate(0, h * 0.5, 0);
    } else if (obj.kind === 'cone') {
      geo = new THREE.ConeGeometry(w * 0.5, h, 12);
      geo.translate(0, h * 0.5, 0);
    } else if (obj.kind === 'cue') {
      geo = new THREE.SphereGeometry(w * 0.5, 16, 12);
    } else {
      geo = new THREE.BoxGeometry(w, h, d);
      geo.translate(0, h * 0.5, 0);
    }

    const body = new THREE.Mesh(geo, greyMat);
    body.name = 'body';
    body.userData.objId = obj.id;
    grp.add(body);

    // Subtle wireframe edge helper for Sketch look
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: 0x22252c })
    );
    edges.name = 'edges';
    edges.visible = false;
    grp.add(edges);

    // White front-facing dot on Hero Pill (+Z in local space)
    if (obj.kind === 'pill' && obj.facingDot !== false) {
      const dotR = Math.max(0.04, Math.min(w, d) * 0.18);
      const dotMesh = new THREE.Mesh(
        new THREE.SphereGeometry(dotR, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
      );
      dotMesh.name = 'facingDot';
      dotMesh.position.set(0, h * 0.80, d * 0.5 + dotR * 0.25);
      grp.add(dotMesh);
    }

    // Vehicle wheels
    if (obj.kind === 'vehicle') {
      const wGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.24, 14);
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
    grp.userData.basicMat = createBasicPillMaterial(obj.color || '#c96a5b', obj.kind === 'cue');
    grp.userData.greyMat = new THREE.MeshStandardMaterial({
      color: obj.kind === 'pill' || obj.kind === 'cue' ? new THREE.Color(obj.color || '#c96a5b') : 0x7c828d,
      roughness: 0.82,
    });

    worldGroup.add(grp);
    meshMap.set(obj.id, grp);
  }
  applyRenderLook(project.look);
  rebuildObjectListUI();
  updateGizmoAttachment();
}

function applyRenderLook(look, forDirectorView = false) {
  const effectiveLook = forDirectorView ? 'greybox' : look;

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

    if (edges) edges.visible = (effectiveLook === 'sketch' && obj.kind !== 'pill');
    if (dot) dot.visible = (effectiveLook !== 'depth' && obj.facingDot !== false);

    if (effectiveLook === 'hybrid') {
      // YOUR "MIDDLE GAP" LOOK: Hero pill/cue in clean basic color; all environment in B&W Depth Mask!
      body.material = (obj.kind === 'pill' || obj.kind === 'cue') ? grp.userData.basicMat : depthMat;
    } else if (effectiveLook === 'depth') {
      body.material = depthMat;
    } else if (effectiveLook === 'sketch') {
      body.material = (obj.kind === 'pill' || obj.kind === 'cue') ? grp.userData.basicMat : sketchWhiteMat;
    } else {
      body.material = grp.userData.greyMat;
    }
  }
}

// ============================================================================
// SYNC 3D SCENE AT ANY TIME `t`
// ============================================================================
function setSceneAtTime(t, includeShake = true) {
  const st = evaluateCameraAt(project, t, includeShake);
  const aspect = (ASPECTS[project.aspect] || ASPECTS['16:9']).ratio;

  // Position all objects at Story Time (supports Bullet Time freeze!)
  for (const obj of project.objects) {
    const grp = meshMap.get(obj.id);
    if (!grp) continue;
    const p = evaluateObjectPos(obj, st.clocks.storyT, project.duration);
    grp.position.set(p[0], p[1], p[2]);
    grp.rotation.set(0, obj.rotY || 0, 0);

    // Timed emissive VFX cues only appear inside [cueStart, cueEnd]
    if (obj.kind === 'cue') {
      const c0 = obj.cueStart ?? 0, c1 = obj.cueEnd ?? project.duration;
      grp.visible = (t >= c0 && t <= c1);
    } else {
      grp.visible = true;
    }
  }

  // Update Final Camera exact transform, FOV, and Roll
  finalCam.aspect = aspect;
  finalCam.fov = st.fovV;
  finalCam.updateProjectionMatrix();
  finalCam.position.set(st.pos[0], st.pos[1], st.pos[2]);
  finalCam.up.set(0, 1, 0);
  finalCam.lookAt(st.aim[0], st.aim[1], st.aim[2]);
  if (Math.abs(st.roll) > 0.001) {
    finalCam.rotateZ(THREE.MathUtils.degToRad(st.roll));
  }
  finalCam.updateMatrixWorld(true);

  // Sync Depth Mask range (auto-normalized per shot or manual)
  const near = project.depthNear ?? 0.6;
  const far = project.autoNormalizeDepth ? Math.max(st.distToAim * 2.8, 12.0) : (project.depthFar ?? 26.0);
  depthMat.uniforms.uDepthNear.value = near;
  depthMat.uniforms.uDepthFar.value = far;

  return st;
}

function updateDirectorHelpers(st) {
  if (!transformControls.dragging && gizmoTarget === 'camera') {
    const base = evaluateCameraAt(project, currentT, false);
    camProxy.position.set(base.pos[0], base.pos[1], base.pos[2]);
    camProxy.up.set(0, 1, 0);
    camProxy.lookAt(base.aim[0], base.aim[1], base.aim[2]);
    // Object3D.lookAt points +Z at the target; cameras look down -Z, so flip to match camera convention.
    camProxy.rotateY(Math.PI);
    if (Math.abs(base.roll) > 0.001) camProxy.rotateZ(THREE.MathUtils.degToRad(base.roll));
  }
  camFrustumHelper.update();

  // Rebuild 3D blue camera path line
  const pts = [];
  const samples = Math.min(240, Math.max(40, Math.round(project.duration * 12)));
  for (let i = 0; i <= samples; i++) {
    const tt = (i / samples) * project.duration;
    const s = evaluateCameraAt(project, tt, false);
    pts.push(new THREE.Vector3(s.pos[0], s.pos[1], s.pos[2]));
  }
  pathLine.geometry.dispose();
  pathLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);

  // Keyframe spheres along 3D path
  while (kfMarkersGroup.children.length) kfMarkersGroup.remove(kfMarkersGroup.children[0]);
  const sGeo = new THREE.SphereGeometry(0.16, 10, 8);
  project.keyframes.forEach((kf, idx) => {
    const m = new THREE.Mesh(sGeo, new THREE.MeshBasicMaterial({ color: idx === selectedKfIndex ? 0xffffff : 0xe59a3c }));
    m.position.set(kf.pos[0], kf.pos[1], kf.pos[2]);
    kfMarkersGroup.add(m);
  });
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
function renderFrame() {
  const st = setSceneAtTime(currentT, true);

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
  directorGroup.visible = false;
  applyRenderLook(project.look, false);

  const mbSamples = (project.motionBlurPreview && project.shutterAngle > 0) ? 3 : 1;

  optical.renderOpticalFrame(
    scene, finalCam,
    {
      width: rw, height: rh,
      focalLength: st.lens,
      aperture: st.aperture,
      focusDistance: st.focusDist,
      sensorHeight: st.gateHeight,
      dofEnabled: project.dofEnabled,
    },
    mbSamples,
    (tSub) => setSceneAtTime(tSub, true),
    currentT,
    1 / (project.fps || 24),
    project.shutterAngle
  );

  // Blit WebGL bottom-left (0..rw, 0..rh) into Final 2D canvas with clean black letterbox
  finalCtx.fillStyle = '#050608';
  finalCtx.fillRect(0, 0, fw, fh);
  const sy = glRenderer.domElement.height - rh;
  finalCtx.drawImage(glRenderer.domElement, 0, sy, rw, rh, ox, oy, rw, rh);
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

    directorGroup.visible = true;
    updateDirectorHelpers(st);
    applyRenderLook(project.look, true);

    glRenderer.setRenderTarget(null);
    glRenderer.setViewport(0, 0, dw, dh);
    glRenderer.setScissor(0, 0, dw, dh);
    glRenderer.setScissorTest(true);
    glRenderer.clear();
    glRenderer.render(scene, directorCam);
    glRenderer.setScissorTest(false);

    const dsy = glRenderer.domElement.height - dh;
    directorCtx.drawImage(glRenderer.domElement, 0, dsy, dw, dh, 0, 0, dw, dh);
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
  document.getElementById('hudTelemetry').textContent =
    `${Math.round(st.lens)}mm · f/${st.aperture.toFixed(1)} · ${project.shutterAngle}° · Focus ${st.focusDist.toFixed(2)}m · H ${st.pos[1].toFixed(2)}m` +
    (Math.abs(st.roll) > 0.5 ? ` · Roll ${st.roll.toFixed(0)}°` : '') +
    (st.clocks.storyScale < 0.99 ? ` · Story ${st.clocks.storyScale.toFixed(2)}×` : '');

  // Update playhead marker
  const tlTracks = document.getElementById('tlTracks');
  const laneW = tlTracks.clientWidth - 104;
  document.getElementById('tlPlayhead').style.left = `${104 + (currentT / project.duration) * laneW}px`;
}

// ============================================================================
// TOP-DOWN 2D PLAN VIEW + DRAGGABLE KEYFRAMES
// ============================================================================
let planDragKf = -1;
const planScale = 12; // pixels per meter

function drawPlanView(st) {
  const wrap = document.getElementById('planWrap');
  const w = Math.max(160, wrap.clientWidth), h = Math.max(120, wrap.clientHeight);
  if (planCanvas.width !== w || planCanvas.height !== h) { planCanvas.width = w; planCanvas.height = h; }
  const cx = w * 0.5, cy = h * 0.55;
  const toScreen = (x, z) => [cx + x * planScale, cy + z * planScale];

  planCtx.fillStyle = '#090b0f';
  planCtx.fillRect(0, 0, w, h);

  // Subtle meter grid
  planCtx.strokeStyle = '#171b24';
  planCtx.lineWidth = 1;
  for (let gx = -20; gx <= 20; gx += 2) {
    const [sx] = toScreen(gx, 0);
    planCtx.beginPath(); planCtx.moveTo(sx, 0); planCtx.lineTo(sx, h); planCtx.stroke();
  }
  for (let gz = -24; gz <= 20; gz += 2) {
    const [, sy] = toScreen(0, gz);
    planCtx.beginPath(); planCtx.moveTo(0, sy); planCtx.lineTo(w, sy); planCtx.stroke();
  }

  // Draw objects
  for (const obj of project.objects) {
    const p = evaluateObjectPos(obj, st.clocks.storyT, project.duration);
    const [sx, sy] = toScreen(p[0], p[2]);
    const bw = Math.max(4, (obj.size?.[0] || 1) * planScale);
    const bd = Math.max(4, (obj.size?.[2] || 1) * planScale);
    if (obj.kind === 'pill') {
      planCtx.fillStyle = obj.color || '#c96a5b';
      planCtx.beginPath(); planCtx.arc(sx, sy, Math.max(5, bw * 0.65), 0, Math.PI * 2); planCtx.fill();
      planCtx.strokeStyle = '#fff'; planCtx.lineWidth = 1; planCtx.stroke();
    } else if (obj.kind === 'cue') {
      planCtx.fillStyle = '#f5a623';
      planCtx.beginPath(); planCtx.arc(sx, sy, 4, 0, Math.PI * 2); planCtx.fill();
    } else {
      planCtx.fillStyle = 'rgba(130, 140, 160, 0.25)';
      planCtx.strokeStyle = 'rgba(130, 140, 160, 0.55)';
      planCtx.fillRect(sx - bw / 2, sy - bd / 2, bw, bd);
      planCtx.strokeRect(sx - bw / 2, sy - bd / 2, bw, bd);
    }
  }

  // Blue camera path
  planCtx.strokeStyle = '#3b82f6';
  planCtx.lineWidth = 1.6;
  planCtx.beginPath();
  for (let i = 0; i <= 80; i++) {
    const s = evaluateCameraAt(project, (i / 80) * project.duration, false);
    const [sx, sy] = toScreen(s.pos[0], s.pos[2]);
    if (i === 0) planCtx.moveTo(sx, sy); else planCtx.lineTo(sx, sy);
  }
  planCtx.stroke();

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
    planCtx.fillStyle = idx === selectedKfIndex ? '#ffffff' : '#e59a3c';
    planCtx.fillRect(-4, -4, 8, 8);
    planCtx.restore();
  });

  // Live camera dot
  planCtx.fillStyle = '#ff4d4d';
  planCtx.beginPath(); planCtx.arc(camX, camY, 4.5, 0, Math.PI * 2); planCtx.fill();
}

planCanvas.addEventListener('pointerdown', (e) => {
  const rect = planCanvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const cx = planCanvas.width * 0.5, cy = planCanvas.height * 0.55;
  planDragKf = -1;
  project.keyframes.forEach((kf, idx) => {
    const kx = cx + kf.pos[0] * planScale, ky = cy + kf.pos[2] * planScale;
    if (Math.hypot(mx - kx, my - ky) < 12) {
      planDragKf = idx;
      selectedKfIndex = idx;
      currentT = kf.t;
      renderTimeline();
    }
  });
});
window.addEventListener('pointermove', (e) => {
  if (planDragKf < 0) return;
  const rect = planCanvas.getBoundingClientRect();
  const mx = e.clientX - rect.left, my = e.clientY - rect.top;
  const cx = planCanvas.width * 0.5, cy = planCanvas.height * 0.55;
  const kf = project.keyframes[planDragKf];
  if (kf) {
    kf.pos[0] = +((mx - cx) / planScale).toFixed(2);
    kf.pos[2] = +((my - cy) / planScale).toFixed(2);
    refreshAudit();
  }
});
window.addEventListener('pointerup', () => { planDragKf = -1; });

// ============================================================================
// FINAL SHOT DIRECT INTERACTION (Pan/Tilt, Dolly, Shift+Zoom, Alt+Click Focus)
// ============================================================================
let finalDragging = false, lastMX = 0, lastMY = 0;

finalCanvas.addEventListener('pointerdown', (e) => {
  if (pickFocusMode || e.altKey) {
    pickFocusAtMouse(e);
    pickFocusMode = false;
    document.getElementById('btnPickFocus').classList.remove('active');
    return;
  }
  finalDragging = true;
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
    const p = [
      st.pos[0] - right.x * dx * 0.015 + up.x * dy * 0.015,
      Math.max(0.15, st.pos[1] - right.y * dx * 0.015 + up.y * dy * 0.015),
      st.pos[2] - right.z * dx * 0.015 + up.z * dy * 0.015,
    ];
    upsertCameraAtPlayhead({ pos: p });
  } else {
    // Pan / tilt aim point (unlocks tracking automatically if dragged)
    project.trackedSubject = null;
    const dist = Math.max(2.0, st.distToAim);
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
  if (e.shiftKey) {
    // Shift+Scroll changes focal length
    const nextLens = clamp(st.lens + (e.deltaY < 0 ? 3 : -3), 12, 200);
    upsertCameraAtPlayhead({ lens: nextLens });
    syncOpticsUI();
  } else {
    // Scroll dollies camera forward/backward along view axis
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(finalCam.quaternion);
    const step = (e.deltaY < 0 ? 0.35 : -0.35);
    const p = [st.pos[0] + fwd.x * step, Math.max(0.15, st.pos[1] + fwd.y * step), st.pos[2] + fwd.z * step];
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
    const d = +clamp(viewZ, 0.3, 40).toFixed(2);
    project.autoFocus = false;
    document.getElementById('chkAutoFocus').checked = false;
    upsertCameraAtPlayhead({ focusDist: d });
    syncOpticsUI();
    setExportStatus(`Focused lens at ${d}m`);
  }
}

// ============================================================================
// KEYFRAME & TIMELINE OPERATIONS
// ============================================================================
function upsertCameraAtPlayhead(patch = {}, forceNewKey = false) {
  const autoKey = document.getElementById('chkAutoKey').checked;
  const st = evaluateCameraAt(project, currentT, false);
  const nearIdx = nearestKeyInShot(currentT, 0.08);

  if (nearIdx >= 0) {
    Object.assign(project.keyframes[nearIdx], patch);
    selectedKfIndex = nearIdx;
  } else if (autoKey || forceNewKey) {
    const newKf = {
      t: +currentT.toFixed(3),
      pos: patch.pos || st.pos.map(v => +v.toFixed(3)),
      aim: patch.aim || st.aim.map(v => +v.toFixed(3)),
      lens: patch.lens ?? +st.lens.toFixed(1),
      roll: patch.roll ?? +st.roll.toFixed(1),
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
  renderTimeline();
  refreshAudit();
}

function shotBounds(t) {
  const cuts = [...(project.cuts || [])].sort((a, b) => a - b);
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
  const dur = project.duration || 12;
  const ruler = document.getElementById('tlRuler');
  ruler.innerHTML = '';
  const step = dur <= 15 ? 1 : (dur <= 30 ? 2 : 5);
  for (let s = 0; s <= dur; s += step) {
    const el = document.createElement('div');
    el.className = 'tl-tick';
    el.style.left = `${(s / dur) * 100}%`;
    el.textContent = `${s}s`;
    ruler.appendChild(el);
  }

  // Lane 1: Keyframes + Cuts
  const laneKeys = document.getElementById('laneKeys');
  laneKeys.innerHTML = '';
  (project.cuts || []).forEach(c => {
    const line = document.createElement('div');
    line.className = 'cut-line';
    line.style.left = `${(c / dur) * 100}%`;
    laneKeys.appendChild(line);
  });
  project.keyframes.forEach((kf, idx) => {
    const d = document.createElement('div');
    d.className = 'kf-diamond' + (idx === selectedKfIndex ? ' selected' : '');
    d.style.left = `${(kf.t / dur) * 100}%`;
    d.title = `Key @ ${kf.t.toFixed(2)}s | ${kf.lens}mm | f/${kf.aperture ?? 2.8} | ${kf.easing || 'catmull'}`;
    d.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      selectedKfIndex = idx;
      currentT = kf.t;
      syncOpticsUI();
      renderTimeline();
      const laneRect = laneKeys.getBoundingClientRect();
      const onMove = (me) => {
        const u = clamp((me.clientX - laneRect.left) / laneRect.width, 0, 1);
        kf.t = +(u * dur).toFixed(2);
        currentT = kf.t;
        project.keyframes.sort((a, b) => a.t - b.t);
        selectedKfIndex = project.keyframes.indexOf(kf);
        renderTimeline();
        refreshAudit();
      };
      const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    laneKeys.appendChild(d);
  });

  // Lane 2: 3-Clock Speed Warps
  const laneWarps = document.getElementById('laneWarps');
  laneWarps.innerHTML = '';
  (project.timeWarps || []).forEach((w, idx) => {
    const el = document.createElement('div');
    el.className = 'warp-block';
    el.style.left = `${(w.t0 / dur) * 100}%`;
    el.style.width = `${Math.max(2, ((w.t1 - w.t0) / dur) * 100)}%`;
    el.textContent = `${w.name} (Story ${w.storyScale}× / Cam ${w.camScale}×)`;
    el.title = 'Click to remove this speed warp block';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm(`Remove speed warp "${w.name}" (${w.t0}s–${w.t1}s)?`)) {
        project.timeWarps.splice(idx, 1);
        renderTimeline();
      }
    });
    laneWarps.appendChild(el);
  });

  // Lane 3: Shot Notes / Beats
  const laneNotes = document.getElementById('laneNotes');
  laneNotes.innerHTML = '';
  (project.notes || []).forEach((n, idx) => {
    const el = document.createElement('div');
    el.className = 'note-block';
    el.style.left = `${(n.t0 / dur) * 100}%`;
    el.style.width = `${Math.max(4, ((n.t1 - n.t0) / dur) * 100)}%`;
    el.textContent = n.text;
    el.title = 'Click to edit action note (used in Prompt Compiler)';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const updated = prompt('Edit shot action note:', n.text);
      if (updated !== null) { n.text = updated; renderTimeline(); }
    });
    laneNotes.appendChild(el);
  });
}

// Timeline scrubbing
const tlRuler = document.getElementById('tlRuler');
tlRuler.addEventListener('pointerdown', (e) => {
  isPlaying = false;
  document.getElementById('btnPlay').textContent = 'Play';
  const scrub = (ev) => {
    const r = tlRuler.getBoundingClientRect();
    currentT = clamp((ev.clientX - r.left) / r.width, 0, 1) * project.duration;
    syncOpticsUI();
  };
  scrub(e);
  const up = () => { window.removeEventListener('pointermove', scrub); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', scrub);
  window.addEventListener('pointerup', up);
});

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
  applyRenderLook(project.look, false);

  try {
    const st = setSceneAtTime(t, true);
    const samples = (opts.motionBlur !== false && project.shutterAngle > 0) ? 9 : 1;
    optical.renderOpticalFrame(
      scene, finalCam,
      {
        width, height,
        focalLength: st.lens,
        aperture: st.aperture,
        focusDistance: st.focusDist,
        sensorHeight: st.gateHeight,
        dofEnabled: opts.dof ?? project.dofEnabled,
      },
      samples,
      (tSub) => setSceneAtTime(tSub, true),
      t,
      1 / (project.fps || 24),
      project.shutterAngle
    );
    return consume(glRenderer.domElement);
  } finally {
    project.look = prevLook;
    glRenderer.setSize(prevW, prevH, false);
    applyRenderLook(project.look, false);
  }
}

function renderOffscreenDataURL(t, width, height, overrideLook = null, useFullMotionBlur = true, dof = undefined) {
  return renderOffscreen(t, width, height, { look: overrideLook, motionBlur: useFullMotionBlur, dof }, (glCanvas) => {
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = width; tmpCanvas.height = height;
    tmpCanvas.getContext('2d').drawImage(glCanvas, 0, 0, width, height, 0, 0, width, height);
    return tmpCanvas.toDataURL('image/png');
  });
}

function triggerDownload(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  // Also quietly save into local exports/ folder if running on serve.mjs
  fetch('/api/export-file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, dataUrl }),
  }).catch(() => {});
}

function exportStill(scale = 2, overrideLook = null) {
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const longEdge = scale >= 4 ? 3840 : 2048;
  const w = asp.ratio >= 1 ? longEdge : Math.round(longEdge * asp.ratio);
  const h = asp.ratio >= 1 ? Math.round(longEdge / asp.ratio) : longEdge;
  const pureDepth = overrideLook === 'depth';
  setExportStatus(pureDepth ? `Rendering ${w}×${h} pure depth (crisp, no DOF / blur)...` : `Rendering ${w}×${h} with DOF + 9× shutter blur...`);
  requestAnimationFrame(() => {
    const url = pureDepth
      ? renderOffscreenDataURL(currentT, w, h, 'depth', false, false)
      : renderOffscreenDataURL(currentT, w, h, overrideLook, true);
    const tag = overrideLook || project.look;
    const fname = `${project.name || 'shot'}_${tag}_${w}x${h}.png`;
    triggerDownload(url, fname);
    setExportStatus(`Saved ${fname}`);
  });
}

function exportFramesSheet() {
  const cols = 4, rows = 3, count = 12;
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const tw = 480, th = Math.round(tw / asp.ratio);
  const pad = 12, labelH = 26;
  const sheet = document.createElement('canvas');
  sheet.width = cols * (tw + pad) + pad;
  sheet.height = rows * (th + labelH + pad) + pad;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#0d0f14';
  ctx.fillRect(0, 0, sheet.width, sheet.height);

  setExportStatus('Rendering 12-panel Frames Sheet...');
  const imgPromises = [];
  for (let i = 0; i < count; i++) {
    const t = (i / (count - 1)) * project.duration;
    const st = evaluateCameraAt(project, t, false);
    const dataUrl = renderOffscreenDataURL(t, tw, th, null, false);
    imgPromises.push(new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const col = i % cols, row = Math.floor(i / cols);
        const x = pad + col * (tw + pad);
        const y = pad + row * (th + labelH + pad);
        ctx.drawImage(img, x, y, tw, th);
        ctx.fillStyle = '#181c24';
        ctx.fillRect(x, y + th, tw, labelH);
        ctx.fillStyle = '#e59a3c';
        ctx.font = 'bold 13px monospace';
        ctx.fillText(`#${i + 1}  ${t.toFixed(2)}s`, x + 8, y + th + 17);
        ctx.fillStyle = '#cfd5e6';
        ctx.font = '12px monospace';
        ctx.fillText(`${Math.round(st.lens)}mm · f/${st.aperture.toFixed(1)} · H:${st.pos[1].toFixed(1)}m`, x + 115, y + th + 17);
        resolve();
      };
      img.src = dataUrl;
    }));
  }

  Promise.all(imgPromises).then(() => {
    const fname = `${project.name || 'shot'}_frames_sheet_12.png`;
    triggerDownload(sheet.toDataURL('image/png'), fname);
    setExportStatus(`Saved ${fname}`);
  });
}

async function recordWebMVideo() {
  if (typeof MediaRecorder === 'undefined') { setExportStatus('WebM recording is not supported in this browser'); return; }
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const w = asp.w, h = asp.h;
  const fps = project.fps || 24;
  const t0 = Number(document.getElementById('expStart').value || 0);
  const t1 = Math.min(project.duration, Number(document.getElementById('expEnd').value || project.duration));
  const total = Math.max(1, Math.round((t1 - t0) * fps));
  const wasPlaying = isPlaying;
  isPlaying = false;

  // Pass 1: render every frame (full 9-sample blur + DOF) to compressed blobs. Render time no longer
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
  a.download = `${project.name || 'shot'}_${project.look}.webm`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  setExportStatus(`Saved ${a.download}`);
}

async function triggerOfflineFlipbookMP4() {
  const asp = ASPECTS[project.aspect] || ASPECTS['16:9'];
  const t0 = Number(document.getElementById('expStart').value || 0);
  const t1 = Math.min(project.duration, Number(document.getElementById('expEnd').value || project.duration));
  setExportStatus('Running headless Chrome + FFmpeg flipbook render...');
  try {
    const res = await fetch('/api/render-offline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, mode: 'mp4', start: t0, end: t1, width: asp.w, height: asp.h }),
    });
    const data = await res.json();
    if (data.ok) setExportStatus(`MP4 ready: ${data.output}`);
    else setExportStatus(`Error: ${data.error}`);
  } catch (err) {
    setExportStatus(`Offline render needs \`npm start\` + \`npm install\` (${err.message})`);
  }
}

// ============================================================================
// UI WIRING & INSPECTORS
// ============================================================================
function setExportStatus(msg) {
  document.getElementById('exportStatus').textContent = msg;
}

function fmtTime(s) {
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(2).padStart(5, '0');
  return `${String(m).padStart(2, '0')}:${sec}`;
}

function refreshAudit() {
  const a = runPhysicsAudit(project);
  const badge = document.getElementById('auditBadge');
  badge.className = 'audit-badge ' + (a.pass ? 'pass' : 'warn');
  badge.textContent = a.pass ? `PHYSICS PASS (${a.maxRot}°/s)` : `AUDIT: ${a.issues.length} NOTE`;
  badge.title = a.pass
    ? `Max rot ${a.maxRot}°/s · Max speed ${a.maxSpeed}m/s · Min dist ${a.minDist ?? '-'}m`
    : a.issues.join('\n');
}

function rebuildObjectListUI() {
  const list = document.getElementById('objectList');
  list.innerHTML = '';
  for (const obj of project.objects) {
    const row = document.createElement('div');
    row.className = 'obj-item' + (obj.id === selectedObjId ? ' active' : '');
    const isTracked = project.trackedSubject === obj.id;
    row.innerHTML = `
      <span class="obj-dot" style="background:${obj.kind === 'pill' || obj.kind === 'cue' ? obj.color : '#8b92a6'}"></span>
      <span class="obj-name">${obj.name}${isTracked ? ' 🎯' : ''}</span>
      <span class="obj-kind">${obj.kind}</span>
    `;
    row.addEventListener('click', () => {
      selectedObjId = obj.id;
      gizmoTarget = 'object';
      document.getElementById('btnGizmoCam').classList.remove('active');
      updateGizmoAttachment();
      rebuildObjectListUI();
      syncObjectInspector();
    });
    row.addEventListener('dblclick', () => {
      project.trackedSubject = obj.id;
      rebuildObjectListUI();
    });
    list.appendChild(row);
  }
  syncObjectInspector();
}

function syncObjectInspector() {
  const panel = document.getElementById('objectInspector');
  const obj = project.objects.find(o => o.id === selectedObjId);
  if (!obj) { panel.style.display = 'none'; return; }
  panel.style.display = 'block';
  document.getElementById('objName').value = obj.name;
  document.getElementById('objColor').value = obj.color || '#c96a5b';
  document.getElementById('objColorRow').style.display = (obj.kind === 'pill' || obj.kind === 'cue') ? 'block' : 'none';
  document.getElementById('objDotRow').style.display = obj.kind === 'pill' ? 'flex' : 'none';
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

function syncOpticsUI() {
  const st = evaluateCameraAt(project, currentT, false);
  document.getElementById('projectName').value = project.name || 'untitled';
  document.getElementById('selAspect').value = project.aspect;
  document.getElementById('selOverlay').value = project.overlay || 'thirds';
  document.getElementById('selSensor').value = project.sensor || 'full_frame';
  document.getElementById('selRig').value = project.rig || 'gimbal';
  document.getElementById('selDuration').value = String(project.duration);
  document.getElementById('expEnd').value = String(project.duration);

  document.getElementById('sldLens').value = Math.round(st.lens);
  document.getElementById('valLens').textContent = `${Math.round(st.lens)}mm`;
  document.getElementById('sldAperture').value = st.aperture.toFixed(1);
  document.getElementById('valAperture').textContent = `f/${st.aperture.toFixed(1)}`;
  document.getElementById('sldFocusDist').value = st.focusDist.toFixed(1);
  document.getElementById('valFocusDist').textContent = `${st.focusDist.toFixed(2)}m`;
  document.getElementById('sldRoll').value = Math.round(st.roll);
  document.getElementById('valRoll').textContent = `${Math.round(st.roll)}°`;
  document.getElementById('sldFpvBank').value = project.fpvBank || 0;
  document.getElementById('valFpvBank').textContent = `${Math.round((project.fpvBank || 0) * 100)}%`;

  document.getElementById('chkDof').checked = project.dofEnabled !== false;
  document.getElementById('chkAutoFocus').checked = project.autoFocus !== false;
  document.getElementById('chkAutoDepth').checked = project.autoNormalizeDepth !== false;
  document.getElementById('sldDepthFar').value = project.depthFar ?? 26;
  document.getElementById('valDepthFar').textContent = `${project.depthFar ?? 26}m`;
  document.getElementById('chkMbPreview').checked = Boolean(project.motionBlurPreview);

  const sh = project.shake || {};
  document.getElementById('chkShake').checked = Boolean(sh.enabled);
  document.getElementById('sldShakeInt').value = sh.intensity ?? 0.14;
  document.getElementById('valShakeInt').textContent = `${Math.round((sh.intensity ?? 0.14) * 100)}%`;
  document.getElementById('sldShakeFreq').value = sh.frequency ?? 1.4;
  document.getElementById('valShakeFreq').textContent = `${(sh.frequency ?? 1.4).toFixed(1)} Hz`;
  document.getElementById('sldShakeBreath').value = sh.breathing ?? 0.08;
  document.getElementById('valShakeBreath').textContent = `${Math.round((sh.breathing ?? 0.08) * 100)}%`;
  document.getElementById('sldShakeBob').value = sh.walkBob ?? 0.05;
  document.getElementById('valShakeBob').textContent = `${Math.round((sh.walkBob ?? 0.05) * 100)}%`;

  if (project.keyframes[selectedKfIndex]) {
    document.getElementById('selEasing').value = project.keyframes[selectedKfIndex].easing || 'catmull';
  }

  document.querySelectorAll('#lookBtns .seg').forEach(b => b.classList.toggle('active', b.dataset.look === project.look));
  document.getElementById('badgeLook').textContent = project.look.toUpperCase() + (project.look === 'hybrid' ? ' DEPTH' : '');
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
    item.innerHTML = `<div><strong>${m.name}</strong><span class="move-meta">${m.desc}</span></div><span class="obj-kind">${m.rig}</span>`;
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
      project.objects.push({ id, kind, rotY: 0, ...defaults });
      selectedObjId = id;
      rebuildWorldMeshes();
    });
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
  bindObjField('objW', (o, el) => { o.size[0] = Math.max(0.05, +el.value); });
  bindObjField('objH', (o, el) => { o.size[1] = Math.max(0.05, +el.value); });
  bindObjField('objD', (o, el) => { o.size[2] = Math.max(0.05, +el.value); });
  bindObjField('objCueStart', (o, el) => { o.cueStart = +el.value; });
  bindObjField('objCueEnd', (o, el) => { o.cueEnd = +el.value; });

  document.getElementById('btnDeleteObj').addEventListener('click', () => {
    project.objects = project.objects.filter(o => o.id !== selectedObjId);
    if (project.trackedSubject === selectedObjId) project.trackedSubject = null;
    selectedObjId = project.objects[0]?.id || null;
    rebuildWorldMeshes();
  });
  document.getElementById('btnTrackSelected').addEventListener('click', () => {
    if (selectedObjId) { project.trackedSubject = selectedObjId; rebuildObjectListUI(); }
  });
  document.getElementById('btnClearTrack').addEventListener('click', () => {
    project.trackedSubject = null; rebuildObjectListUI();
  });

  // Optics & Rig bindings
  document.getElementById('selAspect').addEventListener('change', (e) => { project.aspect = e.target.value; });
  document.getElementById('selOverlay').addEventListener('change', (e) => { project.overlay = e.target.value; });
  document.getElementById('selSensor').addEventListener('change', (e) => { project.sensor = e.target.value; });
  document.getElementById('chkAutoDepth').addEventListener('change', (e) => { project.autoNormalizeDepth = e.target.checked; });
  document.getElementById('sldDepthFar').addEventListener('input', (e) => {
    project.autoNormalizeDepth = false;
    document.getElementById('chkAutoDepth').checked = false;
    project.depthFar = +e.target.value;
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
    const r = RIGS[e.target.value];
    project.rig = e.target.value;
    if (r) {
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
    project.fpvBank = +e.target.value;
    document.getElementById('valFpvBank').textContent = `${Math.round(project.fpvBank * 100)}%`;
  });

  // Shake sliders
  const bindShake = (id, key, fmt) => document.getElementById(id).addEventListener('input', (e) => {
    project.shake[key] = e.target.type === 'checkbox' ? e.target.checked : +e.target.value;
    if (fmt) fmt(project.shake[key]);
  });
  bindShake('chkShake', 'enabled');
  bindShake('sldShakeInt', 'intensity', v => { document.getElementById('valShakeInt').textContent = `${Math.round(v * 100)}%`; });
  bindShake('sldShakeFreq', 'frequency', v => { document.getElementById('valShakeFreq').textContent = `${v.toFixed(1)} Hz`; });
  bindShake('sldShakeBreath', 'breathing', v => { document.getElementById('valShakeBreath').textContent = `${Math.round(v * 100)}%`; });
  bindShake('sldShakeBob', 'walkBob', v => { document.getElementById('valShakeBob').textContent = `${Math.round(v * 100)}%`; });

  // Viewport buttons
  document.getElementById('btnPickFocus').addEventListener('click', (e) => {
    pickFocusMode = !pickFocusMode;
    e.target.classList.toggle('active', pickFocusMode);
  });
  document.getElementById('btnLookAt').addEventListener('click', lookAtTrackedSubject);
  document.getElementById('btnLevelRoll').addEventListener('click', () => { upsertCameraAtPlayhead({ roll: 0 }); syncOpticsUI(); });
  document.getElementById('btnGizmoMove').addEventListener('click', () => setGizmoMode('translate'));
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
  document.getElementById('btnDelKey').addEventListener('click', () => {
    if (project.keyframes.length > 1 && project.keyframes[selectedKfIndex]) {
      project.keyframes.splice(selectedKfIndex, 1);
      selectedKfIndex = Math.max(0, selectedKfIndex - 1);
      renderTimeline(); refreshAudit();
    }
  });
  document.getElementById('btnAddCut').addEventListener('click', addHardCutAtPlayhead);
  document.getElementById('btnClearCuts').addEventListener('click', () => {
    project.cuts = (project.cuts || []).filter(c => Math.abs(c - currentT) > 0.4);
    renderTimeline(); refreshAudit();
  });
  document.getElementById('btnAddBullet').addEventListener('click', () => addTimeWarp('Bullet Time', 0.08, 1.0, 2.5));
  document.getElementById('btnAddSlowMo').addEventListener('click', () => addTimeWarp('Slow-Mo 0.25x', 0.25, 0.35, 2.0));
  document.getElementById('btnAddHoldCam').addEventListener('click', () => addTimeWarp('Hold Camera', 1.0, 0.0, 2.0));
  document.getElementById('selDuration').addEventListener('change', (e) => {
    project.duration = +e.target.value;
    currentT = clamp(currentT, 0, project.duration);
    document.getElementById('expEnd').value = String(project.duration);
    renderTimeline(); refreshAudit();
  });

  // Header & Export actions
  document.getElementById('projectName').addEventListener('input', (e) => { project.name = e.target.value; });
  document.getElementById('selStarter').addEventListener('change', (e) => {
    if (!e.target.value) return;
    loadProject(createStarterScene(e.target.value));
    e.target.value = '';
  });
  document.getElementById('btnSaveProject').addEventListener('click', saveProjectToServer);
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
    f.text().then(txt => loadProject(JSON.parse(txt)));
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
    navigator.clipboard.writeText(document.getElementById('promptOutput').value);
    document.getElementById('btnCopyPrompt').textContent = 'Copied!';
    setTimeout(() => { document.getElementById('btnCopyPrompt').textContent = 'Copy Prompt'; }, 1200);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'k' || e.key === 'K') upsertCameraAtPlayhead({}, true);
    else if (e.key === 'c' || e.key === 'C') addHardCutAtPlayhead();
    else if (e.key === 'w' || e.key === 'W') setGizmoMode('translate');
    else if (e.key === 'e' || e.key === 'E') setGizmoMode('rotate');
    else if (e.key === 'l' || e.key === 'L') lookAtTrackedSubject();
    else if (e.key === '1') setLayout('studio');
    else if (e.key === '2') setLayout('split');
    else if (e.key === '3') setLayout('final');
    else if (e.key === 'ArrowLeft') stepFrame(-1);
    else if (e.key === 'ArrowRight') stepFrame(1);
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

function togglePlay() {
  isPlaying = !isPlaying;
  document.getElementById('btnPlay').textContent = isPlaying ? 'Pause' : 'Play';
  lastFrameMs = performance.now();
}

function stepFrame(delta) {
  isPlaying = false;
  document.getElementById('btnPlay').textContent = 'Play';
  currentT = clamp(currentT + delta / (project.fps || 24), 0, project.duration);
  syncOpticsUI();
}

function lookAtTrackedSubject() {
  const target = project.objects.find(o => o.id === project.trackedSubject) ||
                 project.objects.find(o => o.kind === 'pill');
  if (!target) return;
  const st = evaluateCameraAt(project, currentT, false);
  const p = evaluateObjectPos(target, st.clocks.storyT, project.duration);
  upsertCameraAtPlayhead({ aim: [p[0], p[1] + (target.size?.[1] || 1.8) * 0.68, p[2]] });
}

function addHardCutAtPlayhead() {
  if (currentT < 0.2 || currentT > project.duration - 0.2) return;
  const tCut = +currentT.toFixed(2);
  project.cuts = [...new Set([...(project.cuts || []), tCut])].sort((a, b) => a - b);
  upsertCameraAtPlayhead({}, true);
  renderTimeline(); refreshAudit();
}

function addTimeWarp(name, storyScale, camScale, len) {
  const t0 = +clamp(currentT, 0.1, project.duration - 0.5).toFixed(2);
  const t1 = +clamp(t0 + len, t0 + 0.4, project.duration - 0.1).toFixed(2);
  project.timeWarps = project.timeWarps || [];
  project.timeWarps.push({ id: 'w_' + Date.now(), name, t0, t1, storyScale, camScale, blend: 0.25 });
  renderTimeline();
}

function applyBuiltInMove(moveDef) {
  const cuts = [0, ...(project.cuts || []).sort((a, b) => a - b), project.duration];
  let t0 = 0, t1 = project.duration;
  for (let i = 0; i < cuts.length - 1; i++) {
    if (currentT >= cuts[i] - 1e-3 && currentT <= cuts[i + 1] + 1e-3) { t0 = cuts[i]; t1 = cuts[i + 1]; break; }
  }
  const hero = project.objects.find(o => o.id === project.trackedSubject) || project.objects.find(o => o.kind === 'pill');
  const getTarget = (tt) => {
    if (!hero) return [0, 0, 0];
    const st = evaluateCameraAt(project, tt, false);
    return evaluateObjectPos(hero, st.clocks.storyT, project.duration);
  };
  const { keyframes, warp } = buildMoveKeyframes(moveDef.id, t0, t1 - 0.02, getTarget, Number(document.getElementById('sldLens').value || 35), Number(document.getElementById('sldAperture').value || 2.8));
  // Replace keyframes inside [t0, t1]
  project.keyframes = project.keyframes.filter(k => k.t < t0 - 1e-3 || k.t > t1 + 1e-3);
  project.keyframes.push(...keyframes);
  project.keyframes.sort((a, b) => a.t - b.t);
  if (warp) {
    project.timeWarps = (project.timeWarps || []).filter(w => w.t1 < t0 || w.t0 > t1);
    project.timeWarps.push(warp);
  }
  project.rig = moveDef.rig;
  const r = RIGS[moveDef.rig];
  if (r) { project.shake = { ...project.shake, ...r.shake }; project.fpvBank = r.fpvBank; }
  syncOpticsUI(); renderTimeline(); refreshAudit();
}

function saveCustomMove() {
  const name = document.getElementById('saveMoveName').value.trim();
  if (!name) return;
  const item = { name, rig: project.rig, keyframes: structuredClone(project.keyframes), timeWarps: structuredClone(project.timeWarps || []) };
  profile = profile || { savedMoves: [] };
  profile.savedMoves = [...(profile.savedMoves || []).filter(m => m.name !== name), item];
  localStorage.setItem('framezero_saved_moves', JSON.stringify(profile.savedMoves));
  fetch('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile) }).catch(() => {});
  document.getElementById('saveMoveName').value = '';
  renderSavedMovesUI();
}

function renderSavedMovesUI() {
  const wrap = document.getElementById('savedMoveList');
  wrap.innerHTML = '';
  const list = profile?.savedMoves || JSON.parse(localStorage.getItem('framezero_saved_moves') || '[]');
  list.forEach(m => {
    const el = document.createElement('div');
    el.className = 'move-item';
    el.innerHTML = `<span>${m.name}</span><span class="obj-kind">${m.keyframes.length} keys</span>`;
    el.addEventListener('click', () => {
      project.keyframes = structuredClone(m.keyframes);
      project.timeWarps = structuredClone(m.timeWarps || []);
      project.rig = m.rig || project.rig;
      syncOpticsUI(); renderTimeline(); refreshAudit();
    });
    wrap.appendChild(el);
  });
}

function refreshPromptModal() {
  document.getElementById('promptOutput').value = compilePrompt(project, currentT, currentPromptMode, profile);
}

async function saveProjectToServer() {
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(project.name || 'untitled')}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(project),
    });
    const d = await res.json();
    setExportStatus(d.ok ? `Saved -> ${d.file}` : `Save failed: ${d.error}`);
  } catch {
    localStorage.setItem('framezero_last_project', JSON.stringify(project));
    setExportStatus('Saved locally in browser storage');
  }
}

function loadProject(nextProj) {
  project = structuredClone(nextProj);
  currentT = 0;
  selectedObjId = project.trackedSubject || project.objects[0]?.id || null;
  selectedKfIndex = 0;
  rebuildWorldMeshes();
  syncOpticsUI();
  renderTimeline();
  refreshAudit();
}

// ============================================================================
// HEADLESS / EXTERNAL API (Used by render.mjs & future Phase 2 MCP bridge!)
// ============================================================================
window.FRAMEZERO_API = {
  loadProject: (proj) => { loadProject(proj); renderFrame(); return true; },
  getProject: () => structuredClone(project),
  renderFrameDataURL: (t, w, h, fullMB = true) => renderOffscreenDataURL(t, w, h, null, fullMB),
};

// ============================================================================
// BOOT & MAIN LOOP
// ============================================================================
initStaticUI();
fetch('/api/profile')
  .then(r => r.ok ? r.json() : null)
  .then(p => { if (p) { profile = p; renderSavedMovesUI(); } })
  .catch(() => { renderSavedMovesUI(); });

loadProject(project);

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, (now - lastFrameMs) / 1000);
  lastFrameMs = now;
  if (isPlaying) {
    currentT += dt;
    if (currentT > project.duration) currentT = 0;
  }
  renderFrame();
}
requestAnimationFrame(animate);
