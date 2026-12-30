/**
 * The second pass of a dry run: the updates that fill in the lookups a row
 * went in without, its record not written yet, judged and sent to no org.
 *
 * A dry run said nothing of them. A lookup only an insert sets, left empty
 * for good, and an update a validation rule of the target refuses were first
 * told by the real run, which ended partial where its dry run had ended a
 * success.
 *
 * The run's own pass takes them (`CycleFkPass`), over a target that answers
 * from what the run read of it: the validation rules, each evaluated on the
 * record as the update leaves it (`ruleOnUpdate`). An update one of them
 * refuses comes back refused in Salesforce's words, and the pass counts it as
 * it counts a real one. A rule whose answer is not known refuses nothing, and
 * is named among the gaps with the updates it may refuse. A lookup whose
 * record the simulation did not write either is counted once every object is
 * through, as the run counts it then.
 */

import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  FieldInfo,
  ForgeProgressEvent,
  UpdateResult,
} from '../ForgeExecutor.js';
import type { IdRemapper } from '../IdRemapper.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import {
  isPrimaryContact,
  isPrimaryRole,
  OPPORTUNITY_CONTACT_ROLE,
} from '../../../core/common/platformRecords.js';
import type { RecordTypeAvailability } from '../../../core/metadata/recordTypeAvailability.js';
import { logger } from '../../../logger.js';
import { fieldsReadBy } from '../validationRuleFormula.js';
import {
  ruleOnUpdate,
  type RuledField,
  type RuleVerdict,
  type RuledRecord,
} from '../validationRuleOnUpdate.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import { CycleFkPass, type CycleFkPatchInput } from './CycleFkPatcher.js';
import type { FoundGap } from './SimulationGaps.js';

/** The code Salesforce refuses a record with for a validation rule. */
const VALIDATION_REFUSAL = 'FIELD_CUSTOM_VALIDATION_EXCEPTION';

/** An active validation rule of the target, with its formula when it was read. */
export interface SecondPassRule {
  readonly name: string;
  readonly message: string;
  /** The field it shows its error on; absent for the top of the page. */
  readonly field?: string;
  /** Its error condition formula; absent when it could not be read. */
  readonly formula?: string;
}

/** What a dry run knows of the target's rules on one object. */
export interface SecondPassRules {
  readonly rules: readonly SecondPassRule[];
  /** The custom permissions the user the run writes as holds, in lower case; absent when not read. */
  readonly permissions?: ReadonlySet<string>;
}

/** What gives a dry run the target's rules: see {@link SimulatedSecondPass}. */
export interface JudgesTheSecondPass {
  /**
   * The active validation rules of an object of the target. Optional: without
   * it, a dry run judges the second pass by the fields only an insert sets.
   */
  secondPassRules?: (targetOrgId: string, objectApiName: string) => Promise<SecondPassRules>;
}

/** What of a run its simulated second pass reads, and where it says what it found. */
interface SimulatedRun {
  readonly pendingFkUpdates: readonly PendingFkUpdate[];
  readonly remapper: Pick<IdRemapper, 'get'>;
  readonly errors: ExecutionObjectError[];
  readonly gaps: { add(found: FoundGap): void } | null;
}

/** A rule as the pass holds it, with the updates it refuses and those it may. */
interface JudgedRule {
  readonly rule: SecondPassRule;
  readonly judge: ((record: RuledRecord) => RuleVerdict) | undefined;
  readonly refused: Set<string>;
  readonly unknown: Set<string>;
  readonly lookups: Set<string>;
}

/** What the pass knows of an object rows of which owe lookups. */
interface JudgedObject {
  readonly rules: readonly JudgedRule[];
  /** The fields its rules read, in lower case: all that is kept of a row. */
  readonly read: ReadonlySet<string>;
  readonly permissions?: ReadonlySet<string>;
  readonly fields: ReadonlyMap<string, RuledField>;
  readonly recordTypes: ReadonlyMap<string, string>;
}

/** A row that owes lookups, as its insert sent it. */
interface SentRow {
  readonly sent: Map<string, unknown>;
  readonly recordType?: string;
}

/** An object the target describes, as far as the pass reads it. */
interface DescribedObject {
  readonly recordTypes?: readonly RecordTypeAvailability[];
}

const NO_FIELDS: ReadonlyMap<string, RuledField> = new Map();

/** A record id, as a sample of an error names it. */
const RECORD_ID = /\b[A-Za-z0-9]{18}\b/g;

/** Judges the updates a dry run's second pass would send. See the module's header. */
export class SimulatedSecondPass {
  private readonly objects = new Map<string, JudgedObject>();
  private readonly rows = new Map<string, SentRow>();
  /** The lookups an update left empty, as `<record>|<field>`. */
  private readonly empty = new Set<string>();
  private readonly stillPending: PendingFkUpdate[] = [];
  /** How many of the run's lookups owed were handed to the pass already. */
  private taken = 0;
  private pass: CycleFkPass | undefined;
  /** What the pass was given: it defers the lookups it cannot resolve until the end. */
  private input: Omit<CycleFkPatchInput, 'pendingFkUpdates'> | undefined;
  /** The objects whose rules could not be read, and what the target said. */
  private readonly unread = new Map<string, string>();
  /** The opportunities a primary contact role is written for, which gives each its contact. */
  private readonly givenTheirContact = new Set<string>();

  /**
   * @param deps - What reads the target's rules.
   * @param mutes - Whether the run takes a mute, which may lend its user a
   *   bypass the user does not hold: a rule it would lift is then not known.
   * @param madeUp - The ids the simulation gives the records it would write:
   *   they are in no org, and no error names a record by one.
   */
  constructor(
    private readonly targetOrgId: string,
    private readonly deps: JudgesTheSecondPass,
    private readonly mutes = false,
    private readonly madeUp: { has(id: string): boolean } = new Set<string>(),
  ) {}

  /**
   * Read the rules of an object once rows of it owe lookups, before its write
   * is simulated: nothing is asked of the target for one whose rows owe none.
   */
  async readFor(
    objectApiName: string,
    rounds: ReadonlyArray<{ cleaned: ReadonlyArray<{ nullifiedFks: readonly unknown[] }> }>,
    fields: readonly FieldInfo[] | undefined,
    described: DescribedObject | null | undefined,
  ): Promise<void> {
    if (this.objects.has(objectApiName)) return;
    if (!rounds.some(({ cleaned }) => cleaned.some((row) => row.nullifiedFks.length > 0))) return;
    let read: SecondPassRules = { rules: [] };
    try {
      read = (await this.deps.secondPassRules?.(this.targetOrgId, objectApiName)) ?? read;
    } catch (err: unknown) {
      const reason = extractErrorMessage(err);
      this.unread.set(objectApiName, reason);
      logger.warn(
        `[forge] dry run: the validation rules of ${objectApiName} could not be read — ${reason}`,
      );
    }
    this.objects.set(objectApiName, {
      rules: read.rules.map((rule) => ({
        rule,
        judge: rule.formula === undefined ? undefined : ruleOnUpdate(rule.formula),
        refused: new Set<string>(),
        unknown: new Set<string>(),
        lookups: new Set<string>(),
      })),
      read: new Set(
        read.rules.flatMap(({ formula }) =>
          (formula === undefined ? [] : (fieldsReadBy(formula) ?? [])).map((name) =>
            name.toLowerCase(),
          ),
        ),
      ),
      ...(read.permissions ? { permissions: read.permissions } : {}),
      fields: new Map((fields ?? []).map((field) => [field.name.toLowerCase(), field])),
      // A package's record type gives a formula its name without the namespace.
      recordTypes: new Map(
        (described?.recordTypes ?? [])
          .filter((type) => !type.namespacePrefix && !type.master)
          .map((type) => [type.recordTypeId.slice(0, 15), type.developerName]),
      ),
    });
  }

  /** Keep what the insert of a row that owes lookups sent, for the rules that read it. */
  keep(objectApiName: string, id: string, payload: Readonly<Record<string, unknown>>): void {
    const object = this.objects.get(objectApiName);
    if (!object || object.rules.length === 0) return;
    const type = payload['RecordTypeId'];
    const recordType =
      typeof type === 'string' ? object.recordTypes.get(type.slice(0, 15)) : undefined;
    this.rows.set(id, {
      sent: new Map(
        Object.entries(payload)
          .map(([name, value]): [string, unknown] => [name.toLowerCase(), value])
          .filter(([name]) => object.read.has(name)),
      ),
      ...(recordType !== undefined ? { recordType } : {}),
    });
  }

  /** Note a row the run would insert: a primary contact role gives its opportunity its contact. */
  wrote(objectApiName: string, payload: Readonly<Record<string, unknown>>): void {
    if (objectApiName !== OPPORTUNITY_CONTACT_ROLE || !isPrimaryRole(payload)) return;
    this.givenTheirContact.add(String(payload['OpportunityId']));
  }

  /**
   * Judge the updates of the lookups owed whose record is written by now, as
   * the run sends them after each object: what a row written next needs of
   * them is known then.
   */
  async settle({ pendingFkUpdates: owed, remapper }: SimulatedRun): Promise<void> {
    const due = this.stillPending.splice(0, this.stillPending.length);
    for (let at = this.taken; at < owed.length; at++) due.push(owed[at]);
    this.taken = owed.length;
    if (due.length === 0) return;
    this.input ??= {
      remapper,
      targetOrgId: this.targetOrgId,
      enabled: true,
      deferUnresolved: true,
      stillPending: this.stillPending,
      onProgress: () => undefined,
      updateRecords: (_orgId, objectApiName, updates) =>
        Promise.resolve(updates.map((update) => this.answerTo(objectApiName, update))),
    };
    this.pass ??= new CycleFkPass(this.input);
    for (const { newId, fieldName, sourceRefId, insertOnly } of due) {
      if (insertOnly && remapper.get(sourceRefId)) this.empty.add(`${newId}|${fieldName}`);
    }
    await this.pass.patch(due);
  }

  /** Whether the run leaves `field` of the record it would create under `id` empty for good. */
  leavesEmpty(id: string, field: string): boolean {
    return this.empty.has(`${id}|${field}`);
  }

  /**
   * Judge what is left to, once every object is through, and tell the run
   * what the pass came to: the error entry a real run ends with, the gaps of
   * the rules that refuse an update or may, and a line that says it.
   *
   * @param inTheClone - Of the lookups whose record is not written, those the
   *   run counts as left empty, or fills in with the record the target holds:
   *   one at a record outside the clone is said apart, and counted by neither.
   *   An opportunity's contact its primary
   *   contact role gives it is not, as a run finds it filled in
   *   (`InsertOnlyLookups.ts`).
   * @param leftOut - What the run says of a lookup at a record it did not write.
   */
  async end(
    run: SimulatedRun,
    onProgress: (event: ForgeProgressEvent) => void,
    inTheClone: (
      owed: readonly PendingFkUpdate[],
    ) => PendingFkUpdate[] | Promise<PendingFkUpdate[]>,
    leftOut?: CycleFkPatchInput['leftOut'],
  ): Promise<void> {
    await this.settle(run);
    if (this.input) Object.assign(this.input, { deferUnresolved: false, leftOut });
    const left = (await inTheClone(this.stillPending)).filter(
      ({ objectApiName, fieldName, newId }) =>
        !isPrimaryContact(objectApiName, fieldName) || !this.givenTheirContact.has(newId),
    );
    await this.pass?.patch(left);
    const error = this.pass?.finish();
    if (error) run.errors.push({ ...error, samples: this.namedByTheSource(error.samples, run) });
    for (const [objectApiName, { rules }] of this.objects) {
      for (const judged of rules) this.tell(objectApiName, judged, run);
    }
    const said = [...this.unread].map(
      ([objectApiName, reason]) =>
        `the validation rules of ${objectApiName} could not be read (${reason}): whether one ` +
        'refuses the update that fills in its lookups is not known',
    );
    if (error) {
      const { failedCount } = error;
      said.unshift(
        `${failedCount} lookup${failedCount === 1 ? '' : 's'} would stay empty once every record ` +
          'is written: see errors',
      );
    }
    for (const words of said) {
      const message = `[dry-run] second pass: ${words}`;
      onProgress({ objectName: '__pass2__', status: 'running', progress: 100, message });
    }
  }

  /** `samples`, each record that has only an id the simulation made up named by its source's. */
  private namedByTheSource(
    samples: readonly ExecutionErrorSample[],
    { pendingFkUpdates, remapper }: SimulatedRun,
  ): ExecutionErrorSample[] {
    const sourceOf = (id: string): string | undefined => {
      for (const { newId, sourceId, sourceRefId } of pendingFkUpdates) {
        if (newId === id) return sourceId;
        if (remapper.get(sourceRefId) === id) return sourceRefId;
      }
      return undefined;
    };
    const named = (text: string): string =>
      text.replace(RECORD_ID, (id) =>
        this.madeUp.has(id) ? `<source ${sourceOf(id) ?? '?'}>` : id,
      );
    return samples.map(({ recordSummary, messages }) => ({
      recordSummary: named(recordSummary),
      messages: messages.map(named),
    }));
  }

  /** What the target would answer to one update, by the rules read of its object. */
  private answerTo(objectApiName: string, update: Readonly<Record<string, unknown>>): UpdateResult {
    const id = String(update['Id']);
    const lookups = Object.keys(update).filter((field) => field !== 'Id');
    const object = this.objects.get(objectApiName);
    const row = this.rows.get(id);
    const record: RuledRecord = {
      sent: row?.sent ?? new Map<string, unknown>(),
      filled: new Map(lookups.map((field) => [field.toLowerCase(), update[field]])),
      // A row the pass was not told of has no value to be told by.
      fields: row ? (object?.fields ?? NO_FIELDS) : NO_FIELDS,
      ...(object?.permissions ? { permissions: object.permissions } : {}),
      ...(this.mutes ? { mayHoldMore: true as const } : {}),
      ...(row?.recordType !== undefined ? { recordType: row.recordType } : {}),
    };
    const refusing: SecondPassRule[] = [];
    for (const judged of object?.rules ?? []) {
      const verdict = judged.judge ? judged.judge(record) : 'unknown';
      if (verdict === 'passes') continue;
      judged[verdict === 'refuses' ? 'refused' : 'unknown'].add(id);
      for (const field of lookups) judged.lookups.add(field);
      if (verdict === 'refuses') refusing.push(judged.rule);
    }
    for (const field of lookups) {
      if (refusing.length > 0) this.empty.add(`${id}|${field}`);
      else {
        this.empty.delete(`${id}|${field}`);
        row?.sent.set(field.toLowerCase(), update[field]);
      }
    }
    return {
      id,
      success: refusing.length === 0,
      errors: refusing.map(({ message }) => `${VALIDATION_REFUSAL}: ${message}`),
      ...(refusing.length > 0
        ? {
            errorDetails: refusing.map(({ message, field }) => ({
              statusCode: VALIDATION_REFUSAL,
              message,
              fields: field === undefined ? [] : [field],
            })),
          }
        : {}),
    };
  }

  /** The gap of a rule that refuses updates of the pass, or may; none of one that lets them by. */
  private tell(objectApiName: string, judged: JudgedRule, { gaps }: SimulatedRun): void {
    const { rule, refused, unknown, lookups } = judged;
    if (refused.size === 0 && unknown.size === 0) return;
    gaps?.add({
      kind: 'validation_rule',
      severity: 'warning',
      objectApiName,
      ...(rule.field !== undefined ? { field: rule.field } : {}),
      value: rule.name,
      rows: refused.size + unknown.size,
      detail: {
        rule: rule.name,
        message: rule.message,
        secondPassLookups: [...lookups],
        ...(refused.size > 0 ? { secondPassRefused: refused.size } : {}),
        ...(unknown.size > 0 ? { secondPassUnknown: unknown.size } : {}),
      },
      decisions: ['ignore'],
    });
  }
}
