"""Any sport: measurements that make sense for every movement. Also the building blocks for the other modules."""
import numpy as np

from ..movement import SIDES, pct

KEY, LABEL = "general", "Any sport"
EVENTS = {
    "movement": {"label": "General movement", "support": "basic", "filming_tip": "Film the whole body from the side, with the camera still."},
}
EVEN_MORE = "Use the FencingAI engine, and film the athlete moving through the picture."


def measure(report, event, profile):
    ranges(report)
    speed(report)
    hands(report)


def ranges(report, joints=("knee", "hip", "elbow", "shoulder")):
    """How far each joint moves: the 5th to 95th percentile, so one bad frame does not decide it."""
    for joint in joints:
        spans = {}
        for side in SIDES:
            x = report.move.angle(f"{side}_{joint}")
            spans[side] = pct(x, 95) - pct(x, 5)
        report.add(f"{joint}_range", f"{joint.capitalize()} range of motion", np.nanmean(list(spans.values())) if np.isfinite(list(spans.values())).any()
                   else None, "°", f"How many degrees the {joint}s bend and straighten in this clip, as the mean of both sides.", "joints",
                   sides=spans, digits=0)


def speed(report, label="Top speed"):
    m = report.move
    v = m.speeds()
    if v is None:
        reason = ("The local model does not measure movement across the ground." if not m.pose.world
                  else "The athlete moves too slowly across the ground to measure speed reliably.")
        report.withhold("top_speed", label, reason, EVEN_MORE)
        return None
    top = int(np.nanargmax(v))
    report.add("top_speed", label, v[top], "m/s", "The fastest half second of the hips along their path.", "speed", at=top, digits=2)
    report.add("average_speed", "Average speed", np.nanmean(v), "m/s", "The mean speed of the hips along their path.", "speed", digits=2)
    return v


def hand_speed(m, side):
    """Per-frame series shared by the chart and peak detector."""
    relative = m.pose.joint(f"{side}_hand") - m.pose.joint("pelvis")
    p = np.stack([m.smooth(relative[:, k]) for k in range(3)], 1)
    return np.linalg.norm(np.gradient(p, 1 / m.fps, axis=0), axis=1)


def hands(report):
    """Hand speed relative to the hips, so it works with both engines."""
    m, best = report.move, None
    for side in SIDES:
        v = hand_speed(m, side)
        if not np.isnan(v).all():
            i = int(np.nanargmax(v))
            if best is None or v[i] > best[0]:
                best = (float(v[i]), i, side)
    if best is None:
        report.withhold("hand_speed", "Peak hand speed", "The hands were not visible.", "Film with both hands in view.")
        return None
    report.add("hand_speed", f"Peak hand speed ({best[2]} hand)", best[0], "m/s", "The fastest measured hand movement relative to the hips. "
               "A faster moment may have occurred between frames.", "speed", confidence="low" if m.fps < 100 else "medium",
               why=f"At {m.fps:g} frames per second, a fast hand moves a long way between two frames." if m.fps < 100 else None, at=best[1])
    return best
