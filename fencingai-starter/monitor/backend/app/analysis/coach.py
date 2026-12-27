"""Technique coach: stance, knee-over-toe, back posture, lunges and recovery."""
import numpy as np

from .common import (J, clean, events_from_mask, fill_nan_1d, floor, knee_angles, nanmed, nanpct,
                     series, sk, stance_axis, t_of, trunk_lean_deg)

# ---- thresholds (ratios are divided by leg length so they work for any body size) ----
STANCE_NARROW = 0.55      # en-garde feet closer than ~0.55 leg lengths: unstable, short steps
STANCE_WIDE = 1.25        # wider than ~1.25 leg lengths while "in guard": slow to move
STANCE_GOOD = (0.65, 1.10)  # classic en garde is roughly 1 to 1.5 shoulder widths ~ 0.7-1.0 leg lengths
KNEE_PAST_TOE_M = 0.05     # front knee more than 5 cm past the toes in a deep bend: knee takes extra load
TRUNK_LEAN_WATCH = 20.0   # degrees from vertical
TRUNK_LEAN_FLAG = 30.0
LUNGE_DEPTH_SHALLOW = 0.05   # hips drop less than 5% of leg length: shallow (a fencing lunge usually drops ~5-15%)
LUNGE_DEPTH_DEEP = 0.30      # hips drop more than 30% of leg length: very low, hard to recover
RECOVERY_SLOW_S = 1.2        # longer than this to stand back up after a lunge


LUNGE_ENTER_DEG = 125     # front knee bent below this = bottom of a lunge / deep bend
LUNGE_EXIT_DEG = 140      # straightened back above this = lunge finished


def detect_lunges(pose, front):
    """Lunges = dips of the front knee below LUNGE_ENTER_DEG; the lunge ends when the knee
    straightens past LUNGE_EXIT_DEG (hysteresis stops small wobbles counting twice).
    Returns [(start, bottom, end)], knees, spread."""
    knees = knee_angles(pose)
    fk = fill_nan_1d(knees[front])
    spread = fill_nan_1d(np.linalg.norm(floor(J(pose, "left_ankle") - J(pose, "right_ankle")), axis=1))
    base_knee = nanpct(fk, 85)
    enter = min(LUNGE_ENTER_DEG, base_knee - 20)
    exit_ = min(LUNGE_EXIT_DEG, base_knee - 10)
    n = len(fk)
    out, i = [], 0
    while i < n:
        if fk[i] < enter:
            b = i
            j = i
            while j < n and fk[j] < exit_:
                if fk[j] < fk[b]:
                    b = j
                j += 1
            e = min(j, n - 1)
            s = i
            while s > 0 and fk[s] < exit_:
                s -= 1
            if (e - s) >= max(2, int(0.1 * pose.fps)):
                out.append((s, b, e))
            i = j + 1
        else:
            i += 1
    return out, knees, spread


def analyze_coach(pose, person=1):
    fps = pose.fps
    leg = sk.body_scale(pose)
    axis, front, confident = stance_axis(pose)
    back = "right" if front == "left" else "left"
    lunges, knees, spread = detect_lunges(pose, front)
    lunge_mask = np.zeros(len(pose), bool)
    for s, b, e in lunges:
        lunge_mask[max(0, s - 2):e + 3] = True

    flags = []

    # 1. stance width while in guard (moving slowly, not lunging)
    ratio = spread / leg
    if pose.world:
        moving = sk.smooth(_floor_speed(pose), 5) > 0.6
    else:
        moving = np.zeros(len(pose), bool)
    guard = ~lunge_mask & ~moving & pose.detected
    if guard.sum() < 0.1 * len(pose):
        guard = ~lunge_mask & pose.detected
    stance = nanmed(ratio[guard])
    if np.isnan(stance):
        status, msg = "info", "Could not measure stance width."
    elif stance < STANCE_NARROW:
        status, msg = "flag", f"Stance is narrow ({stance:.2f} x leg length). Widen the feet to about 0.7-1.0 for a stable en garde."
    elif stance > STANCE_WIDE:
        status, msg = "watch", f"Stance is wide ({stance:.2f} x leg length). A narrower guard is quicker to move from."
    elif STANCE_GOOD[0] <= stance <= STANCE_GOOD[1]:
        status, msg = "good", f"Stance width looks solid ({stance:.2f} x leg length)."
    else:
        status, msg = "good", f"Stance width is acceptable ({stance:.2f} x leg length)."
    flags.append({"id": "stance_width", "title": "En garde stance width", "status": status, "message": msg,
                  "value": stance, "unit": "x leg length", "good_range": list(STANCE_GOOD)})

    # 2. knee over toe: front knee past the front toes, measured along the stance line, during bent-knee frames
    fa, ff, fk_j = floor(J(pose, f"{front}_ankle")), floor(J(pose, f"{front}_foot")), floor(J(pose, f"{front}_knee"))
    toe_dir = ff - fa
    tn = np.linalg.norm(toe_dir, axis=1, keepdims=True)
    toe_dir = np.where(tn < 1e-6, axis, toe_dir / np.where(tn < 1e-6, 1, tn))
    past = np.nansum((fk_j - ff) * axis, axis=1)          # >0: knee is beyond the toes, along the stance line
    bent = (knees[front] < 130) & pose.detected
    kot = nanpct(past[bent], 90) if bent.sum() >= 3 else nanmed(past[pose.detected])
    kot_ratio = kot / leg if not np.isnan(kot) else float("nan")
    if np.isnan(kot):
        status, msg = "info", "Could not measure knee position."
    elif kot > KNEE_PAST_TOE_M:
        status, msg = "flag", f"The front ({front}) knee travels {kot*100:.0f} cm past the toes in deep bends. Keep the knee stacked over the ankle."
    elif kot > 0.0:
        status, msg = "watch", f"The front ({front}) knee goes slightly past the toes ({kot*100:.0f} cm) in deep bends."
    else:
        status, msg = "good", f"The front ({front}) knee stays behind the toes in deep bends."
    flags.append({"id": "knee_over_toe", "title": "Knee over toe (front leg)", "status": status, "message": msg,
                  "value": kot, "unit": "m past toes", "ratio": kot_ratio})

    # 3. back posture
    lean = trunk_lean_deg(pose)
    ml = nanmed(lean[pose.detected])
    p90 = nanpct(lean[pose.detected], 90)
    if np.isnan(ml):
        status, msg = "info", "Could not measure posture."
    elif p90 > TRUNK_LEAN_FLAG:
        status, msg = "flag", f"The upper body leans {p90:.0f}° from vertical at times. Stay tall and balanced."
    elif p90 > TRUNK_LEAN_WATCH:
        status, msg = "watch", f"Some forward/side lean ({p90:.0f}° from vertical). Try to keep the torso upright."
    else:
        status, msg = "good", f"Upper body stays upright (typical lean {ml:.0f}°)."
    flags.append({"id": "back_posture", "title": "Back posture", "status": status, "message": msg,
                  "value": ml, "unit": "deg from vertical", "p90": p90})

    # 4. lunges: depth and recovery
    haf = sk.smooth(sk.height_above_feet(pose), 3)
    stand = nanpct(haf, 90)
    lunge_list = []
    for idx, (s, b, e) in enumerate(lunges):
        depth = (stand - np.nanmin(haf[s:e + 1])) / leg
        # recovery: from the end of the lunge until hips are back within 3% of standing height
        fk = fill_nan_1d(knees[front])
        guard_knee = nanpct(fk, 85)
        limit = min(len(fk) - 1, b + int(3 * fps))
        if idx + 1 < len(lunges):
            limit = min(limit, lunges[idx + 1][0])
        rec_end = None
        for i in range(b, limit + 1):
            if fk[i] >= guard_knee - 8:
                rec_end = i
                break
        rec = (rec_end - b) / fps if rec_end is not None else None
        chained = rec_end is None and idx + 1 < len(lunges)
        notes = []
        if depth < LUNGE_DEPTH_SHALLOW:
            notes.append("shallow")
        if depth > LUNGE_DEPTH_DEEP:
            notes.append("very deep")
        if rec is not None and rec > RECOVERY_SLOW_S:
            notes.append("slow recovery")
        if rec is None and not chained:
            notes.append("did not fully recover in clip")
        if chained:
            notes.append("still bent when the next lunge began")
        lunge_list.append({"start_t": t_of(pose, s), "bottom_t": t_of(pose, b), "end_t": t_of(pose, e),
                           "depth_ratio": depth, "depth_m": depth * leg,
                           "front_knee_min_deg": float(np.nanmin(knees[front][s:e + 1])),
                           "recovery_s": rec, "notes": notes})
    if lunge_list:
        depths = [l["depth_ratio"] for l in lunge_list]
        recs = [l["recovery_s"] for l in lunge_list if l["recovery_s"] is not None]
        md, mr = float(np.median(depths)), (float(np.median(recs)) if recs else None)
        problems = sum(1 for l in lunge_list if l["notes"])
        if md < LUNGE_DEPTH_SHALLOW:
            status, msg = "watch", f"{len(lunge_list)} lunge(s), but shallow (hips drop {md*100:.0f}% of leg length)."
        elif problems > len(lunge_list) / 2:
            status, msg = "watch", f"{len(lunge_list)} lunge(s); {problems} had a note (depth or recovery)."
        else:
            status, msg = "good", f"{len(lunge_list)} lunge(s), typical depth {md*100:.0f}% of leg length" + (f", recovery {mr:.2f} s." if mr else ".")
    else:
        md, mr = None, None
        status, msg = "info", "No lunges detected in this clip."
    flags.append({"id": "lunges", "title": "Lunge depth & recovery", "status": status, "message": msg,
                  "value": md, "unit": "depth / leg length", "recovery_s": mr, "count": len(lunge_list)})

    score = _score(flags)
    return clean({
        "person": person,
        "front_leg": front,
        "front_leg_confident": confident,
        "leg_length_m": leg,
        "score": score,
        "flags": flags,
        "lunges": lunge_list,
        "metrics": {
            "stance_width_ratio": stance,
            "knee_past_toe_m": kot,
            "trunk_lean_deg": ml,
            "lunge_count": len(lunge_list),
            "lunge_depth_ratio": md,
            "recovery_s": mr,
        },
        "charts": {
            "front_knee_deg": series(pose, knees[front]),
            "back_knee_deg": series(pose, knees[back]),
            "stance_width_ratio": series(pose, ratio),
            "hip_height_above_feet": series(pose, haf),
            "trunk_lean_deg": series(pose, lean),
        },
    })


def _floor_speed(pose):
    from .common import hip_floor_speed
    return hip_floor_speed(pose)


def _score(flags):
    pts = {"good": 100, "watch": 65, "flag": 30, "info": 80}
    return int(round(np.mean([pts[f["status"]] for f in flags])))
