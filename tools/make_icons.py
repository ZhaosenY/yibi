"""Generate the local app icons. Run from the project root: python tools/make_icons.py"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
OUT.mkdir(exist_ok=True)

SCALE = 2
SIZE = 512 * SCALE
CREAM = (244, 242, 235)
GREEN_TOP = (50, 107, 79)
GREEN_BOTTOM = (38, 83, 61)
INK = (255, 250, 240)

font_path = Path(r"C:\Windows\Fonts\msyhbd.ttc")
font = ImageFont.truetype(str(font_path), 420 * SCALE // 2)

canvas = Image.new("RGB", (SIZE, SIZE), CREAM)
mask = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(mask).rounded_rectangle(
    (112, 112, 912, 912),
    radius=210,
    fill=255,
)

gradient = Image.new("RGB", (SIZE, SIZE))
gradient_pixels = gradient.load()
for y in range(SIZE):
    t = y / max(1, SIZE - 1)
    color = tuple(
        round(GREEN_TOP[i] + (GREEN_BOTTOM[i] - GREEN_TOP[i]) * t) for i in range(3)
    )
    for x in range(SIZE):
        gradient_pixels[x, y] = color

canvas.paste(gradient, (0, 0), mask)
draw = ImageDraw.Draw(canvas)

bbox = draw.textbbox((0, 0), "¥", font=font)
text_w = bbox[2] - bbox[0]
text_h = bbox[3] - bbox[1]
text_x = (SIZE - text_w) / 2 - bbox[0]
text_y = (SIZE - text_h) / 2 - bbox[1] - 10 * SCALE
draw.text((text_x, text_y), "¥", font=font, fill=INK)

for size, name in (
    (512, "icon-512.png"),
    (192, "icon-192.png"),
    (180, "apple-touch-icon.png"),
    (32, "favicon-32.png"),
):
    icon = canvas.resize((size, size), Image.Resampling.LANCZOS)
    icon.save(OUT / name, optimize=True)
    print(f"wrote {OUT / name}")
