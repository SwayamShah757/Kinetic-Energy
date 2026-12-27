"""sportkit: small helpers for FencingAI Pose API results. Needs only numpy.

    from sportkit import load, joint_angle, speed, count_reps, compare, along, height_above_feet

    pose = load("clip.pose.json")
    knee = joint_angle(pose, "left_knee")          # degrees per frame (NaN when not visible)
    reps = count_reps(knee, low=100, high=160)     # e.g. squats
    v = speed(pose, "right_wrist")                 # m/s per frame
    depth = height_above_feet(pose)                # how low the hips get, m
    forward = along(pose)                          # m moved along the line they travel on
    diff = compare(load("me.json"), load("pro.json"))

    left, right = load_all("race.pose.json")       # a result with several people (--people 2 / all)
    gap = distance_between(left, right)            # m between them, per frame
    tip = left.sword_tip                           # (F, 3) sword tip in meters, NaN when not found (--sword)
"""
import json

import numpy as np

# joint angle = angle at the middle joint, in degrees (180 = straight)
ANGLES = {
    "left_knee": ("left_hip", "left_knee", "left_ankle"),
    "right_knee": ("right_hip", "right_knee", "right_ankle"),
    "left_elbow": ("left_shoulder", "left_elbow", "left_wrist"),
    "right_elbow": ("right_shoulder", "right_elbow", "right_wrist"),
    "left_hip": ("left_shoulder", "left_hip", "left_knee"),
    "right_hip": ("right_shoulder", "right_hip", "right_knee"),
    "left_shoulder": ("left_elbow", "left_shoulder", "left_hip"),
    "right_shoulder": ("right_elbow", "right_shoulder", "right_hip"),
}


class Pose:
    """One person's joints over time. For a result with several people, `person` picks one
    (they are numbered left to right, starting at 1)."""

    def __init__(self, d, person=None):
        self.raw = d
        self.model = d["model"]
        self.names = d["joint_names"]
        self.index = {n: i for i, n in enumerate(self.names)}
        self.fps = float(d["video"]["fps"])
        self.skeleton = d["skeleton"]
        self.world = d["coordinate_system"]["space"] == "world"
        frames, self.person = d.get("frames"), person or 1
        if "people" in d:
            blocks = {b["person"]: b for b in d["people"]}
            if self.person not in blocks:
                raise ValueError(f"This result has people {sorted(blocks)}; there is no person {self.person}.")
            frames = blocks[self.person]["frames"]
        elif person not in (None, 1):
            raise ValueError("This result has one person. Ask for several with --people 2 or --people all.")
        F, J = len(frames), len(self.names)
        self.joints = np.full((F, J, 3), np.nan)       # meters
        self.joints_2d = np.full((F, J, 2), np.nan)    # pixels
        self.sword_hilt = np.full((F, 3), np.nan)      # meters; NaN unless the job asked for the sword
        self.sword_tip = np.full((F, 3), np.nan)
        self.sword_hilt_2d = np.full((F, 2), np.nan)   # pixels
        self.sword_tip_2d = np.full((F, 2), np.nan)
        for i, f in enumerate(frames):
            if f["detected"]:
                self.joints[i] = f["joints"]
                if "joints_2d" in f:
                    self.joints_2d[i] = f["joints_2d"]
            blade = f.get("sword")
            if blade:
                self.sword_hilt[i], self.sword_tip[i] = blade["hilt"], blade["tip"]
                self.sword_hilt_2d[i], self.sword_tip_2d[i] = blade["hilt_2d"], blade["tip_2d"]
        self.t = np.arange(F) / self.fps
        self.detected = ~np.isnan(self.joints[:, 0, 0])
        self.has_sword = bool((~np.isnan(self.sword_tip[:, 0])).any())

    def __len__(self):
        return len(self.joints)

    def joint(self, name):
        """(F, 3) positions of one joint in meters."""
        return self.joints[:, self.index[name]]


def load(path, person=None):
    """One person's Pose. `person` is needed only when the result has several people."""
    with open(path) as f:
        return Pose(json.load(f), person)


def load_all(path):
    """Every person in a result, as a list of Poses in left-to-right order."""
    with open(path) as f:
        d = json.load(f)
    return [Pose(d, b["person"]) for b in d["people"]] if "people" in d else [Pose(d)]


def distance_between(a, b, name="pelvis"):
    """Meters between two people from the same result, per frame, measured along the floor.
    Where people stand relative to each other is estimated from one camera: good for trends
    (closing, opening), less exact than one person's own movement."""
    pa, pb = (_hips(p) if name == "pelvis" else p.joint(name) for p in (a, b))
    n = min(len(pa), len(pb))
    return np.linalg.norm((pa[:n] - pb[:n])[:, [0, 2]], axis=1)


def angle(a, b, c):
    """Angle ABC in degrees for arrays of points (..., 3)."""
    u, v = a - b, c - b
    cos = np.sum(u * v, -1) / (np.linalg.norm(u, axis=-1) * np.linalg.norm(v, axis=-1) + 1e-9)
    return np.degrees(np.arccos(np.clip(cos, -1, 1)))


def joint_angle(pose, name):
    """Angle at a joint over time, in degrees. name: one of ANGLES."""
    a, b, c = ANGLES[name]
    return angle(pose.joint(a), pose.joint(b), pose.joint(c))


def smooth(x, window=5):
    """Moving average that ignores NaN gaps."""
    x = np.asarray(x, float)
    k = np.ones(window)
    ok = ~np.isnan(x)
    num = np.convolve(np.where(ok, x, 0), k, "same")
    den = np.convolve(ok.astype(float), k, "same")
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(den > 0, num / den, np.nan)


def velocity(pose, name, window=5):
    """(F, 3) velocity of a joint in m/s (smoothed)."""
    p = np.stack([smooth(pose.joint(name)[:, k], window) for k in range(3)], 1)
    return np.gradient(p, 1 / pose.fps, axis=0)


def speed(pose, name, window=5):
    """Speed of a joint in m/s."""
    return np.linalg.norm(velocity(pose, name, window), axis=1)


def count_reps(signal, low, high):
    """Count full cycles where the signal goes below `low` and back above `high`
    (e.g. knee angle: low=100, high=160 for squats). Returns list of (start_frame, bottom_frame, end_frame)."""
    reps, state, start, bottom = [], "up", None, None
    for i, v in enumerate(signal):
        if np.isnan(v):
            continue
        if state == "up" and v < low:
            state, bottom = "down", i
            start = start if start is not None else i
        elif state == "down":
            if v < signal[bottom]:
                bottom = i
            if v > high:
                reps.append((start, bottom, i))
                state, start = "up", i
    return reps


def body_scale(pose):
    """Median leg length (hip -> ankle, both sides) in meters; use it to compare people of different sizes."""
    legs = [np.linalg.norm(pose.joint(f"{s}_hip") - pose.joint(f"{s}_ankle"), axis=1) for s in ("left", "right")]
    return float(np.nanmedian(np.concatenate(legs)))


WORLD_ONLY = "This needs world-space results from the FencingAI model."
MIN_PATH_M = 0.25     # with less hip travel than this, the path is mostly noise


def _hips(pose):
    """(F, 3) hip centre: the pelvis joint, or the midpoint of the two hips when pelvis was left out."""
    if "pelvis" in pose.index:
        return pose.joint("pelvis")
    return (pose.joint("left_hip") + pose.joint("right_hip")) / 2


def _on_floor(pose, name):
    """(F, 2) position of a joint on the floor: its x and z."""
    return (_hips(pose) if name == "pelvis" else pose.joint(name))[:, [0, 2]]


def travel(pose, name="pelvis"):
    """FencingAI model only: straight-line distance (m) of the joint from where it started, per frame,
    whatever the direction. For "how far forward" use `along`, which knows which way forward is."""
    if not pose.world:
        raise ValueError(WORLD_ONLY)
    p = _on_floor(pose, name)
    return np.linalg.norm(p - p[np.argmax(pose.detected)], axis=1)


def floor_axis(pose, how="path"):
    """FencingAI model only: a direction on the floor to measure movement along, as a unit vector (x, z).

    how="path"    the line the hips mostly travel along: the strip, the lane, the run-up. The default.
    how="feet"    the line through the two feet: for an athlete who mostly stays where they are.
    how="facing"  the way the body faced in the first frame (the z axis).

    A fencer, a batter or a surfer stands side-on, so "facing" points ACROSS the line they move on,
    not along it; measuring along z would shorten every distance. Use "path" for them.
    "path" falls back to "feet" when the athlete barely moves. Positive is the way the athlete ends
    up going; if they end where they started, the way closest to where they face."""
    if not pose.world:
        raise ValueError(WORLD_ONLY)
    if how not in ("path", "feet", "facing"):
        raise ValueError('how must be "path", "feet" or "facing"')
    facing = np.array([0.0, 1.0])
    if how == "facing":
        return facing
    hips = _on_floor(pose, "pelvis")
    hips = hips[~np.isnan(hips).any(axis=1)]
    if len(hips) < 2:
        raise ValueError("Not enough frames with the athlete in view to find a direction.")
    net = hips[-1] - hips[0]
    reference = net if np.linalg.norm(net) > 0.10 else facing

    def pointing_forward(v):
        v = v / (np.linalg.norm(v) + 1e-12)
        return -v if np.dot(v, reference) < 0 else v

    if how == "path":
        centred = hips - hips.mean(axis=0)
        line = np.linalg.svd(centred, full_matrices=False)[2][0]
        if np.ptp(centred @ line) >= MIN_PATH_M:
            return pointing_forward(line)
    feet = (pose.joint("right_ankle") - pose.joint("left_ankle"))[:, [0, 2]]
    feet = feet[~np.isnan(feet).any(axis=1)]
    if len(feet) == 0:
        raise ValueError("The feet are not visible, so there is no stance line to use.")
    return pointing_forward(np.linalg.svd(feet, full_matrices=False)[2][0])


def _unit(axis, pose):
    axis = floor_axis(pose) if axis is None else np.asarray(axis, dtype=float)
    return axis / (np.linalg.norm(axis) + 1e-12)


def along(pose, axis=None, name="pelvis"):
    """FencingAI model only: how far (m) the joint has moved ALONG `axis` since the first frame, per frame.
    Forward is positive, back is negative. axis defaults to floor_axis(pose), the line they move on."""
    if not pose.world:
        raise ValueError(WORLD_ONLY)
    p = _on_floor(pose, name)
    return (p - p[np.argmax(pose.detected)]) @ _unit(axis, pose)


def sideways(pose, axis=None, name="pelvis"):
    """FencingAI model only: how far (m) the joint has moved ACROSS `axis` since the first frame.
    Positive is to the left of the direction of travel."""
    if not pose.world:
        raise ValueError(WORLD_ONLY)
    a = _unit(axis, pose)
    p = _on_floor(pose, name)
    return (p - p[np.argmax(pose.detected)]) @ np.array([a[1], -a[0]])


def height_above_feet(pose, name="pelvis"):
    """Height (m) of a joint above the lower of the two ankles, per frame. Both models.
    The steadiest way to measure how low someone gets (lunge or squat depth): it only depends on
    the body, not on where the floor is."""
    p = _hips(pose) if name == "pelvis" else pose.joint(name)
    return p[:, 1] - np.fmin(pose.joint("left_ankle")[:, 1], pose.joint("right_ankle")[:, 1])


def _dtw(a, b):
    """Dynamic time warping between two (N, D) feature sequences. Returns the aligned index pairs."""
    n, m = len(a), len(b)
    d = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
    acc = np.full((n + 1, m + 1), np.inf)
    acc[0, 0] = 0
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            acc[i, j] = d[i - 1, j - 1] + min(acc[i - 1, j], acc[i, j - 1], acc[i - 1, j - 1])
    i, j, path = n, m, []
    while i > 0 and j > 0:
        path.append((i - 1, j - 1))
        step = np.argmin([acc[i - 1, j - 1], acc[i - 1, j], acc[i, j - 1]])
        i, j = (i - 1, j - 1) if step == 0 else (i - 1, j) if step == 1 else (i, j - 1)
    return path[::-1]


def compare(athlete, reference, angles=None, max_frames=400):
    """Compare two movements (e.g. you vs a pro) using joint angles, after lining them up in time
    so different speeds still match phase by phase. Works across models and body sizes.

    Returns {"per_joint": {angle: {"mean_diff_deg", "max_diff_deg", "worst_time_s"}},
             "pairs": [(athlete_frame, reference_frame), ...]}"""
    angles = angles or list(ANGLES)

    def feats(p):
        f = np.stack([smooth(joint_angle(p, a)) for a in angles], 1)
        keep = ~np.isnan(f).any(1)
        idx = np.nonzero(keep)[0]
        if len(idx) > max_frames:  # keep DTW fast
            idx = idx[np.linspace(0, len(idx) - 1, max_frames).astype(int)]
        return f[idx], idx

    fa, ia = feats(athlete)
    fb, ib = feats(reference)
    if len(fa) < 5 or len(fb) < 5:
        raise ValueError("Not enough frames with the full body visible to compare.")
    path = _dtw(fa, fb)
    diffs = np.array([fa[i] - fb[j] for i, j in path])  # athlete minus reference, degrees
    out = {}
    for k, a in enumerate(angles):
        w = int(np.argmax(np.abs(diffs[:, k])))
        out[a] = {"mean_diff_deg": round(float(np.mean(np.abs(diffs[:, k]))), 1),
                  "max_diff_deg": round(float(diffs[w, k]), 1),
                  "worst_time_s": round(float(ia[path[w][0]] / athlete.fps), 2)}
    return {"per_joint": dict(sorted(out.items(), key=lambda kv: -kv[1]["mean_diff_deg"])),
            "pairs": [(int(ia[i]), int(ib[j])) for i, j in path]}
