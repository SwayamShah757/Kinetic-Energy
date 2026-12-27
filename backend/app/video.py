"""Video files: check them, make them playable in browsers, take frames, stretch slow motion, delete on time."""
import json
import logging
import subprocess
from fractions import Fraction
from pathlib import Path

from . import config, db
from .errors import ApiError, PoseError

log = logging.getLogger("app.video")
EXTENSIONS = {".mp4", ".mov", ".webm", ".m4v"}
MAX_PIXELS = 4096 * 2304


def _run(cmd, timeout):
    try:
        return subprocess.run(cmd, capture_output=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired as e:
        raise ApiError(422, "VIDEO_TOO_SLOW", "This video took too long to process. Use a shorter clip.") from e


def _rate(text):
    try:
        return float(Fraction(text))
    except (ValueError, ZeroDivisionError):
        return 0.0


def probe(path):
    """Facts about the video. Raises ApiError when the file is not a video that we can use."""
    r = _run(["ffprobe", "-v", "error", "-protocol_whitelist", "file", "-select_streams", "v:0", "-show_entries",
              "stream=codec_name,pix_fmt,width,height,avg_frame_rate,r_frame_rate,duration:stream_side_data=rotation:"
              "format=duration,format_name", "-of", "json", str(path)], 30)
    data = json.loads(r.stdout or b"{}")
    if r.returncode or not data.get("streams"):
        raise ApiError(400, "NOT_A_VIDEO", "This file is not a video that we can read. Use MP4, MOV or WebM.")
    s, f = data["streams"][0], data.get("format", {})
    if not {"mov", "mp4", "matroska", "webm"} & set(f.get("format_name", "").split(",")):
        raise ApiError(400, "NOT_A_VIDEO", "Use an MP4, MOV or WebM video.")
    duration = float(s.get("duration") or f.get("duration") or 0)
    fps = _rate(s.get("avg_frame_rate", "0/1")) or _rate(s.get("r_frame_rate", "0/1"))
    w, h = int(s.get("width") or 0), int(s.get("height") or 0)
    if duration <= 0 or fps <= 0 or not w or not h:
        raise ApiError(400, "NOT_A_VIDEO", "This video has no readable length or frame rate.")
    if duration > config.MAX_VIDEO_S:
        raise ApiError(400, "VIDEO_TOO_LONG", f"The video is {duration:.0f} s long. The limit is {config.MAX_VIDEO_S} s.")
    if w * h > MAX_PIXELS:
        raise ApiError(400, "VIDEO_TOO_LARGE", "The picture is larger than 4K. Export a smaller version.")
    turn = next((d["rotation"] for d in s.get("side_data_list", []) if "rotation" in d), 0)
    if int(turn) % 180:
        w, h = h, w
    return {"duration_s": round(duration, 3), "fps": round(fps, 3), "width": w, "height": h,
            "codec": s.get("codec_name"), "pix_fmt": s.get("pix_fmt")}


def remove_metadata(path):
    """Phones write the place, the time and the device into a video. Keep only the picture track, without re-encoding it.
    The rotation stays, because it belongs to the picture track. The sound is removed too: nothing here uses it."""
    out = path.with_name(path.stem + ".clean" + path.suffix)
    r = _run(["ffmpeg", "-v", "error", "-y", "-protocol_whitelist", "file", "-i", str(path), "-map", "0:v:0", "-c", "copy",
              "-map_metadata", "-1", "-map_chapters", "-1", str(out)], 120)
    if r.returncode or not out.exists():
        log.error("metadata removal failed: %s", r.stderr.decode(errors="replace")[-300:])
        raise ApiError(400, "NOT_A_VIDEO", "This video could not be prepared. Export it again as MP4.")
    out.replace(path)


def playable(path, info):
    """Phones often record HEVC, which many browsers cannot play. Returns a file that they can play."""
    if info["codec"] == "h264" and info["pix_fmt"] in ("yuv420p", "yuvj420p") and path.suffix in (".mp4", ".m4v", ".mov"):
        return path
    out = path.with_name(path.stem + ".play.mp4")
    r = _run(["ffmpeg", "-v", "error", "-y", "-protocol_whitelist", "file", "-i", str(path), "-map", "0:v:0", "-an", "-vf",
              "scale='min(1920,iw)':-2,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
              "-movflags", "+faststart", str(out)], 300)
    if r.returncode:
        log.error("playback conversion failed: %s", r.stderr.decode(errors="replace")[-300:])
        raise ApiError(400, "NOT_A_VIDEO", "This video could not be converted for playback.")
    return out


def frame_jpeg(path, t, width=960):
    r = _run(["ffmpeg", "-v", "error", "-protocol_whitelist", "file,pipe", "-ss", f"{max(t, 0):.3f}", "-i", str(path),
              "-frames:v", "1", "-vf", f"scale='min({width},iw)':-2", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "4", "pipe:1"], 30)
    if r.returncode or not r.stdout:
        raise ApiError(400, "NO_FRAME", "There is no frame at that time.")
    return r.stdout


def stretch(path, out, factor, start, end):
    """Slow the clip down `factor` times at 30 fps, so that a service that reads 30 fps sees every recorded frame."""
    r = _run(["ffmpeg", "-v", "error", "-y", "-protocol_whitelist", "file", "-ss", f"{start:.3f}", "-to", f"{end:.3f}", "-i",
              str(path), "-map", "0:v:0", "-an", "-vf", f"setpts={factor}*(PTS-STARTPTS),fps=30,scale='min(1920,iw)':-2,format=yuv420p",
              "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", str(out)], 300)
    if r.returncode:
        log.error("slow-motion conversion failed: %s", r.stderr.decode(errors="replace")[-300:])
        raise PoseError("The slow-motion video could not be prepared.")
    return out


def remove_files(video):
    for p in {video["path"], video["playback_path"]}:
        Path(p).unlink(missing_ok=True)


def delete_expired():
    """Delete videos past their retention time. A video that a job still needs waits for the next round."""
    rows = db.many("""SELECT * FROM videos v WHERE deleted=0 AND expires<? AND NOT EXISTS(
                      SELECT 1 FROM analyses a WHERE a.video_id=v.id AND a.status IN ('queued','running'))""", db.now())
    for v in rows:
        remove_files(v)
        db.update("videos", v["id"], deleted=1)
    if rows:
        log.info("deleted %d expired videos", len(rows))
    db.run("DELETE FROM sessions WHERE expires<?", db.now())
    return len(rows)
