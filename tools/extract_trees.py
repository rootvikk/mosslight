"""Extract transparent 2x tree sprites from assets/tree-type{1..4}.png.

Reads assets/tree-type{1..4}.png (flat cream-white paper background), removes
the background and enclosed branch/trunk gaps via flood fill, trims the thick
outer ink border so trees have subtle outlines that let the character stand out,
softens dark ink contrast slightly, resizes to consistent 2x sprite resolution
centered on the trunk base, composites a soft olive ground shadow, and writes
assets/tree-type{1..4}-sprite.png.

    python tools/extract_trees.py

Requires: pillow, numpy, scipy. Inputs: assets/tree-type{1..4}.png
Outputs: assets/tree-type{1..4}-sprite.png
"""

from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sprite_common import RAW_ASSETS, SHADOW_ALPHA, SHADOW_COLOR, SPRITES_DIR, soft_alpha  # noqa: E402

# Target 2x max art dimensions (pixels, before padding) and outer-outline trim per tree.
SPECS = {
    1: {"max_w": 240, "max_h": 288, "pad_bottom": 16, "min_gap": 12, "erode": 5},
    2: {"max_w": 224, "max_h": 264, "pad_bottom": 16, "min_gap": 12, "erode": 5},
    3: {"max_w": 250, "max_h": 312, "pad_bottom": 16, "min_gap": 12, "erode": 5},
    4: {"max_w": 280, "max_h": 310, "pad_bottom": 16, "min_gap": 12, "erode": 4},
}


def remove_paper_bg(rgb: np.ndarray, min_gap: int = 12) -> np.ndarray:
    """Remove flat cream paper background and enclosed branch/trunk gaps."""
    corners = np.concatenate(
        [
            rgb[:12, :12].reshape(-1, 3),
            rgb[:12, -12:].reshape(-1, 3),
            rgb[-12:, :12].reshape(-1, 3),
            rgb[-12:, -12:].reshape(-1, 3),
        ],
        axis=0,
    )
    paper = np.median(corners, axis=0)
    dist = np.linalg.norm(rgb - paper, axis=-1)
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]

    bg_cand = (dist < 34.0) & (lum > 195.0)
    lab, _ = ndimage.label(bg_cand, structure=np.ones((3, 3)))

    border_labels = set()
    border_labels.update(np.unique(lab[0, :]).tolist())
    border_labels.update(np.unique(lab[-1, :]).tolist())
    border_labels.update(np.unique(lab[:, 0]).tolist())
    border_labels.update(np.unique(lab[:, -1]).tolist())
    border_labels.discard(0)

    bg = np.isin(lab, list(border_labels))

    inner_cand = (dist < 26.0) & (lum > 224.0) & ~bg
    lab_in, n_in = ndimage.label(inner_cand, structure=np.ones((3, 3)))
    if n_in > 0:
        sizes_in = ndimage.sum(np.ones_like(lab_in), lab_in, range(1, n_in + 1))
        drop = [k + 1 for k, s in enumerate(sizes_in) if s >= min_gap]
        if drop:
            bg |= np.isin(lab_in, drop)

    fg = ~bg
    lab_fg, n_fg = ndimage.label(fg, structure=np.ones((3, 3)))
    if n_fg > 1:
        sizes = ndimage.sum(np.ones_like(lab_fg), lab_fg, range(1, n_fg + 1))
        max_sz = sizes.max()
        keep = [k + 1 for k, s in enumerate(sizes) if s >= max_sz * 0.015]
        fg = np.isin(lab_fg, keep)
    return fg


def extract(i: int) -> tuple[int, int]:
    raw_png = RAW_ASSETS / f"tree-type{i}.png"
    rgb = np.array(Image.open(raw_png).convert("RGB")).astype(np.float32)
    spec = SPECS[i]
    fg = remove_paper_bg(rgb, min_gap=spec["min_gap"])

    # Trim outer pixels of the thick ink outline so trees don't overpower the character
    if spec["erode"] > 0:
        fg = ndimage.binary_erosion(fg, iterations=spec["erode"])
    alpha = soft_alpha(fg)

    # Gently lift the darkest ink toward warm sepia so the character's outline stands out
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    ink_weight = np.clip((92.0 - lum) / 55.0, 0.0, 1.0)[..., None] * 0.22
    soft_sepia = np.array([82.0, 62.0, 36.0], dtype=np.float32)
    rgb = rgb * (1.0 - ink_weight) + soft_sepia * ink_weight

    # Extend interior foreground color 1px outward onto anti-aliased edge pixels
    fg_core = ndimage.binary_erosion(fg, iterations=1)
    if np.any(fg_core):
        ind = ndimage.distance_transform_edt(~fg_core, return_distances=False, return_indices=True)
        clean_rgb = rgb[ind[0], ind[1]]
    else:
        clean_rgb = rgb

    ys, xs = np.where(alpha > 0.05)
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1

    crop_rgb = np.clip(clean_rgb[y0:y1, x0:x1], 0, 255).astype(np.uint8)
    crop_a = np.clip(alpha[y0:y1, x0:x1] * 255, 0, 255).astype(np.uint8)
    pil_fg = Image.fromarray(np.dstack([crop_rgb, crop_a]), mode="RGBA")

    scale = min(spec["max_w"] / pil_fg.width, spec["max_h"] / pil_fg.height)
    tw = max(2, int(round(pil_fg.width * scale)))
    th = max(2, int(round(pil_fg.height * scale)))
    pil_fg = pil_fg.resize((tw, th), Image.LANCZOS)

    # Center horizontally on the trunk base so anchor (0.5, 1) plants at trunk center
    fg_arr = np.array(pil_fg)[..., 3]
    bot_slice = fg_arr[max(0, th - 16):th, :]
    _, bot_xs = np.where(bot_slice > 160)
    trunk_cx = int(round(float(np.median(bot_xs)))) if len(bot_xs) > 0 else tw // 2

    pad_x = 12
    pad_top = 8
    pad_bottom = spec["pad_bottom"]
    half_w = max(trunk_cx, tw - trunk_cx) + pad_x
    W = half_w * 2
    H = ((th + pad_top + pad_bottom + 1) // 2) * 2

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))

    shad = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(shad)
    rx = int(tw * 0.34)
    ry = max(10, int(pad_bottom * 0.9))
    cx = W // 2
    cy = H - pad_bottom
    d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=255)
    shad = shad.filter(ImageFilter.GaussianBlur(radius=6))
    shad_arr = np.array(shad, dtype=np.float32) / 255.0 * SHADOW_ALPHA
    fade_start = max(0, H - pad_bottom)
    if H - 1 > fade_start:
        ys_fade = np.arange(fade_start, H, dtype=np.float32)
        t = (ys_fade - fade_start) / float(H - 1 - fade_start)
        shad_arr[fade_start:H, :] *= 0.5 * (1.0 + np.cos(np.pi * t))[:, None]
    shad_rgba = np.zeros((H, W, 4), dtype=np.uint8)
    shad_rgba[..., 0] = SHADOW_COLOR[0]
    shad_rgba[..., 1] = SHADOW_COLOR[1]
    shad_rgba[..., 2] = SHADOW_COLOR[2]
    shad_rgba[..., 3] = np.clip(shad_arr * 255, 0, 255).astype(np.uint8)
    out = Image.alpha_composite(out, Image.fromarray(shad_rgba, mode="RGBA"))

    ox = half_w - trunk_cx
    oy = pad_top
    fg_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    fg_layer.paste(pil_fg, (ox, oy))
    out = Image.alpha_composite(out, fg_layer)

    out.save(SPRITES_DIR / f"tree-type{i}-sprite.png")
    return W // 2, H // 2


if __name__ == "__main__":
    for t in (1, 2, 3, 4):
        lw, lh = extract(t)
        print(f"tree-type{t}-sprite.png  {lw * 2}x{lh * 2}px (2x)  logical {lw}x{lh}")
