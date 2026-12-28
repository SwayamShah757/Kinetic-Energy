"""MoveChat page support: serves the MoveChat frontend and keeps the routes its page calls.

The routes /api/analyze, /api/jobs/<id>, /api/jobs/<id>/result, /api/youtube, /api/health and
/uploads/<file> reuse the logic in the app's server.py, so requests, answers and behavior stay
the same as before. There is no login: each browser gets an anonymous, random, httpOnly cookie,
and jobs and uploads are only shown to the browser that created them.
Only the page's own files are served, never the backend source, .env files or backups.
"""
import hashlib
import importlib.util
import re
import secrets
import sys
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.responses import FileResponse

from . import config, db

PROJECT = config.PROJECT


def _load_legacy():
    """Import the app's server.py as a module (its main() only runs when it is started directly)."""
    path = PROJECT / "server.py"
    spec = importlib.util.spec_from_file_location("movechat_legacy_server", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules.setdefault("movechat_legacy_server", module)
    spec.loader.exec_module(module)
    return module


legacy = _load_legacy()
if config.UPLOADS_DIR:                      # production: keep uploads on the persistent disk
    legacy.UPLOADS = Path(config.UPLOADS_DIR)

_worker_started = False
_worker_lock = threading.Lock()


def start_worker():
    """Start the MoveChat analysis worker once, in this process."""
    global _worker_started
    with _worker_lock:
        if not _worker_started:
            threading.Thread(target=legacy.worker, daemon=True, name="movechat-worker").start()
            _worker_started = True


router = APIRouter()


def _json(obj, status=200, headers=None):
    h = {"Cache-Control": "no-store"}
    if headers:
        h.update(headers)
    if isinstance(obj, bytes):
        return Response(obj, status_code=status, media_type="application/json", headers=h)
    return JSONResponse(obj, status_code=status, headers=h)


def _too_many(message, retry_after=60):
    return _json({"error": message, "code": "RATE_LIMITED"}, 429, {"Retry-After": str(max(1, int(retry_after)))})


# ------------------------------------------------------------------ who is asking
ANON_COOKIE = "kinetic_anon"
_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{32,64}")


def _allowed_origins():
    out = set(config.ALLOWED_ORIGINS)
    if config.PUBLIC_ORIGIN:
        out.add(config.PUBLIC_ORIGIN)
    return {o.rstrip("/").lower() for o in out}


def _not_local(request: Request):
    """Locally, same check as server.py's local_only(): only this computer may use the MoveChat routes.
    In production (ENV=production) the site is public: any host is accepted, but a browser request
    from another website (a different Origin) is refused."""
    origin = request.headers.get("origin")
    if config.PRODUCTION:
        if origin:
            o = urlparse(origin)
            same = o.netloc.lower() == (request.headers.get("host") or "").lower()
            if not same and origin.rstrip("/").lower() not in _allowed_origins():
                return _json({"error": "Cross-site requests are not allowed."}, 403)
        return None
    host = (request.headers.get("host") or "").split(":")[0]
    if host not in ("127.0.0.1", "localhost"):
        return _json({"error": "MoveChat only accepts local requests."}, 403)
    if origin and urlparse(origin).hostname not in ("127.0.0.1", "localhost"):
        return _json({"error": "Cross-site requests are not allowed."}, 403)
    return None


def anon_id(request: Request):
    """The anonymous browser id (a hash of the cookie), creating the cookie for this response if needed."""
    if hasattr(request.state, "anon_id"):
        return request.state.anon_id
    token = request.cookies.get(ANON_COOKIE) or ""
    if not _TOKEN_RE.fullmatch(token):
        token = secrets.token_urlsafe(32)
        request.state.anon_new = token
    request.state.anon_id = hashlib.sha256(token.encode()).hexdigest()[:32]
    return request.state.anon_id


def client_ip(request: Request):
    """The visitor's IP. uvicorn --proxy-headers replaces request.client with the forwarded IP
    only when the direct peer is a trusted proxy (FORWARDED_ALLOW_IPS)."""
    return request.client.host if request.client else "unknown"


def set_anon_cookie(request: Request, response):
    token = getattr(request.state, "anon_new", None)
    if token:
        response.set_cookie(ANON_COOKIE, token, max_age=365 * 86400, httponly=True, samesite="lax",
                            secure=config.COOKIE_SECURE or config.PRODUCTION, path="/")
    return response


# ------------------------------------------------------------------ ownership
JOB_OWNERS = {}       # MoveChat job id -> anonymous browser id


def _db_owner(name):
    db.run("CREATE TABLE IF NOT EXISTS movechat_uploads(name TEXT PRIMARY KEY, user_id TEXT NOT NULL)")
    row = db.one("SELECT user_id FROM movechat_uploads WHERE name=?", name)
    return row["user_id"] if row else None


def _owns_job(job_id, anon):
    return JOB_OWNERS.get(job_id) == anon


def _owns_upload(name, anon):
    return _db_owner(name) == anon


# ------------------------------------------------------------------ rate limits
_hits = defaultdict(deque)       # key -> times of recent requests
_global_day = {"day": None, "count": 0}
_rate_lock = threading.Lock()


def _count(key, window):
    now = time.monotonic()
    q = _hits[key]
    while q and now - q[0] > window:
        q.popleft()
    return q


def _check_rate(keys):
    """keys: list of (key, most, window seconds). Returns retry-after seconds if one is exceeded."""
    with _rate_lock:
        if len(_hits) > 20000:
            for old in [k for k, v in _hits.items() if not v or time.monotonic() - v[-1] > 86400]:
                del _hits[old]
        worst = 0
        for key, most, window in keys:
            q = _count(key, window)
            if len(q) >= most:
                worst = max(worst, window - (time.monotonic() - q[0]))
        if worst:
            return worst
        for key, most, window in keys:
            _hits[key].append(time.monotonic())
    return 0


def _today():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _global_take():
    """Counts one analysis against the whole site's daily cap. Returns False when the cap is reached."""
    cap = config.GLOBAL_ANALYSES_PER_DAY
    if cap <= 0:
        return True
    with _rate_lock:
        day = _today()
        if _global_day["day"] != day:
            row = db.one("SELECT value FROM movechat_counters WHERE day=?", day) if _counters_table() else None
            _global_day["day"], _global_day["count"] = day, (row["value"] if row else 0)
        if _global_day["count"] >= cap:
            return False
        _global_day["count"] += 1
        db.run("INSERT OR REPLACE INTO movechat_counters(day, value) VALUES(?, ?)", day, _global_day["count"])
    return True


def _counters_table():
    db.run("CREATE TABLE IF NOT EXISTS movechat_counters(day TEXT PRIMARY KEY, value INTEGER NOT NULL)")
    return True


def _active_jobs(owner_map_value, by_ip=False):
    n = 0
    for job_id, job in list(legacy.JOBS.items()):
        if job.get("status") in ("queued", "running"):
            owner = JOB_IPS.get(job_id) if by_ip else JOB_OWNERS.get(job_id)
            if owner == owner_map_value:
                n += 1
    return n


JOB_IPS = {}


def reset_limits():
    """For tests."""
    with _rate_lock:
        _hits.clear()
        _global_day["day"], _global_day["count"] = None, 0


# ------------------------------------------------------------------ API routes the page calls
@router.get("/api/health")
def health(request: Request):
    return _not_local(request) or _json({"ok": True, "pose3d_found": legacy.pose3d_path().is_file(),
                                         "max_seconds": legacy.MAX_SECONDS, "max_mb": 200,
                                         "tokens_per_second": legacy.TOKENS_PER_SECOND})


@router.get("/api/youtube")
def youtube(request: Request, q: str = ""):
    refused = _not_local(request)
    if refused:
        return refused
    anon, ip = anon_id(request), client_ip(request)
    wait = _check_rate([(f"yt:s:{anon}", config.YOUTUBE_PER_HOUR_PER_SESSION, 3600),
                        (f"yt:i:{ip}", config.YOUTUBE_PER_HOUR_PER_IP, 3600)])
    if wait:
        return _too_many("Too many video searches. Wait a little and try again.", wait)
    return _json(legacy.youtube_search(q))


@router.get("/api/jobs/{job_id}")
@router.get("/api/jobs/{job_id}/{tail}")
def job_status(request: Request, job_id: str, tail: str | None = None):
    refused = _not_local(request)
    if refused:
        return refused
    anon = anon_id(request)
    if not re.fullmatch(r"[0-9a-f]+", job_id) or tail not in (None, "result"):
        return _json({"error": "Unknown endpoint."}, 404)
    job = legacy.JOBS.get(job_id)
    if not job or not _owns_job(job_id, anon):
        return _json({"error": "Unknown job."}, 404)
    if tail == "result":
        if job["status"] != "done":
            return _json({"error": "Result not ready."}, 409)
        return _json(legacy.load_result(job["result"]))
    return _json(legacy.public_job(job))


@router.post("/api/analyze")
async def analyze(request: Request):
    refused = _not_local(request)
    if refused:
        return refused
    anon, ip = anon_id(request), client_ip(request)
    try:
        length = int(request.headers.get("content-length") or 0)
    except ValueError:
        length = 0
    if length <= 0:
        return _json({"error": "Empty upload."}, 400)
    if length > legacy.MAX_VIDEO_BYTES + 1024 * 1024:
        return _json({"error": "That video is over 200 MB. Trim or compress it first."}, 413)

    if _active_jobs(anon) >= config.MAX_ACTIVE_JOBS_PER_SESSION or _active_jobs(ip, by_ip=True) >= config.MAX_ACTIVE_JOBS_PER_IP:
        return _too_many("An analysis is already running for you. Wait for it to finish, then try again.", 30)
    wait = _check_rate([
        (f"an:s:h:{anon}", config.ANALYZE_PER_HOUR_PER_SESSION, 3600),
        (f"an:s:d:{anon}", config.ANALYZE_PER_DAY_PER_SESSION, 86400),
        (f"an:i:h:{ip}", config.ANALYZE_PER_HOUR_PER_IP, 3600),
        (f"an:i:d:{ip}", config.ANALYZE_PER_DAY_PER_IP, 86400),
    ])
    if wait:
        return _too_many("You've reached the analysis limit for now. Try again later.", wait)

    body = await request.body()

    def make():
        fields, files = legacy.parse_multipart(body, request.headers.get("content-type"))
        return legacy.create_job(fields, files)

    try:
        # Check the upload first, so a bad upload does not use up the daily budget.
        fields, files = legacy.parse_multipart(body, request.headers.get("content-type"))
        if "video" not in files:
            raise ValueError("No video was uploaded.")
    except ValueError as e:
        return _json({"error": str(e)}, 400)
    if not _global_take():
        return _too_many("Kinetic has reached today's analysis limit. Please try again tomorrow.", 3600)
    try:
        job = await run_in_threadpool(make)
    except ValueError as e:
        return _json({"error": str(e)}, 400)
    JOB_OWNERS[job["id"]] = anon
    JOB_IPS[job["id"]] = ip
    _counters_table()
    db.run("INSERT OR REPLACE INTO movechat_uploads(name, user_id) VALUES(?, ?)", job["video"].name, anon)
    return _json({"job_id": job["id"], "video_url": "/uploads/" + job["video"].name,
                  "start": job["start"], "end": job["end"], "notice": job["notice"]}, 202)


# ------------------------------------------------------------------ uploaded videos (with Range support)
@router.get("/uploads/{name}")
def uploaded_video(request: Request, name: str):
    refused = _not_local(request)
    if refused:
        return refused
    anon = anon_id(request)
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.(mp4|mov)", name):
        return _json({"error": "Not found."}, 404)
    path = legacy.UPLOADS / name
    if not path.is_file() or not _owns_upload(name, anon):
        return _json({"error": "Not found."}, 404)
    return FileResponse(path, media_type=legacy.VIDEO_TYPES[Path(name).suffix.lower()])


# ------------------------------------------------------------------ the MoveChat page
SAMPLE_TYPES = {".js": "text/javascript; charset=utf-8", ".json": "application/json", ".mp4": "video/mp4"}


def _page_file(request: Request, path: Path, media_type: str):
    refused = _not_local(request)
    if refused:
        return refused
    if not path.is_file():
        return _json({"error": "Not found."}, 404)
    headers = {"Cache-Control": "no-cache"} if media_type.startswith("text/") else None
    return FileResponse(path, media_type=media_type, headers=headers)


def _make_static(name):
    media_type = legacy.MIME[Path(name).suffix.lower()]

    def serve(request: Request):
        if name == "index.html":
            anon_id(request)            # give the browser its anonymous cookie on the first page load
        return _page_file(request, PROJECT / name, media_type)

    return serve


for _name in sorted(legacy.STATIC_FILES):
    _handler = _make_static(_name)
    router.add_api_route("/" + _name, _handler, methods=["GET", "HEAD"], include_in_schema=False)
    if _name == "index.html":
        router.add_api_route("/", _handler, methods=["GET", "HEAD"], include_in_schema=False)


@router.api_route("/assets/{name}", methods=["GET", "HEAD"], include_in_schema=False)
def asset_file(request: Request, name: str):
    refused = _not_local(request)
    if refused:
        return refused
    ext = Path(name).suffix.lower()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or name.startswith(".") or ext not in (".png", ".svg", ".ico"):
        return _json({"error": "Not found."}, 404)
    return _page_file(request, PROJECT / "assets" / name, legacy.MIME[ext])


@router.api_route("/assets/models/{name}", methods=["GET", "HEAD"], include_in_schema=False)
def model_file(request: Request, name: str):
    refused = _not_local(request)
    if refused:
        return refused
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.glb", name):
        return _json({"error": "Not found."}, 404)
    return _page_file(request, PROJECT / "assets" / "models" / name, "model/gltf-binary")


@router.api_route("/sample/{name}", methods=["GET", "HEAD"], include_in_schema=False)
def sample_file(request: Request, name: str):
    refused = _not_local(request)
    if refused:
        return refused
    ext = Path(name).suffix.lower()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", name) or name.startswith(".") or ext not in SAMPLE_TYPES:
        return _json({"error": "Not found."}, 404)
    return _page_file(request, PROJECT / "sample" / name, SAMPLE_TYPES[ext])
