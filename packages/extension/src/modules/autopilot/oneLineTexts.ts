/**
 * The texts of one line an Autopilot run reads under the framework
 * `every_personal_field`, for the personal data they hold: a subject that
 * names a contact of the run, a reference that holds an address. It copied
 * them as they were, the real name of a contact beside a record written under
 * another one.
 *
 * Read as a Forge clone reads them, by the same modules: which fields are
 * texts of one line (`shortTextsOf`), what is replaced in one and what is left
 * (`redactShortTexts`), and who the people of the run are, each under the name
 * the run writes on their own record (`NamesOfTheRun`). Nothing of that is
 * decided here: this module says what an Autopilot run copies, and how its
 * source is read for it.
 *
 * Autopilot writes an object as it reads it, a page at a time, and the objects
 * of a wave side by side: an account's note goes in before the contact it
 * names is read. So the names are read ahead of the first write, of the
 * records the run copies and no other, the id and the name columns alone:
 * 2,000 records a request where a table is read, 200 where its records are
 * read by id. 100,000 contacts are 50 requests, and some 40 MB of names for
 * the time of the run, beside the people it makes up for them, which it keeps
 * in any case. Then those the records point at and the run does not copy, the
 * contact of a case whose contacts were left out: the lookups of the records
 * alone, as many a request, and each person once, 200 a request.
 */

import { createHmac, randomBytes } from 'node:crypto';

import type {
  AutopilotAnonymizationRule,
  AutopilotOneLineTexts,
  ForgeFieldsAnonymized,
  HeldInKeys,
  TextsCut,
  NamesInTexts,
} from '@sandforge/shared';

import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { forEachRecord, type RecordByRecord } from '../../core/common/recordByRecord.js';
import {
  everythingEmpties,
  everythingKindOf,
  namesSomeoneElse,
  shortTextsOf,
  NAMED_BY_A_RULE,
} from '../dataops/everyPersonalField.js';
import { hiddenNamesOf, NAME_HIDDEN } from '../dataops/hiddenNames.js';
import type { PeopleRead } from '../dataops/peoplePointedAt.js';
import { idLists, inPool } from '../dataops/RecordRemoval.js';
import { readKeys } from '../dataops/keysHolding.js';
import { nameOfTheirRecord } from '../dataops/senderNames.js';
import type { RedactionOptions } from '../dataops/textRedaction.js';
import { redactShortTexts, valuesOfTheRow, type ShortText } from '../dataops/valuesOfTheRow.js';
import { AnonymizedAsWritten } from '../forge/anonymizedAsWritten.js';
import { numberRoomOf } from '../forge/describeBounds.js';
import {
  ForgeAnonymizer,
  type ForgeAnonymizeRequest,
  type ForgeRunAnonymization,
  type PIIFieldInfo,
} from '../forge/ForgeAnonymizer.js';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import {
  NO_FIELDS,
  NamesOfTheRun,
  anonymizedAs,
  namesAheadOf,
  namesStatement,
  type AnonymizedAs,
  type NamesRead,
} from '../forge/namesOfTheRun.js';
import { IDS_PER_READ, type FieldDescribeResult } from './SchemaScanner.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';

/** Rows a request for the names of a table answers: it names its columns, and holds no more. */
const NAMES_PAGE = 2000;

/** Objects of a plan whose target is asked for its fields at a time. */
const DESCRIBED_AT_ONCE = 10;

/** The source's describes of the objects of a plan, as its scan read them. */
export type SourceDescribes = ReadonlyMap<string, { fields: readonly FieldDescribeResult[] }>;

/** What a run copies, and what it anonymizes of it. */
export interface OneLineTextsScope {
  /** The objects of the plan, in the order it writes them. */
  objects: readonly string[];
  describes: SourceDescribes;
  rules: readonly AutopilotAnonymizationRule[];
  /** The records of each object the run copies: of a table, its first ones by Id. */
  recordCounts: ReadonlyMap<string, number>;
  /** The objects read by id, with the ids. */
  parentIds: ReadonlyMap<string, readonly string[]>;
  /** Of the accounts and the contacts, how many are person accounts and theirs, as the scan counted them. */
  personAccounts?: ReadonlyMap<string, number>;
  /**
   * The object's fields in the target, when it can say: a text it holds
   * unique, or as an External ID, is left as read, and one it does not take is
   * read for nothing.
   */
  targetFields?: (objectApiName: string) => Promise<readonly FieldInfo[] | undefined>;
  /** How many records of the source a `SELECT COUNT()` answers: what the plan bounds its requests by. */
  countSource?: PeopleRead['count'];
}

/** How a run reads its source for the names, and writes them. */
export interface OneLineTextsRun extends OneLineTextsScope {
  /** The run's own: a name in a text is the one it writes on the record. */
  anonymizer: Pick<SmartAnonymizer, 'anonymize'>;
  /** The made-up address the run writes in place of one of the source, as its record ends with. */
  addressOf?: RedactionOptions['addressOf'];
  /** The made-up number it writes in place of one, as the phone field that holds it is given. */
  numberOf?: RedactionOptions['numberOf'];
  /** SOQL against the source: without it no name can be read, and the run says so. */
  query?: SoqlQuery;
  /**
   * The source's fields of an object the scan did not describe: the contact a
   * case points at, of a plan without contacts. Without it, whom the records
   * point at there cannot be read, and the run says so.
   */
  describeSource?: (objectApiName: string) => Promise<readonly FieldDescribeResult[]>;
  stopped: () => boolean;
}

/** An object of the run, as its texts are read. */
interface ObjectRead {
  as: AnonymizedAs;
  /** Its texts of one line. */
  texts: ShortText[];
  /** Those left as read since a write finds records by them: read, and named. */
  keys: ShortText[];
  /** Those, and the texts the run replaces whole: none is a value to look for in another. */
  asTexts: ReadonlySet<string>;
  /** The fields the framework empties, whatever is made up where one is required. */
  empties: readonly string[];
}

/**
 * The fields of a describe, as the modules a clone reads by take them: what
 * {@link OneLineTextsScope.targetFields} answers.
 */
export function fieldInfosOf(fields: readonly FieldDescribeResult[]): FieldInfo[] {
  return fields.map((field) => ({
    name: field.name,
    type: field.type,
    // A describe lists what the user may see, and nothing else.
    queryable: true,
    createable: field.createable,
    updateable: field.updateable,
    isReference: field.referenceTo.length > 0,
    referenceTo: field.referenceTo,
    ...(field.length !== undefined ? { length: field.length } : {}),
    ...(field.externalId ? { externalId: true } : {}),
    ...(field.unique ? { unique: true as const } : {}),
    ...(field.compoundFieldName ? { compoundFieldName: field.compoundFieldName } : {}),
    ...numberRoomOf(field),
  }));
}

/** How the objects of a run of this module are anonymized: it is made for one of the mode `everything` alone. */
const EVERYTHING: ForgeRunAnonymization = { ...NO_FIELDS, everything: true };

/** The fields of an object the run anonymizes. */
function ruledOf({ rules }: OneLineTextsScope, objectApiName: string): string[] {
  return rules
    .filter((rule) => rule.objectApiName === objectApiName)
    .map((rule) => rule.fieldApiName);
}

/** The source's fields of an object of the plan: refused when no describe holds them. */
function sourceFieldsOf({ describes }: OneLineTextsScope, objectApiName: string): FieldInfo[] {
  const described = describes.get(objectApiName);
  if (!described) throw new Error(`The scan holds no describe of ${objectApiName}.`);
  return fieldInfosOf(described.fields);
}

/** Whether a write finds records by a field: an External ID, or one its org holds unique. */
const isKey = (field: Pick<FieldInfo, 'unique' | 'externalId'> | undefined): boolean =>
  field?.unique === true || field?.externalId === true;

/**
 * The texts of one line of an object the run writes, those its target takes:
 * the ones it replaces what is personal in, and the keys, of either org, it
 * writes as read. The target is asked of an object the source has some of.
 */
async function textsOf(
  scope: OneLineTextsScope,
  objectApiName: string,
): Promise<{ texts: ShortText[]; keys: ShortText[] }> {
  const fields = sourceFieldsOf(scope, objectApiName);
  const inSource = new Map(fields.map((field) => [field.name, field]));
  const found = shortTextsOf(
    objectApiName,
    fields.map(({ type = '', unique: _unique, externalId: _externalId, ...field }) => ({
      ...field,
      type,
    })),
    ruledOf(scope, objectApiName),
  );
  const read: { texts: ShortText[]; keys: ShortText[] } = { texts: [], keys: [] };
  if (found.length === 0) return read;
  const target = await scope.targetFields?.(objectApiName).catch(() => undefined);
  const inTarget = target && new Map(target.map((field) => [field.name.toLowerCase(), field]));
  for (const { name, length } of found) {
    const field = inTarget?.get(name.toLowerCase());
    if (inTarget && field?.createable !== true) continue;
    (isKey(inSource.get(name)) || isKey(field) ? read.keys : read.texts).push({
      name,
      ...(length !== undefined ? { length } : {}),
    });
  }
  return read;
}

/** The objects of the plan the run copies records of. */
function copiedOf({ objects, recordCounts }: OneLineTextsScope): string[] {
  return [...new Set(objects)].filter(
    (objectApiName) => (recordCounts.get(objectApiName) ?? 0) > 0,
  );
}

/** Whether the user does not see a name of the object's people: said, as its texts are read for none. */
function hidesAName(objectApiName: string, fields: ReadonlyArray<{ name: string }>): boolean {
  const shown = fields.map(({ name }) => name);
  return hiddenNamesOf(objectApiName, shown).length > 0;
}

/** As many rows as the smallest page an org gives: fewer are all there are. */
const PAGE_AT_LEAST = 200;

/**
 * How the names of the run are read in its source: of each object, the
 * records the run copies, as it reads them; and of whom they point at, those
 * people by their ids.
 *
 * @param query - What reads the source; absent, each read fails, and is said.
 */
function namesReadOf(
  scope: OneLineTextsScope,
  { query, describeSource, stopped }: Pick<OneLineTextsRun, 'query' | 'describeSource' | 'stopped'>,
): NamesRead {
  const copied = new Set(copiedOf(scope));
  /** How many records of an object were asked for those columns: a page asked again goes on from there. */
  const asked = new Map<string, number>();
  const read = (soql: string): Promise<Record<string, unknown>[]> => {
    if (!query) return Promise.reject(new Error('The run has no read of its source.'));
    return query(soql).then((rows) => [...rows]);
  };
  const pages: NamesRead['pages'] = async function* (objectApiName, select, most, afterId) {
    const ids = scope.parentIds.get(objectApiName);
    const reading = `${select.join(', ')} of ${objectApiName}`;
    const count = Math.min(most, ids?.length ?? scope.recordCounts.get(objectApiName) ?? 0);
    let after = afterId;
    for (let at = asked.get(reading) ?? 0; at < count;) {
      const chunk = ids?.slice(at, Math.min(at + IDS_PER_READ, count));
      const rows = await read(
        chunk
          ? namesStatement(objectApiName, select, `Id IN (${idLists(chunk)[0]})`, chunk.length)
          : namesStatement(
              objectApiName,
              select,
              undefined,
              Math.min(NAMES_PAGE, count - at),
              after,
            ),
      );
      const last = rows.at(-1)?.['Id'];
      // A page holds as many rows as the org makes it: the next one starts
      // past its last row, and an empty one is the end of the table.
      if (!chunk && rows.length === 0) return;
      at += chunk?.length ?? rows.length;
      asked.set(reading, at);
      yield rows;
      if (!chunk) {
        if (typeof last !== 'string') return;
        after = last;
      }
    }
  };
  return {
    copied: (objectApiName) => copied.has(objectApiName),
    describe: async (objectApiName) =>
      describeSource && !scope.describes.has(objectApiName)
        ? fieldInfosOf(await describeSource(objectApiName))
        : sourceFieldsOf(scope, objectApiName),
    as: (objectApiName, fields) =>
      anonymizedAs(EVERYTHING, objectApiName, ruledOf(scope, objectApiName), fields, {}),
    pages,
    // The read gives the first page of an answer alone: one as full as the
    // smallest an org gives may be all there is, or not.
    query: async (soql, onCut) => {
      const rows = await read(soql);
      if (rows.length >= PAGE_AT_LEAST) onCut?.();
      return rows;
    },
    // Asked of a run that takes up another, which Autopilot never does.
    prefixOf: () => Promise.resolve(undefined),
    perRequest: (objectApiName) => (scope.parentIds.has(objectApiName) ? IDS_PER_READ : NAMES_PAGE),
    people: {
      // Each record goes in under the user who runs it: no owner is written.
      users: true,
      // The run copies the first records of a table, whomever they point at.
      whole: () => false,
      few: () => true,
      apart: true,
      cutAt: PAGE_AT_LEAST,
      ...(scope.countSource ? { count: scope.countSource } : {}),
      as: (objectApiName, selected, described) =>
        anonymizedAs(EVERYTHING, objectApiName, [...selected], [...described], {}),
    },
    stopped,
  };
}

/** The texts of one line of a run: see the module's comment. */
export class OneLineTexts {
  private readonly names: NamesOfTheRun;
  private readonly objects = new Map<string, Promise<ObjectRead>>();
  private readonly read = new AnonymizedAsWritten();
  /** What says of a field that it holds a name, an email or a phone. */
  private readonly categories = new ForgeAnonymizer();
  /** What the replacements the run draws are keyed with: said nowhere, another one every run. */
  private readonly key = randomBytes(32);
  private requests = 0;
  /** The run's rules, by the object they are of. */
  private readonly rules = new Map<string, AutopilotAnonymizationRule[]>();

  constructor(private readonly run: OneLineTextsRun) {
    for (const rule of run.rules) {
      const held = this.rules.get(rule.objectApiName);
      if (held) held.push(rule);
      else this.rules.set(rule.objectApiName, [rule]);
    }
    this.names = new NamesOfTheRun((request) => this.written(request));
  }

  /** What the run writes for fields of a record: what it writes on the record itself. */
  private written({
    objectApiName,
    records,
    sourceIds,
    fields,
  }: ForgeAnonymizeRequest): Record<string, unknown>[] {
    const ruled = this.rules.get(objectApiName) ?? [];
    // Of someone the run does not copy, no rule says anything: made up as a copy's name is.
    const made = ({ name, length }: PIIFieldInfo): AutopilotAnonymizationRule => ({
      objectApiName: objectApiName as AutopilotAnonymizationRule['objectApiName'],
      fieldApiName: name,
      method: 'fake',
      piiCategory: 'PII',
      aiConfidence: 1,
      userOverridden: false,
      fieldType: 'string',
      ...(length !== undefined ? { fieldLength: length } : {}),
    });
    return this.run.anonymizer.anonymize(
      records.map((record, at) => ({ ...record, Id: sourceIds[at] })),
      fields.map((field) => ruled.find((rule) => rule.fieldApiName === field.name) ?? made(field)),
      objectApiName as AutopilotAnonymizationRule['objectApiName'],
    );
  }

  /** Read who the run copies, before its first write: a read refused is kept, for {@link report}. */
  async readAhead(): Promise<void> {
    const { query, describeSource, stopped } = this.run;
    const counted: SoqlQuery | undefined =
      query &&
      ((soql) => {
        this.requests++;
        return query(soql);
      });
    const copied = copiedOf(this.run);
    for (const objectApiName of copied) {
      const described = this.run.describes.get(objectApiName);
      if (described && hidesAName(objectApiName, described.fields)) {
        this.names.notRead(objectApiName, NAME_HIDDEN);
      }
    }
    await this.names.readAhead(
      copied.map((objectApiName) => ({ objectApiName })),
      namesReadOf(this.run, {
        ...(counted ? { query: counted } : {}),
        ...(describeSource ? { describeSource } : {}),
        stopped,
      }),
    );
  }

  private objectOf(objectApiName: string): Promise<ObjectRead> {
    let object = this.objects.get(objectApiName);
    if (!object) {
      object = this.openObject(objectApiName);
      this.objects.set(objectApiName, object);
    }
    return object;
  }

  private async openObject(objectApiName: string): Promise<ObjectRead> {
    const as = anonymizedAs(
      EVERYTHING,
      objectApiName,
      ruledOf(this.run, objectApiName),
      sourceFieldsOf(this.run, objectApiName),
      {},
    );
    const { texts, keys } = await textsOf(this.run, objectApiName);
    const kindOf = new Map(
      as.fields.map((field) => [
        field.name,
        everythingKindOf(objectApiName, field, NAMED_BY_A_RULE),
      ]),
    );
    return {
      as,
      texts,
      keys,
      asTexts: new Set([
        ...texts.map(({ name }) => name),
        ...[...kindOf].flatMap(([name, kind]) => (kind === 'free_text' ? [name] : [])),
      ]),
      empties: [...kindOf].flatMap(([name, kind]) => (everythingEmpties(kind, name) ? [name] : [])),
    };
  }

  /**
   * Take a page of records as the source holds them, before anything of them
   * is anonymized: for the values to look for in their texts.
   *
   * @param rows - The records, which the run anonymizes in place.
   * @returns What redacts their texts of one line, called once the run has
   *   written over everything else: a text is given what the record ends with.
   */
  async take(
    objectApiName: string,
    rows: Record<string, unknown>[],
  ): Promise<() => RecordByRecord<void>> {
    const nothing = (): RecordByRecord<void> => forEachRecord([], () => {});
    if (rows.length === 0) return nothing;
    const { as, texts, keys, asTexts, empties } = await this.objectOf(objectApiName);
    const sources = rows.map((row) => ({ ...row }));
    const around = this.names.of(as, sources);
    // One the rows go without, an encrypted field read masked, is not read.
    const there = texts.filter(({ name }) => rows.some((row) => name in row));
    this.read.note(objectApiName, [], there, {}, rows);
    const senders = (this.rules.get(objectApiName) ?? []).filter(
      ({ fieldApiName, method, unique }) =>
        namesSomeoneElse(fieldApiName) && method === 'fake' && unique !== true,
    );
    if (texts.length + keys.length + senders.length === 0) return nothing;
    const keysRead = this.read.keys.of(objectApiName, keys);
    const lostItsEnd = this.read.cut.of(objectApiName);
    const digest = (input: string): string =>
      createHmac('sha256', this.key).update(input).digest('hex');
    return () =>
      forEachRecord(rows, (written, at) => {
        const original = sources[at];
        // Whoever wrote in, and an assistant, take the name of the record the run copies of them.
        for (const { fieldApiName: name, fieldLength } of senders) {
          if (typeof written[name] !== 'string') continue;
          const theirs = nameOfTheirRecord(name, original[name], around(at));
          if (theirs !== undefined) written[name] = theirs.slice(0, fieldLength);
        }
        const values = valuesOfTheRow({
          original,
          written,
          fields: as.fields,
          texts: asTexts,
          emptied: new Set([
            ...empties,
            ...as.fields.flatMap(({ name }) => (written[name] === null ? [name] : [])),
          ]),
          categoryOf: (field) => this.categories.categoryOf(objectApiName, field, true),
        });
        // Each text as the run is about to write it: one the target types as a
        // phone or an email was made unreachable by now, and the source's value
        // would put the real number back.
        const known = { values, names: around(at), digest, addressOf: this.run.addressOf };
        redactShortTexts(texts, written, written, {
          ...known,
          numberOf: this.run.numberOf,
          lostItsEnd,
        });
        readKeys(keysRead, written, known);
      });
  }

  /**
   * What the run's result says of it, as a clone's does: the texts it read, by
   * object and field, the keys left as read that hold personal data, and the names it read them for — how many, the requests
   * that took, and the objects whose names it could not read. No value of any.
   */
  report(): {
    shortTexts?: ForgeFieldsAnonymized[];
    heldInKeys?: HeldInKeys;
    textsCut?: TextsCut;
    namesInTexts?: NamesInTexts;
  } {
    const { shortTexts, heldInKeys, textsCut } = this.read.report();
    const { namesInTexts } = this.names.report();
    return {
      ...(shortTexts ? { shortTexts } : {}),
      ...(heldInKeys ? { heldInKeys } : {}),
      ...(textsCut ? { textsCut } : {}),
      ...(namesInTexts ? { namesInTexts: { ...namesInTexts, requests: this.requests } } : {}),
    };
  }
}

/**
 * What a run is to read its texts of one line for, as its plan says it before
 * it starts: the fields, the objects whose names it reads first, the requests
 * to the source that takes, whether it copies more people or companies than it
 * keeps the names of, and the names it may not read. No record is read.
 */
export async function plannedOneLineTexts(
  scope: OneLineTextsScope,
): Promise<AutopilotOneLineTexts> {
  const shortTexts: ForgeFieldsAnonymized[] = [];
  const unread: NonNullable<NamesInTexts['unread']> = [];
  /** The records of each object, in the order the run writes them. */
  const records = new Map<string, number>();
  const copied = copiedOf(scope).filter((objectApiName) => scope.describes.has(objectApiName));
  const texts = await inPool(
    copied.map((objectApiName) => async () => (await textsOf(scope, objectApiName)).texts),
    DESCRIBED_AT_ONCE,
  );
  for (const [at, objectApiName] of copied.entries()) {
    records.set(objectApiName, scope.recordCounts.get(objectApiName) ?? 0);
    if (texts[at].length > 0) {
      shortTexts.push({ objectApiName, fields: texts[at].map(({ name }) => name).sort() });
    }
    if (hidesAName(objectApiName, sourceFieldsOf(scope, objectApiName))) {
      unread.push({ objectApiName, code: NAME_HIDDEN });
    }
  }
  // All the objects at once: they share the bound on the names a run keeps.
  const {
    from: namesFrom,
    requests,
    tiedNotCounted,
    past,
  } = await namesAheadOf(
    records,
    namesReadOf(scope, { stopped: () => false }),
    scope.personAccounts,
  );
  return {
    shortTexts,
    namesFrom,
    requests,
    ...(tiedNotCounted ? { tiedNotCounted } : {}),
    ...(past ? { past } : {}),
    ...(unread.length > 0 ? { unread } : {}),
  };
}
