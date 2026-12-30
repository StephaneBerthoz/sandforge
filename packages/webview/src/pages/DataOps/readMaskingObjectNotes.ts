import type { DataOpsAnonymizeResponse } from '@sandforge/shared';

/** Of a masking, a phone or email field the org refused as the template writes it. */
interface ContactPointWritten {
  /** The object and its field: `Contact.Phone`. */
  field: string;
  kind: 'email' | 'phone';
  otherForm: number;
  emptied: number;
}

/**
 * What the last masking says of its objects, beside what it masked and left
 * (`MaskingObjectNotes.tsx`, fetched with the tab).
 */
export interface MaskingObjectNotesSaid {
  contactPoints: readonly ContactPointWritten[];
  /** Per object, the records of its backup that had left the org, or the filter, when it read them. */
  leftSince: ReadonlyArray<{ object: string; records: number }>;
  /** Per object, those someone had changed since the backup read them: what they held last is kept with it. */
  changedSince: ReadonlyArray<{ object: string; records: number }>;
  /** Per object, those that held something else, which nothing tells typed from written by a masking. */
  changedUnsure: ReadonlyArray<{ object: string; records: number }>;
  /** The copies of events in invitees' calendars, which Salesforce writes with the event. */
  copies: number;
  /** Of them, those that hold what they held, their event not masked; and those not read again. */
  copiesLeft: number;
  copiesUnread: number;
  /** The objects the org refused to give whom the masked texts are about in. */
  namesNotRead: readonly string[];
  /** The objects whose names it masked, which records that pointed at them may keep. */
  namesElsewhere: readonly string[];
  /** The activities it masked, whose history the org keeps apart. */
  activitiesElsewhere: readonly string[];
  /** Those it masked that the org does not follow in the feed now, whose posts of before were not read. */
  feedsNotFollowed: readonly string[];
  /** Per object, the values the org did not take as the rules write them, and the records left for it. */
  objects: DataOpsAnonymizeResponse['payload']['objects'];
  /** Whether the run kept the values it wrote over, for a restore. */
  valuesKept: boolean;
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);

const records = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> => typeof item === 'object' && item !== null,
      )
    : [];

const names = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];

/** Those of a masking's answer. */
export function readMaskingObjectNotes(
  answer: Record<string, unknown> | null,
): MaskingObjectNotesSaid {
  const objects = records(answer?.objects);
  const perObject = (key: string): Array<{ object: string; records: number }> =>
    objects
      .map((of) => ({ object: String(of.objectApiName), records: count(of[key]) }))
      .filter((of) => of.records > 0);
  return {
    contactPoints: objects.flatMap(({ objectApiName, contactPoints }) =>
      records(contactPoints).map((point) => ({
        field: `${String(objectApiName)}.${String(point.field)}`,
        kind: point.kind === 'email' ? 'email' : 'phone',
        otherForm: count(point.otherForm),
        emptied: count(point.emptied),
      })),
    ),
    leftSince: perObject('leftSince'),
    changedSince: perObject('changedSince'),
    changedUnsure: perObject('changedUnsure'),
    copies: objects.reduce((sum, of) => sum + count(of.copies), 0),
    copiesLeft: objects.reduce(
      (sum, of) => sum + count(of.copiesLeft) - count(of.copiesNotRead),
      0,
    ),
    copiesUnread: objects.reduce((sum, of) => sum + count(of.copiesNotRead), 0),
    namesNotRead: names(answer?.namesNotRead),
    namesElsewhere: names(answer?.namesElsewhere),
    activitiesElsewhere: names(answer?.activitiesElsewhere),
    feedsNotFollowed: names(answer?.feedsNotFollowed),
    objects: objects as unknown as MaskingObjectNotesSaid['objects'],
    valuesKept: typeof answer?.valuesKeptIn === 'string',
  };
}
