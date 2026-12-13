// FrameZero Studio — Cinema Optical Rendering Engine
// 1. Custom View-Z Depth Mask shader (near = white, far = black)
// 2. Basic-color Hero Pill material ("Middle Gap" — soft clay / flat basic color, zero neon bleed)
// 3. Real physical Circle-of-Confusion Bokeh Depth of Field (DepthTexture + adaptive Vogel disc)
// 4. True GPU Sub-Frame Shutter Motion Blur Accumulator (0° - 360° shutter angle)
//
// COLOR PIPELINE (important): everything inside the optical pipeline is LINEAR light, stored in
// HalfFloat render targets (no banding in the depth gradient). The final blit is the ONLY place that
// encodes linear -> sRGB. Custom shaders therefore output linear values; built-in Three.js materials
// already write linear when rendering into a render target. DOF and motion blur average in linear light.

import * as THREE from 'three';

const GLSL_SRGB = `
  vec3 fzSrgbToLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
  }
  vec3 fzLinearToSrgb(vec3 c) {
    c = max(c, vec3(0.0));
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }
`;

export function createDepthMaterial(near = 0.6, far = 28.0) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uDepthNear: { value: near },
      uDepthFar:  { value: far },
      uCurve:     { value: 0 },                        // 0 = linear, 1 = 1/distance (detail up close: tabletop and macro)
      uTint:      { value: new THREE.Color(1, 1, 1) },
    },
    vertexShader: `
      varying float vViewZ;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewZ = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uDepthNear;
      uniform float uDepthFar;
      uniform float uCurve;
      uniform vec3 uTint;
      varying float vViewZ;
      ${GLSL_SRGB}
      void main() {
        float d = clamp(1.0 - (vViewZ - uDepthNear) / max(uDepthFar - uDepthNear, 0.1), 0.0, 1.0);
        if (uCurve > 0.0) {
          float n = max(uDepthNear, 0.001), z = clamp(vViewZ, n, uDepthFar);
          d = mix(d, (1.0 / z - 1.0 / uDepthFar) / (1.0 / n - 1.0 / uDepthFar), uCurve);
        }
        // Gentle gamma curve keeps mid-ground architecture super legible
        d = pow(d, 0.92);
        // d is the DISPLAY grey value; store linear so the final sRGB encode reproduces it exactly.
        gl_FragColor = vec4(fzSrgbToLinear(vec3(d)) * uTint, 1.0);
      }
    `,
  });
}

export function createBasicPillMaterial(hexColor, isCue = false) {
  if (isCue) {
    return new THREE.MeshBasicMaterial({ color: new THREE.Color(hexColor) });
  }
  // Subtle directional wrap on top of flat basic color so silhouette & 3D volume read cleanly
  // without baking harsh CG shadows or specular highlights into the AI reference.
  // THREE.Color(hex) is converted sRGB -> linear by ColorManagement, matching the linear pipeline.
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(hexColor) },
    },
    vertexShader: `
      varying vec3 vNormal;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying vec3 vNormal;
      void main() {
        vec3 lightDir = normalize(vec3(0.35, 0.75, 0.55));
        float ndl = dot(normalize(vNormal), lightDir) * 0.5 + 0.5;
        // Linear-light shade range ~= 0.86 .. 1.03 on the displayed (sRGB) value
        float shade = mix(0.72, 1.07, ndl);
        gl_FragColor = vec4(uColor * shade, 1.0);
      }
    `,
  });
}

const FS_VERT = `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// Thin-lens circle of confusion, shared by the DOF passes.
const GLSL_COC = `
  uniform vec2 uResolution;
  uniform float uNear;
  uniform float uFar;
  uniform float uFocalLength;
  uniform float uAperture;
  uniform float uFocusDistance;
  uniform float uSensorHeight;
  uniform float uMaxBlur;
  uniform float uDepthEps;   // metres that still count as the same surface
  float linearizeDepth(float d) {
    float z = d * 2.0 - 1.0;
    return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
  }

  // Returns the blur RADIUS in pixels (half the thin-lens CoC diameter).
  float cocRadiusPx(float distM) {
    float f = uFocalLength * 0.001;
    float S = max(uFocusDistance, f + 0.05);
    float d = max(distM, min(0.05, uDepthEps));
    // Thin-lens Circle of Confusion diameter on the sensor (mm): (f/N) * |d-S|/d * f/(S-f)
    float cocMm = abs(f * (d - S) / max(d * (S - f), 0.001)) * (f / max(uAperture, 1.0)) * 1000.0;
    // sensor mm -> frame pixels (uSensorHeight is the height of the gate actually used by this aspect)
    float px = (cocMm / max(uSensorHeight, 1.0)) * uResolution.y * 0.5;
    return clamp(px, 0.0, uMaxBlur);
  }

  // 0..1: how much a surface counts as BLURRED FOREGROUND (closer than the focus plane and visibly soft).
  float nearness(float distM) {
    return distM < uFocusDistance ? smoothstep(0.5, 1.5, cocRadiusPx(distM)) : 0.0;
  }
`;

export class CinemaOpticalPipeline {
  constructor(renderer) {
    this.renderer = renderer;
    this.width = 1280;
    this.height = 720;
    // MSAA on the scene pass for clean silhouettes (depth is resolved too, for the DOF pass).
    this.msaa = Math.min(4, renderer.capabilities?.maxSamples || 0);

    this.sceneRT = this._makeSceneRT(this.width, this.height);
    this.accumRT = this._makeLinearRT(this.width, this.height);
    this.copyRT  = this._makeLinearRT(this.width, this.height);
    this.frontRT = this._makeFrontRT(this.width, this.height);

    this.fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quadGeo = new THREE.PlaneGeometry(2, 2);

    // Front-depth pre-pass: nearest view-Z in each pixel's 3x3 neighbourhood. MSAA silhouette pixels mix the
    // subject's colour with the background but resolve to a single depth (often the background's), so the
    // blur used to smear that colour outward as a broken fringe. This marks them as belonging to the front.
    this.frontMat = new THREE.ShaderMaterial({
      uniforms: { tDepth: { value: null }, uTexel: { value: new THREE.Vector2(1 / this.width, 1 / this.height) }, uNear: { value: 0.1 }, uFar: { value: 250.0 } },
      vertexShader: FS_VERT,
      fragmentShader: `
        precision highp float;
        uniform sampler2D tDepth;
        uniform vec2 uTexel;
        uniform float uNear;
        uniform float uFar;
        varying vec2 vUv;
        void main() {
          float d = 1.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
            d = min(d, textureLod(tDepth, vUv + vec2(float(x), float(y)) * uTexel, 0.0).r);
          float z = d * 2.0 - 1.0;
          gl_FragColor = vec4((2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear)), 0.0, 0.0, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.frontScene = new THREE.Scene();
    this.frontScene.add(new THREE.Mesh(quadGeo, this.frontMat));

    // Physical Circle-of-Confusion Bokeh Depth of Field Pass (linear in, linear out)
    this.dofMat = new THREE.ShaderMaterial({
      uniforms: {
        tColor:         { value: null },
        tDepth:         { value: null },
        tFront:         { value: null },
        tNearMax:       { value: null },
        uTile:          { value: 16 },
        uTileCount:     { value: new THREE.Vector2(1, 1) },
        uResolution:    { value: new THREE.Vector2(this.width, this.height) },
        uNear:          { value: 0.1 },
        uFar:           { value: 250.0 },
        uFocalLength:   { value: 35.0 },
        uAperture:      { value: 2.8 },
        uFocusDistance: { value: 4.0 },
        uSensorHeight:  { value: 24.0 },
        uDofEnabled:    { value: 1.0 },
        uMaxBlur:       { value: 18.0 },
        uDepthEps:      { value: 0.05 },
      },
      vertexShader: FS_VERT,
      fragmentShader: `
        precision highp float;
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform sampler2D tFront;
        uniform sampler2D tNearMax;
        uniform int uTile;
        uniform ivec2 uTileCount;
        uniform float uDofEnabled;
        varying vec2 vUv;

        ${GLSL_COC}
        const int MAX_SAMPLES = 96;
        const int MAX_NEAR = 200;   // foreground edges sit next to sharp detail, where too few taps shows as banding
        vec2 tapUv(float i, float r, vec2 texel) {
          float theta = i * 2.39996323;   // golden angle
          vec2 uv = clamp(vUv + vec2(cos(theta), sin(theta)) * r * texel, vec2(0.0005), vec2(0.9995));
          return (floor(uv * uResolution) + 0.5) * texel;   // whole texels: colour and depth must agree
        }

        void main() {
          vec4 center = textureLod(tColor, vUv, 0.0);
          if (uDofEnabled < 0.5) { gl_FragColor = center; return; }

          vec2 texel = 1.0 / uResolution;
          float rawDepth = linearizeDepth(textureLod(tDepth, vUv, 0.0).r);
          float frontDepth = textureLod(tFront, vUv, 0.0).r;
          // A pixel touched by a blurred foreground surface (its anti-aliased rim included) counts as foreground.
          float centerNear = nearness(frontDepth);
          float centerDepth = centerNear > 0.0 ? frontDepth : rawDepth;
          float centerCoC = cocRadiusPx(centerDepth);

          // ---- LAYER 1: everything that is not blurred foreground ----
          vec3 back = center.rgb;
          if (centerCoC >= 0.5) {
            vec3 acc = center.rgb;  float wSum = 1.0;   // this surface's own blur
            vec3 fill = vec3(0.0);  float fSum = 0.0;   // what lies behind a foreground surface, from beside it
            // Vogel golden-angle disc; tap count scales with blur area so large 4K bokeh stays smooth.
            int n = int(clamp(centerCoC * centerCoC * 0.6, 16.0, float(MAX_SAMPLES)));
            float fn = float(n);
            for (int i = 1; i <= MAX_SAMPLES; i++) {
              if (i > n) break;
              float fi = float(i);
              float r = sqrt(fi / fn) * centerCoC;
              vec2 suv = tapUv(fi, r, texel);
              float sDepth = textureLod(tFront, suv, 0.0).r;
              vec3 sCol = textureLod(tColor, suv, 0.0).rgb;
              // Samples at/behind the center always contribute (they show through a blurred edge).
              // Samples IN FRONT only contribute if their own blur actually reaches this pixel, so a
              // sharp in-focus subject never leaks a halo onto the blurred background behind it.
              float w = (sDepth >= centerDepth - uDepthEps) ? 1.0 : clamp(cocRadiusPx(sDepth) - r + 1.0, 0.0, 1.0);
              // Blurred foreground is layer 2's job.
              if (centerNear <= 0.0) w *= 1.0 - nearness(sDepth);
              acc += sCol * w;  wSum += w;
              float fw = step(centerDepth * 1.05 + uDepthEps * 2.0, sDepth) / (1.0 + r * r);
              fill += sCol * fw;  fSum += fw;
            }
            vec3 blurred = acc / wSum;
            // Silhouette pixel of a sharper surface in front: keep its anti-aliased mix instead of blurring it away.
            float edge = frontDepth < centerDepth - max(uDepthEps, 0.02 * centerDepth) ? 1.0 - smoothstep(0.5, 1.5, cocRadiusPx(frontDepth)) : 0.0;
            back = mix(blurred, center.rgb, edge);
            if (centerNear > 0.0) back = mix(center.rgb, fSum > 0.0 ? fill / fSum : blurred, centerNear);
          }

          // ---- LAYER 2: blurred foreground, spread over whatever is behind it (sharp subjects included) ----
          // Each foreground texel covers a disc of its own CoC, so a tap at distance r counts when r < CoC,
          // weighted by 1 / disc area. The sum is the fraction of the lens the foreground blocks (its opacity).
          float R = 0.0;
          ivec2 tile = ivec2(gl_FragCoord.xy) / uTile;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
            R = max(R, texelFetch(tNearMax, clamp(tile + ivec2(x, y), ivec2(0), uTileCount - 1), 0).r);
          if (R >= 0.5) {
            R += 0.5;
            vec3 nAcc = vec3(0.0);  float alpha = 0.0;
            int n = int(clamp(R * R * 0.6, 24.0, float(MAX_NEAR)));
            float fn = float(n);
            for (int i = 0; i < MAX_NEAR; i++) {
              if (i >= n) break;
              float u = (float(i) + 0.5) / fn;
              float r = R * pow(u, 0.7);                       // denser near the center: small CoCs stay well sampled
              vec2 suv = tapUv(float(i), r, texel);
              float sDepth = linearizeDepth(textureLod(tDepth, suv, 0.0).r);   // raw depth: solid foreground colour only
              float k = nearness(sDepth);
              if (k <= 0.0) continue;
              float c = max(cocRadiusPx(sDepth), 1.0);
              float tapArea = 1.4 * R * R * pow(u, 0.4) / fn;  // disc area this tap stands for (over pi)
              float w = k * clamp(c - r + 0.5, 0.0, 1.0) * tapArea / (c * c);
              nAcc += textureLod(tColor, suv, 0.0).rgb * w;  alpha += w;
            }
            if (alpha > 0.0) back = mix(back, nAcc / alpha, clamp(alpha, 0.0, 1.0));
          }
          gl_FragColor = vec4(back, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    // Largest foreground CoC per tile (tile = max blur radius), so pixels far from any blurred foreground skip layer 2.
    // Shares the DOF uniforms by reference.
    const du = this.dofMat.uniforms;
    this.nearMaxMat = new THREE.ShaderMaterial({
      uniforms: { tDepth: du.tDepth, uTile: du.uTile, uResolution: du.uResolution, uNear: du.uNear, uFar: du.uFar, uFocalLength: du.uFocalLength,
        uAperture: du.uAperture, uFocusDistance: du.uFocusDistance, uSensorHeight: du.uSensorHeight, uMaxBlur: du.uMaxBlur, uDepthEps: du.uDepthEps },
      vertexShader: FS_VERT,
      fragmentShader: `
        precision highp float;
        uniform sampler2D tDepth;
        uniform int uTile;
        ${GLSL_COC}
        void main() {
          ivec2 o = ivec2(gl_FragCoord.xy) * uTile, last = ivec2(uResolution) - 1;
          float d = 1.0;   // the closest surface has the largest foreground CoC
          for (int y = 0; y < uTile; y++) for (int x = 0; x < uTile; x++)
            d = min(d, texelFetch(tDepth, min(o + ivec2(x, y), last), 0).r);
          float z = linearizeDepth(d);
          gl_FragColor = vec4(z < uFocusDistance ? cocRadiusPx(z) : 0.0, 0.0, 0.0, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.nearMaxScene = new THREE.Scene();
    this.nearMaxScene.add(new THREE.Mesh(quadGeo, this.nearMaxMat));
    this.nearMaxRT = this._makeFrontRT(1, 1);
    this.dofScene = new THREE.Scene();
    this.dofScene.add(new THREE.Mesh(quadGeo, this.dofMat));

    // Additive sub-frame Motion Blur Accumulator Pass (weights sum to exactly 1.0)
    this.accumMat = new THREE.ShaderMaterial({
      uniforms: {
        tSrc:    { value: null },
        uWeight: { value: 1.0 },
      },
      vertexShader: FS_VERT,
      fragmentShader: `
        uniform sampler2D tSrc;
        uniform float uWeight;
        varying vec2 vUv;
        void main() {
          gl_FragColor = vec4(texture2D(tSrc, vUv).rgb * uWeight, 1.0);
        }
      `,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
    });
    this.accumScene = new THREE.Scene();
    this.accumScene.add(new THREE.Mesh(quadGeo, this.accumMat));

    // Final blit: the single linear -> sRGB encode, with sub-LSB dither to kill 8-bit banding
    this.blitMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null } },
      vertexShader: FS_VERT,
      fragmentShader: `
        uniform sampler2D tSrc;
        varying vec2 vUv;
        ${GLSL_SRGB}
        float fzHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          vec3 c = fzLinearToSrgb(texture2D(tSrc, vUv).rgb);
          c += (fzHash(gl_FragCoord.xy) - 0.5) / 255.0;
          gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.blitScene = new THREE.Scene();
    this.blitScene.add(new THREE.Mesh(quadGeo, this.blitMat));
  }

  _makeSceneRT(w, h) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      samples: this.msaa,
    });
    rt.depthTexture = new THREE.DepthTexture(w, h);
    rt.depthTexture.format = THREE.DepthFormat;
    rt.depthTexture.type = THREE.UnsignedIntType;
    return rt;
  }

  _makeFrontRT(w, h) {
    const rt = this._makeLinearRT(w, h);
    rt.texture.minFilter = rt.texture.magFilter = THREE.NearestFilter;
    return rt;
  }

  _makeLinearRT(w, h) {
    return new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthBuffer: false,
    });
  }

  ensureSize(w, h) {
    w = Math.max(64, Math.round(w));
    h = Math.max(64, Math.round(h));
    if (this.width === w && this.height === h) return;
    this.width = w;
    this.height = h;
    this.sceneRT.depthTexture?.dispose();
    this.sceneRT.dispose();
    this.accumRT.dispose();
    this.copyRT.dispose();
    this.frontRT.dispose();
    this.sceneRT = this._makeSceneRT(w, h);
    this.accumRT = this._makeLinearRT(w, h);
    this.copyRT  = this._makeLinearRT(w, h);
    this.frontRT = this._makeFrontRT(w, h);
    this.frontMat.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.dofMat.uniforms.uResolution.value.set(w, h);
  }

  _renderScenePlusDof(scene, camera, target) {
    const r = this.renderer;
    r.setRenderTarget(this.sceneRT);
    r.autoClear = true; // lets Three.js clear to scene.background (black / sketch white / greybox)
    r.render(scene, camera);
    r.autoClear = false;

    const u = this.dofMat.uniforms;
    u.tDepth.value = this.sceneRT.depthTexture;
    if (u.uDofEnabled.value > 0.5) {
      const f = this.frontMat.uniforms;
      f.tDepth.value = this.sceneRT.depthTexture;
      f.uNear.value = u.uNear.value; f.uFar.value = u.uFar.value;
      r.setRenderTarget(this.frontRT);
      r.render(this.frontScene, this.fsCam);
      r.setRenderTarget(this.nearMaxRT);
      r.render(this.nearMaxScene, this.fsCam);
    }
    u.tFront.value = this.frontRT.texture;
    u.tNearMax.value = this.nearMaxRT.texture;
    u.tColor.value = this.sceneRT.texture;
    r.setRenderTarget(target);
    r.render(this.dofScene, this.fsCam);
  }

  /**
   * Renders one optical frame (with optional multi-sample shutter motion blur)
   * into the current WebGL default framebuffer at viewport (0, 0, w, h) — bottom-left origin.
   */
  renderOpticalFrame(scene, camera, optics, sampleCount, setSceneAtSubTime, tCenter, dtFrame, shutterAngle, shutterWindow = null) {
    const w = optics.width, h = optics.height;
    this.ensureSize(w, h);
    const r = this.renderer;
    const prevAutoClear = r.autoClear;
    r.autoClear = false; // CRITICAL: auto-clear would wipe the accumulator on every sub-frame pass

    const shutterFrac = clamp01((shutterAngle || 0) / 360.0);
    const nSamples = (sampleCount > 1 && shutterFrac > 0.01) ? Math.round(sampleCount) : 1;

    const u = this.dofMat.uniforms;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    u.uFocalLength.value = optics.focalLength;
    u.uAperture.value = optics.aperture;
    u.uFocusDistance.value = optics.focusDistance;
    u.uSensorHeight.value = optics.sensorHeight;
    u.uDofEnabled.value = optics.dofEnabled ? 1.0 : 0.0;
    u.uDepthEps.value = optics.depthEps ?? 0.05;
    // Max blur radius as a fixed FRACTION of frame height => preview, 2K and 4K exports look identical.
    u.uMaxBlur.value = Math.max(4, h * 0.02);
    const tile = Math.ceil(u.uMaxBlur.value) + 1, tw = Math.ceil(this.width / tile), th = Math.ceil(this.height / tile);
    u.uTile.value = tile;
    u.uTileCount.value.set(tw, th);
    this.nearMaxRT.setSize(tw, th);

    let finalTex;
    if (nSamples === 1) {
      setSceneAtSubTime(tCenter);
      this._renderScenePlusDof(scene, camera, this.copyRT);
      finalTex = this.copyRT.texture;
    } else {
      // Multi-sample shutter accumulation across the open-shutter interval (default: centred on t). The caller
      // supplies an interval that stays inside the current shot, so a cut frame is never a double exposure.
      r.setRenderTarget(this.accumRT);
      const prevClear = r.getClearColor(new THREE.Color());
      const prevAlpha = r.getClearAlpha();
      r.setClearColor(0x000000, 1);
      r.clear();
      r.setClearColor(prevClear, prevAlpha);

      const span = dtFrame * shutterFrac;
      const [wa, wb] = shutterWindow ? shutterWindow(span) : [Math.max(0, tCenter - span / 2), tCenter + span / 2];
      this.accumMat.uniforms.uWeight.value = 1.0 / nSamples;

      for (let s = 0; s < nSamples; s++) {
        setSceneAtSubTime(wa + (wb - wa) * (s / (nSamples - 1)));
        this._renderScenePlusDof(scene, camera, this.copyRT);

        this.accumMat.uniforms.tSrc.value = this.copyRT.texture;
        r.setRenderTarget(this.accumRT);
        r.render(this.accumScene, this.fsCam);
      }
      // Restore scene to exact center time
      setSceneAtSubTime(tCenter);
      finalTex = this.accumRT.texture;
    }

    // Blit (+ sRGB encode) to default framebuffer (0, 0, w, h)
    this.blitMat.uniforms.tSrc.value = finalTex;
    r.setRenderTarget(null);
    r.setViewport(0, 0, w, h);
    r.setScissor(0, 0, w, h);
    r.setScissorTest(true);
    r.render(this.blitScene, this.fsCam);
    r.setScissorTest(false);
    r.autoClear = prevAutoClear;
  }
}

function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
