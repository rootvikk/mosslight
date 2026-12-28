# Mosslight — Lively Environment Plan

> [!IMPORTANT]
> **Session Continuity Rule:** This file is the living guide and memory for making the **Mosslight** environment more lively. **After every implementation or change, update this file** (check off completed items, note modified files/symbols, and log what happened in the [Implementation Log](#implementation-log)) so future sessions never start from scratch.

---

## Current Baseline (Observed)
- **Engine:** PixiJS v8 (`^8.10.2`) + TypeScript + Vite (`src/main.ts`).
- **Terrain:** Baked static terrain texture (`src/terrain.ts` -> `groundSprite`).
- **Props (`src/types.ts`, `src/sprites.ts`, `src/main.ts`):** `tree`, `bush`, `plant`, `stone`, `pebble`, `reed`, `lily`, `flower`, `stump`. Currently `updateProps(t)` applies independent sine-wave `rotation` via `SWAY[p.type]` and slight `y` bobbing for `lily`.
- **River (`src/main.ts`, `src/world.ts`):** `drawWaterLayer(t)` renders animated sparkles (`arc`, `double`, `curl`, `glint`), expanding surface `ripples`, and floating `flotsam` (petals and leaves) along `world.river` (`riverPoint`).
- **Atmosphere (`src/main.ts`, `src/postprocess.ts`):** `drawMotes(t)` draws 520 drifting `#fdf8e6` dust/pollen circles; `PostProcessFilter` applies paper grain overlay and static vignette.

---

## The 4-Point Plan

### 1. Coherent Wind & Gust Waves (Trees, Bushes, Reeds, Plants)
- [x] **Traveling gust field:** Replace independent per-prop sine phases in `updateProps(t)` (`src/main.ts`) with a shared 2D wind wave `gust(x, y, t)` plus small per-prop variation so breezes visibly sweep across the meadow.
- [x] **Skew / vertex-bend sway:** Use `sprite.skew.x` (or a lightweight vertex/fragment wind shader scaling displacement by `1.0 - vTextureCoord.y`) so trunks/roots stay planted while canopies bend.
- [x] **Airborne leaves & wind ribbons:** Spawn occasional detached leaves/petals drifting over land during gusts, plus subtle fading curved wind streaks.

### 2. Living Water & Shoreline Interaction (River)
- [x] **Shoreline lapping:** Use `world.river.left`, `world.river.right`, and `world.river.edge` (`src/types.ts`) in `drawWaterLayer(t)` to draw subtle pulsing/sliding foam and highlight strokes along the riverbanks.
- [x] **Wakes around river props:** Spawn small V-shaped wakes or trailing ripples downstream of `lily`, `reed`, and river `stone` props.
- [x] **Subsurface life:** Render soft, dark fish silhouettes swimming along `riverPoint(...)` beneath the water sparkles layer.

### 3. Ambient Wildlife (Micro-Life)
- [x] **Butterflies & moths:** Small wing-flapping shapes fluttering along curved paths between `flower` and `bush` props, occasionally pausing on flowers.
- [x] **Dragonflies over the river:** Fast, darting shapes skimming along `world.river` and hovering near `lily` pads.
- [x] **Birds & ground shadows:** Occasional birds gliding across the viewport with a soft offset shadow on the ground below.

### 4. Dynamic Light & Atmosphere
- [x] **Drifting cloud shadows:** Add a large, low-opacity (`~0.08–0.14` alpha, `multiply` blend) soft noise/blob layer scrolling slowly over `worldContainer` so areas subtly cool/darken and warm back up.
- [x] **Warm/cool mote variation:** Upgrade a subset of `motes` near bushes and trees into softly pulsing pollen/firefly motes with additive glow.

---

## Implementation Log
* _2026-12-18:_ Expanded `FOLIAGE_REACT` in `src/main.ts` to include `flower`, `reed`, and `mushroom` props (with minimum effective radii and continuous leaf shedding while moving through foliage), and increased rustle leaf/petal burst counts and cap in `WindSystem.spawnRustle` (`src/wind.ts`).
* _2026-12-18:_ Removed Point 5 (Subtle Interactivity & Audio) from the plan and codebase per request, keeping Points 1–4 active. Deleted `src/audio.ts` and reverted hover/click/audio changes in `src/input.ts`, `src/camera.ts`, and `src/main.ts`. Verified with `npm run build` (`tsc --noEmit && vite build`).
* _2026-12-18:_ Implemented Point 4 (Dynamic Light & Atmosphere). Created `src/atmosphere.ts` (`createCloudShadowLayer` using a seamless tileable `TilingSprite` with `multiply` blend mode, and `MoteSystem` upgrading near-foliage motes into additive-glowing pollen and firefly motes) and wired it into `src/main.ts`.
* _2026-12-18:_ Refined spatial scattering in `src/wildlife.ts` so butterflies/moths use a 4×4 stratified grid (16 total, calmer perch pauses) with soft home-territory anchoring (`homeX`, `homeY`), dragonflies (10 total) are evenly distributed along `world.river` (`homeIdx` ± 14 indices and local `lily` pads), and birds (max 2, 6.5–13s interval) enter from all 4 viewport edges at varied angles. Verified with `npm run build`.
* _2026-12-18:_ Implemented Point 3 (Ambient Wildlife / Micro-Life). Created `src/wildlife.ts` (`WildlifeSystem` with butterflies/moths fluttering along curved Bezier paths between `flower` and `bush` props with flower perching, dragonflies darting along `world.river` and hovering near `lily` pads, and occasional gliding birds with offset ground shadows). Integrated `wildlifeShadowGraphics` (below `propsContainer`) and `wildlifeGraphics` (above `propsContainer`) into `src/main.ts`. Verified with `npm run build` (`tsc --noEmit && vite build`).
* _2026-12-18:_ Implemented Point 2 (Living Water & Shoreline Interaction). Created `src/water.ts` (`WaterLife` with `drawFish`, `drawShoreline`, `drawWakes`) and integrated it into `drawWaterLayer(t)` in `src/main.ts` so subsurface fish silhouettes render beneath water sparkles, alongside pulsing/sliding bank foam and downstream V-wakes/trailing ripples for `lily`, `reed`, and river-edge `stone` props. Verified with `npm run build` (`tsc --noEmit && vite build`).
* _2026-12-18:_ Implemented Point 1 (Coherent Wind & Gust Waves). Created `src/wind.ts` (`sampleGust`, `WindSystem`) for the 2D traveling gust field, airborne leaves/petals, and fading curved wind ribbons. Updated `updateProps(t)` and the main ticker loop in `src/main.ts` to drive `sprite.skew.x` (with `anchor.y = 1` keeping trunks/roots planted) and render `windGraphics`. Verified with `npm run build` (`tsc --noEmit && vite build`).
* _2026-12-18:_ Created `lively-env-plan.md` from initial codebase review (`src/main.ts`, `src/types.ts`, `src/postprocess.ts`, `src/sprites.ts`). No code changes made yet.
