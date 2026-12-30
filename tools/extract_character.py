"""Slice assets/characters/main-character/character-sheet.png into aligned 2x game frames.

The character sheet is a 2x4 grid of transparent RGBA poses:
  Row 0: idle-front, idle-front-3q, idle-side, idle-back
  Row 1: walk-side-1, walk-side-2, wave, sit

Each frame is cropped to its non-transparent bounds, horizontally centered on
its foot/shadow contact area, pinned to a shared bottom-centre baseline, and
scaled to a uniform 2x canvas (140x220, logical 70x110) so texture swaps never
jitter.

    python tools/extract_character.py

Requires: pillow, numpy.
Outputs: assets/characters/main-character/frames/*.png
"""

from pathlib import Path
import numpy as np
from PIL import Image

from clean_character_shadows import strip_baked_shadow

ROOT = Path(__file__).resolve().parent.parent
SHEET_PATH = ROOT / "assets" / "characters" / "main-character" / "character-sheet.png"
OUT_DIR = ROOT / "assets" / "characters" / "main-character" / "frames"

FRAME_NAMES = [
    ["idle-front", "idle-front-3q", "idle-side", "idle-back"],
    ["walk-side-1", "walk-side-2", "wave", "sit"],
]

# Target 2x sprite canvas size (logical world size is half: 70x110)
OUT_W = 140
OUT_H = 220
BASELINE_Y = OUT_H - 12
TARGET_CHAR_H = 186  # consistent character height in 2x pixels


def extract_frames() -> None:
    sheet = Image.open(SHEET_PATH).convert("RGBA")
    sw, sh = sheet.size
    cell_w = sw // 4
    cell_h = sh // 2

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # First pass: crop each cell and measure max height for uniform scaling
    crops: list[tuple[str, Image.Image, float]] = []
    max_h = 1

    for row in range(2):
        for col in range(4):
            name = FRAME_NAMES[row][col]
            x0 = col * cell_w
            y0 = row * cell_h
            cell = sheet.crop((x0, y0, x0 + cell_w, y0 + cell_h))
            bbox = cell.getbbox()
            if bbox is None:
                raise RuntimeError(f"Empty cell for {name} at ({row}, {col})")

            cropped = cell.crop(bbox)
            arr = np.array(cropped)
            alpha = arr[..., 3]
            h, w = alpha.shape
            max_h = max(max_h, h)

            # Find horizontal center of mass of the bottom 12% (feet + shadow)
            foot_slice = alpha[max(0, int(h * 0.88)) :, :]
            xs = np.arange(w, dtype=np.float64)[None, :]
            weight = foot_slice.sum()
            if weight > 0:
                foot_cx = float((foot_slice * xs).sum() / weight)
            else:
                foot_cx = w / 2.0

            crops.append((name, cropped, foot_cx))

    scale = TARGET_CHAR_H / max_h

    for name, cropped, foot_cx in crops:
        cw, ch = cropped.size
        nw = max(1, round(cw * scale))
        nh = max(1, round(ch * scale))
        resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)

        canvas = Image.new("RGBA", (OUT_W, OUT_H), (0, 0, 0, 0))
        paste_x = round(OUT_W / 2 - foot_cx * scale)
        paste_y = BASELINE_Y - nh
        canvas.paste(resized, (paste_x, paste_y), resized)
        canvas = strip_baked_shadow(canvas)

        out_path = OUT_DIR / f"{name}.png"
        canvas.save(out_path)
        print(f"Saved {out_path.name} ({OUT_W}x{OUT_H})")


if __name__ == "__main__":
    extract_frames()
