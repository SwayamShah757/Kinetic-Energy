"""Where pose data comes from. Two engines give the same JSON shape: FencingAI (online) and a free local model."""
import json
import logging
import math
import os
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import httpx

from . import config, video
from .errors import ApiError, PoseError

log = logging.getLogger("app.pose")
ENGINES = ("fencingai", "local")
POLL_S = 3.0
LOCAL_POLL_S = 0.5
STATUS_S = 45
_status, _status_at, _status_lock = None, 0.0, threading.Lock()


def _client(timeout=60):
    return httpx.Client(base_url=config.POSE_API_URL, timeout=timeout,
                        headers={"Authorization": f"Bearer {config.POSE_API_KEY}"})


def _detail(r):
    try:
        return str(r.json().get("detail") or r.reason_phrase)
    except ValueError:
        return r.reason_phrase


def local_ready():
    return (config.LOCAL_POSE_SCRIPT.is_file()
            and (config.LOCAL_POSE_HOME / "pose_landmarker_full.task").is_file()
            and os.access(config.LOCAL_POSE_HOME / "venv/bin/python", os.X_OK))


def status():
    """What can be used now. The answer is kept for a short time, so that many page loads make only one request."""
    global _status, _status_at
    if not _status_lock.acquire(blocking=_status is None):
        return _status                      # another request is refreshing it
    try:
        if _status is None or time.monotonic() - _status_at > STATUS_S:
            _status, _status_at = _ask_status(), time.monotonic()
        return _status
    finally:
        _status_lock.release()


def _ask_status():
    """Never raises: the page needs an answer when the service is down too."""
    online = {"available": False, "reason": None, "tokens_remaining": None}
    if not config.POSE_API_KEY:
        online["reason"] = "No POSE_API_KEY is set."
    else:
        try:
            with _client(4) as c:
                models, usage = c.get("/v1/models"), c.get("/v1/usage")
            models.raise_for_status()
            usage.raise_for_status()
            online["available"] = any(m.get("available") for m in models.json()["models"])
            online["reason"] = None if online["available"] else "The FencingAI model is offline."
            online["tokens_remaining"] = usage.json().get("remaining")
        except (httpx.HTTPError, KeyError, ValueError) as e:
            log.warning("FencingAI status check failed: %s", type(e).__name__)
            online["reason"] = "FencingAI could not be reached."
    ready = local_ready()
    return {"fencingai": online,
            "local": {"available": ready, "reason": None if ready else "The local model is not installed. See backend/README.md."}}


def price(seconds, fps):
    with _client(15) as c:
        r = c.get("/v1/price", params={"seconds": round(seconds, 2), "fps": fps, "people": 1})
    r.raise_for_status()
    return r.json().get("tokens")


def people(path, t):
    """Who is in the picture at t seconds. This request is free."""
    if not config.POSE_API_KEY:
        raise ApiError(503, "POSE_UNAVAILABLE", "No POSE_API_KEY is set.")
    try:
        with open(path, "rb") as f, _client(120) as c:
            r = c.post("/v1/people", data={"t": str(t)}, files={"video": (f"clip{Path(path).suffix}", f, "video/mp4")})
    except httpx.HTTPError as e:
        raise ApiError(502, "POSE_UNAVAILABLE", "FencingAI could not be reached. Click the athlete in the picture instead.") from e
    if r.status_code >= 400:
        raise ApiError(502 if r.status_code >= 500 else 400, "PEOPLE_FAILED", _detail(r))
    return r.json()


def slow_factor(info, high_fps):
    """How many times to slow the clip so that every recorded frame is analyzed. 1 = leave it alone."""
    return max(1, round(info["fps"] / 30)) if high_fps and info["fps"] >= 50 else 1


def run(engine, path, info, options, progress, saved_job=None, on_job=lambda job_id: None):
    """Analyze one person. progress(fraction, text) reports; on_job saves the remote id so a restart can continue."""
    if engine == "local":
        return _run_local(path, options, progress)
    factor = slow_factor(info, options.get("high_fps"))
    if factor == 1:
        return _run_fencingai(path, options, progress, saved_job, on_job)
    start, end = options.get("start") or 0.0, options.get("end") or info["duration_s"]
    sent = {**options, "start": None, "end": None, "fps": 30}
    if options.get("target"):
        sent["target"] = {**options["target"], "t": (options["target"]["t"] - start) * factor}
    with tempfile.TemporaryDirectory(dir=config.DATA_DIR / "tmp") as tmp:
        slow = Path(tmp) / "slow.mp4"
        if not saved_job:
            progress(0.02, "Preparing slow motion")
            video.stretch(path, slow, factor, start, end)
        pose = _run_fencingai(slow, sent, progress, saved_job, on_job)
    return real_time(pose, factor)


def real_time(pose, factor):
    """Undo the slow motion: the positions stay, the clock runs `factor` times faster."""
    pose["video"]["fps"] = pose["video"]["fps"] * factor
    pose["video"]["duration_s"] = round(pose["video"]["duration_s"] / factor, 4)
    pose["video"]["slow_motion_factor"] = factor
    for person in pose.get("people") or [pose]:
        for f in person["frames"]:
            f["t"] = round(f["t"] / factor, 5)
    return pose


def _fields(options):
    fields = {"target": json.dumps(options["target"]) if options.get("target") else "largest"}
    for name in ("fps", "start", "end"):
        if options.get(name) is not None:
            fields[name] = str(options[name])
    if options.get("static_cam"):
        fields["static_cam"] = "true"
    return fields


def _run_fencingai(path, options, progress, saved_job, on_job):
    deadline = time.monotonic() + config.POSE_TIMEOUT_S
    with _client(300) as c:
        job = saved_job or _submit(c, path, options, progress, deadline)
        if not saved_job:
            on_job(job)
        drops = 0
        while time.monotonic() < deadline:
            try:
                r = c.get(f"/v1/jobs/{job}")
                busy = r.status_code == 429 or r.status_code >= 500
            except httpx.TransportError:
                r, busy = None, True
            if busy:
                # The job is submitted and charged, so keep asking until the time limit. Never submit it again.
                drops += 1
                progress(0.05, "Waiting for FencingAI to answer")
                time.sleep(POLL_S * min(1 + drops, 10))
                continue
            if r.status_code >= 400:
                raise PoseError(f"FencingAI: {_detail(r)}")
            drops, state = 0, r.json()
            if state["status"] == "done":
                return state["result"]
            if state["status"] == "error":
                raise PoseError(f"FencingAI: {state.get('error') or 'the job failed'}")
            ahead = state.get("jobs_ahead")
            text = f"In line, {ahead} ahead" if ahead else "Finding the joints"
            progress(0.05 + 0.8 * float(state.get("progress") or 0), text)
            time.sleep(POLL_S)
    raise PoseError("FencingAI did not answer in time. Press retry to continue the same job.", can_resume=True)


def _submit(c, path, options, progress, deadline):
    """Send the video. A 429 means that another job of this account is active, so wait and send again."""
    while time.monotonic() < deadline:
        progress(0.04, "Sending the video")
        try:
            with open(path, "rb") as f:
                r = c.post("/v1/pose3d", data=_fields(options), files={"video": (f"clip{Path(path).suffix}", f, "video/mp4")})
        except httpx.TransportError as e:
            # The job may have started, so sending again could charge twice.
            raise PoseError("The upload to FencingAI was interrupted. Try again.") from e
        if r.status_code == 429:
            progress(0.03, "Waiting for another analysis to finish")
            time.sleep(10)
            continue
        if r.status_code == 402:
            raise PoseError("There are not enough FencingAI tokens. Use a shorter part or the local engine.")
        if r.status_code == 503:
            raise PoseError("The FencingAI model is offline. Use the local engine or try later.")
        if r.status_code >= 400:
            raise PoseError(f"FencingAI: {_detail(r)}")
        return r.json()["job_id"]
    raise PoseError("FencingAI stayed busy for too long. Try again later.")


def _run_local(path, options, progress):
    if not local_ready():
        raise PoseError("The local model is not installed on this server.")
    progress(0.1, "Finding the joints on this computer")
    with tempfile.TemporaryDirectory(dir=config.DATA_DIR / "tmp") as tmp:
        # The script writes its check picture next to the video, so give it a link inside the temporary folder.
        link, out = Path(tmp) / f"clip{Path(path).suffix}", Path(tmp) / "pose.json"
        os.symlink(Path(path).resolve(), link)
        python = config.LOCAL_POSE_HOME / "venv" / "bin" / "python"
        cmd = [str(python), str(config.LOCAL_POSE_SCRIPT), str(link), "--out", str(out), "--fps", str(options.get("fps") or 30)]
        for name in ("start", "end"):
            if options.get(name) is not None:
                cmd += [f"--{name}", str(options[name])]
        if options.get("target"):
            t = options["target"]
            cmd += ["--target", f"{t['x']},{t['y']},{t['t']}"]
        # The child gets no secrets: only what a Python process needs.
        env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "LANG") if k in os.environ} | {"POSE_LOCAL_INSIDE": "1"}
        deadline, errors = time.monotonic() + config.POSE_TIMEOUT_S, Path(tmp) / "errors.txt"
        with open(errors, "wb") as err, subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=err, env=env, stdin=subprocess.DEVNULL) as child:
            try:
                while child.poll() is None:
                    if time.monotonic() > deadline:
                        raise PoseError("The local model took too long. Try a shorter part of the video.")
                    progress(0.1, "Finding the joints on this computer")        # raises Cancelled when the job was deleted
                    time.sleep(LOCAL_POLL_S)
            finally:
                if child.poll() is None:
                    child.kill()
        if child.returncode or not out.exists():
            log.error("local model failed: %s", errors.read_text(errors="replace")[-400:])
            raise PoseError("The local model could not analyze this clip. Check that the athlete is clearly in view.")
        return json.loads(out.read_text())


def check(pose):
    """Reject anything that does not have the documented shape before we calculate with it."""
    def need(ok, what):
        if not ok:
            raise PoseError(f"This is not valid pose data: {what}.")

    need(isinstance(pose, dict), "it is not a JSON object")
    names, vid, coords = pose.get("joint_names"), pose.get("video"), pose.get("coordinate_system")
    need(isinstance(names, list) and 0 < len(names) <= 100 and all(isinstance(n, str) for n in names), "joint_names is missing")
    need(isinstance(vid, dict) and _number(vid.get("fps")) and 0 < vid["fps"] <= 1000, "video.fps is missing")
    need(isinstance(coords, dict) and coords.get("space") in ("world", "body"), "coordinate_system.space is not world or body")
    need(isinstance(pose.get("model"), str) and pose["model"].strip(), "model is missing")
    need(coords.get("units") in ("meters", "metres", "m"), "3D joints must use meters")
    need(len(set(names)) == len(names), "duplicate joint names")
    required = {"pelvis", "neck"} | {f"{side}_{part}" for side in ("left", "right")
                                     for part in ("hip", "knee", "ankle", "foot", "shoulder", "elbow", "wrist", "hand")}
    need(required.issubset(names), "use a full-body export with all joints")
    need(isinstance(pose.get("skeleton"), list), "skeleton is missing")
    for pair in pose["skeleton"]:
        need(isinstance(pair, list) and len(pair) == 2 and all(isinstance(i, int) and 0 <= i < len(names) for i in pair),
             "skeleton has a wrong joint index")
    people_ = pose.get("people")
    need(people_ is None or (isinstance(people_, list) and people_ and all(isinstance(p, dict) for p in people_)), "people is empty")
    if people_ is not None:
        ids = [person.get("person") for person in people_]
        need(all(type(i) is int for i in ids) and ids[0] == 1 and len(set(ids)) == len(ids),
             "people need distinct numbers with person 1 first")
    for person in people_ or [pose]:
        frames = person.get("frames")
        need(isinstance(frames, list) and 2 <= len(frames) <= 20000, "expected 2 to 20000 frames")
        for f in frames:
            need(isinstance(f, dict) and isinstance(f.get("detected"), bool) and _number(f.get("t")), "a frame has no time")
            if f["detected"]:
                need(_points(f.get("joints"), len(names), 3), "a frame has wrong joints")
                need("joints_2d" not in f or _points(f["joints_2d"], len(names), 2), "a frame has wrong joints_2d")
    return pose


def _number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _points(value, count, size):
    return (isinstance(value, list) and len(value) == count
            and all(isinstance(p, list) and len(p) == size and all(_number(c) for c in p) for p in value))
