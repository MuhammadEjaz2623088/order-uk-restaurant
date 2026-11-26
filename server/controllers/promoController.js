import asyncHandler from '../middleware/asyncHandler.js';
import { resolvePromo, listPublicPromos, normalisePromoCode, PROMO_CODES } from '../utils/promo.js';
import { priceOrder, TAX_RATE, DELIVERY_FEE } from '../utils/money.js';

/**
 * Promo endpoints.
 *
 * /validate exists so the storefront can tell the customer "Invalid or expired
 * promo code" without re-quoting the whole basket. It is a PREVIEW: the
 * `subtotal` it accepts is a hint, and the resulting `total` is an estimate.
 * The quote and the order endpoints always recompute the discount from the
 * basket they themselves priced, so nothing here can change what is charged.
 */

/**
 * POST /api/promo/validate
 * Body: { code, subtotal?, deliveryType? }
 *
 * Responds 200 for a known-but-not-yet-qualifying code (a basket under the
 * minimum) with `valid: false` and the shortfall, so the UI can explain what
 * to do. Only a genuinely unknown code is a 404.
 */
export const validatePromo = asyncHandler(async (req, res) => {
  const { code, subtotal, deliveryType = 'delivery' } = req.body;

  const raw = normalisePromoCode(code);
  if (!raw) {
    res.status(400);
    throw new Error('A promo code is required');
  }

  if (!PROMO_CODES[raw]) {
    res.status(404);
    throw new Error('Invalid or expired promo code');
  }

  const sub = Math.max(0, Math.round(Number(subtotal) || 0));
  const result = resolvePromo(raw, { subtotal: sub, deliveryType });

  /* A preview of the resulting totals, so the cart can update the discount,
     tax and total in one round trip. Marked as a preview in the response. */
  const pricing = result.valid
    ? priceOrder({
        subtotal: sub,
        deliveryFee: deliveryType === 'delivery' && !result.freeDelivery ? DELIVERY_FEE : 0,
        discount: result.discount,
      })
    : null;

  res.json({
    success: true,
    data: {
      valid: result.valid,
      code: raw,
      label: result.valid ? result.label : null,
      description: result.valid ? result.description : null,
      type: result.valid ? result.type : null,
      discount: result.valid ? result.discount : 0,
      freeDelivery: !!(result.valid && result.freeDelivery),
      reason: result.valid ? null : result.reason,
      message: result.valid ? result.label : result.message,
      shortfall: result.shortfall ?? null,
      minSubtotal: result.minSubtotal ?? null,
      /* Preview only — the server reprices the real basket at checkout. */
      preview: pricing ? { ...pricing, taxRate: TAX_RATE, isPreview: true } : null,
    },
  });
});

/** GET /api/promo — the codes currently advertised on the storefront. */
export const listPromos = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: listPublicPromos() });
});
