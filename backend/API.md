# API contract

Base address: `http://localhost:8080`. The interactive list is at `/api/docs`. The examples below are real answers, made shorter.

## Basics

- **Login:** `register` and `login` set a cookie, which is enough for a website on the same address. They also return a `token` for mobile apps
  or a page on another address: send `Authorization: Bearer <token>`. Allowed addresses are in `CORS_ORIGINS`.
- **Address:** the server answers only to the names in `ALLOWED_HOSTS` (default `localhost` and `127.0.0.1`). Other names get a plain 400.
- **Errors:** every other error is `{"error": "message for people", "code": "FOR_CODE"}` with a 4xx or 5xx status. Show `error`. Use `code` in logic.
- **Time:** `created`, `finished` and `expires` are Unix seconds. `at_s` and chat `moments[].t` are seconds from the start of the **original video**,
  so use them directly as `video.currentTime`.
- **Pose frames** count from the start of the selected part. Frame number = `(video.currentTime - clip_start_s) * pose.video.fps`.

## All requests

| Request | Purpose |
|---|---|
| `GET /api/config` | Which engines work now, limits, coach styles, privacy note, disclaimer. No login |
| `GET /api/sports` | Sports and events, each with a filming tip. No login |
| `POST /api/auth/register` | `email`, `password` (10+ characters), `name`, `birth_year`. Under 18: also `guardian_email` and `guardian_consent: true` |
| `POST /api/auth/login`, `POST /api/auth/logout` | `email`, `password` |
| `POST /api/auth/password` | `current_password`, `new_password`. Logs out every device, sets a new cookie and returns a new `token` |
| `GET /api/me`, `DELETE /api/me` | The user and profile. DELETE removes the account and all its data from this server |
| `GET /api/profile`, `PATCH /api/profile` | Answers, and only the questions that are still open. PATCH sends only changed fields; `null` clears a field |
| `POST /api/videos` | Form field `file`: MP4, MOV or WebM |
| `GET /api/videos` | The user's videos |
| `GET /api/videos/{id}/file` | The video, for `<video src>` |
| `GET /api/videos/{id}/frame?t=1.5` | One JPEG picture |
| `POST /api/videos/{id}/people` | `{"t": 1.5, "engine": "fencingai"}`. Numbered people. It sends the video to FencingAI |
| `DELETE /api/videos/{id}` | Deletes the video now. The measurements stay |
| `POST /api/analyses` | Starts an analysis |
| `POST /api/analyses/price` | Same body. Returns `{"tokens": n}` |
| `POST /api/analyses/import` | Form fields `file` (pose JSON), `event`, `sport`. No video necessary |
| `GET /api/analyses` | List, without `result` |
| `GET /api/analyses/{id}` | Status and, when done, the full `result` |
| `POST /api/analyses/{id}/retry` | Runs a failed analysis again |
| `GET /api/analyses/{id}/pose` | Pose JSON for `PoseKit.parse(raw)` |
| `DELETE /api/analyses/{id}` | Deletes one analysis and its chat |
| `GET /api/progress?event=sprint` | Every measurement over time, for charts |
| `GET /api/compare?a={newer}&b={older}` | Differences between two sessions |
| `POST /api/chat`, `GET /api/chat?analysis_id=` | Ask, and read earlier messages |
| `DELETE /api/chat?analysis_id=` | Deletes that chat. Without `analysis_id`, it deletes the general chat |

## Start an analysis

```json
{"video_id": "...", "sport": "track_and_field", "event": "sprint", "engine": "fencingai",
 "target": {"x": 0.42, "y": 0.55, "t": 1.5}, "start": 1.0, "end": 8.0, "static_cam": true, "high_fps": false}
```

- Only `video_id`, `event` and `engine` are required. **Ask the user to choose the engine.**
- `target` is the athlete that the user clicked. `x` and `y` are 0 to 1 across the picture, and `t` is between `start` and `end`. Without it, the
  engine follows the largest person.
- One analysis covers at most 60 seconds. For more clips, send more analyses. They run one after the other.
- `high_fps` uses every frame of a slow-motion video (50 fps or more, FencingAI only). It is experimental.

The answer has status 202. Read `GET /api/analyses/{id}` every 1 to 2 seconds until `status` is `done` or `error`. The order is `queued`, `running`, then the end.

Events: `sprint`, `distance`, `block_start`, `hurdles`, `relay`, `race_walk`, `long_jump`, `triple_jump`, `high_jump`, `pole_vault`, `shot_put`, `discus`,
`javelin`, `hammer`, `wheelchair_racing`. For any other sport, use `"sport": "general", "event": "movement"`. Only `sprint` and `distance` have technique rules now.

## A finished analysis

```json
{"id": "ae53...", "status": "done", "stage": "Done", "progress": 1.0, "error": null, "event_label": "Sprint", "engine": "fencingai",
 "clip_start_s": 0, "confidence": "medium", "top_finding": "Low knee lift", "pose_url": "/api/analyses/ae53.../pose",
 "result": {
  "quality": {"overall": "medium", "view": "side", "analyzed_fps": 30.0, "duration_s": 4.0, "athlete_found": 1.0, "athlete_hidden": 0.0,
              "notes": [{"code": "VIEW_FRONT", "message": "...", "how_to_fix": "Film from the side, level with the hips."}]},
  "metrics": [{"key": "knee_lift", "label": "Knee lift", "value": 44.0, "unit": "°", "group": "legs", "explanation": "How high the thigh swings in front of you...",
               "confidence": "medium", "confidence_reason": "Estimated from one camera...", "at_s": null, "sides": {"left": 45.0, "right": 44.0}}],
  "withheld": [{"key": "contact_time", "label": "Ground contact time", "reason": "This needs at least 100 frames per second...", "how_to_fix": "Record in slow motion..."}],
  "findings": [{"rank": 1, "importance": "high", "key": "low_knee_lift", "kind": "improve", "title": "Low knee lift", "what_we_saw": "Your thighs reach 44° in front of you.",
                "why_it_matters": "...", "metrics": ["knee_lift"], "confidence": "medium", "drills": ["A-skips, 3 x 20 m, with a tall posture."], "at_s": [1.267],
                "basis": "published", "source": {"citation": "Clark et al. 2025...", "url": "https://..."}}],
  "changes": [{"key": "knee_lift", "label": "Knee lift", "unit": "°", "before": 71.0, "now": 44.0, "change": -27.0, "confidence": "medium"}],
  "previous_analysis_id": "cd6e...",
  "review": {"summary": "Short text for the athlete", "detailed": "Long text in Markdown", "focus": "low_knee_lift", "written_by": "built_in", "disclaimer": "..."}}}
```

- `kind` is `improve`, `watch` or `strength`. `confidence` is `low`, `medium` or `high`. Findings are already in order.
- `basis` is `published` (with a `source`) or `coaching_heuristic`.
- `sides` exists only for some measurements, and one side can be missing.
- `changes` compares with the previous session of the same event and engine. It is empty for the first session.
- Athletes with a wheelchair or a prosthesis get measurements without technique findings.

## Chat

Send `{"message": "What should I work on first?", "analysis_id": "ae53..."}`. Leave out `analysis_id` for questions about the full history.

```json
{"answer": "In order of importance: 1. Low knee lift. Your thighs reach 44° in front of you.", "answered_by": "built_in",
 "moments": [{"t": 1.267, "label": "Low knee lift"}], "safety_notice": null, "unverified_numbers": [],
 "suggestions": ["What should I work on first?", "Which drills will help me?", "How sure are you?"]}
```

- Show `suggestions` as buttons, and `moments` as buttons that jump to that time.
- If `safety_notice` is not null, always show it. It appears when somebody writes about pain or an injury.
- If `unverified_numbers` is not empty, tell the user that these numbers did not come from the video.

## Progress and comparison

```json
{"event": "sprint", "sessions": 2, "metrics": [{"key": "step_rate", "label": "Step rate", "unit": "steps/s",
  "points": [{"analysis_id": "cd6e...", "created": 1798401184.6, "value": 4.4, "confidence": "high", "engine": "fencingai"}]}], "best_top_speed": {"value": 9.02}, "note": "..."}
```

Draw each engine as its own line, because the two engines are not directly comparable. `GET /api/compare` returns `metrics` (the same shape as `changes`),
`joint_angles.per_joint`, `joint_angles.pairs` (matching frame numbers for side-by-side playback; `joint_angles` can be null) and `warnings`.

## Codes to handle

| Status and code | Meaning |
|---|---|
| 400 `BAD_INPUT`, `BAD_CLIP`, `BAD_TARGET`, `CLIP_TOO_LONG`, `NOT_A_VIDEO`, `NOT_POSE_DATA` | Show `error` next to the form |
| 403 `BAD_PASSWORD` | The current password is wrong |
| 400 `GUARDIAN_REQUIRED`, 403 `AGE_NOT_SUPPORTED` | Age rules. The lowest age is 14 by birth year |
| 401 `NOT_LOGGED_IN`, `BAD_LOGIN` | Show the login page |
| 404 `NOT_FOUND` | It does not exist, or it belongs to another user |
| 409 `NOT_READY`, `IN_USE`, `STORAGE_FULL` | Wait, or delete something |
| 410 `VIDEO_DELETED` | The 7 days are over. The measurements are still there |
| 413 `TOO_LARGE` | The file is too large |
| 429 `DAILY_LIMIT`, `TOO_MANY_ATTEMPTS` | Try later. Limits for one user: 240 pictures (`/frame`) a minute, 30 people searches in 10 minutes, 30 uploads and 40 imports an hour |
| 502 `POSE_UNAVAILABLE`, 503 `ENGINE_UNAVAILABLE` | Offer the other engine |
