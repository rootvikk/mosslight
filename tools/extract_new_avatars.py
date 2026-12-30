"""Extract and align portrait + 15 directional 2x frames for the 4 new avatars.

Reads the generated portraits and 2x4 sprite sheets from the artifact
directory, removes the white background cleanly via edge flood-fill + soft
anti-aliased matting (preserving interior cream/white markings), and saves:
  assets/characters/avatars/<id>/portrait.png
  assets/characters/avatars/<id>/character-sheet.png
  assets/characters/avatars/<id>/frames/*.png (140x220, logical 70x110)

Usage:
    python tools/extract_new_avatars.py
    python tools/extract_new_avatars.py --back-3q-only
    python tools/extract_new_avatars.py --import-back-3q red-panda=path/to/sheet.jpg
"""

import argparse
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

from clean_character_shadows import strip_baked_shadow

ROOT = Path(__file__).resolve().parent.parent
ARTIFACT_DIR = Path(
    r"C:\Users\Viraj\.gemini\antigravity-cli\brain\c2fe4dfc-7da8-41da-9d17-3ca0af0dce76"
)
AVATARS_DIR = ROOT / "assets" / "characters" / "avatars"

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
BACK_3Q_FRAME_NAMES = ["idle-back-3q", "walk-back-3q-1", "walk-back-3q-2"]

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


def _crop_and_measure_cell(
    cell_rgba: Image.Image, label: str
) -> tuple[Image.Image, float]:
    """Crop an RGBA cell to its non-transparent bounds and measure foot center-X."""
    bbox = cell_rgba.getbbox()
    if bbox is None:
        raise RuntimeError(f"Empty cell for {label}")

    cropped = cell_rgba.crop(bbox)
    alpha = np.array(cropped)[..., 3]
    h, w = alpha.shape

    foot_slice = alpha[max(0, int(h * 0.88)) :, :]
    xs = np.arange(w, dtype=np.float64)[None, :]
    weight = foot_slice.sum()
    foot_cx = float((foot_slice * xs).sum() / weight) if weight > 0 else w / 2.0
    return cropped, foot_cx


def _render_aligned_frame(
    cropped: Image.Image, foot_cx: float, scale: float, label: str
) -> Image.Image:
    """Scale and center a cropped pose onto the shared 2x frame canvas."""
    cw, ch = cropped.size
    nw = max(1, round(cw * scale))
    nh = max(1, round(ch * scale))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (OUT_W, OUT_H), (0, 0, 0, 0))
    paste_x = round(OUT_W / 2 - foot_cx * scale)
    paste_y = BASELINE_Y - nh
    if paste_x < 0 or paste_x + nw > OUT_W:
        raise RuntimeError(
            f"{label} overflows OUT_W={OUT_W}: paste_x={paste_x}, nw={nw}"
        )
    if paste_y < 0:
        raise RuntimeError(f"{label} overflows top edge: paste_y={paste_y}, nh={nh}")
    canvas.paste(resized, (paste_x, paste_y), resized)
    return canvas


def _find_horizontal_cell_bounds(
    sheet: Image.Image, count: int, white_thresh: int = 236, sat_thresh: int = 22
) -> list[tuple[int, int]]:
    """Split a horizontal sprite strip along empty whitespace gaps between poses."""
    if sheet.mode == "RGBA":
        alpha = np.array(sheet)[..., 3]
        cols = alpha.max(axis=0) > 12
    else:
        rgb = np.array(sheet.convert("RGB"), dtype=np.int16)
        lum = rgb.mean(axis=2)
        sat = rgb.max(axis=2) - rgb.min(axis=2)
        fg = (lum < white_thresh) | (sat > sat_thresh)
        cols = fg.any(axis=0)

    # Bridge tiny interior gaps (e.g., 1-4px separation between foot and shadow)
    cols = ndimage.binary_closing(cols, structure=np.ones(13, dtype=bool))
    labeled, n = ndimage.label(cols)
    spans: list[tuple[int, int]] = []
    for idx in range(1, n + 1):
        xs = np.where(labeled == idx)[0]
        if xs.size >= 16:
            spans.append((int(xs[0]), int(xs[-1]) + 1))

    if len(spans) != count:
        step = sheet.width // count
        return [(i * step, (i + 1) * step if i < count - 1 else sheet.width) for i in range(count)]

    cuts = [0]
    for i in range(count - 1):
        gap_mid = (spans[i][1] + spans[i + 1][0]) // 2
        cuts.append(gap_mid)
    cuts.append(sheet.width)
    return [(cuts[i], cuts[i + 1]) for i in range(count)]


def _target_back_3q_height(frames_dir: Path) -> int:
    """Target character height matching the avatar's existing idle-back / idle-side frames."""
    heights: list[int] = []
    for ref_name in ("idle-back.png", "idle-side.png"):
        ref_path = frames_dir / ref_name
        if ref_path.exists():
            bbox = Image.open(ref_path).getbbox()
            if bbox:
                heights.append(bbox[3] - bbox[1])
    if heights:
        return round(sum(heights) / len(heights))
    return TARGET_CHAR_H


def process_back_3q_sheet(avatar_id: str, sheet_src: Path | None = None) -> None:
    """Extract idle-back-3q, walk-back-3q-1, and walk-back-3q-2 from a 1x3 sheet."""
    out_root = AVATARS_DIR / avatar_id
    frames_dir = out_root / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)
    saved_sheet_path = out_root / "back-3q-sheet.png"

    src_path = sheet_src if sheet_src is not None else saved_sheet_path
    if not src_path.exists():
        raise FileNotFoundError(f"Missing back-3q sheet for {avatar_id}: {src_path}")

    sheet_img = Image.open(src_path)
    needs_bg_removal = sheet_img.mode != "RGBA"
    sw, sh = sheet_img.size
    bounds = _find_horizontal_cell_bounds(sheet_img, len(BACK_3Q_FRAME_NAMES))

    clean_sheet = Image.new("RGBA", (sw, sh), (0, 0, 0, 0)) if needs_bg_removal else None
    crops: list[tuple[str, Image.Image, float]] = []

    for name, (x0, x1) in zip(BACK_3Q_FRAME_NAMES, bounds):
        cell = sheet_img.crop((x0, 0, x1, sh))
        cell_rgba = remove_white_bg(cell) if needs_bg_removal else cell.convert("RGBA")
        if clean_sheet is not None:
            clean_sheet.paste(cell_rgba, (x0, 0), cell_rgba)
        cropped, foot_cx = _crop_and_measure_cell(cell_rgba, f"{avatar_id}/{name}")
        crops.append((name, cropped, foot_cx))

    if clean_sheet is not None:
        clean_sheet.save(saved_sheet_path)

    target_h = _target_back_3q_height(frames_dir)
    idle_crop_h = max(1, crops[0][1].height)
    scale = target_h / idle_crop_h

    for name, cropped, foot_cx in crops:
        canvas = _render_aligned_frame(cropped, foot_cx, scale, f"{avatar_id}/{name}")
        canvas = strip_baked_shadow(canvas)
        canvas.save(frames_dir / f"{name}.png")

    print(f"Extracted {avatar_id} back-3q frames ({len(crops)}) into {frames_dir}")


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

    # 2. Sprite sheet -> 8 core frames + derived vertical frames (+ back-3q if present)
    sheet_raw = Image.open(sheet_src).convert("RGB")
    sw, sh = sheet_raw.size
    cell_h = sh // 2

    # Save cleaned RGBA sheet for reference
    clean_sheet = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))

    crops: list[tuple[str, Image.Image, float]] = []
    max_h = 1

    for row in range(2):
        row_img = sheet_raw.crop((0, row * cell_h, sw, (row + 1) * cell_h))
        row_bounds = _find_horizontal_cell_bounds(row_img, 4)
        for col, (x0, x1) in enumerate(row_bounds):
            name = FRAME_NAMES[row][col]
            y0 = row * cell_h
            cell = sheet_raw.crop((x0, y0, x1, y0 + cell_h))
            cell_rgba = remove_white_bg(cell)
            clean_sheet.paste(cell_rgba, (x0, y0), cell_rgba)

            cropped, foot_cx = _crop_and_measure_cell(cell_rgba, f"{avatar_id}/{name}")
            max_h = max(max_h, cropped.height)
            crops.append((name, cropped, foot_cx))

    clean_sheet.save(out_root / "character-sheet.png")

    scale = TARGET_CHAR_H / max_h
    saved_frames: dict[str, Image.Image] = {}

    for name, cropped, foot_cx in crops:
        canvas = _render_aligned_frame(cropped, foot_cx, scale, f"{avatar_id}/{name}")
        canvas = strip_baked_shadow(canvas)
        canvas.save(frames_dir / f"{name}.png")
        saved_frames[name] = canvas

    # Derived vertical walk frames
    walk_front_1 = make_foot_lift_variant(saved_frames["idle-front"], "left")
    walk_front_2 = make_foot_lift_variant(saved_frames["idle-front"], "right")
    walk_back_1 = make_foot_lift_variant(saved_frames["idle-back"], "left")
    walk_back_2 = make_foot_lift_variant(saved_frames["idle-back"], "right")

    walk_front_1.save(frames_dir / "walk-front-1.png")
    walk_front_2.save(frames_dir / "walk-front-2.png")
    walk_back_1.save(frames_dir / "walk-back-1.png")
    walk_back_2.save(frames_dir / "walk-back-2.png")

    if (out_root / "back-3q-sheet.png").exists():
        process_back_3q_sheet(avatar_id)
    else:
        saved_frames["idle-back"].save(frames_dir / "idle-back-3q.png")
        walk_back_1.save(frames_dir / "walk-back-3q-1.png")
        walk_back_2.save(frames_dir / "walk-back-3q-2.png")

    print(f"Extracted {avatar_id}: portrait + 15 frames in {frames_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract avatar frames.")
    parser.add_argument(
        "--back-3q-only",
        action="store_true",
        help="Only extract 3/4 back frames from repo-local back-3q-sheet.png files.",
    )
    parser.add_argument(
        "--import-back-3q",
        action="append",
        default=[],
        metavar="AVATAR=PATH",
        help="Import a raw 1x3 back-3q sheet for AVATAR, clean it, and extract frames.",
    )
    args = parser.parse_args()

    imported: dict[str, Path] = {}
    for spec in args.import_back_3q:
        if "=" not in spec:
            raise ValueError(f"Expected AVATAR=PATH, got {spec!r}")
        avatar_id, path_str = spec.split("=", 1)
        imported[avatar_id] = Path(path_str)

    if imported:
        for avatar_id, src_path in imported.items():
            process_back_3q_sheet(avatar_id, src_path)
        return

    if args.back_3q_only or not ARTIFACT_DIR.exists():
        for avatar_id in AVATAR_SOURCES:
            process_back_3q_sheet(avatar_id)
        return

    for avatar_id, paths in AVATAR_SOURCES.items():
        process_avatar(avatar_id, paths["portrait"], paths["sheet"])


if __name__ == "__main__":
    main()
