# Mosslight

A browser-playable top-down meadow exploration game built in TypeScript and PixiJS v8 to match `ref-game-art.jpg`: muted ink-and-wash palette, loose ink outlines, paper grain, hand-drawn shapes, a wandering Meadow Bunny character, a dynamic day/night cycle, and layered Web Audio ambience.

## Run it

```bash
npm install
npm run dev
```

Or type-check, build, and preview the production bundle:

```bash
npm run typecheck
npm run build
npm run preview
```

(Opening `index.html` straight from disk will not work — the app uses TypeScript and ES modules bundled by Vite.)

## Controls

### Main menu

| Input | Action |
| --- | --- |
| `ArrowLeft` / `ArrowRight` or arrow buttons | cycle avatar |
| `Enter` or Start button | enter the meadow |

### In-game

| Input | Action |
| --- | --- |
| `W A S D` / `Arrow` keys | move character (camera follows) |
| `Space` | playful hop (petals/spores near foliage, ripples by water) |
| `E` | wave emote (greets nearby butterflies, birds, flowers & river fish) |
| `C` | sit / stand toggle (zooms to 1.8× in floaty chill mode) |
| `T` | advance time-of-day phase (`morning` → `afternoon` → `evening` → `night`) |
| `P` | pause / resume day-night cycle |
| click / tap | drop ripples on water, rustle bushes/trees, or greet the bunny |
| drag | pan camera offset (re-centers when walking) |
| scroll | zoom toward cursor (1.5×–1.8×) |

## How it's put together

| File | Role |
| --- | --- |
| `src/main.ts` | PixiJS v8 boot, scene graph, ticker loop, prop bend/squash/rustle physics, audio/HUD/menu wiring |
| `src/world.ts` | 6600×6600 world (`buildWorld(1337)`), macro-biomes (`meadow`, `marsh`, `woods`, `scrubland`), stream spline, dirt paths, footbridge, prop scattering, `isWalkable` collision |
| `src/terrain.ts` | `TerrainLayer` — lazily bakes 1024×1024 ground chunks (grass washes, dirt paths, Wytchwood-inspired inked water, bank overhang, ground marks) |
| `src/character.ts` | `Character` controller: 15 directional/emote frames, axis-separated collision, step cadence, wave/sit emotes |
| `src/menu.ts` | Fullscreen `MainMenu` overlay with avatar carousel and rotating play-button labels |
| `src/hud.ts` | `TimeCapsuleHud` top-center pill showing active time phase and remaining phase progress |
| `src/timecycle.ts` | `TimeCycle` (300s full day across `morning`, `afternoon`, `evening`, `night`) and lighting/color-grade keyframes |
| `src/audio.ts` | `AudioManager` — Web Audio music, time-of-day & river-distance ambience, foliage rustles, emotes, grass/wood footsteps |
| `src/sprites.ts` | pre-renders procedural props × 5 tint variants at 2×; loads imported tree, bush, plant, stone, log, mushroom, and bridge sprites |
| `src/spatial.ts` | `SpatialGrid<T>` 2D spatial hash for fast viewport culling and proximity queries |
| `src/wind.ts` | shared 2D traveling gust field (`sampleGust`), airborne leaves/petals, rustle bursts, fading curved wind ribbons |
| `src/water.ts` | subsurface fish silhouettes, pulsing/sliding shoreline foam, downstream V-wakes around river props |
| `src/wildlife.ts` | butterflies & moths fluttering between flowers/bushes, dragonflies skimming the river, gliding birds with ground shadows |
| `src/atmosphere.ts` | seamless `multiply`-blended drifting cloud shadows, player night glow, dust/pollen motes, and animated firefly sprites |
| `src/postprocess.ts` | WebGL screen-space filter for paper-grain overlay, time-of-day color grading, and soft vignette |
| `src/brush.ts` | hand-drawn primitives: jittered blobs, smooth closed curves, blades, tufts, grain tile |
| `src/camera.ts` | smoothed follow/pan/zoom, world-bounds clamping |
| `src/input.ts` | pointer drag, wheel, keyboard state |
| `src/rng.ts` | seeded RNG + value/simplex noise / fbm |
| `src/palette.ts` | the colour set, sampled by eye from the reference |
| `src/types.ts` | shared TypeScript interfaces for world, river, bridges, paths, props, sparkles, flotsam, ripples, and motes |
| `src/style.css` | styles for the canvas, main menu overlay, and time-capsule HUD |
| `tools/extract_trees.py` | lifts `assets/raw/tree-type{1,2,3}.png` into transparent 2× sprites in `assets/sprites/` |
| `tools/extract_bushes.py` | lifts `assets/raw/bush{1..4}.png` into transparent 2× sprites in `assets/sprites/` |
| `tools/extract_plants.py` | lifts `assets/raw/plant{1..5}.png` into transparent 2× sprites in `assets/sprites/` |
| `tools/extract_stones.py` | lifts `assets/raw/stone{1,2}.png` into transparent 2× sprites in `assets/sprites/` |
| `tools/extract_region_props.py` | extracts `bridge`, `tree-type4`, `stone3`, and `mushroom1` into transparent 2× sprites in `assets/sprites/` |
| `tools/extract_character.py` | slices `assets/characters/main-character/character-sheet.png` into aligned 140×220 (2×) frames in `assets/characters/main-character/frames/` |
| `tools/sprite_common.py` | shared matte / 2× upscale / ground-shadow pipeline used by the prop extractors |

Everything is deterministic from a seed: `buildWorld(1337)` in `src/main.ts`.

### Imported props vs. procedural props

`ref-game-art.jpg` and `ref2.jpg` are reference images, not assets. Reeds, lily pads, pebbles, flowers and stumps are drawn procedurally in that style, while trees, bushes, meadow plants, stones, mushrooms, the footbridge, fireflies, and character frames are loaded from PNG assets:

- **Trees (`sprites.tree`, 4 × 2 mirrored):** `tree-type1`..`tree-type4`
- **Bushes (`sprites.bush`, 4 × 2 mirrored):** `bush1`..`bush4`
- **Plants (`sprites.plant`, 5 × 2 mirrored):** `plant1`..`plant5`
- **Stones (`sprites.stone`, 3 × 2 mirrored):** `stone1`..`stone3`
- **Mushrooms (`sprites.mushroom`, 1 × 2 mirrored):** `mushroom1`
- **Bridge (`sprites.bridge`, 1):** `bridge`
- **Character (`assets/characters/main-character/frames/*.png`):** 15 directional idle/walk/wave/sit frames
- **Fireflies (`assets/sprites/fireflies.png`):** animated sprite frames for night ambience

Each prop extractor keys out the backdrop around the source art, upscales to 2×, adds a soft olive ground shadow (except `bridge`), and anchors each sprite at its base. Re-run after editing a source asset:

```bash
python tools/extract_trees.py         # needs pillow, numpy, scipy
python tools/extract_bushes.py        # needs pillow, numpy, scipy
python tools/extract_plants.py        # needs pillow, numpy, scipy
python tools/extract_stones.py        # needs pillow, numpy, scipy
python tools/extract_region_props.py  # needs pillow, numpy, scipy
python tools/extract_character.py     # needs pillow, numpy
```

`buildSprites()` in `src/sprites.ts` is async because it waits for those PNGs; `src/main.ts` indexes every prop list with `variant % list.length`, so imported and procedural props share the same draw path.

### Water treatment

The stream follows the Wytchwood direction picked from `water-style-options/index.html`, muted to blend with the olive meadow: a muted sea-green base with painted depth washes and darker slow-current pools, a pale shallow ribbon that hugs the shore (broken up by soft inner shallows), sparse olive weed patches, and hand-inked pale ripple linework placed directly along the river ribbon (`left`/`right` bank interpolation in `src/terrain.ts`) — flowing current lines, short wave arcs, spiral curls, open caustic cells and small caustic cell chains. The bank is finished with an olive wash shadow and a thin ink waterline.

At runtime `src/main.ts` and `src/water.ts` add the motion: subsurface fish silhouettes, pulsing/sliding shoreline foam, downstream V-wakes around river props, "boil" sparkles (arcs, curls, double arcs, glints), and floating leaves/petals sampled by `sampleSparkles` / `sampleFlotsam` in `src/world.ts`. Both are stored in *river space* — an index along the centreline plus a fraction across the ribbon — and `riverPoint()` interpolates them each frame, so they advance downstream with the current instead of pulsing in place. Occasional ink ring ripples expand and fade at random spots, and every mark is culled to the camera and kept clear of the banks by a local-width margin check.

### Layout of a frame

```
worldRoot (PostProcessFilter: paper-grain overlay, time-of-day color grade, vignette)
  └── worldContainer
        ├── terrain.container (1024×1024 TerrainLayer chunks)
        ├── waterGraphics (subsurface fish, shoreline lapping, prop wakes, shimmer, ripples, flotsam)
        ├── wildlifeShadowGraphics (gliding bird ground shadows)
        ├── playerGlow.sprite (soft night lantern/aura under character)
        ├── propsContainer (depth-sorted by base y: props with wind skew + character reaction, and character)
        ├── cloudShadows (drifting multiply-blended cloud shadow TilingSprite)
        ├── motesGraphics (drifting dust/pollen motes)
        ├── windGraphics (airborne leaves/petals + fading wind ribbons)
        └── wildlifeGraphics (butterflies/moths, dragonflies, gliding birds)

nightGlowContainer (above PostProcessFilter so night glow & fireflies stay luminous)
  ├── moteGlowContainer
  └── fireflySpriteContainer

DOM overlays
  ├── TimeCapsuleHud (top-center phase & progress pill)
  └── MainMenu (fullscreen start & avatar selection overlay)
```

Props are indexed in `SpatialGrid` and culled to the camera bounds each frame, so per-frame work stays focused on visible sprites and culled vector/particle passes.

## Tuning the look

- **Palette** — `src/palette.ts`. Lower saturation / raise value for a washier feel; the scene sits around `#c6d183` grass and `#98c6b8` water (`deep #79ab9d`, `light #d8eee6`, `glint #eef8f3`, `weed #6f8f63`).
- **Day/night cycle** — `TimeCycle` in `src/main.ts` (`dayDuration: 300`, `startPhase: 'morning'`) and `KEYFRAMES` in `src/timecycle.ts`.
- **Water ripple density / ink weight** — the loop counts and `alpha` / `lineWidth` ranges in `paintWater` (`src/terrain.ts`), plus the `sampleSparkles` / `sampleFlotsam` counts in `src/main.ts`.
- **How fast the water moves** — the `flow` ranges in `sampleSparkles` / `sampleFlotsam` (`src/world.ts`), and the ripple cadence / cap in `updateRipples` (`src/main.ts`).
- **Imported prop size** — sprite `w`/`h` in `IMPORTED_SPRITES` (`src/sprites.ts`) and the prop scale ranges in `scatterProps` (`src/world.ts`).
- **How wild the shoreline is** — the `wobble()` amplitudes in `buildRiver` (`src/world.ts`).
- **Prop density** — the loop counts in `scatterProps` (`src/world.ts`).
- **Grain strength** — `uGrainAlpha` in `PostProcessFilter` (`src/postprocess.ts`).
