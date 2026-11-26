/**
 * Promo codes.
 *
 * The discount is computed HERE, on the server, from the subtotal the server
 * itself priced. It is never read from the request body: an earlier version
 * took `promoDiscount` straight from the client, which meant anyone could POST
 * { promoCode: 'ANYTHING', promoDiscount: 1000000 } and get the whole order
 * free. A promo code is a *name* the client sends; the *value* is ours.
 *
 * Order of operations, matching the storefront:
 *   1. price the basket  -> subtotal
 *   2. take the discount off the subtotal
 *   3. charge 20% tax on the DISCOUNTED subtotal
 *   4. add the flat delivery fee (never taxed, never discounted)
 *
 * Step 3 is why a promo can never drive the total below zero: priceOrder()
 * clamps, and tax is derived from what is actually being paid for.
 */

/**
 * The live promo codes.
 *
 * `value` is a fraction for 'percent', whole rupees for 'flat'.
 * `maxDiscount` caps a percentage so a large order cannot make the food free.
 * `minSubtotal` gates a code behind a minimum spend.
 */
export const PROMO_CODES = {
  ORDER40: {
    type: 'percent',
    value: 0.4,
    label: '40% off your food subtotal',
    description: '40% off the food subtotal',
    maxDiscount: 1500,
    minSubtotal: 1000,
    active: true,
  },
  ORDER50: {
    type: 'percent',
    value: 0.5,
    label: '50% off your food subtotal',
    description: 'Half price on the food subtotal',
    maxDiscount: 2500,
    minSubtotal: 2000,
    active: true,
  },
  PIZZA20: {
    type: 'percent',
    value: 0.2,
    label: '20% off your food subtotal',
    description: '20% off the food subtotal',
    maxSubtotal: 6000,
    active: true,
  },
  FIRST15: {
    type: 'percent',
    value: 0.15,
    label: '15% off your food subtotal',
    description: '15% off for a first order',
    active: true,
  },
  FLAT150: {
    type: 'flat',
    value: 150,
    label: 'Rs. 150 off your food subtotal',
    description: 'Rs. 150 off',
    minSubtotal: 800,
    active: true,
  },
  FREEDEL: {
    type: 'freeDelivery',
    label: 'Free delivery',
    description: 'Delivery fee waived',
    active: true,
  },
};

/** Codes offered on the storefront, safe to expose publicly. */
export const listPublicPromos = () =>
  Object.entries(PROMO_CODES)
    .filter(([, p]) => p.active)
    .map(([code, p]) => ({
      code,
      label: p.label,
      description: p.description,
      type: p.type,
    }));

/** Upper-cases and trims whatever the client typed. */
export const normalisePromoCode = (value) => String(value ?? '').trim().toUpperCase();

/**
 * Resolves a code against a subtotal.
 *
 * Always returns an object and never throws, because every caller has to render
 * something: an invalid code is a normal outcome the UI shows, not an error.
 *
 * `subtotal` MUST be the server-priced subtotal. The only case where a client
 * number is acceptable is the /api/promo/validate preview, and even there the
 * result is a preview — the quote and the order recompute from the real basket.
 */
export function resolvePromo(rawCode, { subtotal = 0, deliveryType = 'delivery' } = {}) {
  const code = normalisePromoCode(rawCode);

  if (!code) {
    return { valid: false, reason: 'empty', code: '', message: 'Enter a promo code.' };
  }

  const promo = PROMO_CODES[code];
  if (!promo) {
    return {
      valid: false,
      reason: 'unknown',
      code,
      message: 'Invalid or expired promo code',
    };
  }

  if (promo.active === false) {
    return {
      valid: false,
      reason: 'inactive',
      code,
      message: 'Invalid or expired promo code',
    };
  }

  if (promo.expiresAt && new Date(promo.expiresAt) < new Date()) {
    return {
      valid: false,
      reason: 'expired',
      code,
      message: 'Invalid or expired promo code',
    };
  }

  const sub = Math.max(0, Math.round(Number(subtotal) || 0));

  /* A minimum spend is checked against the real subtotal, never the post-
     discount figure, or a code would qualify itself. */
  if (promo.minSubtotal && sub < promo.minSubtotal) {
    return {
      valid: false,
      reason: 'min-subtotal',
      code,
      minSubtotal: promo.minSubtotal,
      shortfall: promo.minSubtotal - sub,
      message: `Add Rs. ${promo.minSubtotal - sub} more to use ${code}`,
    };
  }

  if (promo.maxSubtotal && sub > promo.maxSubtotal) {
    return {
      valid: false,
      reason: 'max-subtotal',
      code,
      maxSubtotal: promo.maxSubtotal,
      message: `${code} does not apply to baskets over Rs. ${promo.maxSubtotal}`,
    };
  }

  const base = {
    valid: true,
    code,
    label: promo.label,
    description: promo.description,
    type: promo.type,
    discount: 0,
    freeDelivery: false,
  };

  if (promo.type === 'percent') {
    let discount = Math.round(sub * promo.value);
    if (promo.maxDiscount) discount = Math.min(discount, promo.maxDiscount);
    /* The discount can never exceed the food, so tax is still charged on
       something real and the total can never go negative. */
    return { ...base, discount: Math.min(discount, sub) };
  }

  if (promo.type === 'flat') {
    return { ...base, discount: Math.min(promo.value, sub) };
  }

  if (promo.type === 'freeDelivery') {
    if (deliveryType !== 'delivery') {
      return {
        ...base,
        valid: false,
        reason: 'delivery-only',
        message: `${code} only applies to delivery orders`,
      };
    }
    return { ...base, freeDelivery: true };
  }

  /* An unknown type is treated as no discount rather than a crash. */
  return base;
}

export default PROMO_CODES;
