"""Orbiters Arena - the Orlando Orbiters' home gym.

A traditional college fieldhouse: hardwood court ringed by a rectangular lower
bowl, sideline balconies, brick walls with tall arched end windows, and a
vaulted roof on blue steel crescent trusses hung with banners.

Outputs public/assets/arena.glb plus seats.json (instanced seat transforms).
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
import numpy as np

import lib
from lib import MeshBuilder, Loft
import arena_textures as T
from arena_textures import (BLUE, BLUE_DARK, BLACK, WHITE, HALF_L, HALF_W, FLOOR_HX, FLOOR_HY,
                            BASKET_X, BOARD_X)

# ------------------------------------------------------------ dimensions ---
FX, FY = 19.6, 10.6            # front wall of the lower bowl (half extents)
ROWS, TREAD, RISE, H0 = 14, 0.85, 0.42, 0.90
ZC = H0 + ROWS * RISE          # concourse level
BOWL_D = ROWS * TREAD
WX, WY = 34.5, 33.0            # building walls (half extents)
SPRING, APEX = 14.0, 24.0      # roof springline / apex
UP_O, UP_ROWS, UP_TREAD, UP_RISE, UP_Z0, UP_HS = 14.4, 9, 0.80, 0.50, 8.0, 31.5
SEAT_PITCH = 0.53
TRUSS_X = [-25.875, -17.25, -8.625, 0.0, 8.625, 17.25, 25.875]


def roof_z(y):
    return SPRING + (APEX - SPRING) * (1 - (y / WY) ** 2)


def chord_z(y):
    return 13.0 + 7.2 * (1 - (y / WY) ** 2)


# ------------------------------------------------------------- materials ---
class Mats:
    def __init__(self):
        self.list = []
        self.idx = {}

    def add(self, key, mat):
        self.idx[key] = len(self.list)
        self.list.append(mat)
        return self.idx[key]

    def __getitem__(self, key):
        return self.idx[key]


def make_materials():
    m = Mats()
    signs = T.signs_texture()
    m.add("concrete", lib.material("Concrete", "#2a2d34", rough=0.92))
    m.add("tread", lib.material("Tread", "#3b3f49", rough=0.9))
    m.add("floor", lib.material("ArenaFloor", "#15171c", rough=0.55))
    m.add("brick", lib.material("Brick", "#ffffff", rough=0.9, image=T.brick_texture()))
    m.add("ceiling", lib.material("Ceiling", "#0b0c0f", rough=0.95))
    m.add("steel", lib.material("SteelBlue", BLUE_DARK, rough=0.5, metal=0.35))
    m.add("black", lib.material("BlackSteel", "#101115", rough=0.55, metal=0.3))
    m.add("signs", lib.material("Signs", "#ffffff", rough=0.75, image=signs))
    m.add("led", lib.material("SignsLED", "#ffffff", rough=0.4, image=signs, emissive_image=signs, emissive_strength=1.0))
    m.add("banner", lib.material("Banners", "#ffffff", rough=0.85, image=T.banners_texture()))
    win = T.window_texture()
    m.add("window", lib.material("Windows", "#ffffff", rough=0.3, image=win, emissive_image=win, emissive_strength=1.6))
    sb = T.scoreboard_texture()
    m.add("scoreboard", lib.material("Scoreboard", "#ffffff", rough=0.4, image=sb, emissive_image=sb, emissive_strength=1.4))
    m.add("light", lib.material("LightFixture", "#ffffff", rough=0.4, emissive="#fff6e6", emissive_strength=6.0))
    m.add("pad", lib.material("PadBlue", BLUE, rough=0.7))
    m.add("chair", lib.material("ChairBlue", "#1a4fb0", rough=0.75))
    m.add("flag", lib.material("Flag", "#ffffff", rough=0.85, image=T.flag_texture()))
    m.add("white", lib.material("WhitePaint", WHITE, rough=0.6))
    m.add("table", lib.material("TableTop", "#17191e", rough=0.4))
    return m


def make_hoop_materials():
    m = Mats()
    signs = bpy.data.images.get("signs.jpg")
    m.add("black", lib.material("HoopBlack", "#111216", rough=0.5, metal=0.4))
    m.add("pad", lib.material("HoopPad", BLUE, rough=0.7))
    m.add("signs", lib.material("HoopSigns", "#ffffff", rough=0.75, image=signs))
    m.add("rim", lib.material("Rim", "#e2531a", rough=0.45, metal=0.5))
    m.add("alu", lib.material("Aluminium", "#b9bec7", rough=0.35, metal=0.9))
    sc = T.shotclock_texture()
    m.add("clock", lib.material("ShotClock", "#ffffff", rough=0.4, image=sc, emissive_image=sc, emissive_strength=1.6))
    return m


# -------------------------------------------------------------- geometry ---
def prism8(mb, c, mat):
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    uv = [[(0, 0), (1, 0), (1, 1), (0, 1)]] * 6
    mb.add(c, faces, uv, mat, None, smooth=False)


def beam(mb, p0, p1, w, h, mat, up=(0, 0, 1)):
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    a = p1 - p0
    a /= np.linalg.norm(a)
    upv = np.asarray(up, float)
    side = np.cross(upv, a)
    if np.linalg.norm(side) < 1e-6:
        side = np.cross(np.array([1.0, 0, 0]), a)
    side /= np.linalg.norm(side)
    u2 = np.cross(a, side)
    c = []
    for p in (p0, p1):
        for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            c.append(p + side * sx * w / 2 + u2 * sy * h / 2)
    prism8(mb, c, mat)


def fq(mb, pts, mat, toward, uv_scale=None, uv=None):
    """Quad whose front faces `toward`; optional world-scaled tiling UVs."""
    pts = [np.asarray(p, float) for p in pts]
    n = np.cross(pts[1] - pts[0], pts[2] - pts[1])
    cen = sum(pts) / len(pts)
    if np.dot(n, np.asarray(toward, float) - cen) < 0:
        pts = [pts[1], pts[0], pts[3], pts[2]]
    if uv is None:
        if uv_scale is not None:
            su, sv = uv_scale
            U = np.linalg.norm(pts[1] - pts[0]) / su
            V = np.linalg.norm(pts[3] - pts[0]) / sv
            uv = [(0, 0), (U, 0), (U, V), (0, V)]
        else:
            uv = [(0, 0), (1, 0), (1, 1), (0, 1)]
    mb.add(pts, [(0, 1, 2, 3)], [list(uv)], mat, None, smooth=False)


def sign_quad(mb, pts, mat, strip, tile_len, u_center=False, u_range=None):
    """Quad textured with one strip of the signs atlas. pts: BL, BR, TR, TL as seen by the viewer."""
    pts = [np.asarray(p, float) for p in pts]
    v0, v1 = 1 - (strip + 1) / 4 + 0.004, 1 - strip / 4 - 0.004
    if u_range is None:
        L = np.linalg.norm(pts[1] - pts[0]) / tile_len
        if not u_center:
            L = max(round(L), 1)        # whole tiles so wordmarks never get cut at a corner
        u0 = 0.5 - L / 2 if u_center else 0.0
        u1 = u0 + L
    else:
        u0, u1 = u_range
    mb.add(pts, [(0, 1, 2, 3)], [[(u0, v0), (u1, v0), (u1, v1), (u0, v1)]], mat, None, smooth=False)


def torus(mb, center, R, r, mat, seg=40, tube=8):
    cx, cy, cz = center
    verts, faces, uvs = [], [], []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        for j in range(tube):
            b = 2 * math.pi * j / tube
            rr = R + r * math.cos(b)
            verts.append((cx + rr * math.cos(a), cy + rr * math.sin(a), cz + r * math.sin(b)))
    for i in range(seg):
        for j in range(tube):
            i2, j2 = (i + 1) % seg, (j + 1) % tube
            faces.append((i * tube + j, i2 * tube + j, i2 * tube + j2, i * tube + j2))
            uvs.append([(0, 0)] * 4)
    mb.add(verts, faces, uvs, mat, None, smooth=True)


def side_xy(side, s, o):
    """Local stand coords (s along the side as seen from the court, o outward) -> world x, y."""
    if side == 0:
        return s, FY + o
    if side == 1:
        return -s, -(FY + o)
    if side == 2:
        return FX + o, -s
    return -(FX + o), s


def side_half(side, o):
    return (FX if side < 2 else FY) + o


SIDE_YAW = [0.0, math.pi, -math.pi / 2, math.pi / 2]


def chair(mb, x, y, yaw, M):
    c, s = math.cos(yaw), math.sin(yaw)

    def b(lx, ly, lz, sx, sy, sz, mat):
        lib.box(mb, x + lx * c - ly * s, y + lx * s + ly * c, lz, sx, sy, sz, mat, rot_z=yaw)
    b(0, 0.0, 0.47, 0.48, 0.46, 0.09, M["chair"])
    b(0, 0.23, 0.80, 0.48, 0.07, 0.52, M["chair"])
    for lx in (-0.21, 0.21):
        for ly in (-0.18, 0.20):
            b(lx, ly, 0.215, 0.035, 0.035, 0.43, M["black"])


# ----------------------------------------------------------------- build ---
def build_court():
    mb = MeshBuilder()
    pts = [(-FLOOR_HX, -FLOOR_HY, 0), (FLOOR_HX, -FLOOR_HY, 0), (FLOOR_HX, FLOOR_HY, 0), (-FLOOR_HX, FLOOR_HY, 0)]
    mb.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], 0, None, smooth=False)
    mat = lib.material("CourtWood", "#ffffff", rough=0.28, image=T.court_texture())
    return mb.build("Court", [mat])


def build_shell(M, seats):
    mb = MeshBuilder()
    C = (0, 0, 6)   # generic "inside the arena" point for facing tests

    # ground slab around the hardwood
    fq(mb, [(-WX, -WY, -0.012), (WX, -WY, -0.012), (WX, WY, -0.012), (-WX, WY, -0.012)], M["floor"], (0, 0, 50))

    # ---- lower bowl: stepped ring -------------------------------------
    for side in range(4):
        P = lambda s, o, z: (*side_xy(side, s, o), z)
        hs0 = side_half(side, 0)
        # padded front wall with signage
        sign_quad(mb, [P(-hs0, 0, 0), P(hs0, 0, 0), P(hs0, 0, H0), P(-hs0, 0, H0)], M["signs"], 0, 14.4)
        beam(mb, P(-hs0, 0.03, H0 + 0.08), P(hs0, 0.03, H0 + 0.08), 0.10, 0.16, M["black"])
        for k in range(ROWS):
            o0, o1 = k * TREAD, (k + 1) * TREAD
            z0, z1 = H0 + k * RISE, H0 + (k + 1) * RISE
            ha, hb = side_half(side, o0), side_half(side, o1)
            mb.add([P(-ha, o0, z0), P(ha, o0, z0), P(hb, o1, z0), P(-hb, o1, z0)], [(0, 1, 2, 3)], None, M["tread"], None, smooth=False)
            mb.add([P(-hb, o1, z0), P(hb, o1, z0), P(hb, o1, z1), P(-hb, o1, z1)], [(0, 1, 2, 3)], None, M["concrete"], None, smooth=False)
            # seats
            aisles = (-7.0, 7.0) if side < 2 else (-4.2, 4.2)
            limit = hs0 + o0 - 0.75
            n = int(limit // SEAT_PITCH)
            for i in range(-n, n + 1):
                s = i * SEAT_PITCH
                if any(abs(s - a) < 0.62 for a in aisles):
                    continue
                x, y = side_xy(side, s, o0 + 0.50)
                seats.append((x, y, z0, SIDE_YAW[side], 0))

    # ---- concourse slab ring ---------------------------------------------
    yb, xb = FY + BOWL_D, FX + BOWL_D
    for sy in (-1, 1):
        fq(mb, [(-WX, sy * yb, ZC), (WX, sy * yb, ZC), (WX, sy * WY, ZC), (-WX, sy * WY, ZC)], M["tread"], (0, 0, 50))
    for sx in (-1, 1):
        fq(mb, [(sx * xb, -yb, ZC), (sx * WX, -yb, ZC), (sx * WX, yb, ZC), (sx * xb, yb, ZC)], M["tread"], (0, 0, 50))
    # rail at the top of the lower bowl (ends only; the balconies sit behind the sides)
    for sx in (-1, 1):
        beam(mb, (sx * (xb + 0.1), -yb, ZC + 1.0), (sx * (xb + 0.1), yb, ZC + 1.0), 0.06, 0.06, M["black"])
        for i in range(-10, 11):
            beam(mb, (sx * (xb + 0.1), i * yb / 10, ZC), (sx * (xb + 0.1), i * yb / 10, ZC + 1.0), 0.05, 0.05, M["black"])

    # ---- sideline balconies ------------------------------------------------
    for side in (0, 1):
        P = lambda s, o, z: (*side_xy(side, s, o), z)
        hs = UP_HS
        sign_quad(mb, [P(-hs, UP_O, ZC + 0.12), P(hs, UP_O, ZC + 0.12), P(hs, UP_O, UP_Z0), P(-hs, UP_O, UP_Z0)], M["led"], 1, 17.6)
        beam(mb, P(-hs, UP_O + 0.03, UP_Z0 + 0.5), P(hs, UP_O + 0.03, UP_Z0 + 0.5), 0.06, 0.06, M["black"])
        for i in range(-21, 22):
            beam(mb, P(i * hs / 21, UP_O + 0.03, UP_Z0), P(i * hs / 21, UP_O + 0.03, UP_Z0 + 0.5), 0.04, 0.04, M["black"])
        for k in range(UP_ROWS):
            o0, o1 = UP_O + k * UP_TREAD, UP_O + (k + 1) * UP_TREAD
            z0, z1 = UP_Z0 + k * UP_RISE, UP_Z0 + (k + 1) * UP_RISE
            mb.add([P(-hs, o0, z0), P(hs, o0, z0), P(hs, o1, z0), P(-hs, o1, z0)], [(0, 1, 2, 3)], None, M["tread"], None, smooth=False)
            mb.add([P(-hs, o1, z0), P(hs, o1, z0), P(hs, o1, z1), P(-hs, o1, z1)], [(0, 1, 2, 3)], None, M["concrete"], None, smooth=False)
            n = int((hs - 0.6) // SEAT_PITCH)
            for i in range(-n, n + 1):
                s = i * SEAT_PITCH
                if any(abs(s - a) < 0.62 for a in (-21.0, -10.5, 0.0, 10.5, 21.0)):
                    continue
                x, y = side_xy(side, s, o0 + 0.48)
                seats.append((x, y, z0, SIDE_YAW[side], 1))
        # balcony end walls
        o_end = UP_O + UP_ROWS * UP_TREAD
        z_end = UP_Z0 + UP_ROWS * UP_RISE
        for sg in (-1, 1):
            pts = [P(sg * hs, UP_O, ZC), P(sg * hs, o_end, ZC), P(sg * hs, o_end, z_end), P(sg * hs, UP_O, UP_Z0)]
            fq(mb, pts, M["concrete"], P(sg * (hs + 5), UP_O, ZC + 2))
            fq(mb, pts, M["concrete"], P(0, UP_O, ZC + 2))

    # ---- walls ---------------------------------------------------------------
    BR = (1.44, 1.2)
    for sy in (-1, 1):
        fq(mb, [(-WX, sy * WY, 0), (WX, sy * WY, 0), (WX, sy * WY, SPRING), (-WX, sy * WY, SPRING)], M["brick"], C, uv_scale=BR)
    N = 32
    for sx in (-1, 1):
        fq(mb, [(sx * WX, -WY, 0), (sx * WX, WY, 0), (sx * WX, WY, SPRING), (sx * WX, -WY, SPRING)], M["brick"], C, uv_scale=BR)
        # gable up to the roof vault
        for i in range(N):
            y0, y1 = -WY + 2 * WY * i / N, -WY + 2 * WY * (i + 1) / N
            pts = [(sx * WX, y0, SPRING), (sx * WX, y1, SPRING), (sx * WX, y1, roof_z(y1)), (sx * WX, y0, roof_z(y0))]
            uv = [(y0 / BR[0], 0), (y1 / BR[0], 0), (y1 / BR[0], (roof_z(y1) - SPRING) / BR[1]), (y0 / BR[0], (roof_z(y0) - SPRING) / BR[1])]
            n = np.cross(np.subtract(pts[1], pts[0]), np.subtract(pts[2], pts[1]))
            if n[0] * -sx < 0:
                pts, uv = [pts[1], pts[0], pts[3], pts[2]], [uv[1], uv[0], uv[3], uv[2]]
            mb.add(pts, [(0, 1, 2, 3)], [uv], M["brick"], None, smooth=False)
        # tall arched windows
        xw = sx * (WX - 0.06)
        W2 = 2.8
        for yc in (-17.6, -8.8, 0.0, 8.8, 17.6):
            top = roof_z(yc) - 1.3 - W2
            sill = 10.4
            prof = [(-W2, sill), (W2, sill), (W2, top)]
            prof += [(W2 * math.cos(a), top + W2 * math.sin(a)) for a in np.linspace(0, math.pi, 18)[1:-1]]
            prof += [(-W2, top)]
            pts = [(xw, yc - sx * s, z) for s, z in prof]     # s runs to the viewer's right
            uvs = [(s / 1.4, z / 1.4) for s, z in prof]
            mb.add(pts, [tuple(range(len(pts)))], [uvs], M["window"], None, smooth=False)
            # brick-coloured arch surround
            for a0, a1 in zip(np.linspace(0, math.pi, 13)[:-1], np.linspace(0, math.pi, 13)[1:]):
                beam(mb, (xw, yc + (W2 + 0.12) * math.cos(a0), top + (W2 + 0.12) * math.sin(a0)),
                     (xw, yc + (W2 + 0.12) * math.cos(a1), top + (W2 + 0.12) * math.sin(a1)), 0.14, 0.26, M["white"], up=(1, 0, 0))
            beam(mb, (xw, yc - W2 - 0.25, sill - 0.12), (xw, yc + W2 + 0.25, sill - 0.12), 0.2, 0.24, M["white"], up=(1, 0, 0))
        # "HOME OF THE ORLANDO ORBITERS" band
        xs = sx * (WX - 0.05)
        z0, z1 = 7.75, 9.35
        pts = [(xs, sx * 12.8, z0), (xs, -sx * 12.8, z0), (xs, -sx * 12.8, z1), (xs, sx * 12.8, z1)]
        sign_quad(mb, pts, M["signs"], 3, 25.6)

    # ---- roof vault, purlins, trusses ------------------------------------------
    NS = 36
    ys = np.linspace(-WY, WY, NS + 1)
    for i in range(NS):
        y0, y1 = ys[i], ys[i + 1]
        pts = [(-WX, y0, roof_z(y0)), (-WX, y1, roof_z(y1)), (WX, y1, roof_z(y1)), (WX, y0, roof_z(y0))]
        mb.add(pts, [(0, 1, 2, 3)], None, M["ceiling"], None, smooth=False)
    for y in np.linspace(-WY + 2.5, WY - 2.5, 13):
        beam(mb, (-WX, y, roof_z(y) - 0.22), (WX, y, roof_z(y) - 0.22), 0.16, 0.30, M["black"])
    NT = 24
    ty = np.linspace(-WY, WY, NT + 1)
    for x in TRUSS_X:
        for i in range(NT):
            y0, y1 = ty[i], ty[i + 1]
            t0, t1 = roof_z(y0) - 0.45, roof_z(y1) - 0.45
            b0, b1 = chord_z(y0), chord_z(y1)
            beam(mb, (x, y0, t0), (x, y1, t1), 0.30, 0.30, M["steel"], up=(1, 0, 0))
            beam(mb, (x, y0, b0), (x, y1, b1), 0.30, 0.30, M["steel"], up=(1, 0, 0))
            if i > 0:
                beam(mb, (x, y0, b0), (x, y0, t0), 0.16, 0.16, M["steel"], up=(1, 0, 0))
            if i % 2 == 0:
                beam(mb, (x, y0, b0), (x, y1, t1), 0.14, 0.14, M["steel"], up=(1, 0, 0))
            else:
                beam(mb, (x, y0, t0), (x, y1, b1), 0.14, 0.14, M["steel"], up=(1, 0, 0))
        # house lights under the bottom chord
        for y in (-19.5, -13, -6.5, 0, 6.5, 13, 19.5):
            if abs(x) < 0.1 and abs(y) < 0.1:
                continue
            z = chord_z(y) - 0.45
            lib.box(mb, x, y, z, 0.9, 1.5, 0.22, M["black"])
            fq(mb, [(x - 0.4, y - 0.7, z - 0.115), (x + 0.4, y - 0.7, z - 0.115), (x + 0.4, y + 0.7, z - 0.115), (x - 0.4, y + 0.7, z - 0.115)],
               M["light"], (x, y, 0))

    # ---- banners ------------------------------------------------------------
    bw, bh = 1.75, 3.5
    idx = 0
    for x, face in ((-17.25, 1), (17.25, -1)):
        for i in range(8):
            y = (i - 3.5) * 2.45
            top = chord_z(y) - 0.35
            col, row = idx % 8, idx // 8
            idx += 1
            u0, u1 = col / 8 + 0.002, (col + 1) / 8 - 0.002
            v0, v1 = 1 - (row + 1) / 2 + 0.002, 1 - row / 2 - 0.002
            beam(mb, (x, y - bw / 2 - 0.1, top + 0.04), (x, y + bw / 2 + 0.1, top + 0.04), 0.05, 0.05, M["black"], up=(1, 0, 0))
            for f in (face, -face):
                xx = x + f * 0.012
                # viewer at +f side looking toward -f: their right is y * -f ... (-Y when f=+1)
                yl, yr = y + f * bw / 2, y - f * bw / 2
                pts = [(xx, yl, top - bh), (xx, yr, top - bh), (xx, yr, top), (xx, yl, top)]
                mb.add(pts, [(0, 1, 2, 3)], [[(u0, v0), (u1, v0), (u1, v1), (u0, v1)]], M["banner"], None, smooth=False)
    # flag at the west end
    fx, fw, fh = -25.875, 5.6, 2.95
    ftop = chord_z(0) - 0.6
    beam(mb, (fx, -fw / 2 - 0.1, ftop + 0.04), (fx, fw / 2 + 0.1, ftop + 0.04), 0.05, 0.05, M["black"], up=(1, 0, 0))
    for f in (1, -1):
        xx = fx + f * 0.012
        yl, yr = f * fw / 2, -f * fw / 2
        pts = [(xx, yl, ftop - fh), (xx, yr, ftop - fh), (xx, yr, ftop), (xx, yl, ftop)]
        mb.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], M["flag"], None, smooth=False)

    # ---- centre-hung scoreboard ------------------------------------------------
    sz0, sz1, sh = 9.8, 12.7, 2.7
    lib.box(mb, 0, 0, (sz0 + sz1) / 2, 5.2, 5.2, sz1 - sz0, M["black"])
    lib.box(mb, 0, 0, sz1 + 0.12, 5.6, 5.6, 0.26, M["pad"])
    lib.box(mb, 0, 0, sz0 - 0.12, 5.6, 5.6, 0.26, M["pad"])
    e = 2.615
    faces = [
        [(-2.5, -e, sz0 + 0.1), (2.5, -e, sz0 + 0.1), (2.5, -e, sz1 - 0.1), (-2.5, -e, sz1 - 0.1)],   # faces -Y (camera)
        [(2.5, e, sz0 + 0.1), (-2.5, e, sz0 + 0.1), (-2.5, e, sz1 - 0.1), (2.5, e, sz1 - 0.1)],
        [(e, -2.5, sz0 + 0.1), (e, 2.5, sz0 + 0.1), (e, 2.5, sz1 - 0.1), (e, -2.5, sz1 - 0.1)],
        [(-e, 2.5, sz0 + 0.1), (-e, -2.5, sz0 + 0.1), (-e, -2.5, sz1 - 0.1), (-e, 2.5, sz1 - 0.1)],
    ]
    for pts in faces:
        mb.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], M["scoreboard"], None, smooth=False)
    for sx in (-1, 1):
        for sy in (-1, 1):
            beam(mb, (sx * 2.2, sy * 2.2, sz1 + 0.2), (0, sy * 2.6, chord_z(sy * 2.6)), 0.05, 0.05, M["black"])

    # ---- scorer's table + benches (far sideline) --------------------------------
    ty0 = 9.32
    lib.box(mb, 0, ty0, 0.38, 15.0, 0.72, 0.76, M["table"])
    yf = ty0 - 0.365
    sign_quad(mb, [(-7.5, yf, 0.03), (7.5, yf, 0.03), (7.5, yf, 0.73), (-7.5, yf, 0.73)], M["led"], 2, 12.0, u_range=(0.0, 1.25))
    for i in range(24):
        chair(mb, -6.9 + i * 0.6, ty0 + 0.75, 0.0, M)
    for sg in (-1, 1):
        for i in range(11):
            chair(mb, sg * (8.6 + i * 0.56), 9.15, 0.0, M)
    # courtside row on the near sideline
    for i in range(-23, 24):
        chair(mb, i * 0.58, -9.35, math.pi, M)
    return mb.build("ArenaShell", M.list)


def build_hoops(MH):
    mb = MeshBuilder()
    glass = MeshBuilder()
    for sg in (-1, 1):
        X = lambda u: sg * (HALF_L + u)
        # base + front pad
        lib.box(mb, X(2.55), 0, 0.45, 2.1, 1.2, 0.9, MH["black"])
        lib.box(mb, X(1.38), 0, 0.90, 0.24, 1.36, 1.80, MH["pad"])
        xf = X(1.255)
        lu0, lu1 = 0.375 - 0.034, 0.375 + 0.034
        pts = [(xf, sg * 0.55, 0.55), (xf, -sg * 0.55, 0.55), (xf, -sg * 0.55, 1.65), (xf, sg * 0.55, 1.65)]
        sign_quad(mb, pts, MH["signs"], 0, 1.0, u_range=(lu0, lu1))
        # mast, boom, brace
        beam(mb, (X(2.2), 0, 0.85), (X(0.75), 0, 3.02), 0.30, 0.26, MH["black"], up=(0, 1, 0))
        beam(mb, (X(1.62), 0, 1.72), (X(0.75), 0, 3.02), 0.34, 0.30, MH["pad"], up=(0, 1, 0))
        beam(mb, (X(0.80), 0, 3.02), (X(-1.12), 0, 3.42), 0.24, 0.24, MH["black"], up=(0, 1, 0))
        beam(mb, (X(2.9), 0, 0.85), (X(-0.4), 0, 3.95), 0.10, 0.10, MH["black"], up=(0, 1, 0))
        beam(mb, (X(-0.4), 0, 3.95), (X(-1.14), 0, 3.80), 0.10, 0.10, MH["black"], up=(0, 1, 0))
        # backboard
        ub = -1.2192
        bz0, bz1, bh = 2.8956, 3.9624, 0.9144
        xg = X(ub)
        pts = [(xg, sg * bh, bz0), (xg, -sg * bh, bz0), (xg, -sg * bh, bz1), (xg, sg * bh, bz1)]   # viewer on court
        glass.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], 0, None, smooth=False)
        xb = X(ub + 0.035)
        for (ya, za), (yb2, zb) in (((-bh, bz0), (bh, bz0)), ((-bh, bz1), (bh, bz1)), ((-bh, bz0), (-bh, bz1)), ((bh, bz0), (bh, bz1))):
            beam(mb, (xb, ya, za), (xb, yb2, zb), 0.05, 0.05, MH["alu"], up=(1, 0, 0))
        beam(mb, (xb, -0.45, 3.42), (xb, 0.45, 3.42), 0.07, 0.5, MH["alu"], up=(1, 0, 0))
        # padding along the bottom edge and lower corners
        xp = X(ub - 0.005)
        beam(mb, (xp, -bh - 0.02, bz0 - 0.005), (xp, bh + 0.02, bz0 - 0.005), 0.07, 0.07, MH["pad"], up=(1, 0, 0))
        for sy in (-1, 1):
            beam(mb, (xp, sy * (bh + 0.005), bz0), (xp, sy * (bh + 0.005), bz0 + 0.38), 0.07, 0.07, MH["pad"], up=(1, 0, 0))
        # rim + bracket
        rx = X(-1.6002)
        torus(mb, (rx, 0, 3.048), 0.2286 + 0.008, 0.0085, MH["rim"])
        lib.box(mb, X(-1.30), 0, 3.005, 0.16, 0.13, 0.085, MH["rim"])
        lib.box(mb, X(-1.232), 0, 2.99, 0.02, 0.18, 0.16, MH["rim"])
        # shot clock
        cz = 4.42
        lib.box(mb, X(-1.05), 0, cz, 0.18, 0.80, 0.60, MH["black"])
        xc = X(-1.05 - 0.092)
        pts = [(xc, sg * 0.37, cz - 0.27), (xc, -sg * 0.37, cz - 0.27), (xc, -sg * 0.37, cz + 0.27), (xc, sg * 0.37, cz + 0.27)]
        mb.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], MH["clock"], None, smooth=False)
        for sy in (-1, 1):
            beam(mb, (X(-1.12), sy * 0.3, bz1), (X(-1.05), sy * 0.3, cz - 0.3), 0.04, 0.04, MH["black"])
    hoops = mb.build("Hoops", MH.list)
    gmat = lib.material("BackboardGlass", "#ffffff", rough=0.08, image=T.backboard_texture(), alpha_from_image=True, double_sided=True)
    g = glass.build("BackboardGlass", [gmat])
    return hoops, g


def build_nets():
    nmat = lib.material("Net", "#ffffff", rough=0.9, image=T.net_texture(), alpha_from_image=True, double_sided=True)
    objs = []
    for name, sg in (("Net_W", -1), ("Net_E", 1)):
        mb = MeshBuilder()
        keys = [dict(c=(0, 0, -0.43), a=0.125), dict(c=(0, 0, -0.30), a=0.135), dict(c=(0, 0, -0.15), a=0.175), dict(c=(0, 0, -0.012), a=0.2286)]
        Loft(keys, segs=20, sub=3).add_to(mb, mat=0, uv_rect=(0, 0, 1, 1))
        o = mb.build(name, [nmat])
        o.location = (sg * BASKET_X, 0, 3.048)
        objs.append(o)
    return objs


def build_seat_proto():
    mb = MeshBuilder()
    lib.box(mb, 0, 0.00, 0.43, 0.47, 0.40, 0.06, 0)
    lib.box(mb, 0, 0.215, 0.66, 0.47, 0.05, 0.44, 0)
    for sx in (-1, 1):
        lib.box(mb, sx * 0.25, 0.06, 0.29, 0.03, 0.36, 0.58, 0)
    mat = lib.material("SeatPlastic", "#ffffff", rough=0.6)
    return mb.build("SeatProto", [mat])


def build():
    lib.reset_scene()
    seats = []
    M = make_materials()
    build_court()
    build_shell(M, seats)
    MH = make_hoop_materials()
    build_hoops(MH)
    build_nets()
    build_seat_proto()
    # game-space seat instances: (x, y, z) = (bx, bz, -by), yaw about Y
    flat = []
    for x, y, z, yaw, tier in seats:
        flat += [round(x, 3), round(z, 3), round(-y, 3), round(yaw, 4), tier]
    with open(os.path.join(lib.ASSETS, "seats.json"), "w") as f:
        json.dump({"stride": 5, "count": len(seats), "data": flat}, f, separators=(",", ":"))
    print("seats:", len(seats))


if __name__ == "__main__":
    build()
    lib.export_glb(os.path.join(lib.ASSETS, "arena.glb"))
    if "--preview" in sys.argv:
        out = "/tmp/claude-0/s/336194916490/scratchpad/"
        proto = bpy.data.objects["SeatProto"]
        proto.location = (0, 0, -50)
        lib.render_preview(out + "arena_a.png", (0, -21, 9.5), (0, 2, 1.5), res=(1280, 720), lens=24, samples=16)
        lib.render_preview(out + "arena_b.png", (-9, -3, 1.9), (-13.5, 0.5, 2.6), res=(1280, 720), lens=28, samples=16)
