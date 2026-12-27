"""Anonymous browser sessions, ownership, rate limits and production settings for the MoveChat routes."""
import hashlib
import time

import pytest
from fastapi.testclient import TestClient

from app import config, db, movechat
from app.main import app

LOCAL = "http://localhost"


@pytest.fixture
def mc(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    db.init()
    movechat.legacy.JOBS.clear()
    movechat.JOB_OWNERS.clear()
    movechat.JOB_IPS.clear()
    movechat.reset_limits()
    return monkeypatch


def browser():
    return TestClient(app, base_url=LOCAL)


def anon_of(client):
    token = client.cookies.get(movechat.ANON_COOKIE)
    return hashlib.sha256(token.encode()).hexdigest()[:32]


def add_job(job_id, owner, status="done"):
    video = movechat.legacy.UPLOADS / f"clip_{job_id}.mov"
    movechat.legacy.JOBS[job_id] = {
        "id": job_id, "status": status, "progress": "Movement data ready", "percent": 100, "log": [],
        "error": None, "error_code": None, "video": video, "flags": [], "start": 0.0, "end": None,
        "notice": None, "result": None, "created": time.time()}
    movechat.JOB_OWNERS[job_id] = owner
    return video


def post_bad(c):
    return c.post("/api/analyze", files={"nothing": (None, "x")})


def test_page_sets_anonymous_httponly_cookie(mc):
    c = browser()
    r = c.get("/")
    assert r.status_code == 200
    cookie = r.headers.get("set-cookie", "").lower()
    assert "kinetic_anon=" in cookie and "httponly" in cookie and "samesite=lax" in cookie
    assert "secure" not in cookie
    assert "set-cookie" not in c.get("/").headers


def test_production_cookie_is_secure(mc):
    mc.setattr(config, "PRODUCTION", True)
    assert "secure" in browser().get("/").headers.get("set-cookie", "").lower()


def test_no_login_needed(mc):
    c = browser()
    assert c.get("/api/youtube?q=").status_code == 200
    assert c.get("/sample/example_result.pose.json").status_code == 200
    assert c.get("/api/jobs/abc123").status_code == 404


def test_google_sign_in_is_removed(mc):
    c = browser()
    for path in ("/api/auth/google/config", "/api/auth/session", "/api/auth/google", "/auth.js", "/auth.css"):
        assert c.get(path).status_code == 404, path
    assert "auth.js" not in c.get("/").text and "accounts.google.com/gsi" not in c.get("/").text


def test_other_browsers_cannot_see_a_job_or_upload(mc):
    a, b = browser(), browser()
    a.get("/")
    b.get("/")
    video = add_job("aaa111", anon_of(a))
    assert a.get("/api/jobs/aaa111").status_code == 200
    r = b.get("/api/jobs/aaa111")
    assert r.status_code == 404 and r.json() == {"error": "Unknown job."}
    assert b.get("/api/jobs/aaa111/result").status_code == 404
    assert browser().get("/api/jobs/aaa111").status_code == 404

    video.write_bytes(b"\x00" * 32)
    try:
        movechat._counters_table()
        movechat._db_owner('__none__')
        db.run("INSERT OR REPLACE INTO movechat_uploads(name, user_id) VALUES(?, ?)", video.name, anon_of(a))
        assert a.get("/uploads/" + video.name).status_code == 200
        assert b.get("/uploads/" + video.name).status_code == 404
    finally:
        video.unlink(missing_ok=True)


def test_old_account_owned_uploads_stay_inaccessible(mc):
    a = browser()
    a.get("/")
    video = movechat.legacy.UPLOADS / "old_bbb222.mov"
    video.write_bytes(b"\x00" * 32)
    try:
        movechat._counters_table()
        movechat._db_owner('__none__')
        db.run("INSERT OR REPLACE INTO movechat_uploads(name, user_id) VALUES(?, ?)", video.name, "some-account-user-id")
        assert a.get("/uploads/" + video.name).status_code == 404
    finally:
        video.unlink(missing_ok=True)


def test_analyze_rate_limit_per_session(mc):
    mc.setattr(config, "ANALYZE_PER_HOUR_PER_SESSION", 2)
    c = browser()
    assert post_bad(c).status_code == 400
    assert post_bad(c).status_code == 400
    r = post_bad(c)
    assert r.status_code == 429 and r.json()["code"] == "RATE_LIMITED" and r.json()["error"]
    assert post_bad(browser()).status_code == 400


def test_analyze_rate_limit_per_ip(mc):
    mc.setattr(config, "ANALYZE_PER_HOUR_PER_IP", 2)
    assert post_bad(browser()).status_code == 400
    assert post_bad(browser()).status_code == 400
    r = post_bad(browser())
    assert r.status_code == 429 and r.json()["code"] == "RATE_LIMITED"


def test_concurrent_jobs_per_session(mc):
    mc.setattr(config, "MAX_ACTIVE_JOBS_PER_SESSION", 1)
    c = browser()
    c.get("/")
    add_job("ccc333", anon_of(c), status="running")
    r = post_bad(c)
    assert r.status_code == 429 and "already running" in r.json()["error"]


def test_global_daily_cap(mc):
    mc.setattr(config, "GLOBAL_ANALYSES_PER_DAY", 1)
    movechat._counters_table()
    assert movechat._global_take() is True
    r = browser().post("/api/analyze", files={"video": ("clip.mp4", b"\x00\x00\x00\x18ftypmp42", "video/mp4")})
    assert r.status_code == 429 and r.json()["code"] == "RATE_LIMITED"


def test_youtube_rate_limit(mc):
    mc.setattr(config, "YOUTUBE_PER_HOUR_PER_SESSION", 1)
    mc.setattr(movechat.legacy, "youtube_search", lambda q: {"query": q, "videos": [], "search_url": ""})
    c = browser()
    assert c.get("/api/youtube?q=a").status_code == 200
    r = c.get("/api/youtube?q=b")
    assert r.status_code == 429 and r.json()["code"] == "RATE_LIMITED"


def test_local_only_check_locally_and_open_in_production(mc):
    c = browser()
    assert c.get("/api/health", headers={"Host": "kinetic.example"}).status_code in (400, 403)
    assert c.get("/api/youtube?q=", headers={"Origin": "https://evil.example"}).status_code == 403
    mc.setattr(config, "PRODUCTION", True)
    # The host allow-list is fixed at startup; in production Render sets ALLOWED_HOSTS=*.
    assert c.get("/api/health").status_code == 200
    assert c.get("/api/youtube?q=", headers={"Origin": "https://evil.example"}).status_code == 403
    assert c.get("/api/youtube?q=", headers={"Origin": "http://localhost"}).status_code == 200


def test_security_headers(mc):
    r = browser().get("/")
    csp = r.headers.get("content-security-policy", "")
    assert "cdn.jsdelivr.net" in csp and "accounts.google.com" not in csp
    assert r.headers.get("x-content-type-options") == "nosniff"
    assert "strict-transport-security" not in r.headers
    mc.setattr(config, "PRODUCTION", True)
    assert "strict-transport-security" in browser().get("/").headers
