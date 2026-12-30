"""Strip baked-in oval ground shadows and stray cell-bleed pixels from character frames.

Processes all 75 in-game frame PNGs across the 5 playable avatars:
  - assets/characters/main-character/frames/*.png (15 frames)
  - assets/characters/avatars/{red-panda,little-owl,cozy-fox,cozy-frog}/frames/*.png (60 frames)

Main Menu portrait files (main-character.png and */portrait.png) are untouched.

Usage:
    python tools/clean_character_shadows.py
"""

from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
AVATAR_FRAME_DIRS = [
    ROOT / "assets" / "characters" / "main-character" / "frames",
    ROOT / "assets" / "characters" / "avatars" / "red-panda" / "frames",
    ROOT / "assets" / "characters" / "avatars" / "little-owl" / "frames",
    ROOT / "assets" / "characters" / "avatars" / "cozy-fox" / "frames",
    ROOT / "assets" / "characters" / "avatars" / "cozy-frog" / "frames",
]


def strip_baked_shadow(img: Image.Image) -> Image.Image:
    """Remove baked-in bottom oval shadows and stray disconnected fragments."""
    arr = np.array(img.convert("RGBA"))
    h, w, _ = arr.shape
    a = arr[..., 3]
    r = arr[..., 0].astype(np.int16)
    g = arr[..., 1].astype(np.int16)
    b = arr[..., 2].astype(np.int16)
    lum = (r + g + b) / 3.0
    sat = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)

    # Bottom contact zone where the baked oval shadow sits (y >= 178 in 2x 220px frames)
    zone_top = min(178, h)
    zone = np.zeros((h, w), dtype=bool)
    zone[zone_top:, :] = True

    is_shadow_cand = zone & (a > 0) & (
        ((lum >= 145) & (sat <= 48))
        | ((a < 185) & (lum >= 95) & (sat <= 48))
    )
    seed = zone & (a < 25)
    walkable = seed | is_shadow_cand
    walkable[:zone_top, :] = False

    reached = ndimage.binary_propagation(seed, mask=walkable, structure=np.ones((3, 3)))
    arr[reached & (a > 0)] = 0

    # Keep only the largest 8-connected alpha component to drop rim speckles & cell bleed
    lab, n = ndimage.label(arr[..., 3] > 0, structure=np.ones((3, 3)))
    if n > 1:
        sizes = ndimage.sum(np.ones_like(lab), lab, range(1, n + 1))
        main_label = int(np.argmax(sizes)) + 1
        arr[lab != main_label] = 0

    return Image.fromarray(arr, mode="RGBA")


def clean_all_frames() -> int:
    """Clean all frame PNGs in place across all 5 avatars and return the file count."""
    count = 0
    for frame_dir in AVATAR_FRAME_DIRS:
        if not frame_dir.exists():
            raise FileNotFoundError(f"Missing frames directory: {frame_dir}")
        for png_path in sorted(frame_dir.glob("*.png")):
            with Image.open(png_path) as img:
                cleaned = strip_baked_shadow(img)
            cleaned.save(png_path)
            count += 1
    return count


if __name__ == "__main__":
    total = clean_all_frames()
    print(f"Cleaned baked shadows from {total} character frame PNGs.")
