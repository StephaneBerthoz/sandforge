/**
 * The addresses of machines a text holds, `[203.0.113.7]` in the headers of a
 * received email, and the made-up ones that take their place.
 *
 * Read by the shape of a number alone, an address of eight digits or more was
 * taken for a phone: the headers of a copied email said it came from
 * `[+33639983485]`, and one of fewer digits stayed as it was. An address says
 * where someone connects from: it becomes one of the ranges kept for
 * documentation, which no machine has (RFC 5737, RFC 3849).
 *
 * Four numbers with dots between them are as often a version, a clause of a
 * contract or a phone of eight digits. A word before them says which; of
 * those with none, a short one is left, and a long one replaced.
 */

import { isIPv6 } from 'node:net';

import { matchesIn } from './textReading.js';
/** Four numbers a dot apart, none of five: an address, a version, a phone. */
const FOUR_NUMBERS = /(?<![\p{L}\p{N}+]|\d\.)\d{1,3}(?:\.\d{1,3}){3}(?![\p{L}\p{N}]|\.\d)/gu;

/** Each a byte as an address writes one, with no zero before it. */
const FOUR_BYTES = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/;

/** Groups of hexadecimal digits a colon apart, as the headers of an email write them after `IPv6:` too. */
const HEX_GROUPS = /(?:(?<![\p{L}\p{N}:.])|(?<=IPv6:))[\da-f:]{6,39}(?![\p{L}\p{N}:])/giu;

/** The digits from which four numbers were read as a phone. */
const AS_A_PHONE = 8;

/** How far around the numbers the words that say what they are are looked for. */
const REACH = 40;

/**
 * What says, just before them, that they are a version or a clause: "version ",
 * "art. ". Not "id ", nor a name and a slash, which stand before an address as
 * well: "Session id ", "relay=mail.example/".
 */
const A_VERSION_BEFORE =
  /(?:(?<!\p{L})(?:v|ver|vers|versi[oó]n|vers[aã]o|release|rel|build|rev|r[eé]vision|firmware|fw|patch|update|kernel|driver|sdk|smtp server id|art(?:icle)?|sect(?:ion)?|clause|chapitre|chapter|chap|para(?:graph)?e?|annexe|appendix)\.?\s*(?:n[°º]\s*|#\s*)?[:#]?\s*|§\s*)$/iu;

/** The programs whose version a browser writes after a slash: "Chrome/". */
const A_PROGRAM_BEFORE =
  /(?<!\p{L})(?:(?:headless)?chrom(?:e|ium)|crios|firefox|fxios|safari|applewebkit|edg(?:e|a|ios)?|opr|opera|vivaldi|electron|version)\/$/iu;

/** What says they are a phone: "Tel 22.33.44.55", "Fax : ", a country code. */
const A_PHONE_BEFORE =
  /(?:(?<!\p{L})(?:t[eé]l(?:[eé]phone)?|tlf|telef(?:on|ono|one)?|phone|mobile?|cell|portable|gsm|fax)\.?\s*(?:n[°º]\s*|#\s*)?[:#]?\s*|\+\d{1,3} ?(?:\(0\) ?)?)$/iu;

/**
 * What says they are an address: a bracket, "client-ip=", "sender IP is ",
 * "Received: from ", "connexion depuis ". Not "from " alone, "upgrade from
 * 4.2.1.0", nor "server ", which has a version as well.
 */
const A_MACHINE_BEFORE =
  /(?:\[|(?<!\p{L})(?:c?ip(?:v[46])?|addr(?:ess)?|adresse|host(?:name)?|h[oô]te|designates|proxy|gateway|passerelle|dns|vpn)(?:\s+(?:is|est|address|adresse))?\s*[:=]?\s*|(?:received:|conne[cx]\p{L}*|log\p{L}* ?in|signed in)\s+(?:from|depuis)\s+|\bfrom\s+\S{1,80}\s*\()$/iu;

/** What says so just after: a port, or the length of a network. */
const A_MACHINE_AFTER = /^(?::\d{2,5}|\/\d{1,2})(?!\d)/;

/** Eight digits in pairs, as Danish and Norwegian numbers are written. */
const FOUR_PAIRS = /^\d{2}(?:\.\d{2}){3}$/;

/** What no machine has: this one, none, and the mask of a network. */
const OF_NO_ONE = /^(?:0|127|255)\./;

/** Four numbers of a text, or groups of an IPv6 address: a machine's address, or no number of a person's. */
export interface MachineAddress {
  start: number;
  end: number;
  /** Whether it is an address to replace: a version, a mask and this machine's own stay. */
  replaced: boolean;
}

/** Those of four numbers with dots, but the ones that are a phone. */
function* fourNumbersIn(text: string): Generator<MachineAddress> {
  for (const { 0: found, index: start } of matchesIn(text, FOUR_NUMBERS)) {
    if (!FOUR_BYTES.test(found)) continue;
    const end = start + found.length;
    const isLong = found.replace(/\D/g, '').length >= AS_A_PHONE;
    const before = text.slice(Math.max(0, start - REACH), start);
    const after = text.slice(end, end + REACH);
    const isMachine = A_MACHINE_BEFORE.test(before) || A_MACHINE_AFTER.test(after);
    if (!isMachine && (A_PHONE_BEFORE.test(before) || FOUR_PAIRS.test(found))) continue;
    const isVersion =
      !isMachine && (!isLong || A_VERSION_BEFORE.test(before) || A_PROGRAM_BEFORE.test(before));
    yield { start, end, replaced: !isVersion && !OF_NO_ONE.test(found) };
  }
}

/** The IPv6 addresses of a text: three groups or more, one of them of three digits at least. */
function* sixteenBytesIn(text: string): Generator<MachineAddress> {
  for (const { 0: found, index: start } of matchesIn(text, HEX_GROUPS)) {
    const groups = found.split(':').filter((group) => group !== '');
    if (groups.length < 3 || !groups.some((group) => group.length > 2)) continue;
    if (isIPv6(found)) yield { start, end: start + found.length, replaced: true };
  }
}

/**
 * The addresses of machines of a text, in the order they stand, and the
 * versions and masks of the same shape, which are no number of a person's.
 */
export function machineAddressesIn(text: string): MachineAddress[] {
  return [...fourNumbersIn(text), ...sixteenBytesIn(text)].sort((a, b) => a.start - b.start);
}

/** The networks kept for documentation, a byte short of an address. */
const DOCUMENTATION_NETWORKS = ['192.0.2', '198.51.100', '203.0.113'] as const;

/** The last byte of their machines: 1 to 254. */
const MACHINES = 254;

/**
 * The made-up address of a machine, the same wherever the run meets it, and
 * never the one it replaces.
 *
 * @param digest - A keyed digest, in hex.
 */
export function madeUpMachineAddress(address: string, digest: (input: string) => string): string {
  const written = address.toLowerCase();
  const drawn = digest(`redact:machine:${written}`);
  if (written.includes(':')) return `2001:db8::${drawn.slice(0, 4)}:${drawn.slice(4, 8)}`;
  const of = (pick: number): string =>
    `${DOCUMENTATION_NETWORKS[pick % DOCUMENTATION_NETWORKS.length]}.${1 + (pick % MACHINES)}`;
  const pick = parseInt(drawn.slice(0, 8), 16);
  return of(pick) === written ? of(pick + 1) : of(pick);
}
