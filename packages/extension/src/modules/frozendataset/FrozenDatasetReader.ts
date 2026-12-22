/**
 * Reads back what FrozenDatasetWriter wrote, for a load, its preview or a
 * verification, and holds a dataset about to be loaded to what its manifest
 * counts.
 *
 * Every file of `data/` is one object. One missing — a copy cut short, a
 * folder pulled half way, an extraction stopped between two files by a
 * version that wrote the manifest first — left a dataset that read as a
 * smaller one, and loaded as whole.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { PLATFORM_RECORDS_FILE_NAME } from './FrozenDatasetWriter.js';
import type { SasPathGuard } from './SasPathGuard.js';
import { parseManifest, type FrozenManifest } from './manifest.js';
import type {
  FrozenDataset,
  FrozenObjectData,
  FrozenRecordTypeRef,
  PersonContactLink,
} from './types.js';

/** An object whose data file holds fewer records than the manifest counts. */
export interface ShortObject {
  objectApiName: string;
  /** The records its file holds, none when it has no file. */
  held: number;
  /** The records the manifest counts of it. */
  counted: number;
}

/** How many of the short objects a refusal names. */
const SHORT_NAMED = 5;

/** The short objects by name, each with what it holds of what it is counted: `Case 0/12`. */
function namesOf(short: readonly ShortObject[]): string {
  const more = short.length - SHORT_NAMED;
  return (
    short
      .slice(0, SHORT_NAMED)
      .map((object) => `${object.objectApiName} ${object.held}/${object.counted}`)
      .join(', ') + (more > 0 ? `, +${more}` : '')
  );
}

/** Thrown for a dataset whose files hold less than its manifest counts. */
export class DatasetIncompleteError extends Error {
  readonly code = 'DATASET_INCOMPLETE';
  /** What it names beside its message: the short objects, for the panel to word it. */
  readonly params: { objects: string };

  constructor(dir: string, short: readonly ShortObject[]) {
    const objects = namesOf(short);
    super(
      `The frozen dataset at ${dir} is not whole: its files hold fewer records than its ` +
        `manifest counts (${objects}). Nothing was written. Put back the files it lost, or run ` +
        'the extraction again (frozen:extract).',
    );
    this.name = 'DatasetIncompleteError';
    this.params = { objects };
  }
}

/** Whether a file or a folder is there. */
async function isThere(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * The dataset frozen in `datasetDir` and its manifest.
 *
 * @throws When `datasetDir` holds no manifest: nothing was frozen there, or
 *   the extraction that wrote there stopped before its end.
 */
export async function readFrozenDataset(
  datasetDir: string,
  guard: SasPathGuard,
): Promise<{ dataset: FrozenDataset; manifest: FrozenManifest }> {
  const dir = guard.assertOutsideRepo(datasetDir);
  const manifestPath = guard.assertOutsideRepo(path.join(dir, 'manifest.json'));
  if (!(await isThere(manifestPath))) {
    throw new Error(
      `No frozen dataset found at ${dir} — run a selection (frozen:select) then an ` +
        'extraction (frozen:extract) first.',
    );
  }
  const manifest = parseManifest(JSON.parse(await fs.readFile(manifestPath, 'utf8')));

  const objects: FrozenObjectData[] = [];
  const dataDir = guard.assertOutsideRepo(path.join(dir, 'data'));
  if (await isThere(dataDir)) {
    for (const file of (await fs.readdir(dataDir)).sort()) {
      if (!file.endsWith('.json')) continue;
      const filePath = guard.assertOutsideRepo(path.join(dataDir, file));
      const payload = JSON.parse(await fs.readFile(filePath, 'utf8')) as FrozenObjectData;
      objects.push({ objectApiName: payload.objectApiName, records: payload.records });
    }
  }

  const readOptional = async <T>(name: string, fallback: T): Promise<T> => {
    const filePath = guard.assertOutsideRepo(path.join(dir, name));
    if (!(await isThere(filePath))) return fallback;
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as T;
  };
  const recordTypes = await readOptional<Record<string, FrozenRecordTypeRef[]>>(
    'record-types.json',
    {},
  );
  const personContactSidecar = await readOptional<PersonContactLink[]>(
    'personcontact-sidecar.json',
    [],
  );
  const platformRecords = await readOptional<{ standardPricebook?: string }>(
    PLATFORM_RECORDS_FILE_NAME,
    {},
  );

  return {
    dataset: {
      datasetVersion: manifest.version,
      objects,
      recordTypes,
      personContactSidecar,
      ...(platformRecords.standardPricebook
        ? { standardPricebook: platformRecords.standardPricebook }
        : {}),
    },
    manifest,
  };
}

/**
 * The dataset frozen in `datasetDir`, whole: what a load writes and its
 * preview counts. An object the manifest does not count is taken as it is,
 * and one left out for its files, which early manifests counted, is not
 * missed.
 *
 * @throws {DatasetIncompleteError} When a data file is missing or short.
 */
export async function readWholeDataset(
  datasetDir: string,
  guard: SasPathGuard,
): Promise<{ dataset: FrozenDataset; manifest: FrozenManifest }> {
  const read = await readFrozenDataset(datasetDir, guard);
  const { volumetry, coverage } = read.manifest;
  const leftOut = new Set(coverage?.filesLeftOut ?? []);
  const held = new Map(read.dataset.objects.map((o) => [o.objectApiName, o.records?.length ?? 0]));
  const short = Object.entries(volumetry.measured).flatMap(([objectApiName, counted]) => {
    const holds = held.get(objectApiName) ?? 0;
    return holds < counted && !leftOut.has(objectApiName)
      ? [{ objectApiName, held: holds, counted }]
      : [];
  });
  if (short.length > 0) throw new DatasetIncompleteError(datasetDir, short);
  return read;
}
