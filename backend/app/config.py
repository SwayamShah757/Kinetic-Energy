"""Settings. Everything comes from environment variables or backend/.env; secrets never reach the browser."""
import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND = Path(__file__).resolve().parents[1]
PROJECT = BACKEND.parent
SKILL = PROJECT / "fencingai-starter" / ".claude" / "skills" / "fencingai-pose3d"

# Values that are already set in the environment win over both files.
load_dotenv(BACKEND / ".env")
load_dotenv(SKILL / ".env")


def _int(name, default):
    return int(os.environ.get(name) or default)


def _bool(name, default=False):
    value = os.environ.get(name)
    return default if not value else value.strip().lower() in ("1", "true", "yes")


VERSION = "0.1.0"
COMMIT = os.environ.get("GIT_COMMIT", "dev")

DATA_DIR = Path(os.environ.get("DATA_DIR") or BACKEND / "data")
# The MoveChat page lives in the Sports_App root. It is served file by file (see movechat.py),
# never as a whole folder, so the backend source, .env files and backups are never exposed.
FRONTEND_DIR = Path(os.environ.get("FRONTEND_DIR") or PROJECT)
CORS_ORIGINS = [o.strip() for o in os.environ.get(
    "CORS_ORIGINS", "http://localhost:3000,http://localhost:5173,http://localhost:5500,http://127.0.0.1:5500").split(",") if o.strip()]
# Names that this server answers to. Other names are refused, so that a hostile website cannot reach it through DNS.
ALLOWED_HOSTS = [h.strip() for h in (os.environ.get("ALLOWED_HOSTS") or "localhost,127.0.0.1").split(",") if h.strip()]
COOKIE_SECURE = _bool("COOKIE_SECURE")          # set to true when the site is served over HTTPS

POSE_API_URL = (os.environ.get("POSE_API_URL") or "https://api.fencingai.org").rstrip("/")
POSE_API_KEY = os.environ.get("POSE_API_KEY", "")
POSE_TIMEOUT_S = _int("POSE_TIMEOUT_S", 1800)   # longest wait for one job, including the queue
LOCAL_POSE_SCRIPT = SKILL / "scripts" / "pose3d_local.py"
LOCAL_POSE_HOME = SKILL / ".local-model"

LLM_PROVIDER = (os.environ.get("LLM_PROVIDER") or "none").lower()      # none | anthropic | openai_compatible
LLM_BASE_URL = (os.environ.get("LLM_BASE_URL") or "").rstrip("/")
LLM_API_KEY = os.environ.get("LLM_API_KEY", "")
LLM_MODEL = os.environ.get("LLM_MODEL", "")
LLM_TIMEOUT_S = _int("LLM_TIMEOUT_S", 90)
# Off by default: many providers restrict use by, or data about, people under 18.
LLM_ALLOW_MINORS = _bool("LLM_ALLOW_MINORS")

MAX_UPLOAD_MB = _int("MAX_UPLOAD_MB", 200)      # the FencingAI limit is also 200 MB
MAX_VIDEO_S = _int("MAX_VIDEO_S", 300)
MAX_CLIP_S = 60                                 # FencingAI limit for the analyzed part
MAX_ANALYSES_PER_DAY = _int("MAX_ANALYSES_PER_DAY", 30)                  # one user
MAX_ONLINE_JOBS_PER_DAY = _int("MAX_ONLINE_JOBS_PER_DAY", 300)          # the whole server, to protect the token budget
MAX_VIDEOS = _int("MAX_VIDEOS", 40)                                     # stored at one time for one user
MAX_STORAGE_MB = _int("MAX_STORAGE_MB", 4000)                           # stored at one time for one user
MIN_FREE_DISK_MB = _int("MIN_FREE_DISK_MB", 5000)
VIDEO_RETENTION_DAYS = _int("VIDEO_RETENTION_DAYS", 7)
SESSION_DAYS = _int("SESSION_DAYS", 14)
MIN_AGE = 13                                    # below this, verified parental consent is necessary; not built

# ---------------------------------------------------------------- deployment (Render) settings
PRODUCTION = (os.environ.get("ENV") or "").strip().lower() == "production"
UPLOADS_DIR = os.environ.get("UPLOADS_DIR") or ""          # empty: the uploads folder next to server.py
PUBLIC_ORIGIN = (os.environ.get("PUBLIC_ORIGIN") or "").strip().rstrip("/")
ALLOWED_ORIGINS = [o.strip() for o in (os.environ.get("ALLOWED_ORIGINS") or "").split(",") if o.strip()]
if PRODUCTION and not os.environ.get("ALLOWED_HOSTS"):
    ALLOWED_HOSTS = ["*"]                                   # Render's host name; origins are checked separately

# Abuse and cost limits for the public MoveChat routes.
ANALYZE_PER_HOUR_PER_SESSION = _int("ANALYZE_PER_HOUR_PER_SESSION", 8)
ANALYZE_PER_DAY_PER_SESSION = _int("ANALYZE_PER_DAY_PER_SESSION", 15)
ANALYZE_PER_HOUR_PER_IP = _int("ANALYZE_PER_HOUR_PER_IP", 15)
ANALYZE_PER_DAY_PER_IP = _int("ANALYZE_PER_DAY_PER_IP", 30)
MAX_ACTIVE_JOBS_PER_SESSION = _int("MAX_ACTIVE_JOBS_PER_SESSION", 1)
MAX_ACTIVE_JOBS_PER_IP = _int("MAX_ACTIVE_JOBS_PER_IP", 2)
GLOBAL_ANALYSES_PER_DAY = _int("GLOBAL_ANALYSES_PER_DAY", 200)
YOUTUBE_PER_HOUR_PER_SESSION = _int("YOUTUBE_PER_HOUR_PER_SESSION", 60)
YOUTUBE_PER_HOUR_PER_IP = _int("YOUTUBE_PER_HOUR_PER_IP", 120)
