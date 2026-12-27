#!/bin/bash
# Double-click to start MoveChat.
# MoveChat is now served by the backend in ./backend (same address as before: http://127.0.0.1:8000).
cd "$(dirname "$0")" || exit 1
URL="http://127.0.0.1:8000"
if curl -s -o /dev/null --max-time 1 "$URL/api/health"; then
  echo "MoveChat is already running."
  open "$URL"
  exit 0
fi
PY="backend/.venv/bin/python"
if [ ! -x "$PY" ]; then
  echo "Setting up the backend (first run only)…"
  python3 -m venv backend/.venv && "$PY" -m pip install -q -r backend/requirements.txt || {
    echo "Could not set up the backend. Check that Python 3 is installed."; read -r -p "Press Return to close."; exit 1; }
fi
( for i in $(seq 1 100); do
    if curl -s -o /dev/null --max-time 1 "$URL/api/health"; then open "$URL"; break; fi
    sleep 0.2
  done ) &
cd backend && exec .venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --timeout-graceful-shutdown 30

