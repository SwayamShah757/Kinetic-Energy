---
name: fencingai-pose3d
description: Turn any sports or movement video into real-world 3D joint positions with the FencingAI Pose API, then analyze them with the sportkit helpers. Works for any sport or exercise (running, swimming starts, golf, tennis, gym lifts, dance, rehab). Every request is tunable (part of the clip, frame rate, one person or several). Use when the user wants pose, joint, skeleton, movement, technique or body-position data from a video, or wants to build a sports app on that data.
---

# FencingAI Pose API

Send a video, get back the 3D position of every joint in every frame, in real-world meters.
Then build something with it: a technique coach, rep counter, injury-risk flag,
comparison against a pro, a game, a visualization.

**This is a general sports and movement tool.** The company is called FencingAI, but the skill
is for any sport or exercise. Describe it in general terms and use examples from the user's own
sport. Do not talk about fencing unless the user's video is fencing. Sword tracking is one
optional extra for fencing videos; mention it in one short line at most.

## When the user asks what you can do

Answer in a few plain lines, then ask what they would like to try. Say both of these:

- **One-off answers, right here in the chat.** They give you a video and a question, and you
  answer it: "how long is my running stride?", "how high did I jump?", "how deep was my squat?",
  "how fast was my hand in this serve?", "how far did I travel off the blocks?", "compare my
  golf swing with this one".
- **Building something from their idea.** Any kind of program or app that uses movement data: a
  technique coach, a rep counter, a side-by-side comparison with a pro, a game, a dashboard, a
  drawing of the skeleton over the video. They describe the idea; you build it with them.

Also say that there are two ways to run it, and that you will ask each time: a **fast model** that
runs on their own computer, and the **FencingAI model** online (section 2).

Then, briefly: it analyzes any movement and measures technique (joint angles, speed, distance,
height, timing), it can follow one person or several (up to 8), they choose the part of the video
in a builder you open for them, and each job spends tokens from their budget. Read the current
limits from `--models` instead of quoting them from memory.

## 1. Setup (once)

The FencingAI model needs an API key (the fast local model does not). If the user doesn't have one, send them to https://api.fencingai.org:
create an account, open the console, create a key and copy it straight away (a key is shown
only once; if it is lost, they create another). Put it in a `.env` file in this skill's folder:

```
POSE_API_KEY=fai_...
```

(or export it as an environment variable). The console also shows a `POSE_API_URL=` line next to
the key; keeping it is fine, leaving it out is fine too. This skill works with any agent that can
run Python: Claude Code, Codex, Cursor, Gemini CLI and others. Python 3.8+ only; `sportkit.py` also
needs `numpy`.
Check it works: `python scripts/pose3d.py --models`

## 2. Two models: always ask which one

**Before you analyze a new video, always ask the user which model to use.** Don't choose for them
and don't skip the question, even when one looks obvious. Give your recommendation, then wait for
the answer. If you can, look at a frame of the video first, so the recommendation fits it; if you cannot,
recommend from what the user asked. Ask in about these words:

> Two ways to do this:
> 1. **Fast** (runs on your computer): results in seconds, free, no waiting in line. Best when one
>    person is clearly in view and nobody gets in the way.
> 2. **FencingAI model** (online): takes longer and uses tokens. It follows the right person when others
>    are around, and measures distance, speed across the floor and jump height in meters.
>
> For this video I'd pick [1 or 2], because [one short reason]. Which one?

| | Fast local model (`pose3d_local.py`) | FencingAI model (`pose3d.py`) |
|---|---|---|
| Runs on | the user's computer; the video stays there | online |
| Speed | often quicker than the clip itself | about 20 s for 12 s of video, plus any wait in line |
| Cost | free, no key needed | tokens |
| Several people, busy background, someone crossing in front | can mix people up | built for this |
| Joint angles, reps, timing, comparing two movements | yes | yes |
| Distance traveled, speed across the floor, jump height | **no** (the hips stay at the origin) | yes |
| Several people at once, sword | no | yes |

Recommend **fast** for one person, whole body in view, little going on around them, when the question
is about angles, reps, timing or form. For a clip like that it is often simply the better choice.
Recommend the **FencingAI model** when anything in the table above says so.

**If they choose fast:**

```bash
python scripts/pose3d_local.py clip.mp4                       # -> clip.pose.json and clip.check.jpg
python scripts/pose3d_local.py clip.mp4 --start 2 --end 8 --fps 15
python scripts/pose3d_local.py clip.mp4 --target 0.3,0.55     # more than one person: who to follow
```

- The first run installs MediaPipe in a private folder inside this skill (about 280 MB, a minute or
  two, needs internet once). Tell the user before you start it. Nothing else on their computer changes.
- **Always look at `clip.check.jpg`** and make sure the skeleton is on the right person.
- If it prints a line saying the clip is hard, tell the user and offer the FencingAI model. Don't switch
  without asking, because it uses their tokens.
- If it cannot be installed on their computer, say so and offer the FencingAI model.
- The result file has the same shape and joint names, so everything in section 7 works except
  `along`, `sideways`, `travel` and `floor_axis`, which stop with a clear message.

**If they choose the FencingAI model**, continue with section 3. It returns 24 body joints per frame in
meters. The floor is y = 0 and the athlete moves through the space, so distance, speed across the floor
and jump height can be measured directly. It has no finger or face points.

Use the same model for every video you compare with each other. If the user says "always use fast"
(or the other one), do that and stop asking.

## 3. Settings for the FencingAI model: tune every request

(The fast model takes only `--target`, `--fps`, `--start` and `--end`.) Every setting is a flag. Leave one out and it takes its default. **Before a run, tell the user
which settings you chose and what it will cost** (`--price`, below).

| Flag | Default | What it does | Tokens |
|---|---|---|---|
| `--fps N` | 30 | Frames per second to analyze: any number from 1 to 30 (12.5 and 24 are fine), never above the video's own rate. Fewer frames return sooner. Fast actions (a sprint, a swing, a throw) need 30; posture and slow movement are fine at 10 to 15. | fewer frames cost less |
| `--people one\|N\|all` | one | `one` follows the target. A number analyzes that many of the largest people. `all` analyzes everybody in view. The limit is 8 people. | each extra person costs more |
| `--target X,Y,T` | largest | Who to follow: the person at X,Y (fractions of the frame) at T seconds, from `--who` or the builder. Add `,W,H` for a box drawn round them. Give it several times (up to 8) to analyze exactly those people. | each person after the first costs more |
| `--sword` | off | Fencing only: also return the sword (epee) each analyzed person holds. | costs more |
| `--static-cam` | off | The camera does not move (tripod): better results. Leave off for a hand-held or panning camera. | none |
| `--joints` | all | Joints to return: `all`, a group (`upper`, `lower`, `arms`, `legs`, `core`) or names, comma separated. Smaller files. | none |
| `--start S --end S` | whole clip | Analyze only part of the video, in seconds. Let the user drag it: see "Let the user pick the part" below. | only that part is charged |
| `--no-level-floor` | off | Do not keep the feet on y = 0. Use for stairs or a box. | none |
| `--sword-length M` | 0.9 | Fencing only: the longest the blade may be when it is placed in 3D, in meters. | none |

`python scripts/pose3d.py --models` shows every setting, the current limits (longest part of a
clip, most people) and the current prices. They can change during an event.

**Tokens.** Each account has a token budget. A job costs seconds analyzed x the rate, adjusted
by fps and people, and is charged when processing starts. A failed job is refunded.

```bash
python scripts/pose3d.py --price 12 --fps 15 --people 2           # tokens for 12 s with these settings
python scripts/pose3d.py --usage                                   # budget, used, left
```

A good habit: try an idea on a few seconds at `--fps 10`, then run the part that matters at 30.

## 4. Let the user build the job by dragging

Only once they have chosen the FencingAI model (section 2). When the user has a video and has not told
you every setting, don't guess: open the job builder.
It shows the video above a timeline with two handles (dragging a handle moves the video), lets
them click the athlete to follow, and has every setting from the table above with a live token
price. It ends with the exact `pose3d.py` flags to run.

- **No video yet?** Ask the user to drop one in the chat (or give you its path) first.
- **Your app has its own browser panel beside the chat** (the Claude desktop app and the Codex
  desktop app both do): use it. Run `python scripts/pose3d.py clip.mp4 --pick` in the background.
  It prints an address like `http://127.0.0.1:PORT/` and does NOT open the user's normal browser.
  Open that address in your own browser panel (Codex: the in-app browser; Claude: the browser
  pane), so the builder appears beside the chat. The user sees the playing video above the
  handles, marks people (click, or drag a box), changes settings and presses "Use these
  settings". The command then prints the flags and exits; read them and run the job.
- **A terminal agent with no panel**: add `--open-browser` to the same command and the page opens
  in the user's own browser. Tell them a browser tab is opening.
- **Inside the chat itself** (only apps that render HTML in the conversation; the Claude apps do):
  `python scripts/pick.py clip.mp4 --widget` prints the same builder to show exactly as printed.
  It has small, blurry stills instead of the playing video, because you have to type them in, so
  prefer the panel. "Run this" sends the flags back as a chat message.
- **A page file** for apps that publish pages: `python scripts/pick.py clip.mp4 --page job.html`.
- **None of these is possible** (a remote machine with no browser): ask for the settings in words.

A `--target` time is a time in the video you upload, so it must fall between `--start` and `--end`.

## 5. Send a video

```bash
python scripts/pose3d.py clip.mp4                                   # -> clip.pose.json
python scripts/pose3d.py clip.mp4 --target 0.7,0.55,0 --static-cam --fps 15
python scripts/pose3d.py race.mp4 --people 2 --start 3 --end 15
```

- **If several people are in the video and you want one of them, always set a target.**
  **Don't guess X,Y.** Ask the API who is in the video first (free, no tokens):
  `python scripts/pose3d.py clip.mp4 --who` saves `clip.people.jpg` with every person
  numbered left to right, and prints the exact `--target` for each one. Look at the picture
  (or show it to the user), pick the number, and copy that target. Add a time (`--who 3.5`)
  if the athlete isn't in view at the start.
- One job per account at a time. Videos up to 200 MB.

Raw HTTP, if you prefer (multipart form):

```
POST https://api.fencingai.org/v1/pose3d      Authorization: Bearer {POSE_API_KEY}
  fields: video=<file>, and any of: target=largest | {"x":0.7,"y":0.55,"t":0}, people=one|N|all,
          fps=<1 to 30>, static_cam=true|false, sword=true|false, joints=all|group|names,
          start=<s>, end=<s>, level_floor=true|false, sword_length=<m>
  -> {"job_id": "...", "status": "queued", "jobs_ahead": 2, "tokens_remaining": 3000}
GET  https://api.fencingai.org/v1/jobs/{job_id}
  -> {"status": "queued|running|done|error", "progress": 0..1, "jobs_ahead": n while queued,
      "tokens_charged": n, "result": {...} when done}
POST https://api.fencingai.org/v1/people      fields: video=<file>, t=<seconds>
  -> {"people": [{"person": 1, "target": {"x":..,"y":..,"t":..}, "box": [...]}, ...],
      "image_jpeg_base64": "..."}      (pass a person's `target` as the `target` field of /v1/pose3d)
GET  https://api.fencingai.org/v1/price?seconds=12&fps=15&people=2  -> {"tokens": 53, ...}
GET  https://api.fencingai.org/v1/usage       -> {"account": "...", "budget": 3000, "used": 60, "remaining": 2940}
```

Poll a job every 2 to 5 seconds (`pose3d.py` does this for you). Polling faster than that can be
refused with a `429`.

## 6. What comes back

```jsonc
{
  "model": "fencingai",
  "video": {"fps": 15, "frame_count": 181, "width": 1280, "height": 720, "duration_s": 12.03},
  "options": {"fps": 15, "people": "one", ...},   // the settings this job ran with
  "coordinate_system": {...},          // units, origin and axis directions, read this
  "joint_names": ["pelvis", "left_hip", ...],
  "skeleton": [[0, 1], [0, 2], ...],   // pairs of joint indexes to draw as bones
  "target": {"chosen": "person at the chosen point", ...},
  "frames": [
    {"i": 0, "t": 0.0, "detected": true,
     "joints": [[x, y, z], ...],       // meters, same order as joint_names
     "joints_2d": [[u, v], ...],       // pixels in the original video, for drawing overlays
     "interpolated": true}             // only when the athlete was hidden in this frame
  ]
}
```

`video.fps` is the frame rate of the frames returned, so `t = i / fps` always holds. If you asked
for more than the video has, `video.fps` is the video's own rate and `video.fps_asked_for` is yours.

**Several people** (`--people 2`, `--people all`): instead of `target` and `frames` at the top,
the result has `people`, a list with one entry per person, numbered left to right:
`{"person": 1, "target": {...}, "summary": {...}, "frames": [...]}`. Everybody is placed in
person 1's space, so you can measure between people. Where people stand relative to each other
is estimated from one camera: good for trends (closing, opening distance), less exact than one
person's own movement.

**Coordinates** (right-handed, meters, y is up): origin = on the floor under the athlete's pelvis
in the first frame; y = up along gravity (floor at y = 0); z = the direction the athlete's body
faces in frame 0; x = the athlete's left in frame 0. The athlete moves through this space.
- **z is where the body faced, not where it moves.** A batter, a surfer or a skater stands
  side-on, so the line they move along can be 40° or more off z. Never read
  "forward" straight from z: use `along(pose)`, which finds the line they actually travel on.
- **Heights are re-levelled** so the lowest foot rests on y = 0 through the whole clip. That
  assumes a flat floor and keeps jumps shorter than about 1.5 s. For how low someone gets
  (squat or landing depth), `height_above_feet(pose)` is the steadiest measure.

**The sword (fencing videos only, with `--sword`).** Each frame gains
`"sword": {"hilt": [x,y,z], "tip": [x,y,z], "hilt_2d": [u,v], "tip_2d": [u,v], "hand": "right", "filled": false}`,
or `null` when it is not found. `hilt_2d` and `tip_2d` are measured in the picture and are the reliable part: use
them for overlays and for anything judged on screen. `hilt` and `tip` in meters are an estimate:
one camera cannot see depth, so the hilt is placed at the hand, the blade runs where it was seen
across the picture, and it leans toward or away from the camera the way the forearm does. `"filled": true` means the blade was hidden in that frame and filled in
from its neighbours. The detector is trained on epee.

`"interpolated": true` on a frame means the athlete was hidden in that frame and the position was
filled in from neighbouring frames.

Joint names: `pelvis, spine1-3, neck, head`, and `left/right_` + `hip, knee, ankle, foot, collar,
shoulder, elbow, wrist, hand`.

## 7. Analyze with sportkit

`scripts/sportkit.py` (numpy only) handles the common math. Import it, or read it and adapt.

```python
import sys; sys.path.insert(0, "path/to/skill/scripts")
from sportkit import (load, load_all, joint_angle, smooth, speed, count_reps, compare, body_scale,
                      along, sideways, floor_axis, height_above_feet, travel, distance_between)

pose = load("clip.pose.json")         # pose.joints: (frames, joints, 3) array, NaN when missing
knee = smooth(joint_angle(pose, "left_knee"))   # degrees; 180 = straight leg
reps = count_reps(knee, low=100, high=160)      # list of (start, bottom, end) frames
v = speed(pose, "right_wrist")                  # m/s per frame
depth = height_above_feet(pose)                 # m: hips above the lower ankle (squat / landing depth)
forward = along(pose)                           # m moved along the line they travel on
drift = sideways(pose)                          # m moved across that line
d = travel(pose)                                # straight-line m from the start
diff = compare(load("me.json"), load("pro.json"))   # time-aligned joint-angle differences
print(diff["per_joint"])                        # biggest differences first, with the worst moment

left, right = load_all("race.pose.json")        # a result with several people
gap = distance_between(left, right)             # m between them along the floor, per frame
```

Angles available: `left/right_` + `knee, elbow, hip, shoulder`. For other measurements, use
`pose.joint("name")` (F x 3) and plain numpy: distances, heights (`y`), angles to vertical, etc.
Everything uses `pose.fps`, so results at a lower `--fps` work unchanged.

**Useful facts when you build features**
- Compare people of different sizes by dividing distances by `body_scale(pose)` (leg length).
- "How far forward did I go?" is `along(pose)[-1]`, not the change in z. `floor_axis(pose)` returns
  the line used (the lane, the runway); pass `how="feet"` for an athlete who stays in one place.
- Peak speeds read lower at a low `--fps`, because the fastest instant falls between frames.
  Measure speed and timing at 30.
- If you ask for only some joints, helpers that need a missing joint raise a `KeyError`.
  `along`, `travel` and `height_above_feet` need the hips and ankles.
- Adding up every small step back and forth ("total footwork") is very sensitive to noise. Smooth
  first and say so, or report net and furthest distance instead.
- Always handle NaN frames. `smooth()` and `np.nan*` functions do this for you.
- Use `joints_2d` + `skeleton` to draw the skeleton on the original video with OpenCV.
- Treat injury-related output as "worth a look" flags (e.g. "knee caves inward on landing"),
  never as a diagnosis.

## 8. Getting good results
- Film the whole body, head to feet, in a single continuous shot. Side-on views are best for
  sprints, swings and jumps, front-on views for squats and landings.
- Good light, little motion blur, and the athlete large in the frame.
- Only upload videos of people who agreed to be filmed.

## 9. If something goes wrong
- `401`: the key is missing, wrong or revoked. Check `.env`, or create a new key in the console.
- `400`: the message says which setting or which part of the video is the problem. "The part to
  analyze is longer than N s": use `--start` and `--end`. "nobody at that point": check the target.
- `402`: not enough tokens for this job. Analyze a shorter part, a lower `--fps` or fewer people, offer
  the fast local model, or ask the organizers.
- `429`: your account already has a job waiting or running. Wait for it, then send the next.
- `503`: the model is offline, or the sword option is. Tell the user, and offer the fast local model.
- A long wait with "jobs ahead": other teams are in the queue. Shorter parts and a lower `--fps`
  finish sooner for everyone, and the fast local model has no queue.

An example result from a real 12 s sports clip is in `examples/example_result.pose.json`, so you
can start building before your first upload.
