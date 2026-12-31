import { randomUUID } from 'node:crypto';

import type {
  DataOpsAutomationObject,
  RemovalPlanObject,
  SubjectEraseMode,
} from '@sandforge/shared';

import type { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { ObjectFieldDefinitions, ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import type { ObjectClassification } from '../../core/precheck/readOrgClassification.js';
import { describesNoField } from '../../core/metadata/describesNoField.js';
import { readOrgClassification } from '../../core/precheck/readOrgClassification.js';
import { leftWithWhatItHangsFrom } from '../../core/common/changedSinceSent.js';
import { inTurn } from '../../core/common/recordByRecord.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { KeptAbove, type AboveOrg } from '../../core/removal/keptAbove.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import { byIdReads } from './archivedActivities.js';
import { describedObjectSchema } from './DataQualityScanner.js';
import type { DescribedObject } from './DataQualityScanner.js';
import type { AnonymizationEngine } from './AnonymizationEngine.js';
import { copiesErased } from './erasedCopies.js';
import { ErasedPeople } from './erasedPeople.js';
import type { ErasedTexts } from './erasedTexts.js';
import { erasingAnotherWay } from './erasureRefused.js';
import { addressPartsOf } from './everyPersonalField.js';
import { takesOf, type RuleOnItsField } from './fieldTakes.js';
import { copyFlagRead, followsItsEvent } from './invitedCopies.js';
import { DeletedBefore, deletePlanSaid, mayHoldBack, planDelete } from './deleteBlockers.js';
import { EMAIL_NEVER_CHANGED, keepsItsFields, masksDraftsAlone } from './neverChanged.js';
import { personNamePartsOf } from './personNameParts.js';
import type { OrgSession, WriteCounts } from './RecordRemoval.js';
import {
  deleteRecords,
  ERROR_SAMPLE_LIMIT,
  readRecordsById,
  updateRecords,
  workedObjects,
} from './RecordRemoval.js';
import {
  choicesLeftOf,
  detectPersonalDataIn,
  hiddenClassifiedFields,
  holdsValue,
  isFilledValue,
  planErasure,
  untickedFieldsOf,
  withFieldsNamedForAPerson,
  withOrgClassification,
} from './personalDataFields.js';
import type { ErasedField } from './personalDataFields.js';

/** The records of one object an erasure is asked to act on. */
export interface ErasureTarget {
  objectApiName: string;
  ids: string[];
}

/** One object of an erasure, planned: what it will do, and what it needs to do it. */
export interface PreparedErasure {
  plan: RemovalPlanObject;
  /** The object's own name, as the org spells it. */
  objectApiName: string;
  /** Anonymize: the records as read, and how each field is overwritten. */
  records?: Array<Record<string, unknown>>;
  erased?: ErasedField[];
  /** Anonymize: the object's fields, as its describe gives them. */
  described?: DescribedObject['fields'];
  /** Delete: the records to delete. */
  ids?: string[];
  /**
   * Delete: what the records hold of the person, as an erasure in place would
   * write over it, which the texts of the records that stay are read for.
   * Absent where they could not be read.
   */
  ofThePerson?: Pick<PreparedErasure, 'records' | 'erased' | 'described'>;
  /** Anonymize: the records found that no one may change, which keep what they hold. */
  neverChanged?: string[];
  /**
   * In place: what `FieldDefinition` answered for the object, read with its
   * classification: its field history is read from it, not asked again.
   */
  definitions?: ObjectFieldDefinitions;
}

/**
 * The plan of an anonymizing erasure of one object: read the records, let the
 * detector name the fields that hold personal data — on these very records,
 * by name, type and value —, add those their API name alone gives to a person,
 * those the org classifies as personal, the parts of an address the detector
 * leaves, the checkboxes that say something of the person, and the person's
 * name.
 */
async function prepareAnonymization(
  conn: Pick<OrgSession, 'query'>,
  detector: Pick<PIIDetector, 'detectPII'>,
  object: DescribedObject,
  ids: readonly string[],
  classification?: ObjectClassification,
): Promise<PreparedErasure> {
  const unticked = untickedFieldsOf(object.name, object.fields, classification?.fields);
  const valueFields = [
    ...new Set(
      [
        ...object.fields.filter(holdsValue),
        ...unticked.map(({ field }) => field),
        // What tells a draft from an email sent or received.
        ...(masksDraftsAlone(object.name)
          ? object.fields.filter(({ name }) => name === 'Status')
          : []),
      ].map((f) => f.name),
    ),
  ];
  valueFields.push(...copyFlagRead(object.name, valueFields));
  const reads = byIdReads((soql, options) => conn.query(soql, options), object.name);
  const read = await readRecordsById(reads, object.name, valueFields, ids);
  const detected = withOrgClassification(
    withFieldsNamedForAPerson(
      await detectPersonalDataIn(detector, object.name, object.fields, read),
      object.fields,
    ),
    object.fields,
    classification?.fields,
  );
  // The detector names a street: the town, the postal code and the country
  // beside it, and a `Strasse__c`, said where the person lives once erased.
  detected.push(...addressPartsOf(object.name, object.fields, detected), ...unticked);
  const erasure = planErasure(object, detected);
  const written = erasure.fields.map((e) => e.field.name);
  const [never, records] = [true, false].map((keeps) =>
    read.filter((row) => keepsItsFields(object.name, row, written, isFilledValue) === keeps),
  );
  const classified = new Map(
    detected.flatMap((d) => (d.orgClassification ? [[d.field.name, d.orgClassification]] : [])),
  );
  // What the org classifies and the connected user cannot see is left as it
  // is, and said: never read, it cannot be overwritten.
  const hidden = hiddenClassifiedFields(object.fields, classification?.fields);
  // And what the person chose: unticked, the record would say they agreed.
  const choices = choicesLeftOf(object.name, object.fields, classification?.fields);
  return {
    objectApiName: object.name,
    records,
    erased: erasure.fields,
    described: object.fields,
    ...(never.length > 0 ? { neverChanged: never.map((row) => String(row.Id)) } : {}),
    plan: {
      objectApiName: object.name,
      label: object.label,
      records: records.length,
      ...(never.length > 0 ? { neverChanged: never.length } : {}),
      fields: erasure.fields.map((e) => {
        const org = classified.get(e.field.name);
        return {
          fieldApiName: e.field.name,
          label: e.field.label,
          method: e.method,
          ...(org ? { orgClassification: org } : {}),
        };
      }),
      kept: erasure.kept.map((f) => ({ fieldApiName: f.name, label: f.label })),
      ...(choices.length > 0
        ? { optOuts: choices.map((f) => ({ fieldApiName: f.name, label: f.label })) }
        : {}),
      ...(classification?.refused !== undefined
        ? { classificationError: classification.refused }
        : {}),
      ...(hidden.length > 0 ? { hiddenClassified: hidden } : {}),
    },
  };
}

/** The records of one object an erasure is asked to act on, and the object's describe. */
interface DescribedTarget {
  target: ErasureTarget;
  object: DescribedObject;
}

/**
 * The objects a delete names, those whose records keep another's from being
 * deleted before it: a case and its contact, both found, went contact first,
 * which the org refused for the case the same erasure then deleted. Two that
 * hold each other keep the order they were named in.
 */
function blockersFirst(targets: readonly DescribedTarget[]): DescribedTarget[] {
  const ordered: DescribedTarget[] = [];
  const reached = new Set<DescribedTarget>();
  const place = (one: DescribedTarget): void => {
    if (reached.has(one)) return;
    reached.add(one);
    for (const other of targets) {
      if (mayHoldBack(one.object, other.object.name)) place(other);
    }
    ordered.push(one);
  };
  targets.forEach(place);
  return ordered;
}

/**
 * Plan an erasure: per object, what an anonymizing run would overwrite and
 * how, or what a delete would take with it. Nothing is written.
 *
 * An object the connected user may not update — or delete — is planned as
 * refused, and the run leaves it alone. A delete says which records keep some
 * of those it names in the org (`planDelete`), and takes the ones it names
 * itself first.
 *
 * In place, the fields the org classifies as personal in Setup are
 * overwritten as those the detector names (`readOrgClassification`, one
 * Tooling request for up to ten objects); a read the org refuses leaves the detector
 * alone, and the plan says so.
 *
 * @param conn - The org.
 * @param detector - The pre-flight PII detector.
 * @param mode - Overwrite in place, or delete.
 * @param targets - The records to erase, per object.
 * @param tooling - The org's Tooling reads, for its classification.
 */
export async function prepareErasure(
  conn: Pick<OrgSession, 'describe' | 'describeGlobal' | 'query'>,
  detector: Pick<PIIDetector, 'detectPII'>,
  mode: SubjectEraseMode,
  targets: readonly ErasureTarget[],
  tooling?: ToolingRead,
): Promise<PreparedErasure[]> {
  const prepared: PreparedErasure[] = [];
  let worked: Map<string, string> | undefined;
  const classification =
    mode === 'anonymize' && tooling
      ? await readOrgClassification(
          tooling,
          targets.map((t) => t.objectApiName),
        )
      : undefined;
  const described: DescribedTarget[] = [];
  for (const target of targets) {
    described.push({
      target,
      object: describedObjectSchema.parse(
        await conn.describe(assertSoqlIdentifier(target.objectApiName)),
      ),
    });
  }
  const before = new DeletedBefore();
  for (const { target, object } of mode === 'delete' ? blockersFirst(described) : described) {
    const refusedPlan = (refused: string): PreparedErasure => ({
      objectApiName: object.name,
      plan: { objectApiName: object.name, label: object.label, records: 0, refused },
    });
    if (mode === 'anonymize') {
      if (object.updateable !== true) {
        // A request to erase still has the other way, and the right to ask for.
        prepared.push(
          refusedPlan(
            `The connected user may not edit ${object.label} records: erase them with Delete ` +
              `instead, or have an admin grant Edit on ${object.label} in a permission set.`,
          ),
        );
        continue;
      }
      if (object.fields.length === 0) {
        prepared.push(refusedPlan(describesNoField(object.name)));
        continue;
      }
      const definitions = classification?.definitions?.get(target.objectApiName);
      prepared.push({
        ...(await prepareAnonymization(
          conn,
          detector,
          object,
          target.ids,
          classification?.objects.get(target.objectApiName),
        )),
        ...(definitions ? { definitions } : {}),
      });
      continue;
    }
    if (object.deletable !== true) {
      prepared.push(
        refusedPlan(
          `The connected user may not delete ${object.label} records: erase them with ` +
            'Anonymize in place instead, or have an admin grant Delete on ' +
            `${object.label} in a permission set.`,
        ),
      );
      continue;
    }
    worked ??= await workedObjects(conn);
    const planned = await planDelete(conn, object, target.ids, worked, before);
    const ofThePerson = await prepareAnonymization(conn, detector, object, target.ids).then(
      ({ records, erased, described: fields }) => ({ records, erased, described: fields }),
      // What the user may delete they may not all read: the delete goes all the same.
      () => undefined,
    );
    prepared.push({
      objectApiName: object.name,
      ids: [...target.ids],
      ...(ofThePerson ? { ofThePerson } : {}),
      plan: {
        objectApiName: object.name,
        label: object.label,
        records: target.ids.length,
        ...deletePlanSaid(planned),
      },
    });
  }
  return prepared;
}

/**
 * The records an erasure writes, per object, as what the org runs is read on
 * them: those it overwrites or deletes itself. Not those the org deletes
 * along with them (`related`), which the plan counts: on a scratch org, a
 * contact deleted took its task with it, and neither the task's before
 * delete trigger nor its before delete flow ran, though each refused the
 * task's own delete — and the platform has no flow after a delete. Read on
 * them, an erasure asked about automation that never runs, and refused for
 * it. An object refused, or with nothing to erase, writes nothing.
 */
export function erasureWrittenOf(plan: readonly RemovalPlanObject[]): DataOpsAutomationObject[] {
  const written = new Map<string, number>();
  for (const object of plan) {
    if (object.refused || object.records === 0) continue;
    written.set(object.objectApiName, (written.get(object.objectApiName) ?? 0) + object.records);
  }
  return [...written].map(([objectApiName, records]) => ({ objectApiName, records }));
}

/**
 * What an erasure writes, per object, the texts it takes the person out of on
 * other records among them: said with the records it writes over in place,
 * and apart from those it deletes, which are no update.
 */
export function writtenWithTexts(
  written: readonly DataOpsAutomationObject[],
  texts: readonly DataOpsAutomationObject[],
  mode: SubjectEraseMode,
): DataOpsAutomationObject[] {
  if (mode === 'delete') return [...written, ...texts.map((one) => ({ ...one, writesOver: true }))];
  const all = new Map(written.map((one) => [one.objectApiName, one]));
  for (const { objectApiName, records } of texts) {
    all.set(objectApiName, {
      objectApiName,
      records: (all.get(objectApiName)?.records ?? 0) + records,
    });
  }
  return [...all.values()];
}

/**
 * The anonymizer's rules for one object's erasure. Each carries no salt, so
 * the engine draws its made-up values from the key it was built with, and what
 * its field takes, so that a value made up fits it and is no other record's
 * where the org holds each once. A record of an admin's object that is a
 * person takes one person's names, its `Name` among them.
 */
function erasureRules({
  objectApiName,
  erased = [],
  described,
}: Pick<PreparedErasure, 'objectApiName' | 'erased' | 'described'>): RuleOnItsField[] {
  const parts = personNamePartsOf(objectApiName, described ?? erased.map(({ field }) => field));
  return erased.map(({ field, method }) => {
    const namePart = parts.get(field.name);
    return {
      objectApiName,
      fieldApiName: field.name,
      method,
      config: {},
      ...takesOf(field),
      ...(namePart ? { namePart } : {}),
    };
  });
}

/**
 * The people of an erasure, as the texts that name them are read.
 *
 * @param prepared - Their records.
 * @param key - What an address or a number none of them holds is made up with.
 * @param written - What the erasure writes over each record, in the order
 *   they were read; absent, before it made any of it up, or for a delete.
 * @param numberOf - The number it gives one a text holds.
 */
export function peopleErased(
  prepared: readonly PreparedErasure[],
  key: string,
  written?: ReadonlyMap<PreparedErasure, ReadonlyArray<Record<string, unknown>>>,
  numberOf?: (written: string) => string,
): ErasedPeople {
  return new ErasedPeople(
    prepared.flatMap((object) => {
      if (object.plan.refused) return [];
      const { records = [], erased, described } = object.ofThePerson ?? object;
      const rules = erasureRules({ objectApiName: object.objectApiName, erased, described });
      const masked = written?.get(object);
      return records.map((record, at) => ({
        record,
        rules,
        ...(masked?.[at] ? { masked: masked[at] } : {}),
      }));
    }),
    key,
    numberOf,
  );
}

/** Delete `ids`, but what a record left as someone changed it hangs from: counted refused, with why. */
async function deletedUnlessAbove(
  conn: Pick<OrgSession, 'destroy' | 'query'>,
  above: KeptAbove,
  objectApiName: string,
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<WriteCounts> {
  const kept = ids.flatMap((id) => above.reasonOf(id) ?? []);
  const going = kept.length > 0 ? ids.filter((id) => above.reasonOf(id) === undefined) : ids;
  const changed: string[] = [];
  const counts = await deleteRecords(conn, objectApiName, going, signal, (sent, rows) => {
    for (const [at, id] of sent.entries()) {
      if (leftWithWhatItHangsFrom((rows[at] as { errors?: unknown } | undefined)?.errors)) {
        changed.push(id);
      }
    }
  });
  if (changed.length > 0) await above.leave(objectApiName, changed);
  counts.failed += kept.length;
  counts.errors.unshift(...[...new Set(kept)].map((message) => ({ objectApiName, message })));
  return counts;
}

/** Those of an object no one may change, counted as not erased, each with what to do; undefined for none. */
function neverChangedCounts({
  objectApiName,
  neverChanged = [],
}: PreparedErasure): WriteCounts | undefined {
  if (neverChanged.length === 0) return undefined;
  return {
    done: 0,
    failed: neverChanged.length,
    errors: neverChanged
      .slice(0, ERROR_SAMPLE_LIMIT)
      .map((recordId) => ({ objectApiName, recordId, message: EMAIL_NEVER_CHANGED })),
  };
}

/**
 * Run a prepared erasure: overwrite with the DataOps anonymizer, or delete.
 * Objects planned as refused are left alone, and every record the org refuses
 * is counted, not dropped. One refused for the value of a field goes again
 * with that field written another way first (`erasureRefused.ts`). An email
 * sent or received is not sent to the org, and is counted among them.
 *
 * A record someone changed while its delete waited to go again stays
 * (`changedSinceSent.ts`), and what it hangs from stays with it: its account,
 * deleted next, took the contact along.
 *
 * @param conn - The org.
 * @param engine - The DataOps anonymizer.
 * @param prepared - What {@link prepareErasure} planned.
 * @param onObject - Told as each object is done.
 * @param signal - A cancel, honoured before each object and each call, and
 *   between two records it makes values up for.
 * @param key - What a number or an address made up for a refused record is drawn with.
 * @param tooling - The org's Tooling reads: the validation rule that refuses a
 *   record without naming one of its fields is read there.
 * @param texts - The texts that name the person: those of the records that
 *   hang from theirs are written first.
 */
export async function runErasure(
  conn: Pick<OrgSession, 'update' | 'destroy'> & AboveOrg,
  engine: Pick<AnonymizationEngine, 'anonymize' | 'madeUpFor' | 'keepsLayouts' | 'numberInAText'>,
  prepared: readonly PreparedErasure[],
  onObject?: (objectApiName: string, counts: WriteCounts) => void,
  signal?: AbortSignal,
  key: string = randomUUID(),
  tooling?: Pick<ToolingRead, 'query'>,
  texts?: ErasedTexts,
): Promise<Array<{ objectApiName: string; counts: WriteCounts }>> {
  // Each record's made-up values first: the texts of every other take them.
  const madeUp = new Map<PreparedErasure, Record<string, unknown>[]>();
  for (const object of prepared) {
    if (!object.records || object.plan.refused) continue;
    const rules = erasureRules(object);
    const masked = await inTurn(
      object.records,
      (record) => engine.anonymize([record], rules)[0],
      () => signal?.aborted === true,
    );
    // Stopped here, it wrote nothing.
    if (!masked) return [];
    madeUp.set(object, masked);
  }
  // And of a number the texts hold, the one its fields take.
  const numberOf = engine.keepsLayouts
    ? (written: string): string => engine.numberInAText(written)
    : undefined;
  const people = texts && peopleErased(prepared, key, madeUp, numberOf);
  const done = texts && people ? await texts.writeHanging(conn, people, onObject, signal) : [];
  const refusing =
    tooling &&
    new RefusingRules({
      tooling: async (soql) => (await tooling.query(soql)).records as Record<string, unknown>[],
      describe: async (name) =>
        prepared.find(({ objectApiName }) => objectApiName === name)?.described ?? [],
    });
  const above = new KeptAbove(conn);
  for (const object of prepared) {
    // A cancel stops the erasure before its next object, as before its next call.
    if (signal?.aborted) break;
    if (object.plan.refused) continue;
    let counts: WriteCounts;
    if (object.ids) {
      counts = await deletedUnlessAbove(conn, above, object.objectApiName, object.ids, signal);
    } else {
      const erased = object.erased ?? [];
      const records = object.records ?? [];
      const never = neverChangedCounts(object);
      const own = people && (await texts?.ownWritten(conn, object, people, signal));
      // Stopped as it read them, it knows only some of what it was to write.
      if (signal?.aborted) break;
      if ((erased.length === 0 && !own?.size) || records.length === 0) {
        if (never) done.push({ objectApiName: object.objectApiName, counts: never });
        continue;
      }
      const rules = erasureRules(object);
      const masked = madeUp.get(object) ?? [];
      // Only the Id and the fields that held something are sent: an empty
      // field holds no one's data, and a made-up value written into it would
      // be data the record never had. The rest of what was read stays as the
      // org holds it.
      const payloads: Array<Record<string, unknown>> = [];
      let untouched = 0;
      const copies: Array<Record<string, unknown>> = [];
      records.forEach((original, index) => {
        if (followsItsEvent(object.objectApiName, original)) {
          copies.push(original);
          return;
        }
        const payload: Record<string, unknown> = { Id: original.Id };
        for (const e of erased) {
          if (isFilledValue(original[e.field.name]))
            payload[e.field.name] = masked[index]?.[e.field.name] ?? null;
        }
        Object.assign(payload, own?.get(String(original.Id)));
        if (Object.keys(payload).length > 1) payloads.push(payload);
        else untouched++;
      });
      const apart = texts?.apartFromTheirTexts(conn, object);
      const again = erasingAnotherWay(
        apart?.conn ?? conn,
        engine,
        {
          fields: object.described ?? erased.map((e) => e.field),
          rules,
          records,
          ...(refusing
            ? { validation: { objectApiName: object.objectApiName, rules: refusing } }
            : {}),
        },
        key,
        () => signal?.aborted === true,
      );
      counts = await updateRecords(again, object.objectApiName, payloads, signal);
      apart?.end();
      // A record with none of those fields filled has nothing left to erase.
      counts.done += untouched;
      // Stopped, it did not write every event, and says nothing of their copies.
      const written = signal?.aborted ? [] : copies;
      const fields = erased.map((e) => e.field.name);
      const followed = await copiesErased(conn, object.objectApiName, written, fields);
      counts.done += followed.done;
      counts.failed += followed.failed;
      counts.errors.push(...followed.errors);
      if (never) {
        counts.failed += never.failed;
        counts.errors.push(...never.errors);
      }
    }
    done.push({ objectApiName: object.objectApiName, counts });
    onObject?.(object.objectApiName, counts);
  }
  return done;
}
