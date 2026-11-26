import mongoose from 'mongoose';

/**
 * Audit log.
 *
 * A CMS that can delete a product or change a price is only trustworthy if
 * somebody can afterwards answer "who did that, and when?". The orders already
 * keep a status history; this is the same idea for content.
 *
 * Deliberately append-only. There is no update route and no delete route, and
 * neither will be added: an audit trail you can edit is not an audit trail.
 */

const changeSchema = new mongoose.Schema(
  {
    field: { type: String, required: true },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const auditSchema = new mongoose.Schema(
  {
    /* Who. Resolved from req.user, never from the body. */
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    actorName: { type: String, default: '' },
    actorEmail: { type: String, default: '' },

    /* What. A small closed set, so the log is queryable and typo-proof. */
    action: {
      type: String,
      enum: ['create', 'update', 'delete', 'login', 'export', 'upload'],
      required: true,
      index: true,
    },
    resource: {
      type: String,
      enum: ['product', 'category', 'order', 'restaurant', 'user', 'settings', 'media'],
      required: true,
      index: true,
    },
    resourceId: { type: String, default: '' },
    /* A human label, because "5f3a…d21" is not a log anyone can read. */
    summary: { type: String, default: '', maxlength: 200 },
    changes: { type: [changeSchema], default: [] },

    /* Where from. Enough to spot a stolen token. */
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '', maxlength: 300 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

/**
 * Records an admin action. Fire-and-forget by design: `record()` returns void
 * and swallows its own errors, because failing to write a log line must never
 * roll back or 500 the edit that was being made. Losing an audit line is bad;
 * refusing a legitimate price change because the log table hiccuped is worse.
 */
auditSchema.statics.record = function record({ req, action, resource, resourceId, summary, changes }) {
  try {
    const actor = req?.user?._id;
    if (!actor) return null;
    return this.create({
      actor,
      actorName: req.user.name || '',
      actorEmail: req.user.email || '',
      action,
      resource,
      resourceId: resourceId ? String(resourceId) : '',
      summary: String(summary || '').slice(0, 200),
      changes: Array.isArray(changes) ? changes.slice(0, 40) : [],
      ip: req.ip || '',
      userAgent: String(req.get?.('user-agent') || '').slice(0, 300),
    });
  } catch (err) {
    return null;
  }
};

/** Diffs two plain objects down to the fields that actually changed. */
auditSchema.statics.diff = function diff(before, after, fields) {
  const keys = fields || Object.keys(after || {});
  const out = [];
  for (const field of keys) {
    const a = before?.[field];
    const b = after?.[field];
    /* Compare as JSON so `{}` vs `[]` and 0 vs '0' both register. */
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) {
      out.push({ field, before: a ?? null, after: b ?? null });
    }
  }
  return out;
};

export const AuditLog = mongoose.model('AuditLog', auditSchema);
export default AuditLog;
