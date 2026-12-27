# Sports AI backend

It takes a sports video, gets 3D joints, measures the movement, writes ranked feedback and answers questions. The contract for the frontend is in [API.md](API.md).

## Run

You need [uv](https://docs.astral.sh/uv/) and FFmpeg.

```bash
make -C backend setup
```

```bash
make -C backend test
```

```bash
make -C backend run
```

The server listens on `http://localhost:8080`, on this computer only. Try every request at `/api/docs`. If the `devconsole` folder is present, a test page is at `/dev/`. Settings are in `.env.example`: copy it to `.env` to change them.

**Online engine:** put `POSE_API_KEY=...` in `backend/.env`. The server also reads the key in the skill folder.

**Local engine:** install it once (about 280 MB, in a private folder inside the skill):

```bash
python3 .claude/skills/fencingai-pose3d/scripts/pose3d_local.py --setup
```

## Architecture

```
browser -> FastAPI (main.py) -> SQLite + files in backend/data
                             -> worker.py (one job at a time) -> pose_engine.py -> FencingAI or the local model
                                                              -> movement.py + sports/ -> coach.py -> optional language model
```

- **One Python process and SQLite:** free, and enough for a demo. For many users, change `db.py` to PostgreSQL and move the worker to its own process.
- **One job at a time:** FencingAI accepts one active job for each account.
- **Two engines, one format:** FencingAI measures distance and speed. The local model does not, but the video stays on this computer.
- **Honest results:** a measurement that the video cannot support goes to `withheld` with a reason.
- **Language model is optional and off:** without one, the built-in coach answers from the measurements. A review with an unmeasured number is rejected.

To add a sport, follow the steps at the top of `app/sports/__init__.py`.

## Privacy

- The place, time and device that a phone writes into a video are removed at upload, and so is the sound. This happens before any engine gets the video.
  Videos from before 27 December 2026, 12:20 PM keep them until they expire.
- Hidden files, such as `.env`, are never served from the frontend folder.
- Deleted text is overwritten in the database. Backups that you make yourself are not changed.
- Videos are deleted from this server after 7 days. Measurements and pose data stay until the user deletes them.
- The FencingAI engine sends the video to `api.fencingai.org`. That service does not publish how long it keeps videos.
- An online language model gets data only if the user turned on `share_with_ai`. It gets no data of users under 18, unless `LLM_ALLOW_MINORS` is set.
- Guardian consent is a checkbox and is not verified. This is not sufficient for a public launch.

## Known limits

- No real track video has been tested. The measurements are checked against a computer-made runner with known values.
- No coach or biomechanics expert has checked the technique rules.
- Pose models are not validated for wheelchair users or athletes with a prosthesis.
- FencingAI analyzes at most 30 frames per second. `high_fps` slows the video down first, and is experimental.
- There is no password reset, email check, coach account, social feature, payment or live analysis.
- Before you put the server on the internet, use HTTPS, set `COOKIE_SECURE=true` and `ALLOWED_HOSTS`, and close `/metrics` and `/api/docs`.
- Run one server for each `DATA_DIR`. Two servers would delete each other's temporary files.
