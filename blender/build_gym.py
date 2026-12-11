"""Halley Gymnasium - the Cape City Comets' home floor.

An old New England brick gym: hardwood wall to wall, pull-out wooden bleachers
on both sidelines, a horseshoe balcony hung close over the floor, tall arched
steel-sash windows, and a plank roof on riveted iron trusses with the baskets
hung from the steel.

Outputs public/assets/gym.glb plus gym_seats.json (instanced balcony seats).
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
import numpy as np

import lib
from lib import MeshBuilder
import arena_textures as AT
import gym_textures as T
from gym_textures import CRIMSON, CRIMSON_DARK, CREAM, GX, GY
from arena_textures import HALF_L, HALF_W, BASKET_X
from build_arena import Mats, beam, fq, sign_quad, torus, chair, build_nets, build_seat_proto

# ------------------------------------------------------------ dimensions ---
WX, WY = 19.2, 16.2            # inside face of the brick (half extents)
EAVE, RIDGE = 9.8, 13.8
CHORD = 9.2                    # truss bottom chord
TRUSS_X = [-14.4, -8.64, -2.88, 2.88, 8.64, 14.4]
BAY_X = [-11.52, -5.76, 0.0, 5.76, 11.52]

NB_Y, NB_ROWS = 9.5, 8         # near bleachers: front edge, rows
FB_Y, FB_ROWS = 10.0, 5        # far bleachers (under the balcony)
B_TREAD, B_RISE, B_H0 = 0.62, 0.30, 0.30
B_HX = 15.6

BAL_Z = 3.70                   # balcony deck
BAL_Y = 11.8                   # far balcony front edge
BAL_X = 16.4                   # end balcony front edge
PAR_Z0, PAR_Z1 = 3.42, 4.52    # painted parapet
UP_TREAD, UP_RISE = 0.85, 0.40
SEAT_PITCH = 0.52


def roof_z(y):
    return EAVE + (RIDGE - EAVE) * (1 - abs(y) / WY)


# ------------------------------------------------------------- materials ---
def make_materials():
    m = Mats()
    signs = T.signs_texture()
    planks = T.planks_texture()
    m.add("floor", lib.material("GymFloor", "#2a211b", rough=0.8))
    m.add("brick", lib.material("GymBrick", "#ffffff", rough=0.92, image=T.brick_texture()))
    m.add("bench", lib.material("BenchWood", "#ffffff", rough=0.5, image=planks))
    m.add("darkwood", lib.material("DarkWood", "#7a6a5c", rough=0.7, image=planks))
    m.add("deck", lib.material("RoofDeck", "#8a7868", rough=0.85, image=planks))
    m.add("iron", lib.material("IronCrimson", CRIMSON_DARK, rough=0.55, metal=0.3))
    m.add("black", lib.material("GymBlack", "#15120f", rough=0.6, metal=0.25))
    m.add("cream", lib.material("CreamPaint", CREAM, rough=0.7))
    m.add("stone", lib.material("Limestone", "#b9b0a0", rough=0.85))
    m.add("signs", lib.material("GymSigns", "#ffffff", rough=0.72, image=signs))
    m.add("banner", lib.material("GymBanners", "#ffffff", rough=0.9, image=T.banners_texture()))
    win = T.window_texture()
    m.add("window", lib.material("GymWindows", "#ffffff", rough=0.3, image=win, emissive_image=win, emissive_strength=1.25))
    sb = T.scoreboard_texture()
    m.add("scoreboard", lib.material("GymScoreboard", "#ffffff", rough=0.45, image=sb, emissive_image=sb, emissive_strength=1.5))
    m.add("light", lib.material("GymLamp", "#ffffff", rough=0.4, emissive="#ffdca8", emissive_strength=7.0))
    m.add("shade", lib.material("LampShade", "#1d2b24", rough=0.45, metal=0.4))
    m.add("pad", lib.material("PadCrimson", CRIMSON, rough=0.7))
    m.add("chair", lib.material("ChairCrimson", "#8f1a24", rough=0.75))
    m.add("table", lib.material("GymTable", "#2b1d14", rough=0.45))
    m.add("door", lib.material("GymDoor", "#5b1820", rough=0.6))
    ex = T.exit_texture()
    m.add("exit", lib.material("GymExit", "#ffffff", rough=0.5, image=ex, emissive_image=ex, emissive_strength=2.0))
    m.add("brass", lib.material("Brass", "#b08a3c", rough=0.35, metal=0.85))
    return m


def make_hoop_materials():
    m = Mats()
    m.add("black", lib.material("HoopBlack", "#16130f", rough=0.5, metal=0.4))
    m.add("pad", lib.material("HoopPad", CRIMSON, rough=0.7))
    m.add("rim", lib.material("Rim", "#e2531a", rough=0.45, metal=0.5))
    m.add("alu", lib.material("Aluminium", "#b9bec7", rough=0.35, metal=0.9))
    m.add("pipe", lib.material("HoopPipe", "#cfc6b4", rough=0.5, metal=0.5))
    sc = AT.shotclock_texture()
    m.add("clock", lib.material("ShotClock", "#ffffff", rough=0.4, image=sc, emissive_image=sc, emissive_strength=1.6))
    return m


# -------------------------------------------------------------- geometry ---
def frustum(mb, cx, cy, z0, r0, z1, r1, mat, n=12, cap_mat=None):
    """Open cone section (lamp shade), plus an optional glowing disc across the bottom."""
    ring = lambda r, z: [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n), z) for i in range(n)]
    a, b = ring(r0, z0), ring(r1, z1)
    for i in range(n):
        j = (i + 1) % n
        for pts in ([a[i], a[j], b[j], b[i]], [a[j], a[i], b[i], b[j]]):     # both sides
            mb.add(pts, [(0, 1, 2, 3)], None, mat, None, smooth=False)
    if cap_mat is not None:
        lo = ring(r0 * 0.9, z0 + 0.02)
        mb.add(lo[::-1], [tuple(range(n))], None, cap_mat, None, smooth=False)


def arch_window(mb, M, axis, wall, c, half, sill, spring, viewer_sign, pane=0.62):
    """Arched steel-sash window set into a wall.

    axis 'x': the wall is the plane x = wall and c is the window's y; axis 'y': plane y = wall, c is x.
    viewer_sign: which way the room is (+1 / -1 along the wall's normal axis)."""
    prof = [(-half, sill), (half, sill), (half, spring)]
    prof += [(half * math.cos(a), spring + half * math.sin(a)) for a in np.linspace(0, math.pi, 16)[1:-1]]
    prof += [(-half, spring)]
    w = wall + viewer_sign * 0.05

    def P(s, z, off=0.0):
        # s runs to the viewer's right when looking at the wall from inside the room
        if axis == 'x':
            return (w + viewer_sign * off, c + viewer_sign * s, z)
        return (c - viewer_sign * s, w + viewer_sign * off, z)

    pts = [P(s, z) for s, z in prof]
    uvs = [(s / pane, z / pane) for s, z in prof]
    mb.add(pts, [tuple(range(len(pts)))], [uvs], M["window"], None, smooth=False)
    up = (1, 0, 0) if axis == 'x' else (0, 1, 0)
    arc = np.linspace(0, math.pi, 11)
    for a0, a1 in zip(arc[:-1], arc[1:]):
        beam(mb, P((half + 0.1) * math.cos(a0), spring + (half + 0.1) * math.sin(a0)),
             P((half + 0.1) * math.cos(a1), spring + (half + 0.1) * math.sin(a1)), 0.12, 0.22, M["stone"], up=up)
    beam(mb, P(-half - 0.22, sill - 0.1), P(half + 0.22, sill - 0.1), 0.2, 0.2, M["stone"], up=up)


def bleachers(mb, M, y_front, rows, sgn, hx, aisles):
    """Pull-out wooden bleachers. sgn = +1 on the far sideline, -1 on the near one."""
    Y = lambda o: sgn * (y_front + o)
    inside = (0, 0, 5)
    # painted kick panel facing the floor
    a, b = (-hx, hx) if sgn > 0 else (hx, -hx)
    sign_quad(mb, [(a, Y(0), 0), (b, Y(0), 0), (b, Y(0), B_H0), (a, Y(0), B_H0)], M["signs"], 3, 7.8)
    spans = []
    edges = [-hx] + [v for ax in aisles for v in (ax - 0.5, ax + 0.5)] + [hx]
    for i in range(0, len(edges), 2):
        spans.append((edges[i], edges[i + 1]))
    for k in range(rows):
        o0, o1 = k * B_TREAD, (k + 1) * B_TREAD
        z0 = B_H0 + k * B_RISE
        # footboard and the dark gap behind it
        fq(mb, [(-hx, Y(o0), z0), (hx, Y(o0), z0), (hx, Y(o1), z0), (-hx, Y(o1), z0)], M["darkwood"], (0, Y(o0), 50), uv_scale=(2.0, 1.0))
        fq(mb, [(-hx, Y(o1), z0), (hx, Y(o1), z0), (hx, Y(o1), z0 + B_RISE), (-hx, Y(o1), z0 + B_RISE)], M["black"], inside)
        # seat plank
        for x0, x1 in spans:
            cx, L = (x0 + x1) / 2, x1 - x0
            n = max(1, round(L / 2.0))
            uv = [(0, 0), (n, 0), (n, 0.25), (0, 0.25)]
            lib.box(mb, cx, Y(o0 + 0.30), z0 + 0.405, L, 0.27, 0.045, M["bench"], uv=uv)
            fq(mb, [(x0, Y(o0 + 0.42), z0), (x1, Y(o0 + 0.42), z0), (x1, Y(o0 + 0.42), z0 + 0.385), (x0, Y(o0 + 0.42), z0 + 0.385)], M["black"], inside)
        # aisle steps
        for ax in aisles:
            lib.box(mb, ax, Y(o0 + 0.47), z0 + B_RISE / 2, 0.98, 0.30, B_RISE / 2, M["darkwood"])
    # closed ends and back
    top = B_H0 + rows * B_RISE
    depth = rows * B_TREAD
    for sx in (-1, 1):
        pts = [(sx * hx, Y(0), 0), (sx * hx, Y(depth), 0), (sx * hx, Y(depth), top + 0.42), (sx * hx, Y(0), B_H0 + 0.42)]
        fq(mb, pts, M["darkwood"], (sx * (hx + 5), Y(0), 1), uv_scale=(2.0, 1.0))
    return top


def build_court():
    mb = MeshBuilder()
    pts = [(-GX, -GY, 0), (GX, -GY, 0), (GX, GY, 0), (-GX, GY, 0)]
    mb.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], 0, None, smooth=False)
    mat = lib.material("CourtWood", "#ffffff", rough=0.34, image=T.court_texture())
    return mb.build("Court", [mat])


def build_shell(M, seats):
    mb = MeshBuilder()
    C = (0, 0, 6)
    BR = (1.5, 1.1)
    PL = (2.0, 1.0)

    # floor under the stands
    fq(mb, [(-WX, -WY, -0.012), (WX, -WY, -0.012), (WX, WY, -0.012), (-WX, WY, -0.012)], M["floor"], (0, 0, 50))

    # ---- brick walls ---------------------------------------------------------
    for sy in (-1, 1):
        fq(mb, [(-WX, sy * WY, 0), (WX, sy * WY, 0), (WX, sy * WY, EAVE), (-WX, sy * WY, EAVE)], M["brick"], C, uv_scale=BR)
        # limestone course under the eave, brick pilasters on the truss lines
        beam(mb, (-WX, sy * (WY - 0.08), EAVE - 0.35), (WX, sy * (WY - 0.08), EAVE - 0.35), 0.22, 0.30, M["stone"], up=(0, 1, 0))
        for x in TRUSS_X:
            z0 = BAL_Z if sy > 0 else 0.0
            cy = sy * (WY - 0.14)
            for dx, pts in ((0, None),):
                fq(mb, [(x - 0.36, sy * (WY - 0.28), z0), (x + 0.36, sy * (WY - 0.28), z0), (x + 0.36, sy * (WY - 0.28), EAVE - 0.5), (x - 0.36, sy * (WY - 0.28), EAVE - 0.5)],
                   M["brick"], C, uv_scale=BR)
                for sx in (-1, 1):
                    fq(mb, [(x + sx * 0.36, sy * WY, z0), (x + sx * 0.36, sy * (WY - 0.28), z0), (x + sx * 0.36, sy * (WY - 0.28), EAVE - 0.5), (x + sx * 0.36, sy * WY, EAVE - 0.5)],
                       M["brick"], (x + sx * 5, cy, 5), uv_scale=BR)
            lib.box(mb, x, cy, EAVE - 0.40, 0.90, 0.36, 0.22, M["stone"])
        for x in BAY_X:
            arch_window(mb, M, 'y', sy * WY, x, 1.30, 5.75, 7.75, -sy)
    for sx in (-1, 1):
        # end wall up to the eave, then the gable
        fq(mb, [(sx * WX, -WY, 0), (sx * WX, WY, 0), (sx * WX, WY, EAVE), (sx * WX, -WY, EAVE)], M["brick"], C, uv_scale=BR)
        for y0, y1 in ((-WY, 0.0), (0.0, WY)):
            pts = [(sx * WX, y0, EAVE), (sx * WX, y1, EAVE), (sx * WX, y1, roof_z(y1)), (sx * WX, y0, roof_z(y0))]
            uv = [(y / BR[0], (z - EAVE) / BR[1]) for _, y, z in pts]
            n = np.cross(np.subtract(pts[1], pts[0]), np.subtract(pts[2], pts[1]))
            if n[0] * -sx < 0:
                pts, uv = [pts[1], pts[0], pts[3], pts[2]], [uv[1], uv[0], uv[3], uv[2]]
            mb.add(pts, [(0, 1, 2, 3)], [uv], M["brick"], None, smooth=False)
        beam(mb, (sx * (WX - 0.08), -WY, EAVE - 0.35), (sx * (WX - 0.08), WY, EAVE - 0.35), 0.30, 0.22, M["stone"], up=(1, 0, 0))
        for yc in (-11.4, -6.2, 6.2, 11.4):
            arch_window(mb, M, 'x', sx * WX, yc, 1.25, 5.6, 7.3, -sx)
        # round window high in the gable
        xw = sx * (WX - 0.05)
        R, zc = 1.15, 11.35
        ring = [(R * math.cos(a), R * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 28, endpoint=False)]
        pts = [(xw, -sx * s, zc + z) for s, z in ring]
        mb.add(pts, [tuple(range(len(pts)))], [[(s / 0.58, z / 0.58) for s, z in ring]], M["window"], None, smooth=False)
        arc = np.linspace(0, 2 * math.pi, 21)
        for a0, a1 in zip(arc[:-1], arc[1:]):
            beam(mb, (xw, (R + 0.09) * math.cos(a0), zc + (R + 0.09) * math.sin(a0)),
                 (xw, (R + 0.09) * math.cos(a1), zc + (R + 0.09) * math.sin(a1)), 0.12, 0.2, M["stone"], up=(1, 0, 0))
        # the old bulb scoreboard
        xs = sx * (WX - 0.16)
        lib.box(mb, sx * (WX - 0.09), 0, 7.2, 0.16, 4.3, 2.25, M["black"])
        fq_pts = [(xs - sx * 0.012, sx * 2.05, 6.18), (xs - sx * 0.012, -sx * 2.05, 6.18), (xs - sx * 0.012, -sx * 2.05, 8.22), (xs - sx * 0.012, sx * 2.05, 8.22)]
        mb.add(fq_pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], M["scoreboard"], None, smooth=False)
        # under the balcony: doors, EXIT signs, wall pads behind the basket
        xd = sx * (WX - 0.04)
        for yc in (-6.4, 6.4):
            lib.box(mb, sx * (WX - 0.05), yc, 1.12, 0.10, 1.9, 2.24, M["door"])
            lib.box(mb, sx * (WX - 0.05), yc, 2.30, 0.14, 2.1, 0.12, M["stone"])
            lib.box(mb, sx * (WX - 0.11), yc, 1.12, 0.02, 0.04, 2.2, M["black"])
            for dy in (-0.47, 0.47):
                lib.box(mb, sx * (WX - 0.105), yc + dy, 1.55, 0.02, 0.38, 0.6, M["window"])
                lib.box(mb, sx * (WX - 0.13), yc + dy * 0.2, 1.05, 0.05, 0.04, 0.3, M["brass"])
            ex = sx * (WX - 0.07)
            lib.box(mb, sx * (WX - 0.05), yc, 2.62, 0.08, 0.62, 0.32, M["black"])
            mb.add([(ex - sx * 0.022, yc + sx * 0.28, 2.49), (ex - sx * 0.022, yc - sx * 0.28, 2.49), (ex - sx * 0.022, yc - sx * 0.28, 2.75), (ex - sx * 0.022, yc + sx * 0.28, 2.75)],
                   [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], M["exit"], None, smooth=False)
        lib.box(mb, sx * (WX - 0.06), 0, 1.0, 0.12, 7.8, 1.8, M["pad"])
        xp = sx * (WX - 0.125)
        sign_quad(mb, [(xp, sx * 3.9, 0.45), (xp, -sx * 3.9, 0.45), (xp, -sx * 3.9, 1.55), (xp, sx * 3.9, 1.55)], M["signs"], 3, 7.8)

    # ---- roof: plank deck on purlins and iron trusses ----------------------------
    for sy in (-1, 1):
        pts = [(-WX, 0, RIDGE), (WX, 0, RIDGE), (WX, sy * WY, EAVE), (-WX, sy * WY, EAVE)]
        fq(mb, pts, M["deck"], (0, sy * 6, 0), uv_scale=(2.4, 1.2))
    for y in np.linspace(-WY + 1.8, WY - 1.8, 9):
        beam(mb, (-WX, y, roof_z(y) - 0.13), (WX, y, roof_z(y) - 0.13), 0.14, 0.22, M["darkwood"])
    NP = 8
    ty = np.linspace(-WY, WY, NP + 1)
    for x in TRUSS_X:
        beam(mb, (x, -WY, CHORD), (x, WY, CHORD), 0.20, 0.24, M["iron"], up=(1, 0, 0))
        for sy in (-1, 1):
            beam(mb, (x, sy * WY, roof_z(WY) - 0.36), (x, 0, RIDGE - 0.36), 0.20, 0.24, M["iron"], up=(1, 0, 0))
        for i in range(1, NP):
            y = ty[i]
            top = roof_z(y) - 0.36
            beam(mb, (x, y, CHORD), (x, y, top), 0.10, 0.10, M["iron"], up=(1, 0, 0))
            # diagonals lean toward the ridge
            if y != 0:
                yn = ty[i + 1] if y < 0 else ty[i - 1]
                beam(mb, (x, y, CHORD), (x, yn, roof_z(yn) - 0.36), 0.08, 0.08, M["iron"], up=(1, 0, 0))
            # riveted gusset plates
            lib.box(mb, x, y, CHORD, 0.24, 0.42, 0.38, M["iron"])
        # pendant lamps
        for y in (-10.0, -5.0, 0.0, 5.0, 10.0):
            zl = 7.75
            beam(mb, (x, y, CHORD - 0.1), (x, y, zl + 0.3), 0.03, 0.03, M["black"])
            frustum(mb, x, y, zl, 0.42, zl + 0.30, 0.09, M["shade"], cap_mat=M["light"])
    # ridge line and wind bracing between the trusses
    beam(mb, (-WX, 0, RIDGE - 0.2), (WX, 0, RIDGE - 0.2), 0.18, 0.26, M["darkwood"])
    for y in (-8.1, 8.1):
        beam(mb, (-WX, y, CHORD), (WX, y, CHORD), 0.08, 0.08, M["iron"])

    # ---- bleachers ---------------------------------------------------------------
    bleachers(mb, M, NB_Y, NB_ROWS, -1, B_HX, (-5.2, 5.2))
    bleachers(mb, M, FB_Y, FB_ROWS, 1, B_HX, (-5.2, 5.2))
    # back wall of the near stand up to a rail, and the wall under the far balcony
    yb = FB_Y + FB_ROWS * B_TREAD + 0.05
    fq(mb, [(-WX, yb, 0), (WX, yb, 0), (WX, yb, PAR_Z0), (-WX, yb, PAR_Z0)], M["brick"], C, uv_scale=BR)

    # ---- horseshoe balcony ---------------------------------------------------------
    # far side
    fq(mb, [(-WX, BAL_Y, PAR_Z0), (WX, BAL_Y, PAR_Z0), (WX, WY, PAR_Z0), (-WX, WY, PAR_Z0)], M["cream"], (0, 13, 0))
    sign_quad(mb, [(-BAL_X, BAL_Y, PAR_Z0), (BAL_X, BAL_Y, PAR_Z0), (BAL_X, BAL_Y, PAR_Z1), (-BAL_X, BAL_Y, PAR_Z1)], M["signs"], 0, 16.4)
    fq(mb, [(-BAL_X, BAL_Y + 0.1, PAR_Z0), (BAL_X, BAL_Y + 0.1, PAR_Z0), (BAL_X, BAL_Y + 0.1, PAR_Z1), (-BAL_X, BAL_Y + 0.1, PAR_Z1)], M["darkwood"], (0, 20, 4), uv_scale=PL)
    beam(mb, (-BAL_X, BAL_Y + 0.05, PAR_Z1 + 0.03), (BAL_X, BAL_Y + 0.05, PAR_Z1 + 0.03), 0.16, 0.06, M["darkwood"])
    beam(mb, (-BAL_X, BAL_Y + 0.05, PAR_Z1 + 0.30), (BAL_X, BAL_Y + 0.05, PAR_Z1 + 0.30), 0.045, 0.045, M["brass"])
    for i in range(-16, 17):
        beam(mb, (i * 1.0, BAL_Y + 0.05, PAR_Z1), (i * 1.0, BAL_Y + 0.05, PAR_Z1 + 0.30), 0.03, 0.03, M["brass"])
    rows = 4
    for k in range(rows):
        o0, o1 = BAL_Y + 0.35 + k * UP_TREAD, BAL_Y + 0.35 + (k + 1) * UP_TREAD
        z0 = BAL_Z + k * UP_RISE
        ya = BAL_Y if k == 0 else o0
        fq(mb, [(-WX, ya, z0), (WX, ya, z0), (WX, o1, z0), (-WX, o1, z0)], M["darkwood"], (0, ya, 50), uv_scale=PL)
        fq(mb, [(-WX, o1, z0), (WX, o1, z0), (WX, o1, z0 + UP_RISE), (-WX, o1, z0 + UP_RISE)], M["black"], C)
        n = int(15.4 // SEAT_PITCH)
        for i in range(-n, n + 1):
            s = i * SEAT_PITCH
            if any(abs(s - a) < 0.6 for a in (-8.64, 0.0, 8.64)):
                continue
            seats.append((s, o0 + 0.45, z0, 0.0, 0))
    ztop = BAL_Z + rows * UP_RISE
    fq(mb, [(-WX, BAL_Y + 0.35 + rows * UP_TREAD, ztop), (WX, BAL_Y + 0.35 + rows * UP_TREAD, ztop), (WX, WY, ztop), (-WX, WY, ztop)], M["darkwood"], (0, 15, 50), uv_scale=PL)
    for x in TRUSS_X:
        beam(mb, (x, BAL_Y + 0.16, 0), (x, BAL_Y + 0.16, PAR_Z0), 0.13, 0.13, M["iron"])
        lib.box(mb, x, BAL_Y + 0.16, PAR_Z0 - 0.09, 0.30, 0.30, 0.18, M["iron"])
        beam(mb, (x, BAL_Y + 0.16, PAR_Z0 - 0.02), (x, BAL_Y + 1.1, PAR_Z0 - 0.02), 0.10, 0.20, M["iron"], up=(1, 0, 0))

    # both ends
    y_near = -WY
    for sx in (-1, 1):
        xf = sx * BAL_X
        fq(mb, [(xf, y_near, PAR_Z0), (sx * WX, y_near, PAR_Z0), (sx * WX, BAL_Y, PAR_Z0), (xf, BAL_Y, PAR_Z0)], M["cream"], (sx * 17.5, 0, 0))
        # viewer stands on the court: for the east end (+x) their right is -y
        ya, yb2 = (BAL_Y, y_near) if sx > 0 else (y_near, BAL_Y)
        sign_quad(mb, [(xf, ya, PAR_Z0), (xf, yb2, PAR_Z0), (xf, yb2, PAR_Z1), (xf, ya, PAR_Z1)], M["signs"], 1, 14.0)
        fq(mb, [(xf + sx * 0.1, y_near, PAR_Z0), (xf + sx * 0.1, BAL_Y, PAR_Z0), (xf + sx * 0.1, BAL_Y, PAR_Z1), (xf + sx * 0.1, y_near, PAR_Z1)], M["darkwood"], (sx * 25, 0, 4), uv_scale=PL)
        beam(mb, (xf + sx * 0.05, y_near, PAR_Z1 + 0.03), (xf + sx * 0.05, BAL_Y, PAR_Z1 + 0.03), 0.06, 0.16, M["darkwood"], up=(1, 0, 0))
        beam(mb, (xf + sx * 0.05, y_near, PAR_Z1 + 0.30), (xf + sx * 0.05, BAL_Y, PAR_Z1 + 0.30), 0.045, 0.045, M["brass"])
        for i in range(0, 29):
            yy = y_near + i * 1.0
            beam(mb, (xf + sx * 0.05, yy, PAR_Z1), (xf + sx * 0.05, yy, PAR_Z1 + 0.30), 0.03, 0.03, M["brass"])
        erows = 3
        for k in range(erows):
            o0, o1 = BAL_X + 0.30 + k * 0.80, BAL_X + 0.30 + (k + 1) * 0.80
            z0 = BAL_Z + k * UP_RISE
            xa = BAL_X if k == 0 else o0
            fq(mb, [(sx * xa, y_near, z0), (sx * o1, y_near, z0), (sx * o1, BAL_Y, z0), (sx * xa, BAL_Y, z0)], M["darkwood"], (sx * xa, 0, 50), uv_scale=PL)
            fq(mb, [(sx * o1, y_near, z0), (sx * o1, BAL_Y, z0), (sx * o1, BAL_Y, z0 + UP_RISE), (sx * o1, y_near, z0 + UP_RISE)], M["black"], C)
            s = y_near + 1.0
            while s < BAL_Y - 0.5:
                if not any(abs(s - a) < 0.6 for a in (-8.0, 0.0, 8.0)):
                    seats.append((sx * (o0 + 0.42), s, z0, -sx * math.pi / 2, 1))
                s += SEAT_PITCH
        # the far balcony's side wall where it meets the end balcony
        for yc in (-11.0, -4.2, 4.2, 11.0):
            beam(mb, (sx * (BAL_X + 0.16), yc, 0), (sx * (BAL_X + 0.16), yc, PAR_Z0), 0.13, 0.13, M["iron"])
            lib.box(mb, sx * (BAL_X + 0.16), yc, PAR_Z0 - 0.09, 0.30, 0.30, 0.18, M["iron"])
            beam(mb, (sx * (BAL_X + 0.16), yc, PAR_Z0 - 0.02), (sx * (BAL_X + 1.1), yc, PAR_Z0 - 0.02), 0.20, 0.10, M["iron"], up=(0, 1, 0))

    # ---- banners hung from the steel --------------------------------------------
    bw, bh = 1.25, 2.5
    idx = 0
    for x, face in ((-8.64, 1), (8.64, -1)):
        for i in range(6):
            y = (i - 2.5) * 2.35
            top = CHORD - 0.16
            col, row = idx % 6, idx // 6
            idx += 1
            u0, u1 = col / 6 + 0.003, (col + 1) / 6 - 0.003
            v0, v1 = 1 - (row + 1) / 2 + 0.003, 1 - row / 2 - 0.003
            beam(mb, (x, y - bw / 2 - 0.06, top), (x, y + bw / 2 + 0.06, top), 0.04, 0.04, M["black"], up=(1, 0, 0))
            for f in (face, -face):
                xx = x + f * 0.012
                yl, yr = y + f * bw / 2, y - f * bw / 2
                pts = [(xx, yl, top - bh), (xx, yr, top - bh), (xx, yr, top), (xx, yl, top)]
                mb.add(pts, [(0, 1, 2, 3)], [[(u0, v0), (u1, v0), (u1, v1), (u0, v1)]], M["banner"], None, smooth=False)

    # ---- scorer's table and team benches (far sideline) ------------------------------
    ty0 = 9.02
    lib.box(mb, 0, ty0, 0.38, 7.6, 0.62, 0.76, M["table"])
    yf = ty0 - 0.315
    sign_quad(mb, [(-3.8, yf, 0.03), (3.8, yf, 0.03), (3.8, yf, 0.73), (-3.8, yf, 0.73)], M["signs"], 2, 7.6, u_range=(0.0, 1.0))
    for i in range(11):
        chair(mb, -3.3 + i * 0.66, ty0 + 0.62, 0.0, M)
    for sg in (-1, 1):
        for i in range(12):
            chair(mb, sg * (4.6 + i * 0.56), 9.22, 0.0, M)
    return mb.build("ArenaShell", M.list)


def build_hoops(MH):
    """Backboards hung from the truss over each baseline, the way the building was plumbed in 1931."""
    mb = MeshBuilder()
    glass = MeshBuilder()
    for sg in (-1, 1):
        X = lambda u: sg * (HALF_L + u)
        xt = sg * 14.4                      # the truss the goal hangs from
        ub = -1.2192
        bz0, bz1, bh = 2.8956, 3.9624, 0.9144
        xg = X(ub)
        # two drop pipes, cross ties, and the arms out to the board
        for sy in (-1, 1):
            beam(mb, (xt, sy * 0.46, CHORD - 0.1), (xt, sy * 0.46, 3.05), 0.075, 0.075, MH["pipe"])
            beam(mb, (xt, sy * 0.46, 3.10), (X(ub + 0.06), sy * 0.46, 3.10), 0.07, 0.07, MH["pipe"], up=(0, 1, 0))
            beam(mb, (xt, sy * 0.46, 3.86), (X(ub + 0.06), sy * 0.46, 3.86), 0.07, 0.07, MH["pipe"], up=(0, 1, 0))
            beam(mb, (xt, sy * 0.46, 5.4), (X(ub + 0.06), sy * 0.46, 3.92), 0.05, 0.05, MH["pipe"], up=(0, 1, 0))
            # sway braces out along the truss, back brace to the balcony rail
            beam(mb, (xt, sy * 0.46, 4.3), (xt, sy * 3.1, CHORD - 0.1), 0.05, 0.05, MH["pipe"], up=(1, 0, 0))
            beam(mb, (xt, sy * 0.46, 3.3), (sg * (BAL_X + 0.02), sy * 0.46, PAR_Z1 - 0.1), 0.05, 0.05, MH["pipe"], up=(0, 1, 0))
        for z in (3.10, 3.86, 5.4, 7.4):
            beam(mb, (xt, -0.46, z), (xt, 0.46, z), 0.06, 0.06, MH["pipe"], up=(1, 0, 0))
        # backboard
        pts = [(xg, sg * bh, bz0), (xg, -sg * bh, bz0), (xg, -sg * bh, bz1), (xg, sg * bh, bz1)]
        glass.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], 0, None, smooth=False)
        xb = X(ub + 0.035)
        for (ya, za), (yb2, zb) in (((-bh, bz0), (bh, bz0)), ((-bh, bz1), (bh, bz1)), ((-bh, bz0), (-bh, bz1)), ((bh, bz0), (bh, bz1))):
            beam(mb, (xb, ya, za), (xb, yb2, zb), 0.05, 0.05, MH["alu"], up=(1, 0, 0))
        beam(mb, (xb, -0.46, 3.10), (xb, -0.46, 3.90), 0.05, 0.07, MH["alu"], up=(1, 0, 0))
        beam(mb, (xb, 0.46, 3.10), (xb, 0.46, 3.90), 0.05, 0.07, MH["alu"], up=(1, 0, 0))
        xp = X(ub - 0.005)
        beam(mb, (xp, -bh - 0.02, bz0 - 0.005), (xp, bh + 0.02, bz0 - 0.005), 0.07, 0.07, MH["pad"], up=(1, 0, 0))
        for sy in (-1, 1):
            beam(mb, (xp, sy * (bh + 0.005), bz0), (xp, sy * (bh + 0.005), bz0 + 0.38), 0.07, 0.07, MH["pad"], up=(1, 0, 0))
        # rim + bracket
        rx = X(-1.6002)
        torus(mb, (rx, 0, 3.048), 0.2286 + 0.008, 0.0085, MH["rim"])
        lib.box(mb, X(-1.30), 0, 3.005, 0.16, 0.13, 0.085, MH["rim"])
        lib.box(mb, X(-1.232), 0, 2.99, 0.02, 0.18, 0.16, MH["rim"])
        # shot clock on top of the board
        cz = 4.42
        lib.box(mb, X(-1.05), 0, cz, 0.18, 0.80, 0.60, MH["black"])
        xc = X(-1.05 - 0.092)
        pts = [(xc, sg * 0.37, cz - 0.27), (xc, -sg * 0.37, cz - 0.27), (xc, -sg * 0.37, cz + 0.27), (xc, sg * 0.37, cz + 0.27)]
        mb.add(pts, [(0, 1, 2, 3)], [[(0, 0), (1, 0), (1, 1), (0, 1)]], MH["clock"], None, smooth=False)
        for sy in (-1, 1):
            beam(mb, (X(-1.12), sy * 0.3, bz1), (X(-1.05), sy * 0.3, cz - 0.3), 0.04, 0.04, MH["black"])
    hoops = mb.build("Hoops", MH.list)
    gmat = lib.material("BackboardGlass", "#ffffff", rough=0.08, image=AT.backboard_texture(), alpha_from_image=True, double_sided=True)
    g = glass.build("BackboardGlass", [gmat])
    return hoops, g


def build():
    lib.reset_scene()
    seats = []
    M = make_materials()
    build_court()
    build_shell(M, seats)
    build_hoops(make_hoop_materials())
    build_nets()
    build_seat_proto()
    flat = []
    for x, y, z, yaw, tier in seats:
        flat += [round(x, 3), round(z, 3), round(-y, 3), round(yaw, 4), tier]
    with open(os.path.join(lib.ASSETS, "gym_seats.json"), "w") as f:
        json.dump({"stride": 5, "count": len(seats), "data": flat}, f, separators=(",", ":"))
    bench = 0
    for rows in (NB_ROWS, FB_ROWS):
        bench += rows * int((2 * B_HX - 2.0) / 0.46)
    print("balcony seats:", len(seats), "bleacher places:", bench, "total:", len(seats) + bench)


if __name__ == "__main__":
    build()
    lib.export_glb(os.path.join(lib.ASSETS, "gym.glb"))
    if "--preview" in sys.argv:
        out = "/tmp/claude-0/s/336194916490/scratchpad/shots/"
        proto = bpy.data.objects["SeatProto"]
        proto.location = (0, 0, -50)
        lib.render_preview(out + "gym_a.png", (0, -15.2, 6.2), (0, 2, 1.8), res=(1280, 720), lens=20, samples=16)
        lib.render_preview(out + "gym_b.png", (-4, -3, 1.9), (13, 1.5, 3.4), res=(1280, 720), lens=24, samples=16)
        lib.render_preview(out + "gym_c.png", (15.5, -7.5, 5.6), (-6, 6, 2.5), res=(1280, 720), lens=20, samples=16)
