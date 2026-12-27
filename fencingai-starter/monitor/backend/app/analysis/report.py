"""Build the full monitoring report from a pose result dict."""
import numpy as np

from .bout import analyze_bout
from .coach import analyze_coach
from .common import clean, poses_from_dict
from .injury import analyze_injury


def skeleton_frame(pose, i):
    i = max(0, min(int(i), len(pose) - 1))
    j3 = pose.joints[i]
    j2 = pose.joints_2d[i]
    out = {"frame": i, "t": round(i / pose.fps, 3), "detected": bool(pose.detected[i]),
           "joints_2d": clean(j2), "joints_3d": clean(j3)}
    if pose.has_sword:
        out["sword_2d"] = clean([pose.sword_hilt_2d[i], pose.sword_tip_2d[i]])
        out["sword_3d"] = clean([pose.sword_hilt[i], pose.sword_tip[i]])
    return out


def build_report(d, source_name=""):
    poses = poses_from_dict(d)
    video = d.get("video", {})
    people = []
    for idx, p in enumerate(poses, start=1):
        people.append({
            "person": idx,
            "frames": len(p),
            "frames_detected": int(p.detected.sum()),
            "has_sword": bool(p.has_sword),
            "coach": analyze_coach(p, idx),
            "injury": analyze_injury(p, idx),
        })
    bout = analyze_bout(poses)
    metrics = {}
    if people:
        metrics.update({k: v for k, v in people[0]["coach"]["metrics"].items()})
        metrics.update({k: v for k, v in people[0]["injury"]["metrics"].items()})
    if bout.get("available"):
        metrics.update(bout.get("metrics", {}))
    p0 = poses[0]
    return clean({
        "source_name": source_name,
        "model": d.get("model"),
        "model_name": d.get("model_name", d.get("model")),
        "space": d.get("coordinate_system", {}).get("space"),
        "video": {k: video.get(k) for k in ("fps", "frame_count", "width", "height", "duration_s")},
        "people_count": len(poses),
        "joint_names": d.get("joint_names"),
        "skeleton": d.get("skeleton"),
        "people": people,
        "bout": bout,
        "metrics": metrics,
        "local_model_note": (None if p0.world else
                             "Local model results are in body space (hips stay at the origin): angles, posture and timing are fine, "
                             "but distance across the floor and distance between people are not available."),
    })


def skeleton_payload(d, frame, person):
    poses = poses_from_dict(d)
    person = max(1, min(person, len(poses)))
    video = d.get("video", {})
    out = {"person": person, "people_count": len(poses), "joint_names": d.get("joint_names"),
           "skeleton": d.get("skeleton"), "width": video.get("width"), "height": video.get("height"),
           "frame_count": len(poses[person - 1]), "fps": poses[person - 1].fps}
    out.update(skeleton_frame(poses[person - 1], frame))
    if len(poses) > 1:
        out["others"] = [dict(skeleton_frame(p, frame), person=i) for i, p in enumerate(poses, start=1) if i != person]
    return clean(out)
