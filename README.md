# Order.uk

**A full-stack food delivery platform — built the way it should have been built from the start.**

Order.uk started life as a static prototype that kept its entire world in the
browser's LocalStorage: products, accounts, orders, prices. It worked on one
machine and could never work anywhere else. This repository is the result of
taking that prototype seriously and rebuilding its data layer into a real
Express + MongoDB API — without throwing away the interface, and without a
single line of framework or build step.

<div align="center">

| | |
|---|---|
| **Stack** | Vanilla JS · Express 4 · MongoDB 8 · Tailwind CSS · JWT + bcrypt |
| **Build step** | None. No bundler, no framework, no transpiler. |
| **API surface** | 6 route groups, ~44 endpoints |
| **Tests** | **151 checks green** — real HTTP, real MongoDB, real DOM |
| **Lines of code** | ~4,000 front end · ~6,500 API · ~2,200 tests |

</div>

---

## Table of contents

- [Why this project exists](#why-this-project-exists)
- [The engineering that matters](#the-engineering-that-matters)
  - [1. Zero-trust pricing](#1-zero-trust-pricing)
  - [2. PII leakage prevention](#2-pii-leakage-prevention)
  - [3. Rate limiting with intent](#3-rate-limiting-with-intent)
  - [4. Offline-first fallbacks](#4-offline-first-fallbacks)
  - [5. Migrating LocalStorage to a real API](#5-migrating-localstorage-to-a-real-api)
  - [6. Tests that cannot lie](#6-tests-that-cannot-lie)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Running it locally](#running-it-locally)
- [Running the tests](#running-the-tests)
- [Deploying](#deploying)
- [API reference](#api-reference)
- [Environment variables](#environment-variables)
- [Design notes](#design-notes)
- [License](#license)

---

## Why this project exists

Most portfolio projects pick a stack, wire a CRUD API, and call it done. The
interesting engineering is almost never in the CRUD. It is in the decisions you
make when the data stops being trustworthy.

Here are the questions this project was built to answer:

- **What stops a user from choosing their own price?** Nothing did. The first
  promo implementation read `promoDiscount` straight out of the request body.
  [Now it does not](#1-zero-trust-pricing).
- **Your order tracking is public. How do you stop it being a phone-number
  oracle?** [It does not return PII at all](#2-pii-leakage-prevention).
- **What happens when the API is down?** The storefront still sells. See
  [offline-first fallbacks](#4-offline-first-fallbacks).
- **How do you migrate a working LocalStorage app to a real API without
  rewriting the UI?** With a write-through cache and a single seam. See
  [the migration](#5-migrating-localstorage-to-a-real-api).

---

## The engineering that matters

### 1. Zero-trust pricing

**The vulnerability that started this section.** The original quote endpoint
read the discount from the client:

```js
// Before. The client said how much to take off, and the server believed it.
const promoDiscount = promoCode ? Number(req.body.promoDiscount) || 0 : 0;
```

A promo code is a *name*. A discount is a *value*. Conflating them hands the
value to whoever is holding the HTTP connection. `curl` could have bought an
entire restaurant for free.

**The fix.** The discount is now derived on the server from the subtotal the
server itself priced. The client sends a code and nothing else.

```js
// After. The client's number is not read at all.
const promo = resolvePromo(promoCode, { subtotal: draftSubtotal, deliveryType });
const pricing = draft.calculateTotals(restaurant, {
  promoDiscount: promo.valid ? promo.discount : 0,
  freeDeliveryOverride: promo.valid && promo.freeDelivery,
  promo: promo.valid ? promo : null,
});
```

The rules live in one file, `server/utils/promo.js`, and hold every code to the
same contract:

| Code | Value | Rules |
|------|-------|-------|
| `ORDER40` | 40% off | Capped at Rs. 1,500 · minimum Rs. 1,000 |
| `ORDER50` | 50% off | Capped at Rs. 2,500 · minimum Rs. 2,000 |
| `PIZZA20` | 20% off | Void above a Rs. 6,000 basket |
| `FIRST15` | 15% off | — |
| `FLAT150` | Rs. 150 off | Minimum Rs. 800 |
| `FREEDEL` | Waives delivery | Delivery orders only |

**Discount → tax → delivery, in that order.** Tax is recomputed on the
*discounted* subtotal, which is the detail most implementations get wrong:

```
Subtotal            Rs. 3,050
  − Discount (40%)  − Rs. 1,220   ← 40% of the food only
  = Taxable         Rs. 1,830
  + Tax (20%)         Rs.   366   ← 20% of 1,830, not of 3,050
  + Delivery         Rs.   150   ← never taxed, never discounted
  = Total            Rs. 2,346
```

Every percentage discount is additionally clamped to the subtotal, so a code can
never drive the total below zero, and an unknown code at checkout is **rejected
outright** rather than quietly charging full price for an order the customer was
shown discounted.

There is a regression test for each of these. The most important one posts a
fabricated amount and asserts the server ignores it:

```js
await check('a client-supplied promoDiscount is ignored', async () => {
  const res = await request(app).post('/api/orders/quote')
    .send({ ...promoBasket, promoCode: 'ORDER40', promoDiscount: 999999 })
    .expect(200);
  assert.equal(res.body.data.pricing.discount, 1220, 'the requested 999999 was ignored');
  assert.ok(res.body.data.pricing.total > 0, 'the total can never be driven to zero');
});
```

### 2. PII leakage prevention

`GET /api/orders/track/:orderNumber` is **unauthenticated** — a customer
following their food does not have an account, and order numbers are
sequential (`ORD-000123`). That combination is a privacy incident waiting to
happen: anyone could enumerate numbers and harvest addresses and phone numbers.

The endpoint does not redact PII. It never had it. A dedicated public projection
is returned instead, and a test asserts the absence of every known secret by
scanning the raw JSON body rather than trusting the field names:

```js
const body = JSON.stringify(res.body);
for (const secret of [streetAddress, '18 ***', userEmail, userPhone]) {
  assert.ok(!body.includes(secret), `track response leaked "${secret}"`);
}
```

The same discipline runs through the rest of the API: passwords are never
serialised, an unknown email returns the same 401 as a wrong password (no user
enumeration), and staff endpoints are gated on role.

### 3. Rate limiting with intent

Three budgets, not one — because "rate limit everything equally" is not a
security posture, it is a shrug:

| Limiter | Budget | Why |
|---------|--------|-----|
| `authLimiter` | 20 / 15 min | Credential stuffing has a low ceiling and a high cost per guess |
| `promoLimiter` | 30 / min | Promo codes are short and guessable; guessing is the *entire* attack |
| `apiLimiter` | 300 / min | General traffic, including the storefront's own polling |

`promoLimiter` exists because the zero-trust pricing above moved the incentive:
once a code's *value* is server-owned, the remaining attack is enumerating codes
to find the best one, and that endpoint is the one place to spend the budget.

Security headers are applied globally, including removing `X-Powered-By`.

### 4. Offline-first fallbacks

The API is treated as an optimisation, not a dependency. Every network call
resolves to a result object and **never rejects**, so a page always has
something to render.

- **Cart survives corruption.** Malformed or unparseable LocalStorage is
  recovered from rather than throwing, because a user should never be shown a
  blank storefront over a corrupted byte.
- **Catalog is a write-through cache.** `catalog.js` stays synchronous and keeps
  painting instantly; the API overwrites it wholesale in the background. Syncs
  replace server-owned records and never merge prices.
- **Unpublished items are refused honestly.** A product that exists only in the
  browser cannot be priced by the server, so checkout blocks with a real
  message instead of sending an id the server has never heard of and creating a
  Rs. 0 order.
- **A dead API degrades to LocalStorage**, with the customer told their order is
  not yet on the server rather than shown a false confirmation.
- **Cross-tab sync** via the native `storage` event, so two open tabs cannot
  disagree about what is in the basket.

### 5. Migrating LocalStorage to a real API

This is the migration that shaped the architecture. The page code was written
against a synchronous, in-browser data layer. Replacing it wholesale would have
meant rewriting every render function. Instead, one seam was introduced:

- **`api.js`** — the single place that knows the base URL, the JWT, the timeout,
  the cancellation, and what an error looks like. Never throws synchronously.
- **`sync.js`** — the bridge. The API becomes authoritative; `catalog.js` becomes
  a cache the existing synchronous code keeps reading from.
- **Delegated event handlers** — product cards are re-rendered by the API sync,
  so handlers are bound to the container, not to elements that get replaced.

The result: the UI was never rewritten, but no longer decides anything. It
renders what the server says. The base URL resolves through a documented
five-step chain (`window.ORDERUK_API_BASE` → `<meta name="orderuk-api">` →
LocalStorage override → same-origin → `localhost:5000`), which is what makes
the same files deployable to a preview URL and to production with one edit.

### 6. Tests that cannot lie

**151 checks across 3 suites**, and the harness is built to resist the usual
ways a test suite lies to you:

| Suite | Checks | What it exercises |
|-------|--------|-------------------|
| `smoke-test.js` | 41 | Module wiring, models, utilities, money arithmetic |
| `e2e-test.js` | 60 | Real HTTP against a real Express app and a real `mongod` |
| `integration-test.js` | 50 | The real front-end JS in a real DOM, against a live API |

- **A real database.** `mongodb-memory-server` boots an actual MongoDB. No
  mocked repositories, no "the mock returned what I told it to."
- **Real HTTP.** `supertest` goes through Express, CORS, the rate limiters, the
  error handler and the Mongoose schemas.
- **A real DOM.** `jsdom` loads the *actual* `order.html`, `checkout.html`,
  `api.js`, `sync.js` and `script.js`, then asserts on the rendered result.

That last point earned its keep immediately. A test of the promo UI failed on
first run — and the cause was a real bug, not a bad assertion: `script.js` loads
*after* the inline promo script, so the cart-change subscription had silently
attached to nothing and the basket totals would have frozen on first paint. The
wiring was deferred to `DOMContentLoaded`, and a regression test now covers the
load order.

The suites also guard against each other. When promo tests polluted another
user's order history and broke a count assertion, the fix was to give the promo
suite its own account — never to loosen the assertion that was right.

---

## Tech stack

| Layer | Choice | Why this one |
|-------|--------|--------------|
| Front end | **Vanilla JS (ES5-compatible, no modules)** | Zero build step. The pages are deployable as static files, readable by anyone who opens DevTools, and debuggable without a toolchain. |
| Styling | **Tailwind CSS via CDN** | Design-system consistency without a compile step or a purged stylesheet. |
| API | **Express 4** | Explicit, inspectable middleware — the right size for a JSON API. |
| Database | **MongoDB + Mongoose 8** | Schema-level validation on prices, totals and order state. |
| Auth | **JWT (jsonwebtoken) + bcryptjs** | Stateless sessions, slow password hashing. |
| Testing | **supertest · mongodb-memory-server · jsdom** | Real HTTP, real database, real DOM. No mocks in the paths that matter. |
| Hosting | **Vercel / Netlify** (front) + **Render / Railway** (API) | Static hosting for static files; a real Node host for the API. |

> **No framework was used on the front end.** Not React, not Vue, not a bundler.
> The pages are 8 HTML files, 6 script modules and one stylesheet, and they load
> in a browser with no build whatsoever. Everything the project demonstrates —
> caching, auth, optimistic UI, fallbacks — is happening in plain JavaScript.

---

## Project structure

```
Restaurant/
├── index.html              # Landing page
├── order.html              # Menu, cart drawer, promo entry
├── checkout.html           # Address, payment, live server-priced totals
├── track-order.html        # Public order tracking
├── restaurant.html         # Single restaurant
├── product-detail.html     # Product detail
├── legal.html              # Terms & privacy
├── admin/index.html        # Staff dashboard (role-gated)
│
├── api.js        (444 loc)  # REST client: base URL, JWT, timeouts, error shapes
├── sync.js       (764 loc)  # API <-> cache bridge, quotes, orders, tracking
├── catalog.js    (797 loc)  # Write-through cache and local catalog operations
├── script.js    (1,064 loc) # Cart owner, persistence, cross-tab sync
├── auth.js       (668 loc)  # Registration, login, session UI
├── style.css     (306 loc)  # Custom styles on top of Tailwind
│
├── server/                  # The API
│   ├── server.js            # App wiring, CORS allow-list, health check
│   ├── seed.js              # Restaurants, menus, a demo account
│   ├── models/              # User · Restaurant · MenuItem · Category · Order
│   ├── routes/              # 6 route groups
│   ├── controllers/
│   ├── middleware/          # auth · security (limiters) · errors
│   ├── utils/               # money.js · promo.js
│   ├── config/db.js
│   ├── smoke-test.js        #  41 checks
│   ├── e2e-test.js          #  60 checks
│   └── integration-test.js  #  50 checks
│
├── package.json             # Convenience scripts (root)
├── vercel.json              # Frontend hosting
├── netlify.toml             # Frontend hosting (alternative)
├── render.yaml              # API blueprint
└── .gitignore
```

---

## Running it locally

### Prerequisites

- **Node.js 18+** (20 recommended — [download](https://nodejs.org))
- **MongoDB** running locally — either [MongoDB Community](https://www.mongodb.com/try/download/community)
  installed, or a free [MongoDB Atlas](https://www.mongodb.com/atlas) M0 cluster.
  Either works; the connection string is the only difference.

### 1. Install

```bash
git clone <your-repo-url>
cd Restaurant

# API dependencies (the front end has none — that is the point)
cd server
npm install
cd ..
```

### 2. Configure the API

```bash
cd server
cp .env.example .env
```

`.env` looks like this; the defaults work if you are running MongoDB locally:

```ini
PORT=5000
NODE_ENV=development
CLIENT_URL=http://localhost:5500
MONGO_URI=mongodb://127.0.0.1:27017/orderuk
JWT_SECRET=replace_this_with_a_long_random_string
JWT_EXPIRES_IN=7d
BCRYPT_SALT_ROUNDS=10
```

Generate a real `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

### 3. Seed the database

```bash
npm run seed          # 2 restaurants, 23 menu items, 8 categories, a demo user
```

This creates the demo account `demo@orderuk.com` / `orderuk123`.

### 4. Start the API

```bash
npm run dev           # http://localhost:5000  (or `npm start` without --watch)
```

Check it is alive:

```bash
curl http://localhost:5000/api/health
```

### 5. Start the storefront

In a **second terminal**, from the repository root:

```bash
npm run dev:web      # http://localhost:5500
```

Any static server works — `npx serve .`, VS Code Live Server, or Python's
`http.server`. The storefront is static files; there is nothing to compile.

> **Port 5500 matters.** It matches the `CLIENT_URL` in `.env`, which is the API's
> CORS allow-list. Running the storefront on a different port means editing
> `CLIENT_URL` to match, or the browser will block every request.

### 6. Open it

Go to **http://localhost:5500**. Sign in with `demo@orderuk.com` /
`orderuk123`, add something to the basket, and try the promo code `ORDER40`.

### Trying the promo codes

`ORDER40` needs a basket of at least Rs. 1,000; `ORDER50` at least Rs. 2,000.
Both are deliberately capped so a large order cannot give the food away — the
cart shows the cap in action. Every other code in
`server/utils/promo.js` is editable; change the number, restart, done. The
client never needs to be touched, because it holds no rates at all.

---

## Running the tests

The test suites boot a real MongoDB in memory, so **no running database or API
server is required** — `mongodb-memory-server` downloads a `mongod` binary the
first time and caches it.

```bash
# From the repository root — all three suites
npm test

# Or individually
npm run test:smoke        #  41 checks — models, utils, wiring
npm run test:e2e          #  60 checks — real HTTP, real MongoDB
npm run test:integration  #  50 checks — real DOM, live API
```

`test:integration` needs jsdom. It is already in `devDependencies`; if it is not
found, either `npm install` inside `server/`, or point `JSDOM_PATH` at an
existing copy:

```bash
set JSDOM_PATH=C:\path\to\node_modules
npm run test:integration
```

Expected output:

```
smoke-test.js        PASSED — 41 checks green
e2e-test.js          PASSED — 60 passed, 0 failed
integration-test.js  PASSED — 50 checks green, 0 failed
```

---

## Deploying

The two halves deploy independently: static files to a CDN, the API to a Node
host. Nothing is bundled, so the front end deploys as-is.

```
┌──────────────────────┐        ┌──────────────────────────┐
│  Vercel / Netlify    │  HTTPS  │  Render / Railway        │
│  (static files)      │───────▶│  (Express API)           │
│  vercel.json         │        │  render.yaml             │
└──────────┬───────────┘        └────────────┬─────────────┘
           │                                 │
           │  <meta name="orderuk-api">      ▼
           └──────────────────────────▶  MongoDB Atlas
```

### 1. Database

Create a free **MongoDB Atlas** cluster and a database user. Copy the SRV
connection string:

```
mongodb+srv://<user>:<password>@<cluster>.mongodb.net/orderuk?retryWrites=true&w=majority
```

Optionally seed it from your machine before the first deploy:

```bash
cd server
MONGO_URI="mongodb+srv://..." npm run seed
```

### 2. API on Render

`render.yaml` is a Blueprint — Render reads it and builds the service for you.

1. Push this repository to GitHub.
2. Render → **New → Blueprint** → select the repository.
3. Render detects `render.yaml` and prompts for the two secrets it deliberately
   leaves blank:
   - `MONGO_URI` — your Atlas connection string
   - `CLIENT_URL` — your storefront's public URL, e.g.
     `https://orderuk.vercel.app`
4. Deploy. `JWT_SECRET` is generated automatically and the health check is
   already pointed at `/api/health`.

You now have `https://orderuk-api.onrender.com`.

> **The CORS allow-list is exact.** In production `NODE_ENV=production` makes
> `server.js` reject any origin not named in `CLIENT_URL`, and a wildcard is
> never accepted. If the storefront loads but every request fails, `CLIENT_URL`
> is the first thing to check.

**Railway** instead: create a project from the repo, set the **root directory**
to `server`, the **start command** to `npm start`, and add `MONGO_URI`,
`CLIENT_URL` and `JWT_SECRET` as variables. Railway injects `PORT` automatically.

### 3. Storefront on Vercel

```bash
npm i -g vercel
vercel
```

Or connect the repository in the Vercel dashboard with these settings:

| Setting | Value |
|---------|-------|
| Framework Preset | **Other** |
| Build Command | *(leave empty)* |
| Output Directory | `.` |
| Install Command | *(leave empty — there are no dependencies)* |

There is no build step, so nothing is compiled. `vercel.json` (or
`netlify.toml` + `_redirects`) supplies the security headers and the
rewrite.

**Point the storefront at your API.** In each HTML file, one line controls it:

```html
<meta name="orderuk-api" content="http://localhost:5000/api" />
```

Change the `content` to your deployed API:

```html
<meta name="orderuk-api" content="https://orderuk-api.onrender.com/api" />
```

To change it once at runtime instead of editing eight files, set it from the
console — it persists across reloads:

```js
localStorage.setItem('orderuk_api_base', 'https://orderuk-api.onrender.com/api');
```

### A note on the rewrite

Order.uk is a **multi-page site with no client-side router** — navigation uses
real `.html` files and query strings such as
`track-order.html?order=ORD-000123`. Both hosts serve an existing file before
applying a rewrite, so every real page resolves normally, and the rewrite only
catches a deep link typed without the `.html` suffix.

The one tradeoff: an unknown path returns the homepage rather than a 404. If you
would rather have true 404s, delete the `rewrites` block from `vercel.json` and
the `_redirects` file from the root.

### 4. Verify the deployment

```bash
curl https://orderuk-api.onrender.com/api/health
```

Then load the storefront, sign in, place a test order, and confirm it appears in
the admin dashboard. Try `ORDER40` at checkout and check the discount line
appears — if the code shows but the discount does not, the browser is still
pointing at `localhost`.

---

## API reference

All paths are prefixed with `/api`. Protected routes need
`Authorization: Bearer <token>`.

| Group | Endpoints | Notes |
|-------|-----------|-------|
| **Auth** | `POST /auth/register` · `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` · `PATCH /auth/me` · `POST /auth/change-password` | Email **or** phone login, in any formatting. No user enumeration. |
| **Catalog** | `GET /catalog` · `GET /catalog/products` · `GET /catalog/products/:id` · `GET /catalog/categories` · `POST/PATCH/DELETE` on products and categories · reorder endpoints | Staff-only writes |
| **Restaurants** | `GET /restaurants` · `/:idOrSlug` · `/:id/menu` · `/:id/menu/:category` · `/:id/menu-item/:itemId` · `/featured` · `/cuisines` · `GET /restaurants/check-sector/:sector` | Islamabad sector lookup |
| **Orders** | `POST /orders/quote` · `POST /orders` · `GET /orders` · `GET /orders/:id` · `PATCH /orders/:id/cancel` · `PATCH /orders/:id/status` · `GET /orders/track/:orderNumber` | Track is public and PII-free |
| **Admin** | `GET /admin/stats` · `GET /admin/orders` · `GET /admin/orders/:id` · `PATCH /admin/orders/:id` · `PATCH /admin/orders/:id/status` · `DELETE /admin/orders/:id` · order-number counter | Role-gated |
| **Promo** | `GET /promo` · `POST /promo/validate` | Public; 30/min |
| **Health** | `GET /health` | Used by the host's health check |

**Two endpoints are worth reading the code for:** `POST /orders/quote` (server
prices the basket; a client price is ignored) and `GET /orders/track/:n` (public,
projected, PII-free).

---

## Environment variables

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `PORT` | No | `5000` | Injected automatically by Render and Railway |
| `NODE_ENV` | — | `development` | `production` enables the strict CORS allow-list |
| `CLIENT_URL` | **Yes** | `http://localhost:5500` | Storefront origin. The CORS allow-list. **Exact match, never a wildcard.** |
| `MONGO_URI` | **Yes** | `mongodb://127.0.0.1:27017/orderuk` | Database connection string |
| `JWT_SECRET` | **Yes** | placeholder | Signs tokens. **Generate a real one.** |
| `JWT_EXPIRES_IN` | No | `7d` | Token lifetime |
| `BCRYPT_SALT_ROUNDS` | No | `10` | Password hashing cost |

`.env` is git-ignored. `.env.example` is committed, as it should be.

---

## Design notes

A few decisions that are not obvious from the code alone.

**The front end holds no business rules.** No tax rate, no delivery fee, no
discount percentage. `api.js` and `sync.js` are transport and state; every
number that affects a price comes from the server. A browser that disagrees with
the server is a bug, and this design makes the browser unable to form an opinion.

**Orders are priced, never quoted twice.** The basket is priced once on the
server, and the returned figure is what is charged. The client re-quotes
whenever the basket or the promo changes, so the number the customer approves is
the number they are billed — there is no separate "estimated total" that drifts.

**Codes do not survive a completed order.** After a successful checkout the promo
is cleared, because a code left in LocalStorage would silently discount the
next basket. It is a small detail that prevents a recurring billing bug.

**Money is rounded once, at the end.** Line totals, discounts, tax and the total
are each whole rupees. A price is never stored or displayed as a fraction of a
rupee.

**`admin` order creation carries no promo.** It is the one path with no
customer-supplied basket, and taking a discount there would mean trusting a
figure typed into a staff form. Compensate on the order, not by pricing it off.

---

## License

MIT — see [LICENSE](LICENSE).

Built as a demonstration of production-minded engineering: real authentication,
real authorisation, real money arithmetic, real tests, and a genuine migration
from a LocalStorage prototype to a full-stack API.
