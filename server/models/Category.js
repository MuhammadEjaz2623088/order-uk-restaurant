import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * A menu category ("Burgers", "Drinks").
 *
 * This mirrors the category records the admin dashboard has always edited, so
 * the storefront and the dashboard can round-trip a category through the API
 * without a translation layer. `slug` is the stable join key; `name` is the
 * label shown to customers.
 */
const categorySchema = new Schema(
  {
    name: { type: String, required: [true, 'Category name is required'], trim: true, maxlength: 80 },

    /* URL/join-safe form of the name; also what products reference.
       Indexed by the unique compound index declared at the bottom. */
    slug: { type: String, required: true, lowercase: true, trim: true },

    image: { type: String, trim: true, default: '' },

    /* How many restaurants are listed under this category on the storefront. */
    restaurantCount: { type: Number, default: 0, min: 0 },

    description: { type: String, trim: true, maxlength: 400, default: '' },

    /* Mirrors the dashboard's toggles. */
    isActive: { type: Boolean, default: true, index: true },
    isFeatured: { type: Boolean, default: false },

    /* Manual ordering for the storefront category rail. */
    sortOrder: { type: Number, default: 0, index: true },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
    toObject: { virtuals: true },
  }
);

/* One category per slug, case-insensitively. */
categorySchema.index({ slug: 1 }, { unique: true });
categorySchema.index({ name: 'text' });
categorySchema.index({ isActive: 1, sortOrder: 1 });

/** "Chicken Burgers" -> "chicken-burgers" */
categorySchema.statics.slugify = function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
};

/** Count of products in this category, for the dashboard's category table. */
categorySchema.virtual('productCount').get(function getProductCount() {
  return this._doc?.productCount ?? 0;
});

categorySchema.virtual('isEmpty').get(function getIsEmpty() {
  return (this._doc?.productCount ?? 0) === 0;
});

/**
 * Shape the storefront expects. Keeping the mapping here means the dashboard
 * and the catalog endpoint can never drift apart on field names.
 */
categorySchema.methods.toClient = function toClient() {
  return {
    id: String(this._id),
    name: this.name,
    slug: this.slug,
    image: this.image || '',
    restaurantCount: this.restaurantCount || 0,
    description: this.description || '',
    active: this.isActive !== false,
    featured: !!this.isFeatured,
    sort: this.sortOrder || 0,
  };
};

export const Category = model('Category', categorySchema);
export default Category;
