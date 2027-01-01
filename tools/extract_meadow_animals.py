"""Extract 2x transparent sprite frames for the Meadow roaming animals.

Reads the 2x2 generated sprite sheets from `assets/raw/`:
  - meadow-rabbit-sheet.png   -> idle, nibble, hop-air, hop-land
  - meadow-songbird-sheet.png -> idle, peck, hop, flutter
  - meadow-mouse-sheet.png    -> idle, sniff, scurry-1, scurry-2

Removes the flat cream (#FAF6EA) background via border flood-fill + soft
anti-aliased matting (preserving interior cream markings), scales each species
uniformly to 2x game resolution, and aligns all 4 poses bottom-center in a
uniform per-species canvas under `assets/sprites/animals/<species>/<frame>.png`.

Usage:
    python tools/extract_meadow_animals.py
"""

from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "assets" / "raw"
OUT_DIR = ROOT / "assets" / "sprites" / "animals"

SHEETS = {
    "rabbit": {
        "src": RAW_DIR / "meadow-rabbit-sheet.png",
        "frames": ["idle", "nibble", "hop-air", "hop-land"],
        "target_idle_h": 88,  # 2x resolution (~44px logical height before runtime scale)
        "pad_x": 16,
        "pad_top": 14,
        "pad_bottom": 6,
    },
    "songbird": {
        "src": RAW_DIR / "meadow-songbird-sheet.png",
        "frames": ["idle", "peck", "hop", "flutter"],
        "target_idle_h": 68,
        "pad_x": 16,
        "pad_top": 18,
        "pad_bottom": 6,
    },
    "mouse": {
        "src": RAW_DIR / "meadow-mouse-sheet.png",
        "frames": ["idle", "sniff", "scurry-1", "scurry-2"],
        "target_idle_h": 56,
        "pad_x": 14,
        "pad_top": 12,
        "pad_bottom": 6,
    },
    "squirrel": {
        "src": RAW_DIR / "woods-squirrel-sheet.png",
        "frames": ["idle", "alert", "scurry-1", "scurry-2"],
        "target_idle_h": 76,
        "pad_x": 16,
        "pad_top": 14,
        "pad_bottom": 6,
    },
    "duck": {
        "src": RAW_DIR / "marsh-duck-sheet.png",
        "frames": ["idle", "waddle-1", "waddle-2", "swim"],
        "target_idle_h": 82,
        "pad_x": 16,
        "pad_top": 14,
        "pad_bottom": 6,
    },
    "lizard": {
        "src": RAW_DIR / "scrubland-lizard-sheet.png",
        "frames": ["idle", "bask", "dart-1", "dart-2"],
        "target_idle_h": 54,
        "pad_x": 16,
        "pad_top": 12,
        "pad_bottom": 6,
    },
    "hedgehog": {
        "src": RAW_DIR / "woods-hedgehog-sheet.png",
        "frames": ["idle", "curl", "waddle-1", "waddle-2"],
        "target_idle_h": 54,
        "pad_x": 14,
        "pad_top": 12,
        "pad_bottom": 6,
    },
    "turtle": {
        "src": RAW_DIR / "marsh-turtle-sheet.png",
        "frames": ["idle", "bask", "crawl-1", "swim"],
        "target_idle_h": 58,
        "pad_x": 16,
        "pad_top": 12,
        "pad_bottom": 6,
    },
}


def remove_cream_bg(img: Image.Image, lum_thresh: int = 228, sat_thresh: int = 30) -> Image.Image:
    """Flood-fill the flat cream background from cell borders and feather edges."""
    rgb = np.array(img.convert("RGB"), dtype=np.int16)
    h, w, _ = rgb.shape

    max_c = rgb.max(axis=2)
    min_c = rgb.min(axis=2)
    lum = rgb.mean(axis=2)
    is_bg_candidate = (lum >= lum_thresh) & ((max_c - min_c) <= sat_thresh)

    seed = np.zeros((h, w), dtype=bool)
    seed[0, :] = is_bg_candidate[0, :]
    seed[-1, :] = is_bg_candidate[-1, :]
    seed[:, 0] = is_bg_candidate[:, 0]
    seed[:, -1] = is_bg_candidate[:, -1]

    bg_mask = ndimage.binary_propagation(seed, mask=is_bg_candidate, structure=np.ones((3, 3)))
    fg_mask = ~bg_mask

    # Drop tiny stray specks outside the main animal silhouette
    labeled, n = ndimage.label(fg_mask, structure=np.ones((3, 3)))
    if n > 1:
        sizes = ndimage.sum(np.ones_like(labeled), labeled, range(1, n + 1))
        main_label = int(np.argmax(sizes)) + 1
        keep = np.zeros_like(fg_mask)
        for idx, sz in enumerate(sizes, start=1):
            if idx == main_label or sz > 60:
                keep |= labeled == idx
        fg_mask = keep

    # Anti-aliased alpha ramp along the silhouette boundary
    d_in = ndimage.distance_transform_edt(fg_mask)
    d_out = ndimage.distance_transform_edt(~fg_mask)
    sd = np.where(fg_mask, d_in - 0.5, -(d_out - 0.5))
    alpha = np.clip(0.5 + sd * 0.9, 0.0, 1.0)
    alpha[alpha < 0.05] = 0.0

    # Defringe light cream edge pixels by pulling RGB from nearest solid interior pixel
    solid_fg = d_in >= 2.0
    if solid_fg.any():
        ind = ndimage.distance_transform_edt(~solid_fg, return_distances=False, return_indices=True)
        edge_zone = (alpha > 0.0) & (d_in < 2.0) & (lum > 190)
        rgb_out = rgb.copy()
        rgb_out[edge_zone] = rgb[ind[0][edge_zone], ind[1][edge_zone]]
    else:
        rgb_out = rgb

    rgba = np.zeros((h, w, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(rgb_out, 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(rgba, mode="RGBA")


def extract_species(species: str, cfg: dict) -> None:
    src_path: Path = cfg["src"]
    if not src_path.exists():
        raise FileNotFoundError(f"Missing raw sheet: {src_path}")

    sheet = Image.open(src_path).convert("RGB")
    sw, sh = sheet.size
    hw, hh = sw // 2, sh // 2

    quadrants = [
        (0, 0, hw, hh),
        (hw, 0, sw, hh),
        (0, hh, hw, sh),
        (hw, hh, sw, sh),
    ]

    cropped_cells: list[tuple[str, Image.Image]] = []
    for name, box in zip(cfg["frames"], quadrants):
        cell = sheet.crop(box)
        rgba = remove_cream_bg(cell)
        bbox = rgba.getbbox()
        if bbox is None:
            raise RuntimeError(f"Empty frame extracted for {species}/{name}")
        cropped_cells.append((name, rgba.crop(bbox)))

    # Scale all 4 frames uniformly based on the idle frame height
    idle_h = cropped_cells[0][1].height
    scale = cfg["target_idle_h"] / float(idle_h)

    scaled_cells: list[tuple[str, Image.Image]] = []
    max_w = 0
    max_h = 0
    for name, img in cropped_cells:
        nw = max(1, round(img.width * scale))
        nh = max(1, round(img.height * scale))
        resized = img.resize((nw, nh), Image.LANCZOS)
        scaled_cells.append((name, resized))
        max_w = max(max_w, nw)
        max_h = max(max_h, nh)

    canvas_w = max_w + cfg["pad_x"] * 2
    canvas_h = max_h + cfg["pad_top"] + cfg["pad_bottom"]
    baseline_y = canvas_h - cfg["pad_bottom"]

    out_species_dir = OUT_DIR / species
    out_species_dir.mkdir(parents=True, exist_ok=True)

    for name, img in scaled_cells:
        canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        ox = (canvas_w - img.width) // 2
        oy = baseline_y - img.height
        canvas.paste(img, (ox, oy), img)
        out_path = out_species_dir / f"{name}.png"
        canvas.save(out_path)
        print(f"Saved {out_path.relative_to(ROOT)} ({canvas_w}x{canvas_h})")


def main() -> None:
    import sys
    targets = sys.argv[1:] if len(sys.argv) > 1 else list(SHEETS.keys())
    for species in targets:
        if species not in SHEETS:
            raise SystemExit(f"Unknown species: {species}")
        extract_species(species, SHEETS[species])


if __name__ == "__main__":
    main()
