"""One test for each point of the account, upload and retention review of 27 December 2026 (project-management/HANDOFF.md)."""
import json
import stat
import subprocess
import sys
import time

import pytest
import starlette.formparsers
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import auth, config, db, pose_engine, video, worker
from app.main import app
from app.public_files import PublicFiles

from .runner import make
from .test_api import FakeFencingAI, account, bring_in, client, clip, upload, wait  # noqa: F401


def user_id(client, me):  # noqa: F811
    return client.get("/api/me", headers=me).json()["user"]["id"]


def import_pose(client, me, raw):  # noqa: F811
    return client.post("/api/analyses/import", headers=me, data={"event": "sprint"}, files={"file": ("p.json", raw)})


def test_1_hidden_files_are_not_public(tmp_path):
    (tmp_path / "nested" / ".git").mkdir(parents=True)
    for name in ("index.html", "app.js", ".env", "nested/.env", "nested/.git/config", "nested/page.html"):
        (tmp_path / name).write_text("x")
    site = FastAPI()
    site.mount("/", PublicFiles(directory=tmp_path, html=True))
    get = TestClient(site).get
    assert [get(p).status_code for p in ("/", "/app.js", "/nested/page.html")] == [200, 200, 200]
    for p in ("/.env", "/nested/.env", "/nested/.git/config", "/%2eenv", "/nested/..%2f.env", "/nested//.env"):
        assert get(p).status_code == 404, p
    assert all(isinstance(r.app, PublicFiles) for r in app.routes if r.name in ("dev", "frontend"))


def test_2_the_place_is_removed_from_a_video(client, tmp_path):  # noqa: F811
    plain, phone = clip(tmp_path / "plain.mp4"), tmp_path / "phone.mov"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-display_rotation", "90", "-i", str(plain), "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "copy",
                    "-metadata", "location=+37.0000-122.0000/", str(phone)], check=True)
    assert b"+37.0000" in phone.read_bytes()
    me = account(client)
    v = upload(client, me, phone).json()
    assert (v["info"]["width"], v["info"]["height"]) == (360, 640)          # still turned the right way
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai"}).json()
    assert wait(client, me, a["id"])["status"] == "done"
    assert b"+37.0000" not in FakeFencingAI.posts[0] and b"+37.0000" not in client.get(v["url"], headers=me).content
    assert not [f for f in (tmp_path / "videos").iterdir() if b"+37.0000" in f.read_bytes()]


def test_3_deleted_text_leaves_the_database_files(client, tmp_path):  # noqa: F811
    me = account(client, "erase-marker@example.com")
    client.patch("/api/profile", headers=me, json={"goals": "GOALMARKER"})
    client.post("/api/chat", headers=me, json={"message": "CHATMARKER my knee hurts"})
    a, uid = bring_in(client, me), user_id(client, me)

    def on_disk(text):
        return any(text.encode() in f.read_bytes() for f in tmp_path.glob("app.db*"))
    assert on_disk("CHATMARKER") and on_disk("GOALMARKER") and on_disk(uid)
    client.delete("/api/chat", headers=me)
    assert not on_disk("CHATMARKER") and client.get("/api/chat", headers=me).json()["messages"] == []
    client.delete("/api/me", headers=me)
    assert not any(on_disk(t) for t in ("erase-marker@", "GOALMARKER", uid, a["id"]))
    assert db.one("SELECT COUNT(*) AS n FROM usage")["n"] == 1              # the server's daily total is still correct


def test_4_an_expired_video_is_gone_at_once(client, tmp_path):  # noqa: F811
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    db.update("videos", v["id"], expires=db.now() - 1)
    assert client.get(v["url"], headers=me).status_code == 410
    assert client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "fencingai"}).status_code == 410
    shown = client.get("/api/videos", headers=me).json()["videos"][0]
    assert shown["deleted"] and shown["url"] is None


def test_5_a_stranger_cannot_send_a_large_file(client, monkeypatch):  # noqa: F811
    read = []
    monkeypatch.setattr(starlette.formparsers.MultiPartParser, "parse", lambda self: read.append(1))
    for path in ("/api/videos", "/api/analyses/import"):
        r = client.post(path, files={"file": ("a.mp4", b"x" * 1_000_000)})
        assert r.status_code == 401 and r.json()["code"] == "NOT_LOGGED_IN"
    assert not read


def test_6_guesses_from_many_addresses(client):  # noqa: F811
    account(client, "target@example.com")
    auth._known.clear()

    def login(address, password):
        return TestClient(app, client=(address, 1)).post("/api/auth/login", json={"email": "target@example.com", "password": password}).status_code
    assert login("10.0.0.1", "a-long-password") == 200                      # the athlete's own address
    codes = [login(f"10.0.1.{n // 9}", "wrong") for n in range(40)]
    assert codes.count(401) == 30 and codes[-1] == 429
    assert login("10.0.2.1", "a-long-password") == 429 and login("10.0.0.1", "a-long-password") == 200


def test_6b_correct_logins_do_not_count(client):  # noqa: F811
    account(client)
    assert {client.post("/api/auth/login", json={"email": "a@example.com", "password": "a-long-password"}).status_code for _ in range(15)} == {200}


def test_7_pose_files_use_the_storage_limit(client, monkeypatch):  # noqa: F811
    me = account(client)
    monkeypatch.setattr(config, "MAX_STORAGE_MB", 1)
    big = make(seconds=1)
    big["padding"] = "x" * 700_000
    assert import_pose(client, me, json.dumps(big)).status_code == 202
    assert import_pose(client, me, json.dumps(big)).json()["code"] == "STORAGE_FULL"
    monkeypatch.setattr(config, "MAX_STORAGE_MB", 100)
    monkeypatch.setattr(config, "MIN_FREE_DISK_MB", 10 ** 9)
    assert import_pose(client, me, json.dumps(big)).json()["code"] == "SERVER_FULL"


def test_8_costly_requests_have_a_limit(client, tmp_path, monkeypatch):  # noqa: F811
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4", seconds=1)).json()
    monkeypatch.setattr(video, "frame_jpeg", lambda *args: b"")
    assert [import_pose(client, me, "[").status_code for _ in range(41)][-2:] == [400, 429]
    assert [client.get(f"/api/videos/{v['id']}/frame", headers=me).status_code for _ in range(241)][-2:] == [200, 429]
    assert [client.post(f"/api/videos/{v['id']}/people", headers=me, json={"t": 0, "engine": "fencingai"}).status_code for _ in range(31)][-2:] == [200, 429]


@pytest.mark.parametrize("table,folder", [("videos", "videos"), ("analyses", "poses")])
def test_9_account_deleted_during_an_upload(client, tmp_path, monkeypatch, table, folder):  # noqa: F811
    me = account(client)
    uid, real = user_id(client, me), db.insert

    def insert(name, **values):
        if name == table:
            db.run("DELETE FROM users WHERE id=?", uid)
        return real(name, **values)
    monkeypatch.setattr(db, "insert", insert)
    r = upload(client, me, clip(tmp_path / "x.mp4")) if table == "videos" else import_pose(client, me, json.dumps(make(seconds=1)))
    assert r.status_code == 401 and not list((tmp_path / folder).iterdir())


@pytest.fixture
def slow_model(tmp_path, monkeypatch):
    """A stand-in for the local model that writes its process id and then takes a long time."""
    home, script, pid = tmp_path / "model", tmp_path / "model.py", tmp_path / "pid"
    (home / "venv" / "bin").mkdir(parents=True)
    (home / "pose_landmarker_full.task").write_text("x")
    (home / "venv" / "bin" / "python").symlink_to(sys.executable)
    script.write_text(f"import os, time\nopen({str(pid)!r}, 'w').write(str(os.getpid()))\ntime.sleep(30)\n")
    monkeypatch.setattr(config, "LOCAL_POSE_HOME", home)
    monkeypatch.setattr(config, "LOCAL_POSE_SCRIPT", script)
    monkeypatch.setattr(pose_engine, "LOCAL_POLL_S", 0.05)
    return pid


def until(ready, seconds=5):
    end = time.monotonic() + seconds
    while not ready() and time.monotonic() < end:
        time.sleep(0.05)
    return ready()


def running(pid):
    return subprocess.run(["kill", "-0", pid.read_text()], capture_output=True).returncode == 0


def test_10_deleting_the_account_stops_the_local_model(client, tmp_path, slow_model):  # noqa: F811
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "local"})
    assert until(lambda: slow_model.exists() and slow_model.read_text()) and running(slow_model)
    client.delete("/api/me", headers=me)
    assert until(lambda: not running(slow_model)) and until(lambda: not list((tmp_path / "tmp").iterdir()))
    assert worker.alive() and bring_in(client, account(client, "next@example.com"))["status"] == "done"


def test_10b_stopping_the_server_keeps_the_job(client, tmp_path, slow_model):  # noqa: F811
    me = account(client)
    v = upload(client, me, clip(tmp_path / "x.mp4")).json()
    a = client.post("/api/analyses", headers=me, json={"video_id": v["id"], "event": "sprint", "engine": "local"}).json()
    assert until(lambda: slow_model.exists() and slow_model.read_text())
    worker.stop()
    assert not running(slow_model) and db.one("SELECT status FROM analyses WHERE id=?", a["id"])["status"] == "running"
    config.LOCAL_POSE_SCRIPT.write_text("import json, sys\nfrom pathlib import Path\n"
                                        f"Path(sys.argv[sys.argv.index('--out') + 1]).write_text(json.dumps({make(space='body')!r}))\n")
    worker.start()
    assert wait(client, me, a["id"])["status"] == "done"


def test_11_other_host_names_are_refused(client):  # noqa: F811
    assert client.get("/api/config", headers={"Host": "evil.example"}).status_code == 400
    assert client.get("/api/config", headers={"Host": "localhost:8080"}).status_code == 200


def test_13_only_the_owner_can_read_the_data(client, tmp_path):  # noqa: F811
    assert stat.S_IMODE(tmp_path.stat().st_mode) == 0o700


def test_14_a_new_password_ends_every_session(client):  # noqa: F811
    old = account(client)

    def change(current):
        return client.post("/api/auth/password", headers=old, json={"current_password": current, "new_password": "another-password"})
    assert change("wrong").json()["code"] == "BAD_PASSWORD"
    new = {"Authorization": "Bearer " + change("a-long-password").json()["token"]}
    client.cookies.clear()
    assert client.get("/api/me", headers=old).status_code == 401 and client.get("/api/me", headers=new).status_code == 200
    assert client.post("/api/auth/login", json={"email": "a@example.com", "password": "a-long-password"}).status_code == 401
    assert client.post("/api/auth/login", json={"email": "a@example.com", "password": "another-password"}).status_code == 200


def test_16_the_token_balance_is_private(client):  # noqa: F811
    assert "tokens_remaining" not in client.get("/api/config").text
