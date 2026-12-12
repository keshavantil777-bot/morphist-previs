# FrameZero Studio

**FrameZero Studio** is a lightweight, local 3D Camera & Optical Previs Studio
built on Three.js (zero Blender, zero React build step, zero heavy lighting).

It is designed around the **"Middle Gap" Hybrid Depth** workflow for both
**AI Image Compositions** (Nano Banana / Seedream / Flux) and **AI Video Previs**
(**HappyWan 4.0** up to 45s & **Seedance 2.5** up to 30s):

- **Hybrid Depth Look (Default):** Environment renders as a clean black-and-white
  View-Z Depth Mask (`near = white, far = black`, auto-normalized per shot) while
  hero subjects render as limbless **basic-colored pills** with optional white
  facing dots — zero stiff 3D walk cycles, zero CG shading, zero neon bleed.
- **Full Cinema Optical Camera:** Real-time focal length (`12–200mm`), sensor
  formats (`Full Frame`, `Super 35`, `Medium Format`, `Anamorphic 2x`), physical
  **Depth of Field** (`f/1.2–f/22` with click-to-focus & Auto-Focus Hero), and
  true multi-sample sub-frame **Shutter Motion Blur** (`0°`, `90°`, `180°`, `360°`).
- **Non-Destructive Rigs, Shake & Speed Ramps:** 10 camera rigs (including
  **Robotic Arm / Bolt** zero-overshoot snap easing, **Handheld** organic
  breathing/walk-bob shake, and **FPV Drone** auto-banking), 12 one-click camera
  moves, hard cuts, and a **3-Clock Speed Engine** (Bullet Time, Hang Time,
  Slow-Mo, Hold Camera).
- **Dual Mode (Image Comp + Video):** Aspect masks (`16:9`, `9:16`, `4:5`, `3:2`,
  `21:9`, `1:1`) + composition overlays (Rule of Thirds, Golden Ratio, Safe
  Margins — hidden on export), instant **2K/4K Still PNG**, **Pure Depth PNG**,
  **12-Panel Frames Sheet PNG**, **In-Browser WebM**, and **Headless Chrome +
  FFmpeg Flipbook MP4**.
- **Zero-Drift Prompt Compiler:** Auto-compiles your exact evaluated lens, FOV,
  aperture, focus distance, cuts, and speed ramps into copy-paste prompts for
  Image Comp, HappyWan 4.0, and Seedance 2.5.

---

## Quick Start (30 seconds — Zero `npm install` needed to run!)

Requires **Node.js 20+** and **Chrome**.

```bash
cd framezero-studio
npm start
```

Open **`http://127.0.0.1:5811`** in Chrome.

*(Optional — only needed if you want offline headless Chrome + FFmpeg MP4 rendering via `render.mjs`; all 2K/4K PNGs, Pure Depth PNGs, 12-Panel Frames Sheets, and WebM video exports already work inside Chrome without installing anything:)*

```bash
npm install
```

---

## Essential Shortcuts

| Key / Action | What It Does |
| :--- | :--- |
| `Space` | Play / Pause timeline |
| `K` | Set camera keyframe at playhead |
| `C` | Insert hard cut at playhead |
| `W` / `E` | Move / Rotate 3D gizmo in Director View |
| `L` | Aim camera at tracked subject |
| `1` / `2` / `3` | Switch viewport layout (`3-View` / `Split` / `Final`) |
| `Drag` in Final Shot | Pan / tilt camera (`Shift+Drag` to truck/pedestal) |
| `Scroll` / `Shift+Scroll` | Dolly forward/back / Zoom focal length (`mm`) |
| `Alt + Click` in Final Shot | Click-to-Focus lens on any 3D surface |
| `Double-Click` object in Scene list | Lock camera tracking to that subject |

---

## Ready for Phase 2 (Claude MCP Bridge)

All project state is pure JSON (`projects/<name>.json`), personal preferences
live in `studio.profile.json`, and the live studio exposes `window.FRAMEZERO_API`
and local REST endpoints on `127.0.0.1:5811`. In Phase 2, connecting Claude via
MCP drops cleanly alongside `serve.mjs` with zero changes to the 3D engine.
