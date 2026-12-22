# TrailBlaze AI

RAG trail assistant for Colorado. Four data sources: COTREX, USFS, OSM, NPS.
Stack: FastAPI backend, Next.js frontend, LangGraph pipeline, FAISS index
(OpenAI `text-embedding-3-small`, 1536 dims), MongoDB.

## Read first

- `context-summary.md` (git-ignored): workflow and plan
- `docs/CHANGELOG-cleanup.md`: what changed and why
- `docs/audit-2026-12.md`: known issues, ranked

## Rules for every agent

- Never read, print or edit `.env` values. Never commit secrets.
- No push, merge or history rewrite.
- No gcloud, Atlas, Vercel or other paid actions without the owner's OK.
- Show the file list before deleting anything.
- Mark unverified claims "TODO: verify".
- Stop after 2 failures of the same thing and report.
- Don't download or run binaries.
- Don't work around auto-mode blocks.
- Local MongoDB only (`127.0.0.1:27017`).

## Checks

```bash
docker compose up -d --wait
pytest ai/tests backend/tests data_engineering/tests
cd frontend/nextjs-app && npm run build
```
