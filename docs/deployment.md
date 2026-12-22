# TrailBlaze AI: Deployment

**State on 2026-12-21:** the frontend is hosted on Vercel. The backend has **no deploy pipeline**: the AWS ECS Fargate setup (`.github/workflows/deploy-ecs.yml`, `infra/aws/`) was removed from the repository in December 2026, and a Google Cloud Run setup is being prepared (Step 5 of the cleanup; this file will then hold the exact steps). The AWS resources themselves (ECS service, ECR repository, IAM roles) and the `AWS_*` GitHub secrets were not changed by the repository cleanup; shutting them down is a manual step (TODO: verify their state).

The removed ECS files are in git history: `git show 26a7b29^:.github/workflows/deploy-ecs.yml`, `git show 26a7b29^:infra/aws/taskdef-trailblaze.json`.

**Live site (checked 2026-12-19):** `https://trail-blaze-ai.vercel.app/` returns 200, but `/api/trails/featured` returns 502, because the backend behind the Vercel rewrite is not responding.

## Backend container

`Dockerfile` builds a `python:3.11-slim` image that installs `requirements-deploy.txt`, copies `backend/` and `ai/` (including the FAISS index in `ai/index/`) and runs `uvicorn backend.app.main:app` on port 8000. Cloud Run changes (listening on `$PORT`, a non-root user, a health check) are planned for Step 5.

### Local container check (2026-12-22)

`docker build -t trailblaze-backend:local .` took about 29 s (warm base image). Image: 777 MB on disk, 176 MB content size. Run on the compose network (`--network trailblaze_default`, `MONGO_URI=mongodb://mongo:27017`, `PORT=8080`): `/health` returned 200 about 1.6 s after `docker run` with `{"mongo":"ok","index":{"loaded":true,"vectors":5714},"graph":true}`. `POST /api/chat` "trails near Leadville" returned 200 in about 8 s. The process runs as `appuser` (uid 10001). `/health` returns 503 with status `degraded` when MongoDB is unreachable or the index is not loaded.

## Frontend on Vercel

The Next.js app in `frontend/nextjs-app/` is hosted on Vercel at https://trail-blaze-ai.vercel.app. There is no Vercel configuration file in the repository; the project settings live in Vercel (TODO: verify the root directory, build settings and whether pushes to `main` deploy automatically).

The one setting the code needs is `NEXT_PUBLIC_API_BASE_URL`, the public URL of the backend. `next.config.ts` uses it to rewrite `/api/*` to `${NEXT_PUBLIC_API_BASE_URL}/api/*`; the browser code in `src/lib/api.ts` always calls relative `/api/...` paths, so every backend request goes through this rewrite. If the variable is unset, the rewrite falls back to `http://localhost:8000`, which cannot work on Vercel.

`CORS_ORIGINS` matters only for direct browser calls to the backend. The deployed frontend calls the backend through the Vercel rewrite (server-side), so CORS does not apply to those requests.

All variables are listed in [setup.md](setup.md#3-environment-variables).
