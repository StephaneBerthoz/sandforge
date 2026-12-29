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
import { contactFieldHeldIn } from './personAccountMasking.js';
import { comesAgain } from './refusedToStay.js';
import { methodsThatDo } from './methodsThatDo.js';
import { madeUpWhereRequired } from './requiredValues.js';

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
}

/** How a field is written again. */
type Way = 'made-up' | 'like-it' | 'form' | 'listed' | 'emptied' | 'left-out';

interface Step {
  way: Way;
  value?: unknown;
}

/** A field of a row the org refused: why, first, and what is left to try. */
interface Stand {
  by: MaskedValueRefusal;
  /** The refusal, its numbers and ids left out: what is learned of it holds for the next rows. */
  about: string;
  said: string;
  plan: Step[];
  now?: Step;
}

/** What a refusal came to over the rows of the run. */
interface Known {
  cure?: Way;
  refused: Map<Way, number>;
}

/** Rows refused with a field written one way, none taken, before that way is tried no more. */
const TRIED_FOR_NOTHING = 200;

/** The most refusals remembered. */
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
  ): Step[] {
    const known = this.known.get(about);
    const steps = this.stepsOf(field, by, row, original, points).filter(
      ({ way, value }) =>
        (way === 'left-out' || value !== row[field]) &&
        (known?.cure !== undefined || (known?.refused.get(way) ?? 0) < TRIED_FOR_NOTHING),
    );
    const cured = steps.filter(({ way }) => way === known?.cure);
    return [...cured, ...steps.filter((step) => !cured.includes(step))];
  }

  /** Keep what a refusal came to with a field written one way. */
  learn({ about, now }: Stand, taken: boolean): void {
    if (!now) return;
    let known = this.known.get(about);
    if (!known) {
      if (this.known.size >= REMEMBERED) return;
      this.known.set(about, (known = { refused: new Map() }));
    }
    if (taken) known.cure = now.way;
    else known.refused.set(now.way, (known.refused.get(now.way) ?? 0) + 1);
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
    const out: Step[] = others ? [{ way: 'left-out' }] : [];
    const point = points.has(field);
    if (point && points.tried) return out;
    const type = described.type?.toLowerCase() ?? 'string';
    const emptied: Step[] =
      described.nillable === true && by !== 'required' && typeof read !== 'boolean'
        ? [{ way: 'emptied', value: null }]
        : [];
    const madeUp = (way: Way, attempts: readonly number[], likeIt?: boolean): Step[] =>
      attempts.flatMap((attempt) => {
        const value = this.makesUp(rule, read, attempt, likeIt);
        return value === undefined ? [] : [{ way, value }];
      });
    if (point && by !== 'duplicate') {
      const forms = points.forms(field).map((value): Step => ({ way: 'form', value }));
      return [...forms, ...emptied, ...out];
    }
    if (holdsText(type) || holdsNumber(type)) {
      const layout: Step[] =
        contactPointOf(field, type) === 'phone'
          ? points.forms(field).map((value): Step => ({ way: 'form', value }))
          : madeUp('like-it', [0, 1], true);
      return [
        ...madeUp('made-up', by === 'duplicate' ? [0, 1, 2] : [0]),
        ...emptied,
        ...layout,
        ...out,
      ];
    }
    if (described.picklistValues && described.picklistValues.length > 0) {
      const listed = this.otherListed(rule, described.picklistValues, read);
      return [
        ...emptied,
        ...(listed === undefined ? [] : [{ way: 'listed' as const, value: listed }]),
        ...out,
      ];
    }
    const plain = madeUpWhereRequired(type, '00000000');
    return [
      ...emptied,
      ...(plain === undefined || plain === read ? [] : [{ way: 'made-up' as const, value: plain }]),
      ...out,
    ];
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
        const plan = this.values.planOf(field, { by, about }, row, original, points);
        stand = { by, about, said: detail.message, plan };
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
    values: MaskedValueInstead[];
    keepsIds: string[];
  } {
    const values: MaskedValueInstead[] = [];
    const keepsIds: string[] = [];
    for (const [index, stands] of this.stands) {
      const id = idOf(index);
      if (id === undefined) continue;
      let keeps = false;
      for (const [field, { by, now, said }] of stands) {
        if (!now) continue;
        const one: MaskedValueInstead = {
          field,
          by,
          madeUp: now.way !== 'left-out' && now.value !== null ? 1 : 0,
          emptied: now.value === null ? 1 : 0,
          kept: now.way === 'left-out' ? 1 : 0,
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
export function addValue(sum: MaskedValueInstead[], one: MaskedValueInstead): void {
  const known = sum.find(({ field, by }) => field === one.field && by === one.by);
  if (!known) {
    sum.push({ ...one });
    return;
  }
  // The methods that would have a record keep nothing are fewer.
  if (one.kept > 0) known.methods = one.methods;
  known.madeUp += one.madeUp;
  known.emptied += one.emptied;
  known.kept += one.kept;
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
