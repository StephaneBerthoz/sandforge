/**
 * The web address a record holds in a field the run empties — its website, a
 * profile on a network — found in a text of that record: a website emptied
 * beside a subject that still gave it was emptied for nothing.
 *
 * Found is that very address, whatever its case, its protocol, `www.` and its
 * final slash: "https://www.acme.example/", "acme.example". Any other link is
 * another's and stays: a page under it, another host of the same domain, a
 * link that holds it, an email address.
 *
 * Pure: a value and a text in, where it stands out.
 */

import { plainDigits } from '@sandforge/shared';

import { matchesIn } from './textReading.js';
/** What an address may be written with, or without, before its host. */
const BEFORE_HOST = String.raw`(?:(?:[a-z][a-z0-9+.-]*:)?\/\/)?(?:www\.)?`;

/** A protocol and `www.` at the start of a value. */
const WRITTEN_BEFORE_HOST = new RegExp(`^${BEFORE_HOST}`, 'i');

/** A host with a domain, its port, then what page of it: `linkedin.com/in/marie`. */
const HOST_AND_PAGE =
  /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?::\d+)?(?:[/?#][^\s<>"']*)?$/u;

/** What stands just before the start of an address: no letter, and no sign another address goes on by. */
const STARTS = String.raw`(?<![\p{L}\p{N}@._~%/-])`;

/** What an address goes on by, past its end: a letter, a page, or a sign before one; not the dot of a sentence. */
const GOES_ON = String.raw`[\p{L}\p{N}_~%@=+$/]|[.?#:-][\p{L}\p{N}_~%=/-]`;

/** A link of a text, as far as it runs: its digits are its own, never a phone, and so are its words. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** Where the links of a text stand, start and end. */
export function linksOf(text: string): Array<[number, number]> {
  return Array.from(matchesIn(text, LINK), ({ 0: link, index }) => [index, index + link.length]);
}

/** An address without what is written before its host nor its final slash; undefined for a value that is none. */
function addressOf(value: string): string | undefined {
  const bare = value.trim().replace(WRITTEN_BEFORE_HOST, '').replace(/\/+$/, '');
  return HOST_AND_PAGE.test(bare) ? bare : undefined;
}

/**
 * Where a text gives the address a value holds, start and end, in order; none
 * for a value that is no web address.
 *
 * @param text - The text, or a part of one, its digits written 0 to 9: any markup is its caller's.
 */
export function addressesIn(text: string, value: string): Array<[number, number]> {
  const address = addressOf(plainDigits(value));
  if (address === undefined || !text.toLowerCase().includes(address.toLowerCase())) return [];
  // One that names its page by a question goes on by the next of its answers.
  const goesOn = address.includes('?') ? `${GOES_ON}|&` : GOES_ON;
  const written = address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`${STARTS}${BEFORE_HOST}${written}\\/*(?!${goesOn})`, 'giu');
  const links = linksOf(text);
  return [...matchesIn(text, pattern)]
    .map((match): [number, number] => [match.index, match.index + match[0].length])
    .filter(([start]) => !links.some(([from, to]) => from < start && start < to));
}

/** What a link writes a character by, "%C3%BC", read as it; as written where it is none. */
function decoded(link: string): string {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

/**
 * The words of links, as the name one holds is looked for: "in lindqvist
 * astrid" of `https://social.example/in/lindqvist-astrid`; a bar between two links.
 */
export function wordsOfLinks(links: readonly string[]): string {
  return links
    .map((link) =>
      decoded(link)
        .replace(/[^\p{L}\p{M}\p{N}'\u2019]+/gu, ' ')
        .trim(),
    )
    .join(' | ');
}
