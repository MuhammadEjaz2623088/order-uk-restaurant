/**
 * Order.uk REST API — entry point.
 *
 * Startup order matters: config is loaded first, then the database, then the
 * listener. Booting the listener before Mongo is reachable would let requests
 * arrive against a dead connection.
 */
import 'dotenv/config';

import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import mongoose from 'mongoose';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import connectDB, { disconnectDB } from './config/db.js';
import authRoutes from './routes/authRoutes.js';
import restaurantRoutes from './routes/restaurantRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import catalogRoutes from './routes/catalogRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import promoRoutes from './routes/promoRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import { UPLOAD_DIR } from './controllers/mediaController.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';
import { securityHeaders, apiLimiter, authLimiter, promoLimiter } from './middleware/security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 5000;

/* Fail loudly at boot rather than 500-ing on the first login attempt.
   On Vercel, this check will pass as long as JWT_SECRET is set in the
   project's Environment Variables dashboard — never commit a real secret. */
if (!process.env.JWT_SECRET) {
  console.error('[server] JWT_SECRET is not set — set it in Vercel Environment Variables (or copy .env.example to .env locally)');
  // Throw only when running locally (not in a Vercel/Lambda cold-start).
  // A top-level throw at import time crashes the entire serverless function and
  // prevents every route — including /api/health — from responding.
  if (process.env.NODE_ENV !== 'production') {
    throw new Error('JWT_SECRET is not set');
  }
}

const app = express();

let dbConnectPromise;

const ensureDbConnected = () => {
  if (mongoose.connection.readyState === 1) return Promise.resolve();

  if (!dbConnectPromise) {
    dbConnectPromise = connectDB().finally(() => {
      dbConnectPromise = undefined;
    });
  }

  return dbConnectPromise;
};

/* ── Global middleware ──
   The storefront is served as static files from a separate dev server (Live
   Server, python -m http.server, …) on a port that is rarely predictable, so
   in development any localhost port is allowed. Production must name its
   origins explicitly in CLIENT_URL — a wildcard is never used there. */
const isProd = process.env.NODE_ENV === 'production';
const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5500')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      /* Same-origin and non-browser callers (curl, supertest) send no Origin. */
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

/* Security headers first, so even an error response carries them. */
app.use(securityHeaders);

if (process.env.NODE_ENV !== 'test') {
  app.use(morgan('dev'));
}

/* ── Health ── */
app.use('/api', async (_req, _res, next) => {
  try {
    await ensureDbConnected();
    next();
  } catch (err) {
    next(err);
  }
});

app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    service: 'orderuk-api',
    status: 'ok',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

/* ── Routes ──
   Auth gets a much tighter limiter than the rest of the API. */
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/catalog', apiLimiter, catalogRoutes);
app.use('/api/admin', apiLimiter, adminRoutes);
app.use('/api/restaurants', apiLimiter, restaurantRoutes);
app.use('/api/orders', apiLimiter, orderRoutes);
/* Tighter than the rest: promo codes are short and enumerable, and the bar is
   exactly the kind of field worth brute-forcing. */
app.use('/api/promo', promoLimiter, promoRoutes);
/* Public read; the admin variants inside the router are role-gated. */
app.use('/api/settings', apiLimiter, settingsRoutes);

/* ── Static admin panel ──
   Serves public/admin.html and any assets placed in public/ from root correctly. */
/* Serve public/ without forcing admin.html as the default root index. */
app.use(express.static(path.join(__dirname, '../public'), { index: 'index.html' }));

/* Explicit page routes so / serves the storefront and /admin serves the dashboard. */
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});
app.get('/admin', (_req, res) => {
  res.sendFile(path.join(__dirname, '../public/admin.html'));
});

/* ── Uploaded media ──
   Served from the same origin as the API so an <img> needs no CORS. Filenames
   are generated server-side and extensions are allow-listed on upload, so
   nothing executable can be served from here.

   NOTE: this directory is on local disk. On Render and Railway the filesystem
   is ephemeral, so uploads are lost on every redeploy. For a real deployment
   point UPLOAD_DIR at a persistent volume or swap the storage engine in
   mediaController.js for S3. */
app.use(
  '/uploads',
  express.static(UPLOAD_DIR, {
    maxAge: '30d',
    immutable: true,
    index: false,
    dotfiles: 'deny',
    setHeaders(res) {
      /* Belt and braces: even if an exotic file type ever landed here, the
         browser will not execute it. */
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; sandbox");
    },
  })
);

/* ── 404 + error handling (must be last) ── */
app.use(notFound);
app.use(errorHandler);

/* ── Start ── */
export const start = async () => {
  try {
    await connectDB();
  } catch (err) {
    console.error('[server] failed to start: database unreachable');
    process.exit(1);
  }

  const server = app.listen(PORT, () => {
    console.log(`[server] Order.uk API listening on http://localhost:${PORT} (${process.env.NODE_ENV || 'development'})`);
  });

  /* Drain connections so in-flight requests finish on shutdown */
  const shutdown = async (signal) => {
    console.log(`\n[server] ${signal} received — shutting down`);
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    console.error('[server] unhandled rejection:', reason);
  });

  return server;
};

/* Only listen when run directly — importing this file in a test must not
   bind a port or open a connection. `pathToFileURL` normalises Windows paths
   ("C:\app\server.js") into the same form import.meta.url reports. */
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) start();

export default app;