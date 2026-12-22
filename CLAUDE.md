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

## Manager protocol

- Loop per task: explorer (if facts are missing) → implementer → verifier →
  manager reviews the diff → commit. Max 2 FIX rounds, then stop.
- Explorers may run in parallel; implementers never. Don't run an
  implementer while a verifier is running.
- Continue to the next task without asking. Stop only for: 2 failures of the
  same thing, 2 FIX rounds, an action not pre-approved in the current prompt,
  or end of stage.
- Checkpoint: after every commit, update the "Progress" section of
  `context-summary.md` (task done, commit hash, next task) so a new session
  can resume with "resume from the checkpoint".
- End of stage: write `docs/progress/<stage>.md` (what changed, commits,
  verifier tables, open issues), update `docs/CHANGELOG-cleanup.md`, then
  report to the owner.
