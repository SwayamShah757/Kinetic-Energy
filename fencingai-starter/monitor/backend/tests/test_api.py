"""Backend tests against the example pose JSON. Uses a stub skill dir; never calls the real API."""
import io
import json
import os
import shutil
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EX = ROOT / "examples"

# stub skill dir: real sportkit + local script copies, stub pose3d.py, no key
STUB = Path("/tmp/fai-skill-stub")
(STUB / "scripts").mkdir(parents=True, exist_ok=True)
SRC = Path("/workspace/fencingai/scripts_src/scripts")
for n in ("sportkit.py", "pose3d_local.py"):
    shutil.copy(SRC / n, STUB / "scripts" / n)
os.environ["SKILL_DIR"] = str(STUB)
os.environ["STUB_EXAMPLES"] = str(EX)
os.environ["MONITOR_DATA_DIR"] = "/tmp/fai-test-data"
shutil.rmtree("/tmp/fai-test-data", ignore_errors=True)
os.environ.pop("POSE_API_KEY", None)

from fastapi.testclient import TestClient  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)


def test_health():
    h = client.get("/api/health").json()
    assert h["ok"] and h["skill_found"] and h["online_script"]
    assert h["env_file_present"] is False


def test_example_report():
    r = client.get("/api/example").json()
    rep = r["report"]
    assert rep["people_count"] == 1
    c = rep["people"][0]["coach"]
    assert {f["id"] for f in c["flags"]} == {"stance_width", "knee_over_toe", "back_posture", "lunges"}
    assert 3 <= c["metrics"]["lunge_count"] <= 8
    inj = rep["people"][0]["injury"]
    assert all("severity" in a and "start_t" in a for a in inj["alerts"])
    assert rep["bout"]["available"] is False
    json.dumps(rep)  # JSON safe (no NaN)
    s = client.get(f"/api/analysis/{r['analysis_id']}/skeleton?frame=250").json()
    assert len(s["joints_2d"]) == 24 and s["frame"] == 250


def test_upload_pose_and_bout():
    data = (EX / "synthetic_bout_two_people.pose.json").read_bytes()
    r = client.post("/api/upload", files={"file": ("bout.pose.json", io.BytesIO(data), "application/json")}).json()
    assert r["kind"] == "pose"
    b = r["report"]["bout"]
    assert b["available"] and b["distance"]["min_m"] < b["distance"]["max_m"]
    assert len(b["people"]) == 2 and b["people"][0]["sword"]["action_count"] >= 1
    bad = client.post("/api/upload", files={"file": ("x.pose.json", io.BytesIO(b"{}"), "application/json")})
    assert bad.status_code == 400


def _wait(job):
    for _ in range(100):
        j = client.get(f"/api/jobs/{job}").json()
        if j["status"] != "running":
            return j
        time.sleep(0.1)
    raise AssertionError("job timeout")


def test_video_flow_price_confirm_and_run():
    up = client.post("/api/upload", files={"file": ("clip.mp4", io.BytesIO(b"fake video bytes"), "video/mp4")}).json()
    assert up["kind"] == "video" and "recommendation" in up
    p = client.post("/api/price", json={"upload_id": up["upload_id"], "fps": 15, "people": "2", "sword": True, "end": 12}).json()
    assert p["price"]["tokens"] > 0 and p["price"].get("stub") is True
    no = client.post("/api/run", json={"upload_id": up["upload_id"], "model": "online", "confirm": False})
    assert no.status_code == 400
    ok = client.post("/api/run", json={"upload_id": up["upload_id"], "model": "online", "confirm": True, "people": "2"}).json()
    j = _wait(ok["job_id"])
    assert j["status"] == "done", j
    assert j["report"]["bout"]["available"]
    ok = client.post("/api/run", json={"upload_id": up["upload_id"], "model": "local"}).json()
    j = _wait(ok["job_id"])
    # the real local script runs but has no real video: it must fail cleanly, not crash the server
    assert j["status"] in ("done", "error")


def test_dashboard():
    r = client.get("/api/example").json()
    for i in range(3):
        s = client.post("/api/sessions", json={"analysis_id": r["analysis_id"], "athlete": "Test Athlete", "title": f"s{i}"})
        assert s.status_code == 200
    ath = client.get("/api/athletes").json()
    a = [x for x in ath if x["name"] == "Test Athlete"][0]
    assert a["sessions"] == 3
    d = client.get(f"/api/athletes/{a['id']}/sessions").json()
    assert len(d["sessions"]) == 3 and len(d["trends"]["stance_width_ratio"]) == 3
    sid = d["sessions"][0]["id"]
    assert client.get(f"/api/sessions/{sid}/report").status_code == 200
    assert client.delete(f"/api/sessions/{sid}").status_code == 200
