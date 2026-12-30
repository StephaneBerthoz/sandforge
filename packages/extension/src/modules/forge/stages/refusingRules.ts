/**
 * What a row the target refused goes again with, when a run wrote its email
 * addresses and phone numbers unreachable: one decision for every write that
 * sends refused rows again.
 *
 * A refusal that names a field says which to try another form of
 * (`contactPointForms.nextForms`). A validation rule shown at the top of the
 * page — Setup's default place — names none: run between two real orgs, a rule
 * that refuses `.invalid` in an email's `ToAddress` refused the row under
 * `FIELD_CUSTOM_VALIDATION_EXCEPTION` with no field, and the email was lost,
 * though the run had said it would go again under `.test`. Its message says
 * which rule it is, and the rule's formula which fields it reads: those the
 * run wrote unreachable are tried as if the refusal had named them.
 *
 * Words that are those of no rule read — a trigger's `addError`, a message
 * translated into the running user's language, a formula the org keeps to
 * itself — say no field at all: the row's addresses and numbers are tried in
 * their other forms all the same, which costs a few calls and changes nothing
 * a reader misses, but it never goes without one of them on a guess. So does a
 * rule that reads a formula field of the record: that field may read the
 * address for it, and the run does not follow it. The row then goes without
 * what the rule reads itself, and nothing else.
 *
 * Nor does a row go again past a duplicate check, which another form of the
 * value it matched on would get it through: a refusal that quotes a duplicate
 * leaves the row refused, and so does one in words of no rule read when the
 * target holds a record with a value the row was sent (`valuesHeld.ts`).
 */

import type { SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import { codeAndMessage, quotesADuplicate } from '../../../core/common/existingRecordMatch.js';
import {
  VALIDATION_RULE_REFUSAL,
  heldKeyOf,
  type FieldToLeaveOut,
} from '../../../core/common/refusedFields.js';
import {
  holdsAnUnreachable,
  nextFormOf,
  nextForms,
  type FormsStep,
  type FormsTried,
  type UnreachableField,
} from './contactPointForms.js';
import type { FieldOfARefusal, RefusalReads } from './refusalReads.js';
import { ValuesHeld, type ValueAsked, type ValueHeld } from './valuesHeld.js';

/** The rules of an object whose message is a refusal's. */
export interface RuleMet {
  /** Their API names, with the namespace of a packaged one. */
  readonly names: readonly string[];
  /** The fields their formulas read, of all of them; absent when one was not read, or not to the end. */
  readonly reads?: readonly string[];
  /** Set in place of `reads` when one reads a field that may read others for it. */
  readonly partly?: {
    /** The fields their formulas read themselves. */
    readonly reads: readonly string[];
    /** Of them, the formula fields, and those the target did not describe. */
    readonly notFollowed: readonly FieldNotFollowed[];
  };
  /**
   * Set when one of them may be a duplicate check, as a trigger may: its
   * formula was not read, or looks another record up.
   */
  readonly mayLookUp?: true;
}

/** A field a rule reads whose own formula, if it has one, the run does not read. */
export interface FieldNotFollowed {
  readonly field: string;
  /** Whether the target describes it as a formula; false, it does not describe it. */
  readonly formula: boolean;
}

/** A row the target refused, as the decision reads it. */
export interface RefusedRow {
  readonly objectApiName: string;
  /** Every error the target refused it with. */
  readonly details: readonly SaveErrorDetail[] | undefined;
  /** The row as it was last sent. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** The contact point the run made unreachable by the payload's name for its field. */
  readonly fieldOf: (field: string) => UnreachableField | undefined;
  /** Whether the row cannot go without a field: what an upsert matches it by. */
  readonly keep?: (field: string) => boolean;
  /**
   * The field the write finds the target's record of the row by, when it may
   * write over one: that record holding the row's values is no duplicate.
   */
  readonly matchedBy?: string;
  /**
   * Set where the write sends a row again for its contact points alone: a rule
   * shown on another field is then read by its words, as one shown on none is.
   */
  readonly contactPointsOnly?: true;
}

/** An API name as it may go in a query. */
const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** A 15- or 18-character Salesforce id, as a rule's must be before it goes in a query. */
const SF_ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** What an API may write in place of a character of a message. */
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['&quot;', '"'],
  ['&#39;', "'"],
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&amp;', '&'],
]);

/**
 * A rule's message as its author wrote it, as it is compared: its words,
 * whatever the lines it came with.
 */
export function wordsOfARule(message: string): string {
  return message.replace(/\s+/g, ' ').trim();
}

/**
 * A refusal's message as it is compared with a rule's. An org writes `"`, `&`,
 * `<` and `>` of the rule's as entities when it refuses a row, by REST and by
 * the Bulk API alike, and as they are when its rules are read: read back in
 * the refusal alone, an entity the author wrote stays one.
 */
export function ruleWordsOfARefusal(message: string): string {
  return wordsOfARule(
    message.replace(/&(?:quot|#39|lt|gt|amp);/g, (entity) => ENTITIES.get(entity) ?? entity),
  );
}

/** A rule of an object as listed, and its formula's fields once a refusal had them read. */
interface ListedRule {
  readonly id: string;
  readonly name: string;
  readonly words: string;
  reads?: Promise<void>;
  fields?: readonly string[];
  notFollowed?: readonly FieldNotFollowed[];
  /** Whether its formula looks another record up. */
  looksUp?: boolean;
}

/** The function of a formula that reads another record: a rule may tell a duplicate by it. */
const LOOKS_UP = /\bVLOOKUP\s*\(/i;

/**
 * The validation rules of the target that refused rows, read when a refusal
 * needs them: an object's active rules once, and the formula of those alone
 * whose message a refusal carries. A read the target will not answer leaves
 * its rules unknown and never stops a write.
 *
 * And, for a refusal in words of none of them, whether the target already
 * holds a record with a value the row was sent: see {@link heldFor}.
 */
export class RefusingRules {
  private readonly listed = new Map<string, Promise<void>>();
  private readonly rules = new Map<string, readonly ListedRule[]>();
  private readonly described = new Map<
    string,
    Promise<ReadonlyMap<string, FieldOfARefusal> | undefined>
  >();
  private readonly values: ValuesHeld;

  /** @param reads - Asks the target; what a read left out would say is not known. */
  constructor(private readonly reads: RefusalReads = {}) {
    this.values = new ValuesHeld(reads.records, (objectApiName) => this.fieldsOf(objectApiName));
  }

  /**
   * Read the rules the refusals of `rows` may be of, and, for one in words of
   * none, whether the target holds what the row was sent. Nothing is asked
   * for a row that holds nothing unreachable, nor for one refused in words
   * that quote a duplicate: neither goes again.
   *
   * @returns Whether a refusal is to be read by its words.
   */
  async load(rows: readonly RefusedRow[]): Promise<boolean> {
    const wanted = new Map<string, { objectApiName: string; words: Set<string> }>();
    const refused = rows.filter(
      (row) =>
        unreachableHeld(row).length > 0 &&
        !(row.details ?? []).some(({ message }) => quotesADuplicate(message)),
    );
    for (const row of refused) {
      for (const { statusCode, message } of row.details ?? []) {
        if (statusCode !== VALIDATION_RULE_REFUSAL) continue;
        const key = row.objectApiName.toLowerCase();
        const known = wanted.get(key) ?? { objectApiName: row.objectApiName, words: new Set() };
        known.words.add(ruleWordsOfARefusal(message));
        wanted.set(key, known);
      }
    }
    await Promise.all(
      [...wanted.values()].map(({ objectApiName, words }) => this.met(objectApiName, words)),
    );
    const asked = new Map<string, ValueAsked[]>();
    for (const row of refused) {
      const values = (row.details ?? []).flatMap((detail) => this.askedOf(row, detail));
      asked.set(row.objectApiName, [...(asked.get(row.objectApiName) ?? []), ...values]);
    }
    await Promise.all([...asked].map(([object, values]) => this.values.ask(object, values)));
    return refused.some((row) => (row.details ?? []).some((detail) => readByItsWords(detail, row)));
  }

  /**
   * The record of the target that holds a value a row was sent, which the
   * refusal of `detail` may be a duplicate check on; `unread` when the target
   * could not say of one that names no field, which nothing else tells. Nothing
   * when it holds none, and for a refusal of a rule read, which checks a value
   * and no record.
   */
  heldFor(row: RefusedRow, detail: SaveErrorDetail): ValueHeld | undefined {
    const answers = this.askedOf(row, detail).map((asked) =>
      this.values.of(row.objectApiName, asked),
    );
    const holder = answers.find((answer) => typeof answer === 'object');
    return holder ?? (detail.fields.length === 0 ? answers.find(Boolean) : undefined);
  }

  /**
   * The values of a row a refusal may be a duplicate check on: of one that
   * names no field, all its addresses and numbers; of one on some of them,
   * those.
   */
  private askedOf(row: RefusedRow, detail: SaveErrorDetail): ValueAsked[] {
    if (detail.statusCode !== VALIDATION_RULE_REFUSAL) return [];
    const met = this.of(row.objectApiName, detail.message);
    if (met && !met.mayLookUp) return [];
    const held = unreachableHeld(row);
    const shown = shownOn(detail, row);
    const values = detail.fields.length === 0 ? held : held.filter((f) => shown.includes(f));
    const own = ['Id', row.matchedBy].find(
      (field) => field !== undefined && heldKeyOf(row.payload, field) === field,
    );
    return values.map((field) => ({
      field,
      value: String(row.payload[field]),
      ...(own === undefined ? {} : { own: { field: own, value: String(row.payload[own]) } }),
    }));
  }

  /** An object's fields as the target describes them, by their names in lower case; read once. */
  private fieldsOf(
    objectApiName: string,
  ): Promise<ReadonlyMap<string, FieldOfARefusal> | undefined> {
    const key = objectApiName.toLowerCase();
    const known = this.described.get(key);
    if (known) return known;
    const read = (async () => {
      const fields = await this.reads.describe?.(objectApiName);
      return fields && new Map(fields.map((field) => [field.name.toLowerCase(), field]));
    })().catch(() => undefined);
    this.described.set(key, read);
    return read;
  }

  /** Read the rules of an object one of `messages` is of: what {@link of} then tells. */
  async read(objectApiName: string, messages: Iterable<string>): Promise<void> {
    await this.met(objectApiName, new Set([...messages].map(ruleWordsOfARefusal)));
  }

  /**
   * How many reads of the target {@link read} took so far for an object, those
   * it would take for `messages` among them: what another run sends for the
   * same refusals. None when no rule was read and there is no message.
   */
  readsFor(objectApiName: string, messages: Iterable<string>): number {
    const key = objectApiName.toLowerCase();
    const words = new Set([...messages].map(ruleWordsOfARefusal));
    if (!this.reads.tooling || (words.size === 0 && !this.listed.has(key))) return 0;
    const listed = this.rules.get(key);
    const formulas = listed
      ? listed.filter((rule) => rule.reads !== undefined || words.has(rule.words)).length
      : words.size;
    return 1 + formulas;
  }

  private async met(objectApiName: string, words: ReadonlySet<string>): Promise<void> {
    await this.list(objectApiName);
    const met = (this.rules.get(objectApiName.toLowerCase()) ?? []).filter((rule) =>
      words.has(rule.words),
    );
    await Promise.all(met.map((rule) => (rule.reads ??= this.readFormula(objectApiName, rule))));
  }

  /** The rules read of an object whose message is `message`; nothing when none is. */
  of(objectApiName: string, message: string): RuleMet | undefined {
    const words = ruleWordsOfARefusal(message);
    const met = (this.rules.get(objectApiName.toLowerCase()) ?? []).filter(
      (rule) => rule.words === words,
    );
    if (met.length === 0) return undefined;
    const names = met.map((rule) => rule.name);
    if (met.some((rule) => rule.fields === undefined)) return { names, mayLookUp: true };
    const reads = [...new Set(met.flatMap((rule) => rule.fields ?? []))];
    const notFollowed = met.flatMap((rule) => rule.notFollowed ?? []);
    return {
      names,
      ...(notFollowed.length > 0 ? { partly: { reads, notFollowed } } : { reads }),
      ...(met.some((rule) => rule.looksUp) ? { mayLookUp: true as const } : {}),
    };
  }

  private list(objectApiName: string): Promise<void> {
    const key = objectApiName.toLowerCase();
    const asked = this.listed.get(key);
    if (asked) return asked;
    const read = this.readList(objectApiName, key).catch(() => undefined);
    this.listed.set(key, read);
    return read;
  }

  private async readList(objectApiName: string, key: string): Promise<void> {
    if (!this.reads.tooling || !API_NAME_RE.test(objectApiName)) return;
    const { validationRulesSoql } = await import('../TargetGapReader.js');
    const rows = await this.reads.tooling(validationRulesSoql([objectApiName]));
    this.rules.set(
      key,
      rows.flatMap((row): ListedRule[] => {
        const { Id: id, ValidationName: name, NamespacePrefix: ns, ErrorMessage: said } = row;
        if (typeof id !== 'string' || !SF_ID_RE.test(id)) return [];
        if (typeof name !== 'string' || typeof said !== 'string' || wordsOfARule(said) === '')
          return [];
        const packaged = typeof ns === 'string' && ns !== '';
        return [{ id, name: packaged ? `${ns}__${name}` : name, words: wordsOfARule(said) }];
      }),
    );
  }

  private async readFormula(objectApiName: string, rule: ListedRule): Promise<void> {
    const { tooling } = this.reads;
    if (!tooling) return;
    try {
      const [{ validationFormulaSoql }, { fieldsReadBy }] = await Promise.all([
        import('../TargetGapReader.js'),
        import('../validationRuleFormula.js'),
      ]);
      const [row] = await tooling(validationFormulaSoql(rule.id));
      const metadata = row?.['Metadata'];
      const formula =
        typeof metadata === 'object' && metadata !== null
          ? (metadata as { errorConditionFormula?: unknown }).errorConditionFormula
          : undefined;
      if (typeof formula !== 'string') return;
      const fields = fieldsReadBy(formula);
      if (!fields) return;
      rule.notFollowed = await this.notFollowed(objectApiName, fields);
      rule.looksUp = LOOKS_UP.test(formula);
      rule.fields = fields;
    } catch {
      // Unread, the rule stays known by its name alone.
    }
  }

  /**
   * Of the fields a rule reads, those that may read others for it: the ones the
   * target describes as formulas, and the custom ones it does not describe — it
   * leaves out a field the user the run writes as may not see.
   */
  private async notFollowed(
    objectApiName: string,
    fields: readonly string[],
  ): Promise<FieldNotFollowed[]> {
    const described = fields.length > 0 ? await this.fieldsOf(objectApiName) : undefined;
    return fields.flatMap((field) => {
      const known = described?.get(field.toLowerCase());
      if (known ? known.calculated !== true : !/__c$/i.test(field)) return [];
      return [{ field, formula: known !== undefined }];
    });
  }
}

/** The contact point fields of a row the run made unreachable and may write otherwise. */
function unreachableHeld(row: RefusedRow): string[] {
  return Object.keys(row.payload).filter((field) => {
    const point = row.fieldOf(field);
    if (!point || row.keep?.(field) === true) return false;
    return holdsAnUnreachable(point.kind, row.payload[field]);
  });
}

/** Of `fields`, those a rule reads, whatever the case either spells them in. */
function readAmong(fields: readonly string[], reads: readonly string[]): string[] {
  const read = new Set(reads.map((field) => field.toLowerCase()));
  return fields.filter((field) => read.has(field.toLowerCase()));
}

/** The fields an error names that the row gives a value to. */
function shownOn(detail: SaveErrorDetail, row: RefusedRow): string[] {
  return detail.fields.flatMap((named) => heldKeyOf(row.payload, named) ?? []);
}

/**
 * Whether an error is a validation rule's, or a trigger's under its code, on
 * no contact point of the row: its words alone say whether one is concerned.
 */
function readByItsWords(detail: SaveErrorDetail, row: RefusedRow): boolean {
  return (
    detail.statusCode === VALIDATION_RULE_REFUSAL &&
    !shownOn(detail, row).some((field) => row.fieldOf(field) !== undefined)
  );
}

/** What an error asks of the row: see {@link goesAgainWith}. */
type Asked =
  | { readonly by: 'its-fields' }
  | {
      readonly by: 'its-words';
      /** The contact points of the row to try in their other forms. */
      readonly fields: readonly string[];
      /** Those the row may go without, once every form is refused: the ones known to be read. */
      readonly without: readonly string[];
    }
  | { readonly by: 'nothing' };

/** How one error of a refusal is settled: by the fields it names, by its words, or not at all. */
function askedBy(
  detail: SaveErrorDetail,
  row: RefusedRow,
  held: readonly string[],
  { tried, rules }: Pick<SendAgain, 'tried' | 'rules'>,
): Asked {
  if (!readByItsWords(detail, row)) return { by: 'its-fields' };
  const rule = rules?.of(row.objectApiName, detail.message);
  const without = readAmong(held, rule?.reads ?? rule?.partly?.reads ?? []);
  // One that reads a field not followed may read any of them.
  const fields = rule?.partly ? held : without;
  const byItsWords: Asked = fields.length > 0 ? { by: 'its-words', fields, without } : NOTHING;
  if (shownOn(detail, row).length > 0 && !row.contactPointsOnly) {
    // Shown on another field of the row: the forms of what the rule reads go
    // first, for they lose nothing; then the row goes without that field.
    const left = fields.some((field) => nextFormOf(field, row.payload, row.fieldOf, tried));
    return left ? byItsWords : { by: 'its-fields' };
  }
  if (rule?.reads || rule?.partly) return byItsWords;
  // Words of no rule known, on a field the row leaves empty or does not go
  // without: that field is what the target wants something of.
  if (detail.fields.length > 0 || held.length === 0) return NOTHING;
  return { by: 'its-words', fields: held, without: [] };
}

const NOTHING: Asked = { by: 'nothing' };

/** The rules of a target nothing reads. */
const NO_RULES = new RefusingRules();

/** How a write sends a refused row again, beside its contact points. */
export interface SendAgain {
  /**
   * The fields a row goes again without for the errors that name one: the
   * write's own rule (`refusedFields`). Undefined when it is not to go again.
   */
  readonly named: (details: readonly SaveErrorDetail[]) => FieldToLeaveOut[] | undefined;
  /** The row's forms tried so far: changed in place. */
  readonly tried: FormsTried;
  readonly rules?: RefusingRules;
}

/**
 * What a refused row goes again with: the contact points a rule refused in
 * their next form, and the fields it goes without. Nothing when it is not to
 * go again.
 *
 * An error on a contact point of the row is settled by the field it names.
 * One on none is read by its words: of a rule known to the run, the fields its
 * formula reads that the row holds unreachable go in their next form, all of
 * them at once; one whose forms are all refused stays in its last while
 * another has one left; then the row goes without them, never without one the
 * target requires. A rule that reads none of them refuses the row whatever
 * form they are in, and the row is not sent again. Words of no rule known try
 * every contact point of the row so, and stop there; so does a rule that reads
 * a field not followed, but for the contact points it reads itself.
 *
 * A refusal that quotes a duplicate has the row sent no more, and so has one
 * in words of no rule known of a row whose values the target holds, or could
 * not be asked for: in another form, the row would go past that check.
 */
export function goesAgainWith(row: RefusedRow, how: SendAgain): FormsStep | undefined {
  const held = unreachableHeld(row);
  const byField: SaveErrorDetail[] = [];
  const read = new Map<string, FieldToLeaveOut>();
  /** The fields read that the row may go without, and whether an error leaves it none of its own. */
  const spared = new Set<string>();
  let guessed = false;
  for (const detail of row.details ?? []) {
    if (quotesADuplicate(detail.message)) return undefined;
    if ((how.rules ?? NO_RULES).heldFor(row, detail)) return undefined;
    const asked = askedBy(detail, row, held, how);
    if (asked.by === 'nothing') return undefined;
    if (asked.by === 'its-fields') {
      byField.push(detail);
      continue;
    }
    guessed ||= asked.without.length === 0;
    for (const field of asked.without) spared.add(field);
    for (const field of asked.fields) {
      if (read.has(field)) continue;
      read.set(field, { field, refusedBy: 'validation-rule', reason: codeAndMessage(detail) });
    }
  }
  const named = byField.length > 0 || read.size === 0 ? how.named(byField) : [];
  if (!named) return undefined;
  const byName = new Set(named.map(({ field }) => field));
  const step = nextForms(
    [...named, ...[...read.values()].filter(({ field }) => !byName.has(field))],
    row.payload,
    row.fieldOf,
    how.tried,
  );
  const required = ({ field }: FieldToLeaveOut): boolean => row.fieldOf(field)?.required === true;
  const goes = step.leftOut.filter(({ field }) => byName.has(field));
  if (goes.some(required)) return undefined;
  if (Object.keys(step.forms).length > 0) return { forms: step.forms, leftOut: goes };
  if (guessed) return undefined;
  const leftOut = step.leftOut.filter(
    (left) => !required(left) && (byName.has(left.field) || spared.has(left.field)),
  );
  return leftOut.length > 0 ? { forms: {}, leftOut } : undefined;
}

/** A refused row's errors, with `note` said after the first of them. */
export function saidAfter(errors: readonly string[], note: string | undefined): string[] {
  const [first, ...rest] = errors;
  return note === undefined || first === undefined ? [...errors] : [`${first} — ${note}`, ...rest];
}

/** What a row left refused as a duplicate says; nothing when its refusal is taken for none. */
function duplicateNote(
  row: RefusedRow,
  detail: SaveErrorDetail,
  rules: RefusingRules,
): string | undefined {
  if (detail.statusCode !== VALIDATION_RULE_REFUSAL) return undefined;
  const notAgain =
    'it was not sent again under another form, which would have got it past that check';
  if (quotesADuplicate(detail.message)) return `The refusal quotes a duplicate: ${notAgain}.`;
  const held = rules.heldFor(row, detail);
  if (held === undefined) return undefined;
  if (held === 'unread') {
    return (
      `The target may have refused the row as a duplicate, and whether it holds a record of ` +
      `${row.objectApiName} with the same address or number could not be read: ${notAgain}.`
    );
  }
  return (
    `The target already holds a record of ${row.objectApiName} with the ${held.field} the row ` +
    `was sent, ${held.id}, and may have refused it as a duplicate of that one: ${notAgain}.`
  );
}

/**
 * What a row left failed says of an error on none of its contact points:
 * which rule it was when its words tell, what of the row was tried, and why
 * it went no further; and of any error, that the row may be a duplicate the
 * target refused. Nothing when every error was on a field the row went
 * without, or when the row went with nothing unreachable.
 *
 * @param why - Why the write sent it no more while a form was left; absent, it
 *   was refused for something else too.
 */
export function readByItsWordsNote(
  row: RefusedRow,
  {
    tried,
    rules = NO_RULES,
    why = 'refused for something else too',
  }: { readonly tried?: FormsTried; readonly rules?: RefusingRules; readonly why?: string },
): string | undefined {
  const forms: FormsTried = tried ?? new Map();
  const held = unreachableHeld(row);
  const ours = [...new Set([...held, ...forms.keys()])];
  if (ours.length === 0) return undefined;
  const duplicates = (row.details ?? []).flatMap(
    (detail) => duplicateNote(row, detail, rules) ?? [],
  );
  if (duplicates.length > 0) return [...new Set(duplicates)].join(' ');
  const notes = (row.details ?? [])
    .filter((detail) => readByItsWords(detail, row))
    .flatMap((detail): string[] => {
      const rule = rules.of(row.objectApiName, detail.message);
      const reads = rule?.reads ?? rule?.partly?.reads;
      const read = rule?.reads ? readAmong(ours, rule.reads) : rule?.partly ? ours : held;
      const named = detail.fields.length > 0;
      if (named ? !reads || read.length === 0 : !reads && read.length === 0) return [];
      const which = rule && `Validation rule ${rule.names.join(', ')} of the target`;
      const refused = `refused the row ${named ? `on ${detail.fields.join(', ')}` : 'without naming a field'}`;
      if (read.length === 0) {
        return [
          `${which} ${refused}, and reads none of the addresses and phone numbers the run ` +
            'wrote unreachable in it: there was none to send it again without.',
        ];
      }
      const fields = read.join(', ');
      const what = rule?.reads
        ? `${which} ${refused}. It reads ${fields}, which the run wrote unreachable`
        : `${
            rule?.partly
              ? `${which} ${refused}. It reads ${notFollowedWords(rule.partly.notFollowed)}`
              : which
                ? `${which} ${refused}, and its formula could not be read`
                : `The target ${refused}, in the words of no validation rule the run could read`
          }. The run wrote ${fields} unreachable in it`;
      const left = read.some((field) => nextFormOf(field, row.payload, row.fieldOf, forms));
      if (left) return [`${what}: ${why}, it was not sent again.`];
      const none = `${what}: none of the other forms that reach no one was taken`;
      const spared = readAmong(read, reads ?? []);
      if (spared.length === 0) return [`${none}, and a row never goes without a field on a guess.`];
      const required = spared.filter((field) => row.fieldOf(field)?.required === true);
      if (required.length > 0) {
        return [`${none}, and the target requires ${required.join(', ')}.`];
      }
      const without = spared.every((field) => heldKeyOf(row.payload, field) === undefined);
      const it = rule?.partly ? spared.join(', ') : 'it';
      return [`${none}${without ? `, nor the row without ${it}` : ''}.`];
    });
  return notes.length > 0 ? [...new Set(notes)].join(' ') : undefined;
}

/** The fields a rule reads that the run did not follow, as its note names them. */
function notFollowedWords(fields: readonly FieldNotFollowed[]): string {
  const said = (formula: boolean, one: string, several: string): string[] => {
    const names = [...new Set(fields.filter((f) => f.formula === formula).map((f) => f.field))];
    if (names.length === 0) return [];
    return [`${names.join(', ')}, ${names.length > 1 ? several : one}`];
  };
  return [
    ...said(
      true,
      'a formula field the run does not follow',
      'formula fields the run does not follow',
    ),
    ...said(
      false,
      'which the target does not describe to the user the run writes as, and may be a formula field',
      'which the target does not describe to the user the run writes as, and may be formula fields',
    ),
  ].join('; and ');
}
