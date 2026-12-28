"""Turn the cropped plant tiles in assets/ into transparent game sprites.

Each crop is a small painted plant on a mossy tile. This script floods the
tile background away from the plant's ink outline, scrubs the tile's painted
ground-shadow wash around the base, adds a fresh soft ground shadow and writes
a 2x RGBA sprite anchored at bottom-centre (the stem base).

    python tools/extract_plants.py

Requires: pillow, numpy, scipy. Inputs: assets/plant{1..5}.png
Outputs: assets/plant{1..5}-sprite.png
"""

from pathlib import Path
import sys

import numpy as np
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sprite_common import (  # noqa: E402
    ASSETS, export_sprite, fill_small_holes, largest, load_crop, strip_green_in,
)

# Stem-base centre (x, y) in crop pixels — the anchor of each sprite.
BASES = {
    1: (70, 103),
    2: (62, 139),
    3: (57, 136),
    4: (64, 93),
    5: (66, 79),
}

# Ground shadow blobs per plant, in crop pixels: (cx, cy, rx, ry, angle_deg).
SHADOWS = {
    1: [(70, 102, 22, 6.5, 0), (59, 104, 10, 4.5, -4)],
    2: [(62, 138, 27, 7.5, 0), (82, 135, 12, 5, 6)],
    3: [(57, 135, 27, 7.5, 0), (40, 132, 11, 5, -10), (74, 133, 11, 5, 8)],
    4: [(64, 92, 25, 7, 0), (48, 92, 11, 5, -6)],
    5: [(66, 78, 25, 6.5, 0), (52, 79, 11, 5, 0)],
}

SHADOW_ALPHA = 0.42


# ---------------------------------------------------------------- silhouettes
# Plants 1-3 sit on a bright yellow-green tile; their foliage, wood and ink are
# all darker or warmer, so the tile is whatever stays bright and green. Flooding
# that colour from outside the plant's box leaves the plant (and any enclosed
# leaf interiors) intact. Plants 4-5 use a darker tile, so the threshold is lower.

def tile_bright(r, g, b, lum):
    return (lum > 155) & (g > b + 40) & (g > r - 10)


def tile_dark(r, g, b, lum):
    return (lum > 128) & (g > b + 35) & (g > r - 6)


def mask_plant(i):
    rgb = load_crop(f"plant{i}")
    h, w, _ = rgb.shape
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    yy, xx = np.mgrid[0:h, 0:w]

    if i == 1:
        roi = (xx >= 30) & (xx <= 108) & (yy >= 18) & (yy <= 106)
        passable = tile_bright(r, g, b, lum)
    elif i == 2:
        # keep the top leaf tip that touches the tile's top border, trim the rest
        # of that border, the right tile edge, and the bottom paper margin
        roi = (
            (xx >= 12) & (xx <= 113) & (yy >= 10) & (yy <= 145)
            & ~((yy <= 11) & ((xx < 39) | (xx > 41)))
            & ~((yy == 12) & ((xx < 38) | (xx > 44)))
            & ~((yy >= 93) & (xx > 108))
            & ~((yy >= 140) & (xx < 34))
            & ~((yy >= 139) & (xx > 96))
        )
        passable = tile_bright(r, g, b, lum)
    elif i == 3:
        roi = (xx >= 14) & (xx <= 105) & (yy >= 45) & (yy <= 150)
        passable = tile_bright(r, g, b, lum)
    elif i == 4:
        roi = (xx >= 16) & (xx <= 110) & (yy >= 4) & (yy <= 96)
        passable = tile_dark(r, g, b, lum)
    else:
        roi = (xx >= 25) & (xx <= 110) & (yy >= 12) & (yy <= 84)
        passable = tile_dark(r, g, b, lum)

    # flood tile-coloured pixels connected to outside the plant's box
    lab, _ = ndimage.label(passable)
    seeds = np.unique(lab[passable & ~roi])
    seeds = seeds[seeds > 0]
    bg = np.isin(lab, seeds)
    m = largest(roi & ~bg)

    # scrub the tile's painted shadow wash from zones where only stem/roots live
    if i == 1:
        m = strip_green_in(m, r, g, b, lum, (yy >= 96) & (xx >= 40) & (xx <= 102), diff=2)
        m = strip_green_in(m, r, g, b, lum, (yy >= 84) & (xx >= 82) & (xx <= 100), diff=2)
    elif i == 2:
        # shadow wash across the right side and around the root, sparing the
        # bottom-left leaf (x <= 36) and the warm wood / dark ink
        m = strip_green_in(m, r, g, b, lum, (yy >= 96) & (xx >= 37) & (xx <= 106))
        m = strip_green_in(m, r, g, b, lum, (yy >= 124) & (xx >= 30) & (xx <= 104), diff=2)
        m = strip_green_in(m, r, g, b, lum, (yy >= 128) & (xx >= 58) & (xx <= 86), diff=-3)
    elif i == 3:
        # scrub the wash puddle either side of the fan base, leaving the
        # bottom curve of the low left leaf (x <= 44, y <= 131) untouched
        zone = ((yy >= 132) & (xx >= 28) & (xx <= 90)) | ((yy >= 125) & (yy < 132) & (xx >= 46) & (xx <= 88))
        m = strip_green_in(m, r, g, b, lum, zone, diff=2)
    elif i == 4:
        m = strip_green_in(m, r, g, b, lum, (yy >= 52) & (xx >= 18) & (xx <= 108))
        # stray tile-shadow specks hugging the left of the foot
        m &= ~(((yy == 91) | (yy == 92)) & (xx <= 59))
        m &= ~((yy >= 93) & (xx <= 63))
    else:
        m = strip_green_in(m, r, g, b, lum, (yy >= 64) & (xx >= 40) & (xx <= 100), diff=2)

    m = largest(m)
    m = fill_small_holes(m, 24)
    return rgb, largest(m)


def extract(i, factor=2):
    rgb, mask = mask_plant(i)
    return export_sprite(
        rgb, mask, f"plant{i}-sprite.png", BASES[i], SHADOWS[i],
        pad_top=4, pad_side=8, pad_bottom=9, factor=factor, shadow_alpha=SHADOW_ALPHA,
    )


if __name__ == "__main__":
    for i in (1, 2, 3, 4, 5):
        w, h = extract(i)
        print(f"plant{i}-sprite.png  {w * 2}x{h * 2}px (2x)  logical {w}x{h}  anchor {BASES[i]}")
