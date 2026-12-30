import { onOneLine } from './onOneLine.js';

/** What an org writes in place of a character of a message, and the character. */
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['&quot;', '"'],
  ['&#39;', "'"],
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&amp;', '&'],
]);

/**
 * An org's words as their author wrote them. A validation rule says `No "test"
 * domain` and its refusal reads `No &quot;test&quot; domain`, over REST and in
 * a Bulk API job alike: the characters a page reads as its own come as
 * entities. In one pass: an `&amp;quot;` is an author's `&quot;`, no quote.
 */
export function withoutEntities(words: string): string {
  return words.replace(/&(?:quot|#39|lt|gt|amp);/g, (entity) => ENTITIES.get(entity) ?? entity);
}

/**
 * The words of a refusal, as each line a run says holds them: as their author
 * wrote them, on one line. For what an org answered and no reader read yet:
 * read twice, an author's own `&quot;` would turn into a quote.
 */
export function refusalWords(said: string): string {
  return onOneLine(withoutEntities(said));
}
