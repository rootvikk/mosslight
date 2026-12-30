---
name: mosslight-art-style
description: >-
  Use this skill whenever generating, regenerating, or extracting 2D prop and
  environment art assets (trees, bushes, rocks, logs, mushrooms, bridges,
  plants) for the Mosslight game so they match the exact line weight, low
  detail density, muted palette, and shading of the original reference assets.
---

# Mosslight Art Style & Asset Pipeline

All new 2D props in Mosslight must blend seamlessly with the original hand-drawn
assets (`tree-type1..3`, `bush1..4`, `plant1..5`, `stone1..2`). The single most
common failure mode when generating new assets is **over-detailing** (thin
sketchy outlines, hundreds of individual leaves, busy watercolor blotches,
fine cross-hatching, or gnarled roots), which makes new props stand out
against the simpler originals.

## 1. Reference Anchors

Always pass the relevant original files as visual style references when
invoking `image-generator`:

- **Trees / wood:** `assets/raw/tree-type1.png`, `assets/raw/tree-type2.png`, `assets/raw/tree-type3.png`
- **Bushes / foliage:** `assets/raw/bush1.png`, `assets/raw/bush2.png`, `assets/raw/bush3.png`, `assets/raw/bush4.png`
- **Stones / rocks:** `assets/raw/stone1.png`, `assets/raw/stone2.png`
- **Small plants:** `assets/raw/plant1.png`, `assets/raw/plant2.png`, `assets/raw/plant3.png`, `assets/raw/plant4.png`, `assets/raw/plant5.png`

## 2. Core Visual Rules (Non-Negotiable)

1. **Bold, chunky dark-brown ink outlines**
   - Use thick, smooth, slightly rounded dark-sepia/brown outlines (`#2D1F12`–`#382515`), matching `tree-type1..3` and `stone1..2`.
   - **Never** use thin, delicate fineliner or sketchy multi-stroke outlines.
2. **Low detail density & chunky silhouettes**
   - **Foliage:** Build canopies and bushes from a few large, soft, rounded or scalloped cloud-like lobes. Keep interiors almost completely clean—use only 2–4 minimal curved ink lines to separate major lobes. **No** individual leaf outlines, **no** spiky feathery tips, **no** busy watercolor speckles.
   - **Wood / trunks / logs / bridges:** Smooth, sturdy, simple shapes with only 3–5 simple vertical/longitudinal bark or plank lines. Compact, simple root toes (no sprawling gnarled roots).
   - **Stones:** Simple faceted or rounded boulder silhouettes with 1–3 clean facet crease lines and a few minimal short tick marks.
3. **Muted ink-and-wash palette & smooth gradients**
   - Smooth, soft color transitions rather than blotchy painterly texture.
   - **Foliage:** Warm yellow-olive green (`#A8C256`–`#99B64C`) at top highlights blending smoothly into darker mossy olive-green (`#5A7830`–`#496326`) underneath.
   - **Bark / wood:** Warm muted brown (`#8C5832`–`#754726`).
   - **Stone:** Warm muted grey-tan / beige-grey.
4. **Perspective & clean background**
   - Upright **3/4 top-down 2D game prop perspective**, centered with generous margin.
   - Plain, completely flat warm cream/off-white background (`#FAF6EA`) — **no** grass tile, **no** square border, **no** painted ground shadow (ground shadows are added during sprite extraction).

## 3. Prompt Template for `image-generator`

Use this structure when briefing `image-generator`:

```text
Generate <asset-name> (<subject description>) that matches the EXACT art style,
line weight, shading, and LOW detail level of these existing original assets:
- <absolute paths to 2-3 original assets in assets/>

CRITICAL STYLE & DETAIL RULES:
1. Bold, thick dark-brown ink outlines: Same chunky, smooth, slightly rounded
   dark-sepia/brown outline thickness as the references. NOT thin sketchy fineliner.
2. Low detail, chunky simplified shapes:
   - <Subject-specific simplification: e.g., large rounded lobes, minimal 3-5
     ink lines inside, smooth color gradient, NO tiny individual leaves, NO
     cross-hatching, NO busy watercolor blotches.>
3. Palette: <Muted Mosslight colors matching references>.
4. Composition & Background:
   - 3/4 top-down 2D game prop perspective, upright, centered, full prop visible
     with generous margin.
   - Plain, completely flat warm cream/off-white background (#FAF6EA) — NO grass
     patch, NO tile border, NO ground shadow.
```

## 4. Extraction & Integration Workflow

1. **Inspect visually first:** Read the generated image with `read_file` and compare it side-by-side with the original assets (`tree-type1..3`, `stone1..2`, etc.). Reject and regenerate if outlines are too thin or interior detail is too busy.
2. **Save raw PNG & extract sprite:**
   - Save the approved image to `assets/raw/<name>.png`.
   - Extract `assets/sprites/<name>-sprite.png` at 2× resolution with transparent background and soft olive ground shadow (using `tools/extract_region_props.py` or `tools/sprite_common.py`).
   - Inspect `assets/sprites/<name>-sprite.png` with `read_file` to verify clean edges and enclosed gaps (e.g., between branches or bridge rails).
3. **Update `src/sprites.ts` & verify build:**
   - Update the logical `w` and `h` (`pixel_w / 2`, `pixel_h / 2`) for both `flip: false` and `flip: true` entries in `IMPORTED_SPRITES` inside `src/sprites.ts`.
   - Run `npm run build` (`tsc --noEmit && vite build`) to confirm no TypeScript or bundling errors.
