import mongoose from 'mongoose';

/**
 * Media library.
 *
 * WordPress has a Media library and every other serious CMS followed. This one
 * is metadata-only: the bytes live on disk (or, in production, in object
 * storage behind the same interface) and this record says what a file is, where
 * it is, and who put it there.
 *
 * Keeping the record separate from the bytes is what lets the library show
 * "unused" and "used in 3 places", which is how an admin finds the image they
 * are about to delete before something breaks.
 */

/**
 * Where a file is referenced, e.g. [{ label: 'Tandoori Pizza', resource:
 * 'product', id: '...' }]. A subdocument rather than a string so the library
 * can say *where* without a second lookup.
 */
const usageSchema = new mongoose.Schema(
  {
    label: { type: String, default: '' },
    resource: { type: String, default: '' },
    id: { type: String, default: '' },
  },
  { _id: false }
);

const mediaSchema = new mongoose.Schema(
  {
    filename: { type: String, required: true },
    originalName: { type: String, default: '' },
    /* Path relative to the site root, e.g. /uploads/abc123.webp. Stored
       relative rather than absolute so the same record works behind a CDN. */
    url: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, default: 0, min: 0 },
    alt: { type: String, trim: true, maxlength: 160, default: '' },
    folder: { type: String, trim: true, default: 'general', maxlength: 60 },

    /* Resolved at read time by scanning where each URL is referenced, and
       cached here so the library view does not have to re-scan on every load.
       Never trusted from the client. */
    usedBy: { type: [usageSchema], default: [] },
    usageCount: { type: Number, default: 0, min: 0 },

    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    uploadedByName: { type: String, default: '' },
  },
  { timestamps: true }
);

mediaSchema.index({ createdAt: -1 });
mediaSchema.index({ url: 1 });

mediaSchema.virtual('isImage').get(function isImage() {
  return String(this.mimeType || '').startsWith('image/');
});

export const Media = mongoose.model('Media', mediaSchema);
export default Media;
