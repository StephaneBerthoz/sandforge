/**
 * What a masking makes names, addresses and numbers up with, kept until
 * nothing of it is left to resume: its key, and the addresses it gave.
 *
 * A masking of whole objects drew both anew each time a window or a command
 * line took it up. Stopped between the cases and their contacts, the address
 * its resume wrote on a contact was not the one the first part had written in
 * the case that names it, and a number was another on each side of the stop.
 *
 * The key goes where that of a set of slices does (`runKeyStore.ts`): the
 * editor's secret storage, or a file its owner alone reads. The addresses go
 * in a file beside the journals of the maskings, each made-up one under a
 * digest drawn with the key: no address of the org, and no record's id. Both
 * go once the masking ended with nothing left, is given up, or can be resumed
 * no more; one whose values were kept first is gone with its snapshot.
 */

import { rmSync } from 'node:fs';
import * as path from 'node:path';

import type { AddressBook } from '../../core/common/contactPointLists.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { addressesFile, keepAddresses } from '../../core/common/keptAddresses.js';
import type { RunKeyStore } from './slices/runKeyStore.js';

/** What the file of a masking's addresses ends with. */
const ADDRESSES = '.addresses';

/** What it is given of the host. */
export interface MaskingDrawsDeps {
  /** Where the keys go; none in a host that keeps none. */
  keys: () => RunKeyStore | undefined;
  /** The folder of the maskings' journals; none in a host that keeps no backup on its disk. */
  folder: () => string | undefined;
  /** The maskings of a template on an org that did not end, by the run each carries on. */
  left: (orgId: string, templateId: string) => ReadonlyArray<{ id: string }>;
  log: (line: string) => void;
}

/** A masking, by the first run it carries on. */
export interface MaskingDrawn {
  id: string;
  orgId: string;
  templateId: string;
}

/** What a run says as it goes: see {@link MaskingDraws.begin}. */
export interface DrawsOfARun {
  /** Keep the addresses given since: before each call that writes them. */
  flush: () => void;
  /** Let go of what nothing is left to resume of, the run ended. */
  ended: () => Promise<void>;
}

/** See the module's comment. */
export class MaskingDraws {
  constructor(private readonly deps: MaskingDrawsDeps) {}

  /** The key kept of a masking, or of a set of slices; undefined when none reads. */
  async keyOf(id: string): Promise<string | undefined> {
    try {
      return await this.deps.keys()?.load(id);
    } catch (err: unknown) {
      this.warn(`the key of ${id} was not read`, err);
      return undefined;
    }
  }

  /** Keep the key a masking, or a set of slices, masks with. */
  async keep(id: string, key: string): Promise<void> {
    try {
      await this.deps.keys()?.save(id, key);
    } catch (err: unknown) {
      this.warn(`the key of ${id} was not kept, so only this window resumes it as it ran`, err);
    }
  }

  /** Let go of what is kept of a masking, or of a set of slices. */
  async drop(id: string): Promise<void> {
    try {
      const file = this.fileOf(id);
      if (file !== undefined) rmSync(file, { force: true });
      await this.deps.keys()?.delete(id);
    } catch (err: unknown) {
      this.warn(`what ${id} made its values up with was not deleted`, err);
    }
  }

  /**
   * Begin a run: the addresses the parts before it gave are given again, and
   * those it gives are kept.
   *
   * @param key - The key it masks with, to keep; absent for a set of slices,
   *   which keeps its own and lets it go as the set ends.
   */
  async begin(
    { id, orgId, templateId }: MaskingDrawn,
    book: AddressBook,
    key?: string,
  ): Promise<DrawsOfARun> {
    const file = this.fileOf(id);
    const flush =
      file === undefined
        ? () => undefined
        : keepAddresses(book, addressesFile(file, { makeFolder: true }), (why) =>
            this.warn(`the addresses ${id} gave were not kept: a resume may give others`, why),
          );
    if (key === undefined) return { flush, ended: async () => flush() };
    const before = this.leftOn(orgId, templateId);
    await this.keep(id, key);
    return {
      flush,
      ended: async () => {
        flush();
        const left = new Set(this.leftOn(orgId, templateId));
        for (const one of new Set([...before, id])) if (!left.has(one)) await this.drop(one);
      },
    };
  }

  private leftOn(orgId: string, templateId: string): string[] {
    return this.deps.left(orgId, templateId).map(({ id }) => id);
  }

  private fileOf(id: string): string | undefined {
    const folder = this.deps.folder();
    if (folder === undefined || !/^[\w-]{1,200}$/.test(id)) return undefined;
    return path.join(folder, `${id}${ADDRESSES}`);
  }

  private warn(what: string, err: unknown): void {
    this.deps.log(`[WARN] dataops:anonymize: ${what}: ${extractErrorMessage(err)}`);
  }
}
