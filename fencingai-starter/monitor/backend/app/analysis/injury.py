"""Injury-risk alerts: knee valgus, knee past toe, left/right asymmetry, landing impact."""
import numpy as np

from .common import (J, clean, unit, events_from_mask, fill_nan_1d, floor, knee_angles, nanmed, nanpct,
                     series, sk, stance_axis, t_of)

# Thresholds. Distances are in meters (world or body space, both in meters).
VALGUS_LOW, VALGUS_MED, VALGUS_HIGH = 0.04, 0.06, 0.09      # knee inside the hip-ankle line
PAST_TOE_LOW, PAST_TOE_MED, PAST_TOE_HIGH = 0.05, 0.08, 0.12  # knee beyond the toes
ASYM_LOW, ASYM_MED, ASYM_HIGH = 10.0, 15.0, 25.0           # degrees difference between knees
LAND_LOW, LAND_MED, LAND_HIGH = 1.5, 2.2, 3.0              # downward hip speed, m/s


def _severity(v, low, med, high):
    if v >= high:
        return "high"
    if v >= med:
        return "medium"
    if v >= low:
        return "low"
    return None


def knee_valgus_offset(pose, side):
    """How far (m) the knee sits INSIDE the straight 3D hip->ankle line, toward the other knee.
    Positive = collapsing inward (valgus). Uses full 3D so a knee that moves forward in a lunge
    is not mistaken for one that caves inward."""
    hip, knee, ankle = (J(pose, f"{side}_{j}") for j in ("hip", "knee", "ankle"))
    other = J(pose, f"{'right' if side == 'left' else 'left'}_knee")
    leg = ankle - hip
    l2 = np.nansum(leg * leg, axis=1)
    l2 = np.where(l2 < 1e-9, np.nan, l2)
    off = knee - (hip + leg * (np.nansum((knee - hip) * leg, axis=1) / l2)[:, None])
    m = other - knee
    m = m - leg * (np.nansum(m * leg, axis=1) / l2)[:, None]
    return np.nansum(off * unit(m), axis=1)


def knee_past_toe(pose, side, direction=None):
    """How far (m) the knee is beyond the toes, measured forward along the stance line
    (direction), or along the foot if no direction is given."""
    foot, knee = floor(J(pose, f"{side}_foot")), floor(J(pose, f"{side}_knee"))
    if direction is None:
        ankle = floor(J(pose, f"{side}_ankle"))
        d = foot - ankle
        n = np.linalg.norm(d, axis=1, keepdims=True)
        d = d / np.where(n < 1e-6, 1, n)
    else:
        d = direction
    return np.nansum((knee - foot) * d, axis=1)


def _events(pose, signal, mask, low, med, high, kind, side, label, advice):
    out = []
    for a, b in events_from_mask(mask, pose.fps, min_len_s=0.1, gap_s=0.1):
        seg = signal[a:b]
        peak_i = a + int(np.nanargmax(seg))
        peak = float(signal[peak_i])
        sev = _severity(peak, low, med, high)
        if sev is None:
            continue
        out.append({"type": kind, "side": side, "severity": sev, "start_t": t_of(pose, a),
                    "end_t": t_of(pose, b - 1), "peak_t": t_of(pose, peak_i), "peak_value": peak,
                    "unit": "m" if kind != "landing_impact" else "m/s",
                    "message": f"{label} ({side}) at {t_of(pose, peak_i):.2f}s: {peak:.2f}"
                               + (" m" if kind != "landing_impact" else " m/s"),
                    "advice": advice})
    return out


def analyze_injury(pose, person=1):
    fps = pose.fps
    knees = knee_angles(pose)
    axis, front, _ = stance_axis(pose)
    alerts = []
    charts = {}

    # knee valgus (only count when the knee is bent, i.e. loaded)
    for side in ("left", "right"):
        v = sk.smooth(knee_valgus_offset(pose, side), 3)
        charts[f"{side}_knee_inward_m"] = series(pose, v)
        loaded = (knees[side] < 150) & pose.detected
        alerts += _events(pose, v, loaded & (v > VALGUS_LOW), VALGUS_LOW, VALGUS_MED, VALGUS_HIGH,
                          "knee_valgus", side, "Knee collapsing inward",
                          "Strengthen hips/glutes and practice landing with knees tracking over the toes.")

    # knee past toe
    # the back foot points across the strip, so "past the toes" only makes sense for the front foot
    for side in (front,):
        p = sk.smooth(knee_past_toe(pose, side, axis), 3)
        charts[f"{side}_knee_past_toe_m"] = series(pose, p)
        bent = (knees[side] < 135) & pose.detected
        alerts += _events(pose, p, bent & (p > PAST_TOE_LOW), PAST_TOE_LOW, PAST_TOE_MED, PAST_TOE_HIGH,
                          "knee_past_toe", side, "Front knee past the toes",
                          "Sit the hips back so the shin stays more vertical and the knee stays over the foot.")

    # left/right asymmetry: difference in knee bend while both are loaded
    diff = np.abs(knees["left"] - knees["right"])
    both_bent = ((knees["left"] < 150) | (knees["right"] < 150)) & pose.detected
    charts["knee_asymmetry_deg"] = series(pose, diff)
    asym_events = []
    for a, b in events_from_mask(both_bent & (diff > ASYM_LOW), fps, min_len_s=0.2, gap_s=0.15):
        seg = diff[a:b]
        pi = a + int(np.nanargmax(seg))
        peak = float(diff[pi])
        sev = _severity(peak, ASYM_LOW, ASYM_MED, ASYM_HIGH)
        weaker = "left" if knees["left"][pi] < knees["right"][pi] else "right"
        asym_events.append({"type": "asymmetry", "side": weaker, "severity": sev, "start_t": t_of(pose, a),
                            "end_t": t_of(pose, b - 1), "peak_t": t_of(pose, pi), "peak_value": peak, "unit": "deg",
                            "message": f"Left/right knee bend differs by {peak:.0f}° at {t_of(pose, pi):.2f}s ({weaker} knee more bent)",
                            "advice": "Check whether one leg is doing more work; train both sides evenly."})
    # asymmetry is common and expected in fencing (front vs back leg), so cap its severity at medium
    for e in asym_events:
        if e["severity"] == "high":
            e["severity"] = "medium"
            e["note"] = "Side-on sports like fencing naturally load the legs differently; treat as a watch item."
    alerts += asym_events
    asym_typical = nanmed(diff[both_bent]) if both_bent.any() else nanmed(diff[pose.detected])

    # landing impact: downward speed of the hips relative to the feet, then a sharp stop
    haf = sk.smooth(sk.height_above_feet(pose), 3)
    vy = np.gradient(fill_nan_1d(haf), 1 / fps)
    down = -vy
    charts["hip_down_speed_mps"] = series(pose, down)
    landings = []
    # a landing = downward speed peak followed within 0.3 s by upward/near-zero speed
    cand = np.zeros(len(down), bool)
    w = max(1, int(0.3 * fps))
    for i in range(1, len(down) - 1):
        if down[i] > LAND_LOW and down[i] >= down[i - 1] and down[i] >= down[i + 1]:
            after = down[i + 1:i + 1 + w]
            if len(after) and np.nanmin(after) < 0.3:
                cand[i] = True
    for i in np.where(cand)[0]:
        peak = float(down[i])
        sev = _severity(peak, LAND_LOW, LAND_MED, LAND_HIGH)
        landings.append({"type": "landing_impact", "side": None, "severity": sev, "start_t": t_of(pose, max(0, i - w)),
                         "end_t": t_of(pose, min(len(down) - 1, i + w)), "peak_t": t_of(pose, i), "peak_value": peak,
                         "unit": "m/s", "message": f"Hard landing / sudden stop at {t_of(pose, i):.2f}s: hips dropping {peak:.2f} m/s",
                         "advice": "Land softly: bend the knees and hips to absorb the impact."})
    alerts += landings

    alerts.sort(key=lambda e: e["start_t"])
    counts = {s: sum(1 for a in alerts if a["severity"] == s) for s in ("high", "medium", "low")}
    by_type = {}
    for a in alerts:
        by_type[a["type"]] = by_type.get(a["type"], 0) + 1
    risk = min(100, counts["high"] * 25 + counts["medium"] * 10 + counts["low"] * 3)
    level = "high" if counts["high"] else "medium" if counts["medium"] >= 2 else "low" if alerts else "none"
    return clean({
        "person": person,
        "risk_score": risk,
        "risk_level": level,
        "counts": counts,
        "by_type": by_type,
        "alerts": alerts,
        "summary": {
            "asymmetry_typical_deg": asym_typical,
            "max_down_speed_mps": float(np.nanmax(down)) if len(down) else None,
            "max_valgus_m": float(np.nanmax([np.nanmax(knee_valgus_offset(pose, s)) for s in ("left", "right")])),
        },
        "metrics": {
            "injury_alerts": len(alerts),
            "injury_high": counts["high"],
            "injury_risk_score": risk,
            "asymmetry_deg": asym_typical,
            "max_down_speed_mps": float(np.nanmax(down)) if len(down) else None,
        },
        "charts": charts,
        "thresholds": {
            "knee_valgus_m": [VALGUS_LOW, VALGUS_MED, VALGUS_HIGH],
            "knee_past_toe_m": [PAST_TOE_LOW, PAST_TOE_MED, PAST_TOE_HIGH],
            "asymmetry_deg": [ASYM_LOW, ASYM_MED, ASYM_HIGH],
            "landing_down_speed_mps": [LAND_LOW, LAND_MED, LAND_HIGH],
        },
    })
