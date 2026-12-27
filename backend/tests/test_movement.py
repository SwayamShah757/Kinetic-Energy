"""Measurements against a runner whose true values are known, and against a real FencingAI result."""
import copy
import json

import numpy as np
import pytest

from app import config, pose_engine, sports
from app.coach import unknown_numbers
from app.movement import Movement

from .runner import make


def analyze(raw, event="sprint", profile=None):
    out = sports.analyze("track_and_field", event, Movement(raw, profile), profile or {})
    return out, {m["key"]: m for m in out["metrics"]}, {f["key"] for f in out["findings"]}, {w["key"] for w in out["withheld"]}


@pytest.mark.parametrize("heading", [0, 50, 180])
@pytest.mark.parametrize("rate,speed", [(4.4, 9.0), (3.0, 4.0)])
def test_known_runner(heading, rate, speed):
    _, m, _, _ = analyze(make(step_rate=rate, speed=speed, heading=heading, noise=0.005))
    assert m["step_rate"]["value"] == pytest.approx(rate, rel=0.03)
    assert m["average_speed"]["value"] == pytest.approx(speed, rel=0.03)
    assert m["step_length"]["value"] == pytest.approx(speed / rate, rel=0.05)
    assert m["trunk_lean"]["value"] == pytest.approx(8, abs=1.5)
    assert m["knee_lift"]["value"] == pytest.approx(72, abs=3)
    assert m["knee_fold"]["value"] == pytest.approx(35, abs=4)
    assert m["vertical_bounce"]["value"] == pytest.approx(6, abs=2)


def test_findings_follow_the_fault():
    good, bad = analyze(make())[2], analyze(make(lift=40, lean=-10))[2]
    assert "good_knee_lift" in good and "low_knee_lift" not in good and "leaning_back" not in good
    assert {"low_knee_lift", "leaning_back"} <= bad


def test_distance_rules():
    found = analyze(make(step_rate=2.5, speed=3.0, lift=40, bounce=0.16), "distance")[2]
    assert {"low_step_rate", "high_bounce"} <= found
    assert "low_step_rate" not in analyze(make(step_rate=2.9, speed=3.0, lift=40), "distance")[2]


def test_findings_are_ranked_and_explained():
    out, *_ = analyze(make(lift=40, lean=-10))
    assert [f["rank"] for f in out["findings"]] == list(range(1, len(out["findings"]) + 1))
    for f in out["findings"]:
        assert f["what_we_saw"] and f["why_it_matters"] and f["confidence"] in ("low", "medium", "high")
        assert (f["basis"] == "published") == (f["source"] is not None)


def test_contact_time_needs_a_high_frame_rate():
    assert "contact_time" in analyze(make())[3]


def test_local_model_withholds_distance():
    out, m, _, withheld = analyze(make(space="body"))
    assert {"top_speed", "step_length", "vertical_bounce"} <= withheld
    assert m["step_rate"]["value"] == pytest.approx(4.4, rel=0.03)
    assert m["trunk_lean"]["value"] == pytest.approx(8, abs=1.5)
    assert out["quality"]["view"] == "side"


def test_front_view_lowers_confidence():
    out, m, *_ = analyze(make(view="front"))
    assert out["quality"]["view"] == "front" and m["trunk_lean"]["confidence"] == "low"


def test_missing_frames():
    raw = make()
    for f in raw["frames"][40:80]:
        f["detected"] = False
        del f["joints"], f["joints_2d"]
    out, *_ = analyze(raw)
    assert out["quality"]["overall"] == "low" and any(n["code"] == "ATHLETE_LOST" for n in out["quality"]["notes"])


def test_nobody_found():
    raw = make(seconds=1)
    for f in raw["frames"]:
        f["detected"] = False
        del f["joints"], f["joints_2d"]
    for sport in sports.catalog():
        for event in sport["events"]:
            assert sports.analyze(sport["key"], event["key"], Movement(raw), {})["metrics"] == []


@pytest.mark.parametrize("space", ["world", "body"])
@pytest.mark.parametrize("adaptive", ["none", "wheelchair", "leg_prosthesis"])
def test_every_event_gives_clean_json(space, adaptive):
    raw = make(space=space, noise=0.003)
    for sport in sports.catalog():
        for event in sport["events"]:
            out = sports.analyze(sport["key"], event["key"], Movement(raw, {"adaptive": adaptive}), {"adaptive": adaptive})
            json.dumps(out, allow_nan=False)
            keys = [m["key"] for m in out["metrics"]]
            assert len(keys) == len(set(keys)) and not set(keys) & {w["key"] for w in out["withheld"]}
            if adaptive != "none":
                assert out["findings"] == []


def test_wheelchair_push_rate():
    raw = make(speed=5.0, step_rate=2.0)            # both wrists together, one cycle a second
    names = raw["joint_names"]
    for f in raw["frames"]:
        hips = f["joints"][0]
        for side in ("left", "right"):
            f["joints"][names.index(f"{side}_wrist")] = [0.2, 0.8, hips[2] + 0.25 * np.sin(2 * np.pi * f["t"])]
    _, m, _, _ = analyze(raw, "sprint", {"adaptive": "wheelchair"})
    assert m["push_rate"]["value"] == pytest.approx(60, abs=4)
    assert not {"step_rate", "knee_lift"} & set(m)


def test_jump():
    raw = make(speed=6.0, seconds=3, lift=4, back=4, fold=168, bounce=0)      # gliding, so only the jump leaves the ground
    for f in raw["frames"]:
        air = f["t"] - 1.5
        extra = max(0.0, 3.0 * air - 4.905 * air ** 2) if air > 0 else 0       # up at 3 m/s: 0.61 s in the air, 0.46 m high
        for j in f["joints"]:
            j[1] += extra
    _, m, _, _ = analyze(raw, "long_jump")
    assert m["flight_time"]["value"] == pytest.approx(0.61, abs=0.15) and m["flight_time"]["confidence"] == "low"


def test_real_result_is_not_called_running():
    raw = json.loads((config.SKILL / "examples" / "example_result.pose.json").read_text())
    pose_engine.check(raw)
    out, m, _, withheld = analyze(raw)
    # This athlete moves slowly back and forth, so neither steps nor a top speed may be reported.
    assert {"step_rate", "top_speed"} <= withheld and "knee_lift" not in m and "trunk_lean" in m


@pytest.mark.parametrize("fps,frames", [(240, 120), (240, 121), (240, 60), (30, 15), (30, 16), (30, 3), (30, 2), (30, 1)])
def test_very_short_clips(fps, frames):
    out, *_ = analyze(make(fps=fps, seconds=(frames + 0.01) / fps))
    json.dumps(out, allow_nan=False)


def test_slow_motion_clock():
    raw = make(fps=240, seconds=2)
    slow = copy.deepcopy(raw)
    slow["video"].update(fps=30.0, duration_s=16.0)
    for f in slow["frames"]:
        f["t"] = f["t"] * 8
    fast = pose_engine.real_time(slow, 8)
    assert fast["video"]["fps"] == 240 and fast["frames"][-1]["t"] == pytest.approx(raw["frames"][-1]["t"], abs=1e-4)
    assert analyze(fast)[1]["step_rate"]["value"] == pytest.approx(4.4, rel=0.03)


@pytest.mark.parametrize("damage", [lambda d: d.pop("frames"), lambda d: d["frames"][3]["joints"].pop(), lambda d: d["video"].update(fps=0),
                                    lambda d: d["frames"][0]["joints"][0].__setitem__(0, float("nan")), lambda d: d.update(skeleton=[[0, 99]]),
                                    lambda d: d["coordinate_system"].update(space="?")])
def test_bad_pose_data_is_refused(damage):
    raw = make(seconds=1)
    damage(raw)
    with pytest.raises(pose_engine.PoseError):
        pose_engine.check(raw)


def test_unknown_numbers():
    known = {"a": 72.4, "text": "about 6 to 11"}
    assert unknown_numbers("1. Your lift is 72 degrees, near 11.", known) == []
    assert unknown_numbers("Your lift is 85 degrees and 72.9.", known) == ["85", "72.9"]
