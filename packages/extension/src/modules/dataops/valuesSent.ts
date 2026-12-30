/**
 * Whether a value found on a record may be one a masking made up, put there by
 * something the org runs.
 *
 * A trigger that copies the phone of an account on its contacts writes the
 * masked one there. Whoever saves such a contact next is the last author of
 * the whole record, and nothing the org says tells who wrote the phone: given
 * back by the restore, it stood in place of the real one. So the value itself
 * is looked at.
 *
 * What a run sends is noted beside its snapshots, as digests: a value found
 * among them may be a copy. One that bears the mark of a made-up value -- the
 * stars of a mask, an address nobody holds, a number kept for fiction, a name
 * of the lists -- may be one written in another form, or among other words.
 * And where a run sent values it did not note, as an earlier version did,
 * nothing can be told.
 */

import { digitsOf, numbersOf } from '../../core/common/contactPointLists.js';
import { holdsMadeUpName } from '../autopilot/SmartAnonymizer.js';
import { isFictionalNumber } from '../forge/stages/ContactPointNeutralizer.js';
import type { SinceLine } from './keptSince.js';
import { isKeptForFiction } from './madeUpNumbers.js';
import { comparable, valueDigest } from './MaskingCheckpointStore.js';

type Row = Record<string, unknown>;

/** What {@link ValuesSent} is given of a run. */
export interface ValuesSentOf {
  /** Whether something could write what the run sends on other records than its own. */
  copied: boolean;
  /** Of a run that carries on one that wrote, the lines kept beside its snapshots. */
  before?: () => AsyncIterable<readonly Row[]>;
}

const DIGEST = 8;

/** How many bits {@link DigestsSeen} is made of, and by how much a digest's 32 bits pass a place of them. */
const BITS = 2 ** 27;
const PAST = 5;

/** Three places drawn from a digest. */
function placesOf(digest: string): number[] {
  const drawn = Number.parseInt(digest, 16);
  return [drawn, Math.imul(drawn, 0x9e3779b1), Math.imul(drawn ^ (drawn >>> 15), 0x85ebca6b)].map(
    (one) => one >>> PAST,
  );
}

/**
 * Digests, in the same 16 MB for ten as for ten million: one it was given is
 * always found, and beside ten million, one in a hundred it was not is too.
 */
class DigestsSeen {
  private bits: Uint32Array | undefined;

  /** @returns Whether it was not there. */
  add(digest: string): boolean {
    const bits = (this.bits ??= new Uint32Array(BITS / 32));
    let added = false;
    for (const place of placesOf(digest)) {
      const [word, bit] = [place >>> 5, 1 << (place & 31)];
      added ||= (bits[word] & bit) === 0;
      bits[word] |= bit;
    }
    return added;
  }

  has(digest: string): boolean {
    const { bits } = this;
    return !!bits && placesOf(digest).every((at) => (bits[at >>> 5] & (1 << (at & 31))) !== 0);
  }
}

/** See the module's comment. */
export class ValuesSent {
  private readonly digests = new DigestsSeen();
  private begun = false;
  private told: Promise<boolean> | undefined;
  /** Whether what every run of the masking sent is held. */
  private whole = false;

  constructor(private readonly run: ValuesSentOf) {}

  /** The line to keep before an update of `rows` goes: the values no line holds yet. Undefined when there is nothing to say. */
  noting(rows: readonly Row[]): SinceLine | undefined {
    const first = !this.begun;
    this.begun = true;
    const { copied, before } = this.run;
    // Nothing copies them today: a run that carries this one on may find a trigger that does.
    if (!copied) return first && before ? { Id: '', made: '', whole: false } : undefined;
    let made = '';
    for (const row of rows) {
      for (const [field, value] of Object.entries(row)) {
        if (field === 'Id') continue;
        const digest = digestOf(value);
        if (this.digests.add(digest)) made += digest;
      }
    }
    const whole = first && !before ? { whole: true } : {};
    return made === '' && !('whole' in whole) ? undefined : { Id: '', made, ...whole };
  }

  /** Read what the runs before sent, once: {@link mayBe} tells nothing before that. */
  async read(): Promise<void> {
    this.told ??= this.readBefore();
    this.whole = await this.told;
  }

  private async readBefore(): Promise<boolean> {
    if (!this.run.before) return true;
    let whole: boolean | undefined;
    for await (const lines of this.run.before()) {
      for (const line of lines as unknown as readonly SinceLine[]) {
        if (typeof line.made !== 'string') continue;
        for (let at = 0; at < line.made.length; at += DIGEST) {
          this.digests.add(line.made.slice(at, at + DIGEST));
        }
        // One run that noted nothing is enough for the values not to be all there.
        if (line.whole !== undefined) whole = line.whole && whole !== false;
      }
    }
    return whole === true;
  }

  /** Whether a masking may have made this value up. Always, where a run noted nothing of what it sent. */
  mayBe(value: unknown): boolean {
    return !this.whole || this.digests.has(digestOf(value)) || bearsAMark(value);
  }
}

/** A digest of a value by its letters and digits: one put in capitals, or a number without its dots, has the same. */
function digestOf(value: unknown): string {
  const text = comparable(value);
  return valueDigest(text === null ? null : lettersAndDigits(text) || text);
}

const lettersAndDigits = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** What the methods of a masking leave in what they write: `mask`, `hash`, `fake`, an address made up. */
const MARKS: readonly RegExp[] = [
  /\*{3}/,
  /(?<![a-z0-9])(?:sha256|md5)[:-][0-9a-f]{8}/i,
  /(?<![a-z0-9])fake[_-][0-9a-f]{8}/i,
  /\.invalid(?![a-z0-9])/i,
];

/** The shape of a value, each letter an x and each digit a 0: what `preserve_format` writes. */
const SHAPE = /^[x0]{3,}$/;

/** A number with the area code no one is given, as a persona's phone has. */
const OF_NO_AREA = /^(?:00)?1?555\d{7}$/;

/** Whether a value shows, whole or in part, that a masking made it up. */
export function bearsAMark(value: unknown): boolean {
  const text = comparable(value);
  if (text === null) return false;
  return (
    MARKS.some((mark) => mark.test(text)) ||
    SHAPE.test(lettersAndDigits(text)) ||
    isKeptForFiction(Number(text)) ||
    numbersOf(text).some((one) => isFictionalNumber(one) || OF_NO_AREA.test(digitsOf(one))) ||
    holdsMadeUpName(text)
  );
}
