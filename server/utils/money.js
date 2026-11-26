/**
 * Money rules for Order.uk.
 *
 * One place decides how a rupee amount is rounded and how much tax an order
 * owes, because the storefront (catalog.js, script.js) and the API must never
 * disagree about what a customer is charged.
 *
 * Prices are whole Pakistani Rupees: no pence are ever stored or displayed.
 */

/** Food tax, applied to the food subtotal only (never to the delivery fee). */
export const TAX_RATE = 0.2;

/** Flat delivery fee in Rs., waived when there is nothing to deliver. */
export const DELIVERY_FEE = 150;

/** Coerces anything into a finite, non-negative whole-rupee number. */
export function toRupees(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

/** Tax owed on a food subtotal, rounded to a whole rupee. */
export function taxFor(subtotal) {
  return Math.round(toRupees(subtotal) * TAX_RATE);
}

/**
 * Splits a subtotal + delivery fee + discount into the full pricing block.
 * Returns plain numbers so it can be spread straight onto an order document.
 *
 * Tax is charged on the *discounted* food subtotal: a promo that gives the
 * food away for free must not still attract 20% tax. The delivery fee is never
 * taxed, matching the storefront.
 */
export function priceOrder({ subtotal = 0, deliveryFee = 0, discount = 0 } = {}) {
  const sub = toRupees(subtotal);
  const delivery = toRupees(deliveryFee);
  const disc = Math.min(toRupees(discount), sub);
  const taxable = Math.max(0, sub - disc);
  const tax = taxFor(taxable);
  const total = Math.max(0, taxable + delivery + tax);

  return {
    subtotal: sub,
    deliveryFee: delivery,
    discount: disc,
    serviceFee: 0,
    tax,
    total,
    currency: 'PKR',
  };
}

export default { TAX_RATE, DELIVERY_FEE, toRupees, taxFor, priceOrder };
