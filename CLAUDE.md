# ⛔ SACRED SHAPE & PREVIS LAW (NEVER VIOLATE)

**Morphist Previs is an optical signal generator for AI image and video models, NOT a 3D modelling app.**
A 3D reference carries TWO signals: (1) camera / depth / optics, (2) silhouette / motion. **AI models copy BOTH.** Limbs, sculpted cars,
leaves or textured props get traced into stiff plastic CGI. Dumb primitives are not a shortcut, they ARE the breakthrough: a camera and
a depth map to follow, and nobody to copy.

**GOLDEN RULE: NEVER enhance, beautify, sculpt, bevel, subdivide, rig or upgrade the silhouette of ANY blocking shape.** If a shape
starts to look like a "nice 3D model", you have broken the studio. This outranks any wish for realism in a later request or document;
only an explicit order from the owner to change THIS LAW may touch it. Locked by `tests/test_shapes.mjs` (part of `npm test`): never
loosen that test to make a change pass. Shapes are built in ONE place, `public/object_mesh.js`; limits are in `public/shape_law.js`.

### The complete catalog: nothing more, nothing less
| Kind | Exactly | Never |
| :--- | :--- | :--- |
| **`pill`** person / hero | 1 limbless capsule (0.50 × 1.80 × 0.35 m) + 1 optional tiny white dot on +Z at eye level. **Max 2 meshes** | heads, necks, shoulders, torsos, arms, hands, fingers, legs, feet, joints, mannequins, skeletons, clothing, walk cycles, limb animation |
| **`box`** wall, building, room, table, plinth, slab, stairs (stacked) | 1 box, no bevel | window cutouts, handles, mouldings, trims, balconies, furniture detail |
| **`pillar` / `cylinder`** column, post, pole, pipe, round product | 1 cylinder, 12–16 segments | lamp heads, capitals, wires, brackets, tapered ornament |
| **`cone`** tree, spire | 1 cone, 10–12 segments (a trunk cylinder only if explicitly asked) | branches, twigs, leaves, noise |
| **`vehicle`** | 1 box + 4 cylinder wheels (2 for a bike). **Max 5 meshes** | sculpted bodies, windshields, mirrors, lights, bumpers, interiors |
| **product** (`pill` / `box` / `cylinder` / `sphere`) | 1 bounding primitive in real proportions | sculpted caps / necks, labels, embossing. Only exception: `mesh`, the user's OWN imported file |
| **`gap`** smoke, fire, water, rain, crowd, chaos | nothing, or 1 pure black box the AI fills in | particles, waves, billboards, fire shaders, volumetrics, crowd meshes |
| **`cue`** flash, portal, wipe | 1 glowing sphere or flat slab, visible only in [cueStart, cueEnd] | flares, explosion meshes, rings, bursts, beams, halos |
| **ground / `plane`** | 1 flat plane | rendered checkerboards, grid lines, road markings |

(`light` is a planning marker of the 3D view; it is never in the Final Shot or an export.)

### The other locked laws
1. **Middle Gap look:** `hybrid` is the default. Surroundings = pure View-Z depth (near white, far black, normalized per shot). Subjects, hero
   products and cues = one muted flat colour, at most ~15 % directional wrap. Zero textures, PBR, normal maps, baked light, cast shadows, AO, gloss, neon.
2. **Real metres:** person 0.50 × 1.80 × 0.35, car 1.85 × 1.45 × 4.30, doorway 1.0 × 2.10, corridor 2.4–3.0 wide, ceiling 2.8–3.2, lane 3.5, facade 12–18.
3. **Rigid volumes only:** position + yaw + optional tilt on clean paths. Never invent bounce, sway, wobble, limb swing, head turns or squash and stretch.
   "hand_L", "face" … are invisible reference points (`public/body.js`), never geometry.
4. **No z-fighting, clean exports:** coplanar faces stay ≥ 0.02 m apart (`layers()`). Guides, grids, frustums and gizmos NEVER appear in stills, depth, sheets, WebM or MP4.
5. **Optical fidelity over geometry fidelity:** sophistication lives in lens, sensor, DOF, shutter blur, rigs, shake, cuts and speed ramps, never in meshes.
6. **Prompt mapping is mandatory:** `compilePrompt` translates every active shape type into reality and bans primitive bleed.

---

# Morphist Previs — Claude Guide

Local, browser-based 3D camera / optical previs studio (vanilla Three.js r170 + Node 20+) that replaces
Blender blocking for **AI image comps** (Nano Banana, Seedream, Flux) and **AI video previs**
(**HappyWan 4.0 / Prime** ≤ 45 s, **Seedance 2.5** ≤ 30 s).

**Current phase: Phase 2 built** (live two-way MCP server `mcp.mjs` + SSE bridge in `serve.mjs`).
Not built: storyboard→project, external model API dispatch — ask before adding those.

## Run / Test
```
npm test                  # tests/run_all.mjs → app, robust, studio (UI), mcp (stdio), previz (objects, loops, fit), acceptance (sneaker loop, ≤ 8 calls), motion, fixes, **shapes (the shape lock)**, engine, fields
node tests/test_engine.mjs   # the engine alone: no server, no MCP, no browser (ENGINE_DIR=… runs it on another app's copy of public/)
npm run qa -- qa_screenshots/<dir>   # stress variations A–E via MCP → stills, sheets, MP4s, UI shots
claude mcp add framezero -- node "<repo>/mcp.mjs"   # MCP (auto-starts serve.mjs if it is not running)
npm run install-app       # builds "Morphist Previs.exe" (csc) + desktop shortcut; node app/make_assets.mjs remakes the icon
npm start                 # http://127.0.0.1:5811  (zero deps needed to run the studio)
npm install               # only for render.mjs (puppeteer-core)
node render.mjs --project <file.json> --out exports/x.mp4 [--start 0 --end 2 --width 1280 --height 720]
node render.mjs --project <file.json> --out exports/x.png --mode still --width 3840 --height 2160
```
- `render.mjs` needs the server running, Chrome (or `CHROME_PATH`), and `ffmpeg` on PATH.
- API smoke check: `curl http://127.0.0.1:5811/api/profile` and `/api/projects`.
- Browser check: drive the page with puppeteer-core (`--use-gl=angle`); expect ZERO console errors /
  shader warnings. Useful invariant: a static frame must have identical mean brightness at shutter
  0°/90°/180°/360°; a `#c96a5b` pill rendered flat-on must read back as RGB (201,106,91).
- Three.js r170 is vendored in `public/vendor/three/` (importmap → local files; runs fully offline).
- Tests boot their own server on a spare port with `FRAMEZERO_DATA_DIR` = temp dir (never touch user data).
  `?headless=1` disables live sync + autosave (render.mjs uses it).

## Repo Map
- `serve.mjs` — zero-dependency HTTP server bound to `127.0.0.1:5811` (`PORT`, `FRAMEZERO_DATA_DIR`).
  Holds the authoritative **live project** + server-side undo/redo (coalesced per source/label/client within
  1.2 s), persisted to `.live_session.json`. SSE `/api/live/events` (hello, project, activity, presence,
  profile, projects, ping). REST: `/api/health`, `/api/live` GET/POST, `/api/live/undo|redo`,
  `/api/live/activity`, `/api/profile`, `/api/projects[/:name]` (atomic write; DELETE → `projects/.trash/`),
  `/api/projects/:name/duplicate`, `/api/export-file`, `/api/render-offline` (mp4|still|depth|sheet), `/api/exports`.
- `mcp.mjs` — small relay Claude starts; restarts `mcp_server.mjs` when the code changes (keep it small: only it needs a Claude restart).
- `mcp_server.mjs` — MCP stdio server (official SDK; logs to stderr only). 40 tools (`studio_*`, strict shapes in `lib/mcp_shapes.mjs`) + resources
  `framezero://profile`, `framezero://project/live`. Reads live state, mutates via `lib/studio_ops.mjs`,
  POSTs back with `source:'mcp'`; the browser applies it within ~30 ms and shows a toast + activity entry.
- `app/` — `FrameZero.cs` (windowless starter exe) → `launch.mjs` (server up? outdated? connect Claude, open window), `install.mjs`.
- `lib/claude_connect.mjs` — adds/removes ONLY the `framezero` MCP entry (desktop config file with backup; Claude Code through its
  own CLI). `lib/app_window.mjs` — window/folder opening, `codeStamp()` (launcher replaces a server running old code).
- `public/easy_ui.js` — Simple / Pro, start screen, help, Claude panel, camera check wording. Expert controls carry `pro-only`.
- `lib/studio_ops.mjs` — pure, non-mutating project ops built on the browser's own engine modules
  (camfix, applyMove, setCuts/Optics/RigAndShake/TimeWarp/Notes/Markers, telemetry, stateSummary).
- `lib/picture_engine.mjs` — one warm hidden page for stills / depth / sheets / previews (closes after 4 idle minutes);
  `lib/model_import.mjs` — GLB / glTF / OBJ → `models/<name>.bin` (unit box, ≤ 20k triangles); `lib/chrome.mjs` — finding Chrome.
- `render.mjs` — headless Chrome flipbook: calls `window.FRAMEZERO_API.renderFrameDataURL` per frame,
  FFmpeg → 24 fps H.264 MP4, or a single PNG still.
- `studio.profile.json` — personal defaults, `savedMoves`, `promptRules.negativeLock`.
- `projects/*.json` — scenes (pure JSON). `exports/` — rendered output.
- `public/index.html`, `public/styles.css` — 3-viewport UI + timeline dock + Prompt Compiler modal.
- `public/presets.js` — `SENSORS`, `ASPECTS`, `BASIC_PALETTE`, `RIGS` (10), `CAMERA_MOVES` (12),
  `buildMoveKeyframes`, `createStarterScene` (alley_chase, product_comp, dialogue_two, minimal_void).
- `public/clocks.js` — time warps. `public/object_engine.js` — where / how turned / how visible every object is (pure, shared by all).
  `public/object_mesh.js` — its Three.js bodies. `public/fit_rig.js` — retimes camera keys until the rig limits hold.
- Movement: `public/profiles.js` (speed profiles), `public/moves.js` (a move = ONE gesture stored on its first key as `key.move`,
  compiled on the fly; keys in between are `through: true`), `public/actions.js` (`project.actions`: hold, catch, toss … solved
  into prop + hand motion), `public/body.js` (invisible reference points), `public/retime.js`, `public/framing.js` (framing in words, solver),
  `public/shot_check.js` (the camera check + fixes). `public/shot_tools.js` = the operations shared by the window AND the tools
  (project in → `{project, …}` out); `lib/shot_tools.mjs` / `lib/project_diff.mjs` only re-export.
- Window: `public/curve_panel.js` (speed graph), `inspector.js` (panel of the picked move / point / thing / action),
  `reference.js` (stills over the shot), `home.js` (start screen, new project, settings, templates), `map_view.js` (trails), `kits.js`.
- Local data next to the projects: `stills/`, `checkpoints/<project>/`, `templates/`, `.thumbs/`.
- `public/camera_engine.js` — 3-clock solver (`evaluateClocks`), `sensorGate`, segment-aware
  interpolation (`evaluateBase`: catmull / ease / robo_snap / linear / hold), tracking, FPV banking,
  non-destructive shake, `evaluateCameraAt`, `runPhysicsAudit`.
- `public/optical_post.js` — depth-mask & pill materials, `CinemaOpticalPipeline` (DOF + shutter MB).
- `public/prompt_compiler.js` — `compilePrompt(project, t, 'image'|'happywan'|'seedance', profile)`.
- `public/timeline.js` — canvas NLE timeline (tracks: shots, keys, optics, rig, speed, subjects, notes;
  markers on the ruler), context menus + mini forms (never alert/prompt/confirm).
- `public/app.js` — scene build, single-WebGL-context multi-canvas blitting, gizmos, plan view, live sync
  (snapshot diff per frame → debounced POST, one undo step per gesture), autosave, project drawer, Image
  Comp mode, onion skin, exporters, `window.FRAMEZERO_API` (`loadProject`, `getProject`, `renderFrameDataURL`,
  `renderDepthDataURL`, `renderSheetDataURL`, `getState`, `setTime`, `timeline`, `flushSync`, `save`)
  and `window.FRAMEZERO_DEBUG` (screen positions for tests).
- `tests/` — `harness.mjs`, `test_robust.mjs` (bad input, overwrite safety), `test_studio.mjs`, `test_mcp.mjs`, `qa_variations.mjs`, `run_all.mjs`.

## "Middle Gap" Hybrid Depth Doctrine
- Environment = View-Z **depth mask** (near white → far black), auto-normalized per shot
  (`far = max(distToAim * 2.8, 12)`), no shading, no textures.
- Hero subjects = limbless **muted basic-color capsules** (`BASIC_PALETTE`) + optional white facing dot
  (+Z local). No rigged humans, walk cycles, PBR, or lighting rigs — ever.
- Optics on top: thin-lens CoC DOF, multi-sample shutter motion blur (9–64 on export, adaptive to
  on-screen motion via `shutterSamplesFor`; 3 in live
  preview), real sensor gates, 12–200 mm.
- Composition overlays and HUD are drawn only on the 2D preview canvas — never in exports.

## Optics / Rendering Invariants (don't regress)
- **Linear pipeline:** everything inside `CinemaOpticalPipeline` is linear light in HalfFloat targets.
  The final blit is the ONLY linear→sRGB encode. Custom shaders output linear (depth shader converts its
  display grey with `fzSrgbToLinear`); `THREE.Color(hex)` uniforms are already linear.
- **Accumulation:** `renderer.autoClear` must be false while compositing sub-frames into `accumRT`
  (otherwise every pass wipes the accumulator → frames ~1/N brightness). Scene passes temporarily turn
  it back on so `scene.background` still clears (sketch / greybox looks).
- **Sensor gate:** FOV comes from `sensorGate(project)` — wide frames use full sensor width, tall frames
  full height (anamorphic: width × squeeze). DOF uses `st.gateHeight`. Prompts quote the same FOVs.
- **DOF:** CoC → blur *radius* (diameter/2); max blur = 2 % of frame height so preview, 2K and 4K
  match. Front samples only contribute if their own CoC reaches the pixel (no sharp-subject halos).
  Two layers: (1) everything that is not blurred foreground, (2) foreground (`nearness()` > 0) scattered over it with
  real partial coverage, so its edge is soft over a sharp subject too. `nearMaxRT` (max near CoC per tile) sets the
  layer-2 search radius. What is hidden behind a foreground edge is filled in from beside it (approximation).
- **Silhouette pixels:** MSAA edges mix colours but resolve to one depth. The DOF gather classifies taps by
  `frontRT` (3×3 nearest depth), never raw depth, or subject colour leaks into the blurred background.
- **Shutter never crosses a cut:** sub-frame times come from `shutterWindow()` (camera_engine.js), which slides the
  open interval inside the current shot. `/api/render-offline` trickles whitespace after 20 s (then always HTTP 200;
  check `ok`), because Node fetch drops responses that stay silent for ~5 min.
- **Exports never overwrite:** `exportName()` adds the time to stills; `/api/export-file` appends `_2`, `_3`… and returns the path.
- **Focus distances are view-space Z** (along lens axis), not ray length.
- **Blitting:** the GL canvas only grows; each view renders at viewport (0,0,w,h) bottom-left and is
  copied with source y = `glCanvas.height - h`. Offscreen exports resize the canvas and must read
  pixels (`consume`) before restoring the size.
- **Hard cuts never interpolate:** keys at `t ≥ cut` belong to the next shot; edits near a cut target
  the nearest key in the SAME shot (`nearestKeyInShot`).
- Pure Depth PNG = crisp depth (no DOF, no motion blur). WebM pre-renders all frames, then plays them
  back with frame-accurate timing.

## 3-Clock Engine
Playback time `t` (timeline) → `storyT` (objects; `storyScale`) and `camT` (camera keys; `camScale`)
via `timeWarps[{t0,t1,storyScale,camScale,blend}]`. Shot segments are chosen by playback `t`;
interpolation inside a shot uses `camT`. The camera clock re-syncs at every hard cut (a warp's camera lag
never leaks into later shots); story time carries across cuts.

## Per-shot rigs, tracking, move fitting, audit
- `rigRegions[{t0,t1,rig,shake?,fpvBank?,track?}]` override the global rig / shake / banking, and `track`
  (object id, or null = free aim) overrides `trackedSubject` inside the region (`rigAt`, `trackedIdAt`).
- `applyBuiltInMoveTo()` (camera_engine.js, used by UI AND MCP) builds a move against the subject's warped
  story clock, then searches mirrored / tighter variants and scales travel so speed, rotation and min
  distance fit the rig, the camera stays out of geometry and the subject keeps line of sight.
- `runPhysicsAudit` gates: per-rig rotation / speed / min distance, shot length (<0.7 s, <2.0 s), dialogue
  pace (>3.0 w/s in quotes), **camera inside geometry** (≥0.15 s) and **subject hidden behind X** (≥30 %).
  Robo-arm limits follow MRMC Bolt specs (pan 350°/s → 300°/s, 8 m/s).

## Camera paths, per-shot sets, reference matching (Dec 2026)
- Speed feels live in `public/profiles.js` PROFILE_PRESETS: robo_snap / hit_and_settle / whip hold still after the burst
  (`share` = part of the window that moves, `lead` = still before). A snap too fast for the rig first takes more of its window.
- A camera point without t bends the path: inside a move it becomes a through key; between two plain keys the two become one
  `path` move (`setKeyframes` in lib/studio_ops.mjs). More than 3 through points returns a note.
- `shots: [n]` on an object = it exists only in those shots; kept as visible keys marked `auto: 'shot'`, rebuilt by
  `syncShotSets` (presets.js) on every repair, cut change and time warp.
- With no tracked subject the audit measures `framedSubject` (solid thing nearest the frame centre, cars included) and names it
  per shot (`shots[].subject`). Checks added: subject_colour, limits_raised; short montage shots are a note, not a fault.
- `placeInFrame` / `checkFraming` (framing.js): an object by across + tall / wide %, and size-in-frame against numbers.
- `lib/camera_import.mjs`: per-frame camera CSV → thinned keys (studio_set_keyframes cameraData).
- MCP: writes reply short by default (`report: 'full'` for every detail); inputs are checked in `tool()` so an unknown field
  names the right one; studio_get_state / studio_preview take `project` (a saved version, live window untouched);
  studio_preview `compare` puts a pinned still next to the frame.

## Architectural Guardrails (non-negotiable)
- Pure vanilla HTML/CSS/JS + Three.js. No React/Next/Vite/Tailwind/bundlers/build steps.
- No Blender, no heavy 3D (rigged meshes, skeletal animation, PBR textures, complex lighting).
- State stays pure local JSON: `projects/*.json`, `studio.profile.json`. Keep `window.FRAMEZERO_API`
  backward compatible (render.mjs, tests and the MCP bridge depend on it). Servers bind to `127.0.0.1` only.
- Edit large files with uniqueness-checked replacements (a splice once silently deleted a block of app.js).
- Keep project JSON schema backward compatible; new fields must be optional with defaults.
- **Unknown fields are kept** (other apps store their own, e.g. `ref` on an object): repair, every op, the server and the window
  must pass them through. Locked by `tests/test_fields.mjs`; never loosen it. Name new fields so they cannot clash (no `ref`, no `prodstage`).
- Change take length only through `setDuration()` (keeps subject speed); read cuts through `activeCuts()` (cuts past a
  shortened take stay in the JSON). New keys store `keyRoll`, never `roll` (which includes automatic FPV banking).
- Audit speed / rotation come from `peakMotion()` (48 Hz); `evaluateClocks` caches its integrals per warp set.
- UI text is for non-experts: plain words, no 3D jargon in Simple; canvas text ≥ 10 px, layout must fit 1366 px (test_app checks).
- Style / shake / follow controls edit the rig region at the playhead when there is one, else the project.
- `animate()` redraws at 4 fps when idle; anything that changes the picture must go through `project`, `currentT` or `wake()`.
- MCP opens the window through `explorer.exe`, so Chrome does not inherit the Claude app's sandbox. Tests set `FRAMEZERO_NO_OPEN`.
- **Object motion:** never read `posStart` / `posEnd` directly for "where is it now"; use `evaluateObject()` / `evaluateObjectPos()`.
  Object keys are on the STORY clock, camera keys on the CAMERA clock, everything else (cues, cuts, notes, markers) on PLAYBACK.
  `pos` is the middle of the underside for every kind (only shapeless older cues use their centre, `anchorOf()`).
- **Loop:** `cameraKeys()` makes the last key equal the first; after changing keys or length call `syncLoopKeys()`.
- **No silent ok:** an MCP field that would do nothing must be an error naming it (strict zod shapes + per-kind checks in studio_ops).
- Effects: `renderStateAt(…, pass)` decides visibility per pass ('director' | 'final' | 'export'); lights are never exported.
- Depth: close-ups < 1 m and tabletop scenes use a 1/distance curve (`depthRange()` in app.js); farther shots must stay pixel-identical.
- **Never overwrite a saved project:** starters, new, import, rename and MCP save-as take their name from `/api/free-name`.
  Saves are queued (`saveQueue`). `safeName()` / `repairProject()` in presets.js are the only name and validation rules
  (shared by browser, server, render.mjs, MCP); `repairProject` must leave sound projects unchanged.
- The server rejects foreign `Origin` / `Host` headers. Escape user text (`escapeHtml`) before `innerHTML` / `toast`.

## Project JSON (core fields)
`name, fps, duration, aspect, look (hybrid|depth|greybox|sketch), sensor, shutterAngle, dofEnabled,
motionBlurPreview, autoFocus, autoNormalizeDepth, depthNear, depthFar, overlay, rig, shake{enabled,
intensity,frequency,breathing,walkBob,seed}, fpvBank, cuts[], timeWarps[], notes[{t0,t1,text}],
trackedSubject, objects[{id,name,kind(pill|box|pillar|cone|vehicle|cue|cylinder|sphere|plane|cove|mesh|light),color,size[w,h,d],posStart,
posEnd,rotY,facingDot,cueStart,cueEnd, keyframes?[{t,pos?,rot?(deg),scale?,visible?,opacity?,emission?,easing?}], shape?, sides?,
highlight?, renderIn?, light?, model?, anchor?}], keyframes[{t,pos,aim,lens,roll,aperture,focusDist|null,easing,snap?}],
sceneScale?('tabletop'), loop?, rigLimits?{maxSpeed,maxDegPerS,minDist}, slowMoIntent?[{t0,t1,factor,text}],
rigRegions[{t0,t1,rig,shake?,fpvBank?,track?}], markers[{t,label,color}]`
