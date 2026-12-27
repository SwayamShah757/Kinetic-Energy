#!/usr/bin/env python3
"""The fast option: find the joints on THIS computer with MediaPipe. No key, no tokens, no waiting in line.

  python pose3d_local.py VIDEO [--target X,Y[,T]] [--fps N] [--start S] [--end S] [--out FILE]
  python pose3d_local.py --setup        install it now, before you need it (once, about 2 minutes)

It saves the same kind of file as pose3d.py (VIDEO.pose.json), so sportkit reads both. It also saves
VIDEO.check.jpg, a few frames with the skeleton drawn on them: look at it before trusting the numbers.

Good for one person, clearly in view. The body is measured around its own hips, so it gives joint
angles, timing, reps and body positions, but NOT travel across the floor or jump height. For those, for
several people, or when others get in the way, use the FencingAI model (pose3d.py).

The first run makes a private Python folder (.local-model) inside this skill and installs MediaPipe in
it. Nothing else on the computer is changed; delete that folder to remove it. The video stays here.
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

try:
    import numpy as np
except ImportError:          # the first run starts outside the private folder, where numpy may be missing
    np = None

HOME = Path(__file__).resolve().parents[1] / ".local-model"
MODEL_URL = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/"
             "float16/1/pose_landmarker_full.task")
MODEL_BYTES = 9398198
INSIDE = "POSE_LOCAL_INSIDE"
MAX_PEOPLE = 4               # how many are looked for when a target is given
NEAR = 0.10                  # the same person is found within this share of the picture's width of where they
FAR = 0.20                   # were; a little further after they were hidden for a moment, never more than FAR
USE_OTHER = "Use the FencingAI model for this one (scripts/pose3d.py)."

JOINTS = ["pelvis", "left_hip", "right_hip", "spine1", "left_knee", "right_knee", "spine2", "left_ankle",
          "right_ankle", "spine3", "left_foot", "right_foot", "neck", "left_collar", "right_collar", "head",
          "left_shoulder", "right_shoulder", "left_elbow", "right_elbow", "left_wrist", "right_wrist",
          "left_hand", "right_hand"]
SKELETON = [[0, 1], [0, 2], [0, 3], [1, 4], [2, 5], [3, 6], [4, 7], [5, 8], [6, 9], [7, 10], [8, 11], [9, 12],
            [9, 13], [9, 14], [12, 15], [13, 16], [14, 17], [16, 18], [17, 19], [18, 20], [19, 21], [20, 22],
            [21, 23]]
# joints MediaPipe finds itself; the rest (pelvis, spine, neck, collars, head) are worked out between them
DIRECT = {"left_hip": 23, "right_hip": 24, "left_knee": 25, "right_knee": 26, "left_ankle": 27,
          "right_ankle": 28, "left_foot": 31, "right_foot": 32, "left_shoulder": 11, "right_shoulder": 12,
          "left_elbow": 13, "right_elbow": 14, "left_wrist": 15, "right_wrist": 16, "left_hand": 19,
          "right_hand": 20}
LEGS = [25, 26, 27, 28]
COORDS = {
    "space": "body",
    "units": "meters",
    "origin": "the middle of the hips, in every frame",
    "axes": {"x": "right in the picture", "y": "up in the picture", "z": "toward the camera"},
    "handedness": "right-handed",
    "notes": "The hips stay at the origin, so this shows how the body is shaped, not where it goes: use it for "
             "joint angles, timing, reps and positions relative to the hips. It cannot measure travel, speed "
             "across the floor or jump height. Sizes are estimated. Depth (z) is the least exact direction.",
}


# ------------------------------------------------------------------ plain steps (tested without MediaPipe)
def to_joints(points):
    """The 24 joints of the FencingAI model from MediaPipe's 33 points (33, D)."""
    p = {name: points[i] for name, i in DIRECT.items()}
    p["pelvis"] = (p["left_hip"] + p["right_hip"]) / 2
    p["neck"] = (p["left_shoulder"] + p["right_shoulder"]) / 2
    p["head"] = (points[7] + points[8]) / 2
    for name, share in (("spine1", 0.25), ("spine2", 0.5), ("spine3", 0.75)):
        p[name] = p["pelvis"] + (p["neck"] - p["pelvis"]) * share
    for side in ("left", "right"):
        p[f"{side}_collar"] = (p["neck"] + p[f"{side}_shoulder"]) / 2
    return np.stack([p[name] for name in JOINTS])


def frames_to_read(source_fps, count, fps, start=None, end=None):
    """Which frames of the video to look at, and the frame rate that gives."""
    fps = min(float(fps), float(source_fps))
    first = (start or 0) * source_fps
    last = min(count, end * source_fps if end is not None else count)
    n = int(round((last - first) / source_fps * fps))
    picks = [int(round(first + i * source_fps / fps)) for i in range(max(n, 0))]
    return [i for i in picks if i < count], fps


def target_of(text):
    try:
        p = [float(v) for v in text.split(",")]
    except ValueError:
        p = []
    if len(p) < 2 or not (0 <= p[0] <= 1 and 0 <= p[1] <= 1):
        sys.exit("--target needs X,Y or X,Y,T: the person's place as fractions of the picture (0 to 1), and seconds.")
    return p[0], p[1], p[2] if len(p) > 2 else 0.0


def _middle(person):
    return person[0][[11, 12, 23, 24]].mean(axis=0)


def follow(seen, start, point, width):
    """One person through the clip. seen: for each frame, the people found in it; point: where the
    person is (pixels) at frame `start`. A frame where nobody is close enough gets None."""
    out = [None] * len(seen)

    def walk(order, at):
        missed = found = 0
        for i in order:
            # until the person has been found once, look only at the point given: never settle for a neighbour
            reach = width * (min(NEAR + 0.01 * missed, FAR) if found else NEAR)
            near = sorted(((np.linalg.norm(_middle(p) - at), k) for k, p in enumerate(seen[i])))
            if near and near[0][0] <= reach:
                out[i] = seen[i][near[0][1]]
                at, missed, found = _middle(out[i]), 0, 1
            else:
                missed += 1

    here = np.asarray(point, dtype=float)
    walk(range(start, len(seen)), here)
    walk(range(start - 1, -1, -1), _middle(out[start]) if out[start] is not None else here)
    return out


def build_result(info, frames, target):
    """frames: for each frame None or (points in pixels (33, 2), points in meters (33, 3), how sure (33,))."""
    rows, found, unsure = [], 0, 0
    for i, f in enumerate(frames):
        row = {"i": i, "t": round(i / info["fps"], 4), "detected": f is not None}
        if f is not None:
            found += 1
            unsure += bool(f[2][LEGS].mean() < 0.5)
            body = to_joints(f[1]) * [1, -1, -1]           # MediaPipe: y down, z away from the camera
            row["joints"] = [[round(float(c), 4) for c in j] for j in body - body[0]]
            row["joints_2d"] = [[round(float(c), 1) for c in j] for j in to_joints(f[0])]
        rows.append(row)
    return {
        "schema_version": "1.1", "model": "local-fast", "model_name": "Fast local model (MediaPipe)",
        "video": info,
        "options": {"fps": info["fps"], "people": "one", "joints": JOINTS, "static_cam": False,
                    "level_floor": False, "sword": False},
        "coordinate_system": COORDS, "joints_2d_units": "pixels in the original video (x right, y down)",
        "joint_names": JOINTS, "skeleton": SKELETON, "target": target,
        "summary": {"frames": len(rows), "frames_with_person": found, "frames_low_confidence": unsure},
        "frames": rows,
    }


def advice(frames, found, unsure):
    """A line for the user when this clip looks too hard for the fast option, else None."""
    if found < 0.85 * frames:
        return f"The person was found in only {found} of {frames} frames, so this clip is hard for the fast option. {USE_OTHER}"
    if unsure > 0.25 * found:
        return f"The legs are hidden or unclear in {unsure} of {found} frames, so those numbers are guesses. {USE_OTHER}"
    return None


# ------------------------------------------------------------------ installing
def _python():
    return HOME / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def _model():
    return HOME / "pose_landmarker_full.task"


def install():
    """Make the private folder and put MediaPipe and its model in it. Safe to run again."""
    say = lambda m: print(m, file=sys.stderr, flush=True)  # noqa: E731
    try:
        ready = _python().exists() and subprocess.run(
            [str(_python()), "-c", "import mediapipe, cv2, numpy"], capture_output=True).returncode == 0
        if not ready:
            say("Installing the fast local model (once, about 2 minutes)...")
            HOME.mkdir(exist_ok=True)
            subprocess.run([sys.executable, "-m", "venv", "--clear", str(HOME / "venv")], check=True,
                           capture_output=True, text=True)
            subprocess.run([str(_python()), "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                            "mediapipe"], check=True, capture_output=True, text=True)
        if not _model().exists() or _model().stat().st_size != MODEL_BYTES:
            say("Downloading its model file (9 MB)...")
            subprocess.run([str(_python()), str(Path(__file__).resolve()), "--get-model"], check=True,
                           capture_output=True, text=True, env={**os.environ, INSIDE: "1"})
    except (subprocess.CalledProcessError, OSError) as e:
        why = (getattr(e, "stderr", "") or str(e)).strip().splitlines()
        sys.exit(f"Could not install the fast local model on this computer: {why[-1] if why else e}\n{USE_OTHER}")


def get_model():
    import ssl

    import certifi                                         # comes with MediaPipe; some Macs have no certificates
    part = _model().with_suffix(".part")
    with urllib.request.urlopen(MODEL_URL, timeout=60, context=ssl.create_default_context(cafile=certifi.where())) as r:
        part.write_bytes(r.read())
    if part.stat().st_size != MODEL_BYTES:
        sys.exit("the model file did not download completely; try again")
    part.replace(_model())


# ------------------------------------------------------------------ looking at the video
def quiet_library():
    """MediaPipe prints pages of internal notes straight to the error stream. Send those nowhere and
    keep the stream for our own lines (and for Python's errors)."""
    ours = os.dup(2)
    nowhere = os.open(os.devnull, os.O_WRONLY)
    os.dup2(nowhere, 2)
    os.close(nowhere)
    sys.stderr = os.fdopen(ours, "w", buffering=1, encoding="utf-8", errors="replace")


def _landmarker(people, video=True):
    from mediapipe.tasks import python as tasks
    from mediapipe.tasks.python import vision
    mode = vision.RunningMode.VIDEO if video else vision.RunningMode.IMAGE
    return vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
        base_options=tasks.BaseOptions(model_asset_path=str(_model())), running_mode=mode, num_poses=people,
        min_pose_detection_confidence=0.4, min_tracking_confidence=0.5))


def _people(found, w, h):
    out = []
    for flat, solid in zip(found.pose_landmarks, found.pose_world_landmarks):
        out.append((np.array([[p.x * w, p.y * h] for p in flat]), np.array([[p.x, p.y, p.z] for p in solid]),
                    np.array([p.visibility for p in flat])))
    return out


def analyze(video, fps=30, start=None, end=None, target=None):
    """Returns (result, a few (picture, joints) pairs for the check image, people in the first picture)."""
    import cv2
    import mediapipe as mp

    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        sys.exit(f"Could not open {video}. Is it a video file? MP4 and MOV work best.")
    source = cap.get(cv2.CAP_PROP_FPS) or 30.0
    count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 10 ** 7
    picks, fps = frames_to_read(source, count, fps, start, end)
    if not picks:
        sys.exit("Nothing to analyze: check --start and --end against the length of the video.")
    wanted, keep = set(picks), {picks[int(len(picks) * s)] for s in (0.1, 0.35, 0.6, 0.85)}
    seen, stills, crowd, w, h, n = [], [], 0, 0, 0, 0
    began = told = time.time()
    with _landmarker(MAX_PEOPLE if target else 1) as finder:
        while n <= picks[-1]:
            if n not in wanted:
                if not cap.grab():
                    break
                n += 1
                continue
            ok, img = cap.read()
            if not ok:
                break
            h, w = img.shape[:2]
            picture = mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
            if not seen:
                with _landmarker(MAX_PEOPLE, video=False) as counter:
                    crowd = len(counter.detect(picture).pose_landmarks)
            seen.append(_people(finder.detect_for_video(picture, int(len(seen) * 1000 / fps)), w, h))
            if n in keep:
                stills.append((len(seen) - 1, img))
            n += 1
            if time.time() - told > 5:
                told = time.time()
                print(f"  {len(seen)}/{len(picks)} frames", file=sys.stderr, flush=True)
    cap.release()
    if not seen:
        sys.exit(f"Could not read any frames from {video}.")
    if target:
        x, y, t = target
        at = min(max(int(round((t - (start or 0)) * fps)), 0), len(seen) - 1)
        chosen, about = follow(seen, at, (x * w, y * h), w), {"mode": "point", "x": x, "y": y, "t": t}
        if not any(c is not None for c in chosen):
            sys.exit(f"Nobody could be followed from {x},{y} at {t:g} s. {USE_OTHER}")
    else:
        chosen, about = [p[0] if p else None for p in seen], {"mode": "largest"}
    info = {"fps": round(fps, 4), "frame_count": len(seen), "width": w, "height": h,
            "duration_s": round(len(seen) / fps, 3), "source_fps": round(source, 4)}
    about["processing_seconds"] = round(time.time() - began, 1)
    result = build_result(info, chosen, about)
    return result, [(img, result["frames"][i].get("joints_2d")) for i, img in stills], crowd


def check_picture(stills, path):
    """A strip of frames with the skeleton drawn on, to look at before trusting the numbers."""
    import cv2
    tiles = []
    for img, joints in stills:
        img = img.copy()
        thick = max(2, img.shape[0] // 240)
        for a, b in SKELETON if joints else []:
            cv2.line(img, tuple(int(v) for v in joints[a]), tuple(int(v) for v in joints[b]), (240, 184, 18), thick, cv2.LINE_AA)
        for j in joints or []:
            cv2.circle(img, tuple(int(v) for v in j), thick * 2, (255, 255, 255), -1, cv2.LINE_AA)
        tiles.append(cv2.resize(img, (int(img.shape[1] * 480 / img.shape[0]), 480)))
    if tiles:
        cv2.imwrite(str(path), cv2.hconcat(tiles))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video", nargs="?")
    ap.add_argument("--target", metavar="X,Y[,T]", help="who to follow when more than one person is in view: their place "
                                                         "as fractions of the picture, at T seconds")
    ap.add_argument("--fps", type=float, default=30, help="frames per second to look at (default 30); fewer is quicker")
    ap.add_argument("--start", type=float, help="from this second of the video")
    ap.add_argument("--end", type=float, help="up to this second")
    ap.add_argument("--out", help="output JSON path (default: <video>.pose.json)")
    ap.add_argument("--setup", action="store_true", help="only install it")
    ap.add_argument("--get-model", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args()
    if a.get_model:
        return get_model()
    if not a.setup and not a.video:
        ap.error("give a video path")
    if a.video and not Path(a.video).is_file():
        sys.exit(f"There is no file at {a.video}")
    if a.fps <= 0:
        ap.error("--fps must be more than 0")
    if a.target:
        target_of(a.target)
    if os.environ.get(INSIDE) != "1":                      # start again inside the private folder
        install()
        if a.setup:
            print("The fast local model is ready.", file=sys.stderr)
            return
        sys.exit(subprocess.run([str(_python()), str(Path(__file__).resolve()), *sys.argv[1:]],
                                env={**os.environ, INSIDE: "1"}).returncode)

    quiet_library()
    result, stills, crowd = analyze(a.video, a.fps, a.start, a.end, target_of(a.target) if a.target else None)
    base = Path(a.video).with_suffix("")
    out, picture = Path(a.out or f"{base}.pose.json"), Path(f"{base}.check.jpg")
    out.write_text(json.dumps(result))
    check_picture(stills, picture)
    s = result["summary"]
    print(f"Saved {out}  (person in {s['frames_with_person']}/{s['frames']} frames at {result['video']['fps']:g} fps, "
          f"{result['target']['processing_seconds']:g} s, no tokens used)\nLook at {picture} to check the skeleton is on "
          "the right person.", file=sys.stderr)
    if crowd > 1 and not a.target:
        print(f"{crowd} people are in view at the start. Add --target X,Y to say who to follow, or use the FencingAI "
              "model.", file=sys.stderr)
    note = advice(s["frames"], s["frames_with_person"], s["frames_low_confidence"])
    if note:
        print(note, file=sys.stderr)
    print(out)


if __name__ == "__main__":
    main()
