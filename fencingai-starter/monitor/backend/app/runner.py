"""Run the skill's scripts as subprocesses. The scripts load POSE_API_KEY from the skill's .env
themselves; this app never reads, prints or logs the key."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from .analysis.common import SCRIPTS_DIR, SKILL_DIR

POSE_SCRIPT = SCRIPTS_DIR / "pose3d.py"
LOCAL_SCRIPT = SCRIPTS_DIR / "pose3d_local.py"

_KEY_RE = re.compile(r"(POSE_API_KEY\s*[=:]\s*)\S+", re.I)
_BEARER_RE = re.compile(r"(Bearer\s+)\S+", re.I)


def scrub(text):
    """Defensive: remove anything that looks like a key from script output before showing it."""
    if not text:
        return ""
    text = _KEY_RE.sub(r"\1***", text)
    text = _BEARER_RE.sub(r"\1***", text)
    key = os.environ.get("POSE_API_KEY")
    if key:
        text = text.replace(key, "***")
    return text


def skill_status():
    return {
        "skill_dir": str(SKILL_DIR),
        "skill_found": SKILL_DIR.is_dir(),
        "online_script": POSE_SCRIPT.exists(),
        "local_script": LOCAL_SCRIPT.exists(),
        "env_file_present": (SKILL_DIR / ".env").exists(),   # only whether it exists, never its contents
    }


def _run(args, timeout):
    proc = subprocess.run([sys.executable, *map(str, args)], capture_output=True, text=True,
                          timeout=timeout, cwd=str(SCRIPTS_DIR))
    return proc.returncode, scrub(proc.stdout), scrub(proc.stderr)


def video_duration(path):
    """Seconds, via ffprobe if available; else None."""
    if not shutil.which("ffprobe"):
        return None
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                              "default=nw=1:nk=1", str(path)], capture_output=True, text=True, timeout=30)
        return float(out.stdout.strip())
    except Exception:
        return None


def price(seconds, fps=30, people="one", sword=False):
    """Token price via: pose3d.py --price SECONDS --fps F --people P [--sword]."""
    if not POSE_SCRIPT.exists():
        raise RuntimeError(f"pose3d.py not found in {SCRIPTS_DIR}. Set SKILL_DIR to the fencingai-pose3d skill folder.")
    args = [POSE_SCRIPT, "--price", f"{seconds:g}", "--fps", f"{fps:g}", "--people", str(people)]
    if sword:
        args.append("--sword")
    code, out, err = _run(args, timeout=60)
    if code != 0:
        raise RuntimeError((err or out or "price check failed").strip()[-800:])
    try:
        data = json.loads(out)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", out, re.S)
        if not m:
            raise RuntimeError("Could not read the price from pose3d.py output: " + out.strip()[-400:])
        data = json.loads(m.group(0))
    return data


def run_model(model, video_path, out_path, opts):
    """Run local or online model. Returns (pose_json_path, log)."""
    script = LOCAL_SCRIPT if model == "local" else POSE_SCRIPT
    if not script.exists():
        raise RuntimeError(f"{script.name} not found in {SCRIPTS_DIR}. Set SKILL_DIR to the fencingai-pose3d skill folder.")
    args = [script, str(video_path), "--out", str(out_path)]
    if opts.get("fps"):
        args += ["--fps", f"{float(opts['fps']):g}"]
    if opts.get("start") is not None:
        args += ["--start", f"{float(opts['start']):g}"]
    if opts.get("end") is not None:
        args += ["--end", f"{float(opts['end']):g}"]
    if opts.get("target"):
        args += ["--target", str(opts["target"])]
    if model == "online":
        if opts.get("people"):
            args += ["--people", str(opts["people"])]
        if opts.get("sword"):
            args.append("--sword")
        if opts.get("static_cam"):
            args.append("--static-cam")
    timeout = 60 * 30 if model == "local" else 60 * 20
    code, out, err = _run(args, timeout=timeout)
    log = (err + "\n" + out).strip()
    if code != 0:
        raise RuntimeError(log[-1500:] or f"{script.name} failed")
    result = Path(out_path)
    if not result.exists():
        # fall back to the script's default output name
        default = Path(video_path).with_suffix("")
        default = default.parent / (default.name + ".pose.json")
        if default.exists():
            result = default
        else:
            raise RuntimeError("The model finished but no .pose.json was written.\n" + log[-800:])
    return result, log
