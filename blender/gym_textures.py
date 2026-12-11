"""Procedural textures for Halley Gymnasium, home of the Cape City Comets (PIL + numpy)."""
import math

import numpy as np
from PIL import Image, ImageDraw

import lib
from arena_textures import (c255, text_rgba, fit, paste_c, wood, draw_ball,
                            HALF_L, HALF_W, BASKET_X, BOARD_X, LANE_HALF, FT_X, R3, CORNER3, LW)

CRIMSON = "#b3202c"
CRIMSON_DARK = "#7c121c"
CREAM = "#efe6d2"
INK = "#1a1416"
GOLD = "#d9a441"

# the hardwood runs wall to wall between the end walls, and bleacher to bleacher
GX, GY = 19.2, 9.9

G, A = "Graduate-Regular.ttf", "Anton-Regular.ttf"


# ------------------------------------------------------------------ logo ---
def draw_comet(S, outline=True):
    """Comets mark: a basketball for the head, three streaks of tail sweeping up and back."""
    ss = 3
    N = S * ss
    img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    hx, hy, hr = 0.70 * N, 0.66 * N, 0.20 * N
    ang = math.radians(205)                      # the tail points up and to the left
    ux, uy = math.cos(ang), math.sin(ang)
    px, py = -uy, ux

    def streak(off, half, length, col, grow=0.0):
        bx, by = hx + px * off * N, hy + py * off * N
        tx, ty = bx + ux * length * N, by + uy * length * N
        w = half * N + grow
        pts = [(bx + px * w, by + py * w), (tx, ty), (bx - px * w, by - py * w), (bx - ux * 0.05 * N, by - uy * 0.05 * N)]
        d.polygon(pts, fill=col)

    for grow, cols in ((0.022 * N if outline else 0, [c255(INK)] * 3), (0, [c255(CRIMSON), c255(CREAM), c255(CRIMSON)])):
        if grow == 0 and cols[0] == c255(INK):
            continue
        streak(-0.115, 0.060, 0.62, cols[0], grow)
        streak(0.0, 0.070, 0.80, cols[1], grow)
        streak(0.115, 0.060, 0.62, cols[2], grow)
    if outline:
        d.ellipse([hx - hr - 0.028 * N, hy - hr - 0.028 * N, hx + hr + 0.028 * N, hy + hr + 0.028 * N], fill=c255(INK))
    ball = draw_ball(int(2 * hr))
    img.alpha_composite(ball, (int(hx - hr), int(hy - hr)))
    return img.resize((S, S), Image.LANCZOS)


# ----------------------------------------------------------------- court ---
def court_texture():
    W = 4096
    ppm = W / (2 * GX)
    H = int(round(2 * GY * ppm))
    ss = 2
    P = ppm * ss
    X = lambda x: (x + GX) * P
    Y = lambda y: (GY - y) * P
    lw = LW * P
    paint = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(paint)
    crim, ink, cream, white = c255(CRIMSON), c255(INK), c255(CREAM), c255("#f4f1e8")
    END_BAND, SIDE_BAND = 1.30, 0.42

    # a painted border around the playing floor, the old way; bare wood beyond it
    d.rectangle([X(-HALF_L - END_BAND), Y(HALF_W + SIDE_BAND), X(HALF_L + END_BAND), Y(-HALF_W - SIDE_BAND)], fill=crim)
    d.rectangle([X(-HALF_L), Y(HALF_W), X(HALF_L), Y(-HALF_W)], fill=(0, 0, 0, 0))

    def arc_pts(cx, cy, r, a0, a1, n=160):
        return [(X(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n))),
                 Y(cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / n)))) for i in range(n + 1)]

    stain_mask = Image.new("L", (W * ss, H * ss), 0)
    sd = ImageDraw.Draw(stain_mask)
    th0 = math.degrees(math.asin(CORNER3 / R3))
    for sgn in (-1, 1):
        bx = sgn * BASKET_X
        base_x = sgn * HALF_L
        if sgn < 0:
            arc = arc_pts(bx, 0, R3 - LW / 2, -th0, th0)
        else:
            arc = arc_pts(bx, 0, R3 - LW / 2, 180 - th0, 180 + th0)[::-1]
        y_c = CORNER3 - LW / 2
        pts = [(X(base_x), Y(-y_c))] + arc + [(X(base_x), Y(y_c))]
        sd.polygon(pts, fill=255)
        d.line(pts, fill=ink, width=int(lw), joint="curve")
        # lane
        x_ft = sgn * FT_X
        x0, x1 = sorted([X(base_x), X(x_ft)])
        d.rectangle([x0, Y(LANE_HALF), x1, Y(-LANE_HALF)], fill=crim, outline=white, width=int(lw))
        a0, a1 = (-90, 90) if sgn < 0 else (90, 270)
        d.line(arc_pts(x_ft, 0, LANE_HALF - LW / 2, a0, a1), fill=ink, width=int(lw), joint="curve")
        # the far half of the free throw circle, dashed
        b0, b1 = (90, 270) if sgn < 0 else (-90, 90)
        for k in range(0, 12, 2):
            seg = arc_pts(x_ft, 0, LANE_HALF - LW / 2, b0 + (b1 - b0) * k / 12 + 4, b0 + (b1 - b0) * (k + 1) / 12 + 4, 12)
            d.line(seg, fill=white, width=int(lw))
        for dist, length in ((2.134, 0.305), (3.353, LW), (4.267, LW), (5.182, LW)):
            xa = base_x - sgn * dist
            xb = xa - sgn * length
            xa, xb = sorted([X(xa), X(xb)])
            for sy in (-1, 1):
                ya, yb = sorted([Y(sy * LANE_HALF), Y(sy * (LANE_HALF + 0.20))])
                d.rectangle([xa, ya, xb, yb], fill=ink)
        ra = arc_pts(bx, 0, 1.2192, a0, a1, 60)
        ra = [(X(sgn * BOARD_X), Y(sgn * 1.2192))] + ra + [(X(sgn * BOARD_X), Y(-sgn * 1.2192))]
        d.line(ra, fill=white, width=int(lw), joint="curve")

    # division line, centre circle, the comet across it
    d.rectangle([X(0) - lw / 2, Y(HALF_W), X(0) + lw / 2, Y(-HALF_W)], fill=ink)
    r = 1.8288
    d.ellipse([X(-r), Y(r), X(r), Y(-r)], fill=crim, outline=white, width=int(lw * 1.6))
    d.ellipse([X(-r + 0.22), Y(r - 0.22), X(r - 0.22), Y(-r + 0.22)], outline=cream, width=int(lw * 0.8))
    paste_c(paint, draw_comet(int(5.6 * P)), X(-1.12), Y(0.90))
    word = text_rgba("COMETS", G, 400, cream, stroke=24, stroke_fill=ink, spacing=16)
    paste_c(paint, fit(word, w=4.3 * P), X(0.1), Y(-2.55))
    d = ImageDraw.Draw(paint)
    d.rectangle([X(-HALF_L) - lw, Y(HALF_W) - lw, X(HALF_L) + lw, Y(-HALF_W) + lw], outline=white, width=int(lw))

    # baseline wordmarks in the painted band
    end_a = text_rgba("CAPE CITY", G, 400, cream, stroke=16, stroke_fill=ink, spacing=34)
    end_b = text_rgba("COMETS", G, 400, cream, stroke=16, stroke_fill=ink, spacing=34)
    ex = HALF_L + END_BAND / 2 + 0.02
    paste_c(paint, fit(end_a, h=0.80 * P).rotate(90, expand=True, resample=Image.BICUBIC), X(-ex), Y(0))
    paste_c(paint, fit(end_b, h=0.80 * P).rotate(-90, expand=True, resample=Image.BICUBIC), X(ex), Y(0))

    paint = paint.resize((W, H), Image.LANCZOS)
    stain = np.asarray(stain_mask.resize((W, H), Image.LANCZOS), dtype=np.float32) / 255

    col, lum = wood(W, H, ppm, seed=31)
    # ninety winters of varnish: amber, a little darker, deeper still inside the arcs
    col = col * np.array([0.98, 0.84, 0.63], dtype=np.float32)[None, None, :]
    k = stain[..., None]
    col = col * (1 - k) + col * np.array([0.93, 0.87, 0.78], dtype=np.float32)[None, None, :] * k
    # traffic wear: paler down the middle of each lane and around the top of the key
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    wx, wy = xx / ppm - GX, GY - yy / ppm
    wear = np.zeros((H, W), dtype=np.float32)
    for sgn in (-1, 1):
        wear += np.exp(-(((wx - sgn * 9.6) / 3.4) ** 2 + (wy / 2.6) ** 2))
    wear = np.clip(wear, 0, 1)[..., None] * 0.07
    col = col * (1 + wear)
    pa = np.asarray(paint, dtype=np.float32) / 255
    a = pa[..., 3:4]
    paint_rgb = pa[..., :3] * (0.86 + 0.14 * (lum / lum.mean()))[..., None]
    out = col * (1 - a * 0.97) + paint_rgb * a * 0.97
    img = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8))
    return lib.save_pil(img, "gym_court.jpg", quality=90)


# ------------------------------------------------------------- materials ---
def brick_texture():
    """Red New England brick, lime mortar."""
    S = 512
    rng = np.random.default_rng(9)
    img = np.zeros((S, S, 3), dtype=np.float32)
    img[:] = np.array(lib.hex_rgb("#b9ab97"))
    rows, cols = 16, 6
    bh, bw = S / rows, S / cols
    for r in range(rows):
        off = (bw / 2) if r % 2 else 0
        for c in range(-1, cols + 1):
            tone = rng.normal(0, 0.09)
            pick = rng.random()
            base = np.array(lib.hex_rgb("#8a3b2c" if pick < 0.7 else "#74301f" if pick < 0.9 else "#9c5238")) * (1 + tone)
            x0, x1 = int(c * bw + off + 3), int((c + 1) * bw + off - 3)
            y0, y1 = int(r * bh + 3), int((r + 1) * bh - 3)
            for xa, xb in ((x0, x1), (x0 - S, x1 - S), (x0 + S, x1 + S)):
                xa, xb = max(xa, 0), min(xb, S)
                if xb > xa:
                    img[y0:y1, xa:xb] = base
    noise = rng.random((S, S, 1)).astype(np.float32)
    img *= 0.88 + 0.24 * noise
    return lib.save_pil(Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)), "gym_brick.jpg", quality=88)


def planks_texture():
    """Varnished boards (bleacher seats, the roof deck). Boards run along U."""
    S = 512
    rng = np.random.default_rng(3)
    rows = 8
    img = np.zeros((S, S, 3), dtype=np.float32)
    g = rng.random((S, S // 32)).astype(np.float32)
    grain = np.asarray(Image.fromarray((g * 255).astype(np.uint8)).resize((S, S), Image.BICUBIC), dtype=np.float32) / 255
    base = np.array(lib.hex_rgb("#a8733f"))
    for r in range(rows):
        y0, y1 = r * S // rows, (r + 1) * S // rows
        tone = 1 + rng.normal(0, 0.07)
        img[y0:y1] = base * tone
        img[y0:y0 + 2] *= 0.55
        for _ in range(2):
            xj = rng.integers(0, S)
            img[y0:y1, xj:xj + 2] *= 0.6
    img *= (0.86 + 0.28 * grain)[..., None]
    return lib.save_pil(Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)), "gym_planks.jpg", quality=88)


def window_texture():
    """One pane of an old steel sash: winter dusk outside."""
    S = 256
    yy = np.linspace(0, 1, S)[:, None, None]
    top = np.array(lib.hex_rgb("#6f86bd"))
    bot = np.array(lib.hex_rgb("#c9aba0"))
    px = top * (1 - yy) ** 1.4 + bot * (1 - (1 - yy) ** 1.4)
    px = np.repeat(px, S, axis=1)
    img = Image.fromarray((np.clip(px, 0, 1) * 255).astype(np.uint8))
    d = ImageDraw.Draw(img)
    t = 9
    bar = c255("#2a2422")
    d.rectangle([0, 0, S, t], fill=bar)
    d.rectangle([0, S - t, S, S], fill=bar)
    d.rectangle([0, 0, t, S], fill=bar)
    d.rectangle([S - t, 0, S, S], fill=bar)
    return lib.save_pil(img, "gym_window.jpg", quality=88)


def signs_texture():
    """Atlas of four horizontal sign strips (each tiles in U)."""
    W, SH = 2048, 128
    img = Image.new("RGBA", (W, SH * 4), c255(INK, 255))
    d = ImageDraw.Draw(img)
    crim, ink, cream = c255(CRIMSON), c255(INK), c255(CREAM)

    def strip(i, bg, items, edge=None):
        y0 = i * SH
        d.rectangle([0, y0, W, y0 + SH], fill=bg)
        if edge:
            d.rectangle([0, y0, W, y0 + 9], fill=edge)
            d.rectangle([0, y0 + SH - 9, W, y0 + SH], fill=edge)
        n = len(items)
        for k, it in enumerate(items):
            cx = (k + 0.5) * W / n
            if it == "logo":
                paste_c(img, draw_comet(int(SH * 0.98)), cx, y0 + SH / 2)
            else:
                txt, col, hh = it
                t = fit(text_rgba(txt, G, 160, col, spacing=8), h=SH * hh)
                if t.width > W / n * 0.92:
                    t = fit(t, w=W / n * 0.92)
                paste_c(img, t, cx, y0 + SH / 2)

    # 0: the balcony front, painted boards
    strip(0, cream, [("HALLEY GYMNASIUM", crim, 0.44), "logo", ("CAPE CITY COMETS", crim, 0.44), "logo"], edge=crim)
    # 1: the end balconies
    strip(1, cream, [("HOME OF THE COMETS", crim, 0.46), "logo", ("EST. 1910", crim, 0.46), "logo"], edge=crim)
    # 2: the scorer's table skirt
    strip(2, crim, ["logo", ("CAPE CITY COMETS", cream, 0.50), "logo", ("CAPE CITY COMETS", cream, 0.50)], edge=cream)
    # 3: wall pads and the bleacher kickboard
    strip(3, crim, [("COMETS", cream, 0.46), "logo", ("CAPE CITY", cream, 0.46), "logo"], edge=c255(CRIMSON_DARK))
    return lib.save_pil(img.convert("RGB"), "gym_signs.jpg", quality=90)


BANNERS = [
    ("HARBOR CUP", "CHAMPIONS", "1934"), ("CONFERENCE", "CHAMPIONS", "1947"),
    ("CONFERENCE", "CHAMPIONS", "1953"), ("NATIONAL", "INVITATIONAL", "1958"),
    ("NATIONAL", "TOURNAMENT", "1966"), ("CONFERENCE", "CHAMPIONS", "1971"),
    ("NATIONAL", "SWEET 16", "1984"), ("CONFERENCE", "CHAMPIONS", "1999"),
    ("RETIRED", "7", ""), ("RETIRED", "14", ""), ("RETIRED", "32", ""),
    ("TOURNAMENT", "CHAMPIONS", "2008"),
]


def banners_texture():
    """Felt banners, 6 x 2 on the sheet."""
    cols, rows = 6, 2
    bw, bh = 256, 512
    img = Image.new("RGBA", (cols * bw, rows * bh), c255(INK, 255))
    for i, (l1, l2, l3) in enumerate(BANNERS):
        c, r = i % cols, i // cols
        x0, y0 = c * bw, r * bh
        retired = l1 == "RETIRED"
        bg, fg = (c255(CREAM), c255(CRIMSON)) if (i % 2 or retired) else (c255(CRIMSON), c255(CREAM))
        d = ImageDraw.Draw(img)
        d.rectangle([x0, y0, x0 + bw, y0 + bh], fill=bg)
        d.rectangle([x0 + 9, y0 + 9, x0 + bw - 9, y0 + bh - 9], outline=fg, width=5)
        cx = x0 + bw / 2
        paste_c(img, draw_comet(132), cx, y0 + 98)
        if retired:
            paste_c(img, fit(text_rgba(l2, A, 300, fg), h=190), cx, y0 + 292)
            paste_c(img, fit(text_rgba("COMETS", G, 120, fg), w=bw * 0.66), cx, y0 + 442)
        else:
            t1 = text_rgba(l1, G, 120, fg)
            paste_c(img, fit(t1, w=min(bw * 0.78, t1.width * 32 / t1.height)), cx, y0 + 204)
            t2 = text_rgba(l2, G, 120, fg)
            paste_c(img, fit(t2, w=min(bw * 0.78, t2.width * 32 / t2.height)), cx, y0 + 252)
            paste_c(img, fit(text_rgba(l3, A, 300, fg), h=116), cx, y0 + 384)
    return lib.save_pil(img.convert("RGB"), "gym_banners.jpg", quality=90)


def scoreboard_texture():
    """The old board on the end wall: painted steel, amber bulbs."""
    W, H = 1024, 512
    img = Image.new("RGBA", (W, H), c255("#120e0d", 255))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 110], fill=c255(CRIMSON))
    paste_c(img, fit(text_rgba("CAPE CITY COMETS", G, 200, c255(CREAM)), h=54), W / 2, 57)
    paste_c(img, draw_comet(104), 64, 56)
    paste_c(img, draw_comet(104), W - 64, 56)
    amber, red = (255, 184, 64), (255, 86, 60)

    def bulbs(txt, h, cx, cy, col):
        t = fit(text_rgba(txt, A, 300, col), h=h)
        # break the digits into lamps
        m = np.asarray(t, dtype=np.float32)
        step = 9
        yy, xx = np.mgrid[0:t.height, 0:t.width]
        dots = (((xx % step) - step / 2) ** 2 + ((yy % step) - step / 2) ** 2) < (step * 0.40) ** 2
        m[..., 3] *= dots
        paste_c(img, Image.fromarray(m.astype(np.uint8)), cx, cy)

    bulbs("20:00", 150, W / 2, 205, amber)
    paste_c(img, fit(text_rgba("COMETS", G, 160, c255(CREAM)), h=40), 190, 330)
    paste_c(img, fit(text_rgba("GUESTS", G, 160, c255(CREAM)), h=40), W - 190, 330)
    bulbs("0", 130, 190, 430, red)
    bulbs("0", 130, W - 190, 430, red)
    paste_c(img, fit(text_rgba("HALF", G, 160, c255(CREAM)), h=28), W / 2, 345)
    bulbs("1", 96, W / 2, 432, amber)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W - 1, H - 1], outline=c255(CREAM), width=8)
    return lib.save_pil(img.convert("RGB"), "gym_scoreboard.jpg", quality=90)


def exit_texture():
    W, H = 128, 64
    img = Image.new("RGBA", (W, H), (20, 6, 6, 255))
    paste_c(img, fit(text_rgba("EXIT", A, 200, (255, 70, 50)), h=40), W / 2, H / 2)
    return lib.save_pil(img.convert("RGB"), "gym_exit.jpg", quality=90)
