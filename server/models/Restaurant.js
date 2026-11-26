import mongoose from 'mongoose';
import { normaliseSector, formatSector, sectorSetter } from '../utils/sector.js';

const { Schema, model } = mongoose;

/** One row of the sector modal's "we deliver here" coverage list. */
const deliveryAreaSchema = new Schema(
  {
    sector: { type: String, required: true, trim: true, set: sectorSetter },
    area: { type: String, required: true, trim: true },
    minOrder: { type: Number, default: 1200, min: 0 },
    deliveryFee: { type: Number, default: 150, min: 0 },
    etaMinutes: { type: Number, default: 35, min: 5 },
    isEnabled: { type: Boolean, default: true },
  },
  { _id: false }
);

const restaurantSchema = new Schema(
  {
    name: { type: String, required: [true, 'Restaurant name is required'], trim: true, maxlength: 120 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    tagline: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },

    cuisine: { type: [String], default: [], index: true },
    priceLevel: { type: Number, enum: [1, 2, 3], default: 2 },
    logoUrl: { type: String, default: '' },
    coverImage: { type: String, default: '' },

    rating: { type: Number, default: 0, min: 0, max: 5 },
    reviewCount: { type: Number, default: 0, min: 0 },

    status: { type: String, enum: ['open', 'closed', 'suspended'], default: 'open', index: true },
    /* Local trading hours; `closes` may be after midnight (e.g. 03:00) */
    openingHours: {
      opens: { type: String, default: '08:00' },
      closes: { type: String, default: '23:00' },
      days: { type: [String], default: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] },
    },

    contact: {
      phone: { type: String, trim: true, default: '' },
      email: { type: String, trim: true, lowercase: true, default: '' },
    },

    address: {
      line1: { type: String, trim: true, default: '' },
      city: { type: String, trim: true, default: 'Islamabad' },
      sector: { type: String, trim: true, set: sectorSetter, default: '' },
    },

    location: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], default: [0, 0] }, // [longitude, latitude]
    },

    /* Values shown as the Min. / delivery / open-until pills on restaurant.html */
    delivery: {
      minOrder: { type: Number, default: 1200, min: 0 },
      deliveryFee: { type: Number, default: 150, min: 0 },
      freeDeliveryOver: { type: Number, default: null, min: 0 },
      etaMinMinutes: { type: Number, default: 25, min: 1 },
      etaMaxMinutes: { type: Number, default: 40, min: 1 },
      deliveryRadiusKm: { type: Number, default: 5, min: 0 },
    },

    deliveryAreas: { type: [deliveryAreaSchema], default: [] },

    isAcceptingOrders: { type: Boolean, default: true },
    supportsDelivery: { type: Boolean, default: true },
    supportsCollection: { type: Boolean, default: true },
    isFeatured: { type: Boolean, default: false, index: true },

    stats: {
      ordersCompleted: { type: Number, default: 0, min: 0 },
      ratingSum: { type: Number, default: 0, min: 0 },
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true, transform: (_d, ret) => { delete ret.__v; return ret; } },
    toObject: { virtuals: true },
  }
);

restaurantSchema.index({ location: '2dsphere' });
restaurantSchema.index({ 'deliveryAreas.sector': 1 });
restaurantSchema.index({ name: 'text', tagline: 'text', description: 'text' });

  /** Normalised Islamabad sector, e.g. "f7 markaz" -> "F-7 Markaz". */
restaurantSchema.statics.normaliseSector = function statNormaliseSector(sector) {
  return normaliseSector(sector);
};

restaurantSchema.statics.formatSector = function statFormatSector(sector) {
  return formatSector(sector);
};

/** Does this restaurant deliver to the given sector? */
restaurantSchema.methods.servesSector = function servesSector(sector) {
  const target = normaliseSector(sector);
  if (!target) return false;
  return this.deliveryAreas.some((area) => area.isEnabled && area.sector === target);
};

restaurantSchema.virtual('sectorFormatted').get(function getSectorFormatted() {
  return formatSector(this.address?.sector);
});

restaurantSchema.virtual('averageRating').get(function getAverageRating() {
  return this.stats.ratingSum && this.stats.ratingSum > 0
    ? Number((this.stats.ratingSum / this.reviewCount).toFixed(2))
    : this.rating;
});

export const Restaurant = model('Restaurant', restaurantSchema);
export default Restaurant;
