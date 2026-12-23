# Contributing

Thanks for your interest in TrailBlaze AI. Issues and pull requests are welcome.

## Getting set up

Follow [docs/setup.md](docs/setup.md) to install the Python and Node dependencies, start the local MongoDB (`docker compose up -d --wait`) and run the app.

## Before you open a pull request

Run the same checks as CI:

```bash
pytest ai/tests data_engineering/tests backend/tests -m "not live"
cd frontend/nextjs-app && npm run lint && npm run build
```

- Backend tests use a throwaway database (`trailblaze_test` by default). They never touch your dev database or Atlas.
- Tests marked `live` call real external services and are skipped in CI.

## Guidelines

- Keep each pull request focused on one change, and include tests for behavior changes.
- Never commit secrets. Configuration goes in the git-ignored root `.env` (see [docs/setup.md](docs/setup.md#3-environment-variables)).
- Use [Conventional Commit](https://www.conventionalcommits.org/) prefixes in commit messages (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- Data from COTREX, USFS, OpenStreetMap and NPS keeps its original license and attribution (see the README).

## Reporting bugs

Open a GitHub issue. Say what you did, what you expected, and what happened, and include the browser and screen size for UI problems.
