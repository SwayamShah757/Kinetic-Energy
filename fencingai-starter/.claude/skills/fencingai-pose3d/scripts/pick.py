#!/usr/bin/env python3
"""Build a job by dragging: the part of the video, the athlete, and every setting, with a live price.

    python pick.py VIDEO                  serves the builder from this computer and prints its address: open it in
                                          your app's browser panel beside the chat. Add --open for the system browser
    python pick.py VIDEO --widget         the same builder for inside the chat (stills instead of the playing video)
    python pick.py VIDEO --page job.html  the same builder as one file with the video inside it

The page shows the video above a timeline with two handles; dragging a handle moves the video.
Clicking an athlete follows them. The settings beside it change the token price as you go. The
result is the flags for pose3d.py. Standard library only; ffmpeg, when installed, makes the small
copy of the video that goes inside the --page version.
"""
import argparse
import json
import mimetypes
import re
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WAIT_SECONDS = 15 * 60
CHUNK = 1 << 20

ASSETS = Path(__file__).resolve().parents[1] / "assets"
API_URL = "https://api.fencingai.org"
PRICES = {"tokens_per_second": 5, "fps_cost_floor": 0.25, "extra_person_cost": 0.4, "sword_cost": 0.15,
          "long_clip_after_seconds": 60, "long_clip_multiplier": 2.0, "max_clip_seconds": 60, "max_people": 8,
          "min_fps": 1, "max_fps": 30}          # used when the API cannot be asked; the API's own numbers win
SAFE_FLAGS = re.compile(r"^[A-Za-z0-9 ._,\-]{1,300}$")
EMBED_LIMIT = 9 * 1000 * 1000                   # the page must stay well under 16 MB once the video is inside it


def live_prices():
    """(prices, tokens left) from the API when a key is set, else the defaults and None."""
    import os
    import urllib.request

    key, url = os.environ.get("POSE_API_KEY", ""), os.environ.get("POSE_API_URL", API_URL).rstrip("/")
    env = Path(__file__).resolve().parents[1] / ".env"
    if not key and env.exists():
        for line in env.read_text().splitlines():
            if line.startswith("POSE_API_KEY="):
                key = line.split("=", 1)[1].strip().strip('"')
            if line.startswith("POSE_API_URL="):
                url = line.split("=", 1)[1].strip().strip('"').rstrip("/")
    if not key:
        return dict(PRICES), None

    def get(path):
        req = urllib.request.Request(url + path, headers={"Authorization": f"Bearer {key}"})
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())

    try:
        m = get("/v1/models")
        prices = {**PRICES, **{k: v for k, v in m["tokens"].items() if k in PRICES},
                  "tokens_per_second": m["tokens"]["per_second_of_video"], "max_clip_seconds": m["limits"]["max_seconds"],
                  "max_people": m["limits"]["max_people"], "max_fps": m["limits"].get("max_fps", 30)}
        return prices, get("/v1/usage").get("remaining")
    except Exception as e:  # noqa: BLE001  (the page still works with the default prices)
        print(f"Could not read prices from the API ({type(e).__name__}); using the defaults.", file=sys.stderr)
        return dict(PRICES), None


def frame_rate_of(video):
    """The video's frames per second from ffprobe, or 30 when ffprobe is not installed."""
    import shutil
    import subprocess

    if not shutil.which("ffprobe"):
        return 30.0
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                              "stream=avg_frame_rate", "-of", "csv=p=0", str(video)],
                             capture_output=True, text=True, timeout=20).stdout.strip()
        top, _, bottom = out.partition("/")
        rate = float(top) / float(bottom or 1)
        return round(rate, 3) if 1 <= rate <= 240 else 30.0
    except (ValueError, ZeroDivisionError, OSError, subprocess.SubprocessError):
        return 30.0


def preview_bytes(video):
    """A small copy of the video to put inside the page: 480 pixels tall, no sound. Uses ffmpeg
    when it is installed; otherwise the file itself if it is small; otherwise None."""
    import shutil
    import subprocess
    import tempfile

    video = Path(video)
    if shutil.which("ffmpeg"):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "preview.mp4"
            for codec in (["-c:v", "libx264", "-preset", "veryfast", "-crf", "30"],
                          ["-c:v", "h264_videotoolbox", "-b:v", "700k"], ["-c:v", "mpeg4", "-q:v", "9"]):
                run = subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(video), "-t", "600", "-an",
                                      "-vf", "scale=-2:'min(480,ih)'", "-g", "10", *codec, "-pix_fmt", "yuv420p",
                                      "-movflags", "+faststart", str(out)], capture_output=True)
                if run.returncode == 0 and out.exists() and 0 < out.stat().st_size <= EMBED_LIMIT:
                    return out.read_bytes()
    if video.stat().st_size <= EMBED_LIMIT and video.suffix.lower() in (".mp4", ".m4v", ".webm"):
        return video.read_bytes()
    return None


SHELL = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pose job</title><style>
:root{--font-sans:system-ui,-apple-system,"Segoe UI",sans-serif;--font-mono:ui-monospace,Menlo,monospace;--text-primary:#1a1a18;--text-secondary:#5f5e5a;
--text-danger:#a32d2d;--surface-1:#faf9f5;--surface-2:#fff;--border:#e3e1d8;--border-strong:#cfccc1;--radius:8px}
@media (prefers-color-scheme:dark){:root{--text-primary:#ecebe4;--text-secondary:#a6a39a;--text-danger:#f09595;--surface-1:#1f1e1c;--surface-2:#2a2927;--border:#3a3935;--border-strong:#4a4944;color-scheme:dark}}
body{margin:0 auto;max-width:720px;padding:0 20px 24px;background:var(--surface-1)}[hidden]{display:none!important}
button{font:inherit;padding:7px 14px;border-radius:var(--radius);border:.5px solid var(--border-strong);background:transparent;color:inherit;cursor:pointer}
button:hover{background:rgba(127,127,127,.12)}button:active{transform:scale(.98)}button:disabled{opacity:.45;cursor:not-allowed}
input[type=range]{accent-color:var(--text-primary)}:focus-visible{outline:2px solid #378add;outline-offset:2px}
</style></head><body>"""


def builder(config, standalone=True):
    """The job builder with its settings filled in. One design everywhere: in the chat it is
    shown as it is; as a page it gets a plain page around it."""
    body = (ASSETS / "chat_builder.html").read_text().replace("__CONFIG__", json.dumps(config).replace("<", "\\u003c"))
    return SHELL + body + "</body></html>" if standalone else body


def page(video, out):
    """Write the builder as one self-contained page: a small copy of the video above the handles."""
    import base64

    prices, remaining = live_prices()
    data = preview_bytes(video)
    kind = "video/webm" if Path(video).suffix.lower() == ".webm" and data == Path(video).read_bytes() else "video/mp4"
    config = {"name": Path(video).name, "duration": duration_of(video), "fps": frame_rate_of(video), "prices": prices,
              "remaining": remaining, "people": people_at_start(video), "frames": [], "post": None,
              "video": f"data:{kind};base64,{base64.b64encode(data).decode()}" if data else None}
    Path(out).write_text(builder(config))
    return config


def duration_of(video):
    """Length in seconds of an mp4 or mov file, read from its header, or 0 if it cannot be read
    (the widget then asks the user to choose the file, which tells it the length)."""
    import struct

    def boxes(f, end):
        while f.tell() + 8 <= end:
            start = f.tell()
            size, kind = struct.unpack(">I4s", f.read(8))
            if size == 1:
                size = struct.unpack(">Q", f.read(8))[0]
            if size < 8:
                return
            yield kind, start + size
            f.seek(start + size)

    try:
        with open(video, "rb") as f:
            for kind, end in boxes(f, Path(video).stat().st_size):
                if kind != b"moov":
                    continue
                for inner, _ in boxes(f, end):
                    if inner == b"mvhd":
                        version = f.read(4)[0]
                        f.read(16 if version == 1 else 8)
                        scale, length = struct.unpack(">IQ" if version == 1 else ">II", f.read(12 if version == 1 else 8))
                        return round(length / scale, 2) if scale else 0.0
    except (OSError, struct.error, IndexError):
        pass
    return 0.0


def stills(video, count=10, width=112):
    """A few very small pictures from the video as data URIs, evenly spaced, for the in-chat
    builder. They are small on purpose: an agent has to type them into the chat visual itself.
    Uses OpenCV when it is installed, else ffmpeg; returns [] when neither is."""
    import base64
    import shutil
    import subprocess
    import tempfile

    try:
        import cv2

        cap = cv2.VideoCapture(str(video))
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        out = []
        for k in range(count):
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(k * (total - 1) / (count - 1))))
            ok, img = cap.read()
            if not ok:
                continue
            small = cv2.resize(img, (width, max(int(width * img.shape[0] / img.shape[1]), 1)), interpolation=cv2.INTER_AREA)
            done, buf = cv2.imencode(".webp", small, [cv2.IMWRITE_WEBP_QUALITY, 24])
            if done:
                out.append("data:image/webp;base64," + base64.b64encode(buf.tobytes()).decode())
        cap.release()
        if len(out) == count:
            return out
    except Exception:  # noqa: BLE001  (OpenCV missing or unable to read this file: try ffmpeg)
        pass
    length = duration_of(video)
    if not shutil.which("ffmpeg") or length <= 0:
        return []
    out = []
    with tempfile.TemporaryDirectory() as tmp:
        for k in range(count):
            shot = Path(tmp) / f"{k}.jpg"
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{k * length / (count - 1) * 0.999:.3f}", "-i", str(video),
                            "-frames:v", "1", "-vf", f"scale={width}:-2", "-q:v", "14", str(shot)], capture_output=True)
            if shot.exists():
                out.append("data:image/jpeg;base64," + base64.b64encode(shot.read_bytes()).decode())
    return out if len(out) == count else []


def people_at_start(video):
    """Boxes [x0, y0, x1, y1] (fractions of the frame) of the people the API finds in the first
    frame, so the builder can outline them. Free; [] without a key or if the look-up fails."""
    import os
    import urllib.request
    import uuid

    key, url = os.environ.get("POSE_API_KEY", ""), os.environ.get("POSE_API_URL", API_URL).rstrip("/")
    if not key or Path(video).stat().st_size > 200 * 1000 * 1000:
        return []
    mark = uuid.uuid4().hex
    body = (f'--{mark}\r\nContent-Disposition: form-data; name="t"\r\n\r\n0\r\n--{mark}\r\nContent-Disposition: form-data; '
            f'name="video"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n').encode() + Path(video).read_bytes() + f"\r\n--{mark}--\r\n".encode()
    req = urllib.request.Request(url + "/v1/people", data=body, method="POST", headers={
        "Authorization": f"Bearer {key}", "Content-Type": f"multipart/form-data; boundary={mark}"})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            return [[round(v, 3) for v in person["box"]] for person in json.loads(r.read())["people"]]
    except Exception as e:  # noqa: BLE001  (the builder works without the outlines)
        print(f"Could not look up who is in the video ({type(e).__name__}); the user can still mark people.", file=sys.stderr)
        return []


def widget(video, count=10):
    """The in-chat builder: HTML an agent shows inside the conversation, in apps that can do
    that. Stills of the video sit above the handles and follow them; every setting and the token
    price are below; the choice comes back as a chat message."""
    prices, remaining = live_prices()
    config = {"name": Path(video).name, "duration": duration_of(video), "fps": frame_rate_of(video), "prices": prices,
              "remaining": remaining, "frames": stills(video, count), "people": people_at_start(video)}
    return builder(config, standalone=False)


def check(choice):
    """The flags line the page sent, if it is made only of the characters flags are made of."""
    flags = str(choice.get("flags", "")).strip()
    if not SAFE_FLAGS.match(flags) or "--start" not in flags:
        raise ValueError("not a flags line")
    return flags


def byte_range(header, size):
    """(first, last) bytes asked for by a Range header such as "bytes=100-", or the whole file."""
    try:
        first, _, last = header.replace("bytes=", "").split(",")[0].strip().partition("-")
        if not first:                                   # "-500": the last 500 bytes
            return max(size - int(last), 0), size - 1
        start, end = int(first), (min(int(last), size - 1) if last else size - 1)
        return (start, end) if 0 <= start <= end else (0, size - 1)
    except ValueError:
        return 0, size - 1


def make_handler(video, config, result, chosen):
    size = video.stat().st_size
    ctype = mimetypes.guess_type(str(video))[0] or "video/mp4"

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, status, body, kind):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/":
                self._send(200, builder(config).encode(), "text/html; charset=utf-8")
            elif self.path == "/video":
                asked = self.headers.get("Range")
                first, last = byte_range(asked, size) if asked else (0, size - 1)
                self.send_response(206 if asked else 200)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(last - first + 1))
                if asked:
                    self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
                self.end_headers()
                try:
                    with open(video, "rb") as f:
                        f.seek(first)
                        left = last - first + 1
                        while left > 0:
                            chunk = f.read(min(CHUNK, left))
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            left -= len(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    pass                      # the browser stopped reading to seek somewhere else
            else:
                self._send(404, b"not found", "text/plain")

        def do_POST(self):
            if self.path != "/done":
                return self._send(404, b"not found", "text/plain")
            try:
                flags = check(json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 4096))))
            except (ValueError, KeyError, TypeError, AttributeError) as e:
                return self._send(400, json.dumps({"error": str(e)}).encode(), "application/json")
            result["flags"] = flags
            self._send(200, json.dumps({"flags": flags}).encode(), "application/json")
            chosen.set()

    return Handler


def pick(video, open_browser=False, wait=WAIT_SECONDS):
    """Serve the page, wait for the choice, return its flags line (or None if nobody chose in time)."""
    video = Path(video)
    if not video.is_file():
        sys.exit(f"No such video: {video}")
    result, chosen = {}, threading.Event()
    prices, remaining = live_prices()
    config = {"name": video.name, "duration": duration_of(video), "fps": frame_rate_of(video), "prices": prices,
              "remaining": remaining, "people": people_at_start(video), "frames": [], "post": "/done", "video": "/video"}
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(video, config, result, chosen))
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"Job builder: {url}", file=sys.stderr, flush=True)
    print("Open that address in your app's own browser panel (or give the user the link)."
          + (" Opening the system browser now." if open_browser else ""), file=sys.stderr, flush=True)
    if open_browser:
        try:
            webbrowser.open(url)
        except webbrowser.Error as e:
            print(f"Could not open a browser ({e}). Open the address above yourself.", file=sys.stderr)
    done = chosen.wait(wait)
    server.shutdown()
    if not done:
        return None
    return result["flags"]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--page", metavar="OUT.html", help="write the job builder as one page with the video inside it")
    ap.add_argument("--widget", action="store_true", help="print the builder for inside the chat (small stills of the video)")
    ap.add_argument("--stills", type=int, default=10, help="with --widget: how many stills to include (default 10)")
    ap.add_argument("--open", action="store_true", help="also open the address in the system browser (terminal agents)")
    ap.add_argument("--no-open", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args()
    if not Path(a.video).is_file():
        sys.exit(f"No such video: {a.video}")
    if a.page:
        config = page(a.video, a.page)
        size = Path(a.page).stat().st_size / 1e6
        print(f"Wrote {a.page} ({size:.1f} MB; video preview {'inside' if config['video'] else 'not included'})", file=sys.stderr)
        print(a.page)
        return
    if a.widget:
        print(widget(a.video, max(a.stills, 2)))
        return
    flags = pick(a.video, open_browser=a.open)
    if flags is None:
        sys.exit("Nobody chose within 15 minutes. Run it again, or pass --start and --end yourself.")
    print(flags)


if __name__ == "__main__":
    main()
