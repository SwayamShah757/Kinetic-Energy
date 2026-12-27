# Deploying Kinetic to Render

This prepares the site. Nothing here has been published.

Kinetic has no sign-in. Each browser gets an anonymous cookie, and analyses and videos are only shown to the browser that uploaded them.

## 1. Put the code in a private GitHub repo

Do not commit these (the .gitignore already covers them):

- any `.env` file, including `backend/.env` and `fencingai-starter/.claude/skills/fencingai-pose3d/.env` (API keys)
- `uploads/` (people's videos and results)
- `backend/data/` (the database)
- `backend/.venv/`
- backups: `*.bak*`
- `*.tgz`, `.DS_Store`, `__pycache__/`

From the Sports_App folder:

```bash
cd /Users/swayam/Desktop/Sports_App
git init
git add .
git status
```

Check `git status` and make sure none of the files above are listed. Then create an empty **private** repo named kinetic on GitHub and:

```bash
git commit -m "Kinetic"
git branch -M main
git remote add origin https://github.com/<your-account>/kinetic.git
git push -u origin main
```

## 2. Create the service on Render

1. Open https://dashboard.render.com and choose **New**, then **Blueprint**.
2. Connect GitHub and pick the private kinetic repo. Render reads `render.yaml`.
3. Fill in the secret values it asks for:
   - `POSE_API_KEY`: the FencingAI key (the same one in the starter folder's .env).
   - `PUBLIC_ORIGIN`: leave empty for now.
   - `LLM_API_KEY` and `LLM_MODEL`: leave empty unless you want an online language model.
4. Apply the Blueprint and wait for the deploy. Render gives an address like `https://kinetic.onrender.com`.

## 3. Set the public address

1. In the service's **Environment** tab, set `PUBLIC_ORIGIN` to the Render address, for example `https://kinetic.onrender.com`.
2. Save. Render redeploys.

There is no Google sign-in, so nothing needs to be added in Google Cloud Console.

## 4. Check it

- `https://kinetic.onrender.com/api/health` answers with `"ok": true`.
- The page opens, and on a first visit the tutorial appears.
- Upload a short clip and check the report.

## Settings

| Name | Purpose |
|---|---|
| `ENV=production` | Public mode: secure cookies, HSTS, no "only this computer" check |
| `DATA_DIR`, `UPLOADS_DIR` | Database and uploads on the persistent disk at /var/data |
| `COOKIE_SECURE` | Secure flag on cookies |
| `PUBLIC_ORIGIN`, `ALLOWED_ORIGINS` | Addresses allowed to call the API from a browser |
| `ALLOWED_HOSTS` | Host names answered (`*` on Render) |
| `POSE_API_KEY` | FencingAI key |
| `ANALYZE_PER_HOUR_PER_SESSION` (8), `ANALYZE_PER_DAY_PER_SESSION` (15) | Analyses per browser |
| `ANALYZE_PER_HOUR_PER_IP` (15), `ANALYZE_PER_DAY_PER_IP` (30) | Analyses per IP address |
| `MAX_ACTIVE_JOBS_PER_SESSION` (1), `MAX_ACTIVE_JOBS_PER_IP` (2) | Analyses running at once |
| `GLOBAL_ANALYSES_PER_DAY` (200) | Analyses per day for the whole site, to bound FencingAI token use |
| `YOUTUBE_PER_HOUR_PER_SESSION` (60), `YOUTUBE_PER_HOUR_PER_IP` (120) | YouTube searches |

Local use is unchanged: double-click `start.command`.
