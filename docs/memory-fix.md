# Work order: fix Climbing Notebook's memory use

Written 2026-12-12 from a read-only inspection of production and a read of this repo. Nothing has been changed yet.

## Status — agents start here

Do the **first unchecked phase** below, then stop for review. In each session:
1. Work on a branch named `memory-fix` (create it from `master` if it doesn't exist; otherwise continue on it).
2. Commit locally. **Never push, merge to `master` or tag:** that deploys (see below).
3. Don't change anything on the server. Read-only inspection is fine.
4. Tick the phase's box here, add a dated line to the Log at the end with what you did, the measured numbers and anything left open, and commit.

- [ ] **Phase 1, in-repo fixes:** tasks 1, 2, 3, 4 and 6 below, one commit each. Run the unit tests and the build after each.
- [ ] **Phase 2, measure:** task 5. Before/after numbers go into the Log.
- [ ] **Phase 3, rollout:** task 7. **Owner-driven:** the agent only prepares the PR description and the monitoring commands, then waits for the owner to merge and tag.

### Local setup for this work
- Dev environment docs: the project wiki (linked in `README.md`).
- Postgres: run a throwaway local one, then apply the schema:
  ```bash
  docker run -d --name cn-memtest-db -e POSTGRES_PASSWORD=dev -p 55432:5432 postgres:15
  # DATABASE_URL=postgresql://postgres:dev@localhost:55432/postgres
  npx prisma migrate deploy   # or: npx prisma db push
  ```
  Remove the container when done. Don't use or modify the production database.
- **`.env` contains AWS credentials that may be production keys.**
  - Never print them.
  - During load tests, don't exercise upload or delete actions against the real bucket (`cn-uploads-prod`). Read paths that only presign URLs are OK.
  - Test sharp/upload behavior with a local script that calls sharp directly on sample images.
- Tests: `npm run test:unit` (vitest). Playwright tests live in `itests/` (`npx playwright test`, after `npx playwright install`).

**Context:** Climbing Notebook shares the `us-west-1` server (1.9 GB RAM, no swap) with other services. The box is at ~96% memory use, mostly because of this app. The cross-repo strategy for running services on that box is in the ops repo, at `ops/docs/agentic-service-management.md`.

## ⚠️ Deploys are automatic
`.github/workflows/buildAndDeploy.yml`:
- **any push to `master` builds and deploys staging**
- **a `vX.Y.Z` tag deploys prod**

Work on a branch. Don't push to `master` or create tags without the owner's explicit go-ahead.

## Measurements (2026-12-12)

Measured from the host on the Node process itself:

| | Up for | Memory now (all anonymous: heap + native) | Peak | Node heap limit | Container limit |
|---|---|---|---|---|---|
| prod (`cn-prod-web-1`, sha-b39be48) | 161 days, **2 automatic restarts** | **906 MB** | 975 MB | 983 MB | none |
| staging (`cn-staging-web-1`, sha-bc576a6, ~no traffic) | 779 days | 352 MB | 400 MB | 983 MB | none |

- The kernel logged no out-of-memory kills, so the restarts fit Node hitting its heap limit and crashing.
- A SvelteKit + Prisma app normally runs at 150–250 MB.

## Findings, most impactful first

1. **No caps.**
   - Node 18 on a 2 GB host allows a ~1 GB heap and only collects garbage hard near that ceiling.
   - The container has no `mem_limit` (`docker-compose.yml.template`).
   - So whatever grows, grows until it threatens the whole box.
2. **Prod runs a development-mode build.** `package.json` has `"build": "vite build --mode development"`.
   - That likely ships Svelte's development runtime (extra checks and bookkeeping) and unminified code.
   - Find out why `--mode development` was used; possibly for env variables or source maps. Then build prod in production mode.
3. **Unbounded caches in `src/lib/server/aws/s3.ts`** (lines 14–15):
   - `s3ObjectUrlCache` and `s3ObjectMetadataCache` never evict. Expired entries are only replaced when the same key is requested again.
   - The metadata cache stores the **entire** `HeadObject` response (`$metadata`, headers, …) per key, not just `Metadata`.
   - **Correctness bug:** `getMetadata` returns `result.Metadata` on the first call but the whole cached `result` on later calls (line 70), so callers get a different shape after the first request.
4. **sharp on glibc** (`node:18` Debian image), used for uploads in `src/routes/profile/+page.server.ts:97` and `src/routes/project/[id]/+page.server.ts:93`.
   - libvips keeps a cache of up to ~50 MB.
   - On glibc, sharp is known to cause steady native memory growth from fragmentation.
5. **Node 18 is past end-of-life** (April 2025).
6. **Node isn't PID 1.** The entrypoint is `sh -c '…; node build'`.
   - `docker stop` sends SIGTERM to `sh`, which doesn't forward it, so every deploy waits 10 s and then kills Node.
   - Not a memory issue, but cheap to fix along the way (`exec node build`).

**Ruled out:**
- Prisma uses one shared client (`src/lib/server/prisma.ts`).
- Lucia stores sessions through the Prisma adapter, not in memory.
- There are no `setInterval`s or process listeners in `src/`.

## Tasks

Each task is a separate commit or PR on a branch, so they can be measured independently.

### 1. Cap memory (`docker-compose.yml.template`)
- Add `mem_limit: 512m` to the service.
  - Optionally parameterize it per environment, e.g. `{{ .memLimit }}`: prod `512m`, staging `256m`.
  - Update both render steps in the workflow.
- In the entrypoint, start Node with `exec node --max-old-space-size=256 build`. Pick the size after measuring in task 5; it must stay well under `mem_limit`.
- Add log rotation:
  ```yaml
  logging: { driver: json-file, options: { max-size: "10m", max-file: "3" } }
  ```
- **Acceptance:** the rendered compose files for staging and prod both have the limit, the heap flag and log rotation.

### 2. Production-mode build
- Make `npm run build` produce a production build (`vite build`).
- If something depended on development mode (env vars, source maps), handle it explicitly: e.g. `.env.production`, or `build.sourcemap` in `vite.config.ts`.
- **Acceptance:**
  - the build output has no Svelte dev-mode code (no `svelte/internal` dev warnings, minified output)
  - the app works with `npm run preview`
  - Playwright tests (`itests/`) pass

### 3. Bound the S3 caches (`src/lib/server/aws/s3.ts`)
- Store only `result.Metadata` in the metadata cache. Always return `Metadata` (this fixes the shape bug).
- Replace both plain objects with bounded caches that expire entries. Either:
  - a small LRU (e.g. the `lru-cache` package, `max: 1000`, `ttl` ≈ the presigned expiry minus a margin), or
  - a `Map` with size eviction and an expiry check that deletes on read.
- Keep the presigned URL cache TTL shorter than the URL's real expiry (43200 s), so a cached URL never expires in a user's browser.
- **Acceptance:** unit tests (vitest) for the cache-hit shape, expiry and the size cap.

### 4. Tame sharp, and upgrade Node
- At module load, in a shared `src/lib/server/sharp.ts` that both routes import:
  ```ts
  sharp.cache(false); // or a small limit: sharp.cache({ memory: 20 })
  sharp.concurrency(1);
  ```
- Upgrade the Dockerfile to `node:22-bookworm-slim` for both stages.
- Optionally preload jemalloc to curb fragmentation:
  ```Dockerfile
  RUN apt-get update && apt-get install -y --no-install-recommends libjemalloc2 && rm -rf /var/lib/apt/lists/*
  ENV LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libjemalloc.so.2
  ```
  Alpine (musl) is the alternative, but then Prisma needs `binaryTargets` including `linux-musl-openssl-3.0.x`, and sharp needs its musl build. The jemalloc route is less risky.
- **Acceptance:** the image builds, uploads work (profile avatar, project images), and the Playwright tests pass.

### 5. Measure before and after (locally; no server involved)
1. Run the app locally against a local Postgres, with the same build as prod, before and after the changes:
   ```bash
   npm run build
   node --inspect --max-old-space-size=256 build
   ```
2. Drive load at the heavy pages with `npx autocannon -c 10 -d 120 http://localhost:3000/<page>`. Include pages that call `getSignedUrlPromises` / `getSignedUrlsAndMetadata`, plus a few uploads.
3. Record RSS (`ps -o rss`) and heap used over time. Take heap snapshots (Chrome DevTools → `chrome://inspect`) at the start and end, and compare by retained size to find anything still growing.
4. **Acceptance:**
   - memory flattens under sustained load instead of climbing
   - the steady state is comfortably under the chosen `mem_limit`
   - record the numbers in the PR description

### 6. Stop deleting other services' things (`.github/workflows/buildAndDeploy.yml`)
- Remove `docker container prune -f` and `docker image prune -f -a` from both deploy jobs. They delete *any* stopped container or unused image on the shared box.
- Replace them with cleanup scoped to this app's images only, keeping the newest 3:
  ```bash
  docker image ls public.ecr.aws/z5p3p3j8/climbing-notebook --format '{{.ID}} {{.CreatedAt}}' \
    | sort -k2 -r | tail -n +4 | awk '{print $1}' | xargs -r docker rmi || true
  ```
  `docker rmi` refuses images that are in use, so the running one is safe.
- **Acceptance:** no global prune remains in the workflow.

### 7. Rollout (owner approval required at each step)
1. Merge to `master` → staging deploys automatically.
2. Watch staging for a few days with read-only commands. Either:
   - `ssh zac@us-west-1 'docker stats --no-stream cn-staging-web-1'`, or
   - `docker --context us-west-1 stats --no-stream`, after `docker context create us-west-1 --docker host=ssh://zac@us-west-1`
3. Tag a release → prod deploys. Watch prod memory and restart count:
   ```bash
   docker inspect -f '{{.RestartCount}}' cn-prod-web-1
   ```

## Later, not part of this fix
- **Separate staging AWS credentials.** Staging currently mounts `cn_prod_aws_*`. The ops repo will add `cn_staging_aws_*` secrets first; then switch the staging render to use them.
- **Move the deploy onto the shared app contract** (see `ops/docs/agentic-service-management.md`):
  - `deploy/compose.yml` with project `cn-prod` / `cn-staging`
  - deploy over a Docker context instead of writing files into `/home/decker/docker_compose/`
  - per-environment secrets
  - a health check with rollback

## Log
- 2026-12-12: work order written from a read-only inspection (measurements above). No code changes yet.
