# FencingAI Monitor

A sports monitoring web app built on the FencingAI Pose API. Upload a sports video (or a `.pose.json` result) and get:

1. **Technique coach**: en garde stance width, knee over toe, back posture, lunge depth and recovery.
2. **Injury-risk alerts**: knee valgus (knee caving in), front knee past the toes, left/right knee asymmetry, landing impact / sudden stops, each with a severity (low / medium / high) and timestamps.
3. **Athlete progress dashboard**: saves sessions per athlete in SQLite and charts metric trends over time.
4. **Bout analysis** (two people): distance between them over time, footwork counts (advances, retreats, lunges) and speed, and sword actions when the result has sword data.
5. Bonus: a **skeleton viewer** with a frame slider, play button, video view (2D) and side view (3D).

- Backend: Python + FastAPI (`backend/`)
- Frontend: Vite + React, styled with **styled-components**, charts with Recharts (`frontend/`)
- In production the backend also serves the built frontend, so you only run one server.

## How it uses the skill

This folder lives at `fencingai-starter/monitor/`, next to the skill at `fencingai-starter/.claude/skills/fencingai-pose3d/`.
The backend finds the skill with a relative path (`monitor/../.claude/skills/fencingai-pose3d`). You can override it with the `SKILL_DIR` environment variable.

It runs the skill's scripts as separate programs:

- `scripts/pose3d.py --price SECONDS --fps F --people P [--sword]` to show the token price before an online run
- `scripts/pose3d.py VIDEO --out ...` for the online FencingAI model
- `scripts/pose3d_local.py VIDEO --out ...` for the free local model
- `scripts/sportkit.py` is imported for analysis helpers (joint angles, smoothing, speed, body scale, distance between people, height above feet)

The scripts load `POSE_API_KEY` from the skill's `.env` themselves. The app never reads, prints or logs the key.

## Setup on your Mac (one time)

```bash
cd /Users/swayam/Desktop/Sports_App/fencingai-starter/monitor

# backend
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cd ..

# frontend
cd frontend
npm install
npm run build        # needed for production mode
cd ..
```

`ffprobe` (from ffmpeg, `brew install ffmpeg`) is optional. It lets the app read a video's length for the price check. Without it, type the start/end seconds before checking the price.

## Run: development mode (two terminals, auto-reload)

Terminal 1, backend:
```bash
cd /Users/swayam/Desktop/Sports_App/fencingai-starter/monitor/backend
source .venv/bin/activate
uvicorn app.main:app --reload --port 8000
```

Terminal 2, frontend:
```bash
cd /Users/swayam/Desktop/Sports_App/fencingai-starter/monitor/frontend
npm run dev
```
Open http://localhost:5173 (Vite forwards `/api` to the backend on port 8000).

## Run: production mode (one server)

```bash
cd /Users/swayam/Desktop/Sports_App/fencingai-starter/monitor/frontend && npm run build
cd ../backend && source .venv/bin/activate
uvicorn app.main:app --port 8000
```
Open http://localhost:8000

## Using it

1. Drop a video or a `.pose.json`, or click **Load example pose result**.
2. For a video, pick a model. The app shows both options and a recommendation:
   - **Fast local model**: free, runs on your computer in seconds. Best when one person is clearly in view. Good for angles, posture and timing. It does not measure distance across the floor. The first run may install MediaPipe (about 280 MB, needs internet once).
   - **Online FencingAI model**: uses tokens. Better for several people (bouts), distance, speed across the floor, jump height and the sword. Choose fps, people (pick **2** for a bout) and sword. Click **Check token price**, then **Confirm and run**. Nothing is charged until you confirm.
3. Look through the tabs: Technique coach, Injury-risk alerts, Bout analysis, Progress dashboard, Skeleton.
4. On the dashboard, type an athlete name and click **Save to dashboard** to track progress over sessions.

Deep links for demos: `/?demo=example` loads the bundled example, `/?demo=bout` loads the synthetic two-person file, and `&tab=injury` (or coach, bout, dashboard, skeleton) opens a tab.

## Thresholds (and why)

All distances are in meters. Lengths are often divided by leg length (hip to ankle) so they work for athletes of any size.

| Check | Thresholds | Why |
|---|---|---|
| Stance width (guard, not lunging) | narrow < 0.55, good 0.65-1.10, wide > 1.25 x leg length | A classic en garde is about 1-1.5 shoulder widths, roughly 0.7-1.0 leg lengths. The example clip measures 0.72. |
| Knee over toe (front leg, deep bends) | watch > 0 cm, flag > 5 cm past the toes | A knee slightly past the toes happens in a deep lunge. More than about 5 cm puts extra load on the knee. Measured forward along the stance line, because the back foot points sideways. |
| Back posture | watch > 20°, flag > 30° from vertical (90th percentile) | Fencers lean a little. A big lean means the balance is off. |
| Lunge detection | front knee below 125° (and at least 20° below its guard angle), ends above 140° | Lunges show up as clear dips in the front-knee angle. The two thresholds (hysteresis) stop small wobbles from being counted twice. |
| Lunge depth | shallow < 5%, very deep > 30% of leg length | Hip drop during a lunge is usually modest (about 5-15%). |
| Recovery | slow > 1.2 s from the bottom back to guard | A slow return to guard leaves the fencer open. |
| Knee valgus | low 4 cm, medium 6 cm, high 9 cm inward of the 3D hip-ankle line | A few cm of inward drift is normal noise. More than 6 cm while the knee is bent is a known ACL-risk pattern. Measured in 3D so a knee moving forward is not mistaken for caving in. |
| Knee past toe (injury) | low 5 cm, medium 8 cm, high 12 cm | Same idea as the coach check, graded by how far past. |
| Left/right asymmetry | low 10°, medium 15°, high 25°, capped at medium | Side-on sports like fencing load the front and back leg differently on purpose, so this is a watch item, not a danger sign. |
| Landing impact | low 1.5, medium 2.2, high 3.0 m/s downward hip speed followed by a quick stop | Normal footwork drops the hips well under 1 m/s (the example peaks at 0.54). A jump landing is faster. |
| Advance / retreat | hips moving toward / away from the opponent faster than 0.35 m/s for at least 0.15 s | Slower than that is mostly swaying or noise. |

These are coaching heuristics, not medical advice.

## Files

```
monitor/
  README.md
  examples/                 example_result.pose.json, synthetic_bout_two_people.pose.json (made from the example, for testing bouts)
  backend/
    requirements.txt
    app/main.py             API endpoints, upload, price, run jobs, dashboard, serves frontend/dist
    app/runner.py           runs the skill scripts as subprocesses
    app/db.py               SQLite (data/monitor.db)
    app/analysis/           common.py, coach.py, injury.py, bout.py, report.py, _sportkit_fallback.py
    tests/test_api.py       pytest
  frontend/
    package.json, vite.config.js, index.html
    src/                    main.jsx, App.jsx, Charts.jsx, SkeletonViewer.jsx, styles.js
```

Data (uploads and the SQLite database) is stored in `monitor/data/`. Change it with `MONITOR_DATA_DIR`.

## Tests

```bash
cd backend && source .venv/bin/activate
pip install pytest httpx
python -m pytest -q tests
```
