#!/usr/bin/env python3
"""
生成应用图标（build/icon.icns 与 build/icon.png）。

图标：白色底板上，用黑线画一个简单的本子（外框 + 左侧一道书脊线），封面正中一个红色圆点——
像一面日本国旗。“日本”取自“日记本”，扩展名 .jp 也和它呼应。

每个尺寸单独绘制（不是把大图缩小）：小尺寸下线条至少保留约一个像素宽，不至于糊掉。
只在需要重新生成图标时运行：python3 tools/make_icon.py [--preview 目录]
依赖 Pillow 以及 macOS 自带的 iconutil。
"""

import math
import os
import shutil
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "build")

# ---- 设计（以 1024 × 1024 的画布为单位）---------------------------------------
CANVAS = 1024
PLATE = 824  # macOS 图标规范：1024 画布里居中一块 824 的底板
PLATE_EXP = 5.2  # 底板轮廓用超椭圆 |x|^n + |y|^n = 1 近似系统图标那种连续曲率的圆角
SHADOW = dict(dy=12, blur=14, alpha=90)  # 底板下方的投影

INK = (48, 48, 48)  # 线条：深灰近黑
RED = (172, 35, 50)  # 圆点：取自设计草图
PAPER = (255, 255, 255)

BOOK_W, BOOK_H = 570, 636  # 本子外框（含线宽），居中
BOOK_RADIUS = 56  # 外框外沿的圆角
LINE = 20  # 外框线宽
SPINE_X = 97  # 书脊线中心到外框左外沿的距离
SPINE = 14  # 书脊线宽
DOT = 310  # 圆点直径；水平方向居于书脊线和外框右边之间，垂直方向居中

# 小尺寸下线条的最小宽度（单位：目标像素）
MIN_LINE_PX = 1.0
MIN_SPINE_PX = 0.85


def superellipse(cx: float, cy: float, half: float, n: float, steps: int = 1440):
    pts = []
    for i in range(steps):
        t = 2 * math.pi * i / steps
        c, s = math.cos(t), math.sin(t)
        x = half * math.copysign(abs(c) ** (2 / n), c)
        y = half * math.copysign(abs(s) ** (2 / n), s)
        pts.append((cx + x, cy + y))
    return pts


def render(px: int) -> Image.Image:
    """
    画一张 px × px 的图标：在放大 ss 倍的画布上画，再按覆盖面积缩小（BOX），边缘干净、不起振铃。
    小尺寸（≤ 128）时把本子的边和线对齐到整像素，线条才是实的。
    """
    ss = 4 if px >= 512 else max(4, min(16, 2048 // px))
    S = px * ss
    k = px / CANVAS  # 设计单位 → 目标像素
    c = px / 2

    # ---- 本子的几何（目标像素）----
    line = max(LINE * k, MIN_LINE_PX)
    spine = max(SPINE * k, MIN_SPINE_PX)
    left, right = c - BOOK_W * k / 2, c + BOOK_W * k / 2
    top, bottom = c - BOOK_H * k / 2, c + BOOK_H * k / 2
    spine_left = left + SPINE_X * k - spine / 2
    if px <= 128:
        line, spine = max(1, round(line)), max(1, round(spine))
        left, right, top, bottom = round(left), round(right), round(top), round(bottom)
        spine_left = round(spine_left)
    radius = BOOK_RADIUS * k
    cover_left, cover_right = spine_left + spine, right - line
    dot_x, dot_r = (cover_left + cover_right) / 2, DOT * k / 2

    # ---- 在放大的画布上画（坐标 × ss）----
    def box(x0: float, y0: float, x1: float, y1: float) -> list:
        """目标像素里的 [x0, x1) × [y0, y1) → 画布上 PIL 的闭区间坐标。"""
        return [x0 * ss, y0 * ss, x1 * ss - 1, y1 * ss - 1]

    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    half = PLATE * k / 2 * ss

    # 投影
    shadow = Image.new("L", (S, S), 0)
    ImageDraw.Draw(shadow).polygon(superellipse(c * ss, (c + SHADOW["dy"] * k) * ss, half, PLATE_EXP), fill=SHADOW["alpha"])
    shadow = shadow.filter(ImageFilter.GaussianBlur(SHADOW["blur"] * k * ss))
    img.paste((0, 0, 0, 255), (0, 0), shadow)

    # 白色底板
    plate = Image.new("L", (S, S), 0)
    ImageDraw.Draw(plate).polygon(superellipse(c * ss, c * ss, half, PLATE_EXP), fill=255)
    img.paste(PAPER + (255,), (0, 0), plate)

    d = ImageDraw.Draw(img)
    # 本子外框：外沿圆角矩形减去内沿圆角矩形
    d.rounded_rectangle(box(left, top, right, bottom), radius * ss, fill=INK + (255,))
    d.rounded_rectangle(box(left + line, top + line, right - line, bottom - line), max(radius - line, 0) * ss, fill=PAPER + (255,))
    # 书脊线（上下接到外框上）
    d.rectangle(box(spine_left, top + line / 2, spine_left + spine, bottom - line / 2), fill=INK + (255,))
    # 红色圆点：书脊线和外框右边之间的正中，上下居中
    d.ellipse(box(dot_x - dot_r, c - dot_r, dot_x + dot_r, c + dot_r), fill=RED + (255,))

    return img.resize((px, px), Image.BOX)


ICONSET = [(16, 1), (16, 2), (32, 1), (32, 2), (128, 1), (128, 2), (256, 1), (256, 2), (512, 1), (512, 2)]


def main() -> int:
    if len(sys.argv) == 3 and sys.argv[1] == "--preview":
        # 只出预览图，不动 build/
        out = sys.argv[2]
        os.makedirs(out, exist_ok=True)
        for px in (16, 32, 64, 128, 256, 512, 1024):
            render(px).save(os.path.join(out, f"icon_{px}.png"))
        print("wrote previews to", out)
        return 0

    os.makedirs(OUT, exist_ok=True)
    cache = {}

    def get(px: int) -> Image.Image:
        if px not in cache:
            cache[px] = render(px)
        return cache[px]

    png = os.path.join(OUT, "icon.png")
    get(1024).save(png)

    iconset = os.path.join(OUT, "icon.iconset")
    shutil.rmtree(iconset, ignore_errors=True)
    os.makedirs(iconset)
    for base, scale in ICONSET:
        name = f"icon_{base}x{base}{'@2x' if scale == 2 else ''}.png"
        get(base * scale).save(os.path.join(iconset, name))
    subprocess.run(["iconutil", "-c", "icns", iconset, "-o", os.path.join(OUT, "icon.icns")], check=True)
    shutil.rmtree(iconset)
    print("wrote", png, "and icon.icns")
    return 0


if __name__ == "__main__":
    sys.exit(main())
