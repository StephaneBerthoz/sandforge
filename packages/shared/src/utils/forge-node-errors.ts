/**
 * What discovery says of an object it could not read whole: its graph keeps
 * the sentence, in English, with the org's own words after it. Written and
 * read here, so the page finds which of them it is and says it in its
 * language.
 */

/** What could not be read of the object: its count, or its description. */
export type ForgeNodeErrorKind = 'countUnavailable' | 'describeUnavailable';

const SAID: Readonly<Record<ForgeNodeErrorKind, string>> = {
  countUnavailable: 'Record count unavailable: ',
  describeUnavailable: 'Describe unavailable: ',
};

/** What stands in for the org's words when it gave none. */
const NO_REASON = 'unknown error';

/** The sentence the graph keeps on the object. */
export function forgeNodeError(what: ForgeNodeErrorKind, why?: string): string {
  return `${SAID[what]}${why ?? NO_REASON}`;
}

/** Which sentence `text` is, and what the org said, if it said anything; nothing of any other text. */
export function readForgeNodeError(
  text: string,
): { what: ForgeNodeErrorKind; why?: string } | undefined {
  for (const what of Object.keys(SAID) as ForgeNodeErrorKind[]) {
    if (!text.startsWith(SAID[what])) continue;
    const why = text.slice(SAID[what].length);
    return why === NO_REASON ? { what } : { what, why };
  }
  return undefined;
}
