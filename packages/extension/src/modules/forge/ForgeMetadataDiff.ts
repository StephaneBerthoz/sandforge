/**
 * ForgeMetadataDiff compares source and target org schemas for field-level compatibility.
 * Identifies missing fields, type mismatches, and permission issues before execution:
 * of a field the target's describe leaves out, whether the target has it at all,
 * hidden by field-level security, as its `FieldDefinition` tells it.
 */

import { isCustomFieldName, type ForgeMetadataDiffEntry, type UnreadWhy } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  fieldsGoneOf,
  standardAddressOf,
  type DefinitionsReader,
} from '../../core/metadata/fieldDefinitions.js';
import { addressShown } from './fieldsNotWritten.js';
import { noUserCreates, type NotCreatableBy } from './targetCreators.js';

/** Field descriptor returned by org metadata describe. */
export interface DescribedField {
  /** Field API name. */
  name: string;
  /** Salesforce field type. */
  type: string;
  /** Whether the field is createable (can be set on insert). */
  createable: boolean;
}

/** Dependencies for ForgeMetadataDiff. */
export interface MetadataDiffDeps {
  /**
   * Describe an object's fields in a given org, and whether the user the
   * connection runs as may create its records there (absent when the org
   * does not say).
   */
  describeObject: (
    orgId: string,
    objectApiName: string,
  ) => Promise<{ fields: DescribedField[]; createable?: boolean }>;
  /**
   * Why the user may not create each of the objects named in an org
   * (`notCreatableBy`), asked once for every object whose target describe
   * says so, `sent` told the requests it took. Without it, or unanswered,
   * each is said one the user may not create, with the grant that would open
   * it.
   */
  whyNotCreatable?: (
    orgId: string,
    objectApiNames: readonly string[],
    sent?: (requests: number) => void,
  ) => Promise<ReadonlyMap<string, NotCreatableBy>>;
}

/** What a comparison reads of the target besides its describes. */
export interface MetadataDiffReads {
  /**
   * The target's Tooling API, which tells a field its describe leaves out
   * deployed and hidden from the user the clone writes as, from one it does
   * not have. Without it, each such field is said unclassified.
   */
  definitions?: DefinitionsReader;
  /**
   * Told the requests the comparison sends the target beside its describes
   * and `definitions`: the read of who may create the objects the user may
   * not (`MetadataDiffDeps.whyNotCreatable`).
   */
  sent?: (requests: number) => void;
  /**
   * The caller's stop: past it, nothing more is asked of the target beside
   * its describes, the comparison's answer going to nobody, and what was
   * counted sent stays all it sent.
   */
  signal?: AbortSignal;
}

/**
 * A single metadata diff entry, as the page receives it: see
 * `ForgeMetadataDiffEntry` in shared. Its codes and their parts — the types of
 * both orgs, the org that would not describe an object and its words — let
 * the page say each in its language and offer what lifts it, where the tab
 * showed `details`, English, with nothing to act on.
 */
export type MetadataDiffEntry = ForgeMetadataDiffEntry;

/** What an object the user may not create is said to be, by who may create it. */
const NOT_CREATABLE_DETAILS: Readonly<Record<NotCreatableBy, (object: string) => string>> = {
  platform: (object) =>
    `${object} is in the target org, but no user can create its records there, the platform writes them itself: Execute skips it`,
  setup: (object) =>
    `${object} is in the target org, but no user can create its records there, not even one with Modify All Data: Execute skips it`,
  feature: (object) =>
    `${object} is in the target org, but even a user with Modify All Data may not create its records there: a feature or licence the target has not turned on keeps it closed, and Execute skips it`,
  parent: (object) =>
    `${object} is in the target org, but the user the clone writes as may not create its records there, and no permission set gives Create on it: Edit on the records it hangs from may, or no user can. Execute skips it`,
  user: (object) =>
    `${object} is in the target org, but the user the clone writes as may not create its records there: Execute skips it`,
};

/** Why the target's describe leaves a field out, as its `FieldDefinition` told it. */
interface Told {
  reason: 'absent' | 'hidden' | 'unclassified';
  /** Of an unclassified field, the target's answer to the read, when it refused it. */
  because?: string;
  /** When `because` is SandForge's own reason, its code, for the page to say it. */
  unread?: UnreadWhy;
}

/** Of an object, the fields the source lets the clone write that the target's describe leaves out. */
interface NotShown {
  fields: string[];
  /** Every field the source's describe lists: which tell the address a part is of. */
  source: Set<string>;
  /** Every field the target's describe lists. */
  described: Set<string>;
}

/**
 * The entry of a field the source lets the clone write and the target's
 * describe leaves out, by why: the remedy of one deployed and hidden is not a
 * deploy, and a standard field comes with a feature no deploy brings.
 */
function notShownEntry(objectApiName: string, field: string, told: Told): MetadataDiffEntry {
  const of = { objectApiName, fieldApiName: field };
  switch (told.reason) {
    case 'absent':
      return {
        ...of,
        issue: 'missing',
        severity: 'error',
        // What Execute does with it, and what lifts it: the rows went in
        // without the field, and nothing said its values stayed behind.
        details: isCustomFieldName(field)
          ? `Field ${field} exists in source but not in target: Execute writes the rows ` +
            'without it. Deploy the field to the target, map it to a field the target has, or ' +
            'leave it out'
          : `Field ${field} exists in source but not in target, which has no such field: the ` +
            'feature that gives it is off there, and Execute writes the rows without it. Turn ' +
            'that feature on in the target, map the field to one the target has, or leave it out',
      };
    case 'hidden':
      return {
        ...of,
        issue: 'hidden',
        severity: 'warning',
        details:
          `Field ${field} is in the target, but field-level security hides it from the user ` +
          'the clone writes as: Execute writes the rows without it. Give that user Edit on it ' +
          'in the target, or leave it out',
      };
    case 'unclassified':
      return {
        ...of,
        issue: 'unclassified',
        severity: 'warning',
        details:
          `Field ${field} is not among the fields the target shows the user the clone writes ` +
          'as: hidden there by field-level security or missing, its FieldDefinition could not ' +
          `tell${told.because !== undefined ? ` (${told.because})` : ''}. Execute writes the ` +
          "rows without it. Look for it in the target's Setup, or leave it out",
        ...(told.because !== undefined ? { orgError: told.because } : {}),
        ...(told.unread !== undefined ? { orgErrorCode: told.unread.code } : {}),
        ...(told.unread?.limit !== undefined ? { orgErrorLimit: told.unread.limit } : {}),
      };
  }
}

/**
 * Why the target's describe leaves out each field of `notShown`, by object,
 * from one read of the target's `FieldDefinition` an object: listed, hidden;
 * not listed, absent; where it cannot tell, or the read is refused or not
 * made, unclassified. A part of a standard address is asked under its
 * address, and one missing beside an address the target shows is
 * unclassified: field-level security hides an address whole. Never throws.
 */
async function whyNotShown(
  notShown: ReadonlyMap<string, NotShown>,
  reader: DefinitionsReader | undefined,
): Promise<Map<string, Map<string, Told>>> {
  const told = new Map<string, Map<string, Told>>();
  const tell = (objectApiName: string, fields: readonly string[], why: Told): void => {
    const of = told.get(objectApiName) ?? new Map<string, Told>();
    told.set(objectApiName, of);
    for (const field of fields) of.set(field, why);
  };
  if (reader === undefined) return told;
  try {
    const { gone } = await fieldsGoneOf(
      reader,
      new Map([...notShown].map(([objectApiName, { fields }]) => [objectApiName, fields])),
      {
        fromAnotherOrg: { sourceFieldsOf: (objectApiName) => notShown.get(objectApiName)?.source },
      },
    );
    for (const [objectApiName, { removed, hidden, uncertain, untold }] of gone) {
      const { source, described } = notShown.get(objectApiName) ?? {
        source: new Set<string>(),
        described: new Set<string>(),
      };
      const partOfAShownAddress = (field: string): boolean => {
        const address = standardAddressOf(field, source);
        return typeof address === 'string' && addressShown(address, source, described);
      };
      tell(objectApiName, removed, { reason: 'absent' });
      tell(
        objectApiName,
        hidden.filter((field) => !partOfAShownAddress(field)),
        { reason: 'hidden' },
      );
      tell(objectApiName, hidden.filter(partOfAShownAddress), { reason: 'unclassified' });
      tell(objectApiName, untold ?? [], { reason: 'unclassified' });
      if (uncertain) {
        tell(objectApiName, uncertain.fields, {
          reason: 'unclassified',
          ...(uncertain.reason !== undefined ? { because: uncertain.reason } : {}),
          ...(uncertain.unread !== undefined ? { unread: uncertain.unread } : {}),
        });
      }
    }
  } catch (err: unknown) {
    const because = extractErrorMessage(err);
    for (const [objectApiName, { fields }] of notShown) {
      tell(objectApiName, fields, { reason: 'unclassified', because });
    }
  }
  return told;
}

/**
 * Compares source and target org schemas for field-level compatibility.
 */
export class ForgeMetadataDiff {
  private readonly deps: MetadataDiffDeps;

  constructor(deps: MetadataDiffDeps) {
    this.deps = deps;
  }

  /**
   * Compare schemas for a list of objects between source and target orgs.
   *
   * @param sourceOrgId - Source Salesforce org identifier.
   * @param targetOrgId - Target Salesforce org identifier.
   * @param objectApiNames - Objects to compare.
   * @param reads - What tells why the target's describe leaves a field out.
   * @returns Array of diff entries describing incompatibilities.
   */
  async compare(
    sourceOrgId: string,
    targetOrgId: string,
    objectApiNames: string[],
    reads: MetadataDiffReads = {},
  ): Promise<MetadataDiffEntry[]> {
    const diffs: MetadataDiffEntry[] = [];
    /** Where the entries of the objects the target user may not create are. */
    const closed: number[] = [];
    /** By object, the fields the target's describe leaves out, said once why is read. */
    const notShown = new Map<string, NotShown>();
    /** Where their entries are, said unclassified until then. */
    const notShownAt: Array<{ at: number; objectApiName: string; field: string }> = [];

    for (const objectApiName of objectApiNames) {
      // Each object on its own: one the target lacks is what the comparison
      // is for. Described together and left to throw, the target's NOT_FOUND
      // on a single object failed the whole comparison, run for real, and the
      // Review tab showed an error in place of every other object's result.
      const [source, target] = await Promise.allSettled([
        this.deps.describeObject(sourceOrgId, objectApiName),
        this.deps.describeObject(targetOrgId, objectApiName),
      ]);
      if (target.status === 'rejected' && isNotFound(target.reason)) {
        diffs.push({
          objectApiName,
          fieldApiName: '',
          issue: 'object_missing',
          severity: 'error',
          details:
            `${objectApiName} does not exist in the target org, or the running user cannot see ` +
            'it: its records cannot be written there, and Execute skips it. Deploy it to the ' +
            'target, give that user access to it, or leave it out of the clone',
        });
        continue;
      }
      const failed =
        source.status === 'rejected'
          ? { org: 'source', reason: source.reason as unknown }
          : target.status === 'rejected'
            ? { org: 'target', reason: target.reason as unknown }
            : undefined;
      if (failed || source.status === 'rejected' || target.status === 'rejected') {
        const org = failed?.org === 'source' ? 'source' : 'target';
        const orgError = extractErrorMessage(failed?.reason);
        diffs.push({
          objectApiName,
          fieldApiName: '',
          issue: 'unreadable',
          severity: 'warning',
          details:
            `${objectApiName} could not be compared: the ${org} org did not describe it ` +
            `(${orgError}). Run discovery again once it answers`,
          unreadIn: org,
          orgError,
        });
        continue;
      }
      const sourceDesc = source.value;
      const targetDesc = target.value;
      // One entry for the object, in place of one per field: the tab listed
      // each field "createable in source but not in target", in English, and
      // nothing said Execute would skip the object, after its parents.
      if (targetDesc.createable === false) {
        closed.push(diffs.length);
        diffs.push({
          objectApiName,
          fieldApiName: '',
          issue: 'object_not_createable',
          severity: 'error',
          details: `${objectApiName} is in the target org, but the user the clone writes as may not create its records there: Execute skips it`,
        });
        continue;
      }

      const targetFieldMap = new Map(targetDesc.fields.map((f) => [f.name, f]));

      for (const sourceField of sourceDesc.fields) {
        const targetField = targetFieldMap.get(sourceField.name);

        if (!targetField) {
          // The run writes the fields both orgs let it write: one the source
          // does not — a formula, a field its user reads only — the target
          // leaves out of no row, and deploying it or granting Edit on it
          // there changes nothing the clone copies.
          if (!sourceField.createable) continue;
          // Absent from the target, or deployed there and hidden from the
          // user the clone writes as by field-level security: its describe
          // leaves out both alike, and the tab said "Deploy the field" to a
          // field already there, pushed to a scratch org without the
          // permission set that grants it. Said once the target's
          // `FieldDefinition` tells which (`whyNotShown`).
          const of = notShown.get(objectApiName) ?? {
            fields: [],
            source: new Set(sourceDesc.fields.map((f) => f.name)),
            described: new Set(targetFieldMap.keys()),
          };
          notShown.set(objectApiName, of);
          of.fields.push(sourceField.name);
          notShownAt.push({ at: diffs.length, objectApiName, field: sourceField.name });
          diffs.push(notShownEntry(objectApiName, sourceField.name, { reason: 'unclassified' }));
          continue;
        }

        if (sourceField.type !== targetField.type) {
          diffs.push({
            objectApiName,
            fieldApiName: sourceField.name,
            issue: 'type_mismatch',
            severity: 'warning',
            details:
              `Field ${sourceField.name} type differs: source=${sourceField.type}, ` +
              `target=${targetField.type}: a value the target's type refuses fails its row. ` +
              'Change one of the two types, map the field to one of the same type, or leave it out',
            sourceType: sourceField.type,
            targetType: targetField.type,
          });
        }

        if (sourceField.createable && !targetField.createable) {
          diffs.push({
            objectApiName,
            fieldApiName: sourceField.name,
            issue: 'permission_denied',
            severity: 'warning',
            details:
              `Field ${sourceField.name} is createable in source but not in target: Execute ` +
              'writes the rows without it. Give the user the clone writes as Edit access to ' +
              'it in the target, unless the target calculates it, or leave it out',
          });
        }
      }
    }

    if (notShownAt.length > 0) {
      const told = await whyNotShown(notShown, reads.definitions);
      for (const { at, objectApiName, field } of notShownAt) {
        const why = told.get(objectApiName)?.get(field);
        if (why !== undefined) diffs[at] = notShownEntry(objectApiName, field, why);
      }
    }
    await this.sayWhoMayCreate(targetOrgId, diffs, closed, reads);
    return diffs;
  }

  /**
   * The entries at `closed`, each said by who may create its object, as the
   * target says it: once for all of them. One no user can create is an info,
   * and none asks a grant no permission set gives.
   */
  private async sayWhoMayCreate(
    targetOrgId: string,
    diffs: MetadataDiffEntry[],
    closed: readonly number[],
    { sent, signal }: MetadataDiffReads,
  ): Promise<void> {
    const ask = this.deps.whyNotCreatable;
    if (!ask || closed.length === 0 || signal?.aborted === true) return;
    let answered: ReadonlyMap<string, NotCreatableBy>;
    try {
      answered = await ask(
        targetOrgId,
        closed.map((at) => diffs[at].objectApiName),
        sent,
      );
    } catch {
      return;
    }
    for (const at of closed) {
      const { objectApiName } = diffs[at];
      const by = answered.get(objectApiName);
      if (by === undefined) continue;
      diffs[at] = {
        ...diffs[at],
        severity: noUserCreates(by) ? 'info' : 'error',
        details: NOT_CREATABLE_DETAILS[by](objectApiName),
        notCreatableBy: by,
      };
    }
  }
}

/**
 * Whether a describe failed because the org has no such object for the user
 * who asks: jsforce puts the API's `errorCode` on both `errorCode` and `name`
 * (see `extractErrorMessage`). A clone tells by it an object the target lacks,
 * which it cannot write, from a describe that failed for another reason.
 */
export function isNotFound(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { errorCode, name } = err as { errorCode?: unknown; name?: unknown };
  return errorCode === 'NOT_FOUND' || name === 'NOT_FOUND';
}
