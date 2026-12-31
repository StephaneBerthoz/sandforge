/**
 * An email address written so that no machine reads it: "zq (at)
 * acme.example", "zq [at] acme [dot] example", "zq @ acme.example". A person
 * reads whom to write to all the same.
 *
 * What says a place or a price stays: "arrive (at) noon" and "3 @ 5 EUR" name
 * no domain, and "lunch @ acme.example" no one. With spaces alone around the
 * sign, "webinar @ zoom.us" says where: it is an address where the record holds
 * it, where someone is named before it, "jane @ acme.example", or where that has
 * the shape of a mailbox, "j.roy @ acme.example". With the word alone between
 * the two, "meet at acme.example", it is one only where the record holds it, or
 * where its dot is spelled too, "zq at acme dot example".
 *
 * Pure: a text in, where its addresses stand out.
 */

import { readsAs } from './commonLastNames.js';
import { folded } from './firstNameAlone.js';
import { isAFirstName } from './firstNamesKnown.js';

/** Such an address: where it stands, and what it is. */
export interface DisguisedAddress {
  start: number;
  end: number;
  address: string;
}

const AT_WORDS = 'at|\u00e4t|arobase|arrobase|arroba|chiocciola|klammeraffe';
const DOT_WORDS = 'dot|punkt|point|punto|ponto';

/** The sign between brackets, or its word; or the sign with a space beside it. */
const AT_SIGN = new RegExp(
  String.raw`[ \t]{0,3}[([{][ \t]{0,3}(?:@|${AT_WORDS})[ \t]{0,3}[)\]}][ \t]{0,3}|[ \t]{1,3}@[ \t]{0,3}|@[ \t]{1,3}`,
  'giu',
);

/** What each of them needs besides letters. */
const HAS_A_SIGN = /[@([{]/;
const MAY_HOLD_A_SIGN = /[ \t]@|@[ \t]|[([{][ \t]*(?:@|a[tr]|\u00e4t|chio|klam)/i;

/** The word alone. */
const AT_WORD = new RegExp(String.raw`[ \t]{1,3}(?:${AT_WORDS})[ \t]{1,3}`, 'giu');

/** What a text that may hold one written with the word alone has besides it. */
const SPELLED = new RegExp(String.raw`[ \t](?:${DOT_WORDS})[ \t]`, 'i');

/** What stands before the sign: a name of a mailbox, as far as one is read. */
const LOCAL_REACH = 64;
const LOCAL = /(?<![\p{L}\p{N}._%+@-])[\p{L}\p{N}](?:[\p{L}\p{N}._%+-]*[\p{L}\p{N}_])?$/u;

/** What stands after it: a domain, its dots written as such, between brackets or as a word. */
const DOMAIN_REACH = 160;
const LABEL = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62}[\p{L}\p{N}])?`;
const DOT = String.raw`(?:\.|[ \t]{0,3}[([{][ \t]{0,3}(?:\.|${DOT_WORDS})[ \t]{0,3}[)\]}][ \t]{0,3}|[ \t]{1,3}(?:${DOT_WORDS})[ \t]{1,3})`;
const DOMAIN = new RegExp(String.raw`^${LABEL}(?:${DOT}${LABEL})+`, 'iu');
const EACH_DOT = new RegExp(DOT, 'giu');

/** Its last part: letters of one case. */
const TOP = /\.(?:\p{Ll}{2,}|\p{Lu}{2,})$/u;

/** The last parts most domains have: with a space around the sign, "2b @ paris.then" ends a sentence. */
export const KNOWN_TOP =
  /\.(?:[a-z]{2}|com|net|org|info|biz|edu|gov|mil|name|pro|app|dev|tech|online|shop|store|site|cloud|agency|group|email|paris|bzh|berlin|example|invalid|test)$/i;

/** What a sentence says before a place, and no mailbox: "lunch @ acme.example". */
const NO_MAILBOX: ReadonlySet<string> = new Set(
  (
    'meet meeting meetings met lunch dinner breakfast coffee drinks call calls called see seen find found ' +
    'follow visit join work works working worked live lives stay staying stand booth stall room desk ' +
    'office hq home team staff people event events party demo talk training workshop course class ' +
    'interview session sessions order orders shop buy available booked hosted held here there now today ' +
    'tomorrow tonight noon am pm it them him her me us you we they all everyone someone is are was were ' +
    'arrive arrives arrived arriving look looking the a an and or in on by from to of with ' +
    'contact contacts login register details more ' +
    'rdv rendez-vous reunion r\u00e9union dejeuner d\u00e9jeuner diner d\u00eener cafe caf\u00e9 suivre voir ' +
    'nous vous moi toi lui eux elle elles est sont et ou le la les un une chez dispo disponible formation ' +
    'treffen mittag abendessen besuch termin kaffee wir uns ihr sie ist sind und oder der die das ' +
    'reunion reuni\u00f3n almuerzo cena cita visita nosotros es son y o el los las una ' +
    'reuniao reuni\u00e3o almoco almo\u00e7o jantar visita n\u00f3s e os as uma'
  ).split(' '),
);

/** Two parts of a name joined, "j.roy", or letters then digits, "roy42": a mailbox's, and no "5pm" nor "v2.1". */
export const isAMailbox = (local: string): boolean =>
  /\p{L}{2}/u.test(local) && /[\p{L}\p{N}][._][\p{L}\p{N}]|\p{L}{2}\d/u.test(local);

/** Whether what stands before a sign between two spaces is a first name, and no word of a sentence. */
const isCalledSo = (local: string): boolean => {
  const word = folded(local);
  return isAFirstName(word) && readsAs(word) === 'name';
};

/** A word that starts no domain: "boom at the dot com". */
const NO_DOMAIN =
  /^(?:the|a|an|this|that|every|each|le|la|les|un|une|der|die|das|el|los|las|o|os|as)\./i;

/** What a held address is written as with the word alone, "zq at acme.example". */
const withTheWord = (address: string): RegExp => {
  const [local, domain] = address
    .split('@')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}._%+-])${local}${AT_WORD.source}${domain}(?![\p{L}\p{N}-])`,
    'giu',
  );
};

/** The addresses a record holds, in lower case. */
type Held = Pick<ReadonlyMap<string, unknown>, 'has' | 'keys'>;

/** Those of them a text may write with the word alone, by their domain after a space. */
const mayBeWritten = (held: Held, plain: string): string[] =>
  Array.from(held.keys()).filter((address) =>
    plain.includes(` ${address.slice(address.indexOf('@') + 1)}`),
  );

/** The sign of such an address or a dot of it, each as a rich text may write it, an entity among it. */
const SPELLS_A_SIGN = new RegExp(
  String.raw`(?:^|[ \t])(?:@|%40)|(?:@|%40)(?:[ \t]|$)|&(?:commat|lpar|lsqb|lbrack|lcub|lbrace|#0*(?:64|40|91|123)|#x0*(?:40|28|5b|7b));|[([{](?:[ \t]|&nbsp;){0,3}(?:[@.]|(?:${AT_WORDS}|${DOT_WORDS})(?!\p{L}))|[ \t](?:${DOT_WORDS})[ \t]`,
  'iu',
);

/** Whether a line of a rich text, its tags left out, may write the sign or a dot of such an address there. */
export const maySpellASign = (line: string): boolean => SPELLS_A_SIGN.test(line);

/** Whether a text may hold such an address: one that cannot is not read for them. */
export const mayHoldADisguised = (text: string, held: Held): boolean =>
  (HAS_A_SIGN.test(text) && MAY_HOLD_A_SIGN.test(text)) ||
  SPELLED.test(text) ||
  mayBeWritten(held, text.toLowerCase()).length > 0;

/**
 * The addresses a text so writes, first to last.
 *
 * @param held - The addresses the record holds, in lower case.
 * @param plain - The text through `withoutAccents`, by which it is told at once that it gives none of them.
 * @param isSomeone - Whether what stands before the sign is a name of someone
 *   the run knows, or a login made of theirs.
 */
export function disguisedAddressesIn(
  text: string,
  held: Held = new Map(),
  plain = text.toLowerCase(),
  isSomeone: (local: string) => boolean = () => false,
): DisguisedAddress[] {
  const found: DisguisedAddress[] = [];
  const take = (at: number, past: number, accepts: (local: string, domain: string) => boolean) => {
    const local = LOCAL.exec(text.slice(Math.max(0, at - LOCAL_REACH), at))?.[0];
    const written = DOMAIN.exec(text.slice(past, past + DOMAIN_REACH))?.[0];
    if (local === undefined || written === undefined) return;
    const domain = written.replace(EACH_DOT, '.');
    const address = `${local}@${domain}`;
    if (!held.has(address.toLowerCase())) {
      if (!TOP.test(domain) || !/\p{L}/u.test(local) || NO_DOMAIN.test(domain)) return;
      if (NO_MAILBOX.has(local.toLowerCase()) || !accepts(local, domain)) return;
    }
    found.push({ start: at - local.length, end: past + written.length, address });
  };
  if (HAS_A_SIGN.test(text) && MAY_HOLD_A_SIGN.test(text)) {
    for (const { 0: sign, index } of text.matchAll(AT_SIGN)) {
      const isBetweenBrackets = /[([{]/.test(sign);
      const isApart = /^[ \t]+@[ \t]+$/.test(sign);
      take(
        index,
        index + sign.length,
        (local, domain) =>
          isBetweenBrackets ||
          // "Dupont @ acme.example" says where someone works, "tell zq @acme.example" whom to follow.
          (isApart &&
            KNOWN_TOP.test(domain) &&
            !/^\p{Lu}/u.test(local) &&
            (isAMailbox(local) || isCalledSo(local) || isSomeone(local))),
      );
    }
  }
  if (SPELLED.test(text)) {
    for (const { 0: word, index } of text.matchAll(AT_WORD)) {
      const past = index + word.length;
      const isSpelled = SPELLED.test(text.slice(past, past + DOMAIN_REACH));
      if (isSpelled) take(index, past, (_local, domain) => KNOWN_TOP.test(domain));
    }
  }
  for (const address of mayBeWritten(held, plain)) {
    for (const { 0: written, index } of text.matchAll(withTheWord(address))) {
      found.push({ start: index, end: index + written.length, address });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
