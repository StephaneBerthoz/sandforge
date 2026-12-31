/**
 * The email addresses of a text as a run that anonymizes everything reads
 * them: whole, whatever sign their first part holds, and none in what has the
 * shape of one alone.
 *
 * Read by letters, digits and a few signs before the `@`, half of an address
 * stayed: "jean-baptiste.o'" of `jean-baptiste.o'rourke@web.example`, the
 * whole of a guest's, `r.kesselring_web.example#EXT#@tenant.example`, whom a
 * mailing went to, `bounce+r.kesselring=web.example@bounce.example`, what
 * stands before a sign an address may hold, `r&d.kesselring@web.example`, and
 * any one a line's end cuts. And what is no address was written over: a picture,
 * `logo@2x.png`, one an email shows by its `cid:`, a version of a package, a
 * channel of Teams.
 *
 * Pure: a text in, where its addresses stand out. What replaces them and what
 * looks for those left read them here.
 */

import { isAMailbox, KNOWN_TOP } from './disguisedAddresses.js';
import { linksOf } from './webAddresses.js';

/** Where a text writes an address, and which: several where it gives them one host, "{zq,j.doe}@web.example". */
export interface EmailFound {
  start: number;
  end: number;
  /**
   * Where it may start, first to last: `start`, and past each sign that joins
   * another word to it. "Robert Kesselring/zq@web.example" is a name, and an
   * address that starts after it.
   */
  starts: readonly number[];
  /** As one is typed: a line's end, a space or a curly apostrophe in it left out. */
  addresses: readonly string[];
}

/** What an address is read with, where the caller knows it. */
export interface AddressesAround {
  /** The links of the text, start and end, in order. */
  links?: ReadonlyArray<readonly [number, number]>;
  /** The addresses the record holds, in lower case. */
  held?: Pick<ReadonlyMap<string, unknown>, 'has' | 'keys'> | undefined;
  /** Whether what stands before the sign is a name of someone the run knows, or a login made of theirs. */
  isSomeone?: (local: string) => boolean;
}

/** The most characters read before an `@`, far past what an address holds there. */
const LOCAL_REACH = 256;

/** What stands before the sign: letters of any script, digits, the signs addresses are made with, an apostrophe between two letters. */
const LOCAL = /(?:[\p{L}\p{N}._%+-]|(?<=\p{L})['\u2019](?=\p{L}))+$/u;

/**
 * The same outside a link, with the signs that join a word to it, each between
 * a letter or a digit and another: "r&d.kesselring", "kesselring/robert".
 */
const JOINED_LOCAL =
  /(?:[\p{L}\p{N}._%+-]|(?<=\p{L})['\u2019](?=\p{L})|(?<=[\p{L}\p{N}])[&!/~](?=[\p{L}\p{N}]))+$/u;
const JOINS = /[&!/~]/g;
/** What stands before such a sign with no letter in it, a phone or a day: "06 12 34 56 78/zq@web.example". */
const NO_WORD_JOINED = /^[^\p{L}]*[&!/~]/u;

/** What a directory writes after the address of a guest, before its own host. */
const GUEST = /#ext#$/i;

/** A name between quotation marks, "zelmirande quorvath"@web.example. */
const QUOTED = /(?<![\p{L}\p{N}"])"[\p{L}\p{N}](?:[\p{L}\p{N} ._'-]{0,62}[\p{L}\p{N}])?"$/u;

/** Several of one host, "{zq,j.doe}@web.example". */
const SEVERAL =
  /[{[(]\s?([\p{L}\p{N}][\p{L}\p{N}._%+'-]*(?:\s?[,;|]\s?[\p{L}\p{N}][\p{L}\p{N}._%+'-]*)+)\s?[}\])]$/u;

/** A word cut to its apostrophe, which begins no address: "jusqu'anne@web.example". */
const ELISION = /^(?:[cj]|qu|un|lorsqu|puisqu|jusqu)['\u2019](?=\p{L})/iu;
/** One that begins a last name as often, "d'angelo", "n'diaye", and what says before it that it does not: "l'adresse d'anne". */
const ELISION_OR_NAME = /^(?:[dlmnst]|dell|all|dall|nell|sull)['\u2019](?=\p{L})/iu;
const OF_SOMEONE =
  /(?<!\p{L})(?:adresses?|courriels?|messageries?|bo[i\u00ee]tes?|comptes?|messages?|r[e\u00e9]ponses?|demandes?|copies?|part|celles?|ceux|celui|indirizz[oi]|casell[ae]|rispost[ae]|part[ei]|(?:les?|des|un|du|d['\u2019]|l['\u2019]) ?e?-?mails?)\s$/iu;
const BEFORE_REACH = 24;

/** What an address that says whom a mailing went to begins with, "bounce+zq=web.example@". */
const SAYS_WHOM_IT_WENT_TO =
  /\+|^(?:bounces?|return|returns|errors?|owner|news|mail(?:er|ing)?)\b/i;

/** The last word of the name of a value: "user_email=jane.me@web.example" says whose address follows. */
const NAMES_A_VALUE: ReadonlySet<string> = new Set(
  (
    'mail email mails emails user users username login uid id ids name names address addresses adresse ' +
    'adresses to from cc bcc sender recipient recipients contact contacts owner value q'
  ).split(' '),
);
const WORD_ENDS = /[^\p{L}]+|(?<=\p{Ll})(?=\p{Lu})/u;

/** The host in it, after the equals sign: a domain whole. */
const HOST_OF_THEIRS = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}$/u;

/** Letters no address of a host in Latin letters starts with, its label run into it: "\u9023\u7d61\u5148zq@web.example". */
const WITHOUT_SPACES = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30fc]`;
const LABEL_RUN_IN = new RegExp(String.raw`^.*${WITHOUT_SPACES}(?=[a-z\d])`, 'iu');

/** What stands after the sign: labels, each two parted by a dot, as far as a host goes. */
const LABELS = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*/u;
const HOST_REACH = 255;

/** A machine's address in place of a host, `[10.0.0.1]`. */
const MACHINE = /\[(?:IPv6:)?[\da-f.:]{3,45}\]/iy;

/** A line's end right after the sign, the marks of a quoted line after it. */
const LINE_END = /[ \t]?\r?\n[ \t>]*/y;

/** The last part of a host after a space or a line's end: "zq@web .example", "zq@web\n.example". */
const TOP_APART = /(?:[ \t]{1,2}|[ \t]?\r?\n[ \t>]*)\.(\p{L}{2,})(?![\p{L}\p{N}-])/uy;

/** The same past a dot that ends its line, one of those a sentence starts no line with. */
const TOP_ON_THE_NEXT_LINE =
  /\.[ \t]?\r?\n[ \t>]*(com|net|org|edu|gov|example|fr|uk|eu|jp|ch|nl|pl)(?![\p{L}\p{N}])/uy;

/** The last label of a file's name, which ends no host: "logo@2x.png". */
const A_FILE =
  /^(?:png|jpe?g|gif|svg|webp|avif|heic|bmp|ico|tiff?|js|mjs|cjs|jsx|tsx|css|scss|less|json|xml|html?|pdf|docx?|xlsx?|pptx?|csv|txt|eml|msg|tgz|gz|tar|map|wasm|woff2?|ttf|otf|mp[34]|webm|log|ya?ml|exe|dll|jar|apk)$/i;

/** What a message or a channel is named by, `image001.png@01DC9F14.AF5110FF`, `19:abc@thread.tacv2`. */
const NO_HOST =
  /^(?:[\da-f]{8}\.[\da-f]{8}$|thread\.(?:tacv2|v2|skype)$|unq\.gbl\.spaces$|\d+\.\d+\.)/i;

/** What says, right before one, that it names a picture of the message itself. */
const A_PICTURE_OF_IT = /(?:\bcid:|\bcontent-id:\s*<?)$/i;
const PICTURE_REACH = 24;

/** Where the host of an address ends, and as it is typed; undefined where none starts there. */
function hostAt(text: string, from: number): { host: string; end: number } | undefined {
  MACHINE.lastIndex = from;
  const machine = MACHINE.exec(text)?.[0];
  if (machine !== undefined) return { host: machine, end: from + machine.length };
  const written = LABELS.exec(text.slice(from, from + HOST_REACH))?.[0];
  if (written === undefined || NO_HOST.test(written)) return undefined;
  const labels = written.split('.');
  let end = from + written.length;
  // Where nothing it ends on is a last part, one may stand past a space.
  if (labels.length === 1 || !/^\p{L}{2,}$/u.test(labels.at(-1)!)) {
    for (const apart of [TOP_APART, TOP_ON_THE_NEXT_LINE]) {
      apart.lastIndex = end;
      const found = apart.exec(text);
      if (found && /\p{L}/u.test(written)) {
        return { host: `${written}.${found[1]}`, end: end + found[0].length };
      }
    }
  }
  let isAFile = false;
  for (let last = labels.length - 1; last > 0; last--) {
    const label = labels[last];
    if (A_FILE.test(label)) isAFile = true;
    else {
      const top = lastPartOf(label);
      const host = [...labels.slice(0, last), top].join('.');
      if (
        top !== undefined &&
        (!isAFile || (KNOWN_TOP.test(`.${top}`) && isNamed(labels[last - 1])))
      ) {
        return { host, end: end - label.length + top.length };
      }
    }
    end -= label.length + 1;
  }
  return undefined;
}

const isNamed = (label: string): boolean => /\p{L}/u.test(label);

/** What a label holds of a host's last part: its letters, before a dash, digits run into one most hosts have, or a word of another script. */
function lastPartOf(label: string): string | undefined {
  if (/^xn--[a-z\d-]+$/i.test(label)) return label;
  const letters = /^\p{L}{2,}/u.exec(label)?.[0];
  if (letters === undefined) return undefined;
  const latin = /^[a-z]{2,}(?=[^\p{sc=Latin}])/iu.exec(letters)?.[0];
  if (latin !== undefined) return latin;
  const rest = label.slice(letters.length);
  if (rest === '' || rest.startsWith('-')) return letters;
  return KNOWN_TOP.test(`.${letters}`) && /^\d+$/.test(rest) ? letters : undefined;
}

/** What of a text stands before the sign of its addresses: where it starts, and may start ({@link EmailFound.starts}). */
interface LocalsFound {
  start: number;
  starts: readonly number[];
  locals: string[];
}

/** Whether an address after an equals sign is the host of the one before it, and not the value of a name. */
const isTheirHost = (theirs: string): boolean =>
  SAYS_WHOM_IT_WENT_TO.test(theirs) ||
  !NAMES_A_VALUE.has(theirs.split(WORD_ENDS).at(-1)?.toLowerCase() ?? '');

/** What stands before the sign at `at`, by what the text writes there. */
function localsBefore(
  text: string,
  from: number,
  at: number,
  isInALink: boolean,
): LocalsFound | undefined {
  const before = text.slice(from, at);
  const foundAs = (written: string, locals: string[]): LocalsFound => {
    const start = at - written.length;
    const joined = locals.length === 1 && !isInALink ? [...written.matchAll(JOINS)] : [];
    return { start, starts: [start, ...joined.map(({ index }) => start + index + 1)], locals };
  };
  if (!isInALink) {
    const several = SEVERAL.exec(before);
    if (several) {
      return foundAs(several[0], several[1].split(/\s?[,;|]\s?/));
    }
    const quoted = QUOTED.exec(before)?.[0];
    if (quoted !== undefined) return foundAs(quoted, [quoted]);
  }
  const guest = GUEST.exec(before)?.[0] ?? '';
  const read = before.slice(0, before.length - guest.length);
  const lastOf = (words: string): string | undefined =>
    isInALink ? LOCAL.exec(words)?.[0] : JOINED_LOCAL.exec(words)?.[0].replace(NO_WORD_JOINED, '');
  let local = lastOf(read);
  if (local === undefined) return undefined;
  if (!isInALink && HOST_OF_THEIRS.test(local) && KNOWN_TOP.test(local)) {
    const past = read.slice(0, read.length - local.length);
    const theirs = past.endsWith('=') ? lastOf(past.slice(0, -1)) : undefined;
    if (theirs !== undefined && isTheirHost(theirs)) local = `${theirs}=${local}`;
  }
  return foundAs(local + guest, [local + guest]);
}

/**
 * What stands before an address in its own first part, and is no part of it: an
 * elision, or a label run into it.
 *
 * @param before - The words before it.
 * @param isKnown - Whether the rest of it is the first part of an address someone has.
 */
function labelRunInto(
  local: string,
  host: string,
  before: string,
  isKnown: (rest: string) => boolean,
): string {
  const elision = ELISION.exec(local)?.[0];
  if (elision !== undefined) return elision;
  const orName = ELISION_OR_NAME.exec(local)?.[0];
  if (orName !== undefined) {
    return OF_SOMEONE.test(before) || isKnown(local.slice(orName.length)) ? orName : '';
  }
  return /^[\p{sc=Latin}\d.-]+$/u.test(host) ? (LABEL_RUN_IN.exec(local)?.[0] ?? '') : '';
}

/**
 * The email addresses of a text (see the module's comment), in the order they
 * stand, none over another.
 *
 * @param text - Its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function emailsIn(text: string, around: AddressesAround = {}): EmailFound[] {
  let at = text.indexOf('@');
  if (at === -1) return [];
  const { links = linksOf(text), held, isSomeone = () => false } = around;
  let link = 0;
  const found: EmailFound[] = [];
  let past = 0;
  for (; at !== -1; at = text.indexOf('@', at + 1)) {
    while (link < links.length && links[link][1] <= at) link++;
    const isInALink = link < links.length && links[link][0] <= at;
    LINE_END.lastIndex = at + 1;
    const cut = isInALink ? undefined : LINE_END.exec(text)?.[0];
    const host = hostAt(text, at + 1 + (cut?.length ?? 0));
    if (!host) continue;
    // One a line's end cuts before its sign: "write to j.roy\n@web.example".
    const lineEnd = /[ \t]?\r?\n[ \t>]*$/.exec(text.slice(Math.max(past, at - 8), at))?.[0];
    const upTo = lineEnd === undefined ? at : at - lineEnd.length;
    const from = Math.max(past, upTo - LOCAL_REACH);
    let before = localsBefore(text, from, upTo, isInALink);
    // A link its apostrophe ends goes on in the address: no sign joins the words of one.
    if (before && !isInALink && link > 0 && before.start < links[link - 1][1]) {
      before = localsBefore(text, from, upTo, true);
    }
    if (!before) continue;
    let { start, starts } = before;
    let locals = before.locals.map((local) => local.replaceAll('\u2019', "'"));
    const isHeld = (local: string): boolean =>
      held?.has(`${local}@${host.host}`.toLowerCase()) === true;
    if (locals.length === 1 && !isHeld(locals[0])) {
      const [local] = locals;
      // The record's own, past a word a sign joins to it.
      const own = starts.find((each) => each > start && isHeld(local.slice(each - start)));
      const words = text.slice(Math.max(0, start - BEFORE_REACH), start);
      const taken =
        own === undefined
          ? labelRunInto(local, host.host, words, (rest) => isHeld(rest) || isSomeone(rest)).length
          : own - start;
      start += taken;
      starts = [start, ...starts.filter((each) => each > start)];
      locals = [local.slice(taken)];
    }
    if (
      lineEnd !== undefined &&
      !locals.some((each) => isAMailbox(each) || isHeld(each) || isSomeone(each))
    ) {
      continue;
    }
    if (
      A_PICTURE_OF_IT.test(text.slice(Math.max(0, start - PICTURE_REACH), start)) &&
      !locals.some((each) => isHeld(each) || isSomeone(each))
    ) {
      continue;
    }
    const addresses = locals.map((each) => `${each}@${host.host}`);
    found.push({ start, end: host.end, starts, addresses });
    past = host.end;
  }
  return found;
}

/** What of an address no name is read in: from the last place it may start. */
export const ownPartOf = ({
  starts,
  end,
}: Pick<EmailFound, 'starts' | 'end'>): [number, number] => [starts[starts.length - 1], end];

/** An address up to where its field ends: what is left of its host after the sign. */
const CUT_AT_ITS_HOST =
  /(?<![\p{L}\p{N}._%+'\u2019-]|[\p{L}\p{N}][&!~])(?=[^@]*\p{L})(?:[\p{L}\p{N}._%+'\u2019-]|(?<=[\p{L}\p{N}])[&!~](?=[\p{L}\p{N}])){1,256}@(?:\p{L}[\p{L}\p{N}.-]{0,253})?$/u;

/** One cut before its sign, told by the record's own. */
const CUT_BEFORE_ITS_SIGN = /(?<![\p{L}\p{N}])[\p{L}\p{N}][\p{L}\p{N}._%+'-]{3,255}$/u;
const HAS_A_SIGN = /[\p{L}\p{N}][._%+-]\p{L}|\d/u;

/**
 * The address a text ends on where its field left no room for the rest,
 * "rkessler@halvorsen-l", and which of the record's it is the start of, if
 * one alone is; undefined where it ends on none.
 */
export function addressCutAtTheEnd(
  text: string,
  held: Iterable<string> = [],
): { start: number; address: string } | undefined {
  const tail = text.slice(-(LOCAL_REACH * 2));
  const ownOf = (written: string): string[] =>
    [...held].filter((address) => address.startsWith(written.toLowerCase()));
  const written = CUT_AT_ITS_HOST.exec(tail)?.[0].replaceAll('\u2019', "'");
  if (written !== undefined) {
    const own = ownOf(written);
    return { start: text.length - written.length, address: own.length === 1 ? own[0] : written };
  }
  const start = CUT_BEFORE_ITS_SIGN.exec(tail)?.[0];
  if (start === undefined || !HAS_A_SIGN.test(start)) return undefined;
  const own = ownOf(start);
  return own.length === 1 ? { start: text.length - start.length, address: own[0] } : undefined;
}
