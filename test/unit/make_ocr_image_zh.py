# Makes a PNG with known PRINTED Chinese text for the OCR unit test.
# Usage: python3 make_ocr_image_zh.py <output-path>
# All code, comments, log messages and docs in this project are English only.

import sys

from PIL import Image, ImageDraw, ImageFont

out_path = sys.argv[1]
font = ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 48)
img = Image.new("RGB", (900, 300), "white")
draw = ImageDraw.Draw(img)
draw.text((30, 30), "游泳训练", fill="black", font=font)
draw.text((30, 110), "星期一 6:00", fill="black", font=font)
draw.text((30, 190), "游泳池 B", fill="black", font=font)
img.save(out_path, "PNG")
