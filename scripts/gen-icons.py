#!/usr/bin/env python3
"""从毛发 3D 渲染母版生成全部品牌图标与商店素材。

母版由 `scripts/make-fur-masters.py` 从 T08753 的 4K 渲染图抠出（透明底），
本脚本只负责按各平台规格排版、缩放、导出：Android 五档启动图标、自适应前景、
Play 商店图标、Windows/Tauri 图标源、README 品牌图与 GitHub 社交预览。

为什么不直接手放 4K 图：启动图标最小 48px，必须先留安全区、分密度导出；
商店图标又要求不透明方形，直接缩放会露出透明边。
"""

import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets", "brand")
FUR = os.path.join(ASSETS, "fur")
RES = os.path.join(ROOT, "app", "src", "main", "res")
STORE = os.path.join(ROOT, "store")
SITE = os.path.join(ROOT, "site", "privacy", "assets")
CONSOLE = os.path.join(ROOT, "console", "public")
FONT_DIR = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")

INK = (5, 16, 14, 255)
TEAL = (0, 191, 166, 255)
WHITE = (255, 255, 255, 255)

FUR_PC = os.path.join(FUR, "logo-fur-pc-1024.png")
FUR_MARK = os.path.join(FUR, "logo-fur-mark-1024.png")


def load(path, size=1024):
    return Image.open(path).convert("RGBA").resize((size, size), Image.LANCZOS)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def backplate(size, circle=False, color=INK, radius=0.22, ss=2):
    """圆角/圆形深色底板；图标视觉与旧版一致，只是前景换成毛发盾牌。"""
    w = size * ss
    canvas = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    if circle:
        d.ellipse((0, 0, w - 1, w - 1), fill=color)
    else:
        d.rounded_rectangle((0, 0, w - 1, w - 1), radius=int(w * radius), fill=color)

    glow = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for i in range(16, 0, -1):
        alpha = int(1.6 * i * i / 16)
        r = w * 0.44 * (i / 16)
        gd.ellipse((w / 2 - r, w / 2 - r + w * 0.06, w / 2 + r, w / 2 + r + w * 0.06),
                   fill=(0, 191, 166, alpha))
    canvas = Image.alpha_composite(canvas, glow)
    return canvas, w


def compose(size, art_path, scale, circle=False, plate=True, plate_color=INK, radius=0.22, ss=2):
    """把透明底毛发标记放到图标画布中央；plate=True 时先铺深色底板。"""
    if plate:
        canvas, w = backplate(size, circle=circle, color=plate_color, radius=radius, ss=ss)
    else:
        w = size * ss
        canvas = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    art = load(art_path, int(w * scale))
    offset = ((w - art.size[0]) // 2, (w - art.size[1]) // 2)
    canvas.alpha_composite(art, offset)
    return canvas.resize((size, size), Image.LANCZOS)


def save(image, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    image.save(path, optimize=True)
    print(f"  {os.path.relpath(path, ROOT)}  {image.size[0]}x{image.size[1]}")


def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()


def text(draw, xy, content, font_obj, fill, anchor="la"):
    draw.text(xy, content, font=font_obj, fill=fill, anchor=anchor)


def render_social_preview():
    """GitHub 社交预览：左侧品牌与卖点，右侧一台正在值守的手机示意。"""
    w, h = 1280, 640
    canvas = Image.new("RGBA", (w, h), INK)
    d = ImageDraw.Draw(canvas)
    for y in range(h):
        d.line((0, y, w, y), fill=lerp(INK, (8, 30, 26, 255), y / h))

    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for i in range(20, 0, -1):
        alpha = int(1.4 * i)
        r = w * 0.30 * (i / 20)
        gd.ellipse((w * 0.86 - r, h * 0.5 - r, w * 0.86 + r, h * 0.5 + r),
                   fill=(0, 191, 166, alpha))
    canvas = Image.alpha_composite(canvas, glow)

    mark = load(FUR_PC, 148)
    canvas.alpha_composite(mark, (128 - 74, 176 - 74))

    d = ImageDraw.Draw(canvas)
    bold = font(os.path.join(FONT_DIR, "msyhbd.ttc"), 64)
    regular = font(os.path.join(FONT_DIR, "msyh.ttc"), 30)
    small = font(os.path.join(FONT_DIR, "msyh.ttc"), 25)
    label = font(os.path.join(FONT_DIR, "segoeb.ttf"), 26)

    text(d, (232, 132), "静哨  QuietSentry", bold, WHITE)
    text(d, (234, 216), "把闲置 Android 设备变成一台私有摄像头", regular, (190, 210, 205, 255))
    text(d, (234, 282), "本地存储 · 局域网直连 · 无账号 · 不经过云端", small, TEAL)
    text(d, (234, 326), "lock the screen, keep watching.", label, (120, 160, 152, 255))

    # 手机示意：外框 + 屏幕内画面 + 底部状态，让预览图表达“它能做什么”而不只是品牌字
    px, py, pw, ph = 968, 128, 226, 412
    d.rounded_rectangle((px, py, px + pw, py + ph), radius=34, outline=(58, 82, 76, 255), width=3)
    d.rounded_rectangle((px + 12, py + 14, px + pw - 12, py + ph - 14), radius=24, fill=(2, 10, 9, 255))

    inner = Image.new("RGBA", (pw - 24, ph - 28), (0, 0, 0, 0))
    idraw = ImageDraw.Draw(inner)
    iw, ih = inner.size
    for y in range(ih):
        idraw.line((0, y, iw, y), fill=lerp((6, 26, 23, 255), (2, 12, 11, 255), y / ih))

    cx2, cy2 = iw * 0.5, ih * 0.46
    idraw.ellipse((cx2 - 52, cy2 - 52, cx2 + 52, cy2 + 52), outline=(255, 255, 255, 190), width=3)
    idraw.ellipse((cx2 - 20, cy2 - 20, cx2 + 20, cy2 + 20), fill=(0, 191, 166, 170))
    idraw.ellipse((iw * 0.08, ih * 0.08, iw * 0.14, ih * 0.14), fill=(76, 217, 100, 255))
    idraw.text((iw * 0.18, ih * 0.055), "值守中",
               font=font(os.path.join(FONT_DIR, "msyh.ttc"), 18),
               fill=WHITE)
    canvas.paste(inner, (px + 12, py + 14), inner)

    d.rounded_rectangle((px, py + ph - 82, px + pw, py + ph), radius=20, fill=(3, 20, 17, 235))
    d.rectangle((px + 1, py + ph - 82, px + 4, py + ph), fill=TEAL)
    small_label = font(os.path.join(FONT_DIR, "msyh.ttc"), 19)
    text(d, (px + 24, py + ph - 66), "侦测到移动", small_label, (225, 245, 240, 255))
    text(d, (px + 24, py + ph - 38), "已保存到本机", font(os.path.join(FONT_DIR, "msyh.ttc"), 17),
         (120, 170, 160, 255))

    d.line((80, h - 56, w - 80, h - 56), fill=(0, 191, 166, 70), width=2)
    text(d, (80, h - 40), "QuietSentry · Android 9+ · 无需账户 · 数据留在设备", small, (110, 145, 138, 255))

    save(canvas.convert("RGB"), os.path.join(ASSETS, "social-preview-1280x640.png"))


def main():
    os.makedirs(ASSETS, exist_ok=True)
    print("生成毛发版品牌资源")

    # 独立使用的品牌图：透明底毛发徽标，README 与社交图共用
    save(load(FUR_PC, 1024), os.path.join(ASSETS, "logo-1024.png"))
    save(load(FUR_PC, 1024), os.path.join(ASSETS, "logo-foreground-1024.png"))

    # Play 商店要求不透明方形图标：深底 + 毛发盾牌，与 Android 启动图标同一视觉
    store_icon = compose(512, FUR_MARK, 0.74, plate=True, radius=0.0)
    save(store_icon.convert("RGB"), os.path.join(ASSETS, "play-store-icon-512.png"))
    save(store_icon.convert("RGB"), os.path.join(STORE, "icon-512.png"))
    save(compose(512, FUR_MARK, 0.74, plate=True, radius=0.0).convert("RGB"),
         os.path.join(SITE, "icon.png"))

    # 传统启动图标：深色圆角方块 + 毛发盾牌；8+ 的自适应图标由 XML 组装
    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for name, size in densities.items():
        save(compose(size, FUR_MARK, 0.78), os.path.join(RES, f"mipmap-{name}", "ic_launcher.png"))
        save(compose(size, FUR_MARK, 0.74, circle=True),
             os.path.join(RES, f"mipmap-{name}", "ic_launcher_round.png"))
        # 自适应前景画布 108dp，图形收在中心 66dp 安全区：66/108 ≈ 0.61
        save(compose(int(size * 108 / 48), FUR_MARK, 0.60, plate=False),
             os.path.join(RES, f"mipmap-{name}", "ic_launcher_foreground.png"))

    # Tauri / Windows 图标源：透明底整枚徽标（NSIS、任务栏、开始菜单共用）
    save(load(FUR_PC, 1024), os.path.join(FUR, "icon-source-1024.png"))
    # Console 启动页：深色底上用盾形标记，不需要方形底板
    save(load(FUR_MARK, 256), os.path.join(CONSOLE, "brand-mark.png"))

    render_social_preview()


if __name__ == "__main__":
    main()

