import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import asyncHandler from '../middleware/asyncHandler.js';
import multer from 'multer';
import { Media } from '../models/Media.js';
import { AuditLog } from '../models/AuditLog.js';

/**
 * Media library.
 *
 * Uploads are the one place this API accepts a file from the internet, so the
 * validation is deliberately paranoid:
 *   - the extension and the declared MIME type must agree, because either one
 *     alone can be lied to;
 *   - a blocked extension list is checked too, because some parsers execute on
 *     content rather than extension;
 *   - the stored name is generated, never taken from the client, so
 *     `../../app.js` and `shell.jsp` are impossible by construction;
 *   - the size is capped in the multer config, before anything touches disk.
 *
 * The original filename is kept only as a display label.
 */

export const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads');
const PUBLIC_PREFIX = '/uploads';
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

/** Extensions we will never store, whatever the MIME type claims. */
const BLOCKED = new Set([
  'js', 'mjs', 'cjs', 'html', 'htm', 'xhtml', 'svg', 'jsp', 'jspx', 'php', 'phtml',
  'asp', 'aspx', 'exe', 'dll', 'bat', 'cmd', 'com', 'scr', 'msi', 'jar', 'sh', 'bash',
  'ps1', 'vbs', 'wsf', 'htaccess', 'py', 'rb', 'pl', 'cgi',
]);

const ALLOWED = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'image/avif': ['.avif'],
};

/**
 * Ensure the uploads directory exists — called lazily at first upload
 * request, NOT at module-import time. Vercel and other read-only/serverless
 * environments crash on a synchronous fs.mkdirSync() at the top level
 * because the filesystem is not writable during cold-start.
 *
 * We gate on NODE_ENV !== 'production' so the call never runs on platforms
 * where local disk storage isn't supported (Vercel, AWS Lambda, etc.).
 */
let uploadDirReady = false;
const ensureUploadDir = () => {
  if (uploadDirReady) return;
  if (process.env.NODE_ENV === 'production') {
    // On Vercel / serverless: local disk uploads are not supported.
    // Skip silently — the multer handler will return an error if invoked,
    // which is the correct behaviour (see uploadMedia below).
    uploadDirReady = true;
    return;
  }
  try {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  } catch {
    // Best effort — if the directory already exists or the OS refuses, proceed.
  }
  uploadDirReady = true;
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    /* Never derived from the client: a random id, then the extension we
       ourselves allowed. This is what makes path traversal impossible. */
    const ext = path.extname(file.originalname || '').toLowerCase().slice(0, 10);
    const safe = /^\.[a-z0-9]+$/.test(ext) ? ext : '.bin';
    cb(null, `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}${safe}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_BYTES, files: 10 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const bare = ext.replace(/^\./, '');

    if (BLOCKED.has(bare)) {
      return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'This file type cannot be uploaded'));
    }
    const allowedExts = ALLOWED[file.mimetype];
    if (!allowedExts || !allowedExts.includes(ext)) {
      return cb(
        new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'Only JPG, PNG, WebP, GIF or AVIF images are allowed')
      );
    }
    cb(null, true);
  },
});

/** POST /api/admin/media — one file. */
export const uploadMedia = (req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    // Disk-based uploads are not supported in serverless/Vercel environments.
    // Wire up cloud storage (Vercel Blob, S3, Cloudinary) in the storage engine above.
    res.status(501);
    return next(new Error('File uploads via local disk are not supported in this environment'));
  }
  ensureUploadDir();
  return upload.single('file')(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        const message =
          err.code === 'LIMIT_FILE_SIZE'
            ? `That image is larger than ${Math.round(MAX_BYTES / (1024 * 1024))} MB`
            : err.field || 'That file could not be uploaded';
        res.status(400);
        return next(new Error(message));
      }
      return next(err);
    }
    if (!req.file) {
      res.status(400);
      return next(new Error('No file was uploaded'));
    }

    try {
      const doc = await Media.create({
        filename: req.file.filename,
        originalName: path.basename(req.file.originalname || req.file.filename).slice(0, 160),
        url: `${PUBLIC_PREFIX}/${req.file.filename}`,
        mimeType: req.file.mimetype,
        size: req.file.size,
        alt: (req.body && typeof req.body.alt === 'string' ? req.body.alt : '').slice(0, 160),
        folder: (req.body && typeof req.body.folder === 'string' ? req.body.folder : 'general')
          .trim()
          .slice(0, 60) || 'general',
        uploadedBy: req.user._id,
        uploadedByName: req.user.name || '',
      });

      AuditLog.record({
        req,
        action: 'upload',
        resource: 'media',
        resourceId: doc._id,
        summary: `Uploaded ${doc.originalName}`,
      });

      res.status(201).json({ success: true, data: doc });
    } catch (e) {
      /* The file is on disk but the record failed. Leaving it there would be
         an orphan nobody can ever see, so remove it before reporting. */
      fs.promises.unlink(req.file.path).catch(() => {});
      next(e);
    }
  });
};

/** GET /api/admin/media */
export const listMedia = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
  const filter = {};
  if (req.query.folder) filter.folder = String(req.query.folder).slice(0, 60);
  if (req.query.q) {
    const rx = new RegExp(String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ originalName: rx }, { alt: rx }, { filename: rx }];
  }

  const [items, total] = await Promise.all([
    Media.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Media.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data: items,
    meta: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

/** PATCH /api/admin/media/:id — rename the label or move folders. */
export const updateMedia = asyncHandler(async (req, res) => {
  const doc = await Media.findById(req.params.id);
  if (!doc) {
    res.status(404);
    throw new Error('Image not found');
  }
  if (typeof req.body?.alt === 'string') doc.alt = req.body.alt.trim().slice(0, 160);
  if (typeof req.body?.folder === 'string' && req.body.folder.trim()) {
    doc.folder = req.body.folder.trim().slice(0, 60);
  }
  await doc.save();
  res.json({ success: true, data: doc });
});

/**
 * DELETE /api/admin/media/:id
 *
 * Refuses when the file is still referenced, unless `force` is passed. The
 * default is refusal because deleting a used image breaks a live storefront,
 * and the admin who needs it gone can confirm on purpose.
 */
export const deleteMedia = asyncHandler(async (req, res) => {
  const doc = await Media.findById(req.params.id);
  if (!doc) {
    res.status(404);
    throw new Error('Image not found');
  }

  const used = doc.usageCount || 0;
  if (used > 0 && req.query.force !== 'true') {
    res.status(409);
    throw new Error(
      `This image is used in ${used} place(s) (${(doc.usedBy || [])
        .map((u) => u.label)
        .slice(0, 3)
        .join(', ')}). Confirm to delete it anyway.`
    );
  }

  const filePath = path.join(UPLOAD_DIR, path.basename(doc.filename));
  await doc.deleteOne();
  /* The record is gone either way; the file is best-effort. A missing file is
     a broken thumbnail, a stray file is invisible clutter. */
  fs.promises.unlink(filePath).catch(() => {});

  AuditLog.record({
    req,
    action: 'delete',
    resource: 'media',
    resourceId: req.params.id,
    summary: `Deleted ${doc.originalName}`,
  });

  res.json({ success: true, data: { id: String(doc._id), fileRemoved: true } });
});
