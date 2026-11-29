# Vercel 500 FUNCTION_INVOCATION_FAILED — Investigation Report

**Project:** `order-uk-restaurant` — `server/server.js`  
**Status:** Read-only investigation complete  
**Date:** 2025

---

## Executive Summary

There are **four distinct bugs** that all individually cause `500 FUNCTION_INVOCATION_FAILED` on Vercel. They must all be fixed together — fixing only one still leaves the function crashing.

| # | Severity | Root Cause |
|---|----------|-----------|
| 1 | **CRASH** | `fs.mkdirSync(UPLOAD_DIR)` runs at module-import time (`mediaController.js` line 44), trying to create `uploads/` on Vercel's read-only filesystem — this is the **primary ENOENT** |
| 2 | **CRASH** | `throw new Error('JWT_SECRET is not set')` at top-level in `server.js` (line 38) — fires before any request arrives if `JWT_SECRET` env var is not set in Vercel dashboard |
| 3 | **BROKEN** | `vercel.json` is essentially empty (`{ "$schema": "..." }`) — no `routes` block, no entry-point configuration, so Vercel doesn't know how to route requests to the Express handler |
| 4 | **BROKEN** | `express.static()` and `res.sendFile()` referencing `../public/` will not work on Vercel — Vercel explicitly documents that `express.static()` is ignored; static assets must live in `public/` at the repo root served by Vercel's CDN |

The `[tls-profile] applied 'aws' -> /var/runtime/tls-profiles/commercial-2025.conf` message in the logs is **informational** — it is the AWS Lambda runtime applying its TLS profile before Node.js runs. It is not an error. The actual crash happens a few milliseconds later when the application module initialises.

---

## Finding 1 — Primary ENOENT: `fs.mkdirSync` at import time

### What was found

**File:** `server/controllers/mediaController.js`, **line 44**

```js
export const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads');   // line 25
// ...
fs.mkdirSync(UPLOAD_DIR, { recursive: true });                        // line 44
```

This `fs.mkdirSync` runs **unconditionally at module load time** (top-level module code, not inside any function). When Node.js imports `mediaController.js`, it immediately tries to create a directory called `uploads/` relative to `process.cwd()`.

On Vercel, the Lambda filesystem is read-only. The working directory is `/var/task`. Writing to `/var/task/uploads` is forbidden — the call throws `ENOENT` or `EROFS`, which crashes the entire serverless function during cold-start, before any request handler runs.

### Import chain that triggers this

`server/server.js` line 25:
```js
import { UPLOAD_DIR } from './controllers/mediaController.js';
```

This is a **static ESM import** at the top of `server.js`. ESM static imports are hoisted and evaluated before any other code in the module. So this crash happens before `app` is even created, and definitely before any request is handled.

`adminRoutes.js` line 22 also independently imports `mediaController.js`:
```js
import { uploadMedia, listMedia, updateMedia, deleteMedia } from '../controllers/mediaController.js';
```

Both import paths trigger the same crash.

### Fix needed

Move `fs.mkdirSync(UPLOAD_DIR, { recursive: true })` inside the `uploadMedia` handler (or inside a lazy-init guard function called only when an upload is attempted), so it only runs at request time — and even then, guard it with a check for `process.env.UPLOAD_STORAGE !== 'local'` or similar. For Vercel specifically, the `multer.diskStorage` engine must not be used at all — Vercel's filesystem is read-only. The correct approach for Vercel is to use `multer.memoryStorage()` and pipe the buffer to a cloud store (e.g., S3, Cloudinary, Vercel Blob).

For the immediate crash fix without full S3 integration: at minimum, wrap the `mkdirSync` in a `try/catch` and skip it on read-only environments, and ensure it doesn't execute at import time.

---

## Finding 2 — Cold-start crash: `throw` on missing `JWT_SECRET`

### What was found

**File:** `server/server.js`, **lines 35–39**

```js
if (!process.env.JWT_SECRET) {
  console.error('[server] JWT_SECRET is not set — copy .env.example to .env and fill it in');
  throw new Error('JWT_SECRET is not set');   // ← top-level throw
}
```

This `throw` is at the **top level of `server.js`** (not inside a function). If `JWT_SECRET` is not set as a Vercel environment variable, the module evaluation crashes with an uncaught exception — the serverless function fails to initialise and every request returns 500.

Locally, `import 'dotenv/config'` (line 8) loads `server/.env` which has `JWT_SECRET` set, so it never fires locally. On Vercel, `.env` files are not deployed (they are gitignored) and env vars must be configured in the Vercel project settings.

### Fix needed

This check is intentionally defensive and should stay — but it means `JWT_SECRET` **must** be set in the Vercel dashboard under Project → Settings → Environment Variables before the deployment can function. No code change needed; just ensure the variable is present. See required env vars list at the end of this report.

---

## Finding 3 — `vercel.json` missing routing configuration

### What was found

**File:** `vercel.json` (repo root)

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json"
}
```

This file contains only a schema reference — no `builds`, no `routes`, no `functions` configuration. With a completely bare `vercel.json`, Vercel uses auto-detection.

Vercel's auto-detection for Express looks for `server.js` at the **repo root**, or at `src/server.js`. The Express entry point is at `server/server.js` (inside a subdirectory), which is not one of the auto-detected locations. Vercel will either:
- Detect nothing and serve static files only (the front-end HTML)
- Create a function at `server/server.js` but not route API traffic to it

Additionally, there is no `rootDirectory` specified, so Vercel operates on the entire repo root, not the `server/` subdirectory. The `server/package.json` has `"type": "module"`, but it's the `package.json` in the root that matters for the deployment context — and the root `package.json` has no `"type": "module"`.

### Fix needed

`vercel.json` needs to either:

**Option A** — Add explicit routing to point all requests to the Express function:
```json
{
  "version": 2,
  "builds": [
    { "src": "server/server.js", "use": "@vercel/node" }
  ],
  "routes": [
    { "src": "/(.*)", "dest": "server/server.js" }
  ]
}
```

**Option B** — Set `rootDirectory` to `server` in the Vercel project settings (dashboard), so Vercel looks for the entry point inside `server/` and finds `server.js` by auto-detection.

Option A (explicit `vercel.json`) is safer and self-documenting.

---

## Finding 4 — `express.static()` and `res.sendFile()` don't work on Vercel

### What was found

**File:** `server/server.js`, **lines 129–155**

```js
// line 129
app.use(express.static(path.join(__dirname, '../public'), { index: 'index.html' }));

// line 133
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});
// line 136
app.get('/admin', (_req, res) => {
  res.sendFile(path.join(__dirname, '../public/admin.html'));
});

// line 149-155
app.use('/uploads', express.static(UPLOAD_DIR, { ... }));
```

Vercel's official documentation explicitly states:

> **`express.static()` will be ignored and will not serve static assets.** To serve static assets, place them in the `public/**` directory. They will be served as a part of our CDN.

The `express.static(path.join(__dirname, '../public'))` call references `../public` relative to `__dirname` (which is `server/`). On Vercel this resolves to `/var/task/public`. This:
1. `express.static` is silently ignored by Vercel, so the CDN never serves these files
2. `res.sendFile` *would* work if the file exists on disk, but the path resolution is correct (`../public` from `server/` gives the repo root `public/`), and those HTML files **do exist** in the repo (confirmed: `public/index.html` and `public/admin.html` are present). So `GET /` and `GET /admin` will return 200 locally — but on Vercel, `express.static()` for the `/uploads` route will also silently not work.

The **net effect**: On Vercel, `GET /` goes through the Express handler → hits `res.sendFile(path.join(__dirname, '../public/index.html'))` → Vercel's `/var/task` does include the repo root, so this path may actually resolve. This is not the primary crash cause, but the uploaded-media CDN endpoint at `/uploads` will silently serve nothing.

The more serious issue: since `vercel.json` has no routing, the `GET /` request may never reach the Express function at all.

### Fix needed

- For the storefront pages (`/` and `/admin`): since `public/index.html` and `public/admin.html` exist at the repo root, Vercel's CDN will automatically serve them when the project root directory is correct. The `express.static` and `res.sendFile` calls for the front-end should be **removed** from `server.js` for the Vercel deployment — the Express function should only handle `/api/*` routes.
- For uploaded media at `/uploads`: disk-based uploads don't work on Vercel at all. This endpoint should not exist in the serverless function; file storage needs to migrate to a cloud provider (Vercel Blob, S3, Cloudinary, etc.).

---

## Finding 5 — `import 'dotenv/config'` resolves relative to `process.cwd()`

### What was found

**File:** `server/server.js`, **line 8**

```js
import 'dotenv/config';
```

`dotenv/config` looks for `.env` relative to `process.cwd()`, not relative to `__dirname`. When Vercel runs the function, `process.cwd()` is `/var/task` (the repo root), not `server/`. The `.env` file is at `server/.env`.

This means `dotenv/config` **will not find** `server/.env` on Vercel, and env vars will not be populated from file — which is fine and expected (Vercel env vars are injected by the platform), but it's worth noting that any local `.env` file reliance must be replaced by Vercel environment variable configuration.

### Fix needed

No code change needed. All required env vars must be explicitly set in the Vercel dashboard. The `dotenv/config` import is harmless when the file doesn't exist — dotenv silently skips it.

---

## Finding 6 — `process.exit(1)` in `start()` function

### What was found

**File:** `server/server.js`, **line 174**

```js
export const start = async () => {
  try {
    await connectDB();
  } catch (err) {
    console.error('[server] failed to start: database unreachable');
    process.exit(1);  // ← kills the process
  }
  // ...
};
```

The `start()` function is only called when `isDirectRun` is true (line 207: `if (isDirectRun) start()`). On Vercel, `isDirectRun` is `false` (Vercel imports `server.js` as a module, not as the main script), so `start()` is never called, and `process.exit(1)` here is not a problem in production.

**However**, the lazy `ensureDbConnected()` middleware on `app.use('/api', ...)` calls `connectDB()` on every request. If `MONGO_URI` is not set or the Atlas cluster is unreachable, `connectDB()` will throw after up to 5 retry attempts (each waiting 3s, 6s, 9s, 12s, 15s = up to ~45s total). On Vercel, the function timeout is 10s (hobby) or 60s (pro). This would cause the function to time out, not `process.exit`.

### Fix needed

No code change needed for the exit path, since `start()` doesn't run on Vercel. But `MONGO_URI` must be set in Vercel env vars, and the `connectDB` retry loop's total wait time (45s) exceeds Vercel's default 10s function timeout — consider reducing `RETRY_ATTEMPTS` from 5 to 2 for serverless environments, or reducing `RETRY_DELAY_MS`.

---

## Summary: All Required Fixes

### Priority 1 — Fixes required before any request succeeds

**Fix A: Remove `fs.mkdirSync` from module-top-level in `mediaController.js`**
- File: `server/controllers/mediaController.js`, line 44
- Remove or guard `fs.mkdirSync(UPLOAD_DIR, { recursive: true })` so it does not execute at import time
- For Vercel: replace `multer.diskStorage` with `multer.memoryStorage()` (and wire up cloud storage), or gate the entire upload feature behind an environment check

**Fix B: Configure `vercel.json` with proper build and routing**
- File: `vercel.json` (repo root)
- Add `builds` and `routes` entries to point requests at `server/server.js`

**Fix C: Set `JWT_SECRET` environment variable in Vercel dashboard**
- Not a code fix — an ops requirement
- Without this, the function throws at cold-start on every request

### Priority 2 — Fixes required for correct behaviour

**Fix D: Remove `express.static` and `res.sendFile` for front-end pages from `server.js`**
- File: `server/server.js`, lines 129–138
- Let Vercel's CDN serve `public/index.html` and `public/admin.html` directly
- The Express function should only serve `/api/*` routes on Vercel

**Fix E: Remove or redirect `/uploads` static serving**
- File: `server/server.js`, lines 149–158
- Disk-based file serving doesn't work on Vercel; this endpoint silently returns nothing

---

## Required Vercel Environment Variables

Set all of the following in the Vercel project dashboard (Settings → Environment Variables):

| Variable | Required | Notes |
|---|---|---|
| `JWT_SECRET` | **YES — CRASH if missing** | Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `MONGO_URI` | **YES — 503 on every API call if missing** | MongoDB Atlas connection string: `mongodb+srv://user:pass@cluster.mongodb.net/orderuk?retryWrites=true&w=majority` |
| `NODE_ENV` | Yes | Set to `production` |
| `CLIENT_URL` | Yes | The Vercel deployment URL, e.g. `https://order-uk-restaurant.vercel.app` — used for CORS allow-list |
| `JWT_EXPIRES_IN` | No | Defaults to `7d` |
| `BCRYPT_SALT_ROUNDS` | No | Defaults to `10` |
| `PORT` | No | Vercel ignores this — it injects its own port |

---

## Steps to Commit, Deploy, and Verify

After applying all code fixes:

```bash
# 1. Stage only the changed files
git add vercel.json server/server.js server/controllers/mediaController.js

# 2. Commit
git commit -m "fix: resolve Vercel cold-start crashes (ENOENT, JWT_SECRET, routing)"

# 3. Push (creates PR or pushes to current branch)
git push

# 4. In Vercel dashboard — set environment variables (JWT_SECRET, MONGO_URI, NODE_ENV, CLIENT_URL)
#    then trigger a redeploy from the dashboard or by pushing again

# 5. Verify
curl -I https://<your-deployment>.vercel.app/
# Expected: HTTP 200 OK

curl https://<your-deployment>.vercel.app/api/health
# Expected: { "success": true, "status": "ok", "database": "connected", ... }
```

---

## File Citation Index

| File | Issue found |
|---|---|
| `server/controllers/mediaController.js:25,44` | `UPLOAD_DIR` path + `fs.mkdirSync` at import time — **primary crash cause** |
| `server/server.js:8` | `import 'dotenv/config'` — won't find `server/.env` on Vercel (harmless, but all vars must be in dashboard) |
| `server/server.js:25` | `import { UPLOAD_DIR } from './controllers/mediaController.js'` — triggers the mkdirSync crash via static import |
| `server/server.js:35-38` | Top-level `throw` on missing `JWT_SECRET` — crash if env var not set |
| `server/server.js:129,133,136` | `express.static` and `res.sendFile` for `../public` — ignored by Vercel CDN |
| `server/server.js:149-158` | `express.static(UPLOAD_DIR)` for `/uploads` — read-only FS, silently broken |
| `server/config/db.js:24,44-50` | `connectDB` retry loop — 45s max wait exceeds default Vercel 10s timeout |
| `vercel.json` | Empty config — Vercel cannot find or route to `server/server.js` |
