/**
 * Persistence of the retained-ID list in the sas: the selection contains
 * source-org record IDs, so it must live outside the repo —
 * versioned, it would form a real↔anonymized correspondence table.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { FrozenRootsNotRead } from '@sandforge/shared';
import { SasPathGuard } from './SasPathGuard.js';
import type { CoverageSelectionResult } from './CoverageMatrixSelector.js';
import { SAS_FILE_WRITE, makeSasFolder } from './sasFolder.js';

/** File name of the selection inside the sas directory. */
export const SELECTION_FILE_NAME = 'selection.json';

/** What a selection was made of: the org its roots are records of, and their object. */
export interface SelectionSource {
  /** The registered id of the source org. */
  sourceOrgId: string;
  /** The root object of the configuration. */
  rootObject: string;
}

/** Envelope of the persisted selection file. Its source is absent from a file written before it was kept. */
export interface SelectionFile extends Partial<SelectionSource> {
  /** Envelope format version. */
  fileVersion: 1;
  selection: CoverageSelectionResult;
}

/**
 * Thrown when the selection kept is no selection of the step's source: made
 * in another org or of another root object, or none of its root records is
 * there to read. Extracted all the same, it wrote a dataset of no record over
 * the one frozen before, and said it had succeeded.
 */
export class SelectionRefusedError extends Error {
  constructor(
    message: string,
    readonly code: 'SELECTION_OF_ANOTHER_SOURCE' | 'SELECTION_ROOTS_GONE',
    /** What the refusal names, for the panel to word it in the interface language. */
    readonly params: Record<string, string | number>,
  ) {
    super(message);
    this.name = 'SelectionRefusedError';
  }
}

/**
 * Write the selection result to `<sasDir>/selection.json`. The write is
 * asynchronous: it runs on the extension host, where a synchronous one
 * holds the extension host.
 *
 * @param source - What the selection was made of, which the next steps are held to.
 * @returns The absolute path written.
 */
export async function writeSelectionToSas(
  sasDir: string,
  selection: CoverageSelectionResult,
  guard?: SasPathGuard,
  source?: SelectionSource,
): Promise<string> {
  const effectiveGuard = guard ?? new SasPathGuard();
  const dir = effectiveGuard.assertOutsideRepo(sasDir);
  await makeSasFolder(dir);
  const filePath = effectiveGuard.assertOutsideRepo(path.join(dir, SELECTION_FILE_NAME));
  const envelope: SelectionFile = { fileVersion: 1, ...source, selection };
  await fs.writeFile(filePath, `${JSON.stringify(envelope, null, 2)}\n`, SAS_FILE_WRITE);
  return filePath;
}

/** Read the selection file of the sas, its envelope with it. */
async function readSelectionFile(sasDir: string, guard?: SasPathGuard): Promise<SelectionFile> {
  const effectiveGuard = guard ?? new SasPathGuard();
  const filePath = effectiveGuard.assertOutsideRepo(path.join(sasDir, SELECTION_FILE_NAME));
  const payload: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
  if (
    typeof payload !== 'object' ||
    payload === null ||
    (payload as SelectionFile).fileVersion !== 1 ||
    typeof (payload as SelectionFile).selection !== 'object'
  ) {
    throw new Error(`Invalid selection file at ${filePath} (expected fileVersion 1)`);
  }
  return payload as SelectionFile;
}

/**
 * Read a persisted selection from the sas. The extraction phase injects
 * these IDs into its queries at execution time: no hard-coded IDs in
 * templates — values come from the sas.
 */
export async function readSelectionFromSas(
  sasDir: string,
  guard?: SasPathGuard,
): Promise<CoverageSelectionResult> {
  return (await readSelectionFile(sasDir, guard)).selection;
}

/**
 * The selection kept in the sas, for a step that reads its roots in an org.
 *
 * @param nameOf - An org as a message names it, by its registered id.
 * @throws {SelectionRefusedError} `SELECTION_OF_ANOTHER_SOURCE`, when the file
 *   says it was made in another org or of another root object. One that does
 *   not say is taken, and {@link rootsNotReadOf} judges what it reads.
 */
export async function readSelectionFor(
  sasDir: string,
  wanted: SelectionSource,
  nameOf: (orgId: string) => string,
  guard?: SasPathGuard,
): Promise<CoverageSelectionResult> {
  const { sourceOrgId, rootObject, selection } = await readSelectionFile(sasDir, guard);
  if (sourceOrgId !== undefined && sourceOrgId !== wanted.sourceOrgId) {
    const here = nameOf(wanted.sourceOrgId);
    const there = nameOf(sourceOrgId);
    // Its name is its Organization Id where nothing else is known of it, on a
    // command line above all: sf takes that Id for no org.
    const unnamed = there === sourceOrgId;
    throw new SelectionRefusedError(
      `The selection kept was made in ${unnamed ? `another org (Organization Id ${there})` : there}, ` +
        `not in ${here}, and its root records are that org's. Nothing was written. Run the ` +
        `selection again in ${here}, or ` +
        (unnamed
          ? 'give the org it was made in as the source, by its alias: "sf org list" shows the ' +
            'Organization Id beside each.'
          : `name ${there} as the source.`),
      'SELECTION_OF_ANOTHER_SOURCE',
      { selectionOrgId: sourceOrgId },
    );
  }
  if (rootObject !== undefined && rootObject !== wanted.rootObject) {
    throw new SelectionRefusedError(
      `The selection kept was made of ${rootObject} records, and rootObject is now ` +
        `${wanted.rootObject} in the configuration. Nothing was written. Run the selection again.`,
      'SELECTION_OF_ANOTHER_SOURCE',
      { selectionObject: rootObject, rootObject: wanted.rootObject },
    );
  }
  return selection;
}

/**
 * How many of a selection's root records an extraction did not read, of how
 * many; `undefined` when it read them all.
 *
 * @throws {SelectionRefusedError} `SELECTION_ROOTS_GONE`, when it read none:
 *   the dataset would hold no dossier.
 */
export function rootsNotReadOf(
  rootRecordIds: readonly string[],
  rootObject: string,
  objects: ReadonlyArray<{
    objectApiName: string;
    records: ReadonlyArray<{ sourceId: string }>;
  }>,
): FrozenRootsNotRead | undefined {
  const read = new Set(
    objects.find((o) => o.objectApiName === rootObject)?.records.map((r) => r.sourceId),
  );
  const of = rootRecordIds.length;
  const missing = rootRecordIds.filter((id) => !read.has(id)).length;
  if (missing === 0) return undefined;
  if (missing === of) {
    throw new SelectionRefusedError(
      `None of the ${of} root record(s) the selection kept could be read: deleted since, no ` +
        'longer seen by this user, or records of another org. Nothing was written, and a ' +
        'dataset frozen before is kept. Run the selection again.',
      'SELECTION_ROOTS_GONE',
      { roots: of },
    );
  }
  return { missing, of };
}
