/**
 * Whether the dataset a load wrote is still the one in its folder: what a
 * verification of that load may check it by, and what it says when it is not.
 */

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { frozenDatasetDigest } from './datasetDigest.js';

/** What a verification says of a dataset that is no longer the one the load wrote. */
export interface DatasetSince {
  /** Before it judges the load. */
  said: string;
  /** In the verdict, as its presence check. */
  unchecked: string;
}

/** A dataset extracted again into the load's folder. */
const EXTRACTED_AGAIN: DatasetSince = {
  said:
    'The dataset was extracted again since this load: the load is verified by its counting ' +
    'contract alone, its presence keys and person accounts are not checked, and the new ' +
    "dataset's manifest is left as it is. Load the new dataset to verify it.",
  unchecked:
    'Not checked: the dataset was extracted again since this load, so its presence keys and ' +
    'person accounts cannot be checked. Load the new dataset to verify it.',
};

/** A folder that holds no finished dataset any more. */
const NOT_THERE: DatasetSince = {
  said:
    'The dataset this load wrote is no longer in its folder — an extraction started there ' +
    'since did not end, or the dataset was moved: the load is verified by its counting contract ' +
    'alone, and its presence keys and person accounts are not checked.',
  unchecked:
    'Not checked: the dataset this load wrote is no longer in its folder — an extraction started ' +
    'there since did not end, or the dataset was moved —, so its presence keys and person ' +
    'accounts cannot be checked. Run the extraction again, then load the new dataset to verify it.',
};

/**
 * What became of the dataset a load read from `datasetDir`; undefined when it
 * is the one the load read, when the load kept no digest to tell it by, or
 * when it cannot be read, which its read then says.
 *
 * An extraction takes the manifest away first and writes it last. Stopped
 * between the two, it had a verification of the load before it answer that no
 * dataset was found, though the load's own counting contract was there.
 */
export async function datasetSince(load: {
  datasetDir: string;
  datasetDigest?: string;
}): Promise<DatasetSince | undefined> {
  const manifest = await fs
    .stat(path.join(load.datasetDir, 'manifest.json'))
    .catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? 'gone' : undefined));
  if (manifest === 'gone') return NOT_THERE;
  if (load.datasetDigest === undefined) return undefined;
  const now = await frozenDatasetDigest(load.datasetDir).catch(() => undefined);
  return now !== undefined && now !== load.datasetDigest ? EXTRACTED_AGAIN : undefined;
}
