"""Convert assets/stone{1,2}.png into transparent 2x game sprites.

Removes the flat cream-white paper background via border-connected flood fill,
resizes to consistent 2x sprite resolution, composites a soft olive ground
shadow, and writes assets/stone{1,2}-sprite.png.

    python tools/extract_stones.py

Requires: pillow, numpy, scipy. Inputs: assets/stone{1,2}.png
Outputs: assets/stone{1,2}-sprite.png
"""

from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from extract_region_props import remove_paper_bg  # noqa: E402
from sprite_common import RAW_ASSETS, SHADOW_ALPHA, SHADOW_COLOR, SPRITES_DIR, soft_alpha  # noqa: E402

SPECS = {
    "stone1": {"max_w": 184, "max_h": 160, "pad_bottom": 12},
    "stone2": {"max_w": 148, "max_h": 124, "pad_bottom": 10},
}


def extract(name: str) -> tuple[int, int]:
    raw_png = RAW_ASSETS / f"{name}.png"
    rgb = np.array(Image.open(raw_png).convert("RGB")).astype(np.float32)
    spec = SPECS[name]
    fg = remove_paper_bg(rgb, interior_bg=False)
    alpha = soft_alpha(fg)

    ys, xs = np.where(alpha > 0.05)
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1

    crop_rgb = np.clip(rgb[y0:y1, x0:x1], 0, 255).astype(np.uint8)
    crop_a = np.clip(alpha[y0:y1, x0:x1] * 255, 0, 255).astype(np.uint8)
    pil_fg = Image.fromarray(np.dstack([crop_rgb, crop_a]), mode="RGBA")

    scale = min(spec["max_w"] / pil_fg.width, spec["max_h"] / pil_fg.height)
    tw = max(2, int(round(pil_fg.width * scale)))
    th = max(2, int(round(pil_fg.height * scale)))
    pil_fg = pil_fg.resize((tw, th), Image.LANCZOS)

    pad_x = 12
    pad_top = 8
    pad_bottom = spec["pad_bottom"]
    W = ((tw + pad_x * 2 + 1) // 2) * 2
    H = ((th + pad_top + pad_bottom + 1) // 2) * 2

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))

    shad = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(shad)
    rx = int(tw * 0.36)
    ry = max(7, int(pad_bottom * 0.85))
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

    ox = (W - tw) // 2
    oy = pad_top
    fg_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    fg_layer.paste(pil_fg, (ox, oy))
    out = Image.alpha_composite(out, fg_layer)

    out_path = SPRITES_DIR / f"{name}-sprite.png"
    out.save(out_path)
    return W // 2, H // 2


if __name__ == "__main__":
    for name in SPECS:
        lw, lh = extract(name)
        print(f"{name}-sprite.png  {lw * 2}x{lh * 2}px (2x)  logical {lw}x{lh}")
