"""Turn the cropped stone tiles in assets/ into transparent game sprites.

Both crops are warm-grey boulders painted on green/blue ground. This script
keeps the warm-grey stone and its dark ink line (plus the little grass strokes
that hug its base), drops the surrounding ground, adds a fresh soft olive
ground shadow and writes a 2x RGBA sprite anchored at bottom-centre.

    python tools/extract_stones.py

Requires: pillow, numpy, scipy. Inputs: assets/stone{1,2}.png
Outputs: assets/stone{1,2}-sprite.png
"""

from pathlib import Path
import sys

import numpy as np
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sprite_common import ASSETS, export_sprite, fill_small_holes, largest, load_crop  # noqa: E402

# Ground-contact centre (x, y) in crop pixels — the anchor of each sprite.
BASES = {
    1: (55, 88),
    2: (38, 61),
}

# Ground shadow blobs per stone, in crop pixels: (cx, cy, rx, ry, angle_deg).
SHADOWS = {
    1: [(56, 87, 38, 9, 0), (38, 89, 19, 6, -3), (76, 88, 17, 5.5, 4)],
    2: [(36, 60, 24, 7, 0), (58, 58, 8, 3.5, 0)],
}

SHADOW_ALPHA = 0.44

# Box around each boulder in crop pixels. Stone 1's right edge is kept clear of
# the yellow grass bank / pale water fringe that runs alongside it.
ROIS = {
    1: lambda xx, yy: (xx >= 10) & (xx <= 95) & (yy >= 14) & (yy <= 90),
    2: lambda xx, yy: (xx >= 6) & (xx <= 68) & (yy >= 10) & (yy <= 65),
}


def stone_candidate(r, g, b, lum):
    """Warm grey stone, its dark ink line, and base grass strokes — not the
    saturated green/yellow tile, bank grass or pale blue water."""
    return (r >= g - 6) & (r - b < 58) & (r - b > 4) & (lum < 242) & (g - r < 12)


def mask_stone(i):
    rgb = load_crop(f"stone{i}")
    h, w, _ = rgb.shape
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    yy, xx = np.mgrid[0:h, 0:w]

    cand = stone_candidate(r, g, b, lum) & ROIS[i](xx, yy)
    m = largest(cand)
    m = fill_small_holes(m, 30)
    # close 1px ink nicks along the silhouette where the line fades into grass
    m = ndimage.binary_closing(m, structure=np.ones((2, 2)))
    return rgb, largest(m)


def extract(i, factor=2):
    rgb, mask = mask_stone(i)
    return export_sprite(
        rgb, mask, f"stone{i}-sprite.png", BASES[i], SHADOWS[i],
        pad_top=4, pad_side=6, pad_bottom=12, factor=factor, shadow_alpha=SHADOW_ALPHA,
    )


if __name__ == "__main__":
    for i in (1, 2):
        w, h = extract(i)
        print(f"stone{i}-sprite.png  {w * 2}x{h * 2}px (2x)  logical {w}x{h}  anchor {BASES[i]}")
