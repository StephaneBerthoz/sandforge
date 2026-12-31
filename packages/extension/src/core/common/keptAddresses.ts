/**
 * The addresses and the phone numbers a run gave, kept beside its journal for
 * the part that takes it up: that one gives each of them again wherever its
 * own is met.
 *
 * A run stopped between a record and the texts that write to it gave the two
 * another address: what names someone draws one, and the record they are takes
 * it, when both are written by one part of the run alone (`AddressBook`). A
 * number is drawn from a range so short that two of a run often meet, and the
 * second is drawn again (`ContactPointNeutralizer`).
 *
 * Each made-up one is kept under a digest drawn with the run's key: no
 * address nor number of the org is in the file, nor the id of a record. Its owner alone
 * reads it, and it goes with the key.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import * as z from 'zod';

import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../storage/ownerOnlyFiles.js';
import type { AddressBook, AddressKept } from './contactPointLists.js';

/** What gives those of a run, and goes on from those the parts before it gave. */
export type GivenBook = Pick<AddressBook, 'goOnFrom' | 'tell'>;

/** Several as one: what each gives goes in one file, where each finds its own. */
export function together(...books: readonly GivenBook[]): GivenBook {
  return {
    goOnFrom: (kept) => {
      const all = [...kept];
      for (const book of books) book.goOnFrom(all);
    },
    tell: (listener) => {
      for (const book of books) book.tell(listener);
    },
  };
}

/** Where the addresses of a run are kept. */
export interface AddressesPlace {
  read(): AddressKept[];
  /** Add `kept` after what is there; throws where the disk refuses it. */
  append(kept: readonly AddressKept[]): void;
}

const keptSchema = z.object({
  at: z.string().regex(/^[0-9a-f]{16}$/),
  made: z.string().max(320),
  of: z.string().max(64).optional(),
  ahead: z.literal(true).optional(),
});

/** One line of the file; none for a line that reads as no address, the last one of a run killed among them. */
function keptOf(line: string): AddressKept[] {
  if (line === '') return [];
  try {
    const kept = keptSchema.safeParse(JSON.parse(line));
    return kept.success ? [kept.data] : [];
  } catch {
    return [];
  }
}

/**
 * The addresses kept in the file at `file`, a line each.
 *
 * @param makeFolder - Whether its folder is made, its owner's alone, as the
 *   first is kept; otherwise it goes in the one there, left as it is.
 */
export function addressesFile(
  file: string,
  { makeFolder = false }: { makeFolder?: boolean } = {},
): AddressesPlace {
  /** Made once: one its owner closed since stays closed. */
  let made = !makeFolder;
  return {
    read: () => {
      try {
        return readFileSync(file, 'utf8').split('\n').flatMap(keptOf);
      } catch {
        return [];
      }
    },
    append: (kept) => {
      if (!made) makeOwnerOnlyDirSync(path.dirname(file));
      made = true;
      const lines = kept.map((one) => `${JSON.stringify(one)}\n`).join('');
      appendFileSync(file, lines, { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE });
    },
  };
}

/** The addresses kept in memory, of a run whose journal is. */
export function addressesInMemory(): AddressesPlace {
  const held: AddressKept[] = [];
  return {
    read: () => [...held],
    append: (kept) => {
      for (const one of kept) held.push(one);
    },
  };
}

/**
 * Have `book` go on from the addresses `place` keeps, and keep there those it
 * gives from here on.
 *
 * @param onRefused - Told once, as the disk refuses them: the run goes on, and
 *   a part that takes it up may give others.
 * @returns What keeps those given since: called before each call that writes them.
 */
export function keepAddresses(
  book: GivenBook,
  place: AddressesPlace,
  onRefused: (why: unknown) => void,
): () => void {
  book.goOnFrom(place.read());
  let pending: AddressKept[] = [];
  let refused = false;
  book.tell((one) => {
    if (!refused) pending.push(one);
  });
  return () => {
    if (pending.length === 0) return;
    const kept = pending;
    pending = [];
    try {
      place.append(kept);
    } catch (err: unknown) {
      refused = true;
      onRefused(err);
    }
  };
}
