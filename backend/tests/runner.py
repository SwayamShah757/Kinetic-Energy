"""A computer-made runner in the FencingAI format with known step rate, speed and angles, to check the measurements against."""
import numpy as np

NAMES = ["pelvis", "left_hip", "right_hip", "spine1", "left_knee", "right_knee", "spine2", "left_ankle", "right_ankle", "spine3", "left_foot",
         "right_foot", "neck", "left_collar", "right_collar", "head", "left_shoulder", "right_shoulder", "left_elbow", "right_elbow",
         "left_wrist", "right_wrist", "left_hand", "right_hand"]
BONES = [[0, 1], [0, 2], [0, 3], [1, 4], [2, 5], [3, 6], [4, 7], [5, 8], [6, 9], [7, 10], [8, 11], [9, 12], [9, 13], [9, 14], [12, 15], [13, 16],
         [14, 17], [16, 18], [17, 19], [18, 20], [19, 21], [20, 22], [21, 23]]


def make(step_rate=4.4, speed=9.0, lift=72.0, back=30.0, lean=8.0, fold=35.0, bounce=0.06, seconds=4.0, fps=30.0, heading=0.0, space="world", noise=0.0, view="side"):
    """lift/back: thigh swing in front/behind; fold: smallest knee angle; heading: running direction in degrees away from z."""
    t = np.arange(int(seconds * fps)) / fps
    rng = np.random.default_rng(1)
    p = {}
    mid, amp = (lift - back) / 2, (lift + back) / 2
    stride = 2 * np.pi * step_rate / 2 * t
    fwd = speed * t if space == "world" else 0 * t
    up = 0.92 + bounce / 2 * np.cos(2 * np.pi * step_rate * t)
    zero = 0 * t

    def at(x, y, z):
        return np.stack([x + zero, y + zero, z + zero], 1)

    p["pelvis"] = at(0, up, fwd)
    tilt = np.radians(lean)
    for name, h in (("spine1", .12), ("spine2", .25), ("spine3", .32), ("neck", .52), ("head", .62)):
        p[name] = at(0, up + h * np.cos(tilt), fwd + h * np.sin(tilt))
    for side, x, phase in (("left", 1, 0.0), ("right", -1, np.pi)):
        thigh = np.radians(mid + amp * np.sin(stride + phase))
        knee = np.radians((fold + 170) / 2 + (170 - fold) / 2 * np.cos(stride + phase + np.pi))     # most bent while the thigh swings forward
        p[f"{side}_hip"] = at(.09 * x, up - .08, fwd)
        p[f"{side}_knee"] = p[f"{side}_hip"] + at(0, -.38 * np.cos(thigh), .38 * np.sin(thigh))
        shank = thigh - (np.pi - knee)
        p[f"{side}_ankle"] = p[f"{side}_knee"] + at(0, -.40 * np.cos(shank), .40 * np.sin(shank))
        p[f"{side}_foot"] = p[f"{side}_ankle"] + at(0, -.04, .14)
        p[f"{side}_collar"] = p["neck"] + at(.07 * x, -.05, 0)
        p[f"{side}_shoulder"] = p["neck"] + at(.18 * x, -.05, 0)
        swing = np.radians(40 * np.sin(stride + phase + np.pi))
        p[f"{side}_elbow"] = p[f"{side}_shoulder"] + at(0, -.28 * np.cos(swing), .28 * np.sin(swing))
        p[f"{side}_wrist"] = p[f"{side}_elbow"] + at(0, .25 * np.sin(swing), .25 * np.cos(swing))
        p[f"{side}_hand"] = p[f"{side}_wrist"] + at(0, .08 * np.sin(swing), .08 * np.cos(swing))
    j = np.stack([p[n] for n in NAMES], 1) + rng.normal(0, noise, (len(t), len(NAMES), 3))
    a = np.radians(heading)
    turned = j.copy()
    turned[..., 0], turned[..., 2] = j[..., 0] * np.cos(a) + j[..., 2] * np.sin(a), -j[..., 0] * np.sin(a) + j[..., 2] * np.cos(a)
    if space == "body":         # the local model: hips at zero, x to the right in the picture; here the athlete runs to the right
        turned = np.stack([j[..., 2], j[..., 1], -j[..., 0]], -1)
        turned -= turned[:, :1]
    across = j[..., 2] - fwd[:, None] if view == "side" else j[..., 0]
    flat = np.stack([640 + 300 * across, 600 - 300 * j[..., 1]], -1)
    frames = [{"i": i, "t": round(i / fps, 5), "detected": True, "joints": turned[i].round(4).tolist(), "joints_2d": flat[i].round(1).tolist()} for i in range(len(t))]
    return {"schema_version": "1.1", "model": "test", "video": {"fps": fps, "frame_count": len(t), "width": 1280, "height": 720, "duration_s": seconds},
            "coordinate_system": {"space": space, "units": "meters"}, "joint_names": NAMES, "skeleton": BONES,
            "target": {"camera_motion_solved_fraction": 1.0}, "summary": {"frames": len(t), "frames_with_person": len(t)}, "frames": frames}
