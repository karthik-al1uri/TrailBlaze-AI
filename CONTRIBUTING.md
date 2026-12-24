# Contributing

Thanks for your interest in TrailBlaze AI. Issues and pull requests are welcome.

## Getting set up

Follow [docs/setup.md](docs/setup.md) to install the Python and Node dependencies, start the local MongoDB (`docker compose up -d --wait`) and run the app.

## Before you open a pull request

Run the same checks as CI:

```bash
docker compose up -d --wait
pytest ai/tests data_engineering/tests backend/tests -m "not live"
cd frontend/nextjs-app && npm run lint && npm run build
# end to end: needs the backend on :8000 and the e2e build (`npm run build:e2e`, then `npm run start`) on :3000
npm run build:e2e && npm run start   # in its own terminal
npm run e2e
```

- `npm run e2e` runs the Playwright suite in your installed Google Chrome (never run `playwright install`). It needs the backend and the e2e build (`npm run build:e2e`, which adds a test-only sign-in hook that normal and Vercel builds never contain) running; see [End-to-end tests](docs/setup.md#end-to-end-tests) in the setup guide. CI runs the `@ci` subset (`npm run e2e:ci`) against a seeded database, so a pull request that changes the UI should pass `npm run e2e:ci` locally first.
- CI also fails the build if `src` contains an arbitrary `z-[...]` or `text-[...]` value: use the tokens in `globals.css`.

- Backend tests use a throwaway database (`trailblaze_test` by default). They never touch your dev database or Atlas.
- Tests marked `live` call real external services and are skipped in CI.

## Guidelines

- Keep each pull request focused on one change, and include tests for behavior changes.
- Never commit secrets. Configuration goes in the git-ignored root `.env` (see [docs/setup.md](docs/setup.md#3-environment-variables)).
- Use [Conventional Commit](https://www.conventionalcommits.org/) prefixes in commit messages (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- Data from COTREX, USFS, OpenStreetMap and NPS keeps its original license and attribution (see the README).

## Reporting bugs

Open a GitHub issue. Say what you did, what you expected, and what happened, and include the browser and screen size for UI problems.
