/**
 * The identifiers a machine gives in a text: a UUID,
 * "550e8400-e29b-41d4-a716-446655440000", others in groups of its kind, and
 * the one Salesforce names an internal error by, "1717171717-123456
 * (-1234567890)". A group of one may be digits alone, twelve of them, which a
 * long text read as a phone.
 *
 * Pure: a text in, where its identifiers stand out.
 */

import { matchesIn } from './textReading.js';

/** A UUID, whatever its case. */
const UUID = /(?<![\p{L}\p{N}])[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?![\p{L}\p{N}])/giu;

/** Three groups or more of its digits, 0 to 9 and a to f, two letters among them at least. */
const IN_GROUPS =
  /(?<![\p{L}\p{N}-])(?=(?:[\d-]{0,80}[a-f]){2})[\da-f]{4,16}(?:-[\da-f]{4,16}){2,8}(?![\p{L}\p{N}-])/giu;

/** The two numbers of an error of Salesforce, the second in brackets under zero, or after what says an error. */
const ERROR_ID =
  /(?<![\p{L}\p{N}.-])[1-9]\d{4,12}-\d{2,9} ?\(-\d{5,12}\)|(?<=(?<!\p{L})(?:error|erreur|fehler|errore|erro)[\s-]?(?:id|code|n[\u00b0o]|nr\.?)?[\s:#]{1,3})[1-9]\d{4,12}-\d{2,9}(?: ?\(-?\d{5,12}\))?(?![.-]?\d)/giu;

const spansOf = (text: string, pattern: RegExp): Array<[number, number]> =>
  Array.from(matchesIn(text, pattern), ({ 0: id, index }) => [index, index + id.length]);

/** Where the UUIDs of a text start and end, in order. */
export const uuidsIn = (text: string): Array<[number, number]> => spansOf(text, UUID);

/** Where the identifiers of a text start and end, in no order. */
export function machineIdsIn(text: string): Array<[number, number]> {
  if (!/\d-/.test(text) && !/[a-f]-\d/i.test(text)) return [];
  return [UUID, IN_GROUPS, ERROR_ID].flatMap((pattern) => spansOf(text, pattern));
}
