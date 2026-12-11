"""Procedural textures for the Orlando Orbiters arena (PIL + numpy)."""
import math

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

import lib

BLUE = "#1257c9"
BLUE_DARK = "#0b3a8f"
BLUE_LIGHT = "#3f86f0"
BLACK = "#0d0e12"
WHITE = "#f4f5f7"
ORANGE = "#d9601c"

# NCAA court (metres)
COURT_L, COURT_W = 28.6512, 15.24
HALF_L, HALF_W = COURT_L / 2, COURT_W / 2
FLOOR_HX, FLOOR_HY = 17.0, 9.8          # hardwood half extents
BASKET_X = HALF_L - 1.6002              # rim centre
BOARD_X = HALF_L - 1.2192               # backboard face
LANE_HALF = 1.8288
FT_X = HALF_L - 5.7912
R3 = 6.75
CORNER3 = 6.60
LW = 0.0508


def c255(h, a=None):
    t = tuple(int(round(c * 255)) for c in lib.hex_rgb(h))
    return t if a is None else t + (a,)


def fnt(name, size):
    return ImageFont.truetype(lib.font(name), int(size))


def text_rgba(txt, font_name, size, fill, stroke=0, stroke_fill=None, spacing=0):
    f = fnt(font_name, size)
    pad = stroke + 8
    widths = [f.getlength(ch) for ch in txt]
    total = int(sum(widths) + spacing * (len(txt) - 1)) + pad * 2
    asc, desc = f.getmetrics()
    img = Image.new("RGBA", (total, asc + desc + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x = pad
    for ch, w in zip(txt, widths):
        d.text((x, pad), ch, font=f, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)
        x += w + spacing
    return img.crop(img.getbbox())


def fit(img, w=None, h=None):
    if w is not None and h is not None:
        return img.resize((max(int(w), 1), max(int(h), 1)), Image.LANCZOS)
    if w is not None:
        return img.resize((max(int(w), 1), max(int(img.height * w / img.width), 1)), Image.LANCZOS)
    return img.resize((max(int(img.width * h / img.height), 1), max(int(h), 1)), Image.LANCZOS)


def paste_c(canvas, img, cx, cy):
    canvas.alpha_composite(img, (int(round(cx - img.width / 2)), int(round(cy - img.height / 2))))


# ------------------------------------------------------------------ logo ---
def draw_ball(S):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    lw = max(S // 16, 2)
    d.ellipse([lw, lw, S - lw, S - lw], fill=c255(ORANGE), outline=c255(BLACK), width=lw)
    d.line([S / 2, lw, S / 2, S - lw], fill=c255(BLACK), width=lw)
    d.line([lw, S / 2, S - lw, S / 2], fill=c255(BLACK), width=lw)
    d.arc([-S * 0.42, lw, S * 0.30, S - lw], -70, 70, fill=c255(BLACK), width=lw)
    d.arc([S * 0.70, lw, S * 1.42, S - lw], 110, 250, fill=c255(BLACK), width=lw)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).ellipse([lw / 2, lw / 2, S - lw / 2, S - lw / 2], fill=255)
    img.putalpha(Image.composite(img.getchannel("A"), Image.new("L", (S, S), 0), mask))
    d = ImageDraw.Draw(img)
    d.ellipse([lw / 2, lw / 2, S - lw / 2, S - lw / 2], outline=c255(BLACK), width=lw)
    return img


def draw_logo(S, planet_r=0.27, with_ring=True, outline=True):
    """Orbiters mark: blue planet, tilted orbit ring, orbiting basketball."""
    ss = 2
    N = S * ss
    cx = cy = N / 2
    pr = planet_r * N
    tilt = 20

    def ring_layer(front):
        lay = Image.new("RGBA", (N, N), (0, 0, 0, 0))
        d = ImageDraw.Draw(lay)
        rx, ry = 0.47 * N, 0.15 * N
        t = 0.040 * N
        d.ellipse([cx - rx - t * 0.35, cy - ry - t * 0.35, cx + rx + t * 0.35, cy + ry + t * 0.35], outline=c255(BLACK), width=int(t * 1.7))
        d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], outline=c255(WHITE), width=int(t))
        # keep only the front (lower) or back (upper) half
        mask = Image.new("L", (N, N), 0)
        md = ImageDraw.Draw(mask)
        md.rectangle([0, cy, N, N] if front else [0, 0, N, cy], fill=255)
        lay.putalpha(Image.composite(lay.getchannel("A"), Image.new("L", (N, N), 0), mask))
        return lay.rotate(tilt, resample=Image.BICUBIC)

    img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    if with_ring:
        img.alpha_composite(ring_layer(False))
    planet = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    d = ImageDraw.Draw(planet)
    if outline:
        d.ellipse([cx - pr - 0.02 * N, cy - pr - 0.02 * N, cx + pr + 0.02 * N, cy + pr + 0.02 * N], fill=c255(BLACK))
    d.ellipse([cx - pr, cy - pr, cx + pr, cy + pr], fill=c255(BLUE))
    # shading bands on the planet
    band = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    bd = ImageDraw.Draw(band)
    bd.ellipse([cx - pr * 1.5, cy - pr * 1.9, cx + pr * 0.9, cy + pr * 0.35], fill=c255(BLUE_LIGHT, 150))
    bd.ellipse([cx - pr * 1.6, cy - pr * 2.3, cx + pr * 0.6, cy - pr * 0.15], fill=c255("#7fb2ff", 110))
    pm = Image.new("L", (N, N), 0)
    ImageDraw.Draw(pm).ellipse([cx - pr, cy - pr, cx + pr, cy + pr], fill=255)
    band.putalpha(Image.composite(band.getchannel("A"), Image.new("L", (N, N), 0), pm))
    planet.alpha_composite(band)
    img.alpha_composite(planet)
    if with_ring:
        img.alpha_composite(ring_layer(True))
        # basketball riding the ring (front, lower right)
        a = math.radians(-38)
        bx, by = 0.47 * N * math.cos(a), -0.15 * N * math.sin(a)
        tr = math.radians(-tilt)
        px = cx + bx * math.cos(tr) - by * math.sin(tr)
        py = cy + bx * math.sin(tr) + by * math.cos(tr)
        ball = draw_ball(int(0.15 * N))
        img.alpha_composite(ball, (int(px - ball.width / 2), int(py - ball.height / 2)))
    return img.resize((S, S), Image.LANCZOS)


# ----------------------------------------------------------------- court ---
def wood(W, H, ppm, seed=11):
    """Maple strip flooring: boards run along X with staggered end joints."""
    rng = np.random.default_rng(seed)
    board_w = 0.057 * ppm
    rows = int(math.ceil(H / board_w)) + 1
    tone = np.zeros((H, W), dtype=np.float32)
    joint = np.ones((H, W), dtype=np.float32)
    xs = np.arange(W)
    for r in range(rows):
        y0, y1 = int(round(r * board_w)), min(int(round((r + 1) * board_w)), H)
        if y0 >= H:
            break
        lengths = rng.uniform(0.5, 2.2, size=int(W / (0.5 * ppm)) + 4) * ppm
        ends = np.cumsum(lengths) - rng.uniform(0, 2.2 * ppm)
        idx = np.searchsorted(ends, xs)
        tones = rng.normal(0, 0.045, size=len(ends) + 1).astype(np.float32)
        warm = tones[idx]
        tone[y0:y1, :] = warm[None, :]
        je = ends[(ends > 0) & (ends < W - 1)].astype(int)
        joint[y0:y1, je] = 0.80
        joint[y0, :] = np.minimum(joint[y0, :], 0.90)
    # grain streaks stretched along the boards
    g = rng.random((H // 2, W // 24)).astype(np.float32)
    grain = np.asarray(Image.fromarray((g * 255).astype(np.uint8)).resize((W, H), Image.BICUBIC), dtype=np.float32) / 255
    fine = rng.random((H, W // 6)).astype(np.float32)
    fine = np.asarray(Image.fromarray((fine * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR), dtype=np.float32) / 255
    lum = (1.0 + tone) * (0.955 + 0.06 * grain + 0.03 * fine) * joint
    base = np.array(lib.hex_rgb("#d7a468"), dtype=np.float32)
    warm = np.array(lib.hex_rgb("#c98f52"), dtype=np.float32)
    k = np.clip(0.5 + tone * 6, 0, 1)[..., None]
    col = (base[None, None, :] * (1 - k * 0.5) + warm[None, None, :] * (k * 0.5)) * lum[..., None]
    return col, lum


def court_texture():
    W = 4096
    ppm = W / (2 * FLOOR_HX)
    H = int(round(2 * FLOOR_HY * ppm))
    ss = 2
    P = ppm * ss
    X = lambda x: (x + FLOOR_HX) * P
    Y = lambda y: (FLOOR_HY - y) * P
    lw = LW * P
    paint = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(paint)
    blue, black, white = c255(BLUE), c255(BLACK), c255(WHITE)

    # apron (out of bounds)
    d.rectangle([0, 0, W * ss, H * ss], fill=blue)
    # thin black keyline around the outside edge of the floor
    d.rectangle([0, 0, W * ss, H * ss], outline=black, width=int(0.12 * P))
    d.rectangle([X(-HALF_L), Y(HALF_W), X(HALF_L), Y(-HALF_W)], fill=(0, 0, 0, 0))

    def arc_pts(cx, cy, r, a0, a1, n=160):
        return [(X(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n))),
                 Y(cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / n)))) for i in range(n + 1)]

    stain_mask = Image.new("L", (W * ss, H * ss), 0)     # 255 = inside a 3pt arc
    sd = ImageDraw.Draw(stain_mask)
    th0 = math.degrees(math.asin(CORNER3 / R3))
    for sgn in (-1, 1):
        bx = sgn * BASKET_X
        base_x = sgn * HALF_L
        # three point line
        if sgn < 0:
            arc = arc_pts(bx, 0, R3 - LW / 2, -th0, th0)
        else:
            arc = arc_pts(bx, 0, R3 - LW / 2, 180 - th0, 180 + th0)
            arc = arc[::-1]
        y_c = CORNER3 - LW / 2
        pts = [(X(base_x), Y(-y_c))] + arc + [(X(base_x), Y(y_c))]
        if sgn > 0:
            pts = [(X(base_x), Y(-y_c))] + arc + [(X(base_x), Y(y_c))]
        sd.polygon(pts, fill=255)
        d.line(pts, fill=black, width=int(lw), joint="curve")
        # lane
        x_ft = sgn * FT_X
        x0, x1 = sorted([X(base_x), X(x_ft)])
        d.rectangle([x0, Y(LANE_HALF), x1, Y(-LANE_HALF)], fill=blue, outline=white, width=int(lw))
        # free throw circle (half toward mid court)
        a0, a1 = (-90, 90) if sgn < 0 else (90, 270)
        d.line(arc_pts(x_ft, 0, LANE_HALF - LW / 2, a0, a1), fill=black, width=int(lw), joint="curve")
        # lane space marks
        for dist, length in ((2.134, 0.305), (3.353, LW), (4.267, LW), (5.182, LW)):
            xa = base_x - sgn * dist
            xb = xa - sgn * length
            xa, xb = sorted([X(xa), X(xb)])
            for sy in (-1, 1):
                ya, yb = sorted([Y(sy * LANE_HALF), Y(sy * (LANE_HALF + 0.20))])
                d.rectangle([xa, ya, xb, yb], fill=black)
        # restricted area arc
        a0, a1 = (-90, 90) if sgn < 0 else (90, 270)
        ra = arc_pts(bx, 0, 1.2192, a0, a1, 60)
        ra = [(X(sgn * BOARD_X), Y(sgn * 1.2192))] + ra + [(X(sgn * BOARD_X), Y(-sgn * 1.2192))]
        d.line(ra, fill=white, width=int(lw), joint="curve")
        # coaching box hash on the far (bench) sideline
        xh = base_x - sgn * 8.534
        d.rectangle([X(xh) - lw / 2, Y(HALF_W + 0.9), X(xh) + lw / 2, Y(HALF_W - 0.6)], fill=white)

    # division line + centre circle with the planet logo
    d.rectangle([X(0) - lw / 2, Y(HALF_W), X(0) + lw / 2, Y(-HALF_W)], fill=black)
    logo_m = 9.4
    logo = draw_logo(int(logo_m * P), planet_r=1.8288 / logo_m)
    paste_c(paint, logo, X(0), Y(0))
    word = text_rgba("ORBITERS", "Graduate-Regular.ttf", 400, white, stroke=26, stroke_fill=black, spacing=14)
    paste_c(paint, fit(word, w=5.0 * P), X(0), Y(0.05))
    d = ImageDraw.Draw(paint)
    # boundary lines (outside the playing area)
    d.rectangle([X(-HALF_L) - lw, Y(HALF_W) - lw, X(HALF_L) + lw, Y(-HALF_W) + lw], outline=white, width=int(lw))

    # apron wordmarks
    end_a = text_rgba("ORLANDO", "Graduate-Regular.ttf", 400, white, stroke=18, stroke_fill=black, spacing=30)
    end_b = text_rgba("ORBITERS", "Graduate-Regular.ttf", 400, white, stroke=18, stroke_fill=black, spacing=30)
    ex = (HALF_L + FLOOR_HX) / 2 + 0.05
    paste_c(paint, fit(end_a, h=1.25 * P).rotate(90, expand=True, resample=Image.BICUBIC), X(-ex), Y(0))
    paste_c(paint, fit(end_b, h=1.25 * P).rotate(-90, expand=True, resample=Image.BICUBIC), X(ex), Y(0))
    side = text_rgba("ORBITERS  BASKETBALL", "Graduate-Regular.ttf", 300, white, stroke=12, stroke_fill=black, spacing=24)
    paste_c(paint, fit(side, h=0.82 * P), X(0), Y(-(HALF_W + FLOOR_HY) / 2 - 0.05))
    far = text_rgba("HOME  OF  THE  ORBITERS", "Graduate-Regular.ttf", 300, white, stroke=10, stroke_fill=black, spacing=20)
    paste_c(paint, fit(far, h=0.55 * P), X(0), Y(HALF_W + 0.62))
    for sx in (-1, 1):
        mark = draw_logo(int(1.9 * P))
        paste_c(paint, mark, X(sx * 11.6), Y(-(HALF_W + FLOOR_HY) / 2 - 0.05))

    paint = paint.resize((W, H), Image.LANCZOS)
    stain = np.asarray(stain_mask.resize((W, H), Image.LANCZOS), dtype=np.float32) / 255

    col, lum = wood(W, H, ppm)
    # two-tone stain: slightly deeper outside the arcs
    tint = np.array([0.90, 0.84, 0.74], dtype=np.float32)
    k = (1 - stain)[..., None]
    col = col * (1 - k) + col * tint[None, None, :] * k
    pa = np.asarray(paint, dtype=np.float32) / 255
    a = pa[..., 3:4]
    paint_rgb = pa[..., :3] * (0.90 + 0.10 * (lum / lum.mean()))[..., None]   # grain shows through paint
    out = col * (1 - a) + paint_rgb * a
    img = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8))
    return lib.save_pil(img, "court.jpg", quality=90)


# ------------------------------------------------------------- materials ---
def brick_texture():
    S = 512
    rng = np.random.default_rng(5)
    img = np.zeros((S, S, 3), dtype=np.float32)
    mortar = np.array(lib.hex_rgb("#191a1d"))
    rows, cols = 16, 6
    bh, bw = S / rows, S / cols
    img[:] = mortar
    for r in range(rows):
        off = (bw / 2) if r % 2 else 0
        for c in range(-1, cols + 1):
            tone = rng.normal(0, 0.05)
            base = np.array(lib.hex_rgb("#31343c")) * (1 + tone) + np.array([0.0, 0.004, 0.02]) * rng.random()
            x0, x1 = int(c * bw + off + 2), int((c + 1) * bw + off - 2)
            y0, y1 = int(r * bh + 2), int((r + 1) * bh - 2)
            for xa, xb in ((x0, x1), (x0 - S, x1 - S), (x0 + S, x1 + S)):
                xa, xb = max(xa, 0), min(xb, S)
                if xb > xa:
                    img[y0:y1, xa:xb] = base
    noise = rng.random((S, S, 1)).astype(np.float32)
    img *= 0.9 + 0.2 * noise
    return lib.save_pil(Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)), "brick.jpg", quality=88)


def window_texture():
    """One window pane tile (emissive dusk sky behind steel mullions)."""
    S = 256
    img = Image.new("RGB", (S, S), c255("#9fc3ee"))
    px = np.asarray(img, dtype=np.float32) / 255
    yy = np.linspace(0, 1, S)[:, None, None]
    top = np.array(lib.hex_rgb("#b9d4f5"))
    bot = np.array(lib.hex_rgb("#7ea9e0"))
    px = top * (1 - yy) + bot * yy + 0 * px
    img = Image.fromarray((px * 255).astype(np.uint8))
    d = ImageDraw.Draw(img)
    t = 10
    d.rectangle([0, 0, S, t], fill=c255("#0b0c0f"))
    d.rectangle([0, S - t, S, S], fill=c255("#0b0c0f"))
    d.rectangle([0, 0, t, S], fill=c255("#0b0c0f"))
    d.rectangle([S - t, 0, S, S], fill=c255("#0b0c0f"))
    return lib.save_pil(img, "window.jpg", quality=88)


def signs_texture():
    """Atlas of four horizontal sign strips (each tiles in U)."""
    W, SH = 2048, 128
    img = Image.new("RGBA", (W, SH * 4), c255(BLACK, 255))
    d = ImageDraw.Draw(img)
    blue, black, white = c255(BLUE), c255(BLACK), c255(WHITE)

    def strip(i, bg, items, edge=None):
        y0 = i * SH
        d.rectangle([0, y0, W, y0 + SH], fill=bg)
        if edge:
            d.rectangle([0, y0, W, y0 + 7], fill=edge)
            d.rectangle([0, y0 + SH - 7, W, y0 + SH], fill=edge)
        n = len(items)
        for k, it in enumerate(items):
            cx = (k + 0.5) * W / n
            if it == "logo":
                paste_c(img, draw_logo(int(SH * 1.05)), cx, y0 + SH / 2)
            else:
                txt, fname, col, st = it
                t = text_rgba(txt, fname, 160, col, stroke=st, stroke_fill=black if st else None, spacing=8)
                t = fit(t, h=SH * 0.50)
                if t.width > W / n * 0.92:
                    t = fit(t, w=W / n * 0.92)
                paste_c(img, t, cx, y0 + SH / 2)

    G = "Graduate-Regular.ttf"
    # 0: padded wall in front of the lower bowl
    strip(0, blue, [("ORLANDO", G, white, 0), "logo", ("ORBITERS", G, white, 0), "logo"], edge=black)
    # 1: upper deck fascia ribbon (emissive)
    strip(1, black, [("LAUNCHPAD ARENA", G, c255(BLUE_LIGHT), 0), "logo", ("GO ORBITERS", G, white, 0), "logo"], edge=blue)
    # 2: scorer's table LED (emissive)
    strip(2, blue, ["logo", ("ORLANDO ORBITERS", G, white, 0), "logo", ("ORLANDO ORBITERS", G, white, 0)], edge=white)
    # 3: end wall band
    strip(3, blue, [("HOME OF THE ORLANDO ORBITERS", G, white, 0)], edge=white)
    return lib.save_pil(img.convert("RGB"), "signs.jpg", quality=90)


BANNERS = [
    ("CONFERENCE", "CHAMPIONS", "1974"), ("CONFERENCE", "CHAMPIONS", "1981"),
    ("NATIONAL", "SWEET 16", "1988"), ("NATIONAL", "ELITE EIGHT", "1993"),
    ("NATIONAL", "FINAL FOUR", "1996"), ("CONFERENCE", "CHAMPIONS", "2004"),
    ("TOURNAMENT", "CHAMPIONS", "2011"), ("CONFERENCE", "CHAMPIONS", "2019"),
    ("RETIRED", "23", ""), ("RETIRED", "11", ""), ("RETIRED", "34", ""), ("RETIRED", "5", ""),
    ("NATIONAL", "TOURNAMENT", "2015"), ("NATIONAL", "TOURNAMENT", "2022"),
    ("INVITATIONAL", "CHAMPIONS", "1967"), ("REGULAR SEASON", "CHAMPIONS", "2024"),
]


def banners_texture():
    cols, rows = 8, 2
    bw, bh = 256, 512
    img = Image.new("RGBA", (cols * bw, rows * bh), c255(BLACK, 255))
    G, A = "Graduate-Regular.ttf", "Anton-Regular.ttf"
    for i, (l1, l2, l3) in enumerate(BANNERS):
        c, r = i % cols, i // cols
        x0, y0 = c * bw, r * bh
        retired = l1 == "RETIRED"
        bg, fg = (c255(BLACK), c255(WHITE)) if (retired or i % 2) else (c255(BLUE), c255(WHITE))
        if retired:
            bg = c255(BLUE_DARK)
        d = ImageDraw.Draw(img)
        d.rectangle([x0, y0, x0 + bw, y0 + bh], fill=bg)
        d.rectangle([x0 + 8, y0 + 8, x0 + bw - 8, y0 + bh - 8], outline=fg, width=4)
        d.rectangle([x0 + 16, y0 + 16, x0 + bw - 16, y0 + bh - 16], outline=c255(BLUE_LIGHT) if bg != c255(BLUE) else c255(BLACK), width=3)
        cx = x0 + bw / 2
        paste_c(img, draw_logo(120), cx, y0 + 96)
        if retired:
            paste_c(img, fit(text_rgba(l2, A, 300, fg, stroke=10, stroke_fill=c255(BLACK)), h=190), cx, y0 + 290)
            paste_c(img, fit(text_rgba("ORBITERS", G, 120, fg), w=bw * 0.72), cx, y0 + 440)
        else:
            t1 = text_rgba(l1, G, 120, fg)
            paste_c(img, fit(t1, w=min(bw * 0.78, t1.width * 34 / t1.height)), cx, y0 + 200)
            t2 = text_rgba(l2, G, 120, fg)
            paste_c(img, fit(t2, w=min(bw * 0.78, t2.width * 34 / t2.height)), cx, y0 + 250)
            paste_c(img, fit(text_rgba(l3, A, 300, fg), h=120), cx, y0 + 380)
    return lib.save_pil(img.convert("RGB"), "banners.jpg", quality=90)


def scoreboard_texture():
    W, H = 1024, 640
    img = Image.new("RGBA", (W, H), c255("#07080b", 255))
    d = ImageDraw.Draw(img)
    G, A = "Graduate-Regular.ttf", "Anton-Regular.ttf"
    d.rectangle([0, 0, W, 130], fill=c255(BLUE))
    paste_c(img, fit(text_rgba("ORLANDO ORBITERS", G, 200, c255(WHITE)), h=62), W / 2, 66)
    paste_c(img, draw_logo(118), 70, 66)
    paste_c(img, draw_logo(118), W - 70, 66)
    amber, red = (255, 176, 40), (255, 60, 50)
    paste_c(img, fit(text_rgba("20:00", A, 300, amber), h=170), W / 2, 250)
    paste_c(img, fit(text_rgba("ORBITERS", G, 160, c255(WHITE)), h=44), 190, 390)
    paste_c(img, fit(text_rgba("GUEST", G, 160, c255(WHITE)), h=44), W - 190, 390)
    paste_c(img, fit(text_rgba("0", A, 300, red), h=170), 190, 520)
    paste_c(img, fit(text_rgba("0", A, 300, red), h=170), W - 190, 520)
    paste_c(img, fit(text_rgba("PERIOD", G, 160, c255(WHITE)), h=30), W / 2, 420)
    paste_c(img, fit(text_rgba("1", A, 300, amber), h=110), W / 2, 520)
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W - 1, H - 1], outline=c255(BLUE_LIGHT), width=8)
    return lib.save_pil(img.convert("RGB"), "scoreboard.jpg", quality=90)


def backboard_texture():
    """Glass backboard: white border + shooter's square, faint glass elsewhere."""
    W, H = 512, 300
    img = Image.new("RGBA", (W, H), (200, 225, 240, 34))
    d = ImageDraw.Draw(img)
    ppm = W / 1.8288
    t = int(0.051 * ppm)
    d.rectangle([0, 0, W - 1, H - 1], outline=(250, 250, 250, 245), width=t)
    sw, sh = 0.61 * ppm, 0.457 * ppm
    bottom = H - 0.152 * ppm + t / 2      # square's bottom edge sits at rim height
    d.rectangle([W / 2 - sw / 2, bottom - sh, W / 2 + sw / 2, bottom], outline=(250, 250, 250, 245), width=t)
    return lib.save_pil(img, "backboard.png")


def net_texture():
    S = 256
    img = Image.new("RGBA", (S, S), (255, 255, 255, 0))
    d = ImageDraw.Draw(img)
    n = 12
    for i in range(-n, n * 2):
        x0 = i * S / n
        d.line([x0, 0, x0 + S / 2, S], fill=(245, 245, 245, 255), width=5)
        d.line([x0 + S / 2, 0, x0, S], fill=(245, 245, 245, 255), width=5)
    d.rectangle([0, 0, S, 8], fill=(245, 245, 245, 255))
    return lib.save_pil(img, "net.png")


def flag_texture():
    W, H = 512, 270
    img = Image.new("RGB", (W, H), (255, 255, 255))
    d = ImageDraw.Draw(img)
    for i in range(13):
        if i % 2 == 0:
            d.rectangle([0, i * H / 13, W, (i + 1) * H / 13], fill=(178, 34, 52))
    cw, ch = W * 0.4, H * 7 / 13
    d.rectangle([0, 0, cw, ch], fill=(60, 59, 110))
    for r in range(9):
        n = 6 if r % 2 == 0 else 5
        for c in range(n):
            x = (c + (0.5 if r % 2 == 0 else 1.0)) * cw / 6
            y = (r + 0.7) * ch / 9.6
            d.ellipse([x - 4, y - 4, x + 4, y + 4], fill=(255, 255, 255))
    return lib.save_pil(img, "flag.jpg", quality=90)


def shotclock_texture():
    W, H = 256, 192
    img = Image.new("RGBA", (W, H), c255("#07080b", 255))
    A = "Anton-Regular.ttf"
    paste_c(img, fit(text_rgba("30", A, 300, (255, 60, 50)), h=112), W / 2, 74)
    paste_c(img, fit(text_rgba("20:00", A, 300, (255, 176, 40)), h=44), W / 2, 160)
    return lib.save_pil(img.convert("RGB"), "shotclock.jpg", quality=90)
