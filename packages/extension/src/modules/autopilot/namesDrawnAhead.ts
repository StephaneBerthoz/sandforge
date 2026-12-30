/**
 * The names a run made up for people before their own record came: a text that
 * names them, the case of a contact, is masked before the contact is, and
 * their record then takes the name the text was given.
 *
 * A masking in slices forgets the people of a slice as it ends, and a resume
 * starts with none. Both drew the contact of a case again, whose first name
 * was given by then, and the record took another: "Sam called" on the case of
 * Reese. What is kept is the name alone, by where it sits among the names a
 * persona draws from, and the name of the company drawn with it, which an
 * account takes, under four bytes of a digest of the record's id: it goes into
 * the checkpoint with how many times each name was given, whatever the key of
 * the run that resumes.
 *
 * It keeps as many as there are names. Past them no draw can give a name no
 * one has, so whoever it does not hold takes one that depends on nothing given
 * before, the same ahead and on their record: it is picked with a key of its
 * own, drawn one way from the run's, which goes into the checkpoint too and
 * says nothing of the values the run's key hashes.
 */

import { createHash, createHmac } from 'node:crypto';

/** A name drawn ahead of its record. */
export interface NameDrawnAhead {
  /** Where it sits among the names a persona draws from. */
  name: number;
  /** How many records were given it before this one: its address says it. */
  before: number;
  /**
   * Where the company's name sits among those a persona gives one; absent from
   * what was written before it was kept.
   */
  company?: number;
}

/** The bytes of the key of the names past the bound, zeros while there is none. */
const KEY_BYTES = 32;

/**
 * The bytes of one name: the digest of the record's id, the name, and two for
 * how many had it before with, in their four highest bits, the company's name,
 * counted from one: none there says none, as what was written before has it.
 * There are ten names, and room for fifteen.
 */
const NAME_BYTES = 8;

/** The bits that say how many had a name before. */
const COUNT_BITS = 12;

/** The most they say. */
const COUNT_MOST = 2 ** COUNT_BITS - 1;

/** What a name is kept as, with its company's where it has one. */
const kept = (name: number, before: number, company: number | undefined): NameDrawnAhead => ({
  name,
  before,
  ...(company !== undefined && company >= 0 ? { company } : {}),
});

/** What a record's name is kept under. */
function digestOf(recordId: string): number {
  return createHash('sha256').update(recordId).digest().readUInt32BE(0);
}

/** The names a run drew ahead of their record: see the module's comment. */
export class NamesDrawnAhead {
  private readonly drawn = new Map<number, NameDrawnAhead>();

  private keyPastMost: string | undefined;

  /** @param most - The most names it keeps: as many as there are to draw. */
  constructor(private readonly most: number) {}

  /** The most bytes {@link written} gives. */
  get bytesMost(): number {
    return KEY_BYTES + this.most * NAME_BYTES;
  }

  /** The name drawn for a record ahead of it, if one was and is kept. */
  of(recordId: string): NameDrawnAhead | undefined {
    return this.drawn.size === 0 ? undefined : this.drawn.get(digestOf(recordId));
  }

  /** Keep the name drawn for a record ahead of it. */
  keep(recordId: string, { name, before, company }: NameDrawnAhead): void {
    this.drawn.set(digestOf(recordId), kept(name, Math.min(before, COUNT_MOST), company));
  }

  /**
   * The key that picks the name of a record it holds none for, once it is full
   * and one more was to be drawn ahead; undefined before, where a name is
   * drawn among those not given.
   *
   * @param ahead - Whether the name is drawn ahead of its record.
   * @param key - The run's key.
   */
  keyPast(ahead: boolean, key: string): string | undefined {
    if (ahead && this.drawn.size >= this.most) {
      this.keyPastMost ??= createHmac('sha256', key).update('names drawn ahead').digest('hex');
    }
    return this.keyPastMost;
  }

  /** All it holds, for a run that carries on from this one; nothing when it holds none. */
  written(): Buffer {
    if (this.drawn.size === 0) return Buffer.alloc(0);
    const bytes = Buffer.alloc(KEY_BYTES + this.drawn.size * NAME_BYTES);
    if (this.keyPastMost !== undefined) bytes.write(this.keyPastMost, 0, 'hex');
    let at = KEY_BYTES;
    for (const [digest, { name, before, company = -1 }] of this.drawn) {
      bytes.writeUInt32LE(digest, at);
      bytes.writeUInt16LE(name, at + 4);
      bytes.writeUInt16LE(((company + 1) << COUNT_BITS) | before, at + 6);
      at += NAME_BYTES;
    }
    return bytes;
  }

  /**
   * Take what another run's {@link written} gave.
   *
   * @returns Whether it could: false, changing nothing, for anything else.
   */
  takeFrom(bytes: Buffer): boolean {
    if (bytes.length === 0) return true;
    const names = (bytes.length - KEY_BYTES) / NAME_BYTES;
    if (!Number.isInteger(names) || names < 1 || names > this.most) return false;
    const read = new Map<number, NameDrawnAhead>();
    for (let at = KEY_BYTES; at < bytes.length; at += NAME_BYTES) {
      const name = bytes.readUInt16LE(at + 4);
      if (name >= this.most) return false;
      const last = bytes.readUInt16LE(at + 6);
      read.set(bytes.readUInt32LE(at), kept(name, last & COUNT_MOST, (last >> COUNT_BITS) - 1));
    }
    for (const [digest, drawn] of read) this.drawn.set(digest, drawn);
    const key = bytes.subarray(0, KEY_BYTES);
    if (key.some((byte) => byte !== 0)) this.keyPastMost = key.toString('hex');
    return true;
  }

  /** Forget them all. */
  clear(): void {
    this.drawn.clear();
    this.keyPastMost = undefined;
  }
}
