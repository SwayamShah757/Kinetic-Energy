"""One test for each defect that the independent review of 27 December 2026 found, so that none of them comes back."""
import json
import time

import numpy as np
import pytest

from app import coach, config, pose_engine, worker
from app.movement import Movement, compare

from .runner import make
from .test_api import FakeFencingAI, account, bring_in, client, clip, upload, wait  # noqa: F401
from .test_movement import analyze


def move(raw, path):
    """Put the runner on another path: path(t) gives x, z and the heading in radians."""
    for f in raw["frames"]:
        x, z, a = path(f["t"])
        hips = f["joints"][0]
        turned = []
        for j in f["joints"]:
            dx, dz = j[0] - hips[0], j[2] - hips[2]
            turned.append([x + dx * np.cos(a) + dz * np.sin(a), j[1], z - dx * np.sin(a) + dz * np.cos(a)])
        f["joints"] = turned
    return raw


# ------------------------------------------------------------------ measurements
def test_track_bend():
    radius, speed = 36.8, 9.0
    raw = move(make(seconds=6), lambda t: (radius * (1 - np.cos(speed * t / radius)), radius * np.sin(speed * t / radius), speed * t / radius))
    _, m, found, _ = analyze(raw)
    assert m["average_speed"]["value"] == pytest.approx(9, rel=0.02) and m["trunk_lean"]["value"] == pytest.approx(8, abs=1.5)
    assert m["step_length"]["value"] == pytest.approx(9 / 4.4, rel=0.04) and "speed_fade" not in found


def test_turning_around():
    raw = move(make(seconds=10, speed=3.5, step_rate=2.9), lambda t: (0, 3.5 * min(t, 12 - t), 0 if t < 6 else np.pi))
    out, m, found, _ = analyze(raw, "distance")
    assert m["average_speed"]["value"] == pytest.approx(3.5, rel=0.08) and m["trunk_lean"]["value"] == pytest.approx(8, abs=2)
    assert "leaning_back" not in found and any(n["code"] == "DIRECTION_CHANGES" for n in out["quality"]["notes"])


@pytest.mark.parametrize("drift", [(0, -1.1), (1.1, 0)])
def test_slow_drift_is_not_travel(drift):
    raw = move(make(seconds=30, step_rate=2.8, lift=45), lambda t: (drift[0] * t / 30, drift[1] * t / 30, 0))
    _, m, found, withheld = analyze(raw, "distance")
    assert m["trunk_lean"]["value"] == pytest.approx(8, abs=1.5) and "top_speed" in withheld and "leaning_back" not in found


@pytest.mark.parametrize("space", ["world", "body"])
def test_walkers_are_not_graded_as_runners(space):
    walker = make(step_rate=1.9, speed=1.4, lift=25, back=20, fold=120, seconds=10, space=space)
    for event in ("distance", "sprint"):
        out, _, found, _ = analyze(walker, event)
        assert not {"low_step_rate", "low_knee_lift"} & found
        assert any(n["code"] == "LOOKS_LIKE_WALKING" for n in out["quality"]["notes"])


def test_tracking_gap_is_not_a_long_step():
    raw = make(seconds=8)
    for f in raw["frames"][100:110]:
        f["detected"] = False
        del f["joints"], f["joints_2d"]
    _, m, found, _ = analyze(raw)
    assert m["step_rate"]["value"] == pytest.approx(4.4, rel=0.02) and "uneven_rhythm" not in found


def test_few_frames_do_not_invent_a_fault():
    _, m, found, withheld = analyze(make(fps=10))
    assert "low_knee_lift" not in found and "knee_lift" in withheld and "knee_lift" not in m


def test_high_jump_does_not_time_the_mat():
    raw = make(speed=5, seconds=4, lift=4, back=4, fold=168, bounce=0)
    for f in raw["frames"]:
        air = f["t"] - 1.5
        up = max(0.7 if air > 0.56 else 0, 4 * air - 4.905 * air ** 2) if air > 0 else 0
        for j in f["joints"]:
            j[1] += up
    _, m, _, withheld = analyze(raw, "high_jump")
    assert "flight_time" in withheld and m["jump_rise"]["value"] == pytest.approx(81, abs=15)


def test_the_same_technique_compares_as_equal():
    for other in (make(seconds=6), make(seconds=8)):
        out = compare(make(seconds=4), other)
        assert out["method"] == "mean_stride" and all(v["mean_diff_deg"] < 2 for v in out["per_joint"].values())
    changed = compare(make(), make(lift=45))["per_joint"]
    assert changed["left_hip"]["mean_diff_deg"] > 4


# ------------------------------------------------------------------ chat
@pytest.mark.parametrize("text", ["I twisted my ankle yesterday. Can I still train?", "I pulled my hamstring, which exercises can I do?",
                                  "Can I train with a broken toe?", "My calf is tight", "my foot is numb"])
def test_injury_words(text):
    assert coach.PAIN.search(text)


@pytest.mark.parametrize("text", ["What do these numbers mean?", "What is the number of steps I take?", "Can you give me feedback?", "What does my knee lift mean?",
                                  "How do I pull my knees up faster?", "Did I break my record?"])
def test_ordinary_words(text):
    assert not coach.PAIN.search(text)


def test_chat_understands_common_questions(client):  # noqa: F811
    me = account(client)
    a = bring_in(client, me, make(lift=45))

    def ask(text):
        return client.post("/api/chat", headers=me, json={"message": text, "analysis_id": a["id"]}).json()["answer"]

    for general in ("How should I warm up?", "What should I eat for breakfast?", "What should I do before a race?"):
        assert "general training question" in ask(general), general
    for advice in ("Can you give me feedback?", "How can I get faster?", "How do I improve?"):
        assert "Low knee lift" in ask(advice), advice
    assert ask("What is my knee lift?").startswith("Knee lift: 44") or ask("What is my knee lift?").startswith("Knee lift: 45")
    assert "A-skips" in ask("Which drills will help me?")


# ------------------------------------------------------------------ jobs, limits, privacy
def test_times_count_from_the_start_of_the_video(client, tmp_path):  # noqa: F811
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4", seconds=4)).json()
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai", "start": 2}).json()
    a = wait(client, me, a["id"])
    assert a["clip_start_s"] == 2 and all(m["at_s"] >= 2 for m in a["result"]["metrics"] if m["at_s"] is not None)


def test_deleting_the_account_stops_the_job(client, tmp_path, monkeypatch):  # noqa: F811
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()

    def slow(*args):
        time.sleep(0.6)
        return make()
    monkeypatch.setattr(pose_engine, "run", slow)
    client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai"})
    time.sleep(0.2)
    client.delete("/api/me", headers=me)
    time.sleep(1)
    assert not list((tmp_path / "poses").iterdir()) and not list((tmp_path / "videos").iterdir()) and worker.alive()


def test_worker_survives_a_database_error(client, monkeypatch):  # noqa: F811
    me, real, state = account(client), worker.process, {"broken": True}

    def broken(job):
        if state.pop("broken", None):
            raise RuntimeError("database is locked")
        real(job)
    monkeypatch.setattr(worker, "process", broken)
    assert bring_in(client, me)["status"] == "done" and client.get("/health").status_code == 200


def test_deleting_does_not_give_a_new_quota(client, monkeypatch):  # noqa: F811
    monkeypatch.setattr(config, "MAX_ANALYSES_PER_DAY", 2)
    me = account(client)
    for _ in range(2):
        client.delete(f"/api/analyses/{bring_in(client, me)['id']}", headers=me)
    r = client.post("/api/analyses/import", headers=me, data={"event": "sprint"}, files={"file": ("p.json", json.dumps(make()))})
    assert r.json()["code"] == "DAILY_LIMIT"


def test_a_lost_connection_does_not_submit_twice(client, tmp_path, monkeypatch):  # noqa: F811
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    monkeypatch.setattr(config, "POSE_TIMEOUT_S", 1)
    monkeypatch.setattr(FakeFencingAI, "do_GET", lambda self: self._send(503, {"detail": "down"}))
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai"}).json()
    a = wait(client, me, a["id"])
    assert a["status"] == "error" and "retry" in a["error"]
    monkeypatch.undo()
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)       # undo also cleared the fixture's settings, so set what this job needs
    monkeypatch.setattr(pose_engine, "_run_fencingai", lambda path, options, progress, saved, on_job: make() if saved == "job1" else pytest.fail("sent again"))
    assert client.post(f"/api/analyses/{a['id']}/retry", headers=me).status_code == 202
    assert wait(client, me, a["id"])["status"] == "done" and len(FakeFencingAI.posts) == 1


def test_leftover_files_go_at_the_next_start(client, tmp_path):  # noqa: F811
    worker.stop()
    for name in ("tmp/slow.mp4", "poses/orphan.json", "videos/orphan.play.mp4"):
        (tmp_path / name).write_text("x")
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    worker.start()
    assert not list((tmp_path / "tmp").iterdir()) and not list((tmp_path / "poses").iterdir())
    assert [p.name for p in (tmp_path / "videos").iterdir()] == [f"{v['id']}.mp4"]


def test_limits_on_requests(client, monkeypatch, tmp_path):  # noqa: F811
    assert client.post("/api/auth/login", content=iter([b"x" * 1000]), headers={"Content-Type": "application/json"}).status_code == 411
    codes = [client.post("/api/auth/login", json={"email": f"{i}@example.com", "password": "guess"}).status_code for i in range(51)]
    assert codes[0] == 401 and codes[-1] == 429
    monkeypatch.setattr(config, "MAX_VIDEOS", 1)
    me, path = account(client), clip(tmp_path / "x.mp4")
    assert upload(client, me, path).status_code == 201 and upload(client, me, path).json()["code"] == "STORAGE_FULL"


def test_status_is_asked_once(monkeypatch):
    calls = []
    monkeypatch.setattr(pose_engine, "_status", None)
    monkeypatch.setattr(pose_engine, "_ask_status", lambda: calls.append(1) or {"ok": True})
    assert all(pose_engine.status() == {"ok": True} for _ in range(5)) and len(calls) == 1


def test_nobody_in_the_video_is_an_error(client):  # noqa: F811
    raw = make(seconds=1)
    for f in raw["frames"]:
        f["detected"] = False
        del f["joints"], f["joints_2d"]
    a = bring_in(client, account(client), raw)
    assert a["status"] == "error" and "Nobody was found" in a["error"]


def test_real_example_moves_too_slowly_for_speed():
    raw = json.loads((config.SKILL / "examples" / "example_result.pose.json").read_text())
    assert not Movement(raw).travels
