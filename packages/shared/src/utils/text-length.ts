/**
 * The length of a text as zod's `min` and `max` measure a string, for the
 * checks read without zod where a page parses them before it paints: in code
 * points, not in the UTF-16 units `String.length` counts. An emoji is one
 * character there and two units here: a check that counted units would
 * refuse a filter of 300 emoji the schema takes.
 */

/** The code points of `text`: a pair of surrogates counts one, a lone surrogate one. */
export function textLength(text: string): number {
  let length = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (
      (text.charCodeAt(i) & 0xfc00) === 0xd800 &&
      i + 1 < text.length &&
      (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00
    ) {
      i += 1;
    }
    length += 1;
  }
  return length;
}

/** Whether `text` is `least` to `most` code points long, as `z.string().min(least).max(most)` takes it. */
export function textLengthWithin(text: string, least: number, most: number): boolean {
  // A code point is one or two units: a text within `most` units and at
  // least twice `least` of them is within bounds, whatever it holds.
  if (text.length <= most && text.length >= 2 * least) return true;
  const length = textLength(text);
  return length >= least && length <= most;
}
