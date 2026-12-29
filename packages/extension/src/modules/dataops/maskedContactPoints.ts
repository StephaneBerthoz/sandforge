/**
 * A masked record the org refuses for its phone or its email, sent again.
 *
 * A template that writes `******1234` over a phone, or a made-up address over
 * an email, meets the format rules of the org: run against one whose rule
 * wants `+33 X XX XX XX XX`, GDPR Standard had each of 250 contacts refused
 * whole, and they kept their real names, addresses and phones. A record
 * refused so goes again with the field written another way:
 * - a phone as a number of the range kept for fiction, in the layout of the
 *   number it replaces, which the rule took, then in that number's other
 *   layouts (`contactPointForms`), as a clone tries them;
 * - an email as an address nobody can be reached at, then the same under
 *   `.test`;
 * - every form refused, with the field emptied, when it may be empty, so that
 *   the record's other fields are masked all the same.
 *
 * A validation rule that names neither, its error at the top of the page or on
 * another field, is read in the org by its words (`RefusingRules`): the phones
 * and emails its formula reads are written so, and a rule that reads none of
 * them leaves the record refused. Words of no rule the run could read, and a
 * rule that reads a formula field of the record, which may read them for it,
 * have each of the record's phones and emails written so, emptied last: the
 * record is in the org already, and left refused would keep its real values.
 *
 * What the org takes at once is written as the template says. A refusal about
 * anything else is left as it is.
 */

import { createHmac } from 'node:crypto';
import type { ForgeContactPointKind } from '@sandforge/shared';
import {
  codeAndMessage,
  saveErrorDetail,
  type SaveErrorDetail,
} from '../../core/common/existingRecordMatch.js';
import {
  ContactPointNeutralizer,
  isFictionalNumber,
} from '../forge/stages/ContactPointNeutralizer.js';
import { drawnContactPointOf, otherFormsOf } from '../forge/stages/contactPointForms.js';
import type { FieldOfARefusal, RowsQuery } from '../forge/stages/refusalReads.js';
import { RefusingRules } from '../forge/stages/refusingRules.js';
import { firstNamed } from './heldBySnapshot.js';
import type { MaskingTally } from './maskingTally.js';

/** The code a validation rule refuses a record with, or a trigger that puts an error on it. */
const VALIDATION_REFUSAL = 'FIELD_CUSTOM_VALIDATION_EXCEPTION';

/** The most times the rows of one update go again. */
const MAX_TRIES = 10;

/** Rows refused with their fields written one way, none taken, before that way is tried no more. */
const TRIED_FOR_NOTHING = 200;

/**
 * The most refusals remembered, and the most ways of writing of each: one
 * whose words name the record's value is another each time.
 */
const REMEMBERED = 1_000;

/** A phone or an email field a masking writes. */
interface MaskedPoint {
  kind: ForgeContactPointKind;
  /** The most characters it takes. */
  maxLength?: number;
  mayBeEmpty: boolean;
}

/** A field as a describe gives it. */
interface DescribedField {
  name: string;
  type?: string;
  length?: number;
  nillable?: boolean;
}

/** What the org answers of a row. */
export interface UpdateAnswer {
  success: boolean;
  id?: string;
  errors?: Array<{ message: string; statusCode?: string; errorCode?: string; fields?: string[] }>;
}

type Row = Record<string, unknown>;

/** Where a refused row stands: what it was first sent as, and what is still to try. */
interface Tried {
  first: Row;
  /** The refusal the plan answers, by its words. */
  refusal: string;
  /** The fields the plan changes. */
  fields: string;
  /** What is left to try. */
  plan: Step[];
  /** What the row holds. */
  now?: Step;
  /** How many times it went again. */
  sent: number;
}

/** What a row goes again with, as one try. */
interface Step {
  values: Row;
  /** Its place among the forms tried; absent of a step that empties a field. */
  form?: number;
}

/** What a refusal came to over the rows of the run. */
interface Known {
  /** The form that had a row taken, tried first from then on. */
  cure?: number;
  /**
   * How many rows it refused again, by the way their fields were written. Not
   * one count for the refusal: a number goes in the layout of the one it
   * replaces, and a rule that refuses the oldest contacts' takes the others'.
   */
  refused: Map<string, number>;
}

/** Per field of a tally, the records the org took once the field was written another way. */
export interface ContactPointsWritten {
  fields: Array<{
    field: string;
    kind: ForgeContactPointKind;
    /** Written as a fictional number or address in place of what the template wrote. */
    otherForm: number;
    emptied: number;
  }>;
  otherFormIds: string[];
  emptiedIds: string[];
}

/**
 * The validation rules of the org a masking writes to, as its refusals are
 * read by.
 *
 * @param describe - The run's own describes, each object asked once.
 * @param asked - Told each query of the rules sent.
 */
export function rulesOfRefusals(
  conn: { tooling: { query(soql: string): PromiseLike<{ records: unknown[] }> } },
  describe: (objectApiName: string) => Promise<{ fields: readonly FieldOfARefusal[] }>,
  asked: () => void,
): RefusingRules {
  const tooling: RowsQuery = async (soql) => {
    const { records } = await conn.tooling.query(soql);
    asked();
    return records as Record<string, unknown>[];
  };
  return new RefusingRules({ tooling, describe: async (name) => (await describe(name)).fields });
}

/** The rows of one object of a masking run that the org refuses for a phone or an email. */
export class MaskedContactPoints {
  private readonly points = new Map<string, MaskedPoint>();
  private readonly known = new Map<string, Known>();

  /**
   * @param key - What the run hashes with: one number or address gives the
   *   same fiction throughout the run, and through its resume.
   * @param numbers - Draws the fictional numbers, one for the run.
   * @param validation - The object, and the validation rules of the org that
   *   refuse its records, read when one names no field of theirs; absent, no
   *   rule is read.
   */
  constructor(
    fields: readonly DescribedField[],
    masked: ReadonlySet<string>,
    private readonly key: string,
    private readonly numbers = new FictionalNumbers(key),
    private readonly validation?: { objectApiName: string; rules: RefusingRules },
  ) {
    for (const { name, type, length, nillable } of fields) {
      if ((type !== 'phone' && type !== 'email') || !masked.has(name)) continue;
      this.points.set(name, {
        kind: type,
        ...(length ? { maxLength: length } : {}),
        mayBeEmpty: nillable === true,
      });
    }
  }

  /**
   * Send the rows of an update the org refused for a phone or an email again,
   * until it takes them or nothing is left to try. `rows` and `answers` are
   * changed in place: each holds what was sent last and what came of it.
   * `tally` counts the rows taken so, those before a call that breaks too, and
   * how many times those left refused went again, or would have but for a stop,
   * and the reads of the rules that refused them.
   *
   * @param originalOf - The values a row held before the masking.
   * @param send - One more update; `rows` holds what it sends when it is called.
   * @param halted - Whether the run is to make no call more: what is refused stays refused.
   */
  async sendAgain(
    rows: Row[],
    answers: UpdateAnswer[],
    originalOf: (id: unknown) => Row | undefined,
    send: (rows: Row[]) => Promise<UpdateAnswer[]>,
    halted: () => boolean,
    tally: Pick<MaskingTally, 'contactPoints' | 'sentAgain' | 'rulesRead'>,
  ): Promise<void> {
    if (this.points.size === 0) return;
    const tried = new Map<number, Tried>();
    try {
      for (let turn = 0; turn < MAX_TRIES && !halted(); turn++) {
        await this.readRulesOf(rows, answers);
        if (halted()) break;
        const at: number[] = [];
        answers.forEach((answer, index) => {
          if (answer.success || index >= rows.length) return;
          const next = this.next(tried, index, rows[index], answer, originalOf);
          if (!next) return;
          rows[index] = next;
          tried.get(index)!.sent += 1;
          at.push(index);
        });
        if (at.length === 0) break;
        const back = await send(at.map((index) => rows[index]));
        at.forEach((index, position) => {
          if (back[position]) answers[index] = back[position];
        });
        this.learn(at, tried, answers);
      }
      const again = this.againLeft(rows, answers, tried, originalOf, halted());
      if (again > 0) tally.sentAgain = Math.max(tally.sentAgain ?? 0, again);
      const read = this.rulesReadFor(rows, answers);
      if (read > 0) tally.rulesRead = Math.max(tally.rulesRead ?? 0, read);
    } finally {
      note(tally, this.outcomeOf(rows, answers, tried));
    }
  }

  /**
   * The most times one of the rows left refused went again, with what was
   * still to try of it when the run was stopped first: what trying those rows
   * once more sends beside their update.
   */
  private againLeft(
    rows: readonly Row[],
    answers: readonly UpdateAnswer[],
    tried: Map<number, Tried>,
    originalOf: (id: unknown) => Row | undefined,
    cut: boolean,
  ): number {
    return answers.reduce((most, answer, index) => {
      if (answer.success || index >= rows.length) return most;
      const more =
        cut && this.next(tried, index, rows[index], answer, originalOf)
          ? 1 + (tried.get(index)?.plan.length ?? 0)
          : 0;
      return Math.max(most, Math.min(MAX_TRIES, (tried.get(index)?.sent ?? 0) + more));
    }, 0);
  }

  /** What a refused row goes again with; nothing when it is not refused for a phone or an email. */
  private next(
    tried: Map<number, Tried>,
    index: number,
    row: Row,
    answer: UpdateAnswer,
    originalOf: (id: unknown) => Row | undefined,
  ): Row | undefined {
    const details = (answer.errors ?? []).map(saveErrorDetail);
    const fields = this.refusedOn(details, row);
    if (fields.length === 0) return undefined;
    const names = fields.join();
    let state = tried.get(index);
    if (!state || state.fields !== names) {
      const refusal = refusalOf(names, details);
      const known = this.known.get(refusal);
      const original = originalOf(row['Id']);
      if (!original) return undefined;
      let plan = this.planOf(fields, row, original);
      if (known?.cure !== undefined) {
        plan = [...plan].sort((a, b) => first(b, known) - first(a, known));
      } else if (known) {
        plan = plan.filter(
          (step) => (known.refused.get(this.wayOf(step)) ?? 0) < TRIED_FOR_NOTHING,
        );
      }
      state = { first: state?.first ?? row, refusal, fields: names, plan, sent: state?.sent ?? 0 };
      tried.set(index, state);
    } else if (state.now) this.countRefused(state, state.now);
    state.now = state.plan.shift();
    return state.now && { ...row, ...state.now.values };
  }

  /** Read the rules of the org that refused rows for none of their phones or emails by name. */
  private async readRulesOf(rows: readonly Row[], answers: readonly UpdateAnswer[]): Promise<void> {
    if (!this.validation) return;
    const words = this.wordsToRead(rows, answers);
    if (words.size > 0) await this.validation.rules.read(this.validation.objectApiName, words);
  }

  /** The reads of the rules that trying the rows left refused once more takes. */
  private rulesReadFor(rows: readonly Row[], answers: readonly UpdateAnswer[]): number {
    if (!this.validation || rows.every((_, index) => answers[index]?.success)) return 0;
    const { objectApiName, rules } = this.validation;
    return rules.readsFor(objectApiName, this.wordsToRead(rows, answers));
  }

  /** The words of the refusals of rows for none of their phones or emails by name. */
  private wordsToRead(rows: readonly Row[], answers: readonly UpdateAnswer[]): Set<string> {
    const words = new Set<string>();
    answers.forEach((answer, index) => {
      if (answer.success || index >= rows.length) return;
      const carried = this.carriedBy(rows[index]);
      if (carried.length === 0) return;
      for (const { statusCode, message, fields } of (answer.errors ?? []).map(saveErrorDetail)) {
        if (statusCode === VALIDATION_REFUSAL && among(carried, fields).length === 0) {
          words.add(message);
        }
      }
    });
    return words;
  }

  private carriedBy(row: Row): string[] {
    return [...this.points.keys()].filter((name) => name in row);
  }

  /**
   * The phones and emails of a row its refusal is about: those it names, or,
   * of a rule that names none of them, those its formula reads; of one that
   * reads a formula field, and of a refusal on no field in the words of no
   * rule read, each one the row carries. None when an error is about anything
   * else, which no other form would cure.
   */
  private refusedOn(details: readonly SaveErrorDetail[], row: Row): string[] {
    const carried = this.carriedBy(row);
    const named = new Set<string>();
    let unnamed = false;
    for (const { statusCode, message, fields } of details) {
      let ours = among(carried, fields);
      if (ours.length === 0 && statusCode === VALIDATION_REFUSAL) {
        const rule = this.validation?.rules.of(this.validation.objectApiName, message);
        if (rule?.reads) ours = among(carried, rule.reads);
        else if (fields.length === 0 || rule?.partly) {
          unnamed = true;
          continue;
        }
      }
      if (ours.length === 0) return [];
      for (const name of ours) named.add(name);
    }
    if (named.size > 0) return carried.filter((name) => named.has(name));
    return unnamed ? carried : [];
  }

  /**
   * What a row is tried with, in order: each of its fields under its next
   * form, together; then emptied, the phones alone, the emails alone, both.
   */
  private planOf(fields: readonly string[], row: Row, original: Row): Step[] {
    const forms = fields.map((field) => ({
      field,
      forms: this.formsOf(field, row[field], original[field]),
    }));
    const plan: Step[] = [];
    const longest = Math.max(0, ...forms.map((of) => of.forms.length));
    for (let rung = 0; rung < longest; rung++) {
      const values = Object.fromEntries(
        forms.flatMap(({ field, forms: of }) =>
          of.length > 0 ? [[field, of[Math.min(rung, of.length - 1)]]] : [],
        ),
      );
      plan.push({ values, form: rung });
    }
    const last = plan.at(-1)?.values ?? {};
    const emptiable = (kind?: ForgeContactPointKind): string[] =>
      fields.filter((field) => {
        const point = this.points.get(field);
        return (
          point?.mayBeEmpty === true &&
          (row[field] ?? null) !== null &&
          (kind === undefined || point.kind === kind)
        );
      });
    const sets = [emptiable('phone'), emptiable('email'), emptiable()].filter(
      (set, at, all) =>
        set.length > 0 && all.findIndex((other) => other.join() === set.join()) === at,
    );
    for (const set of sets) {
      plan.push({ values: { ...last, ...Object.fromEntries(set.map((field) => [field, null])) } });
    }
    return plan;
  }

  /** The forms a field is tried under, none of them the value it held before the masking. */
  private formsOf(field: string, masked: unknown, original: unknown): string[] {
    const point = this.points.get(field);
    if (!point || typeof original !== 'string') return [];
    const first = point.kind === 'phone' ? this.numberFor(original, point) : undefined;
    const sent = typeof masked === 'string' ? masked : undefined;
    const drawn = first ?? (drawnContactPointOf(sent)?.kind === point.kind ? sent : undefined);
    const start =
      drawn ?? (point.kind === 'email' ? this.addressFor(original, point.maxLength) : undefined);
    if (start === undefined) return [];
    return [...new Set([start, ...otherFormsOf(point.kind, start, point.maxLength)])].filter(
      (form) => form !== sent && form !== original.trim() && form !== original,
    );
  }

  private numberFor(original: string, { maxLength }: MaskedPoint): string | undefined {
    if (!/\d/.test(original)) return undefined;
    return this.numbers.numberFor(original, maxLength);
  }

  /** An address of the domain no mail reaches, the same for the same address throughout the run. */
  private addressFor(original: string, maxLength = 80): string | undefined {
    const digest = createHmac('sha256', this.key).update(original.trim().toLowerCase());
    const address = `user-${digest.digest('hex').slice(0, 16)}@example.invalid`;
    return address.length <= maxLength ? address : undefined;
  }

  /** Keep, per refusal, the form that had a row taken. */
  private learn(
    at: readonly number[],
    tried: ReadonlyMap<number, Tried>,
    answers: readonly UpdateAnswer[],
  ): void {
    for (const index of at) {
      const state = tried.get(index);
      if (state?.now?.form === undefined || !answers[index].success) continue;
      const known = this.knownOf(state);
      if (known) known.cure = state.now.form;
    }
  }

  /** Count a row refused again, for the same fields, with what `step` wrote in them. */
  private countRefused(state: Tried, step: Step): void {
    const refused = this.knownOf(state)?.refused;
    const way = this.wayOf(step);
    const count = refused?.get(way);
    if (count === undefined && (refused?.size ?? 0) >= REMEMBERED) return;
    refused?.set(way, (count ?? 0) + 1);
  }

  private knownOf({ refusal }: Tried): Known | undefined {
    const known = this.known.get(refusal);
    if (known || this.known.size >= REMEMBERED) return known;
    const made: Known = { refused: new Map() };
    this.known.set(refusal, made);
    return made;
  }

  /** The way a step writes its fields, whoever's they are: a number's layout, an address's domain. */
  private wayOf({ values }: Step): string {
    return Object.entries(values)
      .map(([field, value]) => {
        if (typeof value !== 'string') return field;
        return this.points.get(field)?.kind === 'phone'
          ? `${field} ${value.replace(/\d/g, '#')}`
          : `${field} ${value.slice(value.lastIndexOf('@'))}`;
      })
      .join('\n');
  }

  /** Of the rows the org took once tried again, the fields that differ from what was first sent. */
  private outcomeOf(
    rows: readonly Row[],
    answers: readonly UpdateAnswer[],
    tried: ReadonlyMap<number, Tried>,
  ): ContactPointsWritten | undefined {
    const written: ContactPointsWritten = { fields: [], otherFormIds: [], emptiedIds: [] };
    for (const [index, { first }] of tried) {
      if (!answers[index].success) continue;
      const row = rows[index];
      const id = String(row['Id']);
      let emptied = false;
      let other = false;
      for (const [field, { kind }] of this.points) {
        if (!(field in row) || row[field] === first[field]) continue;
        let count = written.fields.find((of) => of.field === field);
        if (!count) written.fields.push((count = { field, kind, otherForm: 0, emptied: 0 }));
        if (row[field] === null) {
          count.emptied += 1;
          emptied = true;
        } else {
          count.otherForm += 1;
          other = true;
        }
      }
      if (other) written.otherFormIds.push(id);
      if (emptied) written.emptiedIds.push(id);
    }
    return written.fields.length > 0 ? written : undefined;
  }
}

/** Of `carried`, the fields `fields` names, whatever the case it writes them in. */
function among(carried: readonly string[], fields: readonly string[]): string[] {
  const wanted = new Set(fields.map((field) => field.toLowerCase()));
  return carried.filter((name) => wanted.has(name.toLowerCase()));
}

/** A refusal by what it says and of which fields, a number its words quote left out. */
function refusalOf(fields: string, details: readonly SaveErrorDetail[]): string {
  const words = details.map((detail) => codeAndMessage(detail).replace(/[\d*+]+/g, '#'));
  return `${fields}\n${words.sort().join('\n')}`;
}

/** 1 for the form that cured the refusal before, 0 for any other step. */
function first({ form }: Step, { cure }: Known): number {
  return form !== undefined && form === cure ? 1 : 0;
}

/**
 * The fictional numbers of a run, the same for the same number, drawn with a
 * key of their own derived from the run's. The range holds ten thousand of
 * them, and a run masks more contacts than that: once each is given, the range
 * is gone through again, so that two records may hold one number rather than
 * none, which a rule may refuse.
 */
export class FictionalNumbers {
  /** One per time the range is gone through. */
  private readonly rounds: ContactPointNeutralizer[] = [];

  constructor(private readonly key: string) {}

  /** Nothing when none fits the field. */
  numberFor(original: string, maxLength?: number): string | undefined {
    for (const round of this.rounds) {
      const number = drawnIn(round, original, maxLength);
      if (number !== null) return number;
    }
    const round = new ContactPointNeutralizer(
      createHmac('sha256', this.key)
        .update(`fictional numbers ${this.rounds.length}`)
        .digest('hex'),
    );
    const number = drawnIn(round, original, maxLength);
    if (number === null) return undefined;
    this.rounds.push(round);
    return number;
  }
}

/**
 * A number drawn for `original`. One of the range already, as an earlier
 * masking leaves it, comes back from the draw as it is, which would read as a
 * record left unmasked: it is taken, then another is drawn, from the same
 * number moved out of the range by its ninth digit from the end.
 */
function drawnIn(
  round: ContactPointNeutralizer,
  original: string,
  maxLength?: number,
): string | null {
  const itself = round.phone(original, maxLength);
  if (!isFictionalNumber(original)) return itself;
  return round.phone(original.replace(/\d(?=(?:\D*\d){8}\D*$)/, '1'), maxLength);
}

/** Add to an object's tally what a batch came to. */
function note(
  tally: Pick<MaskingTally, 'contactPoints'>,
  written: ContactPointsWritten | undefined,
): void {
  if (!written) return;
  const sum = (tally.contactPoints ??= { fields: [], otherFormIds: [], emptiedIds: [] });
  for (const { field, kind, otherForm, emptied } of written.fields) {
    const known = sum.fields.find((of) => of.field === field);
    if (known) {
      known.otherForm += otherForm;
      known.emptied += emptied;
    } else sum.fields.push({ field, kind, otherForm, emptied });
  }
  sum.otherFormIds = firstNamed([...sum.otherFormIds, ...written.otherFormIds]);
  sum.emptiedIds = firstNamed([...sum.emptiedIds, ...written.emptiedIds]);
}

/** Of a run, the phones and emails the org refused as the template masks them, and what they hold instead. */
export function contactPointsSentence(tallies: readonly MaskingTally[]): string {
  const said = tallies.flatMap(({ objectApiName, contactPoints }) =>
    (contactPoints?.fields ?? []).map(({ field, kind, otherForm, emptied }) => {
      const instead =
        kind === 'phone' ? 'a number kept for fiction' : 'another unreachable address';
      const parts = [
        ...(otherForm > 0 ? [`${otherForm} record(s) hold ${instead}`] : []),
        ...(emptied > 0 ? [`${emptied} record(s) hold nothing there`] : []),
      ];
      return `${objectApiName}.${field}, ${parts.join(', ')}`;
    }),
  );
  return said.length > 0
    ? ` The org refused what the template writes in ${said.length === 1 ? 'a field' : 'some fields'}, ` +
        `so another value was written: ${said.join('; ')}.`
    : '';
}
