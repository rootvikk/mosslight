"""Extract the transparent 2x lantern stand sprite from assets/lantern.png.

Reads assets/lantern.png (flat cream-white paper background), removes the
paper background, faint outer lantern halo, faint ground wash, and enclosed
hook/brace gaps via ink-bounded flood fill, centers horizontally on the stone
plinth base, composites a soft olive ground shadow, and writes
assets/lantern-sprite.png. Also prints the logical glass center offset.

    python tools/extract_lantern.py
"""

from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sprite_common import RAW_ASSETS, SHADOW_ALPHA, SHADOW_COLOR, SPRITES_DIR, soft_alpha  # noqa: E402

TARGET_MAX_W = 156
TARGET_MAX_H = 200
PAD_X = 12
PAD_TOP = 8
PAD_BOTTOM = 14


def extract_lantern() -> tuple[int, int, float, float]:
    raw_png = RAW_ASSETS / "lantern.png"
    rgb = np.array(Image.open(raw_png).convert("RGB")).astype(np.float32)
    r, g, _ = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = 0.299 * r + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]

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

    # Ink outline completely encloses the post, brace, hook, lantern, and stone plinth,
    # allowing clean removal of both paper background and faint outer glow/wash.
    yy, xx = np.mgrid[0:rgb.shape[0], 0:rgb.shape[1]]
    b = rgb[..., 2]
    barrier = (lum <= 144.0) | ((yy >= 820) & (g > b + 45.0) & (lum < 178.0))
    lab, _ = ndimage.label(~barrier, structure=np.ones((3, 3)))
    border_labels = (
        set(np.unique(lab[0, :]).tolist())
        | set(np.unique(lab[-1, :]).tolist())
        | set(np.unique(lab[:, 0]).tolist())
        | set(np.unique(lab[:, -1]).tolist())
    )
    border_labels.discard(0)
    fg = ~np.isin(lab, list(border_labels))

    # Clean outer green wash protrusions around the stone plinth while keeping front grass tufts intact.
    bot_y = 755
    bot_fg = fg[bot_y:, :]
    opened = ndimage.binary_opening(bot_fg, structure=np.ones((21, 21)))
    keep_bot = bot_fg & ndimage.binary_dilation(opened, structure=np.ones((9, 9)))
    xx_bot = xx[bot_y:, :]
    right_wash = (xx_bot >= 565) & (g[bot_y:, :] > r[bot_y:, :] + 4) & (lum[bot_y:, :] > 152.0)
    fg[bot_y:, :] = ndimage.binary_fill_holes(keep_bot & ~right_wash)

    # Remove enclosed paper gaps (between post/brace/hook and inside the hanging ring)
    # without touching warm amber lantern glass highlights.
    inner_cand = (dist < 14.0) & (lum > 224.0) & fg
    lab_in, n_in = ndimage.label(inner_cand, structure=np.ones((3, 3)))
    if n_in > 0:
        sizes_in = ndimage.sum(np.ones_like(lab_in), lab_in, range(1, n_in + 1))
        drop = [k + 1 for k, s in enumerate(sizes_in) if s >= 50]
        if drop:
            fg &= ~np.isin(lab_in, drop)

    lab_fg, n_fg = ndimage.label(fg, structure=np.ones((3, 3)))
    if n_fg > 1:
        sizes = ndimage.sum(np.ones_like(lab_fg), lab_fg, range(1, n_fg + 1))
        max_sz = sizes.max()
        keep = [k + 1 for k, s in enumerate(sizes) if s >= max_sz * 0.02]
        fg = np.isin(lab_fg, keep)

    # Locate glowing lantern glass center in raw coordinates
    glass_cand = fg & (yy >= 450) & (yy <= 580) & (xx >= 600) & (xx <= 720) & (lum > 185.0)
    gy_raw, gx_raw = np.where(glass_cand)
    glass_rx, glass_ry = float(np.mean(gx_raw)), float(np.mean(gy_raw))

    alpha = soft_alpha(fg)
    ind = ndimage.distance_transform_edt(~fg, return_distances=False, return_indices=True)
    clean_rgb = np.where(fg[..., None], rgb, rgb[ind[0], ind[1]])

    ys, xs = np.where(alpha > 0.05)
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    crop_rgba = np.dstack(
        [
            np.clip(clean_rgb[y0:y1, x0:x1], 0, 255).astype(np.uint8),
            np.clip(alpha[y0:y1, x0:x1] * 255, 0, 255).astype(np.uint8),
        ]
    )
    crop = Image.fromarray(crop_rgba, mode="RGBA")

    scale = min(TARGET_MAX_W / crop.width, TARGET_MAX_H / crop.height)
    tw = max(2, int(round(crop.width * scale)))
    th = max(2, int(round(crop.height * scale)))
    pil_fg = crop.resize((tw, th), Image.LANCZOS)

    # Center horizontally on the stone plinth base so anchor (0.5, 1) plants squarely
    fg_arr = np.array(pil_fg)[..., 3]
    bot_slice = fg_arr[max(0, th - 26) : th - 6, :]
    _, bot_xs = np.where(bot_slice > 160)
    base_cx = int(round(float(np.median(bot_xs)))) if len(bot_xs) > 0 else tw // 2

    half_w = max(base_cx, tw - base_cx) + PAD_X
    W = half_w * 2
    H = ((th + PAD_TOP + PAD_BOTTOM + 1) // 2) * 2

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))

    shad = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(shad)
    rx = 42
    ry = 11
    cx = W // 2
    cy = H - PAD_BOTTOM - 3
    d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=255)
    shad = shad.filter(ImageFilter.GaussianBlur(radius=5))
    shad_arr = np.array(shad, dtype=np.float32) / 255.0 * SHADOW_ALPHA
    fade_start = max(0, H - PAD_BOTTOM)
    if H - 1 > fade_start:
        ys_fade = np.arange(fade_start, H, dtype=np.float32)
        t = (ys_fade - fade_start) / float(H - 1 - fade_start)
        shad_arr[fade_start:H, :] *= 0.5 * (1.0 + np.cos(np.pi * t))[:, None]
    shad_rgba = np.zeros((H, W, 4), dtype=np.uint8)
    shad_rgba[..., 0], shad_rgba[..., 1], shad_rgba[..., 2] = SHADOW_COLOR
    shad_rgba[..., 3] = np.clip(shad_arr * 255, 0, 255).astype(np.uint8)
    out = Image.alpha_composite(out, Image.fromarray(shad_rgba, mode="RGBA"))

    ox = half_w - base_cx
    oy = PAD_TOP
    fg_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    fg_layer.paste(pil_fg, (ox, oy))
    out = Image.alpha_composite(out, fg_layer)

    out.save(SPRITES_DIR / "lantern-sprite.png")

    glass_px = ox + (glass_rx - x0) * scale
    glass_py = oy + (glass_ry - y0) * scale
    glass_off_x = (glass_px - W / 2.0) * 0.5
    glass_off_y = 6.0 + (glass_py - H) * 0.5
    return W // 2, H // 2, glass_off_x, glass_off_y


if __name__ == "__main__":
    lw, lh, gx, gy = extract_lantern()
    print(
        f"lantern-sprite.png  {lw * 2}x{lh * 2}px (2x)  logical {lw}x{lh}  glass_offset ({gx:.2f}, {gy:.2f})"
    )
