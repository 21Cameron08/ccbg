"""Basketball: size-7 ball with pebbled leather, seam channels and a normal map."""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

import lib

RADIUS = 0.1193  # 29.5" circumference


def seam_distance(W, H):
    """Angular distance (radians, approx) from every texel to the nearest seam."""
    u = (np.arange(W) + 0.5) / W
    v = (np.arange(H) + 0.5) / H
    lon = (u * 2 - 1) * math.pi
    lat = (v - 0.5) * math.pi          # v up
    lon, lat = np.meshgrid(lon, lat)
    # Blender UV sphere: pole along Z
    x = np.cos(lat) * np.cos(lon)
    y = np.cos(lat) * np.sin(lon)
    z = np.sin(lat)
    d = np.minimum(np.abs(np.arcsin(np.clip(z, -1, 1))),      # equator
                   np.abs(np.arcsin(np.clip(x, -1, 1))))      # meridian circle
    # the two side loops: x^2 - k*z^2 - c = 0 (elongated loops around the +-X axis)
    k, c = 0.823, 0.2025
    f = x * x - k * z * z - c
    gx, gy, gz = 2 * x, 0 * y, -2 * k * z
    dot = gx * x + gy * y + gz * z
    tx, ty, tz = gx - dot * x, gy - dot * y, gz - dot * z
    gn = np.sqrt(tx * tx + ty * ty + tz * tz) + 1e-6
    d = np.minimum(d, np.abs(f) / gn)
    return d, (x, y, z)


def build_textures():
    W, H = 1024, 512
    d, (x, y, z) = seam_distance(W, H)
    rng = np.random.default_rng(7)
    # pebble height: blurred noise thresholded into bumps
    noise = rng.random((H, W)).astype(np.float32)
    peb = np.asarray(Image.fromarray((noise * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.9)), dtype=np.float32) / 255
    peb = np.clip((peb - 0.5) * 9 + 0.5, 0, 1)
    seam_w = 0.036
    groove = np.clip(d / seam_w, 0, 1)
    groove = groove * groove * (3 - 2 * groove)      # 0 in channel, 1 on leather

    # base colour
    base = np.array(lib.hex_rgb("#c8561b"))
    dark = np.array(lib.hex_rgb("#9a3d10"))
    seam = np.array(lib.hex_rgb("#17110d"))
    mott = np.asarray(Image.fromarray((rng.random((H // 8, W // 8)) * 255).astype(np.uint8)).resize((W, H), Image.BICUBIC), dtype=np.float32) / 255
    leather = base[None, None, :] * (0.86 + 0.14 * peb[..., None]) * (0.94 + 0.12 * mott[..., None])
    leather = leather * 0.75 + dark[None, None, :] * 0.25 * (1 - peb[..., None]) + leather * 0.25
    line = np.clip((d - seam_w * 0.55) / (seam_w * 0.25), 0, 1)[..., None]
    col = seam[None, None, :] * (1 - line) + leather * line
    img = Image.fromarray((np.clip(col, 0, 1) * 255).astype(np.uint8)[::-1])

    # wordmark stamped on one panel
    draw = ImageDraw.Draw(img)
    f = ImageFont.truetype(lib.font("Graduate-Regular.ttf"), 27)
    txt = "ORBITERS"
    tw = draw.textlength(txt, font=f)
    cx, cy = int(W * 0.625), int(H * 0.36)
    draw.text((cx - tw / 2, cy - 15), txt, font=f, fill=(20, 14, 10))
    f2 = ImageFont.truetype(lib.font("BebasNeue-Regular.ttf"), 15)
    t2 = "OFFICIAL GAME BALL"
    draw.text((cx - draw.textlength(t2, font=f2) / 2, cy + 17), t2, font=f2, fill=(20, 14, 10))
    color = lib.save_pil(img, "ball_color.jpg", quality=92)

    # normal map from height
    height = peb * 0.35 + groove * 1.6
    hy, hx = np.gradient(height)
    s = 1.6
    n = np.stack([-hx * s, -hy * s, np.ones_like(hx)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    nimg = Image.fromarray(((n * 0.5 + 0.5) * 255).astype(np.uint8)[::-1])
    normal = lib.save_pil(nimg, "ball_normal.jpg", quality=92)
    return color, normal


def build():
    lib.reset_scene()
    color, normal = build_textures()
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=RADIUS)
    ball = bpy.context.active_object
    ball.name = "Basketball"
    bpy.ops.object.shade_smooth()
    mat = lib.material("BallLeather", "#c8561b", rough=0.62, image=color,
                       normal_image=normal, normal_strength=1.0)
    ball.data.materials.append(mat)
    return ball


if __name__ == "__main__":
    ball = build()
    lib.export_glb(os.path.join(lib.ASSETS, "ball.glb"))
    if "--preview" in sys.argv:
        lib.render_preview("/tmp/claude-0/s/336194916490/scratchpad/ball.png", (0.32, -0.42, 0.18), (0, 0, 0), res=(700, 700))
