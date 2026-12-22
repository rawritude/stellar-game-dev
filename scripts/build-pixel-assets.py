#!/usr/bin/env python3
"""
Reproducible pixel-art & transparent badge asset builder for HEX & DAGGER.

Reads reference artwork from apps/web/public/assets/ and outputs clean,
transparent, game-ready PNG sprites + manifest.json into apps/web/public/sprites/.

Also writes a visual contact sheet to /tmp/sprite-sheet-preview.png and runs
integrity checks (alpha corners, coverage, dimensions, vibrancy).

Usage:
    python3 scripts/build-pixel-assets.py
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = REPO_ROOT / "apps" / "web" / "public" / "assets"
OUT_DIR = REPO_ROOT / "apps" / "web" / "public" / "sprites"
PREVIEW_PATH = Path("/tmp/sprite-sheet-preview.png")

RGBA = Tuple[int, int, int, int]
OUTLINE = (27, 20, 41, 255)  # rich deep plum-navy chromatic outline
SHADOW = (20, 14, 38, 95)    # grounded soft contact shadow


def hex_rgba(h: str, a: int = 255) -> RGBA:
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def create_canvas(w: int, h: int) -> Image.Image:
    return Image.new("RGBA", (w, h), (0, 0, 0, 0))


def px(img: Image.Image, x: int, y: int, c: RGBA) -> None:
    if 0 <= x < img.width and 0 <= y < img.height and c[3] > 0:
        dst = img.getpixel((x, y))
        if c[3] == 255 or dst[3] == 0:
            img.putpixel((x, y), c)
        else:
            sa = c[3] / 255.0
            da = dst[3] / 255.0
            oa = sa + da * (1.0 - sa)
            r = int((c[0] * sa + dst[0] * da * (1.0 - sa)) / oa)
            g = int((c[1] * sa + dst[1] * da * (1.0 - sa)) / oa)
            b = int((c[2] * sa + dst[2] * da * (1.0 - sa)) / oa)
            img.putpixel((x, y), (r, g, b, int(oa * 255)))


def draw_grid(
    rows: List[str],
    palette: Dict[str, Optional[RGBA]],
    canvas: Optional[Image.Image] = None,
    ox: int = 0,
    oy: int = 0,
) -> Image.Image:
    if canvas is None:
        h = len(rows)
        w = max(len(r) for r in rows)
        canvas = create_canvas(w, h)
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            col = palette.get(ch)
            if col is not None:
                px(canvas, ox + x, oy + y, col)
    return canvas


def draw_ellipse(
    img: Image.Image, cx: float, cy: float, rx: float, ry: float, c: RGBA
) -> None:
    for y in range(img.height):
        for x in range(img.width):
            nx = (x + 0.5 - cx) / rx
            ny = (y + 0.5 - cy) / ry
            if nx * nx + ny * ny <= 1.0:
                px(img, x, y, c)


def add_outline(img: Image.Image, color: RGBA = OUTLINE) -> Image.Image:
    """Adds a crisp 1px 4-neighbor chromatic outline around opaque pixels."""
    out = create_canvas(img.width, img.height)
    w, h = img.size
    for y in range(h):
        for x in range(w):
            if img.getpixel((x, y))[3] > 200:
                continue
            has_opaque_neighbor = False
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nx, ny = x + dx, y + dy
                if 0 <= nx < w and 0 <= ny < h and img.getpixel((nx, ny))[3] > 200:
                    has_opaque_neighbor = True
                    break
            if has_opaque_neighbor:
                out.putpixel((x, y), color)
    out.alpha_composite(img)
    return out


def add_shadow(img: Image.Image, cx: float, cy: float, rx: float, ry: float) -> Image.Image:
    sh = create_canvas(img.width, img.height)
    draw_ellipse(sh, cx, cy, rx, ry, SHADOW)
    sh.alpha_composite(img)
    return sh


def upscale(img: Image.Image, scale: int) -> Image.Image:
    return img.resize((img.width * scale, img.height * scale), Image.Resampling.NEAREST)


def sparkle(img: Image.Image, cx: int, cy: int, core: RGBA, halo: RGBA, big: bool = False) -> None:
    px(img, cx, cy, core)
    for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        px(img, cx + dx, cy + dy, halo)
    if big:
        for dx, dy in ((-2, 0), (2, 0), (0, -2), (0, 2)):
            px(img, cx + dx, cy + dy, (halo[0], halo[1], halo[2], 180))


# =============================================================================
# 1. CIRCULAR / HEX TRANSPARENT PORTRAIT BADGES (256x256)
# =============================================================================


def make_circular_badge(
    src_path: Path,
    dst_path: Path,
    center: Tuple[float, float],
    radius: float,
    out_size: int = 256,
    zoom_pad: float = 1.03,
) -> Image.Image:
    """Extracts a crisp anti-aliased circular badge hugging the brass ring."""
    src = Image.open(src_path).convert("RGBA")
    cx, cy = center
    half = radius * zoom_pad
    crop_box = (
        int(round(cx - half)),
        int(round(cy - half)),
        int(round(cx + half)),
        int(round(cy + half)),
    )
    cropped = src.crop(crop_box)
    w, h = cropped.size

    # Build supersampled anti-aliased circular mask (2x for ultra-clean edge)
    ss = 2
    mask = Image.new("L", (w * ss, h * ss), 0)
    md = ImageDraw.Draw(mask)
    mcx = w * ss / 2.0
    mcy = h * ss / 2.0
    # Slight inner inset (1.0px source) trims dark blue outer halo cleanly
    mr = (radius / half) * (w * ss / 2.0)
    md.ellipse((mcx - mr, mcy - mr, mcx + mr, mcy + mr), fill=255)
    mask = mask.resize((w, h), Image.Resampling.LANCZOS)

    cropped.putalpha(mask)
    # Trim pure-empty pixels symmetrically then resize cleanly
    badge = cropped.resize((out_size, out_size), Image.Resampling.LANCZOS)

    # Subtle outer warm-gold anti-aliased rim accent so the badge pops on dark HUD
    ring = Image.new("RGBA", (out_size * 2, out_size * 2), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ring)
    r_outer = (radius / half) * out_size
    pad_ring = out_size - r_outer
    rd.ellipse(
        (pad_ring - 1.5, pad_ring - 1.5, out_size * 2 - pad_ring + 1.5, out_size * 2 - pad_ring + 1.5),
        outline=(38, 26, 22, 160),
        width=3,
    )
    ring = ring.resize((out_size, out_size), Image.Resampling.LANCZOS)
    final = create_canvas(out_size, out_size)
    final.alpha_composite(ring)
    final.alpha_composite(badge)
    final.save(dst_path)
    return final


def make_hex_emblem(
    src_path: Path, dst_path: Path, out_size: int = 256
) -> Image.Image:
    """Extracts emblem.jpg with a clean pointy-top hexagon mask hugging the brass frame."""
    src = Image.open(src_path).convert("RGBA")
    w, h = src.size

    # Crop tight around the emblem artwork (measured hexagon bounds ~192..828, 148..880)
    cx, cy = 510.0, 513.0
    rx = 368.0
    ry = 382.0
    # Regular pointy-top hexagon vertices matched to the illustrated frame
    half_crop = 408.0
    crop_box = (
        int(round(cx - half_crop)),
        int(round(cy - half_crop)),
        int(round(cx + half_crop)),
        int(round(cy + half_crop)),
    )
    cropped = src.crop(crop_box)
    cw, ch = cropped.size

    # Build supersampled pointy-top hexagon mask
    ss = 2
    mask = Image.new("L", (cw * ss, ch * ss), 0)
    md = ImageDraw.Draw(mask)
    mcx, mcy = cw * ss / 2.0, ch * ss / 2.0
    # Match outer chamfered vertices of the brass hex frame
    scale_x = (330.0 / half_crop) * (cw * ss / 2.0)
    scale_y = (375.0 / half_crop) * (ch * ss / 2.0)
    # Pointy-top hex vertices: top, top-right, bottom-right, bottom, bottom-left, top-left
    pts = [
        (mcx, mcy - scale_y),
        (mcx + scale_x * 0.99, mcy - scale_y * 0.50),
        (mcx + scale_x * 0.99, mcy + scale_y * 0.50),
        (mcx, mcy + scale_y),
        (mcx - scale_x * 0.99, mcy + scale_y * 0.50),
        (mcx - scale_x * 0.99, mcy - scale_y * 0.50),
    ]
    md.polygon(pts, fill=255)
    # Slight roundness on corners so brass corner plates remain lush
    mask = mask.filter(ImageFilter.GaussianBlur(radius=1.0))
    mask = mask.resize((cw, ch), Image.Resampling.LANCZOS)

    # Also allow bright non-background sword pommel/sparkles inside a slightly wider hex
    bright_mask = Image.new("L", (cw, ch), 0)
    src_rgb = cropped.convert("RGB")
    bp = bright_mask.load()
    sp = src_rgb.load()
    for y in range(ch):
        for x in range(cw):
            r, g, b = sp[x, y]
            dx = (x - cw / 2.0) / (cw / 2.0)
            dy = (y - ch / 2.0) / (ch / 2.0)
            if dx * dx + dy * dy < 0.96:
                dist_bg = math.sqrt((r - 32) ** 2 + (g - 32) ** 2 + (b - 72) ** 2)
                lum = r + g + b
                # Keep only clearly glowing foreground elements (sword pommel, tip, bright cyan/pink sparks)
                if dist_bg > 85 and lum > 330:
                    bp[x, y] = min(255, int((dist_bg - 85) * 6.0))
    bright_mask = bright_mask.filter(ImageFilter.GaussianBlur(radius=0.5))

    # Merge masks: crisp hex core + foreground popping sword/sparkles
    mp = mask.load()
    for y in range(ch):
        for x in range(cw):
            v = max(mp[x, y], bp[x, y])
            mp[x, y] = v

    cropped.putalpha(mask)
    badge = cropped.resize((out_size, out_size), Image.Resampling.LANCZOS)
    badge.save(dst_path)
    return badge


# =============================================================================
# 2. PIXEL-QUANTIZED REFERENCE SPRITES (keep-lv2, rift-t2, loot-chest)
# =============================================================================


def quantize_reference_sprite(
    src_path: Path,
    dst_path: Path,
    canvas_px: int = 64,
    out_scale: int = 2,
    colors: int = 44,
    bottom_align: bool = False,
    padding: int = 2,
    saturation: float = 1.12,
    contrast: float = 1.06,
) -> Image.Image:
    """
    Converts a transparent reference PNG into a crisp, chunky, quantized
    pixel-art sprite aligned with the hand-crafted sprite scale.
    """
    src = Image.open(src_path).convert("RGBA")
    bbox = src.getbbox()
    if bbox:
        src = src.crop(bbox)

    # Boost vibrancy slightly so it pops alongside our playful sprites
    rgb = Image.new("RGB", src.size, (0, 0, 0))
    rgb.paste(src, mask=src.split()[3])
    rgb = ImageEnhance.Color(rgb).enhance(saturation)
    rgb = ImageEnhance.Contrast(rgb).enhance(contrast)
    r, g, b = rgb.split()
    src = Image.merge("RGBA", (r, g, b, src.split()[3]))

    # Fit cleanly inside canvas_px with padding
    avail = canvas_px - padding * 2
    scale = min(avail / src.width, avail / src.height)
    nw = max(1, int(round(src.width * scale)))
    nh = max(1, int(round(src.height * scale)))

    # Premultiplied-style resize to avoid dark fringes
    # Downsample RGB and Alpha cleanly
    small_alpha = src.split()[3].resize((nw, nh), Image.Resampling.BOX)
    # Sharpen alpha to crisp pixel-art binary mask
    small_alpha = small_alpha.point(lambda a: 255 if a >= 110 else 0)

    small_rgb = rgb.resize((nw, nh), Image.Resampling.BOX)
    # Quantize RGB only across opaque pixels using a median-cut palette (no dither)
    pal_img = small_rgb.quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    quant_rgb = pal_img.convert("RGB")
    quant_rgba = Image.merge("RGBA", (*quant_rgb.split(), small_alpha))

    # Zero out transparent pixels completely
    qp = quant_rgba.load()
    for y in range(nh):
        for x in range(nw):
            if qp[x, y][3] == 0:
                qp[x, y] = (0, 0, 0, 0)

    canvas = create_canvas(canvas_px, canvas_px)
    ox = (canvas_px - nw) // 2
    oy = (canvas_px - nh - padding) if bottom_align else (canvas_px - nh) // 2
    canvas.alpha_composite(quant_rgba, (ox, oy))

    final = upscale(canvas, out_scale)
    final.save(dst_path)
    return final


# =============================================================================
# 3. HAND-CRAFTED 32x32 PLAYFUL MONSTER SPRITES (upscaled 4x -> 128x128)
# =============================================================================


def build_shellbasher(frame: int = 0) -> Image.Image:
    """Chunky turquoise tortoise-goblin with brass helm & big round wooden shield."""
    c = create_canvas(32, 32)
    bob = -1 if frame == 1 else 0
    shield_bob = -1 if frame == 1 else 0

    pal = {
        ".": None,
        "O": OUTLINE,
        # Turquoise skin
        "t": hex_rgba("#5be3d0"),
        "T": hex_rgba("#2dc7b8"),
        "d": hex_rgba("#198d88"),
        "s": hex_rgba("#126564"),
        # Shell
        "H": hex_rgba("#4fa37a"),
        "h": hex_rgba("#2b725c"),
        "e": hex_rgba("#e8dfb8"),
        # Belly
        "B": hex_rgba("#e9efca"),
        "b": hex_rgba("#c7d1a0"),
        # Brass helm & trim
        "G": hex_rgba("#ffe17d"),
        "g": hex_rgba("#f0b53a"),
        "a": hex_rgba("#b8751d"),
        "A": hex_rgba("#7f4c12"),
        # Wooden shield
        "W": hex_rgba("#b97640"),
        "w": hex_rgba("#8e542a"),
        "u": hex_rgba("#64391a"),
        # Eyes / teeth
        "E": hex_rgba("#ffffff"),
        "k": hex_rgba("#1b1429"),
    }

    body = create_canvas(32, 32)
    # Tortoise shell on back (left side)
    shell_rows = [
        "....OO..........",
        "..OOHHO.........",
        ".OHheHHO........",
        "OHTehhHO........",
        "OHhehhHO........",
        "OHTehhHO........",
        ".OHhhhO.........",
        "..OhhhO.........",
        "...OOO..........",
    ]
    draw_grid(shell_rows, pal, body, ox=2, oy=12 + bob)

    # Chunky stubby feet
    feet_y = 26 if frame == 0 else 25
    feet_rows = [
        "..TTT..TTT..",
        ".tTTd..tTTd.",
        ".ETTd..ETTd.",
    ]
    draw_grid(feet_rows, pal, body, ox=7, oy=feet_y)

    # Belly & torso
    draw_ellipse(body, 14.5, 21.5 + bob, 6.2, 5.2, pal["T"])
    draw_ellipse(body, 15.0, 22.0 + bob, 4.4, 3.8, pal["B"])
    for x in range(12, 19):
        px(body, x, 21 + bob, pal["b"])
        px(body, x, 24 + bob, pal["b"])

    # Left chunky arm & claws
    arm_rows = [
        ".tT.",
        "TTd.",
        "tTd.",
        "Ed..",
    ]
    draw_grid(arm_rows, pal, body, ox=7, oy=18 + bob)

    # Leather shoulder pauldron
    pauld = [
        ".GG.",
        "gwwg",
        "aAAa",
    ]
    draw_grid(pauld, pal, body, ox=7, oy=15 + bob)

    # Head + goblin ears
    draw_ellipse(body, 16.0, 13.0 + bob, 6.3, 4.8, pal["T"])
    draw_ellipse(body, 15.5, 11.5 + bob, 4.5, 2.5, pal["t"])
    # Ears
    ear_l = [
        "tTd",
        ".Td",
    ]
    draw_grid(ear_l, pal, body, ox=7, oy=10 + bob)
    ear_r = [
        "dTt",
        "dT.",
    ]
    draw_grid(ear_r, pal, body, ox=22, oy=10 + bob)

    # Cute grumpy face
    face_rows = [
        "EE..EE",
        "Ek..kE",
        ".d..d.",
        "EddddE",
    ]
    draw_grid(face_rows, pal, body, ox=13, oy=12 + bob)
    # Little brow furrow
    px(body, 14, 11 + bob, pal["d"])
    px(body, 15, 12 + bob, pal["d"])
    px(body, 17, 12 + bob, pal["d"])
    px(body, 18, 11 + bob, pal["d"])
    # Tiny upward tusks
    px(body, 13, 15 + bob, pal["E"])
    px(body, 18, 15 + bob, pal["E"])

    # Domed brass Roman helm with chunky crest fin & riveted brim
    helm_rows = [
        "......GGa.....",
        ".....gGGga....",
        "...ggGGggaA...",
        "..gGGGGGGgga..",
        ".aGGGGgggggaa.",
        ".agGgggggggaa.",
        "aGGgGGgGGgGGga",
        "aAAaAAaAAaAAaa",
    ]
    draw_grid(helm_rows, pal, body, ox=9, oy=3 + bob)
    # Rivet highlights on brim
    for rx in (11, 14, 17, 20):
        px(body, rx, 9 + bob, pal["G"])
    # Side cheek guards
    px(body, 10, 11 + bob, pal["g"])
    px(body, 10, 12 + bob, pal["a"])
    px(body, 21, 11 + bob, pal["g"])
    px(body, 21, 12 + bob, pal["a"])

    # Big round wooden shield with brass rim & boss (right side)
    shield = create_canvas(32, 32)
    scx, scy = 22.0, 20.5 + shield_bob
    draw_ellipse(shield, scx, scy, 6.2, 6.8, pal["a"])
    draw_ellipse(shield, scx - 0.3, scy - 0.3, 5.8, 6.3, pal["g"])
    draw_ellipse(shield, scx, scy, 4.5, 5.0, pal["W"])
    # Wood plank stripes
    for y in range(16 + shield_bob, 26 + shield_bob):
        for x in (20, 24):
            if ((x + 0.5 - scx) / 4.5) ** 2 + ((y + 0.5 - scy) / 5.0) ** 2 <= 1.0:
                px(shield, x, y, pal["u"])
    # Highlight on rim
    px(shield, 18, 16 + shield_bob, pal["G"])
    px(shield, 19, 15 + shield_bob, pal["G"])
    px(shield, 20, 15 + shield_bob, pal["G"])
    # Center brass boss
    draw_ellipse(shield, scx, scy, 2.0, 2.2, pal["a"])
    draw_ellipse(shield, scx - 0.3, scy - 0.3, 1.5, 1.6, pal["G"])
    # Rim rivets
    for rx, ry in ((22, 14), (22, 26), (17, 20), (27, 20)):
        px(shield, rx, ry + shield_bob, pal["G"])

    body.alpha_composite(shield)
    outlined = add_outline(body)
    result = add_shadow(outlined, 16.0, 28.5, 9.5, 2.4)
    return upscale(result, 4)


def build_peepbow(frame: int = 0) -> Image.Image:
    """Round lime leafy owl-gremlin with big yellow eyes, hood & glowing arrow bow."""
    bob = -1 if frame == 1 else 0
    arrow_glow = 1 if frame == 1 else 0

    pal = {
        ".": None,
        # Lime owl feathers
        "l": hex_rgba("#aef06b"),
        "L": hex_rgba("#76d448"),
        "d": hex_rgba("#45a333"),
        "D": hex_rgba("#2d6f27"),
        # Hood & cloak
        "h": hex_rgba("#8bc34a"),
        "H": hex_rgba("#558b2f"),
        "p": hex_rgba("#38611f"),
        # Cream owl face
        "C": hex_rgba("#fffbe0"),
        "c": hex_rgba("#e8dfa8"),
        # Eyes & beak
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#f5a623"),
        "B": hex_rgba("#e0b278"),
        "b": hex_rgba("#9c7244"),
        "k": hex_rgba("#1b1429"),
        "W": hex_rgba("#ffffff"),
        # Wooden bow & quiver
        "M": hex_rgba("#a86e3b"),
        "m": hex_rgba("#754822"),
        # Glowing mint-cyan arrow
        "A": hex_rgba("#ffffff"),
        "a": hex_rgba("#72ffe8"),
        "g": hex_rgba("#1fd6b8"),
    }

    body = create_canvas(32, 32)
    # Quiver peeking behind left shoulder
    quiv = [
        "W..",
        ".m.",
        ".M.",
        ".m.",
        ".M.",
    ]
    draw_grid(quiv, pal, body, ox=4, oy=10 + bob)
    px(body, 6, 9 + bob, pal["W"])
    px(body, 3, 11 + bob, pal["c"])

    # Little owl feet
    fy = 26 if frame == 0 else 25
    feet = [
        ".yY..yY.",
        "Yby..Yby",
    ]
    draw_grid(feet, pal, body, ox=10, oy=fy)

    # Plump round leafy body
    draw_ellipse(body, 14.5, 19.5 + bob, 7.6, 7.4, pal["L"])
    draw_ellipse(body, 14.0, 21.5 + bob, 5.4, 4.6, pal["l"])
    # Scalloped leaf feathers on belly
    for fx, fy2 in ((11, 20), (14, 21), (17, 20), (12, 23), (15, 24), (17, 23)):
        px(body, fx, fy2 + bob, pal["d"])
    # Left leafy wing puff
    draw_ellipse(body, 7.5, 20.5 + bob, 2.2, 3.4, pal["d"])
    px(body, 7, 19 + bob, pal["L"])

    # Leafy hood + pointy goblin owl ears
    hood_rows = [
        "......HHH......",
        "....HHhhhHH....",
        "...HhhLhLhhH...",
        "..HhpHhhhHphH..",
        ".HhhHLLLLLHhhH.",
        "HhhpLLLLLLLpphH",
    ]
    draw_grid(hood_rows, pal, body, ox=7, oy=6 + bob)
    # Pointy ears poking out
    ear_l = [
        "Ll..",
        "LLd.",
        ".ldD",
    ]
    draw_grid(ear_l, pal, body, ox=4, oy=9 + bob)
    ear_r = [
        "..lL",
        ".dLL",
        "Ddl.",
    ]
    draw_grid(ear_r, pal, body, ox=20, oy=9 + bob)
    # Hood stitches
    px(body, 12, 7 + bob, pal["b"])
    px(body, 13, 8 + bob, pal["b"])
    px(body, 16, 7 + bob, pal["b"])

    # Cream heart-shaped owl face
    draw_ellipse(body, 12.2, 14.8 + bob, 3.2, 2.8, pal["C"])
    draw_ellipse(body, 16.8, 14.8 + bob, 3.2, 2.8, pal["C"])
    draw_ellipse(body, 14.5, 16.0 + bob, 4.2, 2.4, pal["C"])
    # Cute fluffy white-lime eyebrow tufts
    px(body, 9, 12 + bob, pal["l"])
    px(body, 10, 12 + bob, pal["C"])
    px(body, 19, 12 + bob, pal["C"])
    px(body, 20, 12 + bob, pal["l"])

    # Big expressive yellow eyes with shiny catchlight
    eye_l = [
        "kYY",
        "kYk",
        "yYk",
    ]
    eye_r = [
        "YYk",
        "kYk",
        "kYy",
    ]
    if frame == 0:
        draw_grid(eye_l, pal, body, ox=10, oy=13 + bob)
        draw_grid(eye_r, pal, body, ox=16, oy=13 + bob)
        px(body, 11, 13 + bob, pal["W"])
        px(body, 17, 13 + bob, pal["W"])
    else:
        # Happy wide twinkle
        draw_grid(eye_l, pal, body, ox=10, oy=13 + bob)
        draw_grid(eye_r, pal, body, ox=16, oy=13 + bob)
        px(body, 10, 13 + bob, pal["W"])
        px(body, 16, 13 + bob, pal["W"])

    # Cute tiny beak
    px(body, 14, 15 + bob, pal["B"])
    px(body, 15, 15 + bob, pal["b"])
    px(body, 14, 16 + bob, pal["b"])

    # Twig bow on right side
    bow_rows = [
        "Mm...",
        ".Mm..",
        "..Mm.",
        "...Mm",
        "...Mm",
        "...Mm",
        "...Mm",
        "...Mm",
        "..Mm.",
        ".Mm..",
        "Mm...",
    ]
    draw_grid(bow_rows, pal, body, ox=21, oy=11 + bob)
    # Bowstring
    for sy in range(12 + bob, 21 + bob):
        px(body, 21, sy, pal["c"])
    # Tiny bow leaf
    px(body, 23, 12 + bob, pal["l"])
    px(body, 24, 11 + bob, pal["L"])

    # Glowing emerald-cyan magic arrow!
    arrow_x = 18 + arrow_glow
    for ax in range(arrow_x, arrow_x + 9):
        px(body, ax, 17 + bob, pal["a"])
    px(body, arrow_x + 2, 17 + bob, pal["A"])
    # Arrowhead glow
    px(body, arrow_x + 9, 16 + bob, pal["g"])
    px(body, arrow_x + 9, 17 + bob, pal["A"])
    px(body, arrow_x + 9, 18 + bob, pal["g"])
    px(body, arrow_x + 10, 17 + bob, pal["a"])
    # Fletching
    px(body, arrow_x - 1, 16 + bob, pal["a"])
    px(body, arrow_x - 1, 18 + bob, pal["a"])

    outlined = add_outline(body)
    result = add_shadow(outlined, 15.0, 28.5, 8.8, 2.3)
    return upscale(result, 4)


def build_fizzlewiz(frame: int = 0) -> Image.Image:
    """Fluffy bubblegum-purple imp under huge starry wizard hat with glowing cyan crystal."""
    bob = -1 if frame == 1 else 0
    crys_bob = -2 if frame == 1 else 0

    pal = {
        ".": None,
        # Bubblegum-purple fluff
        "p": hex_rgba("#e0aaff"),
        "P": hex_rgba("#c77dff"),
        "v": hex_rgba("#9d4edd"),
        "V": hex_rgba("#6a2c91"),
        # Tiny bat wings
        "w": hex_rgba("#8e44ad"),
        "m": hex_rgba("#c97b9b"),
        # Starry wizard hat
        "h": hex_rgba("#6d5cd6"),
        "H": hex_rgba("#483d9e"),
        "d": hex_rgba("#2f2673"),
        "b": hex_rgba("#9352cf"),
        # Gold stars
        "S": hex_rgba("#fff07c"),
        "s": hex_rgba("#f4b942"),
        # Face
        "W": hex_rgba("#ffffff"),
        "k": hex_rgba("#1b1429"),
        "M": hex_rgba("#591c34"),
        "r": hex_rgba("#ff6b8b"),
        # Floating cyan crystal
        "C": hex_rgba("#e0ffff"),
        "c": hex_rgba("#5ef2ff"),
        "q": hex_rgba("#1bb6d9"),
    }

    body = create_canvas(32, 32)

    # Little bat wings peeking from sides
    wing_l = [
        "ww.",
        "wmw",
        "w.w",
    ]
    wing_r = [
        ".ww",
        "wmw",
        "w.w",
    ]
    draw_grid(wing_l, pal, body, ox=6, oy=21 + bob)
    draw_grid(wing_r, pal, body, ox=22, oy=21 + bob)

    # Stubby purple feet
    fy = 26 if frame == 0 else 25
    draw_ellipse(body, 12.5, fy, 2.0, 1.5, pal["v"])
    draw_ellipse(body, 18.5, fy, 2.0, 1.5, pal["v"])
    px(body, 12, fy, pal["P"])
    px(body, 18, fy, pal["P"])

    # Fluffy round purple body
    draw_ellipse(body, 15.5, 20.5 + bob, 6.8, 6.0, pal["P"])
    draw_ellipse(body, 15.0, 19.0 + bob, 5.2, 4.0, pal["p"])
    # Fluffy fur tufts along sides
    for tx, ty in ((8, 19), (8, 22), (23, 19), (23, 22), (10, 25), (21, 25)):
        px(body, tx, ty + bob, pal["P"])
    for tx, ty in ((10, 24), (15, 25), (20, 24)):
        px(body, tx, ty + bob, pal["v"])

    # Raised cheerful arms
    px(body, 8, 18 + bob, pal["p"])
    px(body, 7, 17 + bob, pal["p"])
    px(body, 7, 18 + bob, pal["P"])
    px(body, 23, 18 + bob, pal["p"])
    px(body, 24, 17 + bob, pal["p"])
    px(body, 24, 18 + bob, pal["P"])

    # Goofy big eye + cheeky wink + wide toothy grin!
    eye = [
        "WWW",
        "WkW",
        "WWW",
    ]
    draw_grid(eye, pal, body, ox=11, oy=16 + bob)
    # Wink on right eye
    px(body, 17, 17 + bob, pal["k"])
    px(body, 18, 18 + bob, pal["k"])
    px(body, 19, 17 + bob, pal["k"])
    # Huge happy grin with pink tongue & fangs
    mouth_rows = [
        "WMMMMMW",
        "MMrrrMM",
        ".MMMMM.",
    ]
    draw_grid(mouth_rows, pal, body, ox=12, oy=20 + bob)
    px(body, 14, 20 + bob, pal["W"])
    px(body, 16, 20 + bob, pal["W"])

    # HUGE starry wizard hat (floppy tip bends right with dangling gold star!)
    hat_rows = [
        ".................hhhh...",
        "...............hhHHHHh..",
        ".............hhHSSHhHHh.",
        "............hHHhSSHhHHd.",
        "...........hhHHhhHHh.s..",
        "..........hHHhShHHh..S..",
        ".........hhHHhhhHHh.....",
        "........hHbHbbbbHHb.....",
        "....dddhhhhhhhhhhhhdd...",
        "..ddHHHhHSHhhhhhHhHHdd..",
        ".ddHHhhhhhhhHSHhhhhHHdd.",
        "..dddHHHHHHHHHHHHHHddd..",
    ]
    draw_grid(hat_rows, pal, body, ox=3, oy=3 + bob)
    # Little gold star sway on frame 1
    if frame == 1:
        px(body, 24, 7 + bob, (0, 0, 0, 0))
        px(body, 25, 7 + bob, pal["S"])
        px(body, 24, 8 + bob, pal["s"])

    # Floating glowing cyan crystal!
    crys = [
        ".C.",
        "Ccq",
        "cCq",
        "cq.",
        ".q.",
    ]
    draw_grid(crys, pal, body, ox=4, oy=12 + crys_bob)
    # Tiny golden spark on the right
    sparkle(body, 27, 13 + (0 if frame == 0 else -1), pal["W"], pal["S"], big=False)
    sparkle(body, 3, 14 + crys_bob, pal["W"], pal["c"], big=False)

    outlined = add_outline(body)
    result = add_shadow(outlined, 15.5, 28.5, 8.2, 2.2)
    return upscale(result, 4)


def build_stabnib(frame: int = 0) -> Image.Image:
    """Cheeky orange fox-goblin with giant ears, eyepatch & twin gleaming daggers."""
    bob = -1 if frame == 1 else 0
    dag_bob = -1 if frame == 1 else 0

    pal = {
        ".": None,
        # Fox orange fur
        "o": hex_rgba("#ffad5c"),
        "O": hex_rgba("#ff7b2c"),
        "d": hex_rgba("#d9531e"),
        "D": hex_rgba("#9c3314"),
        # Cream snout / belly
        "C": hex_rgba("#fff3cf"),
        "c": hex_rgba("#f0d49a"),
        # Leather vest / belt / patch
        "L": hex_rgba("#9c6b43"),
        "l": hex_rgba("#6e472a"),
        "k": hex_rgba("#1b1429"),
        "G": hex_rgba("#ffd65c"),
        # Eyes / grin
        "Y": hex_rgba("#ffe44d"),
        "W": hex_rgba("#ffffff"),
        "M": hex_rgba("#5a1f28"),
        "r": hex_rgba("#ff6b81"),
        # Gleaming twin daggers
        "S": hex_rgba("#ffffff"),
        "s": hex_rgba("#b8f0ff"),
        "q": hex_rgba("#5ca8cc"),
    }

    body = create_canvas(32, 32)

    # Giant cheeky fox ears!
    ear_l = [
        "DO......",
        "dOo.....",
        "dOCOo...",
        "dOCCOO..",
        ".dOOCO..",
    ]
    ear_r = [
        "......OD",
        ".....oOd",
        "...oOCOd",
        "..OOCCOd",
        "..OCOOd.",
    ]
    draw_grid(ear_l, pal, body, ox=6, oy=6 + bob)
    draw_grid(ear_r, pal, body, ox=18, oy=6 + bob)
    # Silver hoop earrings
    px(body, 6, 11 + bob, pal["s"])
    px(body, 25, 11 + bob, pal["s"])

    # Little bushy feet
    fy = 26 if frame == 0 else 25
    draw_ellipse(body, 12.5, fy, 2.2, 1.5, pal["d"])
    draw_ellipse(body, 18.5, fy, 2.2, 1.5, pal["d"])
    px(body, 12, fy, pal["O"])
    px(body, 18, fy, pal["O"])

    # Torso & leather vest
    draw_ellipse(body, 15.5, 21.5 + bob, 5.2, 4.6, pal["O"])
    draw_ellipse(body, 15.5, 22.8 + bob, 3.3, 3.0, pal["C"])
    # Vest flanks
    for y in range(19 + bob, 24 + bob):
        px(body, 11, y, pal["L"])
        px(body, 12, y, pal["l"])
        px(body, 19, y, pal["l"])
        px(body, 20, y, pal["L"])
    # Belt & brass buckle
    for x in range(12, 20):
        px(body, x, 23 + bob, pal["l"])
    px(body, 15, 23 + bob, pal["G"])
    px(body, 16, 23 + bob, pal["G"])

    # Big spiky fox-goblin head
    draw_ellipse(body, 15.5, 13.5 + bob, 6.2, 5.0, pal["O"])
    draw_ellipse(body, 15.5, 11.2 + bob, 4.6, 2.5, pal["o"])
    # Spiky top hair tuft
    px(body, 14, 7 + bob, pal["o"])
    px(body, 15, 6 + bob, pal["o"])
    px(body, 16, 7 + bob, pal["O"])
    px(body, 17, 8 + bob, pal["o"])
    # Cheek fluff tufts
    px(body, 8, 14 + bob, pal["o"])
    px(body, 9, 15 + bob, pal["C"])
    px(body, 23, 14 + bob, pal["o"])
    px(body, 22, 15 + bob, pal["C"])

    # Cream muzzle
    draw_ellipse(body, 15.5, 16.0 + bob, 4.5, 2.4, pal["C"])
    # Eyes + bold diagonal eyepatch strap
    px(body, 11, 12 + bob, pal["k"])
    px(body, 12, 12 + bob, pal["k"])
    px(body, 13, 12 + bob, pal["k"])
    px(body, 14, 11 + bob, pal["k"])
    px(body, 15, 10 + bob, pal["k"])
    px(body, 16, 9 + bob, pal["k"])
    px(body, 12, 13 + bob, pal["Y"])
    px(body, 13, 13 + bob, pal["Y"])
    # Right eye big mischievous yellow
    px(body, 17, 12 + bob, pal["Y"])
    px(body, 18, 12 + bob, pal["Y"])
    px(body, 19, 12 + bob, pal["Y"])
    px(body, 17, 13 + bob, pal["Y"])
    px(body, 18, 13 + bob, pal["k"])
    px(body, 19, 13 + bob, pal["Y"])
    # Nose
    px(body, 15, 14 + bob, pal["k"])
    px(body, 16, 14 + bob, pal["k"])
    # Big toothy rogue grin
    grin = [
        "WMMMMMW",
        "MWrrrWM",
    ]
    draw_grid(grin, pal, body, ox=12, oy=16 + bob)

    # Little fox arms holding out twin daggers
    px(body, 9, 20 + bob, pal["O"])
    px(body, 8, 20 + bob, pal["o"])
    px(body, 7, 20 + dag_bob, pal["o"])
    px(body, 22, 20 + bob, pal["O"])
    px(body, 23, 20 + bob, pal["o"])
    px(body, 24, 20 + dag_bob, pal["o"])

    # Twin gleaming connected daggers!
    dag_l = [
        "SS..",
        "sSq.",
        "sSS.",
        ".sSq",
        "GGGL",
        ".Ol.",
        ".G..",
    ]
    dag_r = [
        "..SS",
        ".qSs",
        ".SSs",
        "qSs.",
        "LGGG",
        ".lO.",
        "..G.",
    ]
    draw_grid(dag_l, pal, body, ox=4, oy=15 + dag_bob)
    draw_grid(dag_r, pal, body, ox=24, oy=15 + dag_bob)
    # Little blade glint sparkles
    if frame == 1:
        sparkle(body, 4, 13 + dag_bob, pal["W"], pal["s"], big=False)
        sparkle(body, 27, 13 + dag_bob, pal["W"], pal["s"], big=False)

    outlined = add_outline(body)
    result = add_shadow(outlined, 15.5, 28.5, 8.8, 2.2)
    return upscale(result, 4)


# =============================================================================
# 4. KEEP UPGRADE TIERS (lv1 & lv3 hand-crafted 32x32->4x, lv2 quantized ref)
# =============================================================================


def build_keep_lv1() -> Image.Image:
    """Cute chunky wooden palisade outpost with tiny flapping flag."""
    pal = {
        ".": None,
        # Grass tuft base
        "g": hex_rgba("#8ce04e"),
        "G": hex_rgba("#5cb837"),
        "d": hex_rgba("#3b8229"),
        "e": hex_rgba("#9c6b43"),
        "E": hex_rgba("#6e472a"),
        # Chunky timber logs
        "w": hex_rgba("#d99a5b"),
        "W": hex_rgba("#b3713a"),
        "u": hex_rgba("#7d4822"),
        "U": hex_rgba("#522e14"),
        # Cozy roof & door
        "r": hex_rgba("#f05a4a"),
        "R": hex_rgba("#bf3630"),
        "t": hex_rgba("#ffe07d"),
        # Stone path
        "s": hex_rgba("#cfd8dc"),
        "S": hex_rgba("#90a4ae"),
        # Warm window glow
        "Y": hex_rgba("#ffe97f"),
    }
    c = create_canvas(32, 32)
    # Ground base mound (isometric-ish chunky tile)
    draw_ellipse(c, 16.0, 25.0, 12.5, 4.5, pal["d"])
    draw_ellipse(c, 16.0, 24.0, 12.0, 4.2, pal["G"])
    draw_ellipse(c, 15.0, 23.2, 8.5, 2.8, pal["g"])
    # Dirt edge under mound
    for x in range(7, 25):
        px(c, x, 27, pal["E"])
        if 9 <= x <= 22:
            px(c, x, 28, pal["E"])
    for x in range(13, 19):
        px(c, x, 25, pal["s"])
        px(c, x, 26, pal["S"])

    # Back wooden watchtower
    tower = [
        "......t.....",
        "......rrR...",
        "......rR....",
        "......U.....",
        ".....rrr....",
        "...rrRRRr...",
        "..rRRRRRRr..",
        ".uWWWWWWWWu.",
        ".uwWYYYYWwU.",
        ".uwWWYYWWwU.",
        ".uwWWWWWWwU.",
        ".uWuuWWuuWU.",
    ]
    draw_grid(tower, pal, c, ox=10, oy=3)

    # Chunky palisade fence logs around front
    fence_cols = [
        (6, 15, 10), (8, 14, 11), (10, 15, 10),
        (12, 16, 9), (19, 16, 9), (21, 15, 10),
        (23, 14, 11), (25, 15, 10),
    ]
    for fx, fy, fh in fence_cols:
        # Pointed log tip
        px(c, fx, fy - 1, pal["w"])
        for dy in range(fh):
            px(c, fx, fy + dy, pal["w"] if (fx % 2 == 0) else pal["W"])
            px(c, fx + 1, fy + dy, pal["u"])
    # Crossbar beams
    for x in range(6, 14):
        px(c, x, 19, pal["U"])
        px(c, x, 22, pal["U"])
    for x in range(19, 27):
        px(c, x, 19, pal["U"])
        px(c, x, 22, pal["U"])

    # Cute arched wooden gate
    gate = [
        ".wWWWw.",
        "wWWuWWw",
        "wWWuWWw",
        "wWtutWw",
        "wWWuWWw",
    ]
    draw_grid(gate, pal, c, ox=12, oy=19)
    # Little shield emblem above gate
    px(c, 15, 17, pal["t"])
    px(c, 16, 17, pal["t"])
    px(c, 15, 18, pal["r"])
    px(c, 16, 18, pal["r"])

    # Wildflower accent
    px(c, 7, 25, pal["t"])
    px(c, 23, 25, pal["r"])

    outlined = add_outline(c)
    result = add_shadow(outlined, 16.0, 29.0, 12.0, 2.0)
    return upscale(result, 4)


def build_keep_lv3() -> Image.Image:
    """Grand gilded citadel keep with glowing arcane beacon spire & twin banners."""
    pal = {
        ".": None,
        # Base marble/grass plinth
        "g": hex_rgba("#6fd95b"),
        "G": hex_rgba("#3c9e44"),
        "m": hex_rgba("#efe7d8"),
        "M": hex_rgba("#d1c6b4"),
        "s": hex_rgba("#8e9eb5"),
        "S": hex_rgba("#52607a"),
        # Royal gold plating
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffc938"),
        "a": hex_rgba("#d98b1e"),
        "A": hex_rgba("#995810"),
        # Royal sapphire roofs
        "b": hex_rgba("#57b0ff"),
        "B": hex_rgba("#2b72db"),
        "n": hex_rgba("#1b4699"),
        # Arcane cyan beacon
        "C": hex_rgba("#ffffff"),
        "c": hex_rgba("#5ef2ff"),
        "q": hex_rgba("#00b8d9"),
        # Banners
        "r": hex_rgba("#ff5e7e"),
        "R": hex_rgba("#c92a54"),
    }
    c = create_canvas(32, 32)
    # Grand stone & turf plinth
    draw_ellipse(c, 16.0, 25.5, 13.5, 4.8, pal["S"])
    draw_ellipse(c, 16.0, 24.5, 13.0, 4.4, pal["M"])
    draw_ellipse(c, 16.0, 23.6, 11.5, 3.6, pal["m"])

    # Side towers (left & right) with sapphire spires and gilded trims
    side_tower = [
        "..y...",
        "..b...",
        ".bBn..",
        "bBBBn.",
        "yYYya.",
        ".mMs..",
        ".mYs..",
        ".mMs..",
        ".mMs..",
        ".SMs..",
    ]
    draw_grid(side_tower, pal, c, ox=3, oy=12)
    draw_grid(side_tower, pal, c, ox=23, oy=12)

    # Main central citadel body with golden arched arcane gate
    citadel = [
        "....yyyyyyyyy....",
        "...mMmMmMmMmMm...",
        "...mMYmMmMmYMm...",
        "...mMmMmMmMmMm...",
        "..yYYYYYYYYYYYy..",
        "..mMmMmYyYmMmMm..",
        "..mMsmycccymmsMm.",
        "..mMsmscCcsmsMm..",
        "..mMsmsqCqsmsMm..",
        "..mMmmyyyyymMmMm.",
    ]
    draw_grid(citadel, pal, c, ox=7, oy=15)

    # Central towering spire with floating arcane beacon crystal!
    spire = [
        "....C....",
        "...cCc...",
        "..qcCcq..",
        "...cCc...",
        "....q....",
        "...yYy...",
        "...bBn...",
        "..bBBBn..",
        ".bBBBBBn.",
        "yYYYYYYYy",
        ".mMYsYMm.",
        ".mMsMsMm.",
    ]
    draw_grid(spire, pal, c, ox=11, oy=2)

    # Twin waving magenta-gold royal banners!
    banner_l = [
        "rrR",
        "rYR",
        "rr.",
    ]
    banner_r = [
        "Rrr",
        "RYr",
        ".rr",
    ]
    draw_grid(banner_l, pal, c, ox=2, oy=9)
    draw_grid(banner_r, pal, c, ox=27, oy=9)
    px(c, 5, 9, pal["Y"])
    px(c, 5, 10, pal["a"])
    px(c, 5, 11, pal["a"])
    px(c, 26, 9, pal["Y"])
    px(c, 26, 10, pal["a"])
    px(c, 26, 11, pal["a"])

    # Sparkle halo around beacon
    sparkle(c, 9, 4, pal["C"], pal["c"], big=False)
    sparkle(c, 22, 5, pal["C"], pal["Y"], big=False)
    sparkle(c, 16, 1, pal["C"], pal["c"], big=True)

    # Ornate front steps
    for x in range(13, 19):
        px(c, x, 25, pal["y"])
        px(c, x, 26, pal["m"])
        px(c, x, 27, pal["M"])

    outlined = add_outline(c)
    result = add_shadow(outlined, 16.0, 29.5, 13.0, 2.0)
    return upscale(result, 4)


# =============================================================================
# 5. RIFT DUNGEON TIERS (t1 & t3 hand-crafted 32x32->4x, t2 quantized ref)
# =============================================================================


def build_rift_t1() -> Image.Image:
    """Bubbly cyan-purple jelly burrow with goofy peeking yellow eyes."""
    pal = {
        ".": None,
        # Stone rim
        "s": hex_rgba("#8e9eb5"),
        "S": hex_rgba("#5a667d"),
        "d": hex_rgba("#383e54"),
        # Bubbly cyan-purple jelly
        "C": hex_rgba("#a8ffff"),
        "c": hex_rgba("#46e6ff"),
        "p": hex_rgba("#d97bff"),
        "P": hex_rgba("#9c3fe8"),
        "v": hex_rgba("#561c91"),
        "V": hex_rgba("#200c3d"),
        # Goofy eyes
        "Y": hex_rgba("#ffe94a"),
        "W": hex_rgba("#ffffff"),
        "k": hex_rgba("#120921"),
    }
    c = create_canvas(32, 32)
    # Stone mound base
    draw_ellipse(c, 16.0, 20.0, 12.2, 7.6, pal["S"])
    draw_ellipse(c, 16.0, 19.0, 11.4, 6.8, pal["s"])
    # Bubbly jelly puddle inside
    draw_ellipse(c, 16.0, 18.8, 9.2, 5.2, pal["P"])
    draw_ellipse(c, 16.0, 19.0, 7.8, 4.2, pal["c"])
    draw_ellipse(c, 16.0, 19.2, 6.2, 3.2, pal["v"])
    draw_ellipse(c, 16.0, 19.6, 4.4, 2.2, pal["V"])

    # Swirly glossy highlights
    for x, y in ((10, 16), (11, 15), (12, 15), (20, 16), (21, 17)):
        px(c, x, y, pal["p"])
    for x, y in ((9, 19), (10, 20), (21, 20), (22, 19)):
        px(c, x, y, pal["C"])

    # Goofy asymmetric peeking eyes!
    # Left big eye
    px(c, 13, 18, pal["Y"])
    px(c, 14, 18, pal["Y"])
    px(c, 13, 19, pal["Y"])
    px(c, 14, 19, pal["k"])
    px(c, 13, 18, pal["W"])
    # Right slightly smaller squinting eye
    px(c, 18, 19, pal["Y"])
    px(c, 19, 19, pal["Y"])
    px(c, 18, 18, pal["k"])

    # Floating cute jelly bubbles popping out!
    draw_ellipse(c, 10.5, 11.5, 2.2, 2.2, pal["c"])
    px(c, 10, 10, pal["W"])
    draw_ellipse(c, 22.0, 10.0, 1.8, 1.8, pal["p"])
    px(c, 21, 9, pal["W"])
    draw_ellipse(c, 16.5, 7.5, 1.4, 1.4, pal["c"])
    px(c, 16, 7, pal["W"])

    # Moss/pebbles around stone burrow
    for rx, ry in ((6, 22), (8, 24), (24, 23), (26, 21)):
        px(c, rx, ry, pal["d"])
        px(c, rx + 1, ry - 1, pal["s"])

    outlined = add_outline(c)
    result = add_shadow(outlined, 16.0, 27.8, 12.2, 2.2)
    return upscale(result, 4)


def build_rift_t3() -> Image.Image:
    """Massive golden-violet abyssal chaos maw with floating rune stones & crown glow."""
    pal = {
        ".": None,
        # Dark obsidian stones
        "s": hex_rgba("#7a6894"),
        "S": hex_rgba("#463861"),
        "d": hex_rgba("#241b36"),
        # Golden chaos glow & crown
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffb72b"),
        "a": hex_rgba("#d97218"),
        # Violet-magenta abyss vortex
        "m": hex_rgba("#ff6ef0"),
        "M": hex_rgba("#c92ee0"),
        "v": hex_rgba("#6c1ca6"),
        "V": hex_rgba("#18082b"),
        # Cyan rune glow
        "C": hex_rgba("#ffffff"),
        "c": hex_rgba("#52f0ff"),
    }
    c = create_canvas(32, 32)
    # Jagged abyssal base crater
    draw_ellipse(c, 16.0, 20.5, 13.0, 7.8, pal["d"])
    draw_ellipse(c, 16.0, 19.8, 12.2, 7.0, pal["S"])
    # Golden energy rim + violet swirl
    draw_ellipse(c, 16.0, 19.5, 10.6, 5.6, pal["y"])
    draw_ellipse(c, 16.0, 19.6, 9.6, 4.9, pal["m"])
    draw_ellipse(c, 16.0, 19.8, 8.2, 4.0, pal["M"])
    draw_ellipse(c, 16.0, 20.0, 6.2, 3.0, pal["v"])
    draw_ellipse(c, 16.0, 20.2, 4.2, 2.0, pal["V"])

    # Swirl arms
    for x, y in ((8, 18), (9, 17), (10, 17), (11, 16), (20, 22), (21, 21), (22, 21), (23, 20)):
        px(c, x, y, pal["Y"])
    for x, y in ((12, 22), (13, 22), (19, 17), (20, 17)):
        px(c, x, y, pal["c"])

    # Fierce glowing golden eyes inside the maw
    for x in (13, 14):
        px(c, x, 19, pal["Y"])
        px(c, x, 20, pal["y"])
    px(c, 13, 20, pal["C"])
    for x in (17, 18):
        px(c, x, 19, pal["Y"])
        px(c, x, 20, pal["y"])
    px(c, 18, 20, pal["C"])

    # Massive floating golden chaos crown hovering above the portal!
    crown = [
        "Y....Y....Y",
        "yY..YYY..Yy",
        "yyyYmMmYyyy",
        "ayyYYYYYyya",
        ".aYYYYYYYa.",
    ]
    draw_grid(crown, pal, c, ox=10, oy=3)

    # Floating orbiting rune monoliths (left & right)
    rune_l = [
        ".ss.",
        "sScs",
        "scCS",
        "sScS",
        ".dS.",
    ]
    rune_r = [
        ".ss.",
        "sSms",
        "smMS",
        "sSmS",
        ".dS.",
    ]
    draw_grid(rune_l, pal, c, ox=2, oy=9)
    draw_grid(rune_r, pal, c, ox=26, oy=9)

    # Chaos tooth fangs around lower rim
    for fx in (10, 13, 18, 21):
        px(c, fx, 23, pal["Y"])
        px(c, fx, 24, pal["s"])

    # Sparkles
    sparkle(c, 6, 6, pal["C"], pal["c"], big=False)
    sparkle(c, 25, 6, pal["C"], pal["m"], big=False)
    sparkle(c, 16, 1, pal["C"], pal["Y"], big=False)

    outlined = add_outline(c)
    result = add_shadow(outlined, 16.0, 28.5, 13.0, 2.2)
    return upscale(result, 4)


# =============================================================================
# 6. BIOME PIXEL PROP OVERLAYS (24x24 -> 4x -> 96x96)
# =============================================================================


def build_prop_meadow() -> Image.Image:
    """Tiny pixel pine/oak trees & colorful wildflowers."""
    pal = {
        ".": None,
        "L": hex_rgba("#7be856"),
        "l": hex_rgba("#4ec23d"),
        "d": hex_rgba("#2d822a"),
        "t": hex_rgba("#9c6334"),
        "T": hex_rgba("#693f1f"),
        "y": hex_rgba("#ffe44d"),
        "p": hex_rgba("#ff75b5"),
        "w": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Lush grassy meadow tuft connecting the grove
    draw_ellipse(c, 12.0, 18.2, 9.5, 2.4, pal["d"])
    draw_ellipse(c, 12.0, 17.6, 8.8, 1.9, pal["l"])
    # Pine tree (left)
    pine = [
        "...L...",
        "..LLL..",
        ".LLlLL.",
        "..lLl..",
        ".lLLll.",
        "lLLllld",
        ".ddldd.",
        "...t...",
        "...T...",
    ]
    draw_grid(pine, pal, c, ox=2, oy=8)
    # Plump oak bush-tree (right)
    oak = [
        "..LLL..",
        ".LLLLl.",
        "LLlLLld",
        "lLLllld",
        ".ddldd.",
        "...t...",
        "...T...",
    ]
    draw_grid(oak, pal, c, ox=14, oy=10)
    # Cozy wildflowers nestled in the grass
    px(c, 10, 17, pal["y"])
    px(c, 11, 18, pal["w"])
    px(c, 12, 17, pal["p"])
    px(c, 13, 18, pal["y"])
    px(c, 15, 18, pal["p"])
    px(c, 8, 18, pal["w"])
    return upscale(add_outline(c), 4)


def build_prop_crags() -> Image.Image:
    """Honey-gold ore boulders & bright pickaxe sparkle."""
    pal = {
        ".": None,
        "s": hex_rgba("#b0b8c4"),
        "S": hex_rgba("#7a8494"),
        "d": hex_rgba("#4c5361"),
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffb72b"),
        "a": hex_rgba("#c97614"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    boulder = [
        "....sss.....",
        "...sSSys....",
        "..sSYYYaS...",
        ".sSSyaSSSs..",
        ".sSSSSSSSd..",
        "sSSyYSSsSSd.",
        "SSyaSSSYySd.",
        ".dSSSSSadS..",
        "..ddddddd...",
    ]
    draw_grid(boulder, pal, c, ox=4, oy=10)
    # Smaller companion nugget rock
    mini = [
        ".ss.",
        "sYys",
        "SSad",
        ".dd.",
    ]
    draw_grid(mini, pal, c, ox=16, oy=15)
    # Bright gold ore sparkle!
    sparkle(c, 10, 8, pal["W"], pal["Y"], big=True)
    sparkle(c, 18, 13, pal["W"], pal["y"], big=False)
    return upscale(add_outline(c), 4)


def build_prop_peaks() -> Image.Image:
    """Snow-capped cobalt crag spires."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "w": hex_rgba("#d9ecff"),
        "b": hex_rgba("#5c85c4"),
        "B": hex_rgba("#385894"),
        "d": hex_rgba("#223661"),
    }
    c = create_canvas(24, 24)
    peaks = [
        "........W........",
        ".......WWw.......",
        "......WWwwW......",
        ".....wWWwbbB.....",
        "..W..bbBBBBd.....",
        ".WWw.bBBBBBd..W..",
        "WWwbBBBBBBBBwWWw.",
        "wbbBBBBBBBBbBBBd.",
        "bBBBBddBBBBBBddd.",
        "BBddd..dddBBdd...",
    ]
    draw_grid(peaks, pal, c, ox=3, oy=9)
    sparkle(c, 11, 6, pal["W"], pal["w"], big=False)
    return upscale(add_outline(c), 4)


def build_prop_marsh() -> Image.Image:
    """Glowing mint-teal toadstool mushrooms & cattail reeds."""
    pal = {
        ".": None,
        "M": hex_rgba("#99fff0"),
        "m": hex_rgba("#38d9be"),
        "d": hex_rgba("#1b8f81"),
        "s": hex_rgba("#f5efd5"),
        "S": hex_rgba("#c7bd97"),
        "g": hex_rgba("#57bd59"),
        "G": hex_rgba("#327d39"),
        "b": hex_rgba("#7a4a24"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Reeds
    for y in range(11, 20):
        px(c, 4, y, pal["g"])
        px(c, 20, y, pal["G"])
    px(c, 4, 10, pal["b"])
    px(c, 4, 11, pal["b"])
    px(c, 20, 9, pal["b"])
    px(c, 20, 10, pal["b"])
    px(c, 6, 15, pal["g"])
    px(c, 6, 16, pal["g"])
    px(c, 6, 17, pal["G"])
    px(c, 6, 18, pal["G"])

    # Big glowing mint toadstool
    big_shroom = [
        "..mmmmm..",
        ".mWMmMWm.",
        "mMMmmmMMm",
        "dmmmmmmmd",
        "..dsSsd..",
        "...sS....",
        "...sS....",
        "...SS....",
    ]
    draw_grid(big_shroom, pal, c, ox=7, oy=11)
    # Cute baby mushroom
    tiny = [
        ".mmm.",
        "mWMmm",
        ".dSd.",
        "..S..",
    ]
    draw_grid(tiny, pal, c, ox=15, oy=15)
    # Glow spore flecks
    px(c, 9, 8, pal["M"])
    px(c, 15, 7, pal["W"])
    px(c, 18, 12, pal["M"])
    return upscale(add_outline(c), 4)


def build_prop_ashlands() -> Image.Image:
    """Purple glowing rift crystal clusters & glowing ember cracks."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "p": hex_rgba("#f09cff"),
        "P": hex_rgba("#c742f5"),
        "v": hex_rgba("#761fa6"),
        "o": hex_rgba("#ff9138"),
        "r": hex_rgba("#ff4757"),
        "s": hex_rgba("#57466b"),
        "d": hex_rgba("#322542"),
    }
    c = create_canvas(24, 24)
    # Dark volcanic base mound with glowing lava ember cracks
    draw_ellipse(c, 12.0, 17.8, 8.8, 3.0, pal["d"])
    draw_ellipse(c, 12.0, 17.2, 8.0, 2.3, pal["s"])
    for x, y in ((6, 18), (7, 18), (8, 17), (14, 17), (15, 18), (16, 18), (17, 17)):
        px(c, x, y, pal["o"])
    px(c, 7, 18, pal["r"])
    px(c, 15, 18, pal["r"])

    # Tall center glowing crystal
    center_c = [
        "..W..",
        ".pPp.",
        ".pPv.",
        "pPPvv",
        "pPPvv",
        "pPPvv",
        ".PPv.",
    ]
    draw_grid(center_c, pal, c, ox=9, oy=9)
    # Left angled shard anchored into rock mound
    left_c = [
        ".W..",
        "pP..",
        "pPv.",
        "pPvv",
        ".PPv",
    ]
    draw_grid(left_c, pal, c, ox=5, oy=12)
    # Right shard anchored into rock mound
    right_c = [
        "..W.",
        "..pP",
        ".pPv",
        "pPvv",
        "Pv..",
    ]
    draw_grid(right_c, pal, c, ox=14, oy=12)
    sparkle(c, 11, 5, pal["W"], pal["p"], big=False)
    sparkle(c, 19, 9, pal["W"], pal["o"], big=False)
    return upscale(add_outline(c), 4)


# =============================================================================
# 7. TRAP & RELIC PIXEL ICONS (24x24 -> 4x -> 96x96)
# =============================================================================


def build_trap_spikes() -> Image.Image:
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "s": hex_rgba("#d8e6f2"),
        "S": hex_rgba("#8da3ba"),
        "d": hex_rgba("#46566b"),
        "r": hex_rgba("#ff4d63"),
        "b": hex_rgba("#7a6252"),
        "B": hex_rgba("#4a382e"),
        "Y": hex_rgba("#ffe066"),
    }
    c = create_canvas(24, 24)
    # Heavy riveted iron/stone trap plate
    draw_ellipse(c, 12.0, 17.8, 9.2, 3.2, pal["B"])
    draw_ellipse(c, 12.0, 16.8, 8.8, 2.7, pal["b"])
    for rx in (5, 9, 14, 18):
        px(c, rx, 17, pal["Y"])

    # Sharp triangular pyramid spikes (tapered to 1px crimson tip!)
    def pyramid_spike(cx: int, top_y: int, base_y: int, half_w: int) -> None:
        h = max(1, base_y - top_y)
        for dy in range(h + 1):
            y = top_y + dy
            w_now = int(round((dy / h) * half_w))
            if dy == 0:
                px(c, cx, y, pal["r"])
            elif dy == 1:
                px(c, cx, y, pal["W"])
                if w_now >= 1:
                    px(c, cx - 1, y, pal["r"])
                    px(c, cx + 1, y, pal["d"])
            else:
                for dx in range(-w_now, w_now + 1):
                    col = pal["W"] if dx == -w_now else (pal["s"] if dx < 0 else (pal["S"] if dx == 0 else pal["d"]))
                    px(c, cx + dx, y, col)

    pyramid_spike(6, 11, 16, 2)
    pyramid_spike(17, 11, 16, 2)
    pyramid_spike(12, 4, 16, 3)
    pyramid_spike(8, 8, 16, 2)
    pyramid_spike(15, 8, 16, 2)
    sparkle(c, 12, 2, pal["W"], pal["r"], big=False)
    return upscale(add_outline(c), 4)


def build_trap_snare() -> Image.Image:
    pal = {
        ".": None,
        "r": hex_rgba("#e6b86a"),
        "R": hex_rgba("#b88237"),
        "d": hex_rgba("#7a4f1e"),
        "g": hex_rgba("#7ae054"),
        "G": hex_rgba("#3fa334"),
        "Y": hex_rgba("#ffe44d"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Coiled rope snare ring
    draw_ellipse(c, 12.0, 14.5, 8.2, 5.2, pal["R"])
    draw_ellipse(c, 12.0, 14.2, 7.6, 4.6, pal["r"])
    for y in range(24):
        for x in range(24):
            nx = (x + 0.5 - 12.0) / 5.4
            ny = (y + 0.5 - 14.5) / 2.9
            if nx * nx + ny * ny <= 1.0:
                c.putpixel((x, y), (0, 0, 0, 0))
    # Rope texture dashes
    for rx, ry in ((6, 13), (8, 18), (11, 19), (15, 18), (18, 14), (13, 10)):
        px(c, rx, ry, pal["d"])
    # Springy leafy trigger knot at top
    px(c, 11, 9, pal["Y"])
    px(c, 12, 9, pal["Y"])
    px(c, 11, 8, pal["r"])
    px(c, 12, 8, pal["R"])
    px(c, 10, 7, pal["R"])
    px(c, 13, 7, pal["r"])
    # Sprout leaves on side
    leaf = [
        "gG..",
        ".gG.",
    ]
    draw_grid(leaf, pal, c, ox=16, oy=7)
    sparkle(c, 7, 8, pal["W"], pal["g"], big=False)
    return upscale(add_outline(c), 4)


def build_trap_decoy() -> Image.Image:
    pal = {
        ".": None,
        "w": hex_rgba("#d99a5b"),
        "W": hex_rgba("#a86934"),
        "p": hex_rgba("#ff75b5"),
        "P": hex_rgba("#c94284"),
        "c": hex_rgba("#fff0c9"),
        "k": hex_rgba("#1b1429"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#f0a830"),
        "s": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Wooden cross post
    for y in range(11, 21):
        px(c, 11, y, pal["w"])
        px(c, 12, y, pal["W"])
    for x in range(6, 18):
        px(c, x, 14, pal["w"])
        px(c, x, 15, pal["W"])
    # Cute floppy decoy tunic
    tunic = [
        ".pPPPp.",
        "pPPyPPp",
        "pPyyPPp",
        "PPPPPpP",
    ]
    draw_grid(tunic, pal, c, ox=8, oy=13)
    # Goofy stitched sack head with winking button eyes!
    draw_ellipse(c, 12.0, 8.8, 4.6, 4.0, pal["c"])
    px(c, 10, 8, pal["k"])
    px(c, 14, 8, pal["Y"])
    px(c, 11, 10, pal["k"])
    px(c, 12, 11, pal["k"])
    px(c, 13, 10, pal["k"])
    # Little straw tufts
    px(c, 6, 14, pal["Y"])
    px(c, 17, 14, pal["Y"])
    px(c, 11, 4, pal["Y"])
    px(c, 12, 5, pal["y"])
    sparkle(c, 18, 6, pal["s"], pal["Y"], big=False)
    return upscale(add_outline(c), 4)


def build_relic_cloak() -> Image.Image:
    pal = {
        ".": None,
        "i": hex_rgba("#8a73ff"),
        "I": hex_rgba("#5238c4"),
        "d": hex_rgba("#2c1b75"),
        "g": hex_rgba("#ffe066"),
        "G": hex_rgba("#c9821e"),
        "c": hex_rgba("#6fffe9"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Sweeping heroic hooded shadow cloak with gold shoulder clasp & notched hem
    cloak = [
        "....iIIIIi....",
        "...iIIddIIi...",
        "..iIddddddIi..",
        "..iIigGGgiIi..",
        ".iiIIGggGIIii.",
        ".iIIiIIIIiIIi.",
        ".iIiiIIIIiiIi.",
        "iIIiiIIdIIiiIi",
        "iIiiIIIdIIIiiI",
        "iIiiIIdddIIiiI",
        "iIi.iiIdIii.iI",
        "d...d..d..d..d",
    ]
    draw_grid(cloak, pal, c, ox=5, oy=5)
    sparkle(c, 5, 7, pal["W"], pal["c"], big=False)
    sparkle(c, 19, 11, pal["W"], pal["c"], big=False)
    px(c, 11, 8, pal["W"])
    return upscale(add_outline(c), 4)


def build_relic_dagger() -> Image.Image:
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "c": hex_rgba("#8cf6ff"),
        "C": hex_rgba("#2cc9eb"),
        "q": hex_rgba("#167fa3"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#d98b1e"),
        "m": hex_rgba("#ff6ef0"),
        "h": hex_rgba("#593a75"),
    }
    c = create_canvas(24, 24)
    dagger = [
        "............WW",
        "...........WcW",
        "..........WcCq",
        ".........WcCq.",
        "........WcCq..",
        ".......WcCq...",
        "......WcCq....",
        "..YY.WcCq.....",
        "...yYcCq......",
        "...YYyYq......",
        "...h.yYYy.....",
        "..h...y.Y.....",
        ".mY...........",
    ]
    draw_grid(dagger, pal, c, ox=5, oy=5)
    sparkle(c, 18, 6, pal["W"], pal["m"], big=False)
    sparkle(c, 9, 8, pal["W"], pal["c"], big=False)
    return upscale(add_outline(c), 4)


def build_relic_crown() -> Image.Image:
    pal = {
        ".": None,
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffc938"),
        "a": hex_rgba("#d98b1e"),
        "A": hex_rgba("#995810"),
        "r": hex_rgba("#ff4d6d"),
        "b": hex_rgba("#48bfff"),
        "g": hex_rgba("#52f09a"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    crown = [
        ".......Y.......",
        "Y.....YyY.....Y",
        "yY...YyYyY...Yy",
        "yYy.YyyYyyY.yYy",
        "yYyyyYYYYYyyyYy",
        "yyYrYYYbYYYgYyy",
        "ayYYYYYYYYYYYya",
        ".ayyyYYYYYyyya.",
        ".aAAAaaaaAAAaa.",
    ]
    draw_grid(crown, pal, c, ox=4, oy=8)
    sparkle(c, 11, 5, pal["W"], pal["Y"], big=False)
    sparkle(c, 19, 8, pal["W"], pal["b"], big=False)
    return upscale(add_outline(c), 4)


def build_relic_horn() -> Image.Image:
    pal = {
        ".": None,
        "I": hex_rgba("#fff8e0"),
        "i": hex_rgba("#e8d6a7"),
        "s": hex_rgba("#bfaa78"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#d98b1e"),
        "a": hex_rgba("#7a4414"),
        "r": hex_rgba("#ff5e6c"),
        "R": hex_rgba("#bf2e46"),
        "c": hex_rgba("#6fffe9"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Curved ivory & gold battle horn with wide flared bell opening on upper right!
    horn = [
        "..........YYYY..",
        ".........YyaaY..",
        "........YYiaaaY.",
        "........yIIiaaY.",
        ".......yIIIiYY..",
        "......yIIIIis...",
        "....YYIIIIIis...",
        "...YyIIIIiis....",
        "..yYIIIiis......",
        ".yYIIis.........",
        "YYis............",
        ".yY.............",
    ]
    draw_grid(horn, pal, c, ox=3, oy=6)
    # Royal red tassel hanging from mid brass band
    tassel = [
        "r",
        "R",
        "r",
    ]
    draw_grid(tassel, pal, c, ox=8, oy=15)
    # Musical sparkles blasting from the horn bell!
    sparkle(c, 20, 6, pal["W"], pal["c"], big=False)
    px(c, 19, 12, pal["Y"])
    px(c, 19, 13, pal["Y"])
    px(c, 20, 12, pal["Y"])
    return upscale(add_outline(c), 4)


# =============================================================================
# 7b. WAVE 3 EXPANSION SPRITES (structures, mobs, cataclysms, badges, fx)
# =============================================================================


def build_struct_barracks() -> Image.Image:
    """Cute pixel sword-and-shield training tent/barracks with red banner."""
    pal = {
        ".": None,
        "r": hex_rgba("#ff5e6c"),
        "R": hex_rgba("#cc2d46"),
        "d": hex_rgba("#8a1b33"),
        "c": hex_rgba("#fff3d6"),
        "C": hex_rgba("#e3cda1"),
        "w": hex_rgba("#c98a52"),
        "W": hex_rgba("#8a5429"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#d98b1e"),
        "s": hex_rgba("#e8f4fc"),
        "S": hex_rgba("#8fa3b8"),
        "k": hex_rgba("#2b1e36"),
    }
    c = create_canvas(24, 24)
    # Grassy/dirt base pad
    draw_ellipse(c, 12.0, 18.8, 9.2, 2.5, hex_rgba("#4e9e35"))
    # Banner pole & flapping red pennant
    for y in range(3, 8):
        px(c, 11, y, pal["W"])
    flag = [
        "rrR",
        "rYR",
        "R..",
    ]
    draw_grid(flag, pal, c, ox=12, oy=3)
    # Striped red & cream peaked barracks tent
    tent = [
        "......rRr......",
        ".....rcRcr.....",
        "....rrCCcrr....",
        "...rcRRcRRcr...",
        "..rrCCrRrCCrr..",
        ".rRccRRkRRccRr.",
        ".RcccRkkkRcccR.",
        "wRCccRkkkRccCRw",
        "wRCCcRkkkRcCCRw",
        "wRRRRRkkkRRRRRw",
    ]
    draw_grid(tent, pal, c, ox=4, oy=8)
    # Wooden anchor pegs
    px(c, 3, 18, pal["W"])
    px(c, 19, 18, pal["W"])
    # Little steel sword & brass buckler leaning in front
    px(c, 6, 13, pal["s"])
    px(c, 6, 14, pal["s"])
    px(c, 6, 15, pal["S"])
    px(c, 5, 16, pal["Y"])
    px(c, 6, 16, pal["Y"])
    px(c, 7, 16, pal["Y"])
    px(c, 6, 17, pal["W"])
    shield = [
        ".YY.",
        "YrRY",
        "YRRy",
        ".yy.",
    ]
    draw_grid(shield, pal, c, ox=14, oy=15)
    return upscale(add_outline(c), 4)


def build_struct_watchtower() -> Image.Image:
    """Chunky stone wizard-scout watchtower with glowing emerald eye lantern."""
    pal = {
        ".": None,
        "s": hex_rgba("#cfd9e3"),
        "S": hex_rgba("#92a2b5"),
        "d": hex_rgba("#5d6c82"),
        "w": hex_rgba("#b87c4a"),
        "W": hex_rgba("#7a4a24"),
        "b": hex_rgba("#6d5cd6"),
        "B": hex_rgba("#44359e"),
        "n": hex_rgba("#291e6b"),
        "E": hex_rgba("#c8ffde"),
        "e": hex_rgba("#3bf59f"),
        "g": hex_rgba("#0fb870"),
        "Y": hex_rgba("#ffe44d"),
        "X": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Cobblestone base
    draw_ellipse(c, 12.0, 19.6, 6.8, 2.2, pal["d"])
    # Conical wizard-scout roof with gold tip
    roof = [
        "....Y....",
        "....b....",
        "...bBb...",
        "..bBBBn..",
        ".bBBBBBn.",
        "bBBBnBBBn",
    ]
    draw_grid(roof, pal, c, ox=7, oy=2)
    # Glowing emerald eye lantern balcony
    lantern = [
        "wWWwWWwWw",
        "WdgEeEgdW",
        "WdgeXegdW",
        "WdgEeEgdW",
        "wWWWWWWWw",
    ]
    draw_grid(lantern, pal, c, ox=7, oy=8)
    # Chunky stone tower shaft with arched wooden door
    shaft = [
        ".sSSdS.",
        ".sSSdS.",
        ".sSdSS.",
        ".sSWdS.",
        ".sSwWS.",
        ".dSwWd.",
        "dsSwWSd",
    ]
    draw_grid(shaft, pal, c, ox=8, oy=13)
    # Glowing emerald sparkles beside lantern
    sparkle(c, 4, 9, pal["X"], pal["e"], big=False)
    sparkle(c, 19, 8, pal["X"], pal["E"], big=False)
    return upscale(add_outline(c), 4)


def build_struct_vault() -> Image.Image:
    """Gilded round bank vault door overflowing with gold coin stacks."""
    pal = {
        ".": None,
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffc938"),
        "a": hex_rgba("#d98b1e"),
        "A": hex_rgba("#8f510f"),
        "s": hex_rgba("#cfd9e3"),
        "S": hex_rgba("#8c9cb0"),
        "d": hex_rgba("#4c596e"),
        "c": hex_rgba("#6fffe9"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Heavy stone vault housing
    draw_ellipse(c, 12.0, 12.2, 8.8, 8.4, pal["d"])
    draw_ellipse(c, 12.0, 12.0, 8.0, 7.6, pal["S"])
    draw_ellipse(c, 12.0, 11.7, 7.2, 6.8, pal["s"])
    # Gilded circular vault door
    draw_ellipse(c, 12.0, 12.0, 6.2, 6.0, pal["A"])
    draw_ellipse(c, 12.0, 11.8, 5.5, 5.3, pal["y"])
    draw_ellipse(c, 12.0, 11.6, 4.4, 4.2, pal["Y"])
    # Vault wheel spokes + jewel hub
    for dx, dy in ((0, -3), (0, 3), (-3, 0), (3, 0), (-2, -2), (2, -2), (-2, 2), (2, 2)):
        px(c, 12 + dx, 12 + dy, pal["A"])
    px(c, 12, 12, pal["c"])
    px(c, 11, 11, pal["W"])
    px(c, 13, 12, pal["a"])
    # Brass rivets around outer ring
    for rx, ry in ((12, 5), (6, 12), (18, 12), (8, 7), (16, 7)):
        px(c, rx, ry, pal["Y"])
    # Overflowing shiny gold coin stacks at bottom!
    coins = [
        "..YY....YY..",
        ".YyYa..YyYa.",
        "YyYYyYYYyYYa",
        "aYYYaYYaYYYa",
    ]
    draw_grid(coins, pal, c, ox=6, oy=16)
    sparkle(c, 19, 5, pal["W"], pal["Y"], big=False)
    sparkle(c, 5, 17, pal["W"], pal["Y"], big=False)
    return upscale(add_outline(c), 4)


def build_mob_slime() -> Image.Image:
    """Bouncy goofy neon-cyan jelly slime with big cute eyes & crown bubble."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "C": hex_rgba("#a8ffff"),
        "c": hex_rgba("#38e8ff"),
        "q": hex_rgba("#12a8d4"),
        "d": hex_rgba("#0d6b94"),
        "p": hex_rgba("#ff8fb8"),
        "k": hex_rgba("#1b1429"),
    }
    c = create_canvas(24, 24)
    # Floating glossy crown bubble on top!
    draw_ellipse(c, 12.0, 5.5, 2.2, 2.0, pal["c"])
    px(c, 11, 4, pal["W"])
    # Squishy dome body
    draw_ellipse(c, 12.0, 15.0, 8.2, 5.6, pal["q"])
    draw_ellipse(c, 12.0, 14.3, 7.6, 5.0, pal["c"])
    draw_ellipse(c, 10.6, 12.2, 4.8, 2.6, pal["C"])
    # Flatten bottom slightly into squishy jelly puddle
    for x in range(5, 20):
        px(c, x, 19, pal["d"])
    for x in range(6, 19):
        px(c, x, 18, pal["q"])
    # Big specular jelly shine
    px(c, 8, 11, pal["W"])
    px(c, 9, 10, pal["W"])
    px(c, 7, 12, pal["C"])
    # Goofy big wide eyes + rosy cheeks + tiny smile
    px(c, 9, 14, pal["k"])
    px(c, 9, 15, pal["k"])
    px(c, 9, 14, pal["W"])
    px(c, 10, 15, pal["k"])
    px(c, 15, 14, pal["k"])
    px(c, 15, 15, pal["k"])
    px(c, 15, 14, pal["W"])
    px(c, 14, 15, pal["k"])
    px(c, 7, 16, pal["p"])
    px(c, 17, 16, pal["p"])
    px(c, 11, 16, pal["k"])
    px(c, 12, 17, pal["k"])
    px(c, 13, 16, pal["k"])
    # Side mini droplet
    px(c, 19, 10, pal["c"])
    px(c, 19, 9, pal["W"])
    return upscale(add_outline(c), 4)


def build_mob_mimic() -> Image.Image:
    """Grinning wooden chest monster with goofy tongue & shiny gold teeth."""
    pal = {
        ".": None,
        "w": hex_rgba("#c97e42"),
        "W": hex_rgba("#8f5126"),
        "u": hex_rgba("#5e3214"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#d98b1e"),
        "m": hex_rgba("#381124"),
        "p": hex_rgba("#ff6b9d"),
        "P": hex_rgba("#d93b75"),
        "t": hex_rgba("#fffdf0"),
        "k": hex_rgba("#1b1429"),
    }
    c = create_canvas(24, 24)
    # Popped-open top lid
    lid = [
        "..yYYYYYYYYYy..",
        ".YwWWWWWWWWwWY.",
        "YwwwwwWWwwwwwWY",
        "YyyyyyyyyyyyyyY",
    ]
    draw_grid(lid, pal, c, ox=4, oy=4)
    # Dark toothy mouth cavern with fierce-cute yellow eyes!
    mouth = [
        ".YmmmmmmmmmmmY.",
        "YmtYtmYmYmtYtmY",
        "YmmmmmmmmmmmmmY",
        "YmYtmYmYmYmtYmY",
    ]
    draw_grid(mouth, pal, c, ox=4, oy=8)
    # Glowing eyes peeking inside top of mouth
    px(c, 8, 9, pal["Y"])
    px(c, 9, 9, pal["Y"])
    px(c, 9, 10, pal["k"])
    px(c, 14, 9, pal["Y"])
    px(c, 15, 9, pal["Y"])
    px(c, 14, 10, pal["k"])
    # Chunky lower wooden chest box
    box = [
        "YwwwwWWWWWwwwwY",
        "YwWWwWWWWWwWWwY",
        "YwwwwWWWWWwwwwY",
        ".yYYYYYYYYYYYy.",
    ]
    draw_grid(box, pal, c, ox=4, oy=12)
    # Little stubby wooden legs
    for lx in (7, 15):
        px(c, lx, 16, pal["W"])
        px(c, lx + 1, 16, pal["u"])
        px(c, lx, 17, pal["u"])
        px(c, lx + 1, 17, pal["u"])
    # Big goofy curling pink tongue hanging out the front!
    tongue = [
        ".pp.",
        "ppPp",
        "pPP.",
        ".PP.",
        "..p.",
    ]
    draw_grid(tongue, pal, c, ox=10, oy=12)
    px(c, 11, 13, pal["t"])
    return upscale(add_outline(c), 4)


def build_mob_golem() -> Image.Image:
    """Chunky purple-grey mossy pebble-golem with glowing amber eyes."""
    pal = {
        ".": None,
        "s": hex_rgba("#aba3c2"),
        "S": hex_rgba("#7a7096"),
        "d": hex_rgba("#4c4363"),
        "g": hex_rgba("#8ef056"),
        "G": hex_rgba("#48b03c"),
        "A": hex_rgba("#fff08a"),
        "a": hex_rgba("#ff9f2e"),
        "r": hex_rgba("#d95b16"),
    }
    c = create_canvas(24, 24)
    # Chunky pebble feet
    draw_ellipse(c, 8.8, 19.2, 2.5, 1.8, pal["d"])
    draw_ellipse(c, 15.2, 19.2, 2.5, 1.8, pal["d"])
    # Broad mossy boulder torso
    draw_ellipse(c, 12.0, 12.8, 6.4, 5.8, pal["S"])
    draw_ellipse(c, 11.4, 11.5, 5.0, 4.0, pal["s"])
    # Chunky boulder fists on sides
    draw_ellipse(c, 4.8, 14.2, 2.4, 3.0, pal["S"])
    draw_ellipse(c, 4.5, 13.3, 1.6, 1.8, pal["s"])
    draw_ellipse(c, 19.2, 14.2, 2.4, 3.0, pal["S"])
    draw_ellipse(c, 18.9, 13.3, 1.6, 1.8, pal["s"])
    # Bright lime moss tufts on head & shoulder
    moss = [
        "..ggG..",
        ".gGgGg.",
        "G..g..G",
    ]
    draw_grid(moss, pal, c, ox=8, oy=5)
    px(c, 4, 11, pal["g"])
    px(c, 5, 11, pal["G"])
    px(c, 18, 11, pal["g"])
    # Rock rune crack on chest
    px(c, 12, 14, pal["d"])
    px(c, 11, 15, pal["a"])
    px(c, 12, 15, pal["A"])
    px(c, 13, 15, pal["r"])
    px(c, 12, 16, pal["d"])
    # Glowing amber eyes under chunky stone brow
    for x in (8, 9, 10, 13, 14, 15):
        px(c, x, 10, pal["d"])
    px(c, 9, 11, pal["A"])
    px(c, 10, 11, pal["a"])
    px(c, 13, 11, pal["a"])
    px(c, 14, 11, pal["A"])
    return upscale(add_outline(c), 4)


def build_cata_bloodmoon() -> Image.Image:
    """Mischievous glowing crimson crescent moon with tiny bat sparks."""
    pal = {
        ".": None,
        "W": hex_rgba("#fff0f3"),
        "p": hex_rgba("#ff8fa3"),
        "r": hex_rgba("#ff3358"),
        "R": hex_rgba("#c9143e"),
        "d": hex_rgba("#6e0b2b"),
        "Y": hex_rgba("#ffe44d"),
        "k": hex_rgba("#1b1429"),
    }
    c = create_canvas(24, 24)
    # Build glowing crimson crescent via circle minus offset circle
    for y in range(24):
        for x in range(24):
            d_outer = math.hypot(x + 0.5 - 11.2, y + 0.5 - 12.0)
            d_cut = math.hypot(x + 0.5 - 14.8, y + 0.5 - 10.6)
            if d_outer <= 7.8 and d_cut >= 5.6:
                if d_outer < 4.5:
                    px(c, x, y, pal["p"])
                elif d_outer < 6.4:
                    px(c, x, y, pal["r"])
                else:
                    px(c, x, y, pal["R"])
    # Specular crescent edge glow
    px(c, 6, 8, pal["W"])
    px(c, 5, 10, pal["p"])
    px(c, 6, 15, pal["p"])
    # Mischievous glowing golden slit eye!
    px(c, 8, 12, pal["Y"])
    px(c, 9, 12, pal["Y"])
    px(c, 9, 13, pal["d"])
    px(c, 8, 13, pal["Y"])
    # Tiny flying bat silhouette & crimson ember sparks
    bat = [
        "R.R.R",
        ".pRp.",
    ]
    draw_grid(bat, pal, c, ox=15, oy=6)
    sparkle(c, 18, 13, pal["W"], pal["r"], big=False)
    px(c, 14, 16, pal["Y"])
    return upscale(add_outline(c), 4)


def build_cata_eclipse() -> Image.Image:
    """Violet-gold ring eclipse with peeking shadowy eyes."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#ff9f2e"),
        "v": hex_rgba("#d96bff"),
        "V": hex_rgba("#8a2be2"),
        "k": hex_rgba("#1b0e2e"),
        "c": hex_rgba("#6fffe9"),
    }
    c = create_canvas(24, 24)
    # Outer violet corona flares
    for x, y in ((12, 3), (12, 20), (3, 12), (20, 12), (5, 5), (18, 5), (5, 18), (18, 18)):
        px(c, x, y, pal["v"])
    # Golden solar corona ring
    draw_ellipse(c, 12.0, 12.0, 8.2, 8.2, pal["V"])
    draw_ellipse(c, 12.0, 12.0, 7.2, 7.2, pal["y"])
    draw_ellipse(c, 12.0, 12.0, 6.4, 6.4, pal["Y"])
    # Dark eclipse moon disc inside
    draw_ellipse(c, 12.0, 12.0, 5.2, 5.2, pal["k"])
    # Cheeky peeking shadowy glowing eyes!
    px(c, 9, 11, pal["Y"])
    px(c, 10, 11, pal["W"])
    px(c, 10, 12, pal["y"])
    px(c, 14, 11, pal["W"])
    px(c, 15, 11, pal["Y"])
    px(c, 14, 12, pal["y"])
    # Diamond ring flare on upper-right rim!
    sparkle(c, 17, 7, pal["W"], pal["c"], big=True)
    return upscale(add_outline(c), 4)


def build_cata_gilded() -> Image.Image:
    """Sparkling golden sun-coin showering gold droplets."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffc938"),
        "a": hex_rgba("#e08b19"),
        "A": hex_rgba("#9c520d"),
    }
    c = create_canvas(24, 24)
    # Radiant sun rays around coin
    for rx, ry in ((12, 2), (12, 3), (4, 10), (3, 10), (19, 10), (20, 10), (6, 4), (17, 4)):
        px(c, rx, ry, pal["Y"])
    # Plump golden sun-coin medallion
    draw_ellipse(c, 12.0, 10.6, 6.6, 6.4, pal["A"])
    draw_ellipse(c, 12.0, 10.4, 5.8, 5.6, pal["a"])
    draw_ellipse(c, 12.0, 10.2, 4.9, 4.7, pal["y"])
    draw_ellipse(c, 12.0, 9.8, 3.8, 3.6, pal["Y"])
    # Raised inner star/diamond emblem
    px(c, 12, 8, pal["W"])
    px(c, 11, 10, pal["a"])
    px(c, 12, 10, pal["W"])
    px(c, 13, 10, pal["a"])
    px(c, 12, 12, pal["a"])
    # Showering gold droplets / mini coins falling down!
    for dx, dy in ((7, 17), (10, 19), (14, 18), (17, 17), (12, 20)):
        px(c, dx, dy, pal["y"])
        px(c, dx, dy - 1, pal["Y"])
    sparkle(c, 18, 6, pal["W"], pal["Y"], big=False)
    sparkle(c, 5, 13, pal["W"], pal["Y"], big=False)
    return upscale(add_outline(c), 4)


def build_cata_tempest() -> Image.Image:
    """Swirling magenta-cyan lightning storm cloud."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "c": hex_rgba("#5ef2ff"),
        "C": hex_rgba("#1bb8e0"),
        "m": hex_rgba("#ff6ef0"),
        "M": hex_rgba("#b832e0"),
        "d": hex_rgba("#562285"),
        "v": hex_rgba("#2f1a5e"),
        "Y": hex_rgba("#ffe44d"),
    }
    c = create_canvas(24, 24)
    # Fluffy swirling storm cloud puffs
    draw_ellipse(c, 12.0, 8.6, 5.2, 4.0, pal["M"])
    draw_ellipse(c, 7.6, 10.6, 3.8, 3.2, pal["d"])
    draw_ellipse(c, 16.4, 10.6, 3.8, 3.2, pal["d"])
    draw_ellipse(c, 12.0, 11.4, 6.8, 2.8, pal["v"])
    # Bright swirl highlight along cloud top
    draw_ellipse(c, 10.6, 7.4, 3.2, 1.8, pal["m"])
    px(c, 14, 8, pal["c"])
    px(c, 15, 9, pal["C"])
    # Jagged glowing cyan lightning bolt (center)
    bolt = [
        "..CW",
        ".cW.",
        "cWWc",
        "..c.",
        ".cW.",
        "W...",
    ]
    draw_grid(bolt, pal, c, ox=9, oy=13)
    # Smaller golden-magenta bolt (right)
    bolt_r = [
        ".Y",
        "Ym",
        "Y.",
    ]
    draw_grid(bolt_r, pal, c, ox=16, oy=14)
    sparkle(c, 5, 6, pal["W"], pal["c"], big=False)
    return upscale(add_outline(c), 4)


def build_fx_fog_cloud() -> Image.Image:
    """Fluffy cartoon lavender-indigo mystery fog cloud with tiny '?' sparkle."""
    pal = {
        ".": None,
        "l": hex_rgba("#d2c7ff"),
        "L": hex_rgba("#8e7fd9"),
        "i": hex_rgba("#604fb0"),
        "d": hex_rgba("#3b2f78"),
        "k": hex_rgba("#241952"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#f5a623"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Puffy cartoon mystery cloud
    draw_ellipse(c, 12.0, 12.6, 6.2, 4.8, pal["i"])
    draw_ellipse(c, 7.2, 13.8, 3.8, 3.2, pal["i"])
    draw_ellipse(c, 16.8, 13.8, 3.8, 3.2, pal["i"])
    # Inner lavender shading
    draw_ellipse(c, 12.0, 11.4, 4.8, 3.6, pal["L"])
    draw_ellipse(c, 8.2, 12.6, 2.8, 2.2, pal["L"])
    draw_ellipse(c, 15.8, 12.8, 2.6, 2.0, pal["L"])
    # Top bright cloud highlights
    draw_ellipse(c, 11.0, 9.6, 3.0, 1.5, pal["l"])
    px(c, 7, 12, pal["l"])
    # Crisp bottom shade
    for x in range(7, 18):
        px(c, x, 16, pal["d"])
    # Crisp golden '?' mystery mark with dark shadow for instant readability!
    qmark = [
        ".YYY.",
        "Yk.kY",
        "...YY",
        "..YYk",
        "..yk.",
        ".....",
        "..Yk.",
    ]
    draw_grid(qmark, pal, c, ox=10, oy=9)
    sparkle(c, 19, 6, pal["W"], pal["Y"], big=False)
    return upscale(add_outline(c), 4)


def build_fx_zk_shield() -> Image.Image:
    """Glowing emerald-gold padlock hex shield for ZK-sealed garrisons."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "E": hex_rgba("#9effcf"),
        "e": hex_rgba("#2fe694"),
        "g": hex_rgba("#0fa66a"),
        "d": hex_rgba("#0a6644"),
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffc938"),
        "a": hex_rgba("#b8751d"),
        "k": hex_rgba("#122620"),
    }
    c = create_canvas(24, 24)
    # Chunky golden-rimmed shield silhouette
    shield = [
        "....yyyyyyyy....",
        "..yyYEEEEEEYyy..",
        ".yYEEeeeeeeEEYy.",
        ".yYEeeeeeeeeEYy.",
        ".yYEeeeeeeeeEYy.",
        ".yYeeeggggeeEYy.",
        ".yYeeeggggeeEYy.",
        "..yYeeggggeEYy..",
        "..ayeggggggeya..",
        "...ayeggggeya...",
        "....aygggdya....",
        ".....ayddya.....",
        "......ayya......",
        ".......aa.......",
    ]
    draw_grid(shield, pal, c, ox=4, oy=5)
    # Crisp golden padlock icon emblazoned in center!
    lock = [
        ".YY.",
        "Y..Y",
        "YYYY",
        "YkkY",
        "Yyky",
        "aYYa",
    ]
    draw_grid(lock, pal, c, ox=10, oy=8)
    sparkle(c, 6, 6, pal["W"], pal["E"], big=False)
    sparkle(c, 18, 13, pal["W"], pal["Y"], big=False)
    return upscale(add_outline(c), 4)


def build_badge_oathbreaker() -> Image.Image:
    """Cheeky cracked golden treaty scroll pierced by a tiny crimson dagger."""
    pal = {
        ".": None,
        "P": hex_rgba("#fff0bd"),
        "p": hex_rgba("#e6c97a"),
        "s": hex_rgba("#b58f43"),
        "r": hex_rgba("#ff4d63"),
        "R": hex_rgba("#bd1e38"),
        "W": hex_rgba("#ffffff"),
        "b": hex_rgba("#dce8f2"),
        "B": hex_rgba("#8fa3b8"),
        "Y": hex_rgba("#ffe44d"),
        "k": hex_rgba("#3a222b"),
    }
    c = create_canvas(24, 24)
    # Rolled parchment treaty scroll with zig-zag crack!
    scroll = [
        "ssPPPPPPPPss",
        ".pPPPPkPPPp.",
        ".pPPPkPPPPp.",
        ".pPPkPPrRpp.",
        ".pPPsPRRRpp.",
        ".pPPPkPrRpp.",
        ".pPPPPkPPPp.",
        ".pPPPkPPPPp.",
        "ssppppppppss",
    ]
    draw_grid(scroll, pal, c, ox=5, oy=7)
    # Crimson dagger piercing diagonally across the broken wax seal!
    blade = [
        "Y..",
        ".Y.",
        "..bW",
        "...bW",
        "....bW",
        ".....bW",
        "......r",
    ]
    draw_grid(blade, pal, c, ox=6, oy=6)
    # Crossguard highlight
    px(c, 9, 6, pal["Y"])
    px(c, 6, 9, pal["Y"])
    px(c, 15, 16, pal["r"])
    px(c, 16, 17, pal["R"])
    px(c, 17, 17, pal["r"])
    sparkle(c, 18, 6, pal["W"], pal["r"], big=False)
    return upscale(add_outline(c), 4)


def build_badge_warband() -> Image.Image:
    """Crossed gold war-pennant banner crest for Warbands."""
    pal = {
        ".": None,
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#ffc938"),
        "a": hex_rgba("#b8751d"),
        "b": hex_rgba("#4faeff"),
        "B": hex_rgba("#2468d9"),
        "r": hex_rgba("#ff4d6d"),
        "R": hex_rgba("#b82040"),
        "W": hex_rgba("#ffffff"),
    }
    c = create_canvas(24, 24)
    # Left waving sapphire swallowtail banner
    ban_l = [
        "bBBb",
        "bYBb",
        ".bBB",
        "..b.",
    ]
    draw_grid(ban_l, pal, c, ox=4, oy=6)
    # Right waving ruby swallowtail banner
    ban_r = [
        "rRRr",
        "rYRr",
        "RRr.",
        ".r..",
    ]
    draw_grid(ban_r, pal, c, ox=16, oy=6)
    # Crossed golden spear poles!
    for i in range(13):
        px(c, 6 + i, 17 - i, pal["a"])
        px(c, 6 + i, 16 - i, pal["y"])
        px(c, 17 - i, 17 - i, pal["a"])
        px(c, 17 - i, 16 - i, pal["y"])
    # Golden spear tips
    px(c, 18, 4, pal["W"])
    px(c, 5, 4, pal["W"])
    # Center gilded diamond war-crest
    crest = [
        "..YY..",
        ".YrrY.",
        "YrWRrY",
        "YrrrrY",
        ".yRRy.",
        "..aa..",
    ]
    draw_grid(crest, pal, c, ox=9, oy=10)
    sparkle(c, 12, 4, pal["W"], pal["Y"], big=False)
    return upscale(add_outline(c), 4)


def build_fx_swords() -> Image.Image:
    """Crossed pixel blades with bright clash star for active battles/marches."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "s": hex_rgba("#dceeff"),
        "S": hex_rgba("#8ba6c7"),
        "d": hex_rgba("#4c6180"),
        "Y": hex_rgba("#ffe44d"),
        "y": hex_rgba("#d98b1e"),
        "h": hex_rgba("#7a4424"),
        "r": hex_rgba("#ff5e6c"),
    }
    c = create_canvas(24, 24)
    # Diagonal steel blade 1 (bottom-left hilt -> top-right tip)
    for i in range(11):
        px(c, 6 + i, 17 - i, pal["S"])
        px(c, 7 + i, 17 - i, pal["s"])
        px(c, 6 + i, 16 - i, pal["W"] if i > 6 else pal["s"])
    px(c, 18, 5, pal["W"])
    px(c, 18, 6, pal["s"])
    px(c, 17, 5, pal["s"])
    # Diagonal steel blade 2 (bottom-right hilt -> top-left tip)
    for i in range(11):
        px(c, 17 - i, 17 - i, pal["S"])
        px(c, 16 - i, 17 - i, pal["s"])
        px(c, 17 - i, 16 - i, pal["W"] if i > 6 else pal["s"])
    px(c, 5, 5, pal["W"])
    px(c, 5, 6, pal["s"])
    px(c, 6, 5, pal["s"])
    # Golden crossguards & hilts
    for gx, gy in ((6, 15), (7, 16), (8, 17), (9, 18)):
        px(c, gx, gy, pal["Y"])
    px(c, 5, 18, pal["h"])
    px(c, 4, 19, pal["r"])
    for gx, gy in ((17, 15), (16, 16), (15, 17), (14, 18)):
        px(c, gx, gy, pal["Y"])
    px(c, 18, 18, pal["h"])
    px(c, 19, 19, pal["r"])
    # Bright clash star spark right where blades cross!
    sparkle(c, 12, 11, pal["W"], pal["Y"], big=True)
    return upscale(add_outline(c), 4)


def build_fx_compass() -> Image.Image:
    """Antique-gold & cyan playful pixel cartographer compass rose (32x32->128x128)."""
    pal = {
        ".": None,
        "W": hex_rgba("#ffffff"),
        "C": hex_rgba("#99ffff"),
        "c": hex_rgba("#38e8ff"),
        "q": hex_rgba("#129ec4"),
        "Y": hex_rgba("#fff08a"),
        "y": hex_rgba("#f5be3b"),
        "a": hex_rgba("#c4801e"),
        "A": hex_rgba("#7a4a12"),
        "n": hex_rgba("#273054"),
        "N": hex_rgba("#191e38"),
    }
    c = create_canvas(32, 32)
    # Subtle antique brass compass ring + dark translucent dial
    draw_ellipse(c, 16.0, 16.0, 11.4, 11.4, pal["A"])
    draw_ellipse(c, 16.0, 16.0, 10.6, 10.6, pal["y"])
    draw_ellipse(c, 16.0, 16.0, 9.2, 9.2, pal["n"])
    draw_ellipse(c, 16.0, 16.0, 7.6, 7.6, pal["N"])

    # Minor diagonal compass star points (NW, NE, SW, SE)
    for d in range(1, 7):
        px(c, 16 - d, 16 - d, pal["a"])
        px(c, 16 + d, 16 - d, pal["a"])
        px(c, 16 - d, 16 + d, pal["a"])
        px(c, 16 + d, 16 + d, pal["a"])
        if d <= 4:
            px(c, 15 - d, 16 - d, pal["y"])
            px(c, 17 + d, 16 - d, pal["y"])
            px(c, 15 - d, 16 + d, pal["y"])
            px(c, 17 + d, 16 + d, pal["y"])

    # Cardinal East / West / South gold points
    for i in range(1, 13):
        hw = 2 if i <= 4 else (1 if i <= 8 else 0)
        for dx in range(-hw, hw + 1):
            px(c, 16 + dx, 16 + i, pal["Y"] if dx < 0 else (pal["y"] if dx == 0 else pal["a"]))
            px(c, 16 + i, 16 + dx, pal["Y"] if dx < 0 else (pal["y"] if dx == 0 else pal["a"]))
            px(c, 16 - i, 16 + dx, pal["Y"] if dx < 0 else (pal["y"] if dx == 0 else pal["a"]))

    # Iconic North pointer glowing cyan-white!
    for i in range(1, 14):
        hw = 2 if i <= 4 else (1 if i <= 9 else 0)
        for dx in range(-hw, hw + 1):
            px(c, 16 + dx, 16 - i, pal["W"] if dx < 0 else (pal["c"] if dx == 0 else pal["q"]))

    # Center jewel pivot pin
    draw_ellipse(c, 16.0, 16.0, 2.3, 2.3, pal["y"])
    draw_ellipse(c, 16.0, 16.0, 1.3, 1.3, pal["W"])
    # Brass tick marks on ring
    px(c, 16, 1, pal["W"])
    px(c, 16, 30, pal["Y"])
    px(c, 1, 16, pal["Y"])
    px(c, 30, 16, pal["Y"])
    return upscale(add_outline(c), 4)


# =============================================================================
# 8. VALIDATION & CONTACT SHEET
# =============================================================================


def validate_sprite(path: Path) -> dict:
    im = Image.open(path)
    assert im.mode == "RGBA", f"{path.name}: expected RGBA, got {im.mode}"
    w, h = im.size
    corners = [
        im.getpixel((0, 0))[3],
        im.getpixel((w - 1, 0))[3],
        im.getpixel((0, h - 1))[3],
        im.getpixel((w - 1, h - 1))[3],
    ]
    assert all(a == 0 for a in corners), f"{path.name}: non-transparent corners {corners}"
    pixels = list(im.get_flattened_data())
    opaque = [p for p in pixels if p[3] > 20]
    coverage = len(opaque) / len(pixels)
    assert coverage > 0.08, f"{path.name}: suspiciously empty coverage={coverage:.3f}"
    avg_sat = 0.0
    for r, g, b, _ in opaque[::4]:
        mx, mn = max(r, g, b), min(r, g, b)
        avg_sat += (mx - mn) / max(1, mx)
    avg_sat /= max(1, len(opaque[::4]))
    return {
        "width": w,
        "height": h,
        "coverage": round(coverage, 3),
        "avgSaturation": round(avg_sat, 3),
        "cornersAlpha": corners,
    }


def make_checker(w: int, h: int, cell: int = 12) -> Image.Image:
    bg = Image.new("RGBA", (w, h), (48, 42, 68, 255))
    d = ImageDraw.Draw(bg)
    for y in range(0, h, cell):
        for x in range(0, w, cell):
            if ((x // cell) + (y // cell)) % 2 == 0:
                d.rectangle((x, y, x + cell - 1, y + cell - 1), fill=(72, 64, 98, 255))
    return bg


def build_contact_sheet(entries: List[Tuple[str, Path]]) -> None:
    cols = 6
    cell_w, cell_h = 160, 176
    rows = math.ceil(len(entries) / cols)
    sheet = make_checker(cols * cell_w + 24, rows * cell_h + 24, cell=12)
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 12)
    except Exception:
        font = ImageFont.load_default()

    for idx, (label, path) in enumerate(entries):
        col = idx % cols
        row = idx // cols
        x0 = 12 + col * cell_w
        y0 = 12 + row * cell_h
        im = Image.open(path).convert("RGBA")
        # Draw subtle card border
        draw.rectangle((x0 + 4, y0 + 4, x0 + cell_w - 4, y0 + cell_h - 4), outline=(140, 130, 180, 160), width=1)
        # Fit sprite cleanly inside 128x128 preview slot
        slot = 128
        scale = min(slot / im.width, slot / im.height)
        nw = max(1, int(round(im.width * scale)))
        nh = max(1, int(round(im.height * scale)))
        resample = Image.Resampling.LANCZOS if im.width >= 200 else Image.Resampling.NEAREST
        thumb = im.resize((nw, nh), resample)
        sheet.alpha_composite(thumb, (x0 + (cell_w - nw) // 2, y0 + 12 + (slot - nh) // 2))
        # Label pill
        draw.rectangle((x0 + 6, y0 + cell_h - 28, x0 + cell_w - 6, y0 + cell_h - 8), fill=(20, 16, 34, 215))
        draw.text((x0 + 10, y0 + cell_h - 24), label, fill=(248, 245, 255, 255), font=font)

    sheet.save(PREVIEW_PATH)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    manifest: Dict[str, dict] = {}
    sheet_entries: List[Tuple[str, Path]] = []

    def register(name: str, category: str, path: Path, grid: str, animated: bool = False, frames: Optional[List[str]] = None) -> None:
        stats = validate_sprite(path)
        entry = {
            "path": f"/sprites/{path.name}",
            "category": category,
            "grid": grid,
            "width": stats["width"],
            "height": stats["height"],
            "coverage": stats["coverage"],
            "avgSaturation": stats["avgSaturation"],
        }
        if animated:
            entry["animated"] = True
            entry["frames"] = frames
        manifest[name] = entry
        sheet_entries.append((name, path))
        print(f"  [OK] {path.name:30s} {stats['width']:3d}x{stats['height']:<3d} cov={stats['coverage']:.2f} sat={stats['avgSaturation']:.2f}")

    print("1) Building circular transparent portrait badges & hex emblem...")
    badge_specs = [
        ("portrait-vanguard", "unit-vanguard.jpg", (512.0, 509.0), 468.0),
        ("portrait-ranger", "unit-ranger.jpg", (510.0, 511.0), 455.0),
        ("portrait-arcanist", "unit-arcanist.jpg", (512.0, 512.0), 434.0),
        ("portrait-raider", "unit-raider.jpg", (512.0, 512.0), 457.0),
    ]
    for name, src_name, ctr, rad in badge_specs:
        dst = OUT_DIR / f"{name}.png"
        make_circular_badge(ASSETS_DIR / src_name, dst, center=ctr, radius=rad, out_size=256)
        register(name, "portrait", dst, "256x256")

    emblem_dst = OUT_DIR / "emblem.png"
    make_hex_emblem(ASSETS_DIR / "emblem.jpg", emblem_dst, out_size=256)
    register("emblem", "emblem", emblem_dst, "256x256")

    print("2) Building animated 32x32->128x128 monster map sprites...")
    monsters = [
        ("shellbasher", build_shellbasher),
        ("peepbow", build_peepbow),
        ("fizzlewiz", build_fizzlewiz),
        ("stabnib", build_stabnib),
    ]
    for mname, builder in monsters:
        f0 = builder(0)
        f1 = builder(1)
        p_def = OUT_DIR / f"sprite-{mname}.png"
        p_f0 = OUT_DIR / f"sprite-{mname}-f0.png"
        p_f1 = OUT_DIR / f"sprite-{mname}-f1.png"
        f0.save(p_def)
        f0.save(p_f0)
        f1.save(p_f1)
        register(
            f"sprite-{mname}",
            "monster",
            p_def,
            "32x32@4x",
            animated=True,
            frames=[f"/sprites/{p_f0.name}", f"/sprites/{p_f1.name}"],
        )
        register(f"sprite-{mname}-f0", "monster-frame", p_f0, "32x32@4x")
        register(f"sprite-{mname}-f1", "monster-frame", p_f1, "32x32@4x")

    print("3) Building Keep upgrade tier sprites...")
    p_k1 = OUT_DIR / "keep-lv1.png"
    build_keep_lv1().save(p_k1)
    register("keep-lv1", "keep", p_k1, "32x32@4x")

    p_k2 = OUT_DIR / "keep-lv2.png"
    quantize_reference_sprite(
        ASSETS_DIR / "stronghold-sprite.png",
        p_k2,
        canvas_px=64,
        out_scale=2,
        colors=48,
        bottom_align=True,
        padding=2,
        saturation=1.26,
        contrast=1.10,
    )
    register("keep-lv2", "keep", p_k2, "64x64@2x")

    p_k3 = OUT_DIR / "keep-lv3.png"
    build_keep_lv3().save(p_k3)
    register("keep-lv3", "keep", p_k3, "32x32@4x")

    print("4) Building Rift dungeon tier sprites...")
    p_r1 = OUT_DIR / "rift-t1.png"
    build_rift_t1().save(p_r1)
    register("rift-t1", "rift", p_r1, "32x32@4x")

    p_r2 = OUT_DIR / "rift-t2.png"
    quantize_reference_sprite(
        ASSETS_DIR / "rift-portal-sprite.png",
        p_r2,
        canvas_px=64,
        out_scale=2,
        colors=48,
        bottom_align=False,
        padding=2,
        saturation=1.28,
        contrast=1.10,
    )
    register("rift-t2", "rift", p_r2, "64x64@2x")

    p_r3 = OUT_DIR / "rift-t3.png"
    build_rift_t3().save(p_r3)
    register("rift-t3", "rift", p_r3, "32x32@4x")

    print("5) Building biome pixel prop overlays (24x24->96x96)...")
    for name, fn in (
        ("prop-meadow", build_prop_meadow),
        ("prop-crags", build_prop_crags),
        ("prop-peaks", build_prop_peaks),
        ("prop-marsh", build_prop_marsh),
        ("prop-ashlands", build_prop_ashlands),
    ):
        p = OUT_DIR / f"{name}.png"
        fn().save(p)
        register(name, "prop", p, "24x24@4x")

    print("6) Building trap & relic pixel icons + loot chest...")
    for name, fn in (
        ("trap-spikes", build_trap_spikes),
        ("trap-snare", build_trap_snare),
        ("trap-decoy", build_trap_decoy),
    ):
        p = OUT_DIR / f"{name}.png"
        fn().save(p)
        register(name, "trap", p, "24x24@4x")

    for name, fn in (
        ("relic-cloak", build_relic_cloak),
        ("relic-dagger", build_relic_dagger),
        ("relic-crown", build_relic_crown),
        ("relic-horn", build_relic_horn),
    ):
        p = OUT_DIR / f"{name}.png"
        fn().save(p)
        register(name, "relic", p, "24x24@4x")

    p_chest = OUT_DIR / "loot-chest.png"
    quantize_reference_sprite(
        ASSETS_DIR / "relic-chest-sprite.png",
        p_chest,
        canvas_px=64,
        out_scale=2,
        colors=44,
        bottom_align=False,
        padding=2,
    )
    register("loot-chest", "loot", p_chest, "64x64@2x")

    print("7) Building Wave 3 expansion sprites (structures, mobs, cataclysms, badges, ornaments)...")
    for name, fn in (
        ("struct-barracks", build_struct_barracks),
        ("struct-watchtower", build_struct_watchtower),
        ("struct-vault", build_struct_vault),
    ):
        p = OUT_DIR / f"{name}.png"
        fn().save(p)
        register(name, "structure", p, "24x24@4x")

    for name, fn in (
        ("mob-slime", build_mob_slime),
        ("mob-mimic", build_mob_mimic),
        ("mob-golem", build_mob_golem),
    ):
        p = OUT_DIR / f"{name}.png"
        fn().save(p)
        register(name, "mob", p, "24x24@4x")

    for name, fn in (
        ("cata-bloodmoon", build_cata_bloodmoon),
        ("cata-eclipse", build_cata_eclipse),
        ("cata-gilded", build_cata_gilded),
        ("cata-tempest", build_cata_tempest),
    ):
        p = OUT_DIR / f"{name}.png"
        fn().save(p)
        register(name, "cataclysm", p, "24x24@4x")

    for name, fn in (
        ("fx-fog-cloud", build_fx_fog_cloud),
        ("fx-zk-shield", build_fx_zk_shield),
        ("badge-oathbreaker", build_badge_oathbreaker),
        ("badge-warband", build_badge_warband),
        ("fx-swords", build_fx_swords),
    ):
        p = OUT_DIR / f"{name}.png"
        fn().save(p)
        register(name, "badge", p, "24x24@4x")

    p_compass = OUT_DIR / "fx-compass.png"
    build_fx_compass().save(p_compass)
    register("fx-compass", "ornament", p_compass, "32x32@4x")

    manifest_path = OUT_DIR / "manifest.json"
    with manifest_path.open("w", encoding="utf-8") as f:
        json.dump(
            {
                "version": 2,
                "count": len(manifest),
                "sprites": manifest,
            },
            f,
            indent=2,
        )
    print(f"\nWrote manifest: {manifest_path} ({len(manifest)} entries)")

    build_contact_sheet(sheet_entries)
    print(f"Wrote contact sheet: {PREVIEW_PATH}")


if __name__ == "__main__":
    main()
