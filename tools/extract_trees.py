"""Turn the cropped tree tiles in assets/ into transparent game sprites.

Each crop is a tree painted on a mossy ground tile (with a cream paper margin).
This script lifts the tree off the tile, keeps its pixels untouched, adds a
soft ground shadow, and exports a 2x RGBA sprite anchored at bottom-centre
(trunk base), which is the origin the game draws every tree from.

    python tools/extract_trees.py

Requires: pillow, numpy, scipy.
"""

from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"

# Trunk-base centre (x, y) in crop pixels — the anchor of each sprite.
BASES = {1: (90, 153), 2: (77, 134), 3: (90, 153)}

# Ground shadow blobs per tree, in crop pixels: (cx, cy, rx, ry, angle_deg).
SHADOWS = {
    1: [(98, 151, 23, 7.5, -4), (108, 145, 10, 5, 8), (88, 155, 11, 5, 0)],
    2: [(80, 130, 27, 9, 0), (99, 124, 12, 6.5, -14), (93, 137, 11, 5, 6)],
    3: [(91, 148, 34, 11, 0), (108, 138, 14, 6, -8), (98, 157, 18, 6.5, 0)],
}

SHADOW_COLOR = (78, 88, 28)  # dark olive, multiplied over the meadow it matches the tiles
SHADOW_ALPHA = 0.46


def load(i):
    im = np.array(Image.open(ASSETS / f"tree-type{i}.png").convert("RGB")).astype(np.float32)
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    return im, r, g, b, lum


def largest(mask):
    lab, _ = ndimage.label(mask)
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


# ---------------------------------------------------------------- silhouettes
# The ink line around the foliage is the natural matte. Type 1's outline is
# dark and continuous, so flooding the bright tile background from a seed
# inside the tile leaves the whole tree. Types 2 and 3 have lighter, broken
# outline pixels, so their foliage/wood are classified by colour instead.

def mask_type1():
    _, r, g, b, lum = load(1)
    h, w = lum.shape
    yy, xx = np.mgrid[0:h, 0:w]
    lab, _ = ndimage.label(lum >= 118)
    bg = lab == lab[130, 35]  # seed on the tile background, left of the trunk
    cand = ~bg & (xx >= 34) & (xx <= 148) & (yy >= 8) & (yy <= 160)
    m = largest(cand)
    # drop the tile's shadow puddle around the base, keeping only warm roots/ink
    keep_base = (r > g + 12) | (lum < 80)
    m &= ~((yy >= 143) & ~keep_base)
    # cut the tile's top outline where it touches the upper-right foliage
    m &= ~((xx >= 139) & (yy <= 44))
    return largest(m)


def mask_type2():
    _, r, g, b, lum = load(2)
    h, w = lum.shape
    yy, xx = np.mgrid[0:h, 0:w]
    gr = g - r
    leaf = (gr > 24) & (lum < 220) & (g > b + 20)
    wood = (r > g + 2) & (r > b + 35) & (lum < 175) & (lum > 70) & (r > 100)
    dark = lum < 108
    raw = leaf | wood | dark
    closed = ndimage.binary_closing(raw, structure=np.ones((3, 3)), iterations=1)
    m = largest(closed)
    debris = (yy >= 128) & ~((r > g + 2) | (lum < 100))
    m &= ~debris
    m = largest(m)
    return fill_small_holes(m, 20)


def mask_type3():
    _, r, g, b, lum = load(3)
    h, w = lum.shape
    yy, xx = np.mgrid[0:h, 0:w]
    gr = g - r
    leaf = (gr > 23) & (lum < 220) & (g > b + 20)
    leaf_dark = (gr > 12) & (lum < 112) & (g > b + 16)
    wood = (r > g + 2) & (r > b + 35) & (lum < 175) & (lum > 70) & (r > 100)
    core = leaf | leaf_dark | wood
    raw_dark = (lum < 110) & ndimage.binary_dilation(core, iterations=3)
    closed = ndimage.binary_closing(core | raw_dark, structure=np.ones((3, 3)), iterations=1)
    m = largest(closed)
    # trim the tile's top edge where it shows beside the crown
    m &= ~((xx <= 42) & (yy <= 63))
    m &= ~((xx >= 137) & (yy <= 47))
    m = largest(m)
    # close the few-pixel peephole between the crown and the trunk
    m = fill_small_holes(m, 24)
    return largest(m)


MASKS = {1: mask_type1, 2: mask_type2, 3: mask_type3}


# ------------------------------------------------------------------- sprites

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


def shadow_layer(w, h, type_id, factor, base_x, base_y, top, left):
    """Soft olive puddle under the trunk, matching the one on the source tile."""
    # Draw at 4x then downsample for smooth edges. Coordinates are local to crop.
    ss = 4 * factor
    sw, sh = w * ss, h * ss
    canvas = Image.new("L", (sw, sh), 0)
    from PIL import ImageDraw

    d = ImageDraw.Draw(canvas)
    for cx, cy, rx, ry, ang in SHADOWS[type_id]:
        pts = []
        for k in range(48):
            t = k / 48 * 2 * np.pi
            # slightly lumpy ellipse, like a hand-dabbed wash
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


def extract(i, factor=2):
    rgb, *_ = load(i)
    mask = MASKS[i]()
    alpha = soft_alpha(mask)
    ys, xs = np.where(mask)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    bx, by = BASES[i]

    pad_top, pad_side, pad_bottom = 4, 6, 9
    half_w = int(max(bx - x0, x1 - bx) + pad_side)
    top = y0 - pad_top
    bottom = by + pad_bottom
    w = half_w * 2
    h = bottom - top
    left = bx - half_w

    h0, w0 = mask.shape
    rgb_big = upscale_rgb(rgb, mask, factor)  # (h0*f, w0*f, 3)
    alpha_big = Image.fromarray((alpha * 255).astype(np.uint8)).resize(
        (w0 * factor, h0 * factor), Image.LANCZOS
    )
    alpha_big = np.array(alpha_big).astype(np.float32) / 255.0

    # crop the upscaled crop-space layers into sprite-local coordinates
    W, H = w * factor, h * factor
    lx0, ly0 = left * factor, top * factor
    cut_rgb = np.zeros((H, W, 3), np.float32)
    cut_a = np.zeros((H, W), np.float32)
    sx0, sy0 = max(0, lx0), max(0, ly0)
    sx1, sy1 = min(W + lx0, w0 * factor), min(H + ly0, h0 * factor)
    dx0, dy0 = sx0 - lx0, sy0 - ly0
    cut_rgb[dy0:dy0 + (sy1 - sy0), dx0:dx0 + (sx1 - sx0)] = rgb_big[sy0:sy1, sx0:sx1]
    cut_a[dy0:dy0 + (sy1 - sy0), dx0:dx0 + (sx1 - sx0)] = alpha_big[sy0:sy1, sx0:sx1]

    tree = Image.fromarray(
        np.dstack([np.clip(cut_rgb, 0, 255).astype(np.uint8), (cut_a * 255).astype(np.uint8)]),
        "RGBA",
    )

    sh = shadow_layer(w, h, i, factor, bx, by, top, left)
    sh_col = Image.new("RGBA", (W, H), SHADOW_COLOR + (0,))
    sh_alpha = sh.point(lambda v: int(v * SHADOW_ALPHA))
    sh_col.putalpha(sh_alpha)
    out = Image.alpha_composite(sh_col, tree)

    out.save(ASSETS / f"tree-type{i}-sprite.png")
    return w, h, (bx, by)


if __name__ == "__main__":
    for t in (1, 2, 3):
        w, h, base = extract(t)
        print(f"tree-type{t}-sprite.png  {w * 2}x{h * 2}px (2x)  logical {w}x{h}  anchor {base}")
