"""Player models: rigged, skinned body with painted uniform textures.

The mesh is lofted from elliptical rings so skin weights and UVs are analytic.
Animation is procedural in the game, so only the bind pose is exported.

  python blender/build_player.py           the Orlando Orbiters player  -> player.glb
  python blender/build_player.py --away    the visiting Cape City Comets -> defender.glb
  python blender/build_player.py --mate    the second Orbiter            -> mate.glb
  python blender/build_player.py --away --mate    the second Comet       -> defender2.glb

The Orbiters player also carries his wardrobe: sleeves, tights, a headband and three
pairs of shoes, each a separate skinned mesh that the game shows, hides and tints.
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

import lib
from lib import Loft, MeshBuilder

# ------------------------------------------------------------------ look ---
AWAY = "--away" in sys.argv
MATE = "--mate" in sys.argv          # the second Orbiter
ISSUED = AWAY or MATE                # wears the shoes he was given: no wardrobe to pick from
BLACK = "#0d0e12"
WHITE = "#f4f5f7"
if AWAY:
    # Cape City Comets: road whites with crimson panels
    SKIN = "#c08a63"
    HAIR = "#2a1a10"
    BASE = "#eef0f2"          # jersey and shorts
    PANEL = "#b3202c"         # side panels, waistband, hems
    PIPE = "#16171c"          # piping beside the panels
    INK = "#b3202c"           # lettering
    INK_EDGE = "#16171c"
    WORD_FRONT, WORD_BACK, NUMBER, LOGO = "COMETS", "CAPE CITY", "21", "C"
    SOCK, SHOE, SHOE_TRIM = WHITE, "#1b1c21", "#b3202c"
    TAG, OUT = "defender", "defender.glb"
    if MATE:
        # the second Comet
        SKIN, HAIR, NUMBER = "#6f4630", "#120d0a", "4"
        SHOE, SHOE_TRIM = "#f1f2f4", "#b3202c"
        TAG, OUT = "defender2", "defender2.glb"
elif MATE:
    SKIN = "#c99a74"
    HAIR = "#3b2a1d"
    BASE = "#1257c9"
    PANEL = BLACK
    PIPE = WHITE
    INK = WHITE
    INK_EDGE = BLACK
    WORD_FRONT, WORD_BACK, NUMBER, LOGO = "ORBITERS", "ORLANDO", "3", "O"
    SOCK, SHOE, SHOE_TRIM = WHITE, "#1b1c21", "#f1f2f4"
    TAG, OUT = "mate", "mate.glb"
else:
    SKIN = "#8a583c"
    HAIR = "#17120f"
    BASE = "#1257c9"
    PANEL = BLACK
    PIPE = WHITE
    INK = WHITE
    INK_EDGE = BLACK
    WORD_FRONT, WORD_BACK, NUMBER, LOGO = "ORBITERS", "ORLANDO", "8", "O"
    SOCK, SHOE, SHOE_TRIM = WHITE, "#f1f2f4", "#1257c9"
    TAG, OUT = "player", "player.glb"

# ---------------------------------------------------------------- joints ---
ARM_OUT = math.radians(13)
UPPER, FORE, HAND = 0.31, 0.275, 0.19
SHOULDER = np.array([0.205, 0.0, 1.540])
ARM_DIR = np.array([math.sin(ARM_OUT), 0.0, -math.cos(ARM_OUT)])
ELBOW = SHOULDER + ARM_DIR * UPPER
WRIST = ELBOW + ARM_DIR * FORE
HAND_TIP = WRIST + ARM_DIR * HAND
HIP = np.array([0.105, 0.0, 0.99])
KNEE = np.array([0.105, -0.006, 0.53])
ANKLE = np.array([0.105, 0.0, 0.095])
BALL_OF_FOOT = np.array([0.105, -0.135, 0.022])
TOE_TIP = np.array([0.105, -0.228, 0.022])

BONES = [
    # name, head, tail, parent
    ("pelvis", (0, 0, 1.00), (0, 0, 1.12), None),
    ("spine", (0, 0, 1.12), (0, 0, 1.30), "pelvis"),
    ("chest", (0, 0, 1.30), (0, -0.004, 1.605), "spine"),
    ("neck", (0, -0.004, 1.605), (0, -0.012, 1.695), "chest"),
    ("head", (0, -0.012, 1.695), (0, -0.012, 1.935), "neck"),
]
for side, sx in (("L", 1), ("R", -1)):
    m = lambda p: (float(p[0]) * sx, float(p[1]), float(p[2]))
    BONES += [
        (f"clavicle_{side}", m((0.035, 0, 1.535)), m(SHOULDER), "chest"),
        (f"upperarm_{side}", m(SHOULDER), m(ELBOW), f"clavicle_{side}"),
        (f"forearm_{side}", m(ELBOW), m(WRIST), f"upperarm_{side}"),
        (f"hand_{side}", m(WRIST), m(HAND_TIP), f"forearm_{side}"),
        (f"thigh_{side}", m(HIP), m(KNEE), "pelvis"),
        (f"shin_{side}", m(KNEE), m(ANKLE), f"thigh_{side}"),
        (f"foot_{side}", m(ANKLE), m(BALL_OF_FOOT), f"shin_{side}"),
        (f"toe_{side}", m(BALL_OF_FOOT), m(TOE_TIP), f"foot_{side}"),
    ]

M_SKIN, M_JERSEY, M_SHORTS, M_HEAD, M_SOCK, M_SHOE, M_SOLE, M_SHOE_TRIM = range(8)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


# ----------------------------------------------------------------- lofts ---
def torso_loft():
    K = lambda z, a, bf, bb, w, p=2.3, cy=0.0: dict(c=(0, cy, z), a=a, bf=bf, bb=bb, p=p, w=w)
    keys = [
        K(0.90, 0.150, 0.100, 0.112, {"pelvis": 1}),
        K(1.00, 0.166, 0.108, 0.112, {"pelvis": 1}),
        K(1.09, 0.158, 0.106, 0.108, {"pelvis": 0.5, "spine": 0.5}),
        K(1.20, 0.164, 0.110, 0.104, {"spine": 1}),
        K(1.32, 0.182, 0.122, 0.108, {"spine": 0.45, "chest": 0.55}),
        K(1.43, 0.198, 0.124, 0.114, {"chest": 1}, 2.4),
        K(1.51, 0.205, 0.116, 0.116, {"chest": 1}, 2.7),
        K(1.555, 0.203, 0.100, 0.106, {"chest": 1}, 2.9),
        K(1.588, 0.180, 0.082, 0.094, {"chest": 1}, 2.8),
        K(1.612, 0.136, 0.070, 0.084, {"chest": 0.8, "neck": 0.2}, 2.4, -0.002),
        K(1.636, 0.090, 0.064, 0.074, {"chest": 0.3, "neck": 0.7}, 2.1, -0.005),
        K(1.668, 0.066, 0.061, 0.066, {"neck": 1}, 2.0, -0.010),
        K(1.745, 0.060, 0.057, 0.061, {"neck": 0.4, "head": 0.6}, 2.0, -0.014),
    ]
    return Loft(keys, segs=36, sub=5)


def head_loft(grow=0.0):
    K = lambda z, a, bf, bb, cy, p=2.15: dict(c=(0, cy, z), a=a + grow, bf=bf + grow, bb=bb + grow, p=p, w={"head": 1})
    keys = [
        K(1.690, 0.026, 0.034, 0.030, -0.040),
        K(1.702, 0.050, 0.066, 0.052, -0.032),
        K(1.735, 0.067, 0.087, 0.076, -0.021),
        K(1.780, 0.0755, 0.096, 0.092, -0.013),
        K(1.822, 0.078, 0.097, 0.098, -0.009),
        K(1.870, 0.0765, 0.093, 0.099, -0.007),
        K(1.910, 0.061, 0.073, 0.082, -0.004),
        K(1.931, 0.030, 0.036, 0.042, -0.002),
    ]
    return Loft(keys, segs=36, sub=5)


def arm_loft(grow=0.0):
    """Left arm, wrist -> shoulder dome."""
    up = -ARM_DIR
    def K(dist_from_wrist, a, bf, bb, w):
        return dict(c=tuple(WRIST + up * dist_from_wrist), a=a + grow, bf=bf + grow, bb=bb + grow, w=w)
    L = FORE + UPPER
    keys = [
        K(-0.012, 0.021, 0.028, 0.028, {"hand_L": 0.6, "forearm_L": 0.4}),
        K(0.02, 0.0225, 0.029, 0.029, {"forearm_L": 1}),
        K(0.10, 0.032, 0.036, 0.036, {"forearm_L": 1}),
        K(0.20, 0.044, 0.048, 0.048, {"forearm_L": 1}),
        K(FORE - 0.02, 0.039, 0.041, 0.043, {"forearm_L": 0.75, "upperarm_L": 0.25}),
        K(FORE + 0.03, 0.039, 0.042, 0.043, {"forearm_L": 0.2, "upperarm_L": 0.8}),
        K(FORE + 0.13, 0.050, 0.057, 0.052, {"upperarm_L": 1}),
        K(FORE + 0.23, 0.053, 0.057, 0.055, {"upperarm_L": 1}),
        K(L - 0.020, 0.060, 0.063, 0.060, {"upperarm_L": 1}),
        K(L + 0.022, 0.052, 0.055, 0.054, {"upperarm_L": 1}),
        K(L + 0.042, 0.028, 0.032, 0.032, {"upperarm_L": 1}),
    ]
    return Loft(keys, segs=18, sub=4)


def leg_loft(grow=0.0):
    K = lambda z, a, bf, bb, w, cy=0.0: dict(c=(HIP[0], cy, z), a=a + grow, bf=bf + grow, bb=bb + grow, w=w)
    keys = [
        K(0.075, 0.033, 0.040, 0.040, {"shin_L": 1}),
        K(0.16, 0.036, 0.040, 0.046, {"shin_L": 1}),
        K(0.29, 0.053, 0.047, 0.072, {"shin_L": 1}),
        K(0.40, 0.056, 0.050, 0.070, {"shin_L": 1}),
        K(0.485, 0.050, 0.055, 0.051, {"shin_L": 0.85, "thigh_L": 0.15}, -0.003),
        K(0.535, 0.053, 0.062, 0.050, {"shin_L": 0.5, "thigh_L": 0.5}, -0.006),
        K(0.59, 0.057, 0.063, 0.057, {"shin_L": 0.1, "thigh_L": 0.9}, -0.004),
        K(0.74, 0.078, 0.082, 0.080, {"thigh_L": 1}),
        K(0.88, 0.082, 0.086, 0.090, {"thigh_L": 1}),
        K(0.96, 0.074, 0.080, 0.086, {"thigh_L": 1}),
        K(1.01, 0.050, 0.056, 0.060, {"thigh_L": 0.6, "pelvis": 0.4}),
    ]
    return Loft(keys, segs=20, sub=4)


def sock_loft():
    K = lambda z, a, bf, bb: dict(c=(HIP[0], 0, z), a=a + 0.004, bf=bf + 0.004, bb=bb + 0.004, w={"shin_L": 1})
    keys = [
        K(0.07, 0.033, 0.040, 0.040),
        K(0.16, 0.036, 0.040, 0.046),
        K(0.24, 0.044, 0.043, 0.060),
        K(0.275, 0.0485, 0.0445, 0.067),
        K(0.283, 0.046, 0.042, 0.064),
    ]
    return Loft(keys, segs=20, sub=3)


SHOES = ("Low", "Mid", "High")
SHOE_TOP = {"Low": 0.106, "Mid": 0.138, "High": 0.188}      # where the collar ends, above the floor
TOE_LIFT = [0, 0, 0, 0, 0, 0.002, 0.007, 0.015]             # toe spring, heel -> toe


def shoe_lofts(kind="Mid"):
    """Left shoe in three pieces: the sole slab, the upper over the foot, and the collar round the ankle."""
    x = HIP[0]
    ys = [0.088, 0.074, 0.030, -0.025, -0.085, -0.150, -0.205, -0.236]
    # sole: boxy slab, thick under the heel, thin and turned up at the toe
    half = [0.015, 0.015, 0.015, 0.014, 0.013, 0.012, 0.011, 0.010]
    wide = [0.022, 0.041, 0.050, 0.052, 0.055, 0.057, 0.049, 0.025]
    sole = Loft([dict(c=(x, y, h + up), a=a, bf=h, bb=h, p=5.0) for y, a, h, up in zip(ys, wide, half, TOE_LIFT)],
                segs=24, sub=4)
    # upper: sits a few millimetres inside the slab's edge, low over the toes, rising to the instep
    top = [0.062, 0.086, 0.097, 0.094, 0.079, 0.064, 0.055, 0.044]
    cz = 0.036
    keys = [dict(c=(x, y - (0.004 if i == 7 else 0), cz + up), a=a - 0.0035, bb=t - cz, bf=cz - 0.012, p=2.3, pf=5.0)
            for i, (y, a, t, up) in enumerate(zip(ys, wide, top, TOE_LIFT))]
    keys[0] = dict(c=(x, 0.091, 0.044), a=0.007, bb=0.009, bf=0.009, p=2.0)       # the heel closes to a small round end
    upper = Loft(keys, segs=24, sub=4)
    # collar: a padded tube round the ankle that closes onto the sock; the height is the model
    H = SHOE_TOP[kind]
    C = lambda z, a, bf, bb: dict(c=(x, 0.004, z), a=a, bf=bf, bb=bb, p=2.1)
    keys = [C(0.050, 0.040, 0.050, 0.046), C(0.082, 0.044, 0.054, 0.050)]
    if kind == "High":
        keys += [C(0.118, 0.0455, 0.053, 0.052), C(0.150, 0.0455, 0.052, 0.052)]
    keys += [C(H - 0.021, 0.0455, 0.052, 0.052), C(H - 0.008, 0.0475, 0.0535, 0.0545), C(H, 0.035, 0.041, 0.042)]
    collar = Loft(keys, segs=24, sub=4)
    return sole, upper, collar


def add_shoe(mb, kind, m_shoe, m_sole, m_trim):
    """One left shoe. Panels follow the mesh rings so every colour break is a clean line; which panels
    take the trim colour is what tells the models apart at a glance."""
    sole, upper, collar = shoe_lofts(kind)

    def weight(p, w):
        k = float(smoothstep(-0.115, -0.155, p[1]))                    # toes bend
        return {"foot_L": 1 - k, "toe_L": k}

    def collar_weight(p, w):
        s = float(smoothstep(0.072, 0.120, p[2]))                      # above the ankle it rides with the shin, like the sock
        return {"foot_L": 1 - s, "shin_L": s}

    def sole_mat(cen, kt):
        rel = (cen[2] - np.interp(kt, sole.kt, sole.c[:, 2])) / np.interp(kt, sole.kt, sole.bf)
        if rel < -0.5:
            return m_sole                                               # outsole
        return m_trim if kind == "Low" else m_shoe                      # midsole

    def upper_mat(cen, kt):
        if kind == "Low":
            return m_trim if kt < 0.6 else m_shoe                       # heel tab
        if kt < 1.0:
            return m_trim                                               # heel counter
        if kind == "Mid" and kt > 5.5:
            return m_trim                                               # toe cap
        return m_shoe

    last = collar.kt[-1]

    def collar_mat(cen, kt):
        if kind == "High" and 2.0 < kt < 3.0:
            return m_trim                                               # ankle strap
        if kind == "Mid" and kt > last - 2.0:
            return m_trim                                               # padded lip
        return m_shoe

    sole.add_to(mb, cap_start=True, cap_end=True, mat_fn=sole_mat, weight_fn=weight)
    upper.add_to(mb, cap_start=True, cap_end=True, mat_fn=upper_mat, weight_fn=weight)
    collar.add_to(mb, mat_fn=collar_mat, weight_fn=collar_weight)

    # laces: flat bars lying across the instep
    yc, vc = upper.c[::-1, 1], upper.v[::-1]
    us = np.linspace(-0.088, 0.088, 7)
    for y in (-0.066, -0.087, -0.108, -0.129):
        v0, v1 = float(np.interp(y + 0.0036, yc, vc)), float(np.interp(y - 0.0036, yc, vc))
        rows = []
        for v, lift in ((v0, -0.001), (v0, 0.0032), (v1, 0.0032), (v1, -0.001)):
            pts = upper.surface(us, np.full_like(us, v))
            pts[:, 2] += lift
            rows.append(pts)
        verts = np.concatenate(rows)
        S = len(us)
        faces = [(r * S + j, r * S + j + 1, (r + 1) * S + j + 1, (r + 1) * S + j) for r in range(3) for j in range(S - 1)]
        uvs = [[(0, 0), (1, 0), (1, 1), (0, 1)]] * len(faces)
        mb.add(verts, faces, uvs, m_sole, [weight(q, None) for q in verts])


def shorts_upper_loft():
    K = lambda z, a, bf, bb, p=2.4: dict(c=(0, 0, z), a=a, bf=bf, bb=bb, p=p, w={"pelvis": 1})
    keys = [
        K(0.800, 0.090, 0.050, 0.060, 2.4),
        K(0.822, 0.180, 0.088, 0.100, 3.0),
        K(0.86, 0.203, 0.100, 0.112, 3.0),
        K(0.93, 0.200, 0.112, 0.124, 2.8),
        K(1.00, 0.184, 0.116, 0.124, 2.5),
        K(1.035, 0.172, 0.115, 0.121, 2.4),
        K(1.056, 0.170, 0.114, 0.120, 2.4),
    ]
    return Loft(keys, segs=36, sub=4)


def shorts_leg_loft():
    cx = HIP[0] + 0.006
    K = lambda z, a, bf, bb, w: dict(c=(cx, 0, z), a=a, bf=bf, bb=bb, p=2.2, w=w)
    keys = [
        K(0.610, 0.104, 0.102, 0.104, {"thigh_L": 1}),
        K(0.70, 0.103, 0.103, 0.107, {"thigh_L": 1}),
        K(0.79, 0.100, 0.104, 0.112, {"thigh_L": 1}),
        K(0.88, 0.094, 0.105, 0.116, {"thigh_L": 0.92, "pelvis": 0.08}),
        K(0.96, 0.078, 0.098, 0.108, {"thigh_L": 0.6, "pelvis": 0.4}),
    ]
    return Loft(keys, segs=24, sub=4)


# -------------------------------------------------------------- textures ---
def ring_circumference(loft, z):
    i = int(np.argmin(np.abs(loft.c[:, 2] - z)))
    pts = loft.ring_points(i, np.linspace(0, 1, 200))
    return float(np.linalg.norm(np.diff(pts, axis=0), axis=1).sum())


def text_image(txt, fnt, size_px, fill, stroke=0, stroke_fill=None, arch=0.0, spacing=0.0):
    f = ImageFont.truetype(lib.font(fnt), size_px)
    pad = stroke + 6
    widths = [f.getlength(ch) for ch in txt]
    total = sum(widths) + spacing * (len(txt) - 1)
    asc, desc = f.getmetrics()
    h = asc + desc + int(abs(arch)) + pad * 2
    img = Image.new("RGBA", (int(total) + pad * 2, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    xcur = pad
    for ch, w in zip(txt, widths):
        t = ((xcur + w / 2) - img.width / 2) / (img.width / 2)
        yoff = arch * t * t
        d.text((xcur, pad + yoff), ch, font=f, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)
        xcur += w + spacing
    return img.crop(img.getbbox())


def paste_centered(canvas, img, cx, cy, wrap=True):
    x, y = int(round(cx - img.width / 2)), int(round(cy - img.height / 2))
    canvas.alpha_composite(img, (x, y)) if 0 <= x and x + img.width <= canvas.width else None
    if wrap and (x < 0 or x + img.width > canvas.width):
        big = Image.new("RGBA", (canvas.width * 3, canvas.height), (0, 0, 0, 0))
        big.alpha_composite(img, (x + canvas.width, max(y, 0)))
        for k in range(3):
            canvas.alpha_composite(big.crop((k * canvas.width, 0, (k + 1) * canvas.width, canvas.height)))


def rgb255(h):
    return tuple(int(round(c * 255)) for c in lib.hex_rgb(h))


def paint_jersey(loft):
    S = 2048
    img = Image.new("RGBA", (S, S), rgb255(BASE) + (255,))
    d = ImageDraw.Draw(img)
    row = lambda z: (1 - float(np.interp(z, loft.c[:, 2], loft.v))) * S
    # subtle vertical gradient / mesh sheen
    # side panels
    for uc in (0.25, 0.75):
        x0, x1 = (uc - 0.050) * S, (uc + 0.050) * S
        d.rectangle([x0, 0, x1, S], fill=rgb255(PANEL))
        for xe in (x0, x1):
            d.rectangle([xe - 5, 0, xe + 5, S], fill=rgb255(PIPE))
    px_per_m_y = S / loft.length

    def place(txt, fnt, z, u, fill, width_m=None, height_m=None, stroke=0, stroke_fill=None, arch=0.0, spacing=0.0):
        """Draw text centred at (u, z); size given as real-world width or height in metres."""
        vv = float(np.interp(z, loft.c[:, 2], loft.v))
        du = 0.16
        chord = loft.surface(np.array([u - du / 2, u + du / 2]), np.array([vv, vv]))
        px_per_m_x = S * du / float(np.linalg.norm(chord[1] - chord[0]))
        base = 300
        ti = text_image(txt, fnt, base, fill, stroke, stroke_fill, arch * base, spacing * base)
        if width_m is not None:
            wpx = width_m * px_per_m_x
            hpx = wpx / px_per_m_x * (ti.height / ti.width) * px_per_m_y
        else:
            hpx = height_m * px_per_m_y
            wpx = hpx / px_per_m_y * (ti.width / ti.height) * px_per_m_x
        ti = ti.resize((max(int(wpx), 1), max(int(hpx), 1)), Image.LANCZOS)
        paste_centered(img, ti, u * S, row(z))

    ink, edge = rgb255(INK), rgb255(INK_EDGE)
    place(WORD_FRONT, "Graduate-Regular.ttf", 1.458, 0.5, ink, width_m=0.215 * min(1, len(WORD_FRONT) / 8 + 0.12), stroke=16, stroke_fill=edge, arch=-0.10, spacing=0.03)
    place(NUMBER, "Anton-Regular.ttf", 1.315, 0.5, ink, height_m=0.19, stroke=14, stroke_fill=edge)
    place(WORD_BACK, "Graduate-Regular.ttf", 1.505, 0.0, ink, width_m=0.20, stroke=16, stroke_fill=edge, spacing=0.04)
    place(NUMBER, "Anton-Regular.ttf", 1.35, 0.0, ink, height_m=0.235, stroke=14, stroke_fill=edge)

    arr = np.asarray(img, dtype=np.float32)[..., :3] / 255.0
    u = (np.arange(S) + 0.5) / S
    v = 1 - (np.arange(S) + 0.5) / S
    U, V = np.meshgrid(u, v)
    P = loft.surface(U, V)
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    ax = np.abs(x)
    # neck opening (signed distance-ish, metres; negative = skin)
    zn_front = 1.545 + 0.085 * (ax / 0.090) ** 2
    zn_back = 1.600 + 0.030 * (ax / 0.090) ** 2
    zn = zn_front + (zn_back - zn_front) * smoothstep(-0.02, 0.02, y)
    d_neck = (zn - z) * 0.8
    # arm holes
    ell = np.sqrt((y / 0.110) ** 2 + ((z - 1.490) / 0.140) ** 2)
    d_arm = np.maximum(0.138 - ax, (ell - 1) * 0.11)
    dist = np.minimum(d_neck, d_arm)
    skin = np.array(lib.hex_rgb(SKIN))
    white = np.array(lib.hex_rgb(PIPE))
    black = np.array(lib.hex_rgb(PANEL))
    # fabric shading: soft darkening under the chest and at the sides
    fabric = 0.93 + 0.07 * np.cos((U - 0.5) * 2 * math.pi * 2)
    arr = arr * fabric[..., None]
    trim = (dist >= 0) & (dist < 0.013)
    pipe = (dist >= 0.013) & (dist < 0.017)
    arr[trim] = black
    arr[pipe] = white
    arr[dist < 0] = skin
    out = Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8)).resize((1024, 1024), Image.LANCZOS)
    return lib.save_pil(out, f"{TAG}_jersey.png")


def paint_head(loft):
    S = 1024
    u = (np.arange(S) + 0.5) / S
    v = 1 - (np.arange(S) + 0.5) / S
    U, V = np.meshgrid(u, v)
    P = loft.surface(U, V)
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    ax = np.abs(x)
    skin = np.array(lib.hex_rgb(SKIN))
    arr = np.broadcast_to(skin, (S, S, 3)).copy()
    front = y < -0.045
    # soft shading: darker under the jaw and around the eye sockets
    shade = 1 - 0.10 * smoothstep(1.725, 1.695, z)
    sock = np.exp(-(((ax - 0.032) / 0.024) ** 2 + ((z - 1.816) / 0.014) ** 2))
    shade -= 0.10 * sock * front
    arr *= shade[..., None]
    # mouth
    mz = 1.7405 - 0.0035 * (x / 0.026) ** 2
    lips = (ax < 0.027) & (np.abs(z - mz) < 0.0052 * (1 - (ax / 0.03) ** 2)) & front
    arr[lips] = np.array(lib.hex_rgb("#6b3a30"))
    mouth = (ax < 0.024) & (np.abs(z - mz) < 0.0013) & front
    arr[mouth] = np.array(lib.hex_rgb("#2a1512"))
    # eyes
    ex, ez = 0.0315, 1.8135
    e = ((ax - ex) / 0.0135) ** 2 + ((z - ez) / 0.0062) ** 2
    arr[(e < 1.35) & front] = np.array(lib.hex_rgb("#3a2218"))       # lid line
    arr[(e < 1.0) & front] = np.array(lib.hex_rgb("#efe9e2"))
    iris = ((ax - ex) / 0.0062) ** 2 + ((z - ez) / 0.0062) ** 2
    arr[(iris < 1.0) & (e < 1.0) & front] = np.array(lib.hex_rgb("#2b1a10"))
    arr[(iris < 0.22) & (e < 1.0) & front] = np.array(lib.hex_rgb("#050404"))
    # brows
    bz = 1.8305 + 0.0035 * (1 - ((ax - 0.032) / 0.02) ** 2)
    brow = (ax > 0.012) & (ax < 0.053) & (np.abs(z - bz) < 0.0034 * (1 - 0.5 * smoothstep(0.03, 0.053, ax))) & front
    arr[brow] = np.array(lib.hex_rgb(HAIR))
    # hair with a faded edge
    phi = np.degrees(np.abs(np.arctan2(x, -(y + 0.009))))
    line = np.interp(phi, [0, 35, 55, 72, 100, 135, 180], [1.884, 1.880, 1.858, 1.826, 1.806, 1.752, 1.742])
    fade = np.interp(phi, [0, 45, 70, 180], [0.004, 0.006, 0.030, 0.034])
    hair_a = smoothstep(line - fade, line + 0.004, z)
    rng = np.random.default_rng(3)
    grain = np.asarray(Image.fromarray((rng.random((S, S)) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2)), dtype=np.float32) / 255
    hair = np.array(lib.hex_rgb(HAIR))[None, None, :] * (0.75 + 0.6 * grain[..., None])
    arr = arr * (1 - hair_a[..., None]) + hair * hair_a[..., None]
    out = Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8)).resize((512, 512), Image.LANCZOS)
    return lib.save_pil(out, f"{TAG}_head.png")


def paint_shorts():
    S = 512
    img = Image.new("RGB", (S, S), rgb255(BASE))
    d = ImageDraw.Draw(img)

    def stripe(uc, y0, y1):
        x0, x1 = (uc - 0.085) * S, (uc + 0.085) * S
        d.rectangle([x0, y0, x1, y1], fill=rgb255(PANEL))
        for xe in (x0, x1):
            d.rectangle([xe - 3, y0, xe + 3, y1], fill=rgb255(PIPE))
    # lower half of the texture (image rows S/2..S) = leg tubes; upper half = hips
    stripe(0.75, S // 2, S)
    stripe(0.25, 0, S // 2)
    stripe(0.75, 0, S // 2)
    # hem trim on the legs
    d.rectangle([0, S - 26, S, S], fill=rgb255(PANEL))
    d.rectangle([0, S - 32, S, S - 26], fill=rgb255(PIPE))
    # waistband
    d.rectangle([0, 0, S, 30], fill=rgb255(PANEL))
    d.rectangle([0, 30, S, 35], fill=rgb255(PIPE))
    # small logo on the left leg front
    f = ImageFont.truetype(lib.font("Graduate-Regular.ttf"), 46)
    d.text((0.56 * S, S - 110), LOGO, font=f, fill=rgb255(INK), stroke_width=3, stroke_fill=rgb255(INK_EDGE), anchor="mm")
    return lib.save_pil(img, f"{TAG}_shorts.png")


# -------------------------------------------------------------- wardrobe ---
def shell(mb, base, grown, keep, mat=0, mirror=False, taper=(True, True), rings=None):
    """A sleeve over part of a limb: the same rings as the body underneath, a few millimetres out,
    with the same skin weights, so it can never cut through however the limb bends.

    keep(centre) picks the rings; the end rings hug the skin unless taper says otherwise."""
    S = base.segs
    idx = rings if rings is not None else [i for i in range(base.n) if keep(base.c[i])]
    i0, i1 = idx[0], idx[-1]
    u = np.arange(S) / S
    verts, wts = [], []
    for i in range(i0, i1 + 1):
        pb, pg = base.ring_points(i, u), grown.ring_points(i, u)
        k = 0.15 if (i == i0 and taper[0]) or (i == i1 and taper[1]) else 1.0
        for q in pb + (pg - pb) * k:
            w = dict(base.ring_w[i])
            if mirror:
                q = (-q[0], q[1], q[2])
                w = {(b[:-2] + "_R" if b.endswith("_L") else b): v for b, v in w.items()}
            verts.append(q)
            wts.append(w)
    faces, uvs = [], []
    n = i1 - i0
    for r in range(n):
        for j in range(S):
            j2 = (j + 1) % S
            f = (r * S + j, r * S + j2, (r + 1) * S + j2, (r + 1) * S + j)
            uv = [(j / S, r / n), ((j + 1) / S, r / n), ((j + 1) / S, (r + 1) / n), (j / S, (r + 1) / n)]
            if mirror:
                f, uv = f[::-1], uv[::-1]
            faces.append(f)
            uvs.append(uv)
    mb.add(verts, faces, uvs, mat, wts)
    return idx


def build_wardrobe():
    """Everything he can put on: returns the objects, all skinned to the same bones as the body."""
    objs = []
    cloth = lambda name: lib.material(name, "#ffffff", rough=0.82)

    # shooting sleeves: wrist to the top of the biceps
    arm, arm_fat = arm_loft(), arm_loft(0.0032)
    up = -ARM_DIR
    on_arm = lambda c: 0.010 <= float(np.dot(np.asarray(c) - WRIST, up)) <= FORE + 0.215
    m_arm = cloth("GearArm")
    for side, mir in (("L", False), ("R", True)):
        mb = MeshBuilder()
        shell(mb, arm, arm_fat, on_arm, mirror=mir)
        objs.append(mb.build(f"Gear_ArmSleeve_{side}", [m_arm]))

    # leg sleeves: mid-calf to mid-thigh, over the knee (and over tights when both are on)
    leg, leg_fat = leg_loft(), leg_loft(0.0050)
    m_leg = cloth("GearLegSleeve")
    for side, mir in (("L", False), ("R", True)):
        mb = MeshBuilder()
        shell(mb, leg, leg_fat, lambda c: 0.30 <= c[2] <= 0.70, mirror=mir)
        objs.append(mb.build(f"Gear_LegSleeve_{side}", [m_leg]))

    # tights in two pieces: thigh to below the knee is the three-quarter cut, add the calf for full length
    leg_tight = leg_loft(0.0022)
    m_tights = cloth("GearTights")
    z = leg.c[:, 2]
    i_lo, i_cut, i_hi = int(np.argmin(np.abs(z - 0.262))), int(np.argmin(np.abs(z - 0.445))), int(np.argmin(np.abs(z - 0.93)))
    for name, rings, taper in (("Gear_TightsUpper", list(range(i_cut, i_hi + 1)), (True, False)),
                               ("Gear_TightsLower", list(range(i_lo, i_cut + 1)), (False, False))):
        mb = MeshBuilder()
        for mir in (False, True):
            shell(mb, leg, leg_tight, None, mirror=mir, taper=taper, rings=rings)
        objs.append(mb.build(name, [m_tights]))

    # headband across the top of the forehead
    head, head_fat = head_loft(), head_loft(0.0045)
    mb = MeshBuilder()
    shell(mb, head, head_fat, lambda c: 1.842 <= c[2] <= 1.878)
    objs.append(mb.build("Gear_Headband", [cloth("GearHeadband")]))
    return objs


def build_shoes(mats):
    objs = []
    for kind in SHOES:
        mb = MeshBuilder()
        sv, sf = mb.mark()
        add_shoe(mb, kind, 0, 1, 2)
        mb.mirror_x(sv, sf)
        objs.append(mb.build(f"Shoes_{kind}", mats))
    return objs


# ------------------------------------------------------------------ mesh ---
def build_hand(mb):
    """Left hand hanging from the wrist, palm facing the body (-X)."""
    down = ARM_DIR
    palm_n = np.array([-math.cos(ARM_OUT), 0.0, -math.sin(ARM_OUT)])   # palm normal
    fwd = np.array([0.0, -1.0, 0.0])
    W = {"hand_L": 1}
    P = lambda s, a, b, off=0.0: dict(c=tuple(WRIST + down * s + palm_n * off), a=a, b=b, p=2.6)
    palm = Loft([
        P(-0.004, 0.019, 0.027),
        P(0.030, 0.0165, 0.040, 0.002),
        P(0.070, 0.0140, 0.045, 0.003),
        P(0.094, 0.0115, 0.043, 0.004),
        P(0.102, 0.0070, 0.038, 0.004),
    ], segs=14, sub=3)
    palm.add_to(mb, mat=M_SKIN, cap_start=True, cap_end=True, weights=W)

    def finger(base, direction, length, r0, curl):
        pts, radii = [], []
        seg = [0.42, 0.32, 0.26]
        p = np.array(base, dtype=float)
        dvec = np.array(direction, dtype=float)
        dvec /= np.linalg.norm(dvec)
        pts.append(p.copy()); radii.append(r0)
        ang = 0.0
        for k, frac in enumerate(seg):
            ang += curl[k]
            dd = dvec * math.cos(ang) + palm_n * math.sin(ang)
            p = p + dd * length * frac
            pts.append(p.copy()); radii.append(r0 * (0.94 - 0.11 * k))
        tip = p + dd * r0 * 0.7
        pts.append(tip); radii.append(r0 * 0.45)
        keys = [dict(c=tuple(q), a=r, b=r) for q, r in zip(pts, radii)]
        Loft(keys, segs=8, sub=2).add_to(mb, mat=M_SKIN, cap_start=True, cap_end=True, weights=W)

    knuckle = WRIST + down * 0.092 + palm_n * 0.004
    spec = [  # y offset, splay, length, radius
        (-0.032, -0.10, 0.082, 0.0098),
        (-0.011, -0.03, 0.092, 0.0100),
        (0.011, 0.04, 0.086, 0.0096),
        (0.031, 0.12, 0.068, 0.0088),
    ]
    for yo, splay, length, r in spec:
        d0 = down + np.array([0.0, 1.0, 0.0]) * splay
        finger(knuckle + np.array([0, yo, 0]), d0, length, r, [0.16, 0.30, 0.30])
    # thumb
    tbase = WRIST + down * 0.030 + fwd * 0.030 + palm_n * 0.006
    finger(tbase, down * 0.62 + fwd * 0.62 + palm_n * 0.30, 0.070, 0.0118, [0.05, 0.22, 0.25])


def build_body():
    mb = MeshBuilder()
    torso = torso_loft()

    def torso_w(p, w):
        ax = abs(p[0])
        k = float(smoothstep(0.10, 0.19, ax) * smoothstep(1.46, 1.54, p[2])) * 0.75
        if k > 0:
            side = "clavicle_L" if p[0] > 0 else "clavicle_R"
            w = {b: val * (1 - k) for b, val in w.items()}
            w[side] = k
        return w
    torso.add_to(mb, mat=M_JERSEY, cap_start=True, cap_end=True, weight_fn=torso_w)

    head = head_loft()
    head.add_to(mb, mat=M_HEAD, cap_start=True, cap_end=True)
    HW = {"head": 1}
    # nose
    N = lambda z, a, bf, cy: dict(c=(0, cy, z), a=a, bf=bf, bb=0.006)
    Loft([N(1.760, 0.006, 0.004, -0.100), N(1.770, 0.0165, 0.021, -0.101), N(1.786, 0.0125, 0.017, -0.100),
          N(1.812, 0.0090, 0.009, -0.099), N(1.832, 0.005, 0.004, -0.097)], segs=10, sub=3
         ).add_to(mb, mat=M_SKIN, cap_start=True, cap_end=True, weights=HW)
    # ears + limbs (left, then mirrored)
    sv, sf = mb.mark()
    E = lambda z, a, b, x, y: dict(c=(x, y, z), a=a, b=b)
    Loft([E(1.768, 0.004, 0.006, 0.074, 0.000), E(1.782, 0.008, 0.014, 0.079, 0.004),
          E(1.806, 0.009, 0.019, 0.083, 0.008), E(1.826, 0.007, 0.015, 0.083, 0.010),
          E(1.836, 0.003, 0.006, 0.080, 0.010)], segs=10, sub=3
         ).add_to(mb, mat=M_SKIN, cap_start=True, cap_end=True, weights=HW)
    arm_loft().add_to(mb, mat=M_SKIN, cap_start=True, cap_end=True)
    build_hand(mb)
    leg_loft().add_to(mb, mat=M_SKIN, cap_start=True, cap_end=True)
    sock_loft().add_to(mb, mat=M_SOCK, cap_end=True)

    if ISSUED:
        add_shoe(mb, "Mid", M_SHOE, M_SOLE, M_SHOE_TRIM)
    shorts_leg_loft().add_to(mb, mat=M_SHORTS, uv_rect=(0, 0.0, 1, 0.5))
    mb.mirror_x(sv, sf)
    shorts_upper_loft().add_to(mb, mat=M_SHORTS, cap_start=True, uv_rect=(0, 0.5, 1, 1.0))

    mats = [None] * 8
    mats[M_SKIN] = lib.material("Skin", SKIN, rough=0.58)
    mats[M_JERSEY] = lib.material("Jersey", "#ffffff", rough=0.72, image=paint_jersey(torso))
    mats[M_SHORTS] = lib.material("Shorts", "#ffffff", rough=0.72, image=paint_shorts(), double_sided=True)
    mats[M_HEAD] = lib.material("Head", "#ffffff", rough=0.58, image=paint_head(head))
    mats[M_SOCK] = lib.material("Socks", SOCK, rough=0.85)
    mats[M_SHOE] = lib.material("Shoe", SHOE, rough=0.45)
    mats[M_SOLE] = lib.material("ShoeSole", BLACK, rough=0.7)
    mats[M_SHOE_TRIM] = lib.material("ShoeTrim", SHOE_TRIM, rough=0.4)
    body = mb.build("PlayerBody", mats)
    return body, [mats[M_SHOE], mats[M_SOLE], mats[M_SHOE_TRIM]]


def build_rig():
    arm = bpy.data.armatures.new("PlayerRig")
    rig = bpy.data.objects.new("PlayerRig", arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for name, head, tail, parent in BONES:
        eb = arm.edit_bones.new(name)
        eb.head, eb.tail = head, tail
        eb.roll = 0.0
        if parent:
            eb.parent = arm.edit_bones[parent]
    bpy.ops.object.mode_set(mode="OBJECT")
    return rig


def build():
    lib.reset_scene()
    body, shoe_mats = build_body()
    parts = [body]
    if not ISSUED:
        parts += build_shoes(shoe_mats) + build_wardrobe()
    rig = build_rig()
    for o in parts:
        o.parent = rig
        mod = o.modifiers.new("Armature", "ARMATURE")
        mod.object = rig
    print("player verts:", sum(len(o.data.vertices) for o in parts), "faces:", sum(len(o.data.polygons) for o in parts), "parts:", len(parts))
    return rig, body


if __name__ == "__main__":
    rig, body = build()
    lib.export_glb(os.path.join(lib.ASSETS, OUT), skins=True)
    if "--preview" in sys.argv:
        out = "/tmp/claude-0/s/336194916490/scratchpad/"
        lib.render_preview(out + f"{TAG}_front.png", (0.9, -3.4, 1.25), (0, 0, 1.0), res=(700, 1100), lens=60)
        lib.render_preview(out + f"{TAG}_back.png", (-1.4, 3.2, 1.4), (0, 0, 1.0), res=(700, 1100), lens=60)
        lib.render_preview(out + f"{TAG}_face.png", (0.45, -1.5, 1.75), (0, 0, 1.56), res=(800, 800), lens=60)
