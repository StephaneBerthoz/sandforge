/**
 * The tags of a rich text, and which of them end a line. Read by a list of
 * the tags a line goes on over, any other parted a name: "<x-note>Astrid
 * </x-note> Lindqvist", or the instructions Word writes between two words. A
 * run that reads every form a text writes a name in goes by the list of those
 * that end one; and what stands between brackets there and is no tag a page
 * writes, "<Astrid Lindqvist>", is text.
 *
 * Pure: a text in, where its tags stand out.
 */

/** A tag of a text, and where it starts. */
export interface PageTag {
  index: number;
  found: string;
}

/**
 * Markup in a rich text: a comment, or a tag with its attributes. A tag's name
 * — `p`, `h1`, `my-card`, `o:p` — is followed by a space, a slash or the
 * bracket that closes it. Anything else between brackets is text, and is read
 * as such: "From: Jane Doe <jane@acme.example>", the form of a forwarded
 * mail, kept its address as a tag's name, and `<tel:+33612345678>` its number.
 */
const A_COMMENT = String.raw`<!--[\s\S]*?-->`;
const aTag = (inItsName: string): string =>
  String.raw`<\/?[A-Za-z]${inItsName}*(?:-[\w.-]*)?(?::[A-Za-z][\w.-]*)?(?=[\s/>])[^<>]*>`;
const A_TAG = aTag('[A-Za-z0-9]');

/**
 * The same, with the elements of a payload, `<Order_Number__c>`, and what Word
 * and a page declare: `<![if !supportLists]>`, `<?xml:namespace …/>`, `<!DOCTYPE html>`.
 */
const EVERY_TAG = String.raw`${aTag(String.raw`\w`)}|<!\[(?:if|else|endif)\b[^<>]*>|<!doctype\b[^<>]*>|<\?[a-z][^<>]*>`;

/** One of those with the comments, then without. */
type Markup = readonly [withComments: RegExp, without: RegExp];
const markup = (tags: string, flags: string): Markup => [
  new RegExp(`${A_COMMENT}|${tags}`, flags),
  new RegExp(tags, flags),
];
const MARKUP = markup(A_TAG, 'g');
const EVERY_MARKUP = markup(EVERY_TAG, 'gi');

/** What closes a comment. */
const CLOSES = '-->';

/**
 * The markup of a text, in order. A comment nothing closes is none, and past
 * the last sign that closes one none is looked for: from each `<!--` of a text
 * that has no more, it was read to its end again.
 */
function markupOf(text: string, [withComments, without]: Markup): PageTag[] {
  const last = text.lastIndexOf(CLOSES);
  const from = last === -1 ? 0 : last + CLOSES.length;
  const found = (part: string, pattern: RegExp, start: number): PageTag[] =>
    Array.from(part.matchAll(pattern), (tag) => ({ index: start + tag.index, found: tag[0] }));
  const before = from === 0 ? [] : found(text.slice(0, from), withComments, 0);
  const after = found(from === 0 ? text : text.slice(from), without, from);
  return before.length === 0 ? after : [...before, ...after];
}

/** The comments and the tags of a text, in order. */
export const markupIn = (text: string): PageTag[] => markupOf(text, MARKUP);

/** The same, with what Word and a page declare. */
export const everyMarkupIn = (text: string): PageTag[] => markupOf(text, EVERY_MARKUP);

/** Whether a tag is a comment, a declaration or an instruction: no page shows it, whatever it says. */
export const isAComment = (tag: string): boolean => tag.startsWith('<!') || tag.startsWith('<?');

/** What a comment or a declaration says, and where it starts in it. */
export function saidInAComment(tag: string): { said: string; at: number } {
  return tag.startsWith('<!--')
    ? { said: tag.slice(4, -3), at: 4 }
    : { said: tag.slice(2, -1), at: 2 };
}

/** One of some tags, and none whose name goes on: `<object_id>` is an element of a payload. */
const oneOf = (names: string): RegExp => new RegExp(`^</?(?:${names})(?![\\w.:-])`, 'i');

/** A tag that ends no line: what stands before it goes on after it, "Mme <b>Petit</b>". */
const WITHIN_A_LINE =
  /^<\/?(?:a|abbr|b|big|cite|code|del|em|font|i|ins|mark|s|small|span|strike|strong|sub|sup|u)(?![a-z0-9])/i;

/**
 * A tag that ends a line: a block, a cell, a line break, and what shows
 * something else between two words, an image or a list to pick from.
 */
const ENDS_A_LINE = oneOf(
  'address|article|aside|audio|blockquote|body|br|canvas|caption|center|col|colgroup|dd|details|' +
    'dialog|dir|div|dl|dt|embed|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|' +
    'header|hgroup|hr|html|iframe|img|input|legend|li|main|menu|nav|noframes|object|ol|optgroup|' +
    'option|p|picture|pre|script|section|select|style|summary|table|tbody|td|template|textarea|' +
    'tfoot|th|thead|title|tr|ul|video|xmp',
);

/**
 * Whether what stands before a tag goes on after it on the same line. In a run
 * that reads every form a text writes a name in, any tag but one that ends a
 * line: a comment, `<label>`, `<st1:PersonName>`, and one a page does not
 * know, which it shows as it shows the words around it.
 *
 * @param everyForm - Whether every form a text writes a name in is read.
 */
export const isWithinALine = (tag: string, everyForm: boolean): boolean =>
  everyForm ? !ENDS_A_LINE.test(tag) : WITHIN_A_LINE.test(tag);

/** The other tags a page writes, which end no line. */
const OF_A_PAGE = oneOf(
  'a|abbr|acronym|applet|area|b|base|basefont|bdi|bdo|big|blink|button|cite|code|data|datalist|del|' +
    'dfn|em|font|g|i|ins|kbd|label|link|map|mark|marquee|math|meta|meter|nobr|noscript|output|param|' +
    'path|progress|q|rb|rp|rt|rtc|ruby|s|samp|slot|small|source|span|strike|strong|sub|sup|svg|text|' +
    'time|track|tspan|tt|u|use|var|wbr',
);

/** The name of a tag, its slash with it, and what it holds after it. */
const TAG = /^<(\/?[a-z][\w.:-]*)([^>]*)>$/i;

/** What a tag holds after its name: nothing, or its attributes, those a page writes with no value among them. */
const AFTER_ITS_NAME =
  /^(?:\s+(?:nowrap|noshade|compact|disabled|checked|selected|hidden|readonly|required|multiple|reversed|open|controls|async|defer|ismap|declare)(?=[\s/]|$))*(?:\s+[\w:-]+\s*=[^]*|\s*\/?)$/i;

/** The name of an element no page has, which says what it holds: "ssn" of `<ssn>`, "Tax_Id" of `<c:Tax_Id>`. */
export function nameOfAnElement(tag: string): string | undefined {
  if (OF_A_PAGE.test(tag) || ENDS_A_LINE.test(tag)) return undefined;
  return /^<(?:[\w-]+:)?([a-z][\w.-]*)/i.exec(tag)?.[1];
}

/**
 * The tags of a text where every form it writes a name in is read, in order:
 * between brackets, words that are no attribute are text, and so is a word
 * alone that is neither a tag a page writes nor one of a pair, "<Lindqvist>".
 */
function tagsOfAPage(text: string): PageTag[] {
  const names = new Set<string>();
  const found = markupOf(text, EVERY_MARKUP).map(({ index, found: tag }) => {
    if (isAComment(tag)) return { index, found: tag, isATag: true, name: '' };
    const [, name = '', after = ''] = TAG.exec(tag) ?? [];
    const isATag = AFTER_ITS_NAME.test(after);
    if (isATag) names.add(name.toLowerCase());
    const isSure =
      name.includes(':') || /\S/.test(after) || OF_A_PAGE.test(tag) || ENDS_A_LINE.test(tag);
    return { index, found: tag, isATag, name: isSure ? '' : name.toLowerCase() };
  });
  const isOneOfAPair = (name: string): boolean =>
    names.has(name.startsWith('/') ? name.slice(1) : `/${name}`);
  return found
    .filter(({ isATag, name }) => isATag && (name === '' || isOneOfAPair(name)))
    .map(({ index, found: tag }) => ({ index, found: tag }));
}

/**
 * The tags a text is cut at, in order.
 *
 * @param everyForm - Whether every form a text writes a name in is read.
 */
export function tagsOf(text: string, everyForm: boolean): PageTag[] {
  if (!text.includes('<')) return [];
  return everyForm ? tagsOfAPage(text) : markupIn(text);
}
