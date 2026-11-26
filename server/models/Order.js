import mongoose from 'mongoose';
import { normaliseSector, formatSector, sectorSetter } from '../utils/sector.js';
import { priceOrder, taxFor, TAX_RATE } from '../utils/money.js';
import { nextOrderNumber, peekOrderNumber } from './Counter.js';

const { Schema, model } = mongoose;

/** The four labels rendered by the stepper on track-order.html. */
export const ORDER_STATUSES = [
  'Order Placed',
  'Preparing Food',
  'Out for Delivery',
  'Delivered',
];

export const TERMINAL_STATUSES = ['Delivered', 'Cancelled', 'Refunded'];

/** A topping as it was when the order was placed — prices must not drift. */
const orderedToppingSchema = new Schema(
  {
    name: { type: String, required: true },
    group: { type: String, enum: ['veg', 'meat', 'seafood'], required: true },
    price: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const orderItemSchema = new Schema(
  {
    /**
     * Set when the line came from the database catalog. Left null for a line
     * entered by staff on the phone, which has no catalog entry to point at.
     */
    menuItem: { type: Schema.Types.ObjectId, ref: 'MenuItem', default: null },

    /* Snapshotted at purchase time so a later price change never rewrites
       what the customer was charged. */
    name: { type: String, required: true, trim: true },
    image: { type: String, default: '' },
    category: { type: String, default: '' },

    quantity: { type: Number, required: true, min: 1, default: 1 },

    unitPrice: { type: Number, required: true, min: 0 },

    size: {
      name: { type: String, enum: ['Small', 'Medium', 'Large', 'X-Large'], default: null },
      price: { type: Number, default: 0, min: 0 },
    },

    toppings: { type: [orderedToppingSchema], default: [] },
    toppingsTotal: { type: Number, default: 0, min: 0 },

    /* unitPrice * quantity + toppingsTotal * quantity */
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const statusHistorySchema = new Schema(
  {
    status: { type: String, enum: [...ORDER_STATUSES, 'Cancelled', 'Refunded'], required: true },
    at: { type: Date, default: Date.now },
    note: { type: String, default: '' },
  },
  { _id: false }
);

const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true, uppercase: true, trim: true, index: true },

    /* Null for guest checkout — checkout.html allows ordering without an account */
    user: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },

    /**
     * Null for a platform order (a storefront basket not tied to one kitchen,
     * or one entered by dashboard staff). Restaurant-scoped orders always set it.
     */
    restaurant: { type: Schema.Types.ObjectId, ref: 'Restaurant', default: null, index: true },
    restaurantName: { type: String, required: true, trim: true, default: 'Order.uk' },

    items: {
      type: [orderItemSchema],
      required: true,
      validate: [(arr) => Array.isArray(arr) && arr.length > 0, 'An order needs at least one item'],
    },

    deliveryType: { type: String, enum: ['delivery', 'collection'], default: 'delivery' },

    /* Indexed because the sector modal and delivery filtering both query it */
    sector: { type: String, trim: true, set: sectorSetter, default: '', index: true },

    deliveryAddress: {
      line1: { type: String, trim: true, default: '' },
      line2: { type: String, trim: true, default: '' },
      city: { type: String, trim: true, default: '' },
      sector: { type: String, trim: true, set: sectorSetter, default: '' },
      instructions: { type: String, trim: true, default: '' },
    },

    contact: {
      name: { type: String, trim: true, default: '' },
      phone: { type: String, trim: true, default: '' },
      email: { type: String, trim: true, lowercase: true, default: '' },
    },

    pricing: {
      subtotal: { type: Number, required: true, min: 0 },
      deliveryFee: { type: Number, default: 0, min: 0 },
      discount: { type: Number, default: 0, min: 0 },
      promoCode: { type: String, default: null },
      serviceFee: { type: Number, default: 0, min: 0 },
      /* Food tax at TAX_RATE, rounded to a whole rupee. */
      tax: { type: Number, default: 0, min: 0 },
      total: { type: Number, required: true, min: 0 },
      currency: { type: String, default: 'PKR' },
    },

    /* An audit trail of the promo actually applied, so the dashboard can show
       "ORDER50 saved Rs. 1,150" rather than just a code with no value. */
    promo: {
      code: { type: String, default: null },
      label: { type: String, default: null },
      type: { type: String, default: null },
      discount: { type: Number, default: 0, min: 0 },
      freeDelivery: { type: Boolean, default: false },
    },

    freeDeliveryApplied: { type: Boolean, default: false },
    metMinimumOrder: { type: Boolean, default: false },

    payment: {
      method: { type: String, enum: ['card', 'cash', 'applepay', 'googlepay'], default: 'card' },
      status: { type: String, enum: ['unpaid', 'paid', 'refunded', 'failed'], default: 'unpaid' },
      cardLast4: { type: String, default: '' },
      transactionRef: { type: String, default: '' },
      paidAt: { type: Date, default: null },
    },

    status: { type: String, enum: [...ORDER_STATUSES, 'Cancelled', 'Refunded'], default: 'Order Placed', index: true },

    statusHistory: { type: [statusHistorySchema], default: [] },

    eta: {
      promisedAt: { type: Date, default: null },
      actualDeliveredAt: { type: Date, default: null },
      minutes: { type: Number, default: 35, min: 1 },
    },

    driver: {
      name: { type: String, default: '' },
      phone: { type: String, default: '' },
      vehicle: { type: String, default: '' },
      photo: { type: String, default: '' },
    },

    notes: { type: String, trim: true, maxlength: 500, default: '' },
    cancellationReason: { type: String, default: '' },

    placedAt: { type: Date, default: Date.now },
    preparingAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true, transform: (_d, ret) => { delete ret.__v; return ret; } },
    toObject: { virtuals: true },
  }
);

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ restaurant: 1, status: 1 });

/**
 * ORD-100000, ORD-100001, ... allocated from an atomic counter so two
 * concurrent checkouts can never receive the same number. The storefront
 * validates order numbers as ORD- plus exactly six digits.
 *
 * Async because it reads and increments the counter in MongoDB.
 */
orderSchema.statics.generateOrderNumber = nextOrderNumber;

/** The number the next checkout will be given, without consuming it. */
orderSchema.statics.peekOrderNumber = peekOrderNumber;

/**
 * Prices the basket and stamps the free-delivery / minimum-order flags.
 * Kept on the model so controllers, the quote endpoint and the seed script
 * all agree on the arithmetic. Tax comes from utils/money.js, which the
 * storefront mirrors, so the quoted total is the charged total.
 */
orderSchema.methods.calculateTotals = function calculateTotals(
  restaurant,
  { promoDiscount = 0, freeDeliveryOverride = false, promo = null } = {}
) {
  this.items.forEach((item) => {
    item.lineTotal = Math.round((item.unitPrice + item.toppingsTotal) * item.quantity);
  });

  const subtotal = this.items.reduce((sum, i) => sum + i.lineTotal, 0);
  const isDelivery = this.deliveryType === 'delivery';

  const metMinimum = subtotal >= (restaurant?.delivery?.minOrder ?? 0);
  /* A FREEDEL-style promo waives the fee even below the usual threshold, so
     the override is OR'd in rather than replacing the rule. */
  const freeDelivery =
    isDelivery &&
    ((metMinimum && subtotal >= (restaurant?.delivery?.freeDeliveryOver ?? Infinity)) ||
      freeDeliveryOverride);

  const deliveryFee = isDelivery
    ? freeDelivery
      ? 0
      : (restaurant?.delivery?.deliveryFee ?? 0)
    : 0;
  const discount = Math.min(Math.max(0, promoDiscount), subtotal);

  const pricing = priceOrder({ subtotal, deliveryFee, discount });
  pricing.promoCode = promo ? promo.code : (this.pricing?.promoCode ?? null);

  this.pricing = pricing;
  /* Kept for the dashboard and for the customer's receipt: which code was
     used and what it was actually worth, not just its name. */
  this.promo = promo
    ? { code: promo.code, label: promo.label, type: promo.type, discount: pricing.discount, freeDelivery: !!promo.freeDelivery }
    : null;
  this.freeDeliveryApplied = freeDelivery;
  this.metMinimumOrder = metMinimum;

  return this.pricing;
};

/** Appends to the timeline and stamps the matching timestamp column. */
orderSchema.methods.pushStatus = function pushStatus(status, note = '') {
  this.status = status;
  this.statusHistory.push({ status, note, at: new Date() });

  const stamp = {
    'Order Placed': 'placedAt',
    'Preparing Food': 'preparingAt',
    'Out for Delivery': 'pickedUpAt',
    Delivered: 'deliveredAt',
    Cancelled: 'cancelledAt',
  }[status];

  if (stamp && !this[stamp]) this[stamp] = new Date();
  if (status === 'Delivered') this.eta.actualDeliveredAt = new Date();
  if (status === 'Cancelled') this.cancellationReason = note || this.cancellationReason;

  return this;
};

orderSchema.virtual('itemCount').get(function getItemCount() {
  return this.items.reduce((sum, i) => sum + i.quantity, 0);
});

orderSchema.virtual('sectorFormatted').get(function getSectorFormatted() {
  return formatSector(this.sector || this.deliveryAddress?.sector);
});

/** Canonical sector, for matching against a restaurant's delivery areas. */
orderSchema.methods.servesArea = function servesArea(restaurant) {
  const target = normaliseSector(this.sector || this.deliveryAddress?.sector);
  if (!target || !restaurant) return false;
  return restaurant.deliveryAreas?.some((area) => area.isEnabled && area.sector === target) ?? false;
};

/** Ordered steps + the one in progress, for the track-order.html stepper. */
orderSchema.virtual('progress').get(function getProgress() {
  const flow = ORDER_STATUSES;
  const index = flow.indexOf(this.status);
  return {
    stepIndex: index,
    totalSteps: flow.length,
    isComplete: index === flow.length - 1,
    isCancelled: ['Cancelled', 'Refunded'].includes(this.status),
    label: this.status,
  };
});

/**
 * The shape track-order.html and the dashboard expect.
 *
 * The browser already knows how to draw this exact object, so the API hands it
 * over verbatim rather than making the client re-derive money and status. The
 * sector is returned separately so the client can mask the street address.
 */
orderSchema.methods.toClient = function toClient() {
  return {
    id: String(this._id),
    number: this.orderNumber,
    customer: this.contact?.name || 'Guest',
    phone: this.contact?.phone || '',
    email: this.contact?.email || '',
    address: [this.deliveryAddress?.line1, this.deliveryAddress?.city]
      .filter(Boolean)
      .join(', '),
    sector: this.sector || this.deliveryAddress?.sector || '',
    payment: this.payment?.method === 'cash' ? 'Cash on Delivery' : 'Card Payment',
    notes: this.notes || '',
    items: (this.items || []).map((i) => ({
      name: i.name,
      qty: i.quantity,
      price: i.unitPrice,
    })),
    subtotal: this.pricing?.subtotal ?? 0,
    deliveryFee: this.pricing?.deliveryFee ?? 0,
    tax: this.pricing?.tax ?? 0,
    total: this.pricing?.total ?? 0,
    status: this.status,
    history: (this.statusHistory || []).map((h) => ({
      status: h.status,
      at: new Date(h.at).toISOString(),
    })),
    createdAt: new Date(this.createdAt || this.placedAt || Date.now()).toISOString(),
  };
};

/**
 * The anonymous shape returned by GET /api/orders/track/:orderNumber.
 *
 * IMPORTANT: do not use toClient() here. That shape carries the full street
 * address, phone and email, and order numbers are sequential from 100000 - so
 * anyone could walk ORD-100000, ORD-100001, ... and harvest every customer's
 * details. This shape deliberately omits all three and exposes only the sector,
 * which is what a rider needs to start heading in the right direction.
 *
 * toClient() stays reserved for responses gated by requireOwnership().
 */
orderSchema.methods.toPublic = function toPublic() {
  return {
    id: String(this._id),
    number: this.orderNumber,
    customer: this.contact?.name || 'Guest',
    sector: this.sector || this.deliveryAddress?.sector || '',
    items: (this.items || []).map((i) => ({
      name: i.name,
      qty: i.quantity,
      price: i.unitPrice,
    })),
    subtotal: this.pricing?.subtotal ?? 0,
    deliveryFee: this.pricing?.deliveryFee ?? 0,
    tax: this.pricing?.tax ?? 0,
    total: this.pricing?.total ?? 0,
    status: this.status,
    history: (this.statusHistory || []).map((h) => ({
      status: h.status,
      at: new Date(h.at).toISOString(),
    })),
    createdAt: new Date(this.createdAt || this.placedAt || Date.now()).toISOString(),
  };
};

export const Order = model('Order', orderSchema);
export default Order;
