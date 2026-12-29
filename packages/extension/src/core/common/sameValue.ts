/** Whether a value a write sends is the one the target holds: what an update leaves out. */

/** A date and time as the API writes one: what two spellings of the same instant are compared by. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Whether a value a write sends and one a read of the target answers are the
 * same: both empty — absent, null or no text —, the same number however each
 * is written, the same instant, or the same text. Anything else differs, and
 * is sent: one sent that the copy held is written again, one held back that
 * it lacked would be lost.
 */
export function sameValue(sent: unknown, held: unknown): boolean {
  const empty = (value: unknown): boolean => value === undefined || value === null || value === '';
  if (empty(sent) || empty(held)) return empty(sent) && empty(held);
  if (sent === held) return true;
  if (typeof sent === 'number' || typeof held === 'number') {
    const a = Number(sent);
    const b = Number(held);
    return Number.isFinite(a) && Number.isFinite(b) && a === b;
  }
  if (typeof sent === 'string' && typeof held === 'string') {
    if (DATE_TIME.test(sent) && DATE_TIME.test(held)) {
      const a = Date.parse(sent);
      const b = Date.parse(held);
      return Number.isFinite(a) && a === b;
    }
    return false;
  }
  return String(sent) === String(held);
}
