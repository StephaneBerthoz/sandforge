/**
 * How the org classifies the fields a replay masks (Compliance
 * Categorization, Data Sensitivity Level), read where it can be: kept by the
 * take, or read in the other org, or not at all.
 *
 * A replay is where a Partial Copy's, a Full's or a Staging sandbox's records
 * leave their org, and that org is often gone by then: refreshed, expired, a
 * teammate's. So the take of an org that may hold real data reads how the org
 * classifies the fields it keeps (`readOrgClassification`: one Tooling
 * request for ten objects, Contact once more behind person accounts) and
 * keeps it in the replay annex. A take of a scratch org, a Developer Edition
 * or a Developer sandbox does not pay the read: its checkpoint replays
 * unmasked unless asked.
 *
 * A replay that masks reads, for each object, the classification the take
 * kept; for an object it kept none of — a checkpoint taken before 1.87, or
 * one of an org that holds no real data —, the other org's: a sandbox of the
 * same production carries the same metadata. Where neither answers, the
 * object is masked by the detector alone, and the summary says so, with why.
 *
 * Names and the org's own words only: no value is read.
 */

import type {
  CheckpointOrg,
  CheckpointReplayClassification,
  CheckpointReplaySummary,
  OrgFieldClassification,
} from '@sandforge/shared';
import {
  OBJECTS_PER_STATEMENT,
  type ToolingRead,
} from '../../../core/precheck/fieldDefinitions.js';
import {
  readOrgClassification,
  type ObjectClassification,
} from '../../../core/precheck/readOrgClassification.js';
import { clipped } from './replayAnnex.js';
import { sourceDataOf } from './replaySourceGuard.js';

// ─── At the take ─────────────────────────────────────────────────────────────

/**
 * Whether a take of the org reads its classification: of an org that may hold
 * real data alone — a Partial Copy, a Full, a Staging sandbox, or a sandbox
 * that does not say —, whose checkpoint replays masked only.
 */
export function takeReadsClassification(
  org: Pick<CheckpointOrg, 'tier' | 'dataStorageMaxMB' | 'staging'>,
): boolean {
  return sourceDataOf(org).kind !== 'free';
}

/**
 * The requests the read sends, as a take's estimate counts them before it:
 * one statement for ten objects, and one more for Contact when Account holds
 * a person account's fields and Contact is not among the objects.
 */
export function classificationCalls(
  objectApiNames: readonly string[],
  personAccounts: boolean,
): number {
  const objects = new Set(objectApiNames.map((name) => name.toLowerCase()));
  if (objects.size === 0) return 0;
  const behindPersonAccounts = personAccounts && objects.has('account') && !objects.has('contact');
  return Math.ceil(objects.size / OBJECTS_PER_STATEMENT) + (behindPersonAccounts ? 1 : 0);
}

/** An object a take keeps, and the fields its snapshot holds. */
export interface HeldFields {
  objectApiName: string;
  fields: readonly string[];
}

/**
 * How the org classifies the fields the checkpoint holds, as its annex keeps
 * it: per object answered, the fields held that its classification
 * designates as personal, by their API names as the describe gives them; per
 * object refused, the org's words. A refusal never stops the take.
 *
 * @returns The classification, and the Tooling requests it sent.
 */
export async function readCheckpointClassification(
  read: ToolingRead,
  objects: readonly HeldFields[],
): Promise<{ classification: CheckpointReplayClassification; requests: number }> {
  const answer = await readOrgClassification(
    read,
    objects.map((object) => object.objectApiName),
  );
  const classification: CheckpointReplayClassification = { objects: [], refused: [] };
  for (const object of objects) {
    const read = answer.objects.get(object.objectApiName);
    if (read === undefined || read.refused !== undefined) {
      classification.refused.push({
        objectApiName: object.objectApiName,
        message: clipped(read?.refused ?? 'The org did not answer for this object.'),
      });
      continue;
    }
    const fields: Record<string, OrgFieldClassification> = {};
    for (const name of object.fields) {
      const classified = read.fields.get(name.toLowerCase());
      if (classified !== undefined) fields[name] = classified.classification;
    }
    classification.objects.push({ objectApiName: object.objectApiName, fields });
  }
  return { classification, requests: answer.requests };
}

// ─── At the replay ───────────────────────────────────────────────────────────

/** Where a replay read the classification of an object: see the module's comment. */
export interface ReplayObjectClassification {
  from: 'checkpoint' | 'target' | 'none';
  /** The fields the classification designates as personal, by API name in lower case. */
  fields: ReadonlyMap<string, OrgFieldClassification>;
  /** Why none was read, in the org's words, or ours: for `none` alone. */
  reason?: string;
}

/** The objects of a checkpoint's classification the take answered, by name in lower case. */
function keptOf(
  kept: CheckpointReplayClassification | undefined,
): Map<string, CheckpointReplayClassification['objects'][number]> {
  return new Map(
    (kept?.objects ?? []).map((object) => [object.objectApiName.toLowerCase(), object]),
  );
}

/**
 * The objects a replay that masks asks the other org the classification of:
 * those the checkpoint keeps none of, refused at its take or never read.
 */
export function classificationAskedOfTarget(
  kept: CheckpointReplayClassification | undefined,
  objectApiNames: readonly string[],
): string[] {
  const answered = keptOf(kept);
  return objectApiNames.filter((name) => !answered.has(name.toLowerCase()));
}

/** What a replay says of an object no read classified. */
const NOT_READ = 'the checkpoint keeps no classification of it, and the other org was not asked';

/**
 * The classification of each object replayed: the take's, else the other
 * org's, else none, with why.
 *
 * @param objectApiNames - The objects replayed.
 * @param kept - What the take kept (`CheckpointReplayAnnex.classification`).
 * @param target - What the other org answered of the objects the take kept
 *   none of (`readOrgClassification`); absent when it was not asked.
 */
export function replayClassificationOf(
  objectApiNames: readonly string[],
  kept: CheckpointReplayClassification | undefined,
  target: ReadonlyMap<string, ObjectClassification> | undefined,
): Map<string, ReplayObjectClassification> {
  const answered = keptOf(kept);
  const refusedAtTake = new Map(
    (kept?.refused ?? []).map((each) => [each.objectApiName.toLowerCase(), each.message]),
  );
  const out = new Map<string, ReplayObjectClassification>();
  for (const name of objectApiNames) {
    const ofTake = answered.get(name.toLowerCase());
    if (ofTake !== undefined) {
      out.set(name, {
        from: 'checkpoint',
        fields: new Map(
          Object.entries(ofTake.fields).map(([field, each]) => [field.toLowerCase(), each]),
        ),
      });
      continue;
    }
    const there = target?.get(name);
    if (there !== undefined && there.refused === undefined) {
      out.set(name, {
        from: 'target',
        fields: new Map([...there.fields].map(([key, each]) => [key, each.classification])),
      });
      continue;
    }
    out.set(name, {
      from: 'none',
      // Refused, Account still says which of its own fields it classifies.
      fields: new Map([...(there?.fields ?? [])].map(([key, each]) => [key, each.classification])),
      reason: there?.refused ?? refusedAtTake.get(name.toLowerCase()) ?? NOT_READ,
    });
  }
  return out;
}

/** What the summary of a replay that masks says of where each object's classification was read. */
export function classificationSummaryOf(
  classifications: ReadonlyMap<string, ReplayObjectClassification>,
): NonNullable<CheckpointReplaySummary['masked']['classification']> {
  const summary: NonNullable<CheckpointReplaySummary['masked']['classification']> = {
    checkpoint: [],
    target: [],
    detectorOnly: [],
  };
  for (const [object, read] of classifications) {
    if (read.from === 'none') {
      summary.detectorOnly.push({ object, reason: read.reason ?? NOT_READ });
    } else {
      summary[read.from].push(object);
    }
  }
  summary.checkpoint.sort();
  summary.target.sort();
  summary.detectorOnly.sort((a, b) => (a.object < b.object ? -1 : a.object > b.object ? 1 : 0));
  return summary;
}
