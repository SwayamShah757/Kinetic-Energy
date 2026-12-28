# Kinetic

Drop in a video of yourself moving. Kinetic sends it to the FencingAI model, shows your
video next to a 3D skeleton, writes a movement report, and lets you talk with a coach that
recommends YouTube videos for your goal.

## How to run

1. Keep the FencingAI starter at `fencingai-starter/.claude/skills/fencingai-pose3d/`
   with your key in that folder's `.env`.
2. Double-click `start.command` (or run `python3 server.py`).
3. Kinetic opens at http://127.0.0.1:8000.

Only Python 3 is needed. No installs. If you open `index.html` directly, a banner reminds
you to use `start.command`, and "Try with example data" still works offline.

If the FencingAI script lives somewhere else, change `POSE3D_PATH` at the top of `server.py`.

## Flow

1. **Upload**: drop an `.mp4` or `.mov`. Optionally trim the start and end, pick a frame rate,
   or mark that the camera was on a tripod. Clips over 60 s are cut to the first 60 s.
2. **Analyze**: the local server runs `pose3d.py` and the page shows progress.
3. **Results**: your video with a skeleton overlay, synced with the 3D skeleton; metric cards;
   a report with a summary, 3 findings and drills. "Download report" opens the print dialog
   (choose Save as PDF).
4. **Coach chat**: first a **Safety first** card (warm-up, stop on sharp pain or dizziness,
   hydration, footwear and surface, safe filming, rest days, not medical advice). It can be
   collapsed or dismissed with "Got it, hide tips". The same card sits at the top of the report
   and is always included when you download/print the report. Then the coach asks
   "Are you a youth athlete? What's your age group?" with chips Under 13, 13-17, 18-39, 40-59, 60+
   (a typed age like "15" or "I'm 15" works too; "yes"/"no" narrows the choices; "skip" is allowed).
   The age group stays in the browser (it is only sent to the optional chat backend if one is set in config.js). Say "I'm 15" later to change it.
   Advice, tips, report findings and drill sets/reps, and YouTube searches are tailored to the
   age group (for example "for kids", "youth teen athletes", "masters over 40", "seniors over 60").
   After that the coach asks what you want to improve, asks one or two follow-ups, then
   answers with your numbers and 2–4 YouTube videos. Ask for more any time, e.g.
   "show me videos for arm swing". Number questions like "How many steps did I take?" work too.

## Files

| File | What it does |
|---|---|
| `index.html`, `styles.css` | Page layout and look, including the print layout for the report |
| `app.js` | Upload, progress, synced replay, report, cards, chart and chat UI |
| `pose.js` | Reads FencingAI output (coordinate system, missing joints, several people, 2D joints) |
| `metrics.js` | Movement numbers: jumps, steps, cadence, stride, speed, knee drive, arm swing, squats, symmetry |
| `report.js` | Builds the plain-English report for the type of movement; age groups, safety tips and age-based drill scaling |
| `chat.js` | Conversational coach (safety tips, age question, goal, follow-ups, advice + videos) and numeric question answering |
| `config.js` | Optional AI backend URL |
| `server.py` | Local server for the page, video analysis and YouTube search |
| `start.command` | Double-click launcher for macOS |
| `sample/` | Real FencingAI example (`example_result.*`) and a synthetic jump clip (`sample.*`) |
| `tools/make_sample.py` | Regenerates the synthetic jump clip |

Uploaded videos and their results are saved in `uploads/`. Delete that folder to clear them.

## Server endpoints

| Endpoint | Description |
|---|---|
| `POST /api/analyze` | Multipart form: `video` (.mp4/.mov), optional `start`, `end`, `fps` (1–30), `static_cam`. Returns `{job_id, video_url, start, end, notice}` |
| `GET /api/jobs/<id>` | `{status: queued/running/done/error, progress, percent, log, error, error_code, video_url, start, end, notice}` |
| `GET /api/jobs/<id>/result` | The FencingAI pose JSON |
| `GET /uploads/<file>` | The uploaded video, with HTTP Range support |
| `GET /api/youtube?q=...` | `{query, videos:[{videoId, title, channel, duration, views, thumbnail, url}], search_url}`. Empty list on failure |
| `GET /api/health` | Whether the server is up and the FencingAI script was found |

The server never reads the API key; `pose3d.py` loads it itself. Anything that looks like a
key is scrubbed from log text sent to the page. Only the app's own files are served.

## Optional AI chat backend

Set `chatEndpoint` in `config.js`. The page sends a `POST` with JSON:

```json
{
  "question": "I want a faster 100m time",
  "metricsSummary": { "movement_type": "run", "gait": { "cadence_steps_per_min": 190 } },
  "history": [{ "role": "assistant", "content": "What do you want to improve?" }],
  "goal": "a faster 100m time",
  "conversation": { "goal": "a faster 100m time", "sport": "100m sprint", "level": null, "concern": null, "stage": "level" },
  "ageGroup": "13-17",
  "ageLabel": "13-17",
  "report": { "title": "Running report", "summary": "...", "findings": [], "drills": [], "ageGroup": "13-17" }
}
```

Reply with:

```json
{
  "answer": "Your knee drive peaked at 48°...",
  "moments": [{ "time": 2.3, "label": "Knee drive", "joints": ["left_knee"] }],
  "videoQuery": "100m sprint drills knee drive"
}
```

`ageGroup` is the user's age group (`"under13"`, `"13-17"`, `"18-39"`, `"40-59"`, `"60plus"`) or
`null` if they haven't answered or skipped it. `conversation` also includes `ageGroup`, `ageLabel`
and `youth`. The report is already tailored to that age group. The age group is only sent to this
optional backend, never to FencingAI or YouTube (YouTube only gets age-flavoured search words).
The safety/age-question steps are always answered by the built-in coach.

`moments` and `videoQuery` are optional. If `videoQuery` is missing, the built-in coach's
video search is used when it has one. If the backend fails, the built-in coach answers.
The backend must allow CORS from http://127.0.0.1:8000.

## Onboarding tutorial and themes

On the first visit, Kinetic shows a welcome screen, a theme picker, a short coach-mark tour
(upload, trim and Analyze, stick-figure replay, metrics and report, coach chat, YouTube tips),
and a "You're all set" screen. The **Tour** button in the header reopens it. Esc or Skip closes it.

| Setting | Value |
|---|---|
| Theme storage | `localStorage["kinetic.theme"]` (reads legacy `movechat.theme` if the new key is missing) |
| Tutorial seen | `localStorage["kinetic.tutorialDone"]` = `"1"` |
| Theme attribute | `<html data-theme="default" \| "bold" \| "classic">` |
| Theme events | `kinetic:themechange` and `movechat:themechange` on `window`, `detail: { theme }` |

`tutorial.js` loads in `<head>` so the saved theme is applied before the first paint.
`tutorial.css` has fallback colors for Bold and Classic that switch on only while `theme.css`
has no rules for those themes; `theme.css` owns the real theme colors. If `assets/kinetic-logo.png`
exists it is shown in the header and on the welcome screen; otherwise the stick-figure icon is used.


## Avatars, 3D scenes, technique demos and leaderboards

- `kinetic.js` / `kinetic.css`: the Avatar button, the Analyze / Technique demos / Leaderboard tabs, the avatar creator, the avatar replay and the leaderboard screen.
- `avatar.js`: loads and customizes the 3D avatar. Saved in localStorage as `kinetic.avatar`.
- `rig.js`: turns joint positions into bone rotations.
- `demos.js`: technique demos for every sport (keyframed poses with IK and joint limits).
- `retarget.js`: drives your avatar with your own FencingAI joint data in the replay. The stick figure is still available with the toggle.
- `scenes.js`: 3D backgrounds. Add a scene to `SCENES` and map a sport to it in `SPORT_SCENES`.
- `stage.js`: shared 3D viewport with orbit controls.
- `leaderboard.js`: leaderboard data and privacy rules. Shows sample data until `supabaseUrl` and `supabaseAnonKey` are set in `config.js`. Table and column names are in `BACKEND` at the top of the file.
- Fencing ranking: lunge distance as % of height, ties broken by peak lunge speed (computed in `metrics.js`).
- Sports: fencing, sprint, vertical jump, baseball pitching and batting, soccer and squats. The Sport picker sets the 3D background, demos and leaderboard; Auto-detect uses your clip. Each sport's ranking metric is in `metrics.sports`.
- Selfie avatar: after consent, a selfie or photo is matched on this device with MediaPipe Face Landmarker and then deleted. It is never uploaded or saved.
- Coach chat demos: `chat.js` picks a matching move (`ChatKit.demoFor`) and `kinetic.js` shows your avatar doing it next to the YouTube videos.

Three.js is loaded from a CDN, so the 3D views need an internet connection.

### 3D model license
The body, clothing and hair in `assets/models/` come from the generated assets of [kblood/CharacterCreator](https://github.com/kblood/CharacterCreator) (built from MakeHuman system assets). Those generated files are released under **CC0 1.0** (public domain). None of that project's GPL code is used. The files were trimmed for Kinetic: most morph targets were removed and skin that is always under clothing was cut away.

## Camera recording
- `record.js` / `record.css`: "Record with camera" next to the drop zone. Consent first, live preview with front/back switch, 3-2-1 countdown, auto-stop at 60 s, then Retake or Use this clip. The clip goes into the normal trim → Analyze flow. Records MP4 when the browser can (Safari, Chrome), otherwise WebM.
- `server.py`: accepts `.webm` uploads and converts them to MP4 with ffmpeg (installed on this Mac at /opt/homebrew/bin/ffmpeg). The backend reuses `server.py` for `/api/analyze`, so no backend change was needed. `record.js` and `record.css` were added to its served-file list.

## Leaderboard identity
- No Google sign-in. The Supabase provider reuses the saved session or creates an anonymous one with `signInAnonymously` (Turnstile token if `turnstileSiteKey` is set in `config.js`). Posting sends `POST /api/leaderboard/submit` with the Supabase access token and `{ job_id }`; "Delete my data" calls the `delete-account` function, then signs out locally. Sample data stays the default until `supabaseUrl` and `supabaseAnonKey` are set.

## Sample clips and demo videos
- The sample picker on the main screen loads a real clip for any sport (`sample/<sport>_sample.mp4`) with its precomputed movement data (`sample/<sport>_sample.pose.json`), so the replay, avatar, metrics and coach chat work without using FencingAI credits.
- Clip sources on Wikimedia Commons (all trimmed, resized and muted):
  - Fencing: [Coupe du Monde juniors Dourdan - 10.webm](https://commons.wikimedia.org/wiki/File:Coupe_du_Monde_juniors_Dourdan_-_10.webm) by Shev123, **CC0 1.0**.
  - Sprint: [Triple jump Athletissima 2012.ogv](https://commons.wikimedia.org/wiki/File:Triple_jump_Athletissima_2012.ogv) by Fanny Schertzer, **CC BY 3.0** (the approach run).
  - Vertical jump: [Conditional Drill- Tuck Jump.webm](https://commons.wikimedia.org/wiki/File:Conditional_Drill-_Tuck_Jump.webm) by Army Combat Fitness Test, **public domain**.
  - Pitching: [Kyle Harrison vs. Rockies 2023.mpg](https://commons.wikimedia.org/wiki/File:Kyle_Harrison_vs._Rockies_2023.mpg) by HRVdriveblue4449, **CC BY 4.0**.
  - Batting: [Wetherholt homerun and first hit.webm.360p.webm](https://commons.wikimedia.org/wiki/File:Wetherholt_homerun_and_first_hit.webm.360p.webm) by Johnmaxmena2, **CC0**.
  - Soccer: [Boykickingball-slowmotion-tokyo-20160423.webm](https://commons.wikimedia.org/wiki/File:Boykickingball-slowmotion-tokyo-20160423.webm) by Nesnad, **CC BY 4.0** (also sped up 2x).
  - Squats: [Squat - exercise demonstration video.webm](https://commons.wikimedia.org/wiki/File:Squat_-_exercise_demonstration_video.webm) by FitnessScape, **CC BY 3.0**.
- The samples' movement data was computed once with the free fast local model (MediaPipe); travel across the floor is estimated from the picture.
- Technique demos for every sport show a real YouTube technique video next to your avatar for each move. The video list is `REAL` in `kinetic.js`. Videos are embedded from youtube-nocookie.com and only load for the selected move.
- The backend's Content Security Policy allows `blob:` connections (3D textures) and YouTube embeds.

## Live voice coach
- While recording with the camera, `record.js` runs MediaPipe Pose on this device and draws a light skeleton over the preview. Nothing from the coach is uploaded or saved into the clip.
- The browser's built-in voice (speechSynthesis) gives setup feedback and short form cues for the selected sport, with the same text shown as captions. Cues are in `COACH` in `record.js`.
- The mute toggle is saved in `localStorage` as `kinetic.voiceCoach`.

## Background music
- The **Settings** button in the header turns background music on or off and sets its volume. It is off by default and saved in `localStorage` as `kinetic.music`.
- The music is a calm lofi loop generated in the browser with the Web Audio API (`makeLoop` in `kinetic.js`), so no audio file or license is needed.
- It pauses while recording, while the voice coach speaks, and while a video is playing.
