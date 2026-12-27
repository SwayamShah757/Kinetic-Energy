"""Bout analysis for two (or more) people: distance, footwork, sword actions."""
import numpy as np

from .common import (J, clean, events_from_mask, fill_nan_1d, floor, hip_floor_speed, knee_angles,
                     nanmed, series, sk, stance_axis, t_of)

ADV_SPEED = 0.35        # m/s toward the opponent to count as an advance (slow walk is ~0.3)
LUNGE_SPEED = 1.2       # m/s peak toward the opponent during a lunge
MIN_STEP_S = 0.15


def _smooth_floor(p, w=5):
    return np.stack([sk.smooth(fill_nan_1d(p[:, k]), w) for k in range(p.shape[1])], 1)


def footwork(pose, other):
    """Classify advances / retreats / lunges of pose relative to other."""
    fps = pose.fps
    n = min(len(pose), len(other))
    me = _smooth_floor(floor(J(pose, "pelvis"))[:n])
    op = _smooth_floor(floor(J(other, "pelvis"))[:n])
    to_opp = op - me
    dist = np.linalg.norm(to_opp, axis=1)
    dirn = to_opp / np.where(dist[:, None] < 1e-6, 1e-6, dist[:, None])
    vel = np.gradient(me, 1 / fps, axis=0)
    v_toward = np.nansum(vel * dirn, axis=1)       # + moving toward opponent
    speed = np.linalg.norm(vel, axis=1)

    _, front, _ = stance_axis(pose)
    fk = fill_nan_1d(knee_angles(pose)[front])[:n]
    spread = fill_nan_1d(np.linalg.norm(floor(J(pose, "left_ankle") - J(pose, "right_ankle")), axis=1))[:n]
    leg = sk.body_scale(pose)

    steps = []
    for kind, mask in (("advance", v_toward > ADV_SPEED), ("retreat", v_toward < -ADV_SPEED)):
        for a, b in events_from_mask(mask, fps, min_len_s=MIN_STEP_S, gap_s=0.1):
            seg = v_toward[a:b]
            peak = float(np.nanmax(seg)) if kind == "advance" else float(-np.nanmin(seg))
            moved = float(np.nansum(seg) / fps)
            steps.append({"type": kind, "start_t": t_of(pose, a), "end_t": t_of(pose, b - 1),
                          "peak_speed_mps": peak, "distance_m": abs(moved), "_a": a, "_b": b})

    from .coach import detect_lunges
    lunges = []
    found, _, _ = detect_lunges(pose, front)
    for s, btm, e in found:
        e2 = min(n - 1, e)
        burst = np.nanmax(v_toward[max(0, s - 3):e2 + 1]) if e2 >= s else 0
        lunges.append({"type": "lunge", "start_t": t_of(pose, s), "end_t": t_of(pose, e2),
                       "peak_speed_mps": float(burst), "front_knee_min_deg": float(fk[btm]),
                       "_a": s, "_b": e2})
    # an advance that overlaps a lunge is part of the lunge, don't double count
    kept = []
    for st in steps:
        if st["type"] == "advance" and any(not (st["_b"] < l["_a"] or st["_a"] > l["_b"]) for l in lunges):
            continue
        kept.append(st)
    steps = kept + lunges
    steps.sort(key=lambda s: s["start_t"])
    counts = {k: sum(1 for s in steps if s["type"] == k) for k in ("advance", "retreat", "lunge")}
    for s in steps:
        s.pop("_a", None)
        s.pop("_b", None)
    summary = {
        "counts": counts,
        "mean_speed_mps": float(np.nanmean(speed)),
        "max_speed_mps": float(np.nanmax(speed)),
        "max_toward_speed_mps": float(np.nanmax(v_toward)),
        "distance_covered_m": float(np.nansum(speed) / fps),
        "advance_distance_m": float(sum(s["distance_m"] for s in steps if s["type"] == "advance")),
        "retreat_distance_m": float(sum(s["distance_m"] for s in steps if s["type"] == "retreat")),
    }
    return {"summary": summary, "steps": steps, "v_toward": v_toward, "speed": speed}


def sword_actions(pose):
    """Sword actions from tip motion (only if the job asked for the sword)."""
    if not pose.has_sword:
        return None
    fps = pose.fps
    tip = pose.sword_tip
    ts = np.stack([sk.smooth(fill_nan_1d(tip[:, k]), 3) for k in range(3)], 1)
    tip_speed = np.linalg.norm(np.gradient(ts, 1 / fps, axis=0), axis=1)
    tip_speed[np.isnan(tip[:, 0])] = np.nan
    found = ~np.isnan(tip[:, 0])
    runs = events_from_mask(found & (tip_speed > 2.0), fps, min_len_s=0.07, gap_s=0.1)
    actions = []
    for a, b in runs:
        pi = a + int(np.nanargmax(tip_speed[a:b]))
        blade = pose.sword_tip[a:b] - pose.sword_hilt[a:b]
        move = ts[min(b, len(ts) - 1)] - ts[a]
        bl = nanmed(np.linalg.norm(blade, axis=1))
        mean_blade = np.nanmean(blade, axis=0)
        along_blade = abs(float(np.nansum(move * mean_blade)) / (bl + 1e-9))
        total = float(np.linalg.norm(move))
        actions.append({"start_t": t_of(pose, a), "end_t": t_of(pose, b - 1), "peak_t": t_of(pose, pi),
                        "peak_tip_speed_mps": float(tip_speed[pi]),
                        "kind": "thrust/extension" if total > 0 and along_blade / total > 0.7 else "cut/beat/parry"})
    return {"frames_with_sword": int(found.sum()), "action_count": len(actions), "actions": actions,
            "max_tip_speed_mps": float(np.nanmax(tip_speed)) if found.any() else None,
            "tip_speed": tip_speed}


def analyze_bout(poses):
    if len(poses) < 2:
        return {"available": False,
                "message": "Bout analysis needs two people. Run the online FencingAI model with people = 2 (and sword for blade actions), or load a .pose.json that has two people."}
    if not all(p.world for p in poses[:2]):
        return {"available": False,
                "message": "This result is from the local model, which keeps the hips at the origin, so distance between fencers can't be measured. Use the online FencingAI model for bout analysis."}
    a, b = poses[0], poses[1]
    gap = sk.distance_between(a, b)
    fa, fb = footwork(a, b), footwork(b, a)
    sa, sb = sword_actions(a), sword_actions(b)

    dg = np.gradient(sk.smooth(fill_nan_1d(gap), 5), 1 / a.fps)
    closing = events_from_mask(dg < -0.5, a.fps, 0.2)
    opening = events_from_mask(dg > 0.5, a.fps, 0.2)

    people = []
    for idx, (p, fw, sw) in enumerate(((a, fa, sa), (b, fb, sb)), start=1):
        entry = {"person": idx, "footwork": fw["summary"], "steps": fw["steps"],
                 "charts": {"speed_mps": series(p, fw["speed"]), "toward_opponent_mps": series(p, fw["v_toward"])}}
        if sw:
            entry["sword"] = {k: v for k, v in sw.items() if k != "tip_speed"}
            entry["charts"]["sword_tip_speed_mps"] = series(p, sw["tip_speed"])
        else:
            entry["sword"] = None
        people.append(entry)

    notes = []
    if not (sa or sb):
        notes.append("No sword data in this result. Tick 'sword' when running the online model on a fencing clip to get blade actions.")
    if len(poses) > 2:
        notes.append(f"{len(poses)} people found; bout analysis uses person 1 and person 2 (left to right).")
    notes.append("Distance between people is estimated from one camera: good for trends (closing, opening), less exact than one person's own movement.")

    return clean({
        "available": True,
        "distance": {
            "min_m": float(np.nanmin(gap)), "max_m": float(np.nanmax(gap)), "mean_m": float(np.nanmean(gap)),
            "start_m": float(gap[np.argmax(~np.isnan(gap))]),
            "closest_t": t_of(a, int(np.nanargmin(gap))),
            "closing_phases": len(closing), "opening_phases": len(opening),
            "series": series(a, gap),
        },
        "people": people,
        "notes": notes,
        "metrics": {
            "bout_min_distance_m": float(np.nanmin(gap)),
            "bout_mean_distance_m": float(np.nanmean(gap)),
            "p1_lunges": fa["summary"]["counts"]["lunge"],
            "p2_lunges": fb["summary"]["counts"]["lunge"],
        },
    })
