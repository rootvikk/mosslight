"""Turn the cropped bush tiles in assets/ into transparent game sprites.

Each crop is a painted bush on a flat neutral-grey background (with the odd
tile watermark / paint fleck in the corners). This script keeps the saturated
foliage and its dark ink outline, drops the grey ground and stray specks, adds
a fresh soft olive ground shadow and writes a 2x RGBA sprite anchored at
bottom-centre (the base of the bush).

    python tools/extract_bushes.py

Requires: pillow, numpy, scipy. Inputs: assets/bush{1..4}.png
Outputs: assets/bush{1..4}-sprite.png
"""

from pathlib import Path
import sys

import numpy as np
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sprite_common import ASSETS, export_sprite, largest, load_crop  # noqa: E402

# Ground-contact centre (x, y) in crop pixels — the anchor of each sprite.
BASES = {
    1: (84, 144),
    2: (60, 94),
    3: (86, 133),
    4: (84, 133),
}

# Ground shadow blobs per bush, in crop pixels: (cx, cy, rx, ry, angle_deg).
SHADOWS = {
    1: [(84, 140, 52, 11, 0), (36, 133, 22, 8, -10), (132, 129, 21, 8, 10)],
    2: [(58, 91, 33, 7.5, 0), (30, 88, 15, 5.5, -6), (93, 89, 13, 5.5, 6)],
    3: [(86, 129, 54, 11, 0), (36, 129, 20, 8, -6), (136, 120, 22, 8, 10)],
    4: [(84, 128, 50, 11, 0), (40, 124, 20, 8, -8), (126, 126, 20, 7.5, 8)],
}

SHADOW_ALPHA = 0.44


def bush_candidate(sat, lum):
    """Saturated green foliage and dark ink outline — not the neutral-grey
    ground tile (saturation ~6-11, value ~150-172) or its pale watermark."""
    return (sat > 24) | (lum < 122)


def mask_bush(i):
    rgb = load_crop(f"bush{i}")
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    sat = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)
    yy, xx = np.mgrid[0:rgb.shape[0], 0:rgb.shape[1]]

    raw = bush_candidate(sat, lum)
    # close single-pixel nicks along the ink outline so thin leaf tips stay
    # attached, then keep only the biggest blob: drops stray paint flecks and
    # the tile watermark; gaps between leaves stay transparent (no hole fill)
    m = largest(ndimage.binary_closing(raw, structure=np.ones((3, 3))))

    if i == 4:
        # grey dust strokes under the bottom-left leaf that the closing
        # bridges onto the foliage — strip them, keeping the dark leaf ink
        zone = (yy >= 122) & (yy <= 129) & (xx >= 50) & (xx <= 64)
        m &= ~(zone & (sat <= 15) & (lum > 78))
        m = largest(m)

    return rgb, m


def extract(i, factor=2):
    rgb, mask = mask_bush(i)
    return export_sprite(
        rgb, mask, f"bush{i}-sprite.png", BASES[i], SHADOWS[i],
        pad_top=4, pad_side=8, pad_bottom=9, factor=factor, shadow_alpha=SHADOW_ALPHA,
    )


if __name__ == "__main__":
    for i in (1, 2, 3, 4):
        w, h = extract(i)
        print(f"bush{i}-sprite.png  {w * 2}x{h * 2}px (2x)  logical {w}x{h}  anchor {BASES[i]}")
