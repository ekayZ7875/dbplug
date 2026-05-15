# Contributing

Thanks for contributing to dbplug.

## Quick start

1. Fork and clone the repo.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run tests:
   ```bash
   npm test
   ```

## Repository conventions

- Keep runtime artifacts out of PRs. These are generated and ignored by default:
  - db/data-migrations/
  - db/introspection/
  - docs/db-introspection/
  - db/migrations/.migration-state.json
- Do not commit local configuration or secrets:
  - .env, .env.local, .env.staging.local, .env.production.local
  - db/dbplug.config.json
- Example schemas and migrations live in:
  - db/schemas/
  - db/migrations/
  Update or replace them if needed for docs or tests.

## Pull request checklist

- Tests pass locally.
- Changes include a clear description and rationale.
- User-facing changes include README or docs updates when applicable.

## Need help?

Open a GitHub issue or start a discussion with a minimal reproduction.
