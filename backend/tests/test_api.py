"""The whole HTTP workflow, with a stand-in for the FencingAI server that speaks its documented protocol."""
import json
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi.testclient import TestClient

from app import auth, config, db, llm, pose_engine, video, worker
from app.main import app

from .runner import make

ADULT = {"password": "a-long-password", "name": "Test", "birth_year": 1990}


class FakeFencingAI(BaseHTTPRequestHandler):
    posts, polls, busy, fail = [], 0, 0, None

    def _send(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        cls = FakeFencingAI
        if self.path == "/v1/people":
            return self._send(200, {"people": [{"person": 1, "target": {"x": 0.5, "y": 0.5, "t": 1}, "box": [0, 0, 1, 1]}], "image_jpeg_base64": "/9j/"})
        if cls.busy:
            cls.busy -= 1
            return self._send(429, {"detail": "a job is running"})
        cls.posts.append(body)
        self._send(200, {"job_id": "job1", "status": "queued", "jobs_ahead": 0})

    def do_GET(self):
        cls = FakeFencingAI
        if self.path == "/v1/models":
            return self._send(200, {"models": [{"id": "fencingai", "available": True}]})
        if self.path == "/v1/usage":
            return self._send(200, {"remaining": 500})
        cls.polls += 1
        if cls.fail:
            return self._send(200, {"status": "error", "error": cls.fail})
        if cls.polls < 2:
            return self._send(200, {"status": "running", "progress": 0.5})
        self._send(200, {"status": "done", "result": make()})

    def log_message(self, *args):
        pass


@pytest.fixture
def client(tmp_path, monkeypatch):
    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeFencingAI)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    FakeFencingAI.posts, FakeFencingAI.polls, FakeFencingAI.busy, FakeFencingAI.fail = [], 0, 0, None
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "POSE_API_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(config, "POSE_API_KEY", "test-key")
    monkeypatch.setattr(config, "LLM_PROVIDER", "none")
    monkeypatch.setattr(pose_engine, "POLL_S", 0.01)
    auth._attempts.clear()
    with TestClient(app, base_url="http://testserver") as c:
        yield c
    server.shutdown()


def account(client, email="a@example.com", **extra):
    r = client.post("/api/auth/register", json={"email": email, **ADULT, **extra})
    client.cookies.clear()
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def clip(path, fps=30, seconds=2):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc=size=640x360:rate={fps}:duration={seconds}", "-pix_fmt", "yuv420p", str(path)], check=True)
    return path


def upload(client, me, path):
    with open(path, "rb") as f:
        return client.post("/api/videos", headers=me, files={"file": (path.name, f, "video/mp4")})


def wait(client, me, analysis_id):
    for _ in range(400):
        a = client.get(f"/api/analyses/{analysis_id}", headers=me).json()
        if a["status"] in ("done", "error"):
            return a
        time.sleep(0.05)
    raise AssertionError("the analysis did not finish")


def bring_in(client, me, raw=None, event="sprint"):
    r = client.post("/api/analyses/import", headers=me, data={"event": event}, files={"file": ("p.json", json.dumps(raw or make()))})
    assert r.status_code == 202, r.text
    return wait(client, me, r.json()["id"])


def test_full_workflow(client, tmp_path):
    me = account(client)
    assert len(client.get("/api/profile", headers=me).json()["open_questions"]) == 8
    r = client.patch("/api/profile", headers=me, json={"height_cm": 175, "level": "college", "coach_style": "direct"}).json()
    assert len(r["open_questions"]) == 5 and r["profile"]["height_cm"] == 175
    v = upload(client, me, clip(tmp_path / "run.mp4")).json()
    assert v["info"]["fps"] == 30 and v["info"]["width"] == 640
    assert client.get(v["url"], headers={**me, "Range": "bytes=0-99"}).status_code == 206
    assert client.get(f"/api/videos/{v['id']}/frame?t=1", headers=me).content[:2] == b"\xff\xd8"
    person = client.post(f"/api/videos/{v['id']}/people", headers=me, json={"t": 1, "engine": "fencingai"}).json()["people"][0]
    assert client.post(f"/api/videos/{v['id']}/people", headers=me, json={"t": 1}).status_code == 400     # the athlete must choose the online engine
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai", "target": person["target"], "start": 0.5})
    assert a.status_code == 202, a.text
    a = wait(client, me, a.json()["id"])
    assert a["status"] == "done", a["error"]
    sent = FakeFencingAI.posts[0]
    assert b'"x": 0.5' in sent and b'name="start"\r\n\r\n0.5' in sent and b"run.mp4" not in sent
    assert a["result"]["review"]["summary"] and "### Measurements" in a["result"]["review"]["detailed"]
    pose = client.get(a["pose_url"], headers=me).json()
    assert pose["joint_names"][0] == "pelvis" and len(pose["frames"]) == 120
    first = client.post("/api/chat", headers=me, json={"message": "What is my step rate?", "analysis_id": a["id"]}).json()
    assert "4.4" in first["answer"] and first["suggestions"]
    second = bring_in(client, me, make(lift=50))
    lift = next(c for c in second["result"]["changes"] if c["key"] == "knee_lift")
    assert lift["change"] < -10 and second["result"]["previous_analysis_id"] == a["id"]
    assert "Compared with" in client.post("/api/chat", headers=me, json={"message": "Am I improving?", "analysis_id": second["id"]}).json()["answer"]
    p = client.get("/api/progress?event=sprint", headers=me).json()
    assert p["sessions"] == 2 and all(len(s["points"]) == 2 for s in p["metrics"] if s["key"] == "knee_lift")
    c = client.get(f"/api/compare?a={second['id']}&b={a['id']}", headers=me).json()
    assert c["joint_angles"]["per_joint"] and not c["warnings"]
    assert len(client.get(f"/api/chat?analysis_id={a['id']}", headers=me).json()["messages"]) == 2


def test_users_cannot_see_each_other(client, tmp_path):
    one, two = account(client), account(client, "b@example.com")
    v = upload(client, one, clip(tmp_path / "x.mp4")).json()
    a = bring_in(client, one)
    for method, path in (("get", v["url"]), ("get", f"/api/videos/{v['id']}/frame"), ("delete", f"/api/videos/{v['id']}"), ("get", f"/api/analyses/{a['id']}"),
                         ("get", a["pose_url"]), ("delete", f"/api/analyses/{a['id']}"), ("get", f"/api/compare?a={a['id']}&b={a['id']}")):
        assert getattr(client, method)(path, headers=two).status_code == 404, path
        assert getattr(client, method)(path).status_code == 401, path
    assert client.post("/api/chat", headers=two, json={"message": "hi", "analysis_id": a["id"]}).status_code == 404
    assert client.post("/api/analyses", headers=two, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai"}).status_code == 404


def test_account_rules(client):
    year = time.gmtime().tm_year
    post = lambda **k: client.post("/api/auth/register", json={"email": "m@example.com", **ADULT, **k})  # noqa: E731
    assert post(birth_year=year - 10).json()["code"] == "AGE_NOT_SUPPORTED"
    assert post(birth_year=year - 15).json()["code"] == "GUARDIAN_REQUIRED"
    assert post(birth_year=year - 15, guardian_email="p@example.com", guardian_consent=True).json()["user"]["is_minor"]
    assert post().json()["code"] == "EMAIL_IN_USE"
    assert post(password="short").status_code == 400
    for _ in range(10):
        assert client.post("/api/auth/login", json={"email": "m@example.com", "password": "wrong"}).status_code == 401
    assert client.post("/api/auth/login", json={"email": "m@example.com", "password": "wrong"}).status_code == 429


def test_logout_and_delete_account(client, tmp_path):
    me = account(client)
    upload(client, me, clip(tmp_path / "x.mp4"))
    bring_in(client, me)
    assert list((tmp_path / "videos").iterdir()) and list((tmp_path / "poses").iterdir())
    assert client.delete("/api/me", headers=me).json() == {"ok": True}
    assert not list((tmp_path / "videos").iterdir()) and not list((tmp_path / "poses").iterdir())
    assert db.one("SELECT COUNT(*) AS n FROM analyses")["n"] == 0
    assert client.get("/api/me", headers=me).status_code == 401
    me = account(client)
    client.post("/api/auth/logout", headers=me)
    assert client.get("/api/me", headers=me).status_code == 401


def test_bad_uploads(client, tmp_path):
    me = account(client)
    fake = tmp_path / "fake.mp4"
    fake.write_text("not a video")
    assert upload(client, me, fake).json()["code"] == "NOT_A_VIDEO"
    playlist = tmp_path / "list.mp4"
    playlist.write_text("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n")
    assert upload(client, me, playlist).json()["code"] == "NOT_A_VIDEO"
    assert not list((tmp_path / "videos").iterdir())
    assert client.post("/api/analyses/import", headers=me, data={"event": "sprint"}, files={"file": ("p.json", "{}")}).json()["code"] == "NOT_POSE_DATA"


def test_clip_rules(client, tmp_path):
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    post = lambda **k: client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai", **k}).json()  # noqa: E731
    assert post(start=1.9)["code"] == "BAD_CLIP"
    assert post(high_fps=True)["code"] == "NOT_HIGH_FPS"
    assert post(target={"x": .5, "y": .5, "t": 0}, start=1)["code"] == "BAD_TARGET"
    assert post(event="chess")["code"] == "UNKNOWN_EVENT"
    assert post(engine="other")["code"] == "BAD_INPUT"


def test_slow_motion_sends_every_frame(client, tmp_path):
    me = account(client)
    v = upload(client, me, clip(tmp_path / "fast.mp4", fps=240, seconds=1)).json()
    assert v["high_fps_available"]
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai", "high_fps": True,
                                                       "target": {"x": .5, "y": .5, "t": 0.5}}).json()
    a = wait(client, me, a["id"])
    assert a["status"] == "done", a["error"]
    assert a["result"]["quality"]["analyzed_fps"] == 240
    sent = FakeFencingAI.posts[0]
    assert b'"t": 4.0' in sent
    out = tmp_path / "slow.mp4"
    video.stretch(tmp_path / "fast.mp4", out, 8, 0, 1)
    info = video.probe(out)
    assert info["fps"] == 30 and info["duration_s"] == pytest.approx(8, abs=0.1)


def test_remote_failure_reaches_the_user(client, tmp_path):
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    FakeFencingAI.fail = "nobody at that point"
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai"}).json()
    a = wait(client, me, a["id"])
    assert a["status"] == "error" and "nobody at that point" in a["error"]


def test_restart_continues_the_remote_job(client, tmp_path):
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    worker.stop()
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai"}).json()
    db.update("analyses", a["id"], status="running", remote_job_id="job1")
    worker.start()
    assert wait(client, me, a["id"])["status"] == "done"
    assert FakeFencingAI.posts == []


def test_videos_expire(client, tmp_path):
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    assert v["expires"] - v["created"] == pytest.approx(7 * 86400, abs=5)
    assert video.delete_expired() == 0
    db.update("videos", v["id"], expires=1)
    assert video.delete_expired() == 1
    assert not list((tmp_path / "videos").iterdir())
    assert client.get(v["url"], headers=me).json()["code"] == "VIDEO_DELETED"


def test_pain_gets_a_safety_answer(client):
    me = account(client)
    a = bring_in(client, me)
    for q in ("My knee hurts when I sprint", "Do I have shin splints?", "Is my hamstring torn?"):
        r = client.post("/api/chat", headers=me, json={"message": q, "analysis_id": a["id"]}).json()
        assert "cannot diagnose" in r["safety_notice"] and "professional" in r["answer"]


def test_language_model_guards(client, monkeypatch):
    monkeypatch.setattr(config, "LLM_PROVIDER", "openai_compatible")
    monkeypatch.setattr(config, "LLM_BASE_URL", "https://llm.example")
    monkeypatch.setattr(config, "LLM_MODEL", "m")
    monkeypatch.setattr(config, "LLM_API_KEY", "k")
    seen = []

    def answer(text):
        return lambda system, messages: seen.append(system + json.dumps(messages)) or text

    adult = account(client)
    client.patch("/api/profile", headers=adult, json={"goals": "run faster"})
    monkeypatch.setattr(llm, "ask", answer('{"summary": "Good session.", "detailed": "Keep going."}'))
    assert bring_in(client, adult)["result"]["review"]["written_by"] == "built_in" and not seen     # no opt-in, so nothing is sent
    client.patch("/api/profile", headers=adult, json={"share_with_ai": True})
    monkeypatch.setattr(llm, "ask", answer('{"summary": "Your knee lift is 99.7 degrees.", "detailed": "x"}'))
    assert bring_in(client, adult)["result"]["review"]["written_by"] == "built_in"
    monkeypatch.setattr(llm, "ask", answer('{"summary": "Good session.", "detailed": "Keep going."}'))
    a = bring_in(client, adult)
    assert a["result"]["review"]["written_by"] == "language_model"
    assert "run faster" in seen[-1] and "a@example.com" not in seen[-1] and "1990" not in seen[-1]
    monkeypatch.setattr(llm, "ask", answer("Elite athletes run 12.4 m/s."))
    assert client.post("/api/chat", headers=adult, json={"message": "hi", "analysis_id": a["id"]}).json()["unverified_numbers"] == ["12.4"]

    count = len(seen)
    minor = account(client, "kid@example.com", birth_year=time.gmtime().tm_year - 15, guardian_email="p@example.com", guardian_consent=True)
    client.patch("/api/profile", headers=minor, json={"share_with_ai": True})
    a = bring_in(client, minor)
    r = client.post("/api/chat", headers=minor, json={"message": "How sure are you?", "analysis_id": a["id"]}).json()
    assert r["answered_by"] == "built_in" and len(seen) == count


def test_service_endpoints(client):
    assert client.get("/health").json() == {"status": "ok"}
    assert "version" in client.get("/version").json()
    c = client.get("/api/config")
    assert c.json()["engines"]["fencingai"]["available"] and "test-key" not in c.text
    client.get("/health")
    assert "http_requests_total" in client.get("/metrics").text
    assert client.get("/api/nothing").status_code in (401, 404)
