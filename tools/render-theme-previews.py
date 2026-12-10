"""Build Windows-compatible previews from the original bundled theme artwork.

Requires Pillow with WebP support. The generated files are checked in so neither
the Windows executable nor its build needs Python at runtime.
"""

import hashlib
import json
from pathlib import Path

from PIL import Image, ImageOps


ROOT = Path(__file__).resolve().parent.parent
DESTINATION = ROOT / "assets" / "windows-previews"
SIZE = (480, 300)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    DESTINATION.mkdir(parents=True, exist_ok=True)
    previews = []
    for manifest_path in sorted((ROOT / "themes").glob("*/theme.json")):
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        theme_id = manifest["id"]
        if manifest_path.parent.name != theme_id:
            raise ValueError("Theme directory and identifier differ")
        source = (manifest_path.parent / manifest["hero"]).resolve(strict=True)
        source.relative_to(manifest_path.parent.resolve())
        if source.is_symlink() or manifest_path.parent.is_symlink():
            raise ValueError("Theme artwork must not be a link")
        preview = DESTINATION / (theme_id + ".png")
        focus = manifest.get("previewFocus", {})
        centering = tuple(max(0, min(100, float(focus.get(axis, 50)))) / 100 for axis in ("x", "y"))
        with Image.open(source) as original:
            image = ImageOps.fit(ImageOps.exif_transpose(original).convert("RGB"), SIZE, Image.Resampling.LANCZOS, centering=centering)
            image.save(preview, format="PNG", optimize=True)
        previews.append({
            "id": theme_id,
            "sourcePath": source.relative_to(ROOT).as_posix(),
            "sourceSha256": digest(source),
            "previewPath": preview.relative_to(ROOT).as_posix(),
            "previewSha256": digest(preview),
            "width": SIZE[0],
            "height": SIZE[1],
        })
    index = {"schemaVersion": 1, "width": SIZE[0], "height": SIZE[1], "themes": previews}
    (DESTINATION / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"themes": len(previews), "width": SIZE[0], "height": SIZE[1], "destination": str(DESTINATION)}))


if __name__ == "__main__":
    main()
