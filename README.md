# Morphist Previs

*Formerly FrameZero Studio. Behind the scenes some names stay `framezero` (the Claude connection, `window.FRAMEZERO_API`, the `FRAMEZERO_*` settings) so nothing that already connects to it breaks.*

**Morphist Previs** is a lightweight, local 3D Camera & Optical Previs Studio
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

## Open it

Double-click **Morphist Previs** on the desktop (or find it in the Start menu). It starts the studio in the background,
opens it in its own window and adds Morphist Previs to Claude. It stops by itself about 15 minutes after the last window closes.

First time on a computer (needs **Node.js 20+** and **Chrome** or Edge; **FFmpeg** for MP4 video):

```powershell
npm install
npm run install-app
```

If you move this folder, run `npm run install-app` again and open the app once, so the shortcut and Claude find it.

### Use it from Claude
Quit and reopen the Claude app once after the first start. Then write in a chat, for example:
*"In Morphist Previs, make the camera circle the person and blur the background."* The studio window opens by itself and shows each change.
The **Claude** button in the studio shows the connection, and can connect or disconnect it.

### Without the app
`npm start`, then open http://127.0.0.1:5811.

---

## Product videos

Start from **Product video**. Everything is sized for a table top.
- **Make something move:** pick it, press **+ Movement point**, move the red line, then drag the object (or type its height).
  Every object with points has its own row on the timeline: drag points, double-click to edit, right-click to choose how it
  moves (soft, slam, bounce, snap…).
- **+ More shapes:** hexagon block, ball, studio backdrop, lights (guides only), your own GLB / glTF / OBJ model.
  **+ More effects:** shockwave ring, particle burst, glowing strip, light beam.
- **Endless loop** makes the last frame flow into the first. **Camera check → Fix the speed for me** keeps the camera path and
  only changes its timing.

## Camera moves and hands

- **One move, one block.** A circle or a snap is a single block on the timeline. Click it: the panel on the right shows its speed,
  how long it speeds up and brakes, its length, and the shortest time the rig could do it in. **Speed graph** (`G`) shows the curve.
- **Change the length of everything at once:** hold `Shift` and drag the end of a move, or `Shift` + drag on the time ruler first
  to mark a part. Camera, people, products and notes keep step. The marked part also plays in a loop.
- **Products in hands:** pick the product, choose *Catch it*, *Toss it*, *Hold it* … in the panel and press **Add**. The product
  follows the hand by itself.
- **Reference** (`R`) lays a picture over the shot. Pin where the face and the product should be, then **Match the camera**.
- **Home** has your recent projects, templates, a *New project* dialog and the settings every new project starts with.

## Essential Shortcuts

| Key / Action | What It Does |
| :--- | :--- |
| `Space` | Play / Pause timeline |
| `K` | Set camera keyframe at playhead |
| `C` | Insert hard cut at playhead |
| `W` / `E` | Move / Rotate 3D gizmo in Director View |
| `L` | Aim camera at tracked subject |
| `G` / `R` / `F` | Speed graph / Reference picture / Find the picked thing on the map |
| `Shift + Drag` on the ruler | Loop a part; `Shift + Drag` its end to change its length |
| `1` / `2` / `3` | Switch viewport layout (`3-View` / `Split` / `Final`) |
| `Drag` in Final Shot | Pan / tilt camera (`Shift+Drag` to truck/pedestal) |
| `Scroll` / `Shift+Scroll` | Dolly forward/back / Zoom focal length (`mm`) |
| `Alt + Click` in Final Shot | Click-to-Focus lens on any 3D surface |
| `Double-Click` object in Scene list | Lock camera tracking to that subject |

---

## For developers

Claude's tools (40) live in `mcp.mjs`; see `CLAUDE.md` for the code map and rules. All state is plain JSON
(`projects/<name>.json`, `studio.profile.json`); imported models are stored in `models/`.

## License

MIT — see [LICENSE](LICENSE). The bundled Three.js in `public/vendor/three` keeps its own MIT license.
