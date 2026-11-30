"""Small geometry helpers (no third-party deps)."""
import math

R_EARTH = 6371008.8
LAT0 = 41.42  # corridor centre, used for the local metric projection


def haversine(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R_EARTH * math.asin(math.sqrt(a))


def to_xy(lat, lon):
    """Equirectangular projection around LAT0 -> metres. Error < 0.1 % over 80 km."""
    x = math.radians(lon) * R_EARTH * math.cos(math.radians(LAT0))
    y = math.radians(lat) * R_EARTH
    return x, y


def to_latlon(x, y):
    lat = math.degrees(y / R_EARTH)
    lon = math.degrees(x / (R_EARTH * math.cos(math.radians(LAT0))))
    return lat, lon


def resample(xy, step):
    """Resample a polyline (list of (x, y)) at a fixed step. Returns (points, chainage)."""
    out, ch = [xy[0]], [0.0]
    carry = 0.0  # distance already walked since the last emitted point
    total = 0.0
    for (x1, y1), (x2, y2) in zip(xy, xy[1:]):
        seg = math.hypot(x2 - x1, y2 - y1)
        if seg == 0:
            continue
        pos = step - carry
        while pos <= seg + 1e-9:
            t = pos / seg
            out.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t))
            ch.append(total + pos)
            pos += step
        carry = seg - (pos - step)
        total += seg
    if total - ch[-1] > 1e-6:
        out.append(xy[-1])
        ch.append(total)
    return out, ch


def project_point(pts, ch, x, y):
    """Closest chainage on the resampled polyline to point (x, y). Returns (chainage, offset_m)."""
    best = (float("inf"), 0.0)
    for i in range(len(pts) - 1):
        (x1, y1), (x2, y2) = pts[i], pts[i + 1]
        dx, dy = x2 - x1, y2 - y1
        L2 = dx * dx + dy * dy
        t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / L2))
        px, py = x1 + dx * t, y1 + dy * t
        d = math.hypot(x - px, y - py)
        if d < best[0]:
            best = (d, ch[i] + (ch[i + 1] - ch[i]) * t)
    return best[1], best[0]


def moving_average(vals, half):
    n = len(vals)
    pref = [0.0]
    for v in vals:
        pref.append(pref[-1] + v)
    out = []
    for i in range(n):
        a, b = max(0, i - half), min(n, i + half + 1)
        out.append((pref[b] - pref[a]) / (b - a))
    return out


def sample_polyline(xy, dists):
    """Points of a polyline at the given distances along it (ascending). Beyond either end the first/last
    segment is extended, so a distance a few metres past the end still gets a sensible point."""
    pts = [xy[0]]
    for p in xy[1:]:
        if p != pts[-1]:
            pts.append(p)
    cum = [0.0]
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        cum.append(cum[-1] + math.hypot(x2 - x1, y2 - y1))
    out, j = [], 0
    for d in dists:
        while j < len(cum) - 2 and cum[j + 1] < d:
            j += 1
        (x1, y1), (x2, y2) = pts[j], pts[j + 1]
        t = (d - cum[j]) / (cum[j + 1] - cum[j])
        out.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t))
    return out
