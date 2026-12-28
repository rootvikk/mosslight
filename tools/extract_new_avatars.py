"""Extract and align portrait + 15 directional 2x frames for the 4 new avatars.

Reads the generated portraits and 2x4 sprite sheets from the artifact
directory, removes the white background cleanly via edge flood-fill + soft
anti-aliased matting (preserving interior cream/white markings), and saves:
  assets/avatars/<id>/portrait.png
  assets/avatars/<id>/character-sheet.png
  assets/avatars/<id>/frames/*.png (140x220, logical 70x110)

Usage:
    python tools/extract_new_avatars.py
"""

from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
ARTIFACT_DIR = Path(
    r"C:\Users\Viraj\.gemini\antigravity-cli\brain\c2fe4dfc-7da8-41da-9d17-3ca0af0dce76"
)
AVATARS_DIR = ROOT / "assets" / "avatars"

AVATAR_SOURCES = {
    "red-panda": {
        "portrait": ARTIFACT_DIR / "avatar_sample_4_redpanda_1798456847342.jpg",
        "sheet": ARTIFACT_DIR / "sheet1_redpanda_1798457622916.jpg",
    },
    "little-owl": {
        "portrait": ARTIFACT_DIR / "avatar_sample_5_owl_1798456855073.jpg",
        "sheet": ARTIFACT_DIR / "sheet1_owl_1798457616729.jpg",
    },
    "cozy-fox": {
        "portrait": ARTIFACT_DIR / "avatar_sample_1_fox_1798456608306.jpg",
        "sheet": ARTIFACT_DIR / "sheet1_fox_1798457619950.jpg",
    },
    "cozy-frog": {
        "portrait": ARTIFACT_DIR / "avatar_sample_3_frog_v3_1798456654243.jpg",
        "sheet": ARTIFACT_DIR / "sheet1_frog_1798457619880.jpg",
    },
}

FRAME_NAMES = [
    ["idle-front", "idle-front-3q", "idle-side", "idle-back"],
    ["walk-side-1", "walk-side-2", "wave", "sit"],
]

OUT_W = 260
OUT_H = 220
BASELINE_Y = OUT_H - 12
TARGET_CHAR_H = 186


def remove_white_bg(img: Image.Image, white_thresh: int = 236, sat_thresh: int = 22) -> Image.Image:
    """Flood-fill near-white background from the image borders and feather edges."""
    rgb = np.array(img.convert("RGB"), dtype=np.int16)
    h, w, _ = rgb.shape

    max_c = rgb.max(axis=2)
    min_c = rgb.min(axis=2)
    lum = rgb.mean(axis=2)
    is_bg_candidate = (lum >= white_thresh) & ((max_c - min_c) <= sat_thresh)

    # Seed flood-fill from all 4 borders
    seed = np.zeros((h, w), dtype=bool)
    seed[0, :] = is_bg_candidate[0, :]
    seed[-1, :] = is_bg_candidate[-1, :]
    seed[:, 0] = is_bg_candidate[:, 0]
    seed[:, -1] = is_bg_candidate[:, -1]

    bg_mask = ndimage.binary_propagation(seed, mask=is_bg_candidate, structure=np.ones((3, 3)))

    # Keep only the main foreground subject (remove tiny stray specks)
    fg_mask = ~bg_mask
    labeled, n = ndimage.label(fg_mask, structure=np.ones((3, 3)))
    if n > 1:
        sizes = ndimage.sum(np.ones_like(labeled), labeled, range(1, n + 1))
        main_label = int(np.argmax(sizes)) + 1
        # Keep main component and any substantial shadow/detail components (> 80 px)
        keep = np.zeros_like(fg_mask)
        for idx, sz in enumerate(sizes, start=1):
            if idx == main_label or sz > 80:
                keep |= labeled == idx
        fg_mask = keep

    # Smooth anti-aliased alpha ramp at the boundary
    d_in = ndimage.distance_transform_edt(fg_mask)
    d_out = ndimage.distance_transform_edt(~fg_mask)
    sd = np.where(fg_mask, d_in - 0.5, -(d_out - 0.5))
    alpha = np.clip(0.5 + sd * 0.9, 0.0, 1.0)
    alpha[alpha < 0.05] = 0.0

    # Defringe near-white edge pixels by pulling RGB slightly toward nearest solid fg pixel
    solid_fg = d_in >= 2.0
    if solid_fg.any():
        ind = ndimage.distance_transform_edt(~solid_fg, return_distances=False, return_indices=True)
        edge_zone = (alpha > 0.0) & (d_in < 2.0) & (lum > 200)
        rgb_out = rgb.copy()
        rgb_out[edge_zone] = rgb[ind[0][edge_zone], ind[1][edge_zone]]
    else:
        rgb_out = rgb

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(rgb_out, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def make_foot_lift_variant(base: Image.Image, side: str) -> Image.Image:
    """Create a subtle walk-step variant by lifting the left or right foot region."""
    arr = np.array(base)
    h, w, _ = arr.shape
    out = arr.copy()

    # Foot region is roughly bottom 28px above baseline, split left/right of center
    y_top = BASELINE_Y - 28
    y_bot = BASELINE_Y + 4
    mid_x = w // 2
    lift = 4

    if side == "left":
        x0, x1 = 0, mid_x
    else:
        x0, x1 = mid_x, w

    patch = arr[y_top:y_bot, x0:x1].copy()
    out[y_top:y_bot, x0:x1] = 0
    out[y_top - lift : y_bot - lift, x0:x1] = patch
    return Image.fromarray(out, mode="RGBA")


def process_avatar(avatar_id: str, portrait_src: Path, sheet_src: Path) -> None:
    out_root = AVATARS_DIR / avatar_id
    frames_dir = out_root / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)

    # 1. Portrait (cropped RGBA)
    portrait_raw = Image.open(portrait_src)
    portrait_rgba = remove_white_bg(portrait_raw)
    pbbox = portrait_rgba.getbbox()
    if pbbox:
        pad = 12
        x0 = max(0, pbbox[0] - pad)
        y0 = max(0, pbbox[1] - pad)
        x1 = min(portrait_rgba.width, pbbox[2] + pad)
        y1 = min(portrait_rgba.height, pbbox[3] + pad)
        portrait_rgba = portrait_rgba.crop((x0, y0, x1, y1))
    portrait_rgba.save(out_root / "portrait.png")

    # 2. Sprite sheet -> 8 core frames + 7 derived directional frames
    sheet_raw = Image.open(sheet_src).convert("RGB")
    sw, sh = sheet_raw.size
    cell_w = sw // 4
    cell_h = sh // 2

    # Save cleaned RGBA sheet for reference
    clean_sheet = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))

    crops: list[tuple[str, Image.Image, float]] = []
    max_h = 1

    for row in range(2):
        for col in range(4):
            name = FRAME_NAMES[row][col]
            x0 = col * cell_w
            y0 = row * cell_h
            cell = sheet_raw.crop((x0, y0, x0 + cell_w, y0 + cell_h))
            cell_rgba = remove_white_bg(cell)
            clean_sheet.paste(cell_rgba, (x0, y0), cell_rgba)

            bbox = cell_rgba.getbbox()
            if bbox is None:
                raise RuntimeError(f"Empty cell for {avatar_id}/{name} at ({row}, {col})")

            cropped = cell_rgba.crop(bbox)
            arr = np.array(cropped)
            alpha = arr[..., 3]
            h, w = alpha.shape
            max_h = max(max_h, h)

            foot_slice = alpha[max(0, int(h * 0.88)) :, :]
            xs = np.arange(w, dtype=np.float64)[None, :]
            weight = foot_slice.sum()
            if weight > 0:
                foot_cx = float((foot_slice * xs).sum() / weight)
            else:
                foot_cx = w / 2.0

            crops.append((name, cropped, foot_cx))

    clean_sheet.save(out_root / "character-sheet.png")

    scale = TARGET_CHAR_H / max_h
    saved_frames: dict[str, Image.Image] = {}

    for name, cropped, foot_cx in crops:
        cw, ch = cropped.size
        nw = max(1, round(cw * scale))
        nh = max(1, round(ch * scale))
        resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)

        canvas = Image.new("RGBA", (OUT_W, OUT_H), (0, 0, 0, 0))
        paste_x = round(OUT_W / 2 - foot_cx * scale)
        paste_y = BASELINE_Y - nh
        if paste_x < 0 or paste_x + nw > OUT_W:
            raise RuntimeError(
                f"{avatar_id}/{name} overflows OUT_W={OUT_W}: paste_x={paste_x}, nw={nw}"
            )
        canvas.paste(resized, (paste_x, paste_y), resized)

        canvas.save(frames_dir / f"{name}.png")
        saved_frames[name] = canvas

    # Derived vertical & back-3q walk/idle frames
    walk_front_1 = make_foot_lift_variant(saved_frames["idle-front"], "left")
    walk_front_2 = make_foot_lift_variant(saved_frames["idle-front"], "right")
    walk_back_1 = make_foot_lift_variant(saved_frames["idle-back"], "left")
    walk_back_2 = make_foot_lift_variant(saved_frames["idle-back"], "right")

    walk_front_1.save(frames_dir / "walk-front-1.png")
    walk_front_2.save(frames_dir / "walk-front-2.png")
    walk_back_1.save(frames_dir / "walk-back-1.png")
    walk_back_2.save(frames_dir / "walk-back-2.png")
    saved_frames["idle-back"].save(frames_dir / "idle-back-3q.png")
    walk_back_1.save(frames_dir / "walk-back-3q-1.png")
    walk_back_2.save(frames_dir / "walk-back-3q-2.png")

    print(f"Extracted {avatar_id}: portrait + 15 frames in {frames_dir}")


def main() -> None:
    for avatar_id, paths in AVATAR_SOURCES.items():
        process_avatar(avatar_id, paths["portrait"], paths["sheet"])


if __name__ == "__main__":
    main()
