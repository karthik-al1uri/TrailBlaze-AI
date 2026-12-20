# TrailBlaze AI: Deployment

The backend runs as a Docker container on AWS ECS Fargate, deployed by GitHub Actions. The frontend is hosted on Vercel. Everything below is read from files in this repository unless marked **TODO: verify**.

**Status (checked 2026-12-19):** `https://trail-blaze-ai.vercel.app/` returns 200, but `https://trail-blaze-ai.vercel.app/api/trails/featured?limit=10` returns 502, so the backend behind the Vercel rewrite is not responding. The cause has not been diagnosed yet.

## Backend container

`Dockerfile`:

```dockerfile
FROM python:3.11-slim
WORKDIR /app
COPY requirements-deploy.txt .
RUN pip install --no-cache-dir -r requirements-deploy.txt
COPY backend/ ./backend/
COPY ai/ ./ai/
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8000"]
```

- The image includes `ai/`, and therefore the committed FAISS index in `ai/index/` (about 36 MB).
- Uvicorn runs a single process (no `--workers` option).
- `.dockerignore` excludes `.git`, virtual environments, `__pycache__`, `*.pyc`, `node_modules`, `frontend`, `data_engineering`, `data-engineering`, `logs`, `.next`, `.env` and `**/.env`, and `.DS_Store`. It does **not** exclude the index files.
- `requirements-deploy.txt` installs `sentence-transformers` (and with it PyTorch) and `rank-bm25`, which the code does not use, so the image is larger than it needs to be.

Build and run locally:

```bash
docker build -t trailblaze-backend .
docker run -p 8000:8000 -e MONGO_URI="..." -e OPENAI_API_KEY="..." trailblaze-backend
```

## CI/CD: `.github/workflows/deploy-ecs.yml`

**Trigger:** push to `main` that changes any of `backend/**`, `Dockerfile`, `infra/aws/taskdef-trailblaze.json` or `.github/workflows/deploy-ecs.yml`. Changes only under `ai/` or `requirements-deploy.txt` do **not** trigger a deploy, although both are part of the image.

**One job, `deploy`** (ubuntu-latest):
1. Check out the code.
2. Configure AWS credentials from the repository secrets `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, region `us-east-2`.
3. Log in to Amazon ECR.
4. Build the image, tag it with the commit SHA, and push it to the ECR repository `trailblaze-backend`.
5. Render `infra/aws/taskdef-trailblaze.json` with the new image for the container `trailblaze-backend`.
6. Deploy the task definition to service `trailblaze-backend-service` in cluster `trailblaze-cluster`, waiting for service stability.

The workflow runs no tests and does not build the frontend. There is no Vercel job: earlier docs mentioned one, along with `VERCEL_TOKEN`, `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` secrets, but the workflow has none of these.

## ECS task definition: `infra/aws/taskdef-trailblaze.json`

| Setting | Value |
|---|---|
| Family | `trailblaze-backend` |
| Launch type | Fargate, `awsvpc` networking, Linux |
| CPU / memory | 512 (0.5 vCPU) / 1024 MB |
| Container | `trailblaze-backend`, port 8000 |
| Environment | `MONGO_DB_NAME=trailblaze` |
| Secrets | `MONGO_URI` from AWS Secrets Manager (`trailblaze/mongo-uri`) |
| Logs | CloudWatch log group `/ecs/trailblaze-backend`, region `us-east-2`, stream prefix `ecs` |
| Execution role | `ecsTaskExecutionRole` |

The task definition sets **no `OPENAI_API_KEY`, `NPS_API_KEY` or `ORS_API_KEY`**. Without `OPENAI_API_KEY`, `initialize_ai()` fails at startup and `/api/chat` returns the canned fallback answer. Whether the deployed service gets these keys some other way is unknown (TODO: verify in the ECS console; because the workflow renders this file on every deploy, settings made only in the console may be overwritten). The task definition also defines no container health check and no auto-scaling.

`infra/aws/ecs-secrets-policy.json` is an IAM policy that allows `secretsmanager:GetSecretValue` and `secretsmanager:DescribeSecret` on `trailblaze/mongo-uri*`. It is presumably attached to the task execution role so ECS can inject `MONGO_URI` (TODO: verify).

No "zero downtime" or rolling-deployment guarantee is claimed: ECS replaces tasks when a new task definition is deployed, but no deployment settings are defined in this repository and none have been tested.

## Frontend on Vercel

The Next.js app in `frontend/nextjs-app/` is hosted on Vercel at https://trail-blaze-ai.vercel.app. There is no Vercel configuration file in the repository; the project settings live in Vercel (TODO: verify the root directory, build settings and whether pushes to `main` deploy automatically).

The one setting the code needs is `NEXT_PUBLIC_API_BASE_URL`, the public URL of the backend. `next.config.ts` uses it to rewrite `/api/*` to `${NEXT_PUBLIC_API_BASE_URL}/api/*`; the browser code in `src/lib/api.ts` always calls relative `/api/...` paths, so every backend request goes through this rewrite. If the variable is unset, the rewrite falls back to `http://localhost:8000`, which cannot work on Vercel.

## Environment variables by environment

| Variable | Local (root `.env`) | ECS (task definition) | Vercel |
|---|---|---|---|
| `MONGO_URI` | required | Secrets Manager | n/a |
| `MONGO_DB_NAME` | optional | `trailblaze` | n/a |
| `OPENAI_API_KEY` | required for AI | **not set** (TODO: verify) | n/a |
| `NPS_API_KEY`, `ORS_API_KEY` | optional | not set | n/a |
| `CORS_ORIGINS` | optional | not set (default `http://localhost:3000`) | n/a |
| `NEXT_PUBLIC_API_BASE_URL` | optional | n/a | required (TODO: verify current value) |
| `NEXT_PUBLIC_MAPBOX_TOKEN` | optional | n/a | optional |

`CORS_ORIGINS` matters only for direct browser calls to the backend. The deployed frontend calls the backend through the Vercel rewrite (server-side), so CORS does not apply to those requests.

## Diagnosing the 502 (not yet done)

Planned read-only checks, to be run only with the owner's approval:
1. Find the backend URL that Vercel's `NEXT_PUBLIC_API_BASE_URL` points to and request its `/health` directly.
2. `aws ecs describe-services --cluster trailblaze-cluster --services trailblaze-backend-service --region us-east-2`: compare `desiredCount` and `runningCount`, and read recent events.
3. Read the `/ecs/trailblaze-backend` CloudWatch logs. Startup fails if MongoDB is unreachable.
4. Check whether the MongoDB Atlas cluster is paused.

## Original deployment plan

The Spring 2026 plan targeted AWS EC2 or Elastic Beanstalk with GitHub Actions building both frontend and backend images (see [architecture.md](architecture.md#project-background-spring-2026-plan)). The built system uses ECS Fargate for the backend only and Vercel for the frontend.
