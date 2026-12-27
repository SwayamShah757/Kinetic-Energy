"""Shared helpers: load sportkit from the skill folder, geometry, events."""
import importlib.util
import math
import os
import sys
from pathlib import Path

import numpy as np

MONITOR_DIR = Path(__file__).resolve().parents[3]          # .../monitor
# The skill sits next to monitor/ inside fencingai-starter/. Override with SKILL_DIR.
SKILL_DIR = Path(os.environ.get("SKILL_DIR") or (MONITOR_DIR.parent / ".claude" / "skills" / "fencingai-pose3d")).expanduser()
SCRIPTS_DIR = SKILL_DIR / "scripts"


def _load_sportkit():
    path = SCRIPTS_DIR / "sportkit.py"
    if path.exists():
        spec = importlib.util.spec_from_file_location("sportkit", path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod, str(path)
    # Fallback: a copy bundled for safety, so pose-JSON analysis still works without the skill.
    bundled = Path(__file__).resolve().parent / "_sportkit_fallback.py"
    spec = importlib.util.spec_from_file_location("sportkit", bundled)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, str(bundled) + " (bundled fallback; skill not found)"


sk, SPORTKIT_SOURCE = _load_sportkit()


def poses_from_dict(d):
    """All people in a result, left to right."""
    if "people" in d:
        return [sk.Pose(d, b["person"]) for b in sorted(d["people"], key=lambda b: b["person"])]
    return [sk.Pose(d)]


def clean(x):
    """Make numpy / NaN values JSON safe."""
    if isinstance(x, dict):
        return {str(k): clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [clean(v) for v in x]
    if isinstance(x, np.ndarray):
        return clean(x.tolist())
    if isinstance(x, (np.floating, float)):
        f = float(x)
        return None if (math.isnan(f) or math.isinf(f)) else round(f, 4)
    if isinstance(x, (np.integer,)):
        return int(x)
    if isinstance(x, (np.bool_,)):
        return bool(x)
    return x


def nanmed(x, default=float("nan")):
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    return float(np.median(x)) if len(x) else default


def nanpct(x, q, default=float("nan")):
    x = np.asarray(x, float)
    x = x[~np.isnan(x)]
    return float(np.percentile(x, q)) if len(x) else default


def J(pose, name):
    return pose.joint(name)


def floor(p):
    """Drop the vertical axis: (..., 3) -> (..., 2) of (x, z)."""
    return p[..., [0, 2]]


def unit(v):
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.where(n < 1e-9, 1e-9, n)


def fill_nan_1d(x):
    x = np.asarray(x, float).copy()
    idx = np.arange(len(x))
    ok = ~np.isnan(x)
    if ok.sum() == 0:
        return np.zeros_like(x)
    x[~ok] = np.interp(idx[~ok], idx[ok], x[ok])
    return x


def stance_axis(pose):
    """Unit floor vector (x, z) pointing from the BACK foot to the FRONT foot.

    Fencers stand side-on: the front foot points along the strip (toward the opponent),
    the back foot points across it. So the foot whose direction best lines up with the
    line between the two feet is the front foot. Works for other side-on stances too;
    if both feet point the same way it falls back to the line between the feet."""
    la, ra = floor(J(pose, "left_ankle")), floor(J(pose, "right_ankle"))
    lf = floor(J(pose, "left_foot")) - la
    rf = floor(J(pose, "right_foot")) - ra
    between = ra - la                                   # left -> right
    b = unit(between)
    left_align = np.abs(np.nansum(unit(lf) * b, axis=1))
    right_align = np.abs(np.nansum(unit(rf) * b, axis=1))
    left_is_front = nanmed(left_align) >= nanmed(right_align)
    # direction from back to front
    axis = nanmed_vec(-between if left_is_front else between)
    if np.linalg.norm(axis) < 1e-6:
        axis = np.array([0.0, 1.0])
    axis = axis / np.linalg.norm(axis)
    front = "left" if left_is_front else "right"
    confident = abs(nanmed(left_align) - nanmed(right_align)) > 0.15
    return axis, front, confident


def nanmed_vec(v):
    return np.array([nanmed(v[:, 0], 0.0), nanmed(v[:, 1], 0.0)])


def trunk_lean_deg(pose):
    """Angle of the pelvis->neck line away from vertical, degrees (0 = upright)."""
    v = J(pose, "neck") - J(pose, "pelvis")
    n = np.linalg.norm(v, axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.degrees(np.arccos(np.clip(v[:, 1] / n, -1, 1)))


def knee_angles(pose):
    return {s: sk.smooth(sk.joint_angle(pose, f"{s}_knee"), 3) for s in ("left", "right")}


def hip_floor_speed(pose):
    """Speed of the hips across the floor, m/s. Only meaningful for world-space (online) results."""
    h = floor(J(pose, "pelvis"))
    hs = np.stack([sk.smooth(fill_nan_1d(h[:, k]), 5) for k in range(2)], 1)
    return np.linalg.norm(np.gradient(hs, 1 / pose.fps, axis=0), axis=1)


def events_from_mask(mask, fps, min_len_s=0.1, gap_s=0.1):
    """Turn a boolean per-frame mask into [(start, end)] index ranges (end exclusive).
    Short gaps are merged; very short events are dropped."""
    mask = np.asarray(mask, bool)
    runs, start = [], None
    for i, m in enumerate(mask):
        if m and start is None:
            start = i
        elif not m and start is not None:
            runs.append([start, i])
            start = None
    if start is not None:
        runs.append([start, len(mask)])
    merged = []
    gap = max(1, int(round(gap_s * fps)))
    for r in runs:
        if merged and r[0] - merged[-1][1] <= gap:
            merged[-1][1] = r[1]
        else:
            merged.append(r)
    min_len = max(1, int(round(min_len_s * fps)))
    return [(a, b) for a, b in merged if b - a >= min_len]


def t_of(pose, i):
    return round(float(i) / pose.fps, 2)


def series(pose, values, max_points=400):
    """Downsample a per-frame signal to [{t, v}] for charts."""
    n = len(values)
    step = max(1, int(math.ceil(n / max_points)))
    out = []
    for i in range(0, n, step):
        v = values[i]
        out.append({"t": t_of(pose, i), "v": None if v is None or np.isnan(v) else round(float(v), 3)})
    return out
