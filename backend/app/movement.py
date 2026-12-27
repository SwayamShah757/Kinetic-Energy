"""The shared movement engine: signals and measurements that every sport module can use.

Rules that all code here follows:
- A measurement that the video cannot support is WITHHELD with a reason. It is never guessed.
- No measurement gets "high" confidence unless it only counts or times clear, repeated events, because nothing
  here has been validated against laboratory equipment.
"""
import numpy as np

from . import sportkit as sk

SIDES = ("left", "right")
LEVELS = ["low", "medium", "high"]


def lowest(*levels):
    return min(levels, key=LEVELS.index)


def fill(x, longest):
    """Bridge gaps of at most `longest` frames with a straight line. Longer gaps stay NaN."""
    x = np.array(x, float)
    bad = np.isnan(x)
    if bad.all() or not bad.any():
        return x
    idx = np.arange(len(x))
    line = np.interp(idx, idx[~bad], x[~bad])
    edges = np.flatnonzero(np.diff(np.concatenate([[0], bad.astype(int), [0]])))
    for a, b in zip(edges[::2], edges[1::2]):
        if a > 0 and b < len(x) and b - a <= longest:
            x[a:b] = line[a:b]
    return x


def keep_peaks(x, window):
    """Savitzky-Golay smoothing (a parabola through each window). A moving average would cut about 7% off the swing of a
    sprinter's leg at 30 fps. Where the window touches a gap or an end, the unsmoothed value stays."""
    if len(x) < window:
        return x
    half = window // 2
    k = np.arange(-half, half + 1)
    weights = np.linalg.pinv(np.stack([np.ones(window), k, k ** 2], 1))[0]
    out = np.full(len(x), np.nan)
    out[half:len(x) - half] = np.convolve(x, weights[::-1], "valid")
    return np.where(np.isnan(out), x, out)


def _unit(v):
    """Rows scaled to length 1. A row without a clear direction becomes NaN."""
    size = np.linalg.norm(v, axis=1, keepdims=True)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(size > 1e-3, v / size, np.nan)


def _hold(v):
    """Fill missing directions from the nearest known frame."""
    good = np.flatnonzero(~np.isnan(v).any(axis=1))
    if not len(good):
        return np.tile([0.0, 1.0], (len(v), 1))
    return v[good[np.round(np.interp(np.arange(len(v)), good, np.arange(len(good)))).astype(int)]]


def pct(x, q):
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    return float(np.percentile(x, q)) if len(x) else float("nan")


class Movement:
    """One athlete's pose with the signals that the measurements need, worked out once."""

    def __init__(self, raw, profile=None):
        self.raw, self.profile = raw, profile or {}
        self.pose = sk.Pose(raw)
        self.fps, self.n = self.pose.fps, len(self.pose)
        self.duration = self.n / self.fps
        self.gap = max(1, int(round(0.12 * self.fps)))
        # Below 24 fps, five frames are longer than a fifth of a second and would flatten a leg swing, so do not smooth.
        self.window = max(5, int(round(0.1 * self.fps)) | 1) if self.fps >= 24 else 1
        self.leg = sk.body_scale(self.pose) if self.pose.detected.any() else float("nan")
        self.forward, self.travels = self._forward()
        self.quality = self._quality()

    # ---------------------------------------------------------------- directions
    def _forward(self):
        """Per frame, the unit vector (x, z) on the floor that points forward, and whether the athlete really travels.
        It is worked out per frame because athletes run around bends and turn."""
        # numpy returns too many values when the window is longer than the clip, so keep it inside.
        wide = min(max(3, int(round(0.5 * self.fps)) | 1), self.n if self.n % 2 else self.n - 1)
        toes = sum((self.pose.joint(f"{s}_foot") - self.pose.joint(f"{s}_ankle"))[:, [0, 2]] for s in SIDES)
        toes = _unit(np.stack([sk.smooth(toes[:, k], wide) for k in range(2)], 1))
        self.path_speed, self.turned = np.full(self.n, np.nan), 0.0
        if not self.pose.world:
            return _hold(toes), False
        velocity = self._velocity()
        self.path_speed = np.linalg.norm(velocity, axis=1)
        # Slow drift (a treadmill, or depth error) must not count as travel, so this looks at speed and not at distance.
        if not pct(self.path_speed, 90) > 0.8:
            return _hold(toes), False
        moving = self.path_speed > 0.5
        way = _unit(np.where(moving[:, None], velocity, np.nan))
        agree = np.sum(way * toes, axis=1)
        if pct(agree, 50) < 0:                  # moving backward: "forward" is still where the feet point
            way = -way
        way = np.where(np.isnan(way), toes, way)
        heading = _hold(way)
        turn = np.unwrap(np.arctan2(heading[moving][:, 0], heading[moving][:, 1]))
        self.turned = float(np.degrees(pct(turn, 95) - pct(turn, 5)))
        return heading, True

    def _velocity(self):
        """Velocity of the hips on the floor (m/s) from a line fit over half a second, which removes the speed-up and
        slow-down inside each step."""
        p = np.stack([fill(self.pose.joint("pelvis")[:, k], self.gap) for k in (0, 2)], 1)
        half = max(2, int(round(0.25 * self.fps)))
        k = np.arange(-half, half + 1)
        out = np.full((self.n, 2), np.nan)
        if self.n > 2 * half:
            for c in range(2):
                out[half:self.n - half, c] = np.convolve(p[:, c], -k / np.sum(k ** 2), "valid") * self.fps
        return out

    def smooth(self, x):
        x = fill(x, self.gap)
        return keep_peaks(x, self.window) if self.window > 1 else x

    def along(self, v):
        """The forward part of a vector (F, 3), per frame."""
        return np.sum(v[:, [0, 2]] * self.forward, axis=1)

    def ahead(self, name, of="pelvis"):
        """How far (m) a joint is in front of another one, per frame."""
        return self.smooth(self.along(self.pose.joint(name) - self.pose.joint(of)))

    def height(self, name):
        return self.smooth(self.pose.joint(name)[:, 1])

    def angle(self, name):
        return self.smooth(sk.joint_angle(self.pose, name))

    def lean(self):
        """Trunk angle from vertical in the direction of travel; positive = forward."""
        v = self.pose.joint("neck") - self.pose.joint("pelvis")
        return self.smooth(np.degrees(np.arctan2(self.along(v), v[:, 1])))

    def thigh(self, side):
        """Thigh angle from straight down; positive = knee in front of the hip, 90 = level with it."""
        v = self.pose.joint(f"{side}_knee") - self.pose.joint(f"{side}_hip")
        return self.smooth(np.degrees(np.arctan2(self.along(v), -v[:, 1])))

    def time(self, frame):
        return round(float(frame) / self.fps, 3)

    # ---------------------------------------------------------------- how good is the evidence
    def _view(self):
        """'side', 'front' (or back) or 'diagonal': how wide the shoulders look compared with their real width."""
        p = self.pose
        if np.isnan(p.joints_2d).all():
            return "unknown"
        i, l, r, a, b = p.index, "left_shoulder", "right_shoulder", "neck", "pelvis"
        flat = np.linalg.norm(p.joints_2d[:, i[l]] - p.joints_2d[:, i[r]], axis=1)
        flat_trunk = np.linalg.norm(p.joints_2d[:, i[a]] - p.joints_2d[:, i[b]], axis=1)
        solid = np.linalg.norm(p.joint(l) - p.joint(r), axis=1)
        solid_trunk = np.linalg.norm(p.joint(a) - p.joint(b), axis=1)
        with np.errstate(invalid="ignore", divide="ignore"):
            share = pct((flat / flat_trunk) / (solid / solid_trunk), 50)
        if np.isnan(share):
            return "unknown"
        return "side" if share < 0.5 else "front" if share > 0.85 else "diagonal"

    def _quality(self):
        frames = self.raw.get("frames") or self.raw["people"][0]["frames"]
        found = float(self.pose.detected.mean())
        hidden = sum(bool(f.get("interpolated")) for f in frames) / self.n
        solved = (self.raw.get("target") or {}).get("camera_motion_solved_fraction")
        view, notes, level = self._view(), [], "medium"
        pixels = self.pose.joints_2d[:, :, 1]
        seen = ~np.isnan(pixels).all(axis=1)
        size = float(np.median(np.nanmax(pixels[seen], axis=1) - np.nanmin(pixels[seen], axis=1))) if seen.any() else None

        def note(code, text, fix, drop=True):
            nonlocal level
            notes.append({"code": code, "message": text, "how_to_fix": fix})
            if drop:
                level = "low"

        if found < 0.85:
            note("ATHLETE_LOST", f"The athlete was found in only {found:.0%} of the frames, so tracking is not reliable.",
                 "Film in one continuous shot with the whole body in view.")
        if hidden > 0.15:
            note("ATHLETE_HIDDEN", f"The athlete was hidden in {hidden:.0%} of the frames. Those positions are estimates.",
                 "Film from a place where nobody passes in front of the athlete.")
        if size is not None and size < 120:
            note("ATHLETE_SMALL", f"The athlete is only about {size:.0f} pixels tall in the picture.",
                 "Move closer or zoom in, so that the athlete fills at least half of the picture height.")
        if solved is not None and solved < 0.9:
            note("CAMERA_MOVES", "The movement of the camera could not be fully removed. Distance and speed are less exact.",
                 "Use a tripod, or keep the phone still.")
        if self.duration < 1.5:
            note("CLIP_SHORT", f"The analyzed part is only {self.duration:.1f} s long.", "Analyze at least 2 to 3 seconds.")
        if view == "front":
            note("VIEW_FRONT", "The camera is in front of or behind the athlete. Forward and backward angles are least exact from here.",
                 "Film from the side, level with the hips.")
        elif view == "diagonal":
            note("VIEW_DIAGONAL", "The camera sees the athlete at an angle. Forward and backward angles are less exact than from the side.",
                 "Film from the side, level with the hips.", drop=False)
        if self.turned > 60:
            note("DIRECTION_CHANGES", f"The athlete changes direction by about {self.turned:.0f}° in this clip.",
                 "For the most exact angles, select a part where the athlete runs in one direction.", drop=False)
        if self.fps < 24:
            note("FEW_FRAMES", f"Only {self.fps:g} frames per second were analyzed.", "Analyze at 30 frames per second.")
        if not self.pose.world:
            note("BODY_ONLY", "The local model measures body shape only. It cannot measure distance, speed or jump height.",
                 "Use the FencingAI engine for these measurements.", drop=False)
        tall = self.profile.get("height_cm")
        if tall and self.pose.world and self.leg == self.leg:
            guess = self.leg / 0.45         # leg length is roughly 45% of standing height in this skeleton
            if abs(guess * 100 - tall) / tall > 0.15:
                note("SCALE_DOUBT", f"The estimated body size does not match the height in the profile ({tall:g} cm). "
                                    "Distances and speeds can be wrong by the same share.",
                     "Check the height in the profile, and film the full body.")
        return {"overall": level, "view": view, "analyzed_fps": round(self.fps, 2), "duration_s": round(self.duration, 2),
                "athlete_found": round(found, 3), "athlete_hidden": round(hidden, 3), "notes": notes}

    # ---------------------------------------------------------------- steps
    def steps(self):
        """Each moment when one ankle is furthest in front of the other, as runs of [(frame, side in front)].
        One entry is one step. A new run starts after each gap in the tracking, so lost steps are never counted as one long step.
        This needs only the legs' positions relative to each other, so it also works on a treadmill."""
        gap = self.ahead("left_ankle", of="right_ankle")
        top = pct(np.abs(gap), 90)
        if not top == top or top < 0.25 * self.leg:
            return []
        edge = np.flatnonzero(np.diff(np.concatenate([[0], (~np.isnan(gap)).astype(int), [0]])))
        runs = [self._steps_in(gap[a:b], a, 0.4 * top) for a, b in zip(edge[::2], edge[1::2])]
        return [r for r in runs if len(r) > 1]

    def _steps_in(self, gap, offset, need):
        out, side, best = [], 0, None
        for i, v in enumerate(gap):
            now = 1 if v > need else -1 if v < -need else 0
            if now and now != side:
                if side:
                    out.append((best, "left" if side > 0 else "right"))
                side, best = now, i
            elif now and abs(v) > abs(gap[best]):
                best = i
        if side:
            out.append((best, "left" if side > 0 else "right"))
        # A run can start or stop in the middle of a step. Such a peak is at the very edge, so drop it.
        return [(offset + self._peak(gap, i), s) for i, s in out if 0 < i < len(gap) - 1]

    @staticmethod
    def _peak(x, i):
        """Position of a peak between frames, from a parabola through three points."""
        if 0 < i < len(x) - 1:
            a, b, c = x[i - 1:i + 2]
            low = a - 2 * b + c
            if low == low and abs(low) > 1e-9:
                return i + float(np.clip(0.5 * (a - c) / low, -0.5, 0.5))
        return float(i)

    def gait(self):
        """Step rate and rhythm, or None when there is no steady stepping."""
        runs = self.steps()
        parts = np.concatenate([np.diff([f for f, _ in r]) for r in runs]) / self.fps if runs else np.array([])
        if len(parts) < 3:
            return None
        rate, cv = float(1 / parts.mean()), float(parts.std() / parts.mean())
        if not 1.0 <= rate <= 6.5 or cv > 0.35:
            return None
        speed = pct(self.path_speed[~np.isnan(self.path_speed)], 50) if self.travels else None
        # Published running values must not be used for a walker. Without a speed, a slow step rate is the best sign.
        walking = speed < 2.0 if speed is not None else rate < 2.3
        return {"runs": runs, "steps": [s for r in runs for s in r], "rate": rate, "cv": cv, "start": runs[0][0][0], "end": runs[-1][-1][0],
                "speed": speed, "walking": walking}

    def speeds(self):
        """Speed of the hips along their path (m/s) per frame, or None without real travel."""
        return self.path_speed if self.travels else None


class Report:
    """Collects measurements, withheld measurements and findings for one analysis."""

    def __init__(self, move):
        self.move, self.metrics, self.withheld, self.findings = move, [], [], []

    def add(self, key, label, value, unit, what, group, confidence=None, why=None, at=None, sides=None, digits=1):
        """Add a measurement. Without a value it goes to the withheld list, so nothing disappears silently."""
        if value is None or not np.isfinite(value):
            self.withhold(key, label, "The needed joints were not visible for long enough.", "Film the whole body in one shot.")
            return None
        level = lowest(confidence or "medium", "high" if confidence == "high" else self.move.quality["overall"])
        item = {"key": key, "label": label, "value": round(float(value), digits), "unit": unit, "group": group,
                "explanation": what, "confidence": level, "confidence_reason": why or self._why(level),
                "at_s": None if at is None else self.move.time(at)}
        if sides:
            item["sides"] = {s: round(float(v), digits) for s, v in sides.items() if np.isfinite(v)}
        self.metrics.append(item)
        return item

    def _why(self, level):
        if level == "low" and self.move.quality["notes"]:
            return self.move.quality["notes"][0]["message"]
        return "Estimated from one camera. It is good for comparison between your own similar clips."

    def withhold(self, key, label, reason, fix):
        self.withheld.append({"key": key, "label": label, "reason": reason, "how_to_fix": fix})

    def get(self, key):
        return next((m for m in self.metrics if m["key"] == key), None)

    def find(self, key, kind, title, what, why, severity, metrics, drills=(), at=None, basis="coaching_heuristic", source=None):
        """kind: improve | strength | watch. severity 0..1 is how far past the guide value it is."""
        used = [m for m in (self.get(k) for k in metrics) if m]
        level = lowest(*(m["confidence"] for m in used)) if used else "low"
        self.findings.append({
            "key": key, "kind": kind, "title": title, "what_we_saw": what, "why_it_matters": why,
            "metrics": [m["key"] for m in used], "confidence": level, "drills": list(drills),
            "at_s": [self.move.time(f) for f in (at or [])], "basis": basis, "source": source,
            "_score": float(np.clip(severity, 0, 1)) * {"low": 0.5, "medium": 0.8, "high": 1.0}[level]})

    def ranked(self):
        """Most important first: things to improve, then things to watch, then strengths."""
        order = {"improve": 0, "watch": 1, "strength": 2}
        rows = sorted(self.findings, key=lambda f: (order[f["kind"]], -f["_score"]))
        return [{"rank": i, "importance": "high" if f["_score"] >= 0.5 else "medium" if f["_score"] >= 0.25 else "low",
                 **{k: v for k, v in f.items() if k != "_score"}} for i, f in enumerate(rows, 1)]


def compare(raw_a, raw_b):
    """Joint-angle differences between two sessions: the first minus the second, in degrees.

    Running is compared stride by stride, because two clips never start at the same point of a stride. Other movements are
    lined up in time from start to end, so both clips must show the same movement."""
    a, b = Movement(raw_a), Movement(raw_b)
    strides_a, strides_b = _strides(a), _strides(b)
    if len(strides_a) >= 2 and len(strides_b) >= 2:
        out = {}
        for name in sk.ANGLES:
            x, y = _mean_stride(a.angle(name), strides_a), _mean_stride(b.angle(name), strides_b)
            if x is None or y is None:
                continue
            diff = x - y
            worst = int(np.argmax(np.abs(diff)))
            first, last = strides_a[0]
            out[name] = {"mean_diff_deg": round(float(np.mean(np.abs(diff))), 1), "max_diff_deg": round(float(diff[worst]), 1),
                         "worst_time_s": round((first + (last - first) * worst / len(diff)) / a.fps, 2)}
        if out:
            pairs = [(int(round(p + (q - p) * k / 10)), int(round(u + (v - u) * k / 10)))
                     for (p, q), (u, v) in zip(strides_a, strides_b) for k in range(10)]
            return {"method": "mean_stride", "per_joint": dict(sorted(out.items(), key=lambda kv: -kv[1]["mean_diff_deg"])), "pairs": pairs}
    out = sk.compare(a.pose, b.pose)
    return {"method": "whole_clip", "per_joint": out["per_joint"], "pairs": out["pairs"][::max(1, len(out["pairs"]) // 200)]}


def _strides(move):
    """[(start frame, end frame)] from one left step to the next left step."""
    gait = move.gait()
    out = []
    for run in gait["runs"] if gait else []:
        lefts = [f for f, side in run if side == "left"]
        out += list(zip(lefts, lefts[1:]))
    return out


def _mean_stride(x, strides, points=50):
    rows = [np.interp(np.linspace(a, b, points, endpoint=False), np.arange(len(x)), x) for a, b in strides]
    rows = [r for r in rows if not np.isnan(r).any()]
    return np.median(rows, axis=0) if rows else None
