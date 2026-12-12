# FrameZero Studio — Overnight Engineering Log

Grading scale /10. Anything < 9.0 is carried into the next cycle as a must-fix.
Categories: **Stability** (zero errors, save/load integrity), **Timeline/NLE**, **Director UX**,
**MCP live sync**, **Optics & render quality**, **Camera physics & blocking intelligence**.

---

## Cycle 1 — ~03:55 → 04:23 IST · commits `e9197fb`, `c29378a`

**Built**
- Three.js r170 vendored to `public/vendor/three/` (100 % offline; test asserts no CDN request).
- `serve.mjs` rewrite: authoritative live project, server-side undo/redo (coalesced per gesture),
  SSE `/api/live/events`, atomic saves, delete → `projects/.trash/`, duplicate, health, `FRAMEZERO_DATA_DIR`.
- `mcp.mjs` (official SDK, stdio): 23 tools + 2 resources, sharing engine code via `lib/studio_ops.mjs`.
- Canvas NLE timeline (`public/timeline.js`): 7 tracks, zoom/scroll, snap, marquee, drag-retime,
  cut drag/merge, warp/rig/note/cue blocks with edge resize, context menus, value forms, copy/paste.
- App: MCP LIVE badge + activity log + toasts, autosave + dirty state, project drawer, Image Comp mode,
  HUD dynamics chips, plan-view pan/zoom/drag, director click-select, `.` frame selection, J/K/L shuttle.
- `tests/test_studio.mjs` (33 checks) + `tests/test_mcp.mjs` (29 checks, real stdio, live browser).

**Bugs found & fixed**
- Alley starter crane shot violated its own rig (44°/s, 1.5 m) → re-blocked; one-sided velocity at cuts.
- Dialogue starter: global tracking of A overrode the reverse shot on B.
- Camera clock lag from a warp leaked into later shots → camera clock re-syncs at each hard cut.
- Timeline mini-forms silently refused Apply on HTML5 `step` mismatch (t = 3.95 s) → `noValidate`.
- Overlapping key hit-targets at cuts picked the wrong key → nearest-centre wins.
- Projects button wrapping; plan view fitted before the canvas had a size.

| Stability | Timeline | Director UX | MCP | Optics | Physics |
|---|---|---|---|---|---|
| 9.2 | 8.6 | 8.4 | 9.4 | 9.0 | 8.2 |

Carried: HUD chip/hint collision at ≤1366 px, faint undo/redo, rig label bleed-through, variation QA.

---

## Cycle 2 — 04:23 → ~04:45 IST

**Stress variations A–E** (`tests/qa_variations.mjs`, blocked entirely through the real MCP server)
→ `qa_screenshots/cycle_2/var_*` (still, depth, 12-panel sheet, MP4 clip, UI screenshot, prompt).

**Bugs the variations exposed (all fixed)**
1. **Per-shot tracking was impossible**: applying a move to shot 2 rewrote the *global* tracked subject,
   so shot 1's bullet-time orbit aimed at the wrong pill (C sheet). → rig regions now carry `track`
   (`trackedIdAt()` in the engine; timeline rig menu: "Track: …"; HUD/telemetry/audit use it).
2. **Built-in moves broke their own rig limits** on 2.5–6 s shots (e.g. orbit 74°/s on a 35°/s gimbal).
   → new shared `applyBuiltInMoveTo()` (UI + MCP use the same code) fits each move to its rig.
3. **Bullet-time orbit centred on where the subject *would* be without the freeze** → keys are rebuilt
   after the warp exists, so the orbit stays locked on the frozen subject.
4. **Moves clipped through walls / lost the subject behind props** (E sheet: inside a building,
   Pursuer filling frame). → two new audit gates: *camera inside geometry* and *subject hidden
   behind X*; the move fitter searches mirrored / tighter variants and keeps the cleanest.
5. **The flagship alley starter's bullet-time shot hid the hero behind the parked car's roof for 42 %
   of the shot** (verified visually) → car moved to the alley mouth (foreground pass in shot 1).
6. Robo-arm limit was 160°/s; MRMC's Bolt spec lists pan 350°/s and 7–12 m/s camera speed →
   300°/s / 8 m/s (documented in `presets.js`).
7. **Refactor accident caught**: a text-splice removed a block of `app.js`; restored from git and
   re-applied with uniqueness-checked edits (renders failed loudly — the suite did its job).
- UI polish: HUD hints moved bottom-right & hidden below 1500 px, legible undo/redo, opaque rig
  regions with clipped labels (+ shake %, tracked subject), "playhead in X region" note by the rig select.

**Variation results**
| Var | Brief | Audit | Notes |
|---|---|---|---|
| A | FPV dive + barrel roll, 180° | PASS | Rotational blur streaks correct, pillars thread cleanly |
| B | Bolt whip 18 → 85 mm f/1.4 | PASS | 0.9 s robo-snap whip, dead stop, background melts at f/1.4 |
| C | Bullet time + vertigo, 2 pills + cue | PASS | Orbit locked on Hero; shot 2 tracks Rival per-shot |
| D | 4:5 product f/1.6 rack | PASS | Bottle sharp → product sharp, clean focus transition |
| E | 45 s HappyWan, 7 shots | 1 note | Auto-fitted every move; FPV grazes a wall 0.2 s (flagged) |

| Stability | Timeline | Director UX | MCP | Optics | Physics |
|---|---|---|---|---|---|
| 9.3 | 8.8 | 8.8 | 9.5 | 9.1 | 9.2 |

Carried into cycle 3: Timeline < 9 (want bookmarks/markers, onion-skin ghosting, speed-curve
readability), Director UX < 9 (Image Comp polish, 768p density), E shot-5 FPV graze.
