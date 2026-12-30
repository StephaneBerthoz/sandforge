/**
 * The other folders a line names, where `sandforge dataops --store` keeps
 * maskings.
 *
 * What gives values back tells the maskings left stopped on the org, or their
 * resume leaves those records in clear and says it is done. They were looked
 * for in one folder, the one `sandforge dataops` keeps them in when its line
 * names none: a masking made with `--store <folder>` was not seen, and nothing
 * said so. A removal of a Sync run, a rewind, its undo, the undo of an
 * emptying, a restore and a pipeline take the others by a flag of its own,
 * `--store` naming their own folder there.
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { everyMaskingTold, type MaskingsTold } from '../src/modules/dataops/maskingsTold.js';
import { defaultBackupStoreOf } from './backupStore.js';
import { refuseLineFor } from './commandLine.js';
import { typedWord } from './invocation.js';
import { maskingsOfStore, type OrgPutBack } from './maskingsOfStore.js';
import { ownOptionWords } from './relayWords.js';

/** Names one more folder the maskings left stopped are looked for in; may be given several times. */
export const MASKING_STORE = '--masking-store';

/** What a line gives of {@link MASKING_STORE}. */
export interface MaskingStoresArgs {
  /** The folders it names, absolute, each once; absent when it names none. */
  maskingStores?: string[];
}

/**
 * The folders a line names with {@link MASKING_STORE}. One that keeps no
 * snapshot list is no store of `sandforge dataops`: taken without a word, the
 * masking it was meant for would not be told, so the line is refused, exit 2.
 *
 * @param args - The line after the program and the script, its flags read.
 */
export function maskingStoreArgsOf(args: readonly string[]): MaskingStoresArgs {
  const stores = new Set<string>();
  for (const [at, word] of args.entries()) {
    if (word !== MASKING_STORE) continue;
    const named = args[at + 1];
    if (named === undefined || named.startsWith('--')) {
      refuseLineFor(`${MASKING_STORE} wants a value. Nothing was run.`);
      continue;
    }
    const store = resolve(named);
    if (!existsSync(join(store, 'snapshots.json'))) {
      refuseLineFor(
        `${MASKING_STORE} ${typedWord(named)} is no folder sandforge dataops keeps its maskings ` +
          'in: give the one its --store named. Nothing was run.',
      );
    }
    stores.add(store);
  }
  return stores.size > 0 ? { maskingStores: [...stores] } : {};
}

/** Where a restore looks without {@link MASKING_STORE}, as its `--help` says it. */
export const MASKING_OF_A_RESTORE =
  'It\n                         goes with --restore, which reads its own --store too';

/**
 * What `--help` says of {@link MASKING_STORE}.
 *
 * @param act - What gives values back: "the removal".
 * @param own - The folder it reads without it, in words.
 */
export function maskingHelp(
  act: string,
  own = 'It\n                         reads the folder dataops uses by default without it',
): string {
  return `  ${MASKING_STORE} <dir>
                         a folder sandforge dataops keeps maskings in, the one
                         its --store named: a masking left stopped there is
                         told of the values ${act} gives
                         back, and masks them again once resumed. ${own}.
                         Repeat it for several; one that is no store of dataops
                         is refused, exit 2
`;
}

/** {@link maskingsOfStore} of each folder, told as one. */
function told(
  stores: readonly string[],
  org: OrgPutBack,
  say: (line: string) => void,
): MaskingsTold | undefined {
  return everyMaskingTold(stores.map((store) => maskingsOfStore(org, say, store)));
}

/** Where an act that gives values back looks for the maskings left stopped, and what it says of it. */
export class MaskingStores {
  /** The folders read, absolute, each once: the command's own first, then those its line names. */
  readonly read: string[];

  /**
   * @param own - The one `sandforge dataops` uses when its line names none, or
   *   the `--store` of a restore.
   */
  constructor({ maskingStores = [] }: MaskingStoresArgs, own: string = defaultBackupStoreOf()) {
    this.read = [...new Set([own, ...maskingStores].map((store) => resolve(store)))];
  }

  /**
   * The maskings left stopped on an org in each folder read, told as one.
   *
   * @param say - Where a store that does not read is said.
   */
  on(org: OrgPutBack, say: (line: string) => void): MaskingsTold | undefined {
    return told(this.read, org, say);
  }

  /** The same of the folders beside the command's own, for a restore, which reads its own itself. */
  beside(org: OrgPutBack, say: (line: string) => void): MaskingsTold | undefined {
    return told(this.read.slice(1), org, say);
  }

  /**
   * What an act says of where it looks, when that is one folder alone: a line,
   * or none.
   *
   * @param givesBack - Whether it gives a value back: nothing is said otherwise.
   */
  lines(givesBack = true): string[] {
    if (!givesBack || this.read.length > 1) return [];
    return [
      `  a masking left stopped is looked for in ${this.read.join('')} alone: one kept in another ` +
        `folder is told of the values given back with ${ownOptionWords(MASKING_STORE)} <folder>`,
    ];
  }

  /** The same for `--json`: the folders read. */
  json(givesBack = true): { maskingStores?: string[] } {
    return givesBack ? { maskingStores: this.read } : {};
  }
}
