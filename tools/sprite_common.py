"""Shared helpers for lifting painted props off their mossy tile crops.

Used by `extract_plants.py` and `extract_stones.py` (and mirrors the pipeline
in `extract_trees.py`): the silhouette matte gets an anti-aliased alpha ramp,
the art is Lanczos-upscaled 2x with edge colours extended outward so no halo
forms, and a soft olive ground shadow is composited underneath.
"""

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
RAW_ASSETS = ASSETS / "raw"
SPRITES_DIR = ASSETS / "sprites"
CHARACTERS_DIR = ASSETS / "characters"

SHADOW_COLOR = (78, 88, 28)  # dark olive, matches the shadows baked under the trees
SHADOW_ALPHA = 0.46


def load_crop(name):
    return np.array(Image.open(RAW_ASSETS / f"{name}.png").convert("RGB")).astype(np.float32)


def largest(mask):
    """Keep only the biggest 8-connected blob."""
    lab, _ = ndimage.label(mask, structure=np.ones((3, 3)))
    if lab.max() == 0:
        return mask
    sizes = ndimage.sum(np.ones_like(lab), lab, range(1, lab.max() + 1))
    return lab == (int(np.argmax(sizes)) + 1)


def fill_small_holes(mask, max_size):
    filled = ndimage.binary_fill_holes(mask)
    holes = filled & ~mask
    hl, hn = ndimage.label(holes)
    for k in range(1, hn + 1):
        hm = hl == k
        if hm.sum() <= max_size:
            mask |= hm
    return mask


def strip_green_in(mask, r, g, b, lum, zone, diff=4, min_lum=58):
    """Drop green-dominant paint (tile shadow wash) inside a known ground zone,
    keeping warm plant pixels and dark ink outlines."""
    green_wash = zone & (g > r + diff) & (lum > min_lum)
    return mask & ~green_wash


def soft_alpha(m):
    """Anti-aliased coverage from the binary matte (signed-distance ramp)."""
    d_in = ndimage.distance_transform_edt(m)
    d_out = ndimage.distance_transform_edt(~m)
    sd = np.where(m, d_in - 0.5, -(d_out - 0.5))
    a = np.clip(0.5 + sd * 0.95, 0, 1)
    a[a < 0.06] = 0
    return a


def upscale_rgb(rgb, mask, factor):
    """Lanczos-upscale the art, extending edge colour outward so no halo forms."""
    ind = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
    ext = rgb[ind[0], ind[1]]
    img = Image.fromarray(np.clip(ext, 0, 255).astype(np.uint8))
    big = img.resize((img.width * factor, img.height * factor), Image.LANCZOS)
    big = big.filter(ImageFilter.UnsharpMask(radius=1.1, percent=42, threshold=2))
    return np.array(big).astype(np.float32)


def shadow_layer(w, h, blobs, factor, top, left):
    """Soft lumpy olive puddle under a prop. `blobs` are (cx, cy, rx, ry, angle_deg)
    in crop pixels; returned layer is the logical (w, h) box at `factor`x."""
    ss = 4 * factor
    sw, sh = w * ss, h * ss
    canvas = Image.new("L", (sw, sh), 0)
    d = ImageDraw.Draw(canvas)
    for cx, cy, rx, ry, ang in blobs:
        pts = []
        for k in range(48):
            t = k / 48 * 2 * np.pi
            wob = 1 + 0.07 * np.sin(t * 3 + cx) + 0.045 * np.sin(t * 5 + cy)
            px, py = np.cos(t) * rx * wob, np.sin(t) * ry * wob
            a = np.deg2rad(ang)
            qx = cx + px * np.cos(a) - py * np.sin(a)
            qy = cy + px * np.sin(a) + py * np.cos(a)
            pts.append(((qx - left) * ss, (qy - top) * ss))
        d.polygon(pts, fill=255)
    canvas = canvas.filter(ImageFilter.GaussianBlur(ss * 0.45))
    canvas = canvas.resize((w * factor, h * factor), Image.LANCZOS)
    return canvas


def export_sprite(rgb, mask, out_name, base, blobs, pad_top=4, pad_side=7, pad_bottom=9,
                  factor=2, shadow_color=SHADOW_COLOR, shadow_alpha=SHADOW_ALPHA):
    """Crop the masked art into a symmetric sprite box around `base`, composite
    its ground shadow, and write assets/sprites/<out_name>. Returns (logical_w, logical_h)."""
    alpha = soft_alpha(mask)
    ys, xs = np.where(mask)
    x0, x1, y0 = xs.min(), xs.max(), ys.min()
    bx, by = base

    half_w = int(max(bx - x0 + 1, x1 - bx + 1) + pad_side)
    top = y0 - pad_top
    bottom = by + pad_bottom
    w = half_w * 2
    h = bottom - top
    left = bx - half_w

    h0, w0 = mask.shape
    rgb_big = upscale_rgb(rgb, mask, factor)
    alpha_big = np.array(
        Image.fromarray((alpha * 255).astype(np.uint8)).resize((w0 * factor, h0 * factor), Image.LANCZOS)
    ).astype(np.float32) / 255.0

    W, H = w * factor, h * factor
    lx0, ly0 = left * factor, top * factor
    cut_rgb = np.zeros((H, W, 3), np.float32)
    cut_a = np.zeros((H, W), np.float32)
    sx0, sy0 = max(0, lx0), max(0, ly0)
    sx1, sy1 = min(W + lx0, w0 * factor), min(H + ly0, h0 * factor)
    dx0, dy0 = sx0 - lx0, sy0 - ly0
    cut_rgb[dy0:dy0 + (sy1 - sy0), dx0:dx0 + (sx1 - sx0)] = rgb_big[sy0:sy1, sx0:sx1]
    cut_a[dy0:dy0 + (sy1 - sy0), dx0:dx0 + (sx1 - sx0)] = alpha_big[sy0:sy1, sx0:sx1]

    art = Image.fromarray(
        np.dstack([np.clip(cut_rgb, 0, 255).astype(np.uint8), (cut_a * 255).astype(np.uint8)]),
        "RGBA",
    )

    sh = shadow_layer(w, h, blobs, factor, top, left)
    sh_col = Image.new("RGBA", (W, H), shadow_color + (0,))
    sh_col.putalpha(sh.point(lambda v: int(v * shadow_alpha)))
    out = Image.alpha_composite(sh_col, art)
    out.save(SPRITES_DIR / out_name)
    return w, h
