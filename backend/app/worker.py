"""Runs analyses one at a time in the background, because FencingAI accepts one job per account at a time."""
import json
import logging
import shutil
import threading
from pathlib import Path

from . import auth, coach, config, db, pose_engine, sports, video
from .errors import ApiError, Cancelled, PoseError
from .movement import Movement

log = logging.getLogger("app.worker")
_wake, _stop = threading.Event(), threading.Event()
_threads = []


def start():
    """A job that was running when the server stopped goes back in line. It continues its remote job if it has one."""
    _stop.clear()
    _remove_leftovers()
    db.run("UPDATE analyses SET status='queued', stage='In line' WHERE status='running'")
    for target, name in ((_loop, "analysis"), (_clean, "cleanup")):
        t = threading.Thread(target=target, name=name, daemon=True)
        t.start()
        _threads.append(t)


def _remove_leftovers():
    """A sudden stop can leave temporary videos and pose files without an owner. Personal data must not stay behind."""
    tmp = config.DATA_DIR / "tmp"
    shutil.rmtree(tmp, ignore_errors=False)
    tmp.mkdir()
    for folder, table, column in (("videos", "videos", "path"), ("poses", "analyses", "pose_path")):
        known = {Path(r[column]).name.split(".")[0] for r in db.many(f"SELECT {column} FROM {table}") if r[column]}
        for f in (config.DATA_DIR / folder).iterdir():
            if f.name.split(".")[0] not in known:
                f.unlink()
                log.info("removed a file without an owner")


def alive():
    return bool(_threads) and all(t.is_alive() for t in _threads)


def stop():
    _stop.set()
    _wake.set()
    for t in _threads:
        t.join(timeout=5)
    _threads.clear()


def wake():
    _wake.set()


def _loop():
    while not _stop.is_set():
        try:
            job = db.one("SELECT * FROM analyses WHERE status='queued' ORDER BY created LIMIT 1")
            if job:
                process(job)
                continue
        except Exception:
            # One bad moment, such as a locked database, must not stop every later analysis.
            log.exception("the worker had an error; it continues")
            db_retry_wait()
            continue
        _wake.wait(5)
        _wake.clear()


def db_retry_wait():
    """Put a half-finished job back in line, then wait a moment."""
    _stop.wait(2)
    try:
        db.run("UPDATE analyses SET status='queued', stage='In line' WHERE status='running'")
    except Exception:
        log.exception("could not put the job back in line; it goes back at the next start")


def _clean():
    while not _stop.is_set():
        try:
            video.delete_expired()
            db.run("DELETE FROM usage WHERE created<?", db.now() - 2 * 86400)
            db.forget()
        except Exception:
            log.exception("cleanup failed; it runs again in one hour")
        _stop.wait(3600)


def process(job):
    """One analysis from start to finish. Every failure ends in the job's error field, never in silence."""
    def progress(fraction, stage):
        if _stop.is_set():              # the server stops; the job goes back in line at the next start
            raise Cancelled
        if not db.update("analyses", job["id"], progress=round(fraction, 3), stage=stage):
            raise Cancelled

    path, saved = config.DATA_DIR / "poses" / f"{job['id']}.json", False
    if not db.update("analyses", job["id"], status="running", stage="Starting", error=None):
        return
    try:
        if job["pose_path"]:            # imported pose data: there is no video to analyze
            pose = json.loads(Path(job["pose_path"]).read_text())
        else:
            source = db.one("SELECT * FROM videos WHERE id=? AND deleted=0", job["video_id"])
            if not source:
                raise PoseError("The video was deleted before the analysis started.")
            pose = pose_engine.run(job["engine"], Path(source["path"]), source["info"], job["options"], progress, job["remote_job_id"],
                                   lambda remote: db.update("analyses", job["id"], remote_job_id=remote))
        pose_engine.check(pose)
        if not any(f["detected"] for p in pose.get("people") or [pose] for f in p["frames"]):
            raise PoseError("Nobody was found in this part of the video. Select another part, or click the athlete.")
        progress(0.9, "Measuring the movement")
        path.write_text(json.dumps(pose))
        result = analyze(job, pose)
        saved = db.run("UPDATE analyses SET status='done', stage='Done', progress=1, pose_path=?, result=?, finished=? WHERE id=?",
                       str(path), json.dumps(result), db.now(), job["id"])
        log.info("analysis done")
    except Cancelled:
        log.info("analysis cancelled: it was deleted, or the server stops")
    except (PoseError, ApiError) as e:
        log.warning("analysis failed: %s", e)
        keep = job["remote_job_id"] or (db.one("SELECT remote_job_id FROM analyses WHERE id=?", job["id"]) or {}).get("remote_job_id")
        db.update("analyses", job["id"], status="error", stage="Failed", error=str(e), finished=db.now(),
                  remote_job_id=keep if getattr(e, "can_resume", False) else None)
    except Exception:
        log.exception("analysis crashed")
        db.update("analyses", job["id"], status="error", stage="Failed", finished=db.now(),
                  error="Something went wrong on our side. Try again.")
    finally:
        if not saved and not job["pose_path"] or not db.one("SELECT id FROM analyses WHERE id=?", job["id"]):
            path.unlink(missing_ok=True)


def analyze(job, pose):
    user = db.one("SELECT * FROM users WHERE id=?", job["user_id"])
    if not user:
        raise PoseError("The account was deleted.")
    row = db.one("SELECT data FROM profiles WHERE user_id=?", job["user_id"])
    profile = row["data"] if row else {}
    result = sports.analyze(job["sport"], job["event"], Movement(pose, profile), profile)
    previous = coach.last_same_engine(coach.past(job["user_id"], job["sport"], job["event"], before=job["created"]), job["engine"])
    # The engines count time from the start of the selected part. People see the time of the whole video.
    start = job["options"].get("start") or 0
    result["clip_start_s"] = start
    for m in result["metrics"]:
        m["at_s"] = None if m["at_s"] is None else round(m["at_s"] + start, 3)
    for f in result["findings"]:
        f["at_s"] = [round(t + start, 3) for t in f["at_s"]]
    result["changes"] = coach.changes(result, previous)
    result["previous_analysis_id"] = previous["id"] if previous else None
    result["review"] = coach.review(result, profile, auth.is_minor(user))
    return result
