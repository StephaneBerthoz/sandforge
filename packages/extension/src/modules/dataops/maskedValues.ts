/**
 * A masked record the org refuses for the value of one of its masked fields,
 * sent again with that field written another way.
 *
 * An org takes or refuses a record whole. Three contacts masked together, one
 * passport number refused as another's, and the name, the email and the phone
 * of two of them stayed as they were for it. A refusal that names a field the
 * run writes has the record go again, the field in question
 * - made up: a value of its own, within the field's length;
 * - then emptied, where it may be empty;
 * - then made up in the layout of the value it replaces, which a rule on its
 *   format took;
 * - then left out, so that every other field is masked: the record keeps what
 *   it held there, is counted as still holding it, and is named by its Id.
 * A picked value goes as another of its list, a date as one that says nothing.
 * A phone or an email the org refuses for its format is tried in other forms
 * first (`maskedContactPoints.ts`), in the same loop.
 *
 * A refusal about no masked field — a rule on a field the run does not write,
 * a locked record — is left as it is: no value would cure it.
 */

import { createHmac } from 'node:crypto';
import type { MaskedValueInstead, MaskedValueRefusal } from '@sandforge/shared';
import { ALREADY_EXISTS_ERROR } from '@sandforge/shared';
import type { SaveErrorDetail } from '../../core/common/existingRecordMatch.js';
import { RESTRICTED_PICKLIST_REFUSAL } from '../../core/common/refusedFields.js';
import { contactPointOf } from '../../core/precheck/PIIDetector.js';
import { namesTheField } from '../forge/uniqueRefusal.js';
import { holdsNumber, holdsText, type RuleOnItsField } from './fieldTakes.js';
import { firstNamed } from './heldBySnapshot.js';
import { contactFieldHeldIn } from './personAccountMasking.js';
import { salesforceNeverTakes } from './neverChanged.js';
import { comesAgain } from './refusedToStay.js';
import { methodsThatDo } from './methodsThatDo.js';
import { madeUpWhereRequired } from './requiredValues.js';
import { layoutOf } from './valuesApart.js';

type Row = Record<string, unknown>;

/** A field as a describe gives it, as far as another value of it goes. */
export interface DescribedForValues {
  name: string;
  label?: string;
  type?: string;
  nillable?: boolean;
  picklistValues?: ReadonlyArray<{ value: string; active?: boolean }> | null;
}

/** What makes up another value for a field: `AnonymizationEngine.madeUpFor`. */
export type MakesUp = (
  rule: RuleOnItsField,
  read: unknown,
  attempt: number,
  likeIt?: boolean,
) => string | number | undefined;

/** What the phones and emails of a row are written with: `MaskedContactPoints`' forms. */
export interface PointsOfARow {
  /** Whether the field is one, by its type. */
  has: (field: string) => boolean;
  /** Its forms, first to last; of a number in a text field, one kept for fiction. */
  forms: (field: string) => readonly string[];
  /** Whether they were all tried on the row. */
  tried: boolean;
  /** Whether some were passed over on it, having had none of the rows before it taken. */
  shortened: boolean;
}

/** What a tally holds of a field: what a result says of it, and which records keep their value there. */
export interface ValueInstead extends MaskedValueInstead {
  /** The Ids of the records `kept` counts, the first of them. */
  keptIds?: string[];
}

/** How a field is written again. */
type Way = 'made-up' | 'like-it' | 'form' | 'listed' | 'emptied' | 'left-out';

interface Step {
  way: Way;
  value?: unknown;
  /** What its refusals are counted by beside the way: the layout of the value it replaces. */
  layout: string;
}

/** A field of a row the org refused: why, first, and what is left to try. */
interface Stand {
  by: MaskedValueRefusal;
  /** The refusal, its numbers and ids left out: what is learned of it holds for the next rows. */
  about: string;
  said: string;
  plan: Step[];
  /** Set when a way was not tried on the row: it had none of the rows like it taken. */
  shortened: boolean;
  now?: Step;
}

/** What a refusal came to over the rows of the run. */
interface Known {
  /** How many rows it took with another value, by the way it was written: the way of most goes first. */
  taken: Map<Way, number>;
  /**
   * How many rows in a row it refused again, by the way the field was written
   * and the layout of the value replaced ({@link countedAs}). Not by the way
   * alone: a value goes in the layout of the one it replaces, and a rule that
   * refuses the oldest contacts' numbers takes the others'.
   */
  refused: Map<string, number>;
}

/** Rows refused with a field written one way, none taken, before that way is tried no more. */
const TRIED_FOR_NOTHING = 200;

/** The most refusals remembered, and the most ways and layouts of each. */
const REMEMBERED = 1_000;

/** Characters under which a label is a word of any sentence. */
const SHORTEST_LABEL = 4;

/** The code a validation rule refuses a record with, or a trigger that puts an error on it. */
const VALIDATION_REFUSAL = 'FIELD_CUSTOM_VALIDATION_EXCEPTION';

/** What refused a field's value, by the code the org answers. */
const REFUSED_BY: ReadonlyMap<string, MaskedValueRefusal> = new Map([
  [ALREADY_EXISTS_ERROR, 'duplicate'],
  ['STRING_TOO_LONG', 'too-long'],
  ['REQUIRED_FIELD_MISSING', 'required'],
  [RESTRICTED_PICKLIST_REFUSAL, 'picklist'],
  [VALIDATION_REFUSAL, 'rule'],
]);

/** The fields one object's rules write, and what the org's refusals of them came to so far. */
export class MaskedValues {
  private readonly rules = new Map<string, RuleOnItsField>();
  private readonly fields = new Map<string, DescribedForValues>();
  private readonly known = new Map<string, Known>();

  /**
   * @param makesUp - Makes up another value for a record, by the run's key.
   */
  constructor(
    fields: readonly DescribedForValues[],
    rules: readonly RuleOnItsField[],
    private readonly makesUp: MakesUp,
  ) {
    const described = new Map(fields.map((field) => [field.name, field]));
    for (const rule of rules) {
      this.rules.set(rule.fieldApiName, rule);
      this.fields.set(
        rule.fieldApiName,
        described.get(rule.fieldApiName) ?? { name: rule.fieldApiName },
      );
    }
  }

  /** The rows of one update, tried again together. */
  batch(): MaskedValuesOfABatch {
    return new MaskedValuesOfABatch(this);
  }

  /** The fields of `row` whose API name or label the words of a refusal hold. */
  quotedIn({ message }: SaveErrorDetail, row: Row): string[] {
    return this.carried(row).filter((name) => {
      const label = this.fields.get(name)?.label ?? '';
      return (
        namesTheField([message], name) ||
        (label.length >= SHORTEST_LABEL && holdsWords(message, label))
      );
    });
  }

  /** Per field of `row` a refusal is about, why; undefined when one of its errors is about none. */
  refusedOn(
    details: readonly SaveErrorDetail[],
    row: Row,
  ): Map<string, { by: MaskedValueRefusal; detail: SaveErrorDetail }> | undefined {
    // No value of a record no one may change would be taken.
    if (salesforceNeverTakes(details)) return undefined;
    const on = new Map<string, { by: MaskedValueRefusal; detail: SaveErrorDetail }>();
    for (const detail of details) {
      const about = comesAgain(detail) ? this.aboutFields(detail, row) : [];
      if (about.length === 0) return undefined;
      const by = REFUSED_BY.get(detail.statusCode) ?? 'format';
      for (const field of about) if (!on.has(field)) on.set(field, { by, detail });
    }
    return on.size > 0 ? on : undefined;
  }

  /** What a field refused so is tried with, what took the rows before it first. */
  planOf(
    field: string,
    { by, about }: Pick<Stand, 'by' | 'about'>,
    row: Row,
    original: Row,
    points: PointsOfARow,
  ): Pick<Stand, 'plan' | 'shortened'> {
    const known = this.known.get(about);
    const steps = this.stepsOf(field, by, row, original, points).filter(
      ({ way, value }) => way === 'left-out' || value !== row[field],
    );
    if (!known) return { plan: steps, shortened: points.shortened };
    const plan = steps.filter(
      (step) =>
        known.taken.size > 0 || (known.refused.get(countedAs(step)) ?? 0) < TRIED_FOR_NOTHING,
    );
    const shortened = points.shortened || plan.length < steps.length;
    const taken = ({ way }: Step): number => known.taken.get(way) ?? 0;
    return { plan: plan.sort((a, b) => taken(b) - taken(a)), shortened };
  }

  /**
   * Keep what a refusal came to with a field written one way. A row taken
   * without the field keeps its value, so that way is not counted among those
   * tried first: it went before what writes another value, and one record that
   * could only keep its number had every record after it keep theirs.
   */
  learn({ about, now }: Stand, taken: boolean): void {
    if (!now) return;
    let known = this.known.get(about);
    if (!known) {
      if (this.known.size >= REMEMBERED) return;
      this.known.set(about, (known = { taken: new Map(), refused: new Map() }));
    }
    const as = countedAs(now);
    if (taken) {
      known.refused.delete(as);
      if (now.way !== 'left-out') known.taken.set(now.way, (known.taken.get(now.way) ?? 0) + 1);
      return;
    }
    const count = known.refused.get(as);
    if (count === undefined && known.refused.size >= REMEMBERED) return;
    known.refused.set(as, (count ?? 0) + 1);
  }

  /** The method of the rule that writes `field`, and those to give it in its place. */
  methodsOf(
    field: string,
    by: MaskedValueRefusal,
    kept: boolean,
  ): Pick<MaskedValueInstead, 'method' | 'methods'> {
    const rule = this.rules.get(field) ?? { method: 'mask' as const };
    return { method: rule.method, methods: methodsThatDo(rule, by, kept) };
  }

  private carried(row: Row): string[] {
    return [...this.rules.keys()].filter((name) => name in row);
  }

  private aboutFields(detail: SaveErrorDetail, row: Row): string[] {
    const carried = this.carried(row);
    if (detail.statusCode === ALREADY_EXISTS_ERROR) {
      // `duplicate value found: Passport__c duplicates value on record with id: …`:
      // the field is in the words alone, and `<unknown>` for two rows of one call.
      const refusal = [`${ALREADY_EXISTS_ERROR}: ${detail.message}`];
      const named = carried.filter((name) =>
        namesHeldBy(name).some((each) => namesTheField(refusal, each)),
      );
      if (named.length > 0) return named;
      return carried.filter((name) => this.rules.get(name)?.takes?.unique === true);
    }
    const wanted = new Set(detail.fields.map((field) => field.toLowerCase()));
    const named = carried.filter((name) =>
      namesHeldBy(name).some((each) => wanted.has(each.toLowerCase())),
    );
    return named.length > 0 ? named : this.quotedIn(detail, row);
  }

  private stepsOf(
    field: string,
    by: MaskedValueRefusal,
    row: Row,
    original: Row,
    points: PointsOfARow,
  ): Step[] {
    const rule = this.rules.get(field);
    const described = this.fields.get(field);
    const read = original[field];
    if (!rule || !described || read === undefined || read === null) return [];
    // A record with nothing else to write is no better masked without its one field.
    const others = Object.keys(row).some((key) => key !== 'Id' && key !== field);
    const layout = layoutOf(read);
    const step = (way: Way, value?: unknown): Step => ({ way, value, layout });
    const out = others ? [step('left-out')] : [];
    const point = points.has(field);
    if (point && points.tried) return out;
    const type = described.type?.toLowerCase() ?? 'string';
    const emptied =
      described.nillable === true && by !== 'required' && typeof read !== 'boolean'
        ? [step('emptied', null)]
        : [];
    const madeUp = (attempts: readonly number[]): Step[] =>
      attempts.flatMap((attempt) => {
        const value = this.makesUp(rule, read, attempt);
        return value === undefined ? [] : [step('made-up', value)];
      });
    const forms = (): Step[] => points.forms(field).map((value) => step('form', value));
    if (point && by !== 'duplicate') return [...forms(), ...emptied, ...out];
    if (holdsText(type) || holdsNumber(type)) {
      return [
        ...madeUp(by === 'duplicate' ? [0, 1, 2] : [0]),
        ...emptied,
        ...(contactPointOf(field, type) === 'phone' ? forms() : this.likeIt(rule, read)),
        ...out,
      ];
    }
    if (described.picklistValues && described.picklistValues.length > 0) {
      const listed = this.otherListed(rule, described.picklistValues, read);
      return [...emptied, ...(listed === undefined ? [] : [step('listed', listed)]), ...out];
    }
    const plain = madeUpWhereRequired(type, '00000000');
    return [
      ...emptied,
      ...(plain === undefined || plain === read ? [] : [step('made-up', plain)]),
      ...out,
    ];
  }

  /**
   * A value in the layout of `read`, then one that keeps the letters it opens
   * with too, counted by them: a rule may take one country's numbers alone.
   */
  private likeIt(rule: RuleOnItsField, read: unknown): Step[] {
    return [0, 1].flatMap((attempt) => {
      const value = this.makesUp(rule, read, attempt, true);
      return value === undefined
        ? []
        : [{ way: 'like-it' as const, value, layout: layoutOf(read, attempt > 0) }];
    });
  }

  /** Another active value of a list, drawn for the record: never the one it holds. */
  private otherListed(
    rule: RuleOnItsField,
    values: NonNullable<DescribedForValues['picklistValues']>,
    read: unknown,
  ): string | undefined {
    const others = values.filter(({ value, active }) => active !== false && value !== read);
    const drawn = createHmac('sha256', String(this.makesUp(rule, read, 0) ?? ''))
      .update('listed')
      .digest()
      .readUInt32BE();
    return others.length > 0 ? others[drawn % others.length].value : undefined;
  }
}

/** The rows of one update of a masking, and what each field the org refused was tried with. */
class MaskedValuesOfABatch {
  private readonly stands = new Map<number, Map<string, Stand>>();

  constructor(private readonly values: MaskedValues) {}

  /** What a refused row goes again with; nothing when no value of its fields would have it taken. */
  next(
    index: number,
    row: Row,
    details: readonly SaveErrorDetail[],
    original: Row,
    points: PointsOfARow,
  ): Row | undefined {
    // Refused again without the field, a row shows that leaving it out cured nothing.
    for (const stand of this.stands.get(index)?.values() ?? []) {
      if (stand.now?.way === 'left-out') this.values.learn(stand, false);
    }
    const on = this.values.refusedOn(details, row);
    if (!on) return undefined;
    const stands = this.stands.get(index) ?? new Map<string, Stand>();
    this.stands.set(index, stands);
    const next: Row = { ...row };
    for (const [field, { by, detail }] of on) {
      let stand = stands.get(field);
      if (stand) this.values.learn(stand, false);
      else {
        const about = refusalOf(field, detail);
        const planned = this.values.planOf(field, { by, about }, row, original, points);
        stand = { by, about, said: detail.message, ...planned };
        stands.set(field, stand);
      }
      const step = stand.plan.shift();
      if (!step) return undefined;
      stand.now = step;
      if (step.way === 'left-out') delete next[field];
      else next[field] = step.value;
    }
    return Object.keys(next).length > 1 ? next : undefined;
  }

  /** Whether a row was tried another way here. */
  holds(index: number): boolean {
    return this.stands.has(index);
  }

  /** Whether `field` of a row was written another way here. */
  wrote(index: number, field: string): boolean {
    return this.stands.get(index)?.get(field)?.now !== undefined;
  }

  /** What was tried on a row the org took. */
  taken(index: number): void {
    for (const stand of this.stands.get(index)?.values() ?? []) this.values.learn(stand, true);
  }

  /**
   * Per field, what the rows the org took hold in place of what its rule
   * writes, and the rows that keep what they held in one.
   *
   * @param idOf - The Id of a row the org took; undefined of one it refused.
   */
  outcome(idOf: (index: number) => string | undefined): {
    values: ValueInstead[];
    keepsIds: string[];
  } {
    const values: ValueInstead[] = [];
    const keepsIds: string[] = [];
    for (const [index, stands] of this.stands) {
      const id = idOf(index);
      if (id === undefined) continue;
      let keeps = false;
      for (const [field, { by, now, said, shortened }] of stands) {
        if (!now) continue;
        const one: ValueInstead = {
          field,
          by,
          madeUp: now.way !== 'left-out' && now.value !== null ? 1 : 0,
          emptied: now.value === null ? 1 : 0,
          kept: now.way === 'left-out' ? 1 : 0,
          ...(now.way === 'left-out' ? { keptIds: [id] } : {}),
          ...(now.way === 'left-out' && shortened ? { untried: 1 } : {}),
          // A rule's words are its author's, the same for every record.
          ...(by === 'rule' ? { said } : {}),
          ...this.values.methodsOf(field, by, now.way === 'left-out'),
        };
        keeps ||= one.kept > 0;
        addValue(values, one);
      }
      if (keeps) keepsIds.push(id);
    }
    return { values, keepsIds };
  }
}

export type { MaskedValuesOfABatch };

/** Add to `sum`, changed in place, what the records of a field written another way hold. */
export function addValue(sum: ValueInstead[], one: ValueInstead): void {
  const known = sum.find(({ field, by }) => field === one.field && by === one.by);
  if (!known) {
    sum.push({ ...one, ...(one.keptIds ? { keptIds: [...one.keptIds] } : {}) });
    return;
  }
  // The methods that would have a record keep nothing are fewer.
  if (one.kept > 0) known.methods = one.methods;
  known.madeUp += one.madeUp;
  known.emptied += one.emptied;
  known.kept += one.kept;
  if (one.untried) known.untried = (known.untried ?? 0) + one.untried;
  if (one.said !== undefined) known.said ??= one.said;
  if (one.keptIds) known.keptIds = firstNamed([...(known.keptIds ?? []), ...one.keptIds]);
}

/** What the refusals of a way are counted by. */
function countedAs({ way, layout }: Step): string {
  return `${way}\n${layout}`;
}

/** The names a refusal gives a field: its own and, of a person account's, the contact's. */
function namesHeldBy(field: string): string[] {
  const contact = contactFieldHeldIn(field);
  return contact === undefined || contact === field ? [field] : [field, contact];
}

/** Whether `message` holds `words` whole, whatever their case. */
function holdsWords(message: string, words: string): boolean {
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(message);
}

/** A refusal of a field, by its code, and by its words where they are a rule's. */
function refusalOf(field: string, { statusCode, message }: SaveErrorDetail): string {
  const words = statusCode === VALIDATION_REFUSAL ? message.replace(/\d+/g, '#') : '';
  return `${field}\n${statusCode}\n${words}`;
}
