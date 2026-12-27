#!/usr/bin/env python3
"""Send a video to the FencingAI Pose API and save the 3D joints as JSON.

Uses only the Python standard library.

  python pose3d.py VIDEO [--target X,Y[,T[,W,H]] ...] [--people one|N|all] [--fps 1..30]
                         [--start S] [--end S] [--static-cam] [--sword] [--joints all|GROUP|NAMES]
                         [--no-level-floor] [--sword-length M] [--out FILE]
  python pose3d.py VIDEO --pick          choose the part (and the athlete) by dragging, in the browser
  python pose3d.py VIDEO --who [T]       who is in the video at T seconds (numbered picture + targets)
  python pose3d.py --price SECONDS [--fps N] [--people N] [--sword]   tokens a job would cost
  python pose3d.py --models              the model, every setting, limits and token prices
  python pose3d.py --usage               your team's tokens: budget, used, left

Settings come from environment variables (or a .env next to this skill):
  POSE_API_KEY   your API key (create one at https://api.fencingai.org/console)
  POSE_API_URL   optional; defaults to https://api.fencingai.org
"""
import argparse
import base64
import json
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

DEFAULT_URL = "https://api.fencingai.org"
POLL_SECONDS = 3.0             # the API asks for 2 to 5 seconds between checks


def load_env():
    env = Path(__file__).resolve().parents[1] / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"'))
    url = os.environ.get("POSE_API_URL", DEFAULT_URL).rstrip("/")
    key = os.environ.get("POSE_API_KEY", "")
    if not key:
        sys.exit(f"Set POSE_API_KEY in the environment or in the skill's .env file. Create a key at {DEFAULT_URL}/console")
    return url, key


def request(method, url, key, body=None, ctype=None, timeout=300, tries=4):
    """One API call. A dropped connection is tried again a few times (a busy venue network drops
    some); an answer from the API, including an error, is never retried."""
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    if ctype:
        headers["Content-Type"] = ctype
    for attempt in range(1, tries + 1):
        req = urllib.request.Request(url, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            try:
                detail = json.loads(e.read()).get("detail")
            except Exception:  # noqa: BLE001
                detail = e.reason
            sys.exit(f"API error {e.code}: {detail}")
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt == tries:
                sys.exit(f"Could not reach {url} after {tries} tries: {e}")
            print(f"  connection dropped ({e}); trying again", file=sys.stderr)
            time.sleep(2 * attempt)


def multipart(fields, file_field, file_path):
    b = uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    ct = mimetypes.guess_type(file_path)[0] or "video/mp4"
    parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{file_field}"; '
                 f'filename="{Path(file_path).name}"\r\nContent-Type: {ct}\r\n\r\n'.encode())
    parts.append(Path(file_path).read_bytes())
    parts.append(f"\r\n--{b}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={b}"


def target_of(s):
    """X,Y[,T[,W,H]] as the API's target: a point, or a box drawn round the person."""
    p = [float(x) for x in s.split(",")]
    one = {"x": p[0], "y": p[1], "t": p[2] if len(p) > 2 else 0}
    return {**one, "w": p[3], "h": p[4]} if len(p) >= 5 else one


def show_people(url, key, video, t):
    """Save the numbered picture next to the video and print each person's target."""
    body, ctype = multipart({"t": t}, "video", video)
    r = request("POST", f"{url}/v1/people", key, body, ctype)
    picture = Path(video).with_suffix(".people.jpg")
    picture.write_bytes(base64.b64decode(r["image_jpeg_base64"]))
    print(f"Picture with numbers: {picture}", file=sys.stderr)
    for p in r["people"]:
        tg = p["target"]
        note = "  (cut off at the bottom of the frame)" if p["cut_off_at_bottom"] else ""
        print(f"person {p['person']}: --target {tg['x']},{tg['y']},{tg['t']}{note}")
    if not r["people"]:
        print("Nobody found at that moment. Try another time, e.g. --who 2")


def job_fields(a):
    """The request's settings. Only what differs from the API's defaults is sent."""
    marked = [t for t in (a.target or []) if t != "largest"]
    fields = {"target": json.dumps(target_of(marked[0])) if len(marked) == 1 else "largest"}
    if len(marked) > 1:
        fields["targets"] = json.dumps([target_of(t) for t in marked])
    if a.people != "one" and len(marked) < 2:
        fields["people"] = a.people
    if a.fps != 30:
        fields["fps"] = a.fps
    if a.static_cam:
        fields["static_cam"] = "true"
    if a.sword:
        fields["sword"] = "true"
    if a.joints != "all":
        fields["joints"] = a.joints
    if a.no_level_floor:
        fields["level_floor"] = "false"
    for name in ("start", "end", "sword_length"):
        if getattr(a, name) is not None:
            fields[name] = getattr(a, name)
    return fields


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video", nargs="?")
    ap.add_argument("--target", action="append", metavar="X,Y[,T[,W,H]]",
                    help='who to follow: the athlete at X,Y (fractions of width/height) at T seconds; add W,H for a box '
                         "drawn round them. Give it several times to analyze exactly those people. Default: the largest")
    ap.add_argument("--people", default="one",
                    help='"one" (default: follow the target), a number (that many of the largest people) or "all"')
    ap.add_argument("--fps", type=float, default=30,
                    help="frames per second to analyze: any number from 1 to 30 (default 30), never above the "
                         "video's own rate; fewer costs less and returns sooner")
    ap.add_argument("--start", type=float, help="analyze from this second of the video")
    ap.add_argument("--end", type=float, help="analyze up to this second (only the part analyzed is charged)")
    ap.add_argument("--static-cam", action="store_true", help="the camera does not move (tripod)")
    ap.add_argument("--sword", action="store_true", help="fencing only: also return the sword (epee) each analyzed person holds")
    ap.add_argument("--sword-length", type=float, metavar="M", help="the longest the blade may be in 3D, in meters (default 0.9)")
    ap.add_argument("--joints", default="all",
                    help="joints to return: all, a group (upper, lower, arms, legs, core) or names, comma separated")
    ap.add_argument("--no-level-floor", action="store_true", help="do not keep the feet on y = 0 (stairs, boxes)")
    ap.add_argument("--out", help="output JSON path (default: <video>.pose.json)")
    ap.add_argument("--models", action="store_true", help="show the model, every setting, limits and token prices")
    ap.add_argument("--usage", action="store_true", help="show your team's tokens: budget, used, left")
    ap.add_argument("--price", type=float, metavar="SECONDS",
                    help="tokens a job on SECONDS of video would cost with these --fps/--people/--sword settings")
    ap.add_argument("--who", nargs="?", const=0.0, type=float, metavar="T",
                    help="list the people in the video at T seconds (default 0) and save a numbered picture")
    ap.add_argument("--pick", action="store_true",
                    help="serve the job builder from this computer and print its address (open it in your app's browser "
                         "panel): drag the part, mark the people, set everything, see the price; prints the flags to use")
    ap.add_argument("--open-browser", action="store_true",
                    help="with --pick: also open the builder in the system browser (for terminal agents with no panel)")
    a = ap.parse_args()
    if a.pick:
        if not a.video:
            ap.error("give a video path")
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import pick
        flags = pick.pick(a.video, open_browser=a.open_browser)
        if flags is None:
            sys.exit("Nobody chose within 15 minutes. Run it again, or pass --start and --end yourself.")
        print("Chosen. Use these flags:", file=sys.stderr)
        print(flags)
        return
    url, key = load_env()

    if a.models:
        print(json.dumps(request("GET", f"{url}/v1/models", key), indent=2))
        return
    if a.usage:
        print(json.dumps(request("GET", f"{url}/v1/usage", key), indent=2))
        return
    if a.price is not None:
        query = f"seconds={a.price}&fps={a.fps}&people={a.people}&sword={'true' if a.sword else 'false'}"
        print(json.dumps(request("GET", f"{url}/v1/price?{query}", key), indent=2))
        return
    if not a.video:
        ap.error("give a video path")
    if a.who is not None:
        show_people(url, key, a.video, a.who)
        return

    body, ctype = multipart(job_fields(a), "video", a.video)
    sub = request("POST", f"{url}/v1/pose3d", key, body, ctype)
    jid = sub["job_id"]
    ahead = sub.get("jobs_ahead", 0)
    print(f"Job {jid} submitted; {ahead} job(s) ahead; "
          f"{sub.get('tokens_remaining', '?')} tokens left (charged when processing starts)", file=sys.stderr)

    start = time.time()
    while True:
        j = request("GET", f"{url}/v1/jobs/{jid}", key)
        if j["status"] == "done":
            break
        if j["status"] == "error":
            sys.exit(f"Job failed: {j.get('error')}")
        ahead = f", {j['jobs_ahead']} job(s) ahead" if j.get("jobs_ahead") else ""
        print(f"  {j['status']} {int(j.get('progress', 0) * 100)}%{ahead}  ({time.time() - start:.0f} s)", file=sys.stderr)
        time.sleep(POLL_SECONDS)

    out = Path(a.out or f"{Path(a.video).with_suffix('')}.pose.json")
    out.write_text(json.dumps(j["result"]))
    result = j["result"]
    blocks = result.get("people") or [result]
    seen = ", ".join(f"{b['summary']['frames_with_person']}/{b['summary']['frames']}" for b in blocks)
    sword = "".join(f", sword in {b['summary']['frames_with_sword']}" for b in blocks if "frames_with_sword" in b["summary"])
    print(f"Saved {out}  ({len(blocks)} person(s), frames with the athlete {seen}{sword}, "
          f"{len(result['joint_names'])} joints at {result['video']['fps']:g} fps, {time.time() - start:.0f} s, "
          f"{j.get('tokens_charged', 0)} tokens used, {j.get('tokens_remaining', '?')} left)", file=sys.stderr)
    print(out)


if __name__ == "__main__":
    main()
