"""Convert and extract the 4 new region-specific sprites into assets/*-sprite.png.

Reads the generated JPGs (or existing assets/<name>.png), saves raw PNGs in
assets/, removes the flat cream-white paper background via border-connected
flood fill, resizes to consistent 2x sprite resolution, composites a soft
olive ground shadow (except bridge), and writes assets/<name>-sprite.png.

    python tools/extract_region_props.py
"""

from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sprite_common import RAW_ASSETS, SHADOW_ALPHA, SHADOW_COLOR, SPRITES_DIR, soft_alpha  # noqa: E402

BRAIN_DIR = Path(
    r"C:\Users\Viraj\.gemini\antigravity-cli\brain\c31455f5-efdb-4d07-a89a-08543d5ef89b"
)

SOURCES = {
    "bridge": "bridge_1797606400867.jpg",
    "tree-type4": "tree_type4_1797606400581.jpg",
    "stone3": "stone3_1797606401441.jpg",
    "mushroom1": "mushroom1_1797606406501.jpg",
}

# Target 2x max dimension (width or height) in pixels, and whether to add ground shadow
SPECS = {
    "bridge": {"max_w": 420, "max_h": 240, "shadow": False, "pad_bottom": 4, "interior_bg": True},
    "tree-type4": {"max_w": 280, "max_h": 328, "shadow": True, "pad_bottom": 16, "interior_bg": True},
    "stone3": {"max_w": 236, "max_h": 210, "shadow": True, "pad_bottom": 14, "interior_bg": False},
    "mushroom1": {"max_w": 136, "max_h": 136, "shadow": True, "pad_bottom": 10, "interior_bg": False},
}


def ensure_raw_png(name: str) -> Path:
    raw_png = RAW_ASSETS / f"{name}.png"
    src_jpg = BRAIN_DIR / SOURCES[name]
    if src_jpg.exists():
        Image.open(src_jpg).convert("RGB").save(raw_png)
    return raw_png


def remove_paper_bg(rgb: np.ndarray, interior_bg: bool = False) -> np.ndarray:
    """Flood-fill background connected to image borders where pixel is close to corner paper color."""
    # Sample corner patches to estimate paper color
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

    # Candidate background: close to paper color and bright
    bg_cand = (dist < 34.0) & (lum > 195.0)
    lab, _ = ndimage.label(bg_cand, structure=np.ones((3, 3)))

    border_labels = set()
    border_labels.update(np.unique(lab[0, :]).tolist())
    border_labels.update(np.unique(lab[-1, :]).tolist())
    border_labels.update(np.unique(lab[:, 0]).tolist())
    border_labels.update(np.unique(lab[:, -1]).tolist())
    border_labels.discard(0)

    bg = np.isin(lab, list(border_labels))
    if interior_bg:
        # Also remove enclosed paper gaps (e.g. under bridge rails or between tree branches)
        inner_cand = (dist < 26.0) & (lum > 224.0) & ~bg
        lab_in, n_in = ndimage.label(inner_cand, structure=np.ones((3, 3)))
        if n_in > 0:
            sizes_in = ndimage.sum(np.ones_like(lab_in), lab_in, range(1, n_in + 1))
            drop = [k + 1 for k, s in enumerate(sizes_in) if s >= 12]
            if drop:
                bg |= np.isin(lab_in, drop)

    fg = ~bg
    # Remove tiny isolated specks
    lab_fg, n_fg = ndimage.label(fg, structure=np.ones((3, 3)))
    if n_fg > 1:
        sizes = ndimage.sum(np.ones_like(lab_fg), lab_fg, range(1, n_fg + 1))
        max_sz = sizes.max()
        keep = [k + 1 for k, s in enumerate(sizes) if s >= max_sz * 0.015]
        fg = np.isin(lab_fg, keep)
    return fg


def extract_one(name: str) -> tuple[int, int]:
    raw_png = ensure_raw_png(name)
    rgb = np.array(Image.open(raw_png).convert("RGB")).astype(np.float32)
    spec = SPECS[name]
    fg = remove_paper_bg(rgb, interior_bg=spec["interior_bg"])
    alpha = soft_alpha(fg)

    # Color decontamination near edges: clamp semi-transparent pixels toward interior fg
    ys, xs = np.where(alpha > 0.05)
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1

    crop_rgb = np.clip(rgb[y0:y1, x0:x1], 0, 255).astype(np.uint8)
    crop_a = np.clip(alpha[y0:y1, x0:x1] * 255, 0, 255).astype(np.uint8)
    rgba = np.dstack([crop_rgb, crop_a])
    pil_fg = Image.fromarray(rgba, mode="RGBA")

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

    if spec["shadow"]:
        shad = Image.new("L", (W, H), 0)
        d = ImageDraw.Draw(shad)
        rx = int(tw * 0.36)
        ry = max(8, int(pad_bottom * 0.85))
        cx = W // 2
        cy = H - pad_bottom
        d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=255)
        shad = shad.filter(ImageFilter.GaussianBlur(radius=6))
        shad_arr = np.array(shad, dtype=np.float32) / 255.0 * SHADOW_ALPHA
        # Taper the bottom rows smoothly to 0 so Gaussian blur never clips at the PNG edge
        fade_start = max(0, H - pad_bottom)
        if H - 1 > fade_start:
            ys = np.arange(fade_start, H, dtype=np.float32)
            t = (ys - fade_start) / float(H - 1 - fade_start)
            shad_arr[fade_start:H, :] *= 0.5 * (1.0 + np.cos(np.pi * t))[:, None]
        shad_rgba = np.zeros((H, W, 4), dtype=np.uint8)
        shad_rgba[..., 0] = SHADOW_COLOR[0]
        shad_rgba[..., 1] = SHADOW_COLOR[1]
        shad_rgba[..., 2] = SHADOW_COLOR[2]
        shad_rgba[..., 3] = np.clip(shad_arr * 255, 0, 255).astype(np.uint8)
        out = Image.alpha_composite(out, Image.fromarray(shad_rgba, mode="RGBA"))

    ox = (W - tw) // 2
    oy = pad_top
    out = Image.alpha_composite(out, Image.new("RGBA", (W, H), (0, 0, 0, 0)))
    fg_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    fg_layer.paste(pil_fg, (ox, oy))
    out = Image.alpha_composite(out, fg_layer)

    out_path = SPRITES_DIR / f"{name}-sprite.png"
    out.save(out_path)
    return W // 2, H // 2


if __name__ == "__main__":
    for name in SOURCES:
        lw, lh = extract_one(name)
        print(f"{name}-sprite.png  {lw * 2}x{lh * 2}px (2x)  logical {lw}x{lh}")
