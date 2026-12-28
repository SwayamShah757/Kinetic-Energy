"""The HTTP API. See backend/API.md for the contract with the frontend."""
import base64
import json
import logging
import shutil
import sqlite3
import sys
import threading
import time
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Annotated, Literal

import httpx
from fastapi import Depends, FastAPI, File, Form, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest
from pydantic import BaseModel, Field, field_validator
from starlette.exceptions import HTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import auth, coach, config, db, llm, movement, movechat, pose_engine, sports, video, worker
from .errors import ApiError, PoseError
from .public_files import PublicFiles


class JsonLog(logging.Formatter):
    def format(self, record):
        out = {"level": record.levelname, "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(record.created)), "service": "sports-ai", "msg": record.getMessage()}
        if record.exc_info:
            out["exception"] = self.formatException(record.exc_info)
        return json.dumps(out)


handler = logging.StreamHandler(sys.stdout)
handler.setFormatter(JsonLog())
logging.getLogger("app").handlers = [handler]
logging.getLogger("app").setLevel(logging.INFO)
log = logging.getLogger("app.http")

# Content Security Policy: the page itself, the jsDelivr CDN (three.js, MediaPipe, supabase-js),
# Google Fonts, MediaPipe model files, YouTube thumbnails, and Supabase for the leaderboard.
CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://i.ytimg.com https://*.ytimg.com",
    "media-src 'self' blob:",
    "connect-src 'self' blob: data: https://cdn.jsdelivr.net https://storage.googleapis.com https://*.supabase.co wss://*.supabase.co",
    "worker-src 'self' blob:",
    "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
])

REQUESTS = Counter("http_requests_total", "HTTP requests", ["method", "route", "status"])
SECONDS = Histogram("http_request_duration_seconds", "HTTP request time", ["method", "route"])


@asynccontextmanager
async def lifespan(app):
    db.init()
    worker.start()
    movechat.start_worker()
    yield
    await run_in_threadpool(worker.stop)


app = FastAPI(title="Sports AI API", version=config.VERSION, lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=config.CORS_ORIGINS, allow_methods=["*"], allow_headers=["Authorization", "Content-Type"])


@app.middleware("http")
async def guard(request: Request, call_next):
    """Refuse oversized bodies early, add safe headers and count requests."""
    began = time.monotonic()
    try:
        size = int(request.headers.get("content-length") or 0)
    except ValueError:
        size = 0
    movechat_upload = request.url.path == "/api/analyze"
    upload = request.url.path in ("/api/videos", "/api/analyses/import") or movechat_upload
    if not movechat_upload and "content-length" not in request.headers and ("transfer-encoding" in request.headers or (upload and request.method == "POST")):
        response = _error(411, "LENGTH_REQUIRED", "Send a Content-Length header.")
    elif size > ((config.MAX_UPLOAD_MB + 1) * 1024 * 1024 if upload else 256 * 1024):
        if movechat_upload:     # same answer as the old MoveChat server
            response = JSONResponse({"error": "That video is over 200 MB. Trim or compress it first."}, 413)
        else:
            response = _error(413, "TOO_LARGE", f"The limit for one file is {config.MAX_UPLOAD_MB} MB.")
    else:
        # MoveChat uploads need no login, as with the old server.py.
        response = await _refuse_stranger(request) if upload and not movechat_upload and request.method == "POST" else None
        response = response or await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["Content-Security-Policy"] = CSP
    if config.PRODUCTION:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    movechat.set_anon_cookie(request, response)
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    route = getattr(request.scope.get("route"), "path", "other")
    REQUESTS.labels(request.method, route, response.status_code).inc()
    SECONDS.labels(request.method, route).observe(time.monotonic() - began)
    return response


async def _refuse_stranger(request):
    """Check the login before the server reads a large file."""
    try:
        await run_in_threadpool(auth.current_user, request)
    except ApiError as e:
        return _error(e.status, e.code, e.message)


app.add_middleware(TrustedHostMiddleware, allowed_hosts=config.ALLOWED_HOSTS)


def _error(status, code, message):
    return JSONResponse({"error": message, "code": code}, status)


@app.exception_handler(ApiError)
async def on_api_error(request, e):
    return _error(e.status, e.code, e.message)


@app.exception_handler(HTTPException)
async def on_http_error(request, e):
    return _error(e.status_code, "NOT_FOUND" if e.status_code == 404 else "HTTP_ERROR", str(e.detail))


@app.exception_handler(RequestValidationError)
async def on_bad_input(request, e):
    first = e.errors()[0]
    where = ".".join(str(p) for p in first["loc"] if p not in ("body", "query", "path"))
    return _error(400, "BAD_INPUT", f"{where}: {first['msg']}" if where else first["msg"])


@app.exception_handler(Exception)
async def on_crash(request, e):
    log.error("unhandled error", exc_info=e)
    return _error(500, "SERVER_ERROR", "Something went wrong on our side.")


User = Annotated[dict, Depends(auth.current_user)]


# ------------------------------------------------------------------ service
@app.get("/health")
def health():
    db.one("SELECT 1")
    if not worker.alive():
        return JSONResponse({"status": "worker stopped"}, 503)
    return {"status": "ok"}


@app.get("/version")
def version():
    return {"version": config.VERSION, "commit": config.COMMIT}


@app.get("/metrics")
def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


@app.get("/api/config")
def get_config():
    """What the server can do now. The page uses it to show or hide choices."""
    return {
        # The token balance belongs to the operator, and this page needs no login.
        "engines": {name: {k: v for k, v in e.items() if k != "tokens_remaining"} for name, e in pose_engine.status().items()},
        "language_model": {"available": llm.configured(), "on_this_computer": llm.is_local(), "minors_allowed": llm.is_local() or config.LLM_ALLOW_MINORS,
                           "needs_opt_in": llm.configured() and not llm.is_local()},
        "limits": {"max_upload_mb": config.MAX_UPLOAD_MB, "max_video_s": config.MAX_VIDEO_S, "max_clip_s": config.MAX_CLIP_S,
                   "analyses_per_day": config.MAX_ANALYSES_PER_DAY, "minimum_age": config.MIN_AGE + 1},
        "video_retention_days": config.VIDEO_RETENTION_DAYS,
        "coach_styles": [{"key": k, "label": s["label"]} for k, s in coach.STYLES.items()],
        "plans": {"free": {"video_analysis": True, "live_analysis": False}, "paid": {"status": "not_available_yet"}},
        "privacy_note": f"We delete your video from this server after {config.VIDEO_RETENTION_DAYS} days. The FencingAI engine also sends it to "
                        "api.fencingai.org, which does not publish how long it keeps videos. Copies on your own devices are not deleted."
                        + (" If you turn on share_with_ai, an online language model gets your measurements, goals, level, height, wheelchair or "
                           "prosthesis use, and chat messages. It does not get your name, email or video." if llm.configured() and not llm.is_local() else ""),
        "disclaimer": coach.DISCLAIMER}


@app.get("/api/sports")
def get_sports():
    return {"sports": sports.catalog()}


# ------------------------------------------------------------------ accounts
class Register(BaseModel):
    email: str = Field(max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    password: str = Field(min_length=10, max_length=200)
    name: str = Field(min_length=1, max_length=60)
    birth_year: int = Field(ge=1900, le=2100)
    guardian_email: str | None = Field(None, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    guardian_consent: bool = False


class Login(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=200)


def _client(request):
    return request.client.host if request.client else "unknown"


def _logged_in(user, response):
    token = auth.new_session(user["id"])
    response.set_cookie(auth.COOKIE, token, max_age=config.SESSION_DAYS * 86400, httponly=True, samesite="lax", secure=config.COOKIE_SECURE)
    return {"token": token, "user": auth.public(user)}


@app.post("/api/auth/register", status_code=201)
def register(body: Register, request: Request, response: Response):
    return _logged_in(auth.register(**body.model_dump(), client=_client(request)), response)


@app.post("/api/auth/login")
def login(body: Login, request: Request, response: Response):
    return _logged_in(auth.login(body.email, body.password, _client(request)), response)


@app.post("/api/auth/logout")
def logout(request: Request, response: Response):
    auth.end_session(request)
    response.delete_cookie(auth.COOKIE)
    return {"ok": True}


class NewPassword(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(min_length=10, max_length=200)


@app.post("/api/auth/password")
def change_password(body: NewPassword, user: User, request: Request, response: Response):
    """Logs out every device, and returns a new session for this one."""
    auth.change_password(user, body.current_password, body.new_password, _client(request))
    return _logged_in(user, response)


@app.get("/api/me")
def me(user: User):
    return {"user": auth.public(user), "profile": _profile(user["id"])}


@app.delete("/api/me")
def delete_me(user: User, response: Response):
    """Deletes the account and everything in it from this server."""
    for v in db.many("SELECT * FROM videos WHERE user_id=?", user["id"]):
        video.remove_files(v)
    for a in db.many("SELECT pose_path FROM analyses WHERE user_id=?", user["id"]):
        _remove_pose(a)
    db.run("UPDATE usage SET user_id='' WHERE user_id=?", user["id"])       # the server's daily total stays correct
    db.run("DELETE FROM users WHERE id=?", user["id"])      # the other tables follow (ON DELETE CASCADE)
    db.forget()
    response.delete_cookie(auth.COOKIE)
    return {"ok": True}


# ------------------------------------------------------------------ athlete profile
class Profile(BaseModel):
    sport: str | None = Field(None, max_length=40)
    events: list[Annotated[str, Field(max_length=40)]] | None = Field(None, max_length=20)
    level: Literal["beginner", "high_school", "college", "elite"] | None = None
    height_cm: float | None = Field(None, ge=80, le=250)
    years_experience: float | None = Field(None, ge=0, le=80)
    goals: str | None = Field(None, max_length=500)
    adaptive: Literal["none", "wheelchair", "leg_prosthesis", "arm_prosthesis", "other"] | None = None
    training_days_per_week: int | None = Field(None, ge=0, le=7)
    coach_style: Literal["encouraging", "direct", "technical", "calm"] | None = None
    share_with_ai: bool | None = None               # opt-in for an online language model; see privacy_note in /api/config


QUESTIONS = [
    {"key": "events", "question": "Which events do you do?", "type": "multi_choice", "options_from": "/api/sports", "why": "I choose the measurements for your event."},
    {"key": "level", "question": "What is your level?", "type": "choice", "options": ["beginner", "high_school", "college", "elite"], "why": "I match the words to your experience."},
    {"key": "height_cm", "question": "How tall are you, in centimeters?", "type": "number", "min": 80, "max": 250, "why": "I check that the estimated body size is realistic."},
    {"key": "goals", "question": "What do you want to achieve?", "type": "text", "why": "My advice can follow your goal."},
    {"key": "adaptive", "question": "Do you use a wheelchair or a prosthesis when you compete?", "type": "choice", "options": list(sports.ADAPTIVE), "why": "I must not judge you by values from other athletes."},
    {"key": "years_experience", "question": "How many years have you trained?", "type": "number", "min": 0, "max": 80, "why": "Drills depend on experience."},
    {"key": "training_days_per_week", "question": "How many days a week do you train?", "type": "number", "min": 0, "max": 7, "why": "Suggestions must fit your week."},
    {"key": "coach_style", "question": "How should your AI coach talk to you?", "type": "choice", "options": list(coach.STYLES), "why": "You choose the personality."},
]


def _profile(user_id):
    row = db.one("SELECT data FROM profiles WHERE user_id=?", user_id)
    return (row and row["data"]) or {}


@app.get("/api/profile")
def get_profile(user: User):
    """The saved answers, and only the questions that are still open, so nobody answers twice."""
    data = _profile(user["id"])
    return {"profile": data, "open_questions": [q for q in QUESTIONS if data.get(q["key"]) in (None, "", [])]}


@app.patch("/api/profile")
def patch_profile(body: Profile, user: User):
    """Send only the fields that change. null clears a field."""
    data = {**_profile(user["id"]), **body.model_dump(exclude_unset=True)}
    data = {k: v for k, v in data.items() if v is not None}
    db.run("INSERT INTO profiles(user_id, data) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data", user["id"], json.dumps(data))
    return get_profile(user)


# ------------------------------------------------------------------ videos
def _video(user, video_id, need_file=True):
    v = db.one("SELECT * FROM videos WHERE id=? AND user_id=?", video_id, user["id"])
    if not v:
        raise ApiError(404, "NOT_FOUND", "There is no video with this id.")
    if need_file and _gone(v):
        raise ApiError(410, "VIDEO_DELETED", f"This video was deleted. We keep videos for {config.VIDEO_RETENTION_DAYS} days.")
    return v


def _gone(v):
    """Deleted, or past its time and only waiting for the hourly cleanup."""
    return bool(v["deleted"]) or v["expires"] < db.now()


def _show_video(v):
    return {"id": v["id"], "filename": v["filename"], "info": v["info"], "created": v["created"], "expires": v["expires"], "deleted": _gone(v),
            "url": None if _gone(v) else f"/api/videos/{v['id']}/file",
            "high_fps_available": pose_engine.slow_factor(v["info"], True) > 1}


@contextmanager
def _account_exists():
    """The account can be deleted while a request still runs. The database then refuses the new row."""
    try:
        yield
    except sqlite3.IntegrityError as e:
        raise ApiError(401, "NOT_LOGGED_IN", "This account was deleted.") from e


_converting = threading.Semaphore(2)


def _size(path):
    try:
        return Path(path).stat().st_size
    except FileNotFoundError:
        return 0


def _check_storage(user, size, is_video=True):
    """Videos and pose files share one limit."""
    rows = db.many("SELECT info FROM videos WHERE user_id=? AND deleted=0", user["id"])
    poses = db.many("SELECT pose_path FROM analyses WHERE user_id=? AND pose_path IS NOT NULL", user["id"])
    used = sum(r["info"].get("stored_bytes", 0) for r in rows) + sum(_size(p["pose_path"]) for p in poses)
    if (is_video and len(rows) >= config.MAX_VIDEOS) or used + size > config.MAX_STORAGE_MB * 1024 * 1024:
        raise ApiError(409, "STORAGE_FULL", "Your storage is full. Delete a video or an analysis first.")
    if shutil.disk_usage(config.DATA_DIR).free < config.MIN_FREE_DISK_MB * 1024 * 1024 + size:
        raise ApiError(507, "SERVER_FULL", "The server has no space for more videos now. Try again later.")


@app.post("/api/videos", status_code=201)
def upload(user: User, file: Annotated[UploadFile, File()]):
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in video.EXTENSIONS:
        raise ApiError(400, "NOT_A_VIDEO", "Use an MP4, MOV or WebM video.")
    if (file.size or 0) > config.MAX_UPLOAD_MB * 1024 * 1024:
        raise ApiError(413, "TOO_LARGE", f"The limit for one file is {config.MAX_UPLOAD_MB} MB.")
    auth.limit(f"upload:{user['id']}", most=30, window=3600)
    _check_storage(user, file.size or 0)
    video_id = db.new_id()
    path = config.DATA_DIR / "videos" / f"{video_id}{suffix}"        # the user's file name is never used as a path
    try:
        with open(path, "wb") as out:
            shutil.copyfileobj(file.file, out)
        video.probe(path)               # refuse a file that is not a video before anything else reads it
        video.remove_metadata(path)
        info = video.probe(path)
        with _converting:
            play = video.playable(path, info)
        info["stored_bytes"] = sum(p.stat().st_size for p in {path, play})
        with _account_exists():
            db.insert("videos", id=video_id, user_id=user["id"], filename=Path(file.filename).name[:120], path=str(path), playback_path=str(play),
                      info=info, created=db.now(), expires=db.now() + config.VIDEO_RETENTION_DAYS * 86400)
    except Exception:
        for p in path.parent.glob(f"{video_id}*"):
            p.unlink(missing_ok=True)
        raise
    return _show_video(_video(user, video_id))


@app.get("/api/videos")
def list_videos(user: User):
    return {"videos": [_show_video(v) for v in db.many("SELECT * FROM videos WHERE user_id=? ORDER BY created DESC LIMIT 100", user["id"])]}


@app.get("/api/videos/{video_id}/file")
def video_file(video_id: str, user: User):
    path = Path(_video(user, video_id)["playback_path"])
    kind = {".webm": "video/webm"}.get(path.suffix, "video/mp4")
    return FileResponse(path, media_type=kind, headers={"Cache-Control": "private, max-age=3600"})


@app.get("/api/videos/{video_id}/frame")
def video_frame(video_id: str, user: User, t: Annotated[float, Query(ge=0, le=100000)] = 0):
    auth.limit(f"frame:{user['id']}", most=240, window=60)
    return Response(video.frame_jpeg(_video(user, video_id)["path"], t), media_type="image/jpeg")


class PeopleAt(BaseModel):
    t: float = Field(0, ge=0, le=100000)
    engine: Literal["fencingai"]        # required: this request sends the video to FencingAI, so the athlete must have chosen it


@app.post("/api/videos/{video_id}/people")
def video_people(video_id: str, body: PeopleAt, user: User):
    """Who can be selected at this moment. Pass a person's `target` to POST /api/analyses. Uses no tokens.
    It sends the video to FencingAI. With the local engine, let the athlete click the picture instead."""
    v = _video(user, video_id)
    if body.t >= v["info"]["duration_s"]:
        raise ApiError(400, "BAD_INPUT", "This time is after the end of the video.")
    auth.limit(f"people:{user['id']}", most=30, window=600)     # each request sends the whole video
    found = pose_engine.people(v["path"], body.t)
    return {"people": found.get("people", []), "image": "data:image/jpeg;base64," + base64.b64encode(base64.b64decode(found.get("image_jpeg_base64") or "")).decode()}


@app.delete("/api/videos/{video_id}")
def delete_video(video_id: str, user: User):
    """Deletes the video now. The measurements stay until the analysis is deleted."""
    v = _video(user, video_id, need_file=False)
    if db.one("SELECT id FROM analyses WHERE video_id=? AND status IN ('queued','running')", video_id):
        raise ApiError(409, "IN_USE", "An analysis is using this video. Wait until it finishes.")
    video.remove_files(v)
    db.update("videos", video_id, deleted=1)
    return {"ok": True}


# ------------------------------------------------------------------ analyses
class Target(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    t: float = Field(0, ge=0)
    w: float | None = Field(None, gt=0, le=1)
    h: float | None = Field(None, gt=0, le=1)


class NewAnalysis(BaseModel):
    video_id: str = Field(max_length=40)
    sport: str = Field("track_and_field", max_length=40)
    event: str = Field(max_length=40)
    engine: Literal["fencingai", "local"]           # no default: the athlete chooses, because one engine sends the video to another company
    target: Target | None = None
    start: float | None = Field(None, ge=0)
    end: float | None = Field(None, gt=0)
    fps: float = Field(30, ge=10, le=30)
    static_cam: bool = False
    high_fps: bool = False

    @field_validator("start", "end", "fps")
    @classmethod
    def finite(cls, v):
        if v is not None and v != v:
            raise ValueError("must be a number")
        return v


def _analysis(user, analysis_id, done=False):
    a = db.one("SELECT * FROM analyses WHERE id=? AND user_id=?", analysis_id, user["id"])
    if not a:
        raise ApiError(404, "NOT_FOUND", "There is no analysis with this id.")
    if done and a["status"] != "done":
        raise ApiError(409, "NOT_READY", "This analysis is not finished.")
    return a


def _show_analysis(a, full=True):
    out = {k: a[k] for k in ("id", "video_id", "sport", "event", "engine", "options", "status", "stage", "progress", "error", "created", "finished")}
    out["clip_start_s"] = a["options"].get("start") or 0
    if a["status"] == "done":
        r = a["result"]
        out["event_label"], out["confidence"] = r["event_label"], r["quality"]["overall"]
        out["top_finding"] = next((f["title"] for f in r["findings"]), None)
        if full:
            out["result"], out["pose_url"] = r, f"/api/analyses/{a['id']}/pose"
    return out


def _use_quota(user, engine):
    """Counts in its own table, so deleting an analysis does not give a new one. One statement checks and records."""
    since = db.now() - 86400
    ok = db.run("""INSERT INTO usage(user_id, engine, created) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM usage WHERE user_id=? AND created>?) < ?
                   AND (? != 'fencingai' OR (SELECT COUNT(*) FROM usage WHERE engine='fencingai' AND created>?) < ?)""",
                user["id"], engine, db.now(), user["id"], since, config.MAX_ANALYSES_PER_DAY, engine, since, config.MAX_ONLINE_JOBS_PER_DAY)
    if not ok:
        raise ApiError(429, "DAILY_LIMIT", f"The daily limit is reached: {config.MAX_ANALYSES_PER_DAY} analyses for one athlete, or the limit of this server.")


def _clip(body, info):
    """The part to analyze, checked against the video and the engine's limit."""
    start, end = body.start or 0.0, min(body.end or info["duration_s"], info["duration_s"])
    if start >= end or end - start < 0.5:
        raise ApiError(400, "BAD_CLIP", "Select at least half a second inside the video.")
    factor = pose_engine.slow_factor(info, body.high_fps) if body.engine == "fencingai" else 1
    most = config.MAX_CLIP_S / factor
    if end - start > most + 0.05:
        raise ApiError(400, "CLIP_TOO_LONG", f"Select at most {most:g} s" + (" for slow-motion analysis." if factor > 1 else "."))
    if body.target and not start <= body.target.t <= end:
        raise ApiError(400, "BAD_TARGET", "Select the athlete at a moment inside the selected part.")
    if body.high_fps and body.engine == "local":
        raise ApiError(400, "BAD_INPUT", "high_fps works with the fencingai engine only.")
    if body.high_fps and factor == 1:
        raise ApiError(400, "NOT_HIGH_FPS", f"This video has {info['fps']:g} frames per second. high_fps needs 50 or more.")
    return start, end, factor


@app.post("/api/analyses/price")
def analysis_price(body: NewAnalysis, user: User):
    start, end, factor = _clip(body, _video(user, body.video_id)["info"])
    if body.engine == "local":
        return {"tokens": 0}
    try:
        return {"tokens": pose_engine.price((end - start) * factor, 30 if factor > 1 else body.fps)}
    except httpx.HTTPError as e:
        raise ApiError(502, "POSE_UNAVAILABLE", "FencingAI could not be reached.") from e


@app.post("/api/analyses", status_code=202)
def create_analysis(body: NewAnalysis, user: User):
    v = _video(user, body.video_id)
    sports.event_of(body.sport, body.event)
    start, end, _ = _clip(body, v["info"])
    if body.engine == "local" and not pose_engine.local_ready():
        raise ApiError(503, "ENGINE_UNAVAILABLE", "The local model is not installed on this server.")
    if body.engine == "fencingai" and not config.POSE_API_KEY:
        raise ApiError(503, "ENGINE_UNAVAILABLE", "The FencingAI key is not set on this server.")
    _use_quota(user, body.engine)
    options = {"target": body.target.model_dump(exclude_none=True) if body.target else None, "start": start if body.start else None,
               "end": end if end < v["info"]["duration_s"] else None, "fps": body.fps, "static_cam": body.static_cam, "high_fps": body.high_fps}
    return _queue(user, body.video_id, body.sport, body.event, body.engine, options)


def _queue(user, video_id, sport, event, engine, options, pose_path=None, analysis_id=None):
    analysis_id = analysis_id or db.new_id()
    with _account_exists():
        db.insert("analyses", id=analysis_id, user_id=user["id"], video_id=video_id, sport=sport, event=event, engine=engine, options=options,
                  status="queued", stage="In line", pose_path=pose_path, created=db.now())
    worker.wake()
    return _show_analysis(_analysis(user, analysis_id))


@app.post("/api/analyses/import", status_code=202)
def import_pose(user: User, file: Annotated[UploadFile, File()], event: Annotated[str, Form(max_length=40)], sport: Annotated[str, Form(max_length=40)] = "track_and_field"):
    """Analyze a pose JSON file that somebody already has. Useful for frontend work without a video or tokens."""
    sports.event_of(sport, event)
    auth.limit(f"import:{user['id']}", most=40, window=3600)
    _check_storage(user, file.size or 0, is_video=False)
    raw = file.file.read(60 * 1024 * 1024 + 1)
    if len(raw) > 60 * 1024 * 1024:
        raise ApiError(413, "TOO_LARGE", "The limit for a pose file is 60 MB.")
    try:
        pose = pose_engine.check(json.loads(raw))
    except (ValueError, RecursionError) as e:
        raise ApiError(400, "NOT_POSE_DATA", "This is not a JSON file.") from e
    except PoseError as e:
        raise ApiError(400, "NOT_POSE_DATA", str(e)) from e
    _use_quota(user, "import")
    analysis_id = db.new_id()
    path = config.DATA_DIR / "poses" / f"{analysis_id}.json"
    engine = "fencingai" if pose["coordinate_system"]["space"] == "world" else "local"
    try:
        path.write_text(json.dumps(pose))
        return _queue(user, None, sport, event, engine, {"imported": True}, str(path), analysis_id)
    except Exception:
        path.unlink(missing_ok=True)
        raise


@app.get("/api/analyses")
def list_analyses(user: User):
    rows = db.many("SELECT * FROM analyses WHERE user_id=? ORDER BY created DESC LIMIT 100", user["id"])
    return {"analyses": [_show_analysis(a, full=False) for a in rows]}


@app.get("/api/analyses/{analysis_id}")
def get_analysis(analysis_id: str, user: User):
    return _show_analysis(_analysis(user, analysis_id))


@app.post("/api/analyses/{analysis_id}/retry", status_code=202)
def retry_analysis(analysis_id: str, user: User):
    """Run a failed analysis again. If FencingAI still has the job, this continues it and is not charged again."""
    a = _analysis(user, analysis_id)
    if a["status"] != "error":
        raise ApiError(409, "NOT_FAILED", "Only a failed analysis can run again.")
    if a["video_id"] and not a["remote_job_id"]:
        _video(user, a["video_id"])
        _use_quota(user, a["engine"])
    db.update("analyses", analysis_id, status="queued", stage="In line", progress=0, error=None, finished=None)
    worker.wake()
    return _show_analysis(_analysis(user, analysis_id))


@app.get("/api/analyses/{analysis_id}/pose")
def get_pose(analysis_id: str, user: User):
    """The pose JSON exactly as the engine returned it: this is the input for PoseKit.parse(raw)."""
    return FileResponse(_analysis(user, analysis_id, done=True)["pose_path"], media_type="application/json")


@app.delete("/api/analyses/{analysis_id}")
def delete_analysis(analysis_id: str, user: User):
    a = _analysis(user, analysis_id)
    if a["status"] == "running":
        raise ApiError(409, "IN_USE", "This analysis is running. Wait until it finishes.")
    _remove_pose(a)
    db.run("DELETE FROM messages WHERE analysis_id=?", analysis_id)
    db.run("DELETE FROM analyses WHERE id=?", analysis_id)
    db.forget()
    return {"ok": True}


def _remove_pose(a):
    if a["pose_path"]:
        Path(a["pose_path"]).unlink(missing_ok=True)


# ------------------------------------------------------------------ progress and comparison
@app.get("/api/progress")
def progress(user: User, event: Annotated[str, Query(max_length=40)], sport: Annotated[str, Query(max_length=40)] = "track_and_field"):
    """Every measurement of one event over time, ready for charts."""
    sports.event_of(sport, event)
    rows, series = coach.past(user["id"], sport, event, limit=100), {}
    for r in rows:
        for m in r["result"]["metrics"]:
            s = series.setdefault(m["key"], {"key": m["key"], "label": m["label"], "unit": m["unit"], "points": []})
            s["points"].append({"analysis_id": r["id"], "created": r["created"], "value": m["value"], "confidence": m["confidence"], "engine": r["engine"]})
    fastest = [p for p in series.get("top_speed", {"points": []})["points"] if p["confidence"] != "low"]
    return {"event": event, "sessions": len(rows), "metrics": list(series.values()), "best_top_speed": max(fastest, key=lambda p: p["value"], default=None),
            "note": "Compare points from the same engine and a similar camera position only."}


@app.get("/api/compare")
def compare(user: User, a: Annotated[str, Query(max_length=40)], b: Annotated[str, Query(max_length=40)]):
    """Two sessions side by side. `pairs` links matching frames, for synchronized playback."""
    first, second = _analysis(user, a, done=True), _analysis(user, b, done=True)
    warnings = []
    if first["engine"] != second["engine"]:
        warnings.append("The sessions used different engines, so the differences are not reliable.")
    if (first["sport"], first["event"]) != (second["sport"], second["event"]):
        warnings.append("The sessions are different events.")
    try:
        joints = movement.compare(*(json.loads(Path(s["pose_path"]).read_text()) for s in (first, second)))
    except ValueError as e:
        joints = None
        warnings.append(str(e))
    return {"a": a, "b": b, "metrics": coach.changes(first["result"], second), "joint_angles": joints, "warnings": warnings}


# ------------------------------------------------------------------ chat
class Question(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    analysis_id: str | None = Field(None, max_length=40)


@app.post("/api/chat")
def chat(body: Question, user: User):
    analysis = _analysis(user, body.analysis_id, done=True) if body.analysis_id else None
    auth.limit(f"chat:{user['id']}", most=60, window=600)
    before = db.many("SELECT role, content FROM messages WHERE user_id=? AND analysis_id IS ? ORDER BY id DESC LIMIT 10", user["id"], body.analysis_id)[::-1]
    out = coach.chat(user["id"], body.message, analysis, _profile(user["id"]), auth.is_minor(user), before)
    for role, content in (("user", body.message), ("assistant", out["answer"])):
        db.insert("messages", user_id=user["id"], analysis_id=body.analysis_id, role=role, content=content, created=db.now())
    return out


@app.get("/api/chat")
def chat_history(user: User, analysis_id: Annotated[str | None, Query(max_length=40)] = None):
    rows = db.many("SELECT role, content, created FROM messages WHERE user_id=? AND analysis_id IS ? ORDER BY id DESC LIMIT 100", user["id"], analysis_id)
    return {"messages": rows[::-1]}


@app.delete("/api/chat")
def delete_chat(user: User, analysis_id: Annotated[str | None, Query(max_length=40)] = None):
    """Deletes the chat of one analysis, or the general chat when analysis_id is left out."""
    db.run("DELETE FROM messages WHERE user_id=? AND analysis_id IS ?", user["id"], analysis_id)
    db.forget()
    return {"ok": True}


# ------------------------------------------------------------------ MoveChat page and its routes
# Added one by one (not include_router) so every entry in app.routes stays a plain route.
app.router.routes.extend(movechat.router.routes)

# ------------------------------------------------------------------ pages
if (config.BACKEND / "devconsole").is_dir():        # our test page is optional
    app.mount("/dev", PublicFiles(directory=config.BACKEND / "devconsole", html=True), name="dev")
# A separate frontend folder (not the Sports_App root, which holds the backend and secrets) can still be mounted.
if config.FRONTEND_DIR.is_dir() and config.FRONTEND_DIR.resolve() != config.PROJECT.resolve():
    app.mount("/", PublicFiles(directory=config.FRONTEND_DIR, html=True), name="frontend")
