"""FencingAI monitoring backend."""
import json
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import db, runner
from .analysis.common import MONITOR_DIR, clean
from .analysis.report import build_report, skeleton_payload

UPLOADS = db.DATA_DIR / "uploads"
UPLOADS.mkdir(parents=True, exist_ok=True)
FRONTEND_DIST = MONITOR_DIR / "frontend" / "dist"
EXAMPLE = MONITOR_DIR / "examples" / "example_result.pose.json"

app = FastAPI(title="FencingAI Monitor")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

UPLOADS_INDEX = {}   # upload_id -> dict
ANALYSES = {}        # analysis_id -> {"data": pose dict, "report": report, "pose_path": str}
JOBS = {}            # job_id -> dict
LOCK = threading.Lock()

VIDEO_EXT = {".mp4", ".mov", ".m4v", ".avi", ".webm", ".mkv"}


def safe_name(name):
    name = Path(name or "file").name
    return re.sub(r"[^A-Za-z0-9._-]+", "_", name)[:120] or "file"


def store_analysis(data, source_name, pose_path=None):
    if not isinstance(data, dict) or not ("frames" in data or "people" in data) or "joint_names" not in data:
        raise HTTPException(400, "This doesn't look like a FencingAI .pose.json result (no frames/people or joint_names).")
    try:
        report = build_report(data, source_name)
    except Exception as e:  # analysis bug or unexpected schema
        raise HTTPException(422, f"Could not analyze this pose file: {type(e).__name__}: {e}")
    aid = uuid.uuid4().hex[:12]
    ANALYSES[aid] = {"data": data, "report": report, "pose_path": str(pose_path) if pose_path else None,
                     "source_name": source_name}
    return aid, report


@app.get("/api/health")
def health():
    return {"ok": True, **runner.skill_status()}


@app.get("/api/example")
def example():
    if not EXAMPLE.exists():
        raise HTTPException(404, "Example pose file not bundled.")
    data = json.loads(EXAMPLE.read_text())
    aid, report = store_analysis(data, "example_result.pose.json", EXAMPLE)
    return {"analysis_id": aid, "report": report}


@app.post("/api/upload")
async def upload(file: UploadFile = File(...)):
    name = safe_name(file.filename)
    ext = Path(name).suffix.lower()
    uid = uuid.uuid4().hex[:12]
    dest = UPLOADS / f"{uid}_{name}"
    content = await file.read()
    if len(content) > 200 * 1024 * 1024:
        raise HTTPException(413, "File is larger than 200 MB.")
    dest.write_bytes(content)
    if ext == ".json":
        try:
            data = json.loads(content)
        except json.JSONDecodeError:
            raise HTTPException(400, "That .json file isn't valid JSON.")
        aid, report = store_analysis(data, name, dest)
        return {"kind": "pose", "upload_id": uid, "analysis_id": aid, "report": report}
    if ext in VIDEO_EXT:
        dur = runner.video_duration(dest)
        UPLOADS_INDEX[uid] = {"path": dest, "name": name, "duration_s": dur}
        return {"kind": "video", "upload_id": uid, "filename": name, "duration_s": dur,
                "recommendation": recommend(dur)}
    raise HTTPException(400, "Upload a video (.mp4, .mov, ...) or a .pose.json result.")


def recommend(dur):
    return {
        "local": "Fast local model: free, runs on your computer in seconds. Best when one person is clearly in view. Angles, posture, reps and timing are good; distance across the floor is not measured.",
        "online": "Online FencingAI model: uses tokens and takes longer. Better for several people (bouts), busy backgrounds, distance, speed across the floor, jump height, and the sword.",
        "default": "For a bout or anything needing distance or the sword, pick the online model. For one athlete's form, the local model is usually enough.",
    }


class PriceReq(BaseModel):
    upload_id: str
    fps: float = 30
    people: str = "one"
    sword: bool = False
    start: Optional[float] = None
    end: Optional[float] = None


@app.post("/api/price")
def get_price(req: PriceReq):
    up = UPLOADS_INDEX.get(req.upload_id)
    if not up:
        raise HTTPException(404, "Unknown upload.")
    dur = up.get("duration_s")
    start = req.start or 0
    end = req.end if req.end is not None else dur
    seconds = (end - start) if (end is not None) else None
    if seconds is None:
        raise HTTPException(400, "Could not read the video length (ffprobe missing). Enter start/end seconds.")
    seconds = max(0.1, seconds)
    try:
        data = runner.price(seconds, req.fps, req.people, req.sword)
    except Exception as e:
        raise HTTPException(502, f"Price check failed: {e}")
    return {"seconds": round(seconds, 2), "fps": req.fps, "people": req.people, "sword": req.sword, "price": data}


class RunReq(BaseModel):
    upload_id: str
    model: str                      # "local" | "online"
    confirm: bool = False           # must be true for online (tokens)
    fps: Optional[float] = None
    people: Optional[str] = None
    sword: bool = False
    static_cam: bool = False
    start: Optional[float] = None
    end: Optional[float] = None
    target: Optional[str] = None


def _job_thread(job_id, model, path, opts):
    job = JOBS[job_id]
    try:
        out = path.parent / (path.stem + f".{model}.pose.json")
        result, log = runner.run_model(model, path, out, opts)
        data = json.loads(Path(result).read_text())
        aid, report = store_analysis(data, path.name.split("_", 1)[-1], result)
        job.update(status="done", analysis_id=aid, log=log[-2000:])
    except HTTPException as e:
        job.update(status="error", error=str(e.detail))
    except Exception as e:
        job.update(status="error", error=str(e)[-1500:])
    job["finished_at"] = time.time()


@app.post("/api/run")
def run(req: RunReq):
    up = UPLOADS_INDEX.get(req.upload_id)
    if not up:
        raise HTTPException(404, "Unknown upload.")
    if req.model not in ("local", "online"):
        raise HTTPException(400, "model must be 'local' or 'online'.")
    if req.model == "online" and not req.confirm:
        raise HTTPException(400, "The online model uses tokens. Check the price and confirm first.")
    job_id = uuid.uuid4().hex[:12]
    JOBS[job_id] = {"status": "running", "model": req.model, "started_at": time.time()}
    opts = req.model_dump()
    threading.Thread(target=_job_thread, args=(job_id, req.model, up["path"], opts), daemon=True).start()
    return {"job_id": job_id}


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Unknown job.")
    out = dict(job)
    if job.get("analysis_id"):
        out["report"] = ANALYSES[job["analysis_id"]]["report"]
    return out


def _analysis(aid):
    a = ANALYSES.get(aid)
    if not a:
        raise HTTPException(404, "Unknown analysis. Upload the file again.")
    return a


@app.get("/api/analysis/{aid}")
def get_analysis(aid: str):
    return _analysis(aid)["report"]


@app.get("/api/analysis/{aid}/skeleton")
def skeleton(aid: str, frame: int = 0, person: int = 1):
    return skeleton_payload(_analysis(aid)["data"], frame, person)


@app.get("/api/analysis/{aid}/pose.json")
def download_pose(aid: str):
    a = _analysis(aid)
    if a["pose_path"] and Path(a["pose_path"]).exists():
        return FileResponse(a["pose_path"], filename=Path(a["source_name"]).stem + ".pose.json")
    raise HTTPException(404, "No file.")


# ---------------- dashboard ----------------
class SaveReq(BaseModel):
    analysis_id: str
    athlete: str
    title: Optional[str] = None


@app.post("/api/sessions")
def save_session(req: SaveReq):
    a = _analysis(req.analysis_id)
    if not req.athlete.strip():
        raise HTTPException(400, "Athlete name is required.")
    r = a["report"]
    sid = db.add_session(req.athlete, req.title or a["source_name"], a["source_name"], r.get("model"),
                         req.analysis_id, r.get("metrics", {}), r)
    return {"session_id": sid}


@app.get("/api/athletes")
def athletes():
    return db.list_athletes()


@app.get("/api/athletes/{athlete_id}/sessions")
def sessions(athlete_id: int):
    rows = db.athlete_sessions(athlete_id)
    keys = []
    for r in rows:
        for k in r["metrics"]:
            if k not in keys:
                keys.append(k)
    trends = {k: [{"t": r["created_at"], "session_id": r["id"], "title": r["title"], "v": r["metrics"].get(k)}
                  for r in rows] for k in keys}
    return {"sessions": rows, "trends": trends}


@app.get("/api/sessions/{session_id}/report")
def session_report(session_id: int):
    r = db.get_session_report(session_id)
    if r is None:
        raise HTTPException(404, "Unknown session.")
    return r


@app.delete("/api/sessions/{session_id}")
def delete_session(session_id: int):
    if not db.delete_session(session_id):
        raise HTTPException(404, "Unknown session.")
    return {"ok": True}


# ---------------- built frontend (production) ----------------
if FRONTEND_DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{full_path:path}")
    def spa(full_path: str):
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(FRONTEND_DIST / "index.html")
