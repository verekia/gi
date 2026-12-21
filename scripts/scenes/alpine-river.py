"""Build the Alpine river mesh and packed material arrays. See README.md for source maps."""

import gzip
import io
import math
import random
import struct
import sys
from math import cos, pi, sin, sqrt
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, map_coordinates

source = Path(sys.argv[1])
out = Path(__file__).resolve().parents[2] / "public/scenes/alpine-river-v1.rcz"
rng = np.random.default_rng(43)
random.seed(43)
rand, choose = random.uniform, random.choice
size = 512
maps, colors = [], []
vertices, indices = bytearray(), bytearray()


def material(base, normal=None, rough=210):
    pixels = np.array(base.convert("RGBA"))
    valid = pixels[:, :, 3] > 100
    # Extend edge colours under transparent texels for the mip chain.
    if not valid.all():
        yy, xx = distance_transform_edt(~valid, return_distances=False, return_indices=True)
        pixels[:, :, :3] = pixels[yy, xx, :3]
    colors.append([*((pixels[valid, :3] / 255) ** 2.2).mean(axis=0), valid.mean()])
    detail = np.full_like(pixels, [128, 128, 0, rough])
    if normal is not None:
        detail[:, :, :2] = normal
    for data in (pixels, detail):
        buf = io.BytesIO()
        Image.fromarray(data).save(buf, "WEBP", quality=87, exact=True)
        maps.append(buf.getvalue())
    return len(colors) - 1


def scanned(name, tint, strength=0.76):
    def read(key):
        return np.asarray(Image.open(source / f"{name}_{key}.jpg").resize((size, size)), dtype=float)

    base = (read("diff") * tint).clip(0, 255).astype("uint8")
    xy = (read("nor_gl")[:, :, :2] - 128) * [strength, -strength] + 128
    return material(Image.fromarray(base), xy.clip(0, 255))


rock = scanned("rock_boulder_dry", [0.66, 0.72, 0.81])
slate = scanned("rock_boulder_dry", [0.43, 0.49, 0.55])
snow = scanned("rock_boulder_dry", [1.3, 1.46, 1.63], 0.32)
trail = scanned("forest_ground_04", [1.29, 1.21, 1.09])
grass = scanned("grass_path_2", [0.53, 0.73, 0.34])
gravel = scanned("grass_path_2", [0.82, 0.83, 0.86])
bark = scanned("bark_willow_02", [0.85, 0.82, 0.76])
water = material(Image.new("RGB", (size, size), (10, 66, 66)), rough=142)


def tint(c, k):
    return tuple(min(255, round(v * k)) for v in c)


def foliage(kind, color):
    """Branch sprays have a single attachment point at the bottom centre."""
    image = Image.new("RGBA", (size, size))
    pen = ImageDraw.Draw(image)

    def leaf(x, y, a, length, width, c):
        dx, dy = cos(a), sin(a)

        def point(u, v):
            return (x + dx * u * length - dy * v * width, y + dy * u * length + dx * v * width)

        pen.polygon(
            [
                point(0, 0),
                point(0.22, -0.8),
                point(0.48, -1),
                point(0.78, -0.55),
                point(1, 0),
                point(0.7, 0.67),
                point(0.35, 1),
                point(0.12, 0.6),
            ],
            c,
        )
        pen.polygon([point(0, 0), point(0.45, -0.8), point(1, 0)], tint(c, 1.2))
        pen.line([point(0, 0), point(0.83, 0)], tint(c, 1.35))

    if kind in ("spray", "pine", "fern"):
        pine = kind == "pine"
        fern = kind == "fern"
        count = 29 if fern else 21 if pine else 14
        for j in range(count):
            f = j / count
            x, y = 256 + 14 * sin(f * 5), 508 - f * 447
            pen.line(
                (x, y, 256 + 14 * sin((f + 1 / count) * 5), y - 448 / count),
                (98, 81, 45),
                max(2, int(11 * (1 - f))),
            )
            a = -pi / 2 + (-1) ** j * (1.32 - 0.63 * f + rand(-0.23, 0.23))
            span = rand(145, 231) * (1 - f**2) + 29
            ex, ey = x + span * cos(a), y + span * sin(a)
            pen.line((x, y, ex, ey), (86, 81, 44), 4)
            for k in range(int(span / (5 if pine else 7 if fern else 14))):
                s = rand(0, 1) if not fern else k * 7 / span
                b = a + (-1) ** k * rand(0.43, 1.37)
                c = tint(color, (0.65 + 0.42 * s + 0.23 * f) * rand(0.64, 1.22))
                length = rand(23, 52) * (1 - 0.25 * f)
                if fern:
                    length = 23 * (1 - 0.6 * s) * (1 - 0.42 * f)
                leaf(
                    x + s * (ex - x),
                    y + s * (ey - y),
                    b,
                    length,
                    2.4 if pine else 4 if fern else length * 0.31,
                    c,
                )
    elif kind == "fir":
        pen.line((256, 507, 256, 26), (76, 57, 43), 11)
        for j in range(134):
            f = j / 134
            y = 465 - 454 * f
            span = (-1) ** j * rand(80, 233) * (1 - f) ** 0.93
            rise = rand(-7, 46) - 27 * f
            c = tint(color, rand(0.55, 1.35) * (0.74 + 0.42 * f))
            pen.line((256, y, 256 + span, y + rise), c, 6)
            for k in range(33):
                s = k / 33
                x = 256 + span * s
                h = y + rise * s + 10 * sin(s * pi)
                pen.line(
                    (x, h, x + span * 0.08, h + rand(-14, 24) * (1 - s * 0.52)), tint(c, rand(0.67, 1.29)), 5
                )
    else:
        for j in range(130 if kind == "grass" else 34):
            x = rand(50, 462)
            dx = rand(-86, 96) + (x - 256) * 0.31
            height = rand(100, 465) * (1 - abs(x - 256) * 0.001)
            width = rand(2, 8)
            c = tint(color, rand(0.59, 1.32))
            for k in range(14):
                s = k / 14
                pen.line(
                    (
                        x + dx * s * s,
                        510 - height * s,
                        x + dx * (s + 1 / 14) ** 2,
                        510 - height * (s + 1 / 14),
                    ),
                    tint(c, 0.42 + 0.76 * sqrt(s)),
                    max(1, int(width * (1 - s) * 2)),
                )
            if kind == "flowers":
                x += dx
                y = 510 - height
                for a in np.arange(0, 6.25, 0.785):
                    leaf(x, y, a, 16, 5, (246, 236, 202))
                pen.ellipse((x - 6, y - 6, x + 6, y + 6), (245, 164, 32))
            elif j % 8 == 0:
                pen.line((x + dx, 510 - height, x + 1.32 * dx, 466 - height), (186, 165, 88), 4)
    return material(image)


sprays = [foliage("spray", c) for c in [(82, 125, 35), (119, 148, 38), (54, 103, 34)]]
pines = [foliage("pine", c) for c in [(54, 93, 55), (68, 111, 53)]]
firs = [foliage("fir", c) for c in [(46, 78, 56), (62, 98, 62)]]
tufts = [foliage("grass", c) for c in [(101, 130, 47), (135, 143, 60), (72, 110, 42)]]
fern = foliage("fern", (58, 106, 34))
flowers = foliage("flowers", (88, 127, 47))
leaves = {*sprays, *pines, *firs, *tufts, fern, flowers}


def unit(v):
    length = math.hypot(*v)
    return tuple(x / length for x in v)


def add(p, d, k=1):
    return tuple(a + b * k for a, b in zip(p, d))


def cross(p, q):
    x, y, z = p
    a, b, c = q
    return y * c - z * b, z * a - x * c, x * b - y * a


# Author in metres, with positive Z upstream. Convert into the lab's 32-unit cube.
def vertex(p, m, n, uv, tangent=(0, 0, 0), sign=0):
    x, y, z = p
    pos = [max(0, min(65535, round(d * 65535 / 32))) for d in (16 + x * 0.25, 4 + y * 0.25, 27 - z * 0.25)]
    kind = 1 if m in leaves else -1 if m == water else 0
    directions = [round(127 * d) for d in (*n[:2], -n[2], kind, *tangent[:2], -tangent[2], sign)]
    vertices.extend(struct.pack("<4H8b2f", *pos, m, *directions, *uv))
    return len(vertices) // 24 - 1


def quad(a, b, c, d):
    indices.extend(struct.pack("<6I", a, b, c, a, c, d))


def card(p, tip, axis, width, m, normal):
    n = unit(normal)
    a = vertex(add(p, axis, -width * 0.5), m, n, (0.001, 0.999))
    vertex(add(p, axis, width * 0.5), m, n, (0.999, 0.999))
    vertex(add(tip, axis, width * 0.5), m, n, (0.999, 0.001))
    vertex(add(tip, axis, -width * 0.5), m, n, (0.001, 0.001))
    quad(a, a + 1, a + 2, a + 3)


def bend(z):
    return (
        6.25
        + 1.3 * np.sin(z * 0.14)
        - 1.53 * np.sin(z * 0.332 - 0.85)
        + 1.2 * np.sin(z * 0.067 - 1.7)
        + 10 * smooth((z - 31) / 14)
        - 9 * smooth((z - 49) / 12)
    )


def radius(z):
    return 4.7 + 0.81 * np.sin(0.37 * z + 2) + 0.49 * np.cos(z * 0.52) - 1.3 * smooth((z - 40) / 17)


def path(z):
    return np.minimum(
        -1.82 + 1.18 * np.sin(0.507 * z + 0.67) - 0.91 * np.sin(0.239 * z), bend(z) - radius(z) - 3.55
    )


def smooth(x):
    t = np.clip(x, 0, 1)
    return t * t * (3 - 2 * t)


# Nonuniform sampling keeps the small-scale relief close to the trail.
xs = np.r_[np.linspace(-62, -10, 94, endpoint=False), np.arange(-10, 16, 0.14), np.linspace(16, 62, 90)]
zs = np.r_[np.linspace(-18, -2, 23, endpoint=False), np.arange(-2, 21, 0.15), np.linspace(21, 106, 226)]
x, z = np.meshgrid(xs, zs)


def noise(x, z, period):
    field = rng.normal(size=(256, 256))
    return map_coordinates(field, [z / period, x / period], order=3, mode="grid-wrap")


def terrain():
    global heights
    bank = abs(x - bend(z)) - radius(z) + noise(x, z, 1.6) * 0.33 + noise(x, z, 0.41) * 0.12
    road = abs(x - path(z))
    rough = 0.35 * noise(x, z, 3.4) + 0.12 * noise(x, z, 0.93) + 0.045 * noise(x, z, 0.25)
    meadow = 1.23 + 0.39 * np.sin(0.42 * z) + 0.36 * np.cos(0.46 * x + 0.14 * z) + rough
    meadow += smooth((bank - 8) / 23) * (2.6 + 1.6 * noise(x, z, 12) + 0.83 * noise(x, z, 5))
    meadow = np.maximum(0.63, meadow)
    trail_height = 1.38 + 0.29 * np.sin(z * 0.37) + 0.13 * np.cos(z * 0.8) + 0.018 * noise(x, z, 0.19)
    meadow += (trail_height - meadow) * smooth((2.4 - road) / 1.55) * smooth((46 - z) / 12)
    y = np.maximum(-0.85, np.minimum(-0.85 + 0.66 * (bank + 1.3), meadow)) + 0.035 * noise(x, z, 0.22)
    # Displace overlapping ridgelines at progressively finer frequencies.
    wx = x + 1.4 * noise(x, z, 8)
    wz = z + 1.25 * noise(x, z, 9)
    hills = np.maximum((abs(wx) - 22) * 0.48, (wz - 46) * 0.24)
    peaks = np.maximum.reduce(
        [
            h - np.hypot(wx - u, (wz - v) * 0.89) * slope
            for u, v, h, slope in [
                (-50, 63, 25, 0.68),
                (-29, 91, 26, 0.64),
                (-6, 99, 26, 0.84),
                (7, 98, 31, 0.82),
                (24, 87, 22, 0.72),
                (49, 73, 27, 0.75),
                (60, 27, 24, 0.65),
                (-57, 24, 22, 0.68),
            ]
        ]
    )
    ridges = np.maximum(hills, peaks)
    detail = sum((0.54 - abs(noise(wx, wz * 0.84, f))) * f**0.72 for f in (7, 3.4, 1.5, 0.73))
    heights = np.maximum(y, np.where(ridges < 0, ridges - 1.4, ridges + detail * 0.49 * smooth(ridges / 9)))
    # Cut a narrower stream into the foothills above the last bend.
    channel = smooth((z - 37) / 8) * smooth((70 - z) / 9) * smooth((1.5 - bank) / 4)
    heights += channel * (np.minimum(heights, y) - heights)
    dz, dx = np.gradient(heights, zs, xs)
    slope = np.hypot(dx, dz)
    layers = np.where((bank < 0.94) & (heights < 1.1), gravel, grass)
    layers[(road < 1.01 + 0.12 * noise(x, z, 0.63) + 0.06 * noise(x, z, 0.17)) & (bank > 1) & (z < 52)] = (
        trail
    )
    layers[(heights > 6.1) | (slope > 1.15)] = rock
    layers[(heights > 7) & (slope > 1.17)] = slate
    layers[heights > 13.6 + slope * 6.5 + noise(x, z, 2) * 1.5] = snow
    # Share vertices except along material boundaries.
    cache = {}

    def at(i, j, m):
        key = (i, j, m)
        if key not in cache:
            h = heights[j, i]
            scale = 7 if h > 6 else 2.9
            normal = unit((-dx[j, i], 1, -dz[j, i]))
            cache[key] = vertex(
                (xs[i], h, zs[j]), m, normal, (xs[i] / scale, (zs[j] - 0.37 * h) / scale), (1, 0, 0), 1
            )
        return cache[key]

    for j in range(len(zs) - 1):
        for i in range(len(xs) - 1):
            m = layers[j, i]
            quad(at(i, j, m), at(i + 1, j, m), at(i + 1, j + 1, m), at(i, j + 1, m))
    for t in np.arange(-18, 71, 0.5):

        def edge(s, k):
            return vertex((bend(s) + k * (radius(s) + 1.3), 0, s), water, (0, 1, 0), (k, s))

        quad(edge(t, -1), edge(t, 1), edge(t + 0.5, 1), edge(t + 0.5, -1))


def ground(x, z):
    i, j = np.searchsorted(xs, x) - 1, np.searchsorted(zs, z) - 1
    u = (x - xs[i]) / (xs[i + 1] - xs[i])
    v = (z - zs[j]) / (zs[j + 1] - zs[j])
    h = heights
    return (1 - v) * ((1 - u) * h[j, i] + u * h[j, i + 1]) + v * ((1 - u) * h[j + 1, i] + u * h[j + 1, i + 1])


terrain()


def trunk(p, q, r, s, sides=7):
    direction = unit(add(q, p, -1))
    a = unit(cross(direction, (0, 0, 1)))
    b = cross(direction, a)
    length = math.dist(p, q)
    for i in range(sides + 1):
        theta = i * 2 * pi / sides
        n = add(tuple(k * cos(theta) for k in a), b, sin(theta))
        t = cross(direction, n)
        u = i / sides * max(1, round(4 * r))
        k = vertex(add(p, n, r), bark, n, (u, 0), t, 1)
        vertex(add(q, n, s), bark, n, (u, length * 0.59), t, 1)
        if i:
            quad(k - 2, k, k + 1, k - 1)


def broadleaf(p, h):
    # A flared root, leaning bole, then progressively finer forks.
    x, y, z = p
    lean = rand(-0.085, 0.085)
    r = h * 0.033
    base = (x, y - 0.73, z)
    collar = (x, y + 0.48, z)
    trunk(base, collar, r * 1.41, r, 12)
    for i in range(8):
        a = i * 2.4
        trunk(
            collar,
            (x + cos(a) * r * (3 + cos(i)), y - 0.26, z + sin(a) * r * (3 + cos(i))),
            r * 0.31,
            r * 0.035,
        )
    crotch = add(p, (lean, 0.286, 0.03), h)
    elbow = add(p, (lean * 0.33, 0.17, -0.007), h)
    trunk(collar, elbow, r, r * 0.82, 12)
    trunk(elbow, crotch, r * 0.82, r * 0.74, 12)
    leader = add(crotch, (-0.074, 0.24, 0.042), h)
    trunk(crotch, leader, r * 0.73, r * 0.23, 10)

    def fork(start, angle, reach, radius, order):
        upwards = rand(0.15, 1.49)
        end = add(start, (cos(angle), upwards, sin(angle)), reach)
        mid = add(start, (cos(angle + 0.23), upwards * 0.73, sin(angle + 0.23)), reach * 0.55)
        trunk(start, mid, radius, radius * 0.71, 5)
        trunk(mid, end, radius * 0.71, radius * 0.43, 5)
        if order:
            for k in [-1, 0, 1]:
                fork(
                    end if not k else mid,
                    angle + k * rand(0.56, 1.34),
                    reach * rand(0.47, 0.78),
                    radius * 0.46,
                    order - 1,
                )
        else:
            for j in range(9):
                a = angle + j * 2.4
                q = end if j % 2 else mid
                length = h * rand(0.074, 0.133)
                tip = add(q, (cos(a), rand(-0.88, 1.16), sin(a)), length)
                card(
                    q,
                    tip,
                    unit((-sin(a), rand(-0.85, 0.85), cos(a))),
                    length * 1.12,
                    choose(sprays),
                    (cos(a) * 0.42, 1, sin(a) * 0.42),
                )

    for i in range(9):
        junction = add(crotch, add(leader, crotch, -1), i / 9)
        fork(junction, i * 2.4, h * rand(0.16, 0.28) * (1 - i * 0.034), r * (0.49 - i * 0.029), 2)


def conifer(p, h, distant):
    spread = rand(0.18, 0.28) * h
    if distant:
        m = choose(firs)
        a = rand(0, pi)
        for angle in (a, a + pi / 2):
            card(p, add(p, (0, h, 0)), (cos(angle), 0, sin(angle)), spread * 2.36, m, (0, 1, -0.35))
        return
    crown = add(p, (rand(-0.04, 0.04), 1, rand(-0.04, 0.04)), h)
    base = add(p, (0, -0.54, 0))
    trunk(base, crown, 0.021 * h, 0.009)
    skirt = rand(0.08, 0.32)
    m = choose(pines)
    for j in range(104):
        f = skirt + (1 - skirt) * j / 104
        a = j * 2.4 + rand(-0.3, 0.3)
        p0 = add(base, add(crown, base, -1), f)
        reach = spread * (1 - f) ** 0.8 * rand(0.79, 1.31)
        tilt = rand(-0.39, 0.12) + 0.21 * f
        d = (cos(a), tilt, sin(a))
        tip = add(p0, d, reach)
        card(
            p0,
            tip,
            unit((-sin(a), rand(-0.63, 0.63), cos(a))),
            reach * 1.19 + 0.14,
            m,
            (cos(a) * 0.41, 1, sin(a) * 0.41),
        )
        card(
            p0,
            add(tip, (0, 0.28 * reach, 0)),
            (0, 1, 0),
            reach * 0.38 + 0.1,
            m,
            (cos(a) * 0.63, 1, sin(a) * 0.63),
        )
    card(add(crown, (0, -0.11 * h, 0)), add(crown, (0, 0.028 * h, 0)), (1, 0, 0), h * 0.055, m, (0, 1, -0.3))


def trees():
    places = []

    def plant(x, z, h, deciduous=False):
        y = ground(x, z)
        if y < 0.46 or y > 12.5:
            return
        p = (x, y, z)
        if deciduous:
            broadleaf(p, h)
        else:
            conifer(p, h, math.hypot(x, z) > 38)
        places.append((x, z))

    for x, z, h in [(-4.7, 7, 10.6), (-13, 19.7, 9.8), (17, 12, 9.2), (-7, 28, 9.7), (16.2, 26, 7.1)]:
        plant(x, z, h, True)
    for i in range(3600):
        x, z = rand(-54, 54), rand(-15, 77)
        d = math.hypot(x, z)
        if d < 18 or (z < 54 and abs(x - bend(z)) < radius(z) + rand(9, 19)):
            continue
        if z < 45 + 4 * cos(0.42 * x) and -16 < x < 22:
            continue
        if any((x - u) ** 2 + (z - v) ** 2 < (3.6 if d < 39 else 1.87) ** 2 for u, v in places):
            continue
        h = rand(4.2, 11.9) * max(0.36, 1.24 - d / 95)
        plant(x, z, h, d < 33 and random.random() < 0.079)


def boulder(x, y, z, r):
    w, d = r * rand(0.75, 1.51), r * rand(0.72, 1.22)
    h = rand(0.51, 1.05) * r
    m = choose([slate, slate, rock]) if r > 0.15 else choose([rock, gravel, slate])
    a0 = rand(0, pi)
    sides = 9 if r > 0.25 else 5
    rings = (
        [(-0.75, 0.74), (-0.06, 1), (0.67, 0.78), (0.95, 0.41)]
        if r > 0.25
        else [(-0.73, 0.87), (0.52, 0.89), (0.93, 0.2)]
    )
    start = len(vertices) // 24
    tilt = rand(-0.57, 0.47)
    for j, (level, rad) in enumerate(rings):
        row = []
        for i in range(sides + 1):
            a = a0 + i * 2 * pi / sides + 0.25 * j
            if i < sides:
                u, v = cos(a) * rad * rand(0.83, 1.19), sin(a) * rad * rand(0.88, 1.17)
                pos = (x + u * w, y + (level + tilt * u + rand(-0.14, 0.14)) * h, z + v * d)
                n = unit(((u - tilt * level) / w, level / h, v / d))
                # Unwrap from the crown down to the buried base. Each
                # successive ring occupies a distinct band of the texture.
                angle = math.atan2(rad, level)
                uv = (0.73 * w * angle * cos(a), 0.73 * d * angle * sin(a))
                row.append((pos, n, uv))
            else:
                pos, n, uv = row[0]
            k = vertex(pos, m, n, uv, (1, 0, 0), 1)
            if j and i:
                quad(k - sides - 2, k - sides - 1, k, k - 1)
    for ring in [start, k - sides]:
        for i in range(2, sides):
            indices.extend(struct.pack("<3I", ring, ring + i - 1, ring + i))


def stones():
    for n in range(1150):
        z = rand(-13, 54)
        x = bend(z) + choose([-1, 1]) * (radius(z) + rand(-1.57, 1.4))
        r = 0.053 + random.random() ** 4 * 0.86
        y = ground(x, z)
        if y > -0.45 or r > 0.61:
            boulder(x, max(y, -r * 0.32), z, r)
    for n in range(70):
        x, z = choose([(6, 11), (4, 16), (7, 9), (5, 21), (3, 27)])
        x += rand(-1.35, 1.35)
        z += rand(-0.64, 0.64)
        r = rand(0.11, 0.67)
        boulder(x, -r * rand(0.42, 0.94), z, r)
    for n in range(260):
        x, z = rand(-22, 24), rand(-10, 37)
        y = ground(x, z)
        if y > 0.6 and abs(x - path(z)) > 2.6:
            boulder(x, y - 0.08, z, rand(0.14, 1) ** 2 * 1.36)
    for n in range(860):
        z = rand(1, 21)
        offset = rand(-1.12, 1.12)
        x = path(z) + offset
        boulder(x, ground(x, z) - 0.014, z, rand(0.02, 0.071) * (1.4 if abs(offset) > 0.76 else 0.72))


def undergrowth():
    for i in range(43800):
        x, z = (rand(-9, 9), rand(1, 19)) if i < 12500 else (rand(-27, 33), rand(-11, 55))
        y = ground(x, z)
        edge = abs(x - path(z))
        if y < 0.14 or edge < rand(0.86, 1.24):
            continue
        h = rand(0.19, 0.58) * min(1, edge * 0.77) * (0.81 + 0.24 * sin(3 * x + z) + 0.23 * sin(2.2 * z))
        a = rand(0, pi)
        p = (x, y - 0.07, z)
        m = choose(tufts)
        if sin(x * 2 + z) * cos(3 * z) > 0.48 and random.random() < 0.21:
            m = flowers
            h *= 1.31
        for b in [a, a + pi / 2]:
            card(p, add(p, (0.04, h, 0)), (cos(b), 0, sin(b)), h * 1.52, m, (0.18 * cos(b), 1, -0.28))
    for i in range(710):
        x, z = rand(-14, 16), rand(-3, 25)
        y = ground(x, z)
        if y < 0.18 or abs(x - path(z)) < 1.64:
            continue
        m = fern if random.random() < 0.7 else choose(sprays)
        h = rand(0.31, 0.74) if m == fern else rand(0.31, 1.03)
        p = (x, y - 0.07, z)
        for j in range(11):
            a = 2.4 * j
            tip = add(p, (cos(a), rand(0.16, 1.4), sin(a)), rand(0.48, 1) * h)
            card(p, tip, (-sin(a), 0, cos(a)), h * 0.86, m, (cos(a) * 0.23, 1, -0.27))


trees()
random.seed(231)
stones()
random.seed(642)
undergrowth()
print(len(vertices) // 24, "vertices", len(indices) // 12, "triangles", len(colors), "materials")
tmp = out.with_suffix(".tmp")
with gzip.GzipFile(tmp, "wb", compresslevel=6, mtime=0) as f:
    f.write(struct.pack("<4s4I", b"RCI1", len(vertices) // 24, len(indices) // 4, len(colors), size))
    f.write(np.asarray(colors, "<f").tobytes())
    f.write(vertices)
    f.write(indices)
    for data in maps:
        f.write(struct.pack("<I", len(data)))
        f.write(data)

tmp.replace(out)
