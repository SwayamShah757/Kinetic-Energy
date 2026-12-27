# Kinetic web service for Render. Build context: the Sports_App folder.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

# ffmpeg/ffprobe are used by the FencingAI pose script and the backend's video checks.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/requirements.txt backend/requirements.txt
RUN pip install -r backend/requirements.txt

# Backend code (no .env, data, tests or virtualenv: see .dockerignore).
COPY backend/app backend/app
# The old server module holds the MoveChat job, upload and YouTube logic that the backend reuses.
COPY server.py ./

# The Kinetic page and its files.
COPY index.html styles.css theme.css tutorial.css tutorial.js kinetic.css kinetic.js \
     avatar.js rig.js stage.js scenes.js demos.js retarget.js leaderboard.js \
     config.js pose.js metrics.js report.js chat.js app.js streak.js ./
COPY sample sample
COPY assets assets

# FencingAI pose script code only (never its .env).
COPY fencingai-starter/.claude/skills/fencingai-pose3d/scripts/pose3d.py \
     fencingai-starter/.claude/skills/fencingai-pose3d/scripts/sportkit.py \
     fencingai-starter/.claude/skills/fencingai-pose3d/scripts/

RUN useradd --system --uid 10001 kinetic && mkdir -p /var/data && chown -R kinetic /var/data
USER kinetic

ENV PORT=10000
EXPOSE 10000
CMD ["sh", "-c", "cd backend && exec python -m uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000} --proxy-headers --forwarded-allow-ips='*' --timeout-graceful-shutdown 30"]
