import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * Atomic named counters.
 *
 * Order numbers must be sequential and unique even when two requests race.
 * A `findOneAndUpdate` with `$inc` is atomic inside MongoDB, so two concurrent
 * checkouts can never be handed the same number - which a "read the last
 * order, then add one" approach would allow.
 */
const counterSchema = new Schema(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0 },
  },
  { versionKey: false, timestamps: false }
);

export const Counter = model('Counter', counterSchema);

/**
 * Returns the next value of a counter, starting from `start` on first use.
 *
 * Uses an update *pipeline* rather than `$inc` + `$setOnInsert`: MongoDB rejects
 * an update that both increments and inserts a value for the same path
 * ("Updating the path 'seq' would create a conflict at 'seq'", code 40). The
 * pipeline seeds `seq` when the document is first created and increments it in
 * a single round trip, so the very first call returns `start`.
 */
export async function nextSequence(name, start = 1) {
  const doc = await Counter.findOneAndUpdate(
    { _id: name },
    [{ $set: { seq: { $add: [{ $ifNull: ['$seq', start - 1] }, 1] } } }],
    { new: true, upsert: true }
  ).lean();

  return doc.seq;
}

/**
 * Formats a sequence value as an order number: ORD-100000.
 *
 * Pure and exported so the format can be asserted without a database, and so
 * the storefront's `^ORD-\d{6}$` check has one authoritative producer.
 */
export function formatOrderNumber(seq) {
  return `ORD-${String(seq).padStart(6, '0')}`;
}

/**
 * Allocates the next order number.
 *
 * The storefront validates order numbers as ORD- followed by exactly six
 * digits, so the sequence is zero-padded to six and seeded at 100000.
 */
export async function nextOrderNumber() {
  const seq = await nextSequence('order-number', 100000);
  return formatOrderNumber(seq);
}

/**
 * Peek without consuming, so the dashboard can show "next number will be..."
 * and tests can assert the seed value.
 */
export async function peekOrderNumber() {
  const doc = await Counter.findById('order-number').lean();
  const seq = (doc?.seq ?? 99999) + 1;
  return formatOrderNumber(seq);
}

export default Counter;
