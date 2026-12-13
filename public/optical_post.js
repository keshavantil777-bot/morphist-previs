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
      varying float vViewZ;
      ${GLSL_SRGB}
      void main() {
        float d = clamp(1.0 - (vViewZ - uDepthNear) / max(uDepthFar - uDepthNear, 0.1), 0.0, 1.0);
        // Gentle gamma curve keeps mid-ground architecture super legible
        d = pow(d, 0.92);
        // d is the DISPLAY grey value; store linear so the final sRGB encode reproduces it exactly.
        gl_FragColor = vec4(fzSrgbToLinear(vec3(d)), 1.0);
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
        uResolution:    { value: new THREE.Vector2(this.width, this.height) },
        uNear:          { value: 0.1 },
        uFar:           { value: 250.0 },
        uFocalLength:   { value: 35.0 },
        uAperture:      { value: 2.8 },
        uFocusDistance: { value: 4.0 },
        uSensorHeight:  { value: 24.0 },
        uDofEnabled:    { value: 1.0 },
        uMaxBlur:       { value: 18.0 },
      },
      vertexShader: FS_VERT,
      fragmentShader: `
        precision highp float;
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform sampler2D tFront;
        uniform vec2 uResolution;
        uniform float uNear;
        uniform float uFar;
        uniform float uFocalLength;
        uniform float uAperture;
        uniform float uFocusDistance;
        uniform float uSensorHeight;
        uniform float uDofEnabled;
        uniform float uMaxBlur;
        varying vec2 vUv;

        float linearizeDepth(float d) {
          float z = d * 2.0 - 1.0;
          return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
        }

        // Returns the blur RADIUS in pixels (half the thin-lens CoC diameter).
        float cocRadiusPx(float distM) {
          float f = uFocalLength * 0.001;
          float S = max(uFocusDistance, f + 0.05);
          float d = max(distM, 0.05);
          // Thin-lens Circle of Confusion diameter on the sensor (mm): (f/N) * |d-S|/d * f/(S-f)
          float cocMm = abs(f * (d - S) / max(d * (S - f), 0.001)) * (f / max(uAperture, 1.0)) * 1000.0;
          // sensor mm -> frame pixels (uSensorHeight is the height of the gate actually used by this aspect)
          float px = (cocMm / max(uSensorHeight, 1.0)) * uResolution.y * 0.5;
          return clamp(px, 0.0, uMaxBlur);
        }

        void main() {
          vec4 center = textureLod(tColor, vUv, 0.0);
          if (uDofEnabled < 0.5) {
            gl_FragColor = center;
            return;
          }
          float centerDepth = linearizeDepth(textureLod(tDepth, vUv, 0.0).r);
          float centerCoC = cocRadiusPx(centerDepth);

          if (centerCoC < 0.5) {
            gl_FragColor = center;
            return;
          }

          vec2 texel = 1.0 / uResolution;
          vec3 acc = center.rgb;
          float wSum = 1.0;

          // Vogel golden-angle disc; tap count scales with blur area so large 4K bokeh stays smooth.
          const int MAX_SAMPLES = 96;
          const float GOLDEN_ANGLE = 2.39996323;
          int n = int(clamp(centerCoC * centerCoC * 0.6, 16.0, float(MAX_SAMPLES)));
          float fn = float(n);
          for (int i = 1; i <= MAX_SAMPLES; i++) {
            if (i > n) break;
            float fi = float(i);
            float r = sqrt(fi / fn) * centerCoC;
            float theta = fi * GOLDEN_ANGLE;
            vec2 suv = clamp(vUv + vec2(cos(theta), sin(theta)) * r * texel, vec2(0.0005), vec2(0.9995));

            suv = (floor(suv * uResolution) + 0.5) * texel;   // whole texels: colour and front depth must agree
            float sDepth = textureLod(tFront, suv, 0.0).r;
            // Samples at/behind the center always contribute (they show through a blurred edge).
            // Samples IN FRONT only contribute if their own blur actually reaches this pixel, so a
            // sharp in-focus subject never leaks a halo onto the blurred background behind it.
            float w = (sDepth >= centerDepth - 0.05) ? 1.0 : clamp(cocRadiusPx(sDepth) - r + 1.0, 0.0, 1.0);
            acc += textureLod(tColor, suv, 0.0).rgb * w;
            wSum += w;
          }
          vec3 blurred = acc / wSum;
          // Silhouette pixel of a sharper surface in front: keep its anti-aliased mix instead of blurring it away.
          float frontDepth = textureLod(tFront, vUv, 0.0).r;
          float edge = frontDepth < centerDepth - max(0.05, 0.02 * centerDepth) ? 1.0 - smoothstep(0.5, 1.5, cocRadiusPx(frontDepth)) : 0.0;
          gl_FragColor = vec4(mix(blurred, center.rgb, edge), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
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
    if (u.uDofEnabled.value > 0.5) {
      const f = this.frontMat.uniforms;
      f.tDepth.value = this.sceneRT.depthTexture;
      f.uNear.value = u.uNear.value; f.uFar.value = u.uFar.value;
      r.setRenderTarget(this.frontRT);
      r.render(this.frontScene, this.fsCam);
    }
    u.tFront.value = this.frontRT.texture;
    u.tColor.value = this.sceneRT.texture;
    u.tDepth.value = this.sceneRT.depthTexture;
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
    // Max blur radius as a fixed FRACTION of frame height => preview, 2K and 4K exports look identical.
    u.uMaxBlur.value = Math.max(4, h * 0.02);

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
