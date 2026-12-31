/**
 * What a text of a page cut to its field's length ends on: no half entity and
 * no half tag, and what it opened closed again. Cut at a character, `&eacute;`
 * was left as `&ea`, which a page shows as typed; cut after the `<table>` of an
 * email, the page that shows it went on inside that table.
 *
 * Pure: a text and a place in it.
 */

import type { PageTag } from './pageTags.js';

/** A letter or a sign written as a page writes it: `&eacute;`, `&#233;`, `&#xE9;`. */
const ENTITY = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi;

/** Where the entities of a text stand, start and end. */
export function entitiesIn(text: string): Array<[number, number]> {
  if (!text.includes('&')) return [];
  return Array.from(text.matchAll(ENTITY), ({ index, 0: found }) => [index, index + found.length]);
}

/** A tag from its bracket on, a `>` between the quotes of an attribute being none that closes it. */
const TAG_WITH_ITS_QUOTES = /<\/?[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>/iy;

/** How far before a cut the bracket of the tag it falls in is looked for. */
const TAG_REACH = 4_096;

/**
 * Where the tag a cut falls in starts, one with a `>` in an attribute that ends
 * it for a reader of brackets alone: `<img alt="a > b">`. Undefined out of any.
 */
export function startOfATagOver(text: string, at: number): number | undefined {
  const before = text.slice(Math.max(0, at - TAG_REACH), at);
  const opens = before.search(/<\/?[a-z][^<]*$/i);
  if (opens === -1) return undefined;
  const start = at - before.length + opens;
  TAG_WITH_ITS_QUOTES.lastIndex = start;
  const tag = TAG_WITH_ITS_QUOTES.exec(text)?.[0];
  return tag !== undefined && start + tag.length > at ? start : undefined;
}

/** The elements that hold nothing, which no tag closes. */
const HOLDS_NOTHING =
  /^(?:area|base|basefont|br|col|embed|frame|hr|img|input|link|meta|param|source|track|wbr)$/;

/** The name of an element, its slash apart. */
const NAME = /^<(\/?)([a-z][\w.:-]*)/i;

/**
 * The tags that close what a text opened before a cut and closed after it,
 * innermost first. One it never closed is left as it was typed.
 */
export function closingAt(tags: readonly PageTag[], at: number): string {
  const open: string[] = [];
  const closedAfter = new Map<string, number>();
  for (const { index, found } of tags) {
    const [, slash, written = ''] = NAME.exec(found) ?? [];
    const name = written.toLowerCase();
    if (name === '' || found.endsWith('/>') || HOLDS_NOTHING.test(name)) continue;
    if (index >= at) {
      closedAfter.set(name, (closedAfter.get(name) ?? 0) + (slash === '/' ? 1 : -1));
    } else if (slash !== '/') {
      open.push(name);
    } else {
      const last = open.lastIndexOf(name);
      if (last !== -1) open.length = last;
    }
  }
  return open
    .reverse()
    .filter((name) => {
      const left = closedAfter.get(name) ?? 0;
      closedAfter.set(name, left - 1);
      return left > 0;
    })
    .map((name) => `</${name}>`)
    .join('');
}

/** Whether what a cut left out says something: more than spaces and the tags that close what stands before. */
export const saysSomething = (left: string): boolean =>
  left.replace(/<\/[a-z][^<>]*>|&nbsp;/gi, '').trim() !== '';

/** Whether what a cut kept shows something on its page: more than tags and spaces. */
export const showsSomething = (kept: string): boolean =>
  kept.replace(/<[^<>]*>|&nbsp;/gi, '').trim() !== '';
