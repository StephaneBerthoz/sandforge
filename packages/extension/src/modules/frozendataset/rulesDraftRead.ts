/**
 * What a draft of the rules reads of the source org: each object's describe,
 * and how the org classifies its fields. Nothing of what the records hold.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification.js';
import type { DraftObject } from './rulesDraft.js';
import type { RuleSchemaField } from './rulesFile.js';

/** The source org's reads a draft goes through. */
export interface DraftReads {
  /** The object's fields, as the source's describe gives them; the session keeps them. */
  describe(objectApiName: string): Promise<readonly RuleSchemaField[]>;
  /**
   * How the org classifies the fields of some objects (`readOrgClassification`):
   * a person account's fields of Account take their Contact fields' own.
   */
  classify(objectApiNames: readonly string[]): Promise<OrgClassificationRead>;
}

/** What the org said of the objects of a draft, and the Tooling requests it took. */
export interface DraftObjectsRead {
  objects: DraftObject[];
  toolingRequests: number;
}

/**
 * Read what a draft needs of each object: its describe, and its
 * classification in one read of them all. An object the org will not
 * describe is drafted with no field, and one whose classification it will
 * not read from the detector alone: each says the org's answer.
 *
 * @param reads - The source org's reads.
 * @param objectApiNames - The objects, in the order the draft lists them.
 */
export async function readDraftObjects(
  reads: DraftReads,
  objectApiNames: readonly string[],
): Promise<DraftObjectsRead> {
  const names = [...new Set(objectApiNames)];
  let classification: OrgClassificationRead;
  try {
    classification = await reads.classify(names);
  } catch (err: unknown) {
    const refused = extractErrorMessage(err);
    classification = {
      objects: new Map(names.map((name) => [name, { fields: new Map(), refused }])),
      requests: 0,
    };
  }
  const objects: DraftObject[] = [];
  for (const objectApiName of names) {
    const classified = classification.objects.get(objectApiName);
    let fields: readonly RuleSchemaField[] = [];
    let refused = classified?.refused ?? (classified ? undefined : 'The org did not answer.');
    try {
      fields = await reads.describe(objectApiName);
    } catch (err: unknown) {
      refused = extractErrorMessage(err);
    }
    objects.push({
      objectApiName,
      fields,
      classified: classified?.fields ?? new Map(),
      ...(refused !== undefined ? { refused } : {}),
    });
  }
  return { objects, toolingRequests: classification.requests };
}
