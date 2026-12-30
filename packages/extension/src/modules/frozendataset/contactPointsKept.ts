/**
 * The real addresses and numbers a dataset frozen by an earlier version holds
 * in a field it kept without a rule.
 *
 * Such a field was taken to hold words of the schema, and kept as read: an
 * email's `ValidatedFromAddress`, a restricted picklist by its describe, holds
 * the address the email was sent from. The dataset is made to be shared, and
 * its control passed: whoever opens it is told, with the field and the way
 * out, to extract it again.
 *
 * A manifest that says what the extraction emptied of those fields
 * (`coverage.valuesNotKept`, even of none) is of a dataset that holds none of
 * them, and nothing of it is read.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { VALIDATED_SENDER, type FrozenContactPointsKept } from '@sandforge/shared';
import { reachesSomeone } from './schemaWords.js';
import type { SasPathGuard } from './SasPathGuard.js';
import type { FrozenManifest } from './manifest.js';
import type { FrozenDataset, FrozenObjectData } from './types.js';

/**
 * The fields of a dataset kept without a rule and looked at by no control, by
 * object: those its manifest names, or the one field known to hold addresses
 * for a manifest written before it named them.
 */
function fieldsToLookAt(manifest: Pick<FrozenManifest, 'coverage'>): Map<string, string[]> {
  const { coverage } = manifest;
  const byObject = new Map<string, string[]>();
  if (coverage?.valuesNotKept !== undefined) return byObject;
  for (const key of coverage?.keptWithoutARule ?? [`EmailMessage.${VALIDATED_SENDER}`]) {
    const dot = key.indexOf('.');
    const objectApiName = key.slice(0, dot);
    byObject.set(objectApiName, [...(byObject.get(objectApiName) ?? []), key.slice(dot + 1)]);
  }
  return byObject;
}

/** Those of one object's records, in the fields named. */
function keptIn(object: FrozenObjectData, fields: readonly string[]): FrozenContactPointsKept[] {
  return fields.flatMap((name) => {
    const field = `${object.objectApiName}.${name}`;
    const counts = { email: 0, phone: 0 };
    for (const record of object.records ?? []) {
      const value = record.fields?.[name];
      const kind = typeof value === 'string' ? reachesSomeone(value) : undefined;
      if (kind !== undefined) counts[kind] += 1;
    }
    return (['email', 'phone'] as const)
      .filter((kind) => counts[kind] > 0)
      .map((kind) => ({ field, kind, values: counts[kind] }));
  });
}

/** As a page, a plan or a report says them: nothing said of a dataset that holds none. */
export interface ContactPointsSaid {
  contactPointsKept?: FrozenContactPointsKept[];
}

function said(contactPointsKept: FrozenContactPointsKept[]): ContactPointsSaid {
  return contactPointsKept.length > 0 ? { contactPointsKept } : {};
}

/**
 * Those of a dataset already read: what a load and its preview say. None of a
 * checkpoint replayed, which has no manifest and whose contact points are
 * neutralised as it is converted.
 */
export function contactPointsKeptIn(
  dataset: Pick<FrozenDataset, 'objects'>,
  manifest: Pick<FrozenManifest, 'coverage'> | undefined,
): ContactPointsSaid {
  if (manifest === undefined) return {};
  const fields = fieldsToLookAt(manifest);
  return said(
    dataset.objects.flatMap((object) => keptIn(object, fields.get(object.objectApiName) ?? [])),
  );
}

/**
 * Those of the dataset frozen in `datasetDir`, for what reads its manifest
 * alone: the page, `frozen status` and `frozen rules`. It opens the files of
 * the objects concerned, and none for a dataset frozen since; an object whose
 * file cannot be read is named, never taken for one that holds none.
 */
export async function contactPointsKeptAt(
  datasetDir: string,
  manifest: Pick<FrozenManifest, 'coverage'>,
  guard: SasPathGuard,
): Promise<ContactPointsSaid & { contactPointsUnread?: string[] }> {
  const kept: FrozenContactPointsKept[] = [];
  const unread: string[] = [];
  for (const [objectApiName, fields] of fieldsToLookAt(manifest)) {
    const file = guard.assertOutsideRepo(path.join(datasetDir, 'data', `${objectApiName}.json`));
    try {
      const object = JSON.parse(await fs.readFile(file, 'utf8')) as FrozenObjectData;
      kept.push(...keptIn({ ...object, objectApiName }, fields));
    } catch (err: unknown) {
      // No file: the dataset holds no record of it. Of any other, nothing says
      // that it holds none.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unread.push(objectApiName);
    }
  }
  return { ...said(kept), ...(unread.length > 0 ? { contactPointsUnread: unread } : {}) };
}
