"""Sport modules. To add a sport:

1. Copy general.py to <sport>.py. Set KEY, LABEL and EVENTS, and write measure(report, event, profile).
2. Add the module to MODULES below.

Nothing else changes: the API, storage, chat, progress and comparison read what the module returns.
"""
from ..errors import ApiError
from ..movement import Report
from . import general, track_and_field

MODULES = {m.KEY: m for m in (track_and_field, general)}
ADAPTIVE = {"none": "None", "wheelchair": "Wheelchair", "leg_prosthesis": "Leg prosthesis", "arm_prosthesis": "Arm prosthesis",
            "other": "Other"}
LIMB = {"leg_prosthesis": ("knee", "leg", "foot", "step", "bounce", "contact"), "arm_prosthesis": ("elbow", "hand", "arm")}


def catalog():
    return [{"key": m.KEY, "label": m.LABEL, "events": [
        {"key": k, "label": e["label"], "support": e["support"], "filming_tip": e["filming_tip"]} for k, e in m.EVENTS.items()]}
        for m in MODULES.values()]


def event_of(sport, event):
    module = MODULES.get(sport)
    if not module or event not in module.EVENTS:
        raise ApiError(400, "UNKNOWN_EVENT", "Unknown sport or event. GET /api/sports lists them.")
    return module.EVENTS[event]


def analyze(sport, event, move, profile):
    info = event_of(sport, event)
    report = Report(move)
    MODULES[sport].measure(report, event, profile)
    adaptive = profile.get("adaptive") or "none"
    if adaptive != "none":
        _adapt(report, adaptive)
    return {"sport": sport, "event": event, "event_label": info["label"], "support": info["support"], "quality": move.quality,
            "metrics": report.metrics, "withheld": report.withheld, "findings": report.ranked()}


def _adapt(report, adaptive):
    """Our guide values and the pose models come from able-bodied athletes, so they must not be used to judge para athletes."""
    report.move.quality["notes"].append({
        "code": "ADAPTIVE_ATHLETE", "message": "Pose models are less reliable for athletes with a prosthesis or a wheelchair, and the "
        "published guide values do not describe them. We show the measurements without grading them.",
        "how_to_fix": "Compare your own sessions over time, and check the skeleton against the video."})
    for m in report.metrics:
        if adaptive in ("wheelchair", "other") or any(word in m["key"] for word in LIMB.get(adaptive, ())):
            m["confidence"], m["confidence_reason"] = "low", "Pose models are not validated for this athlete's equipment."
    report.findings = [f for f in report.findings if f["basis"] == "own_measurement"]
