# climbing_notebook — notes for Claude

SvelteKit + Prisma app, deployed to the shared `us-west-1` server by `.github/workflows/buildAndDeploy.yml`.

**Deploys are automatic: a push to `master` deploys staging and a `vX.Y.Z` tag deploys prod.** Work on a branch; never push to `master` or tag without the owner's explicit go-ahead.

**Current work: `docs/memory-fix.md`.** Start at its "Status — agents start here" section. Prod uses ~900 MB on a 1.9 GB shared server; that file has the measurements, findings and ordered tasks with acceptance criteria.

The server is shared with other services. How services share it, and the rules agents follow, are in the ops repo (`../ops/docs/agentic-service-management.md`). In short:

- read-only server inspection is fine
- ask before anything that writes to the server
- never run global `docker * prune`
- never print secrets
