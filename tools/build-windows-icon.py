"""Encode the user's original square artwork as a multi-size Windows icon."""

from pathlib import Path

from PIL import Image


ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets" / "xiaox" / "icon-source.jpeg"
OUTPUT = ROOT / "assets" / "xiaox" / "studio.ico"

with Image.open(SOURCE) as image:
    if image.width != image.height:
        raise ValueError("The icon source must be square")
    image.convert("RGBA").save(OUTPUT, format="ICO", sizes=[(size, size) for size in (16, 24, 32, 48, 64, 128, 256)])
print(OUTPUT)
