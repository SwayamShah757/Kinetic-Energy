#!/usr/bin/env python3
"""Kinetic local server (Python 3 standard library only).

Serves the app at http://127.0.0.1:8000, sends uploaded videos to the
FencingAI pose3d.py script, and looks up YouTube coaching videos.

This file never reads the FencingAI API key. pose3d.py loads its own .env.
"""
import json
import math
import os
import queue
import re
import shutil
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# ---------------------------------------------------------------- settings
ROOT = Path(__file__).resolve().parent
# Path to the FencingAI script. Relative paths are relative to this folder.
# The MOVECHAT_POSE3D environment variable overrides it (handy for testing).
POSE3D_PATH = os.environ.get("MOVECHAT_POSE3D") or "./fencingai-starter/.claude/skills/fencingai-pose3d/scripts/pose3d.py"
HOST = "127.0.0.1"
PORT = int(os.environ.get("MOVECHAT_PORT") or 8000)
UPLOADS = ROOT / "uploads"
MAX_SECONDS = 60.0          # longest part of a clip FencingAI accepts per job
MAX_VIDEO_BYTES = 200 * 1024 * 1024
TOKENS_PER_SECOND = 5
VIDEO_TYPES = {".mp4": "video/mp4", ".mov": "video/quicktime"}
UPLOAD_TYPES = {".mp4", ".mov", ".webm"}   # .webm (camera recordings) is converted to .mp4
# -------------------------------------------------------------------------

KEY_RE = re.compile(r"fai_[A-Za-z0-9_-]+")
BEARER_RE = re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._\-]+")

FRIENDLY = {
    400: "FencingAI couldn't use this video or these settings. Try a shorter trim or a different clip.",
    401: "The FencingAI API key was rejected. Check the key in the starter folder's .env file.",
    402: "You're out of FencingAI movement credits. Try a shorter trim or a lower frame rate.",
    429: "FencingAI is already running a job for this key. Wait for it to finish, then try again.",
    503: "FencingAI is busy or temporarily unavailable. Wait a moment and try again.",
}

# Only these files are served from the app folder, so the starter folder
# (and its .env) can never be fetched through this server.
STATIC_FILES = {"index.html", "styles.css", "config.js", "pose.js", "metrics.js",
                "report.js", "chat.js", "app.js", "theme.css", "streak.js", "favicon.ico",
                "tutorial.js", "tutorial.css",
                "kinetic.js", "kinetic.css", "record.js", "record.css", "avatar.js", "rig.js", "stage.js", "scenes.js",
                "demos.js", "retarget.js", "leaderboard.js"}
STATIC_DIRS = {"sample", "assets"}
MIME = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8", ".json": "application/json",
        ".ico": "image/x-icon", ".png": "image/png", ".svg": "image/svg+xml", ".glb": "model/gltf-binary", ".mp4": "video/mp4"}


def scrub(text):
    text = KEY_RE.sub("fai_[hidden]", str(text))
    return BEARER_RE.sub(r"\1[hidden]", text)


def pose3d_path():
    p = Path(POSE3D_PATH).expanduser()
    return p if p.is_absolute() else (ROOT / p).resolve()


# ---------------------------------------------------------------- jobs
JOBS = {}
JOBS_LOCK = threading.Lock()
WORK = queue.Queue()


def public_job(job):
    return {
        "job_id": job["id"],
        "status": job["status"],
        "progress": scrub(job["progress"]),
        "percent": job["percent"],
        "log": [scrub(line) for line in job["log"][-12:]],
        "error": scrub(job["error"]) if job["error"] else None,
        "error_code": job["error_code"],
        "video_url": "/uploads/" + job["video"].name,
        "start": job["start"],
        "end": job["end"],
        "notice": job["notice"],
        "elapsed_s": round(time.time() - job["created"], 1),
    }


def add_log(job, line):
    line = scrub(line.strip())
    if not line:
        return
    job["log"].append(line)
    del job["log"][:-40]
    m = re.search(r"submitted;\s*(\d+) job", line)
    if m:
        ahead = int(m.group(1))
        job["progress"] = f"In line at FencingAI ({ahead} ahead)" if ahead else "Sent to FencingAI"
        return
    m = re.match(r"(queued|running)\s+(\d+)%(?:,\s*(\d+) job)?", line)
    if m:
        job["percent"] = int(m.group(2))
        if m.group(1) == "queued":
            ahead = m.group(3)
            job["progress"] = f"Queued at FencingAI ({ahead} ahead)" if ahead else "Queued at FencingAI"
        else:
            job["progress"] = f"Tracking your movement… {job['percent']}%"
        return
    if line.startswith("Saved "):
        job["progress"] = "Movement data ready"
        job["percent"] = 100


def fail(job, message, code=None):
    job["error"] = scrub(message)
    job["error_code"] = code
    job["progress"] = "Analysis failed"
    job["status"] = "error"


def explain_error(lines, returncode):
    text = "\n".join(lines)
    m = re.search(r"API error (\d{3}):?\s*(.*)", text)
    if m:
        code = int(m.group(1))
        detail = m.group(2).strip()
        msg = FRIENDLY.get(code, f"FencingAI returned an error ({code}).")
        if detail and detail != "None":
            msg += f" ({detail[:200]})"
        return msg, code
    if "POSE_API_KEY" in text:
        return FRIENDLY[401], 401
    if "Could not reach" in text:
        return "Couldn't reach FencingAI. Check your internet connection and try again.", 503
    m = re.search(r"Job failed:\s*(.*)", text)
    if m:
        return f"FencingAI couldn't analyze this clip: {m.group(1)[:200]}", 400
    tail = lines[-1][:200] if lines else f"exit code {returncode}"
    return f"The analysis stopped unexpectedly: {tail}", None


def run_job(job):
    script = pose3d_path()
    if not script.is_file():
        fail(job, f"Couldn't find the FencingAI script at {POSE3D_PATH}. Check POSE3D_PATH in server.py.")
        return
    job["status"] = "running"
    job["progress"] = "Uploading your video to FencingAI…"
    cmd = [sys.executable, str(script), str(job["video"])] + job["flags"]
    env = dict(os.environ, PYTHONUNBUFFERED="1")
    try:
        proc = subprocess.Popen(cmd, cwd=str(script.parent.parent), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                                text=True, encoding="utf-8", errors="replace")
        for line in proc.stdout:
            add_log(job, line)
        code = proc.wait()
    except OSError as e:
        fail(job, f"Couldn't start the FencingAI script: {e}")
        return
    out = Path(f"{job['video'].with_suffix('')}.pose.json")
    if code != 0:
        msg, err = explain_error(job["log"], code)
        fail(job, msg, err)
    elif not out.is_file():
        fail(job, "The analysis finished but no movement data came back.")
    else:
        job["result"] = out
        job["percent"] = 100
        job["progress"] = "Movement data ready"
        job["status"] = "done"


def worker():
    while True:
        job = WORK.get()
        try:
            run_job(job)
        except Exception as e:  # keep the worker alive
            fail(job, f"Unexpected server error: {e}")


def load_result(path):
    """Read pose JSON and turn NaN/Infinity into null so browsers can parse it."""
    data = json.loads(Path(path).read_text(encoding="utf-8"), parse_constant=lambda _c: None)
    return json.dumps(data, separators=(",", ":")).encode("utf-8")


# ---------------------------------------------------------------- video helpers
def video_duration(path):
    """Duration in seconds from an MP4/MOV 'mvhd' box, or None if unknown."""
    try:
        with open(path, "rb") as f:
            size = os.fstat(f.fileno()).st_size

            def boxes(start, end):
                pos = start
                while pos + 8 <= end:
                    f.seek(pos)
                    hdr = f.read(8)
                    if len(hdr) < 8:
                        return
                    length, kind = struct.unpack(">I4s", hdr)
                    head = 8
                    if length == 1:
                        length = struct.unpack(">Q", f.read(8))[0]
                        head = 16
                    elif length == 0:
                        length = end - pos
                    if length < head:
                        return
                    yield kind, pos + head, min(end, pos + length)
                    pos += length

            for kind, s, e in boxes(0, size):
                if kind != b"moov":
                    continue
                for k2, s2, _e2 in boxes(s, e):
                    if k2 != b"mvhd":
                        continue
                    f.seek(s2)
                    version = f.read(4)[0]
                    if version == 1:
                        f.read(16)
                        scale, dur = struct.unpack(">IQ", f.read(12))
                    else:
                        f.read(8)
                        scale, dur = struct.unpack(">II", f.read(8))
                    return dur / scale if scale else None
    except (OSError, struct.error, IndexError):
        return None
    return None


def parse_multipart(body, content_type):
    m = re.search(r'boundary=(?:"([^"]+)"|([^;]+))', content_type or "")
    if not m:
        raise ValueError("Expected a multipart/form-data upload.")
    boundary = (m.group(1) or m.group(2)).strip().encode()
    delim = b"--" + boundary
    fields, files = {}, {}
    pos = body.find(delim)
    while pos != -1:
        pos += len(delim)
        if body[pos:pos + 2] == b"--":
            break
        pos += 2  # CRLF
        head_end = body.find(b"\r\n\r\n", pos)
        if head_end == -1:
            break
        headers = body[pos:head_end].decode("utf-8", "replace")
        data_start = head_end + 4
        nxt = body.find(b"\r\n" + delim, data_start)
        if nxt == -1:
            break
        data = body[data_start:nxt]
        name = re.search(r'\bname="([^"]*)"', headers)
        fname = re.search(r'filename="([^"]*)"', headers)
        if name:
            if fname:
                files[name.group(1)] = (fname.group(1), data)
            else:
                fields[name.group(1)] = data.decode("utf-8", "replace").strip()
        pos = nxt + 2
    return fields, files


def number_field(fields, key, lo=None, hi=None):
    raw = fields.get(key, "")
    if raw == "":
        return None
    try:
        v = float(raw)
    except ValueError:
        raise ValueError(f"{key} must be a number.")
    if not math.isfinite(v) or (lo is not None and v < lo) or (hi is not None and v > hi):
        raise ValueError(f"{key} is out of range.")
    return v


def convert_webm(src):
    """Camera recordings from browsers without MP4 recording arrive as WebM; convert to MP4 with ffmpeg."""
    ffmpeg = shutil.which("ffmpeg")
    dst = src.with_suffix(".mp4")
    if not ffmpeg:
        src.unlink(missing_ok=True)
        raise ValueError("This recording is WebM and needs ffmpeg to convert it. Record in Safari, or upload an .mp4 or .mov.")
    try:
        r = subprocess.run([ffmpeg, "-y", "-v", "error", "-i", str(src), "-map", "0:v:0", "-an", "-c:v", "libx264",
                            "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(dst)],
                           stdin=subprocess.DEVNULL, capture_output=True, timeout=180)
        ok = r.returncode == 0 and dst.is_file() and dst.stat().st_size > 0
    except (OSError, subprocess.TimeoutExpired):
        ok = False
    src.unlink(missing_ok=True)
    if not ok:
        dst.unlink(missing_ok=True)
        raise ValueError("Couldn't convert this camera recording. Try recording again, or upload an .mp4 or .mov.")
    return dst


def create_job(fields, files):
    if "video" not in files:
        raise ValueError("No video was uploaded.")
    filename, data = files["video"]
    ext = Path(filename).suffix.lower()
    if ext not in UPLOAD_TYPES:
        raise ValueError("Please upload an .mp4 or .mov video.")
    if not data:
        raise ValueError("That video file is empty.")
    if len(data) > MAX_VIDEO_BYTES:
        raise ValueError("That video is over 200 MB. Trim or compress it first.")
    start = number_field(fields, "start", 0)
    end = number_field(fields, "end", 0)
    fps = number_field(fields, "fps", 1, 30)
    hinted = number_field(fields, "duration", 0)
    if start is not None and end is not None and end <= start:
        raise ValueError("The trim end must be after the trim start.")
    if end is not None and end <= 0:
        raise ValueError("The trim end must be after 0 seconds.")

    UPLOADS.mkdir(exist_ok=True)
    job_id = uuid.uuid4().hex[:12]
    stem = re.sub(r"[^A-Za-z0-9_-]+", "_", Path(filename).stem).strip("_")[:40] or "clip"
    video = UPLOADS / f"{stem}_{job_id}{ext}"
    video.write_bytes(data)
    if ext == ".webm":
        video = convert_webm(video)

    duration = video_duration(video) or hinted
    begin = start or 0.0
    notice = None
    if duration and begin >= duration:
        video.unlink()
        raise ValueError("The trim start is past the end of the video.")
    if end is None and duration and duration - begin > MAX_SECONDS:
        end = begin + MAX_SECONDS
        notice = (f"This clip is {duration:.0f} s long, and FencingAI analyzes up to 60 s at a time. "
                  f"Analyzing {begin:g}–{end:g} s.")
    elif end is not None and end - begin > MAX_SECONDS:
        end = begin + MAX_SECONDS
        notice = f"FencingAI analyzes up to 60 s at a time, so the trim was shortened to {begin:g}–{end:g} s."

    flags = []
    if start:
        flags += ["--start", f"{start:g}"]
    if end is not None:
        flags += ["--end", f"{end:g}"]
    if fps is not None:
        flags += ["--fps", f"{fps:g}"]
    if fields.get("static_cam", "").lower() in ("1", "true", "on", "yes"):
        flags.append("--static-cam")

    job = {"id": job_id, "status": "queued", "progress": "Waiting in line…", "percent": 0,
           "log": [], "error": None, "error_code": None, "video": video, "flags": flags,
           "start": begin, "end": end, "notice": notice, "result": None, "created": time.time()}
    with JOBS_LOCK:
        JOBS[job_id] = job
    WORK.put(job)
    return job


# ---------------------------------------------------------------- YouTube
YT_CACHE = OrderedDict()
YT_LOCK = threading.Lock()
USER_AGENT = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")


def yt_text(node):
    if not isinstance(node, dict):
        return ""
    if "simpleText" in node:
        return str(node["simpleText"])
    return "".join(str(r.get("text", "")) for r in node.get("runs", []) if isinstance(r, dict))


def find_renderers(node, out):
    if isinstance(node, dict):
        vr = node.get("videoRenderer")
        if isinstance(vr, dict) and vr.get("videoId"):
            out.append(vr)
            return
        for v in node.values():
            find_renderers(v, out)
    elif isinstance(node, list):
        for v in node:
            find_renderers(v, out)


def parse_youtube(html, limit=5):
    m = re.search(r"(?:var\s+ytInitialData|window\[\"ytInitialData\"\])\s*=\s*", html)
    if not m:
        return []
    data, _ = json.JSONDecoder().raw_decode(html, m.end())
    found = []
    find_renderers(data, found)
    videos, seen = [], set()
    for vr in found:
        vid = vr.get("videoId")
        if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", str(vid)) or vid in seen:
            continue
        seen.add(vid)
        thumbs = (vr.get("thumbnail") or {}).get("thumbnails") or []
        thumb = thumbs[-1].get("url") if thumbs else ""
        if not thumb or not thumb.startswith("https://"):
            thumb = f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg"
        videos.append({
            "videoId": vid,
            "title": yt_text(vr.get("title")),
            "channel": yt_text(vr.get("ownerText") or vr.get("longBylineText")),
            "duration": yt_text(vr.get("lengthText")),
            "views": yt_text(vr.get("viewCountText") or vr.get("shortViewCountText")),
            "thumbnail": thumb,
            "url": f"https://www.youtube.com/watch?v={vid}",
        })
        if len(videos) >= limit:
            break
    return videos


def youtube_search(q):
    q = " ".join(q.split())[:150]
    link = "https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(q)
    if not q:
        return {"query": q, "videos": [], "search_url": link, "error": "Empty search."}
    key = q.lower()
    with YT_LOCK:
        if key in YT_CACHE:
            YT_CACHE.move_to_end(key)
            return YT_CACHE[key]
    def fetch(url):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT,
                                                   "Accept-Language": "en-US,en;q=0.9",
                                                   "Cookie": "CONSENT=YES+1"})
        with urllib.request.urlopen(req, timeout=10) as r:
            return parse_youtube(r.read(8_000_000).decode("utf-8", "replace"))
    try:
        videos = fetch(link)
        if len(videos) < 4:
            # Shorts can crowd out regular videos; top up with the "Videos" filter.
            try:
                seen = {v["videoId"] for v in videos}
                videos += [v for v in fetch(link + "&sp=EgIQAQ%253D%253D") if v["videoId"] not in seen]
                videos = videos[:5]
            except Exception:
                pass
    except Exception as e:
        return {"query": q, "videos": [], "search_url": link, "error": f"YouTube search failed: {e}"}
    if not videos:
        return {"query": q, "videos": [], "search_url": link, "error": "No videos found."}
    result = {"query": q, "videos": videos, "search_url": link}
    with YT_LOCK:
        YT_CACHE[key] = result
        while len(YT_CACHE) > 100:
            YT_CACHE.popitem(last=False)
    return result


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = "Kinetic/2"

    def log_message(self, fmt, *args):
        msg = scrub(fmt % args)
        if "/api/jobs/" in msg and " 200 " in msg + " ":
            return
        sys.stderr.write("%s\n" % msg)

    def send_json(self, obj, status=200):
        body = obj if isinstance(obj, bytes) else json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def local_only(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"):
            self.send_json({"error": "Kinetic only accepts local requests."}, 403)
            return False
        origin = self.headers.get("Origin")
        if origin and urllib.parse.urlparse(origin).hostname not in ("127.0.0.1", "localhost"):
            self.send_json({"error": "Cross-site requests are not allowed."}, 403)
            return False
        return True

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.local_only():
            return
        url = urllib.parse.urlparse(self.path)
        path = urllib.parse.unquote(url.path)
        try:
            if path == "/api/health":
                return self.send_json({"ok": True, "pose3d_found": pose3d_path().is_file(),
                                       "max_seconds": MAX_SECONDS, "max_mb": 200,
                                       "tokens_per_second": TOKENS_PER_SECOND})
            if path == "/api/youtube":
                q = urllib.parse.parse_qs(url.query).get("q", [""])[0]
                return self.send_json(youtube_search(q))
            m = re.fullmatch(r"/api/jobs/([0-9a-f]+)(/result)?", path)
            if m:
                job = JOBS.get(m.group(1))
                if not job:
                    return self.send_json({"error": "Unknown job."}, 404)
                if m.group(2):
                    if job["status"] != "done":
                        return self.send_json({"error": "Result not ready."}, 409)
                    return self.send_json(load_result(job["result"]))
                return self.send_json(public_job(job))
            if path.startswith("/uploads/"):
                name = path[len("/uploads/"):]
                ext = Path(name).suffix.lower()
                if not re.fullmatch(r"[A-Za-z0-9_-]+\.(mp4|mov)", name):
                    return self.send_json({"error": "Not found."}, 404)
                return self.send_file(UPLOADS / name, VIDEO_TYPES[ext])
            if path.startswith("/api/"):
                return self.send_json({"error": "Unknown endpoint."}, 404)
            rel = path.lstrip("/") or "index.html"
            parts = rel.split("/")
            allowed = rel in STATIC_FILES or (len(parts) == 2 and parts[0] in STATIC_DIRS
                                              and re.fullmatch(r"[A-Za-z0-9_.-]+", parts[1])
                                              and not parts[1].startswith("."))
            if len(parts) == 3 and parts[0] == "assets" and parts[1] == "models" and re.fullmatch(r"[A-Za-z0-9_-]+\.glb", parts[2]):
                allowed = True
            ext = Path(rel).suffix.lower()
            if not allowed or ext not in MIME:
                return self.send_json({"error": "Not found."}, 404)
            return self.send_file(ROOT / rel, MIME[ext])
        except (BrokenPipeError, ConnectionResetError):
            pass

    def send_file(self, path, ctype):
        if not path.is_file():
            return self.send_json({"error": "Not found."}, 404)
        size = path.stat().st_size
        start, end, status = 0, size - 1, 200
        rng = self.headers.get("Range")
        if rng:
            m = re.fullmatch(r"bytes=(\d*)-(\d*)", rng.strip())
            if m and (m.group(1) or m.group(2)):
                if m.group(1):
                    start = int(m.group(1))
                    if m.group(2):
                        end = min(int(m.group(2)), size - 1)
                else:
                    start = max(0, size - int(m.group(2)))
                if start >= size or start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if ctype.startswith("text/"):
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            f.seek(start)
            left = length
            while left > 0:
                chunk = f.read(min(256 * 1024, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def do_POST(self):
        if not self.local_only():
            return
        if urllib.parse.urlparse(self.path).path != "/api/analyze":
            return self.send_json({"error": "Unknown endpoint."}, 404)
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return self.send_json({"error": "Empty upload."}, 400)
        if length > MAX_VIDEO_BYTES + 1024 * 1024:
            self.close_connection = True
            return self.send_json({"error": "That video is over 200 MB. Trim or compress it first."}, 413)
        body = self.rfile.read(length)
        try:
            fields, files = parse_multipart(body, self.headers.get("Content-Type"))
            job = create_job(fields, files)
        except ValueError as e:
            return self.send_json({"error": str(e)}, 400)
        self.send_json({"job_id": job["id"], "video_url": "/uploads/" + job["video"].name,
                        "start": job["start"], "end": job["end"], "notice": job["notice"]}, 202)


def main():
    threading.Thread(target=worker, daemon=True).start()
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    httpd.daemon_threads = True
    print(f"Kinetic is running at http://{HOST}:{PORT}  (Ctrl+C to stop)")
    if not pose3d_path().is_file():
        print(f"Warning: FencingAI script not found at {pose3d_path()}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
