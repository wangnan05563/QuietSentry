#!/usr/bin/env python3
"""把 T08753 的 4K 毛发渲染图转成可复用的透明底品牌母版。

为什么单独一步：渲染图带浅灰摄影棚背景，直接当图标会出现灰底方块；
抠图只做一次、结果入库，后续所有尺寸都由母版缩放，避免每次构建重复抠图。
"""

import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EVIDENCE = os.path.join(ROOT, "docs", "evidence", "t08753")
OUT = os.path.join(ROOT, "assets", "brand", "fur")

SOURCES = {
    "logo-fur-pc-1024.png": "img-pc-logo-fur-4k-2026-12-11.png",
    "logo-fur-mark-1024.png": "img-android-logo-fur-4k-2026-12-11.png",
}


def cutout(path):
    im = Image.open(path).convert("RGB")
    w, h = im.size
    probe = im.copy()
    marker = (255, 0, 255)
    for xy in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        ImageDraw.floodfill(probe, xy, marker, thresh=60)
    p = np.asarray(probe)
    bg = (p[:, :, 0] == 255) & (p[:, :, 1] == 0) & (p[:, :, 2] == 255)

    alpha = np.where(bg, 0, 255).astype(np.uint8)

    # 地面投影不是 Logo 本体：按“彩色绒毛最后一行”截断，避免投影被一起抠进图标
    arr = np.asarray(im).astype(np.int16)
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    colored = ((g > r + 25) & (g > b + 4) & (g > 60)) | ((g < 60) & (r < 40) & (b < 55))
    rows = np.where(colored.sum(axis=1) > w * 0.03)[0]
    alpha[int(rows.max()) + 8:, :] = 0

    # 盾尖附近残留的灰色投影：低彩度 + 高亮度直接判为背景
    lum = arr.mean(axis=2)
    chroma = arr.max(axis=2) - arr.min(axis=2)
    bottom_zone = np.zeros_like(alpha, dtype=bool)
    bottom_zone[int(h * 0.72):, :] = True
    alpha[bottom_zone & (chroma < 20) & (lum > 150)] = 0

    a = Image.fromarray(alpha).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.7))
    rgba = im.convert("RGBA")
    rgba.putalpha(a)

    box = rgba.split()[3].getbbox()
    x0, y0, x1, y1 = box
    side = max(x1 - x0, y1 - y0)
    pad = int(side * 0.04)
    side += pad * 2
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    square = rgba.crop((cx - side // 2, cy - side // 2, cx + side // 2, cy + side // 2))
    return square.resize((1024, 1024), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    for name, src in SOURCES.items():
        dst = os.path.join(OUT, name)
        cutout(os.path.join(EVIDENCE, src)).save(dst, optimize=True)
        print(os.path.relpath(dst, ROOT), os.path.getsize(dst))


if __name__ == "__main__":
    main()
