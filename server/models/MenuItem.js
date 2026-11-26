import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/** The four size pills in order.html's `data-prices` payload. */
export const PIZZA_SIZES = ['Small', 'Medium', 'Large', 'X-Large'];

/** The three topping groups rendered in the customise-pizza modal. */
export const TOPPING_GROUPS = ['veg', 'meat', 'seafood'];

const sizeSchema = new Schema(
  {
    name: { type: String, enum: PIZZA_SIZES, required: true },
    price: { type: Number, required: true, min: 0 },
    serves: { type: Number, default: 1, min: 1 },
  },
  { _id: false }
);

const toppingSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    group: { type: String, enum: TOPPING_GROUPS, required: true },
    /* Price is per extra selection; 0 keeps "up to 4 options free" honest. */
    price: { type: Number, default: 0, min: 0 },
    isAvailable: { type: Boolean, default: true },
  },
  { _id: false }
);

const menuItemSchema = new Schema(
  {
    /**
     * The owning restaurant. Left null for a platform-wide item, which is how
     * the storefront catalog is stored: those items belong to Order.uk itself
     * and are not tied to one kitchen.
     */
    restaurant: {
      type: Schema.Types.ObjectId,
      ref: 'Restaurant',
      default: null,
      index: true,
    },

    name: { type: String, required: [true, 'Item name is required'], trim: true, maxlength: 120 },
    slug: { type: String, required: true, lowercase: true, trim: true },
    description: { type: String, trim: true, default: '' },

    /**
     * Free-form category slug. The dashboard can create categories, so this
     * cannot be a fixed enum; `slugify` is applied on write to keep it clean.
     * Older seeded rows ('pizza', 'drinks', ...) remain valid unchanged.
     */
    category: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      set: (v) =>
        String(v || '')
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, ''),
      index: true,
    },

    /* Set when the slug above resolves to a Category document. */
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', default: null, index: true },

    images: { type: [String], default: [] },

    /**
     * Primary product image (single URL). Mirrors `images[0]` for backward
     * compatibility with storefronts and carts that still read `image`.
     */
    image: { type: String, default: '' },

    /**
     * Extra angle / lifestyle shots (top view, close-up, combo, etc.).
     * Used by the product-detail gallery.
     */
    gallery: { type: [String], default: [] },

    /* Used when an item has no size variants */
    basePrice: { type: Number, required: true, min: 0 },

    isPizza: { type: Boolean, default: false },
    sizes: { type: [sizeSchema], default: [] },
    defaultSize: { type: String, enum: PIZZA_SIZES, default: 'Medium' },

    toppings: { type: [toppingSchema], default: [] },
    /* The modal caps selection at 4 and every extra is free. */
    maxFreeToppings: { type: Number, default: 4, min: 0, max: 20 },
    defaultToppings: { type: [String], default: [] },

    badges: {
      type: [{ type: { type: String, enum: ['BEST', 'SPICY', 'NEW', 'VEGAN', 'HALAL', 'DEAL'] }, label: String }],
      default: [],
      _id: false,
    },
    dietary: {
      type: [String],
      enum: ['vegetarian', 'vegan', 'spicy', 'halal', 'gluten-free'],
      default: [],
    },

    calories: { type: Number, default: 0, min: 0 },
    prepTimeMinutes: { type: Number, default: 20, min: 1 },

    isAvailable: { type: Boolean, default: true, index: true },
    isPopular: { type: Boolean, default: false },
    isVegetarian: { type: Boolean, default: false },

    /* Manual ordering within a category, as set from the dashboard. */
    sortOrder: { type: Number, default: 0, index: true },

    /* Featured-deal card on index.html */
    deal: {
      isDeal: { type: Boolean, default: false },
      discountPercent: { type: Number, default: 0, min: 0, max: 90 },
      dealPrice: { type: Number, default: 0, min: 0 },
      endsAt: { type: Date, default: null },
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true, transform: (_d, ret) => { delete ret.__v; return ret; } },
    toObject: { virtuals: true },
  }
);

menuItemSchema.index({ restaurant: 1, slug: 1 }, { unique: true });
menuItemSchema.index({ name: 'text', description: 'text' });
menuItemSchema.index({ restaurant: 1, category: 1, isAvailable: 1 });

/** Price for a chosen size, falling back to the flat base price. */
menuItemSchema.methods.priceForSize = function priceForSize(sizeName) {
  if (!this.sizes?.length) return this.basePrice;
  const match = this.sizes.find((s) => s.name === sizeName);
  return match ? match.price : this.basePrice;
};

/** Sum of the selected extra toppings. */
menuItemSchema.methods.toppingsTotal = function toppingsTotal(names = []) {
  return names.reduce((sum, name) => {
    const topping = this.toppings.find((t) => t.name === name);
    return sum + (topping ? topping.price : 0);
  }, 0);
};

menuItemSchema.virtual('primaryImage').get(function getPrimaryImage() {
  return this.images?.[0] || this.image || '';
});

menuItemSchema.virtual('categorySlug').get(function getCategorySlug() {
  return this.category || '';
});

/**
 * The four prices the storefront's size pills show, keyed by size name.
 * A missing size falls back to the base price so a pill never renders "Rs. 0".
 */
menuItemSchema.virtual('priceMap').get(function getPriceMap() {
  const base = Number(this.basePrice) || 0;
  const out = {};
  for (const size of PIZZA_SIZES) {
    const found = this.sizes?.find((s) => s.name === size);
    out[size] = found ? found.price : base;
  }
  return out;
});

/**
 * Shape the storefront expects from catalog.js.
 *
 * The `id` is the Mongo id, so once the catalog has synced, a basket line can
 * carry a real product reference and checkout can be priced from the database
 * instead of trusting the browser.
 */
menuItemSchema.methods.toClient = function toClient() {
  const prices = this.priceMap;
  const dealPrice = this.deal?.isDeal && this.deal.dealPrice > 0 ? this.deal.dealPrice : null;

  return {
    id: String(this._id),
    name: this.name,
    slug: this.slug,
    description: this.description || '',
    category: this.category || '',
    categoryId: this.categoryId ? String(this.categoryId) : null,
     image: this.image || this.primaryImage,
    images: this.images || [],
    gallery: this.gallery || [],
    rating: 4.5,
    price: prices.Medium,
    prices,
    dealPrice,
    active: this.isAvailable !== false,
    featured: !!this.isPopular,
    sort: this.sortOrder || 0,
    badges: this.badges || [],
    dietary: this.dietary || [],
    calories: this.calories || 0,
    prepTimeMinutes: this.prepTimeMinutes || 20,
    isPizza: !!this.isPizza,
    toppings: this.toppings || [],
    maxFreeToppings: this.maxFreeToppings ?? 4,
  };
};

export const MenuItem = model('MenuItem', menuItemSchema);
export default MenuItem;
