/**
 * Whether a validation rule refuses the update a clone's second pass makes: a
 * record it inserted, given the lookups it left empty then. A dry run writes
 * no record to ask the target about, so the rule's error condition formula is
 * evaluated here, on the record as that update leaves it.
 *
 * On an update, `ISNEW()` is false, `ISCHANGED` is true of the lookups filled
 * in and of no other field, and `PRIORVALUE` of one of them is blank.
 *
 * Three answers: the rule refuses the record, it lets it by, or it is not
 * known. A part the evaluation does not take — a pattern, a custom setting, a
 * field of a related record, today's date — is not known, and is carried up
 * the formula: `AND(FALSE, …)` is false whatever the rest. Nothing is guessed:
 * a rule not known is named as one, never counted as a refusal.
 */

import { parse, UnreadableFormula, type FormulaNode } from './validationRuleFormula.js';

/** What the evaluation reads of a field, from the target's describe. */
export interface RuledField {
  readonly type?: string;
  /** Whether an insert may set it: one it may not, a formula or a number the org gives, is not known. */
  readonly createable?: boolean;
  /** Whether the target gives it a value when the insert sends none. */
  readonly defaultedOnCreate?: boolean;
}

/** A record as an insert sent it, and what the update after it fills in. */
export interface RuledRecord {
  /** The values the insert sent, by field name in lower case. */
  readonly sent: ReadonlyMap<string, unknown>;
  /** The lookups the update fills in, by field name in lower case. */
  readonly filled: ReadonlyMap<string, unknown>;
  /** The object's fields in the target, by name in lower case. */
  readonly fields: ReadonlyMap<string, RuledField>;
  /** The custom permissions the user the run writes as holds, in lower case; absent when not read. */
  readonly permissions?: ReadonlySet<string>;
  /** Set when the run may hold others while it writes, lent by a mute. */
  readonly mayHoldMore?: true;
  /** The developer name of the record type the record goes in with, when known. */
  readonly recordType?: string;
}

/** What a rule does of a record: refuses it, lets it by, or not known. */
export type RuleVerdict = 'refuses' | 'passes' | 'unknown';

/** A value of a formula; undefined, one the evaluation does not know. */
type Value =
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string }
  | { kind: 'picklist'; value: string }
  | { kind: 'several'; value: readonly string[] }
  | { kind: 'id'; value: string }
  | { kind: 'moment'; value: number }
  | { kind: 'blank'; of: 'text' | 'picklist' | 'other' };

/** When the formula is evaluated: as the row is inserted, or as the lookups are filled in. */
type At = 'insert' | 'update';

const NUMBER_TYPES: ReadonlySet<string> = new Set(['int', 'double', 'currency', 'percent']);
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'phone', 'email', 'url']);

const bool = (value: boolean): Value => ({ kind: 'boolean', value });

/** A field's value as a formula reads it, or undefined when it cannot be told. */
function valueOf(field: RuledField | undefined, raw: unknown): Value | undefined {
  const type = field?.type?.toLowerCase();
  if (type === undefined) return undefined;
  if (raw === null || raw === undefined || raw === '') {
    // A field the insert says nothing of may take a default of the target's.
    if (raw === undefined && (field?.defaultedOnCreate !== false || field.createable !== true)) {
      return undefined;
    }
    if (type === 'boolean') return bool(false);
    if (type === 'picklist' || type === 'multipicklist') return { kind: 'blank', of: 'picklist' };
    return { kind: 'blank', of: TEXT_TYPES.has(type) ? 'text' : 'other' };
  }
  if (type === 'boolean') return typeof raw === 'boolean' ? bool(raw) : undefined;
  if (NUMBER_TYPES.has(type)) {
    const value = typeof raw === 'number' ? raw : Number.NaN;
    // A formula reads 60 % as 0.6.
    if (!Number.isFinite(value)) return undefined;
    return { kind: 'number', value: type === 'percent' ? value / 100 : value };
  }
  if (typeof raw !== 'string') return undefined;
  if (TEXT_TYPES.has(type)) return { kind: 'text', value: raw };
  if (type === 'picklist') return { kind: 'picklist', value: raw };
  if (type === 'multipicklist') return { kind: 'several', value: raw.split(';') };
  if (type === 'reference') return { kind: 'id', value: raw };
  if (type === 'date' || type === 'datetime') {
    const value = Date.parse(raw);
    return Number.isNaN(value) ? undefined : { kind: 'moment', value };
  }
  return undefined;
}

/** Evaluates one formula on one record, at its insert or at the update after it. */
class Evaluation {
  constructor(
    private readonly record: RuledRecord,
    private readonly at: At,
  ) {}

  /** What a part of the formula comes to. */
  of(node: FormulaNode): Value | undefined {
    switch (node.kind) {
      case 'literal':
        return literalOf(node.value);
      case 'reference':
        return this.reference(node.name);
      case 'not':
        return negation(this.truth(node.arg));
      case 'negative': {
        const value = this.of(node.arg);
        return value?.kind === 'number' ? { kind: 'number', value: -value.value } : undefined;
      }
      case 'binary':
        return this.binary(node);
      case 'call':
        return this.call(node);
    }
  }

  /** What a condition comes to; undefined when it is not known. */
  truth(node: FormulaNode): boolean | undefined {
    const value = this.of(node);
    return value?.kind === 'boolean' ? value.value : undefined;
  }

  private reference(name: string): Value | undefined {
    if (name.startsWith('$permission.')) {
      const { permissions, mayHoldMore } = this.record;
      const held = permissions?.has(name.slice('$permission.'.length));
      return held === undefined || (!held && mayHoldMore) ? undefined : bool(held);
    }
    if (name === 'recordtype.developername') {
      const { recordType } = this.record;
      return recordType === undefined ? undefined : { kind: 'text', value: recordType };
    }
    if (name.includes('.') || name.startsWith('$')) return undefined;
    const field = this.record.fields.get(name);
    if (this.record.filled.has(name)) {
      return this.at === 'update'
        ? valueOf(field, this.record.filled.get(name))
        : { kind: 'blank', of: 'other' };
    }
    return valueOf(field, this.record.sent.get(name));
  }

  /** The field a function names, when its argument is one of the record's own. */
  private fieldNamed(node: FormulaNode | undefined): string | undefined {
    if (node?.kind !== 'reference') return undefined;
    return this.record.fields.has(node.name) ? node.name : undefined;
  }

  private call({ name, args }: Extract<FormulaNode, { kind: 'call' }>): Value | undefined {
    const [first, second] = args;
    switch (name) {
      case 'AND':
        return this.every(args);
      case 'OR':
        return this.some(args);
      case 'NOT':
        return first && args.length === 1 ? negation(this.truth(first)) : undefined;
      case 'IF': {
        if (args.length !== 3) return undefined;
        const test = this.truth(args[0]);
        if (test !== undefined) return this.of(args[test ? 1 : 2]);
        const [then, otherwise] = [this.truth(args[1]), this.truth(args[2])];
        return then !== undefined && then === otherwise ? bool(then) : undefined;
      }
      case 'ISNEW':
        return bool(this.at === 'insert');
      case 'ISCHANGED': {
        const field = this.fieldNamed(first);
        if (this.at === 'insert') return bool(false);
        if (field === undefined) return undefined;
        if (this.record.filled.has(field)) return bool(true);
        // One the run did not send may be a formula's, which the lookup changes.
        return this.record.sent.has(field) ? bool(false) : undefined;
      }
      case 'PRIORVALUE': {
        const field = this.fieldNamed(first);
        if (field === undefined || !first) return undefined;
        return this.at === 'update' && this.record.filled.has(field)
          ? { kind: 'blank', of: 'other' }
          : this.of(first);
      }
      case 'ISBLANK':
      case 'ISNULL': {
        const value = first && this.of(first);
        if (!value) return undefined;
        // A text field is never null, however empty.
        if (name === 'ISNULL' && value.kind === 'blank' && value.of !== 'other') return undefined;
        return bool(value.kind === 'blank' || (value.kind === 'text' && value.value === ''));
      }
      case 'ISPICKVAL': {
        const [value, wanted] = [first && this.of(first), second && this.of(second)];
        if (!value || !wanted) return undefined;
        if (value.kind !== 'picklist' && value.kind !== 'blank') return undefined;
        return sameText(value, wanted);
      }
      case 'INCLUDES': {
        const [value, wanted] = [first && this.of(first), second && this.of(second)];
        if (!value || wanted?.kind !== 'text') return undefined;
        if (value.kind === 'blank') return bool(false);
        return value.kind === 'several' ? bool(value.value.includes(wanted.value)) : undefined;
      }
      case 'TEXT': {
        const value = first && this.of(first);
        if (value?.kind === 'picklist') return { kind: 'text', value: value.value };
        if (value?.kind === 'blank' && value.of === 'picklist') return { kind: 'text', value: '' };
        return undefined;
      }
      case 'LEN': {
        const text = this.text(first);
        return text === undefined ? undefined : { kind: 'number', value: text.length };
      }
      case 'BEGINS':
      case 'CONTAINS': {
        const [text, part] = [this.text(first), this.text(second)];
        if (text === undefined || !part) return undefined;
        return bool(name === 'BEGINS' ? text.startsWith(part) : text.includes(part));
      }
      case 'CASE':
        return this.cased(args);
      default:
        return undefined;
    }
  }

  /** `CASE(value, when, then, …, otherwise)`: the first that matches, each before it known not to. */
  private cased(args: readonly FormulaNode[]): Value | undefined {
    if (args.length < 4 || args.length % 2 !== 0) return undefined;
    const value = this.of(args[0]);
    if (!value) return undefined;
    for (let at = 1; at < args.length - 1; at += 2) {
      const wanted = this.of(args[at]);
      const same = wanted && equal(value, wanted);
      if (same === undefined) return undefined;
      if (same) return this.of(args[at + 1]);
    }
    return this.of(args[args.length - 1]);
  }

  private text(node: FormulaNode | undefined): string | undefined {
    const value = node && this.of(node);
    if (value?.kind === 'text') return value.value;
    return value?.kind === 'blank' && value.of === 'text' ? '' : undefined;
  }

  private every(parts: readonly FormulaNode[]): Value | undefined {
    const values = parts.map((part) => this.truth(part));
    if (values.includes(false)) return bool(false);
    return values.includes(undefined) ? undefined : bool(true);
  }

  private some(parts: readonly FormulaNode[]): Value | undefined {
    const values = parts.map((part) => this.truth(part));
    if (values.includes(true)) return bool(true);
    return values.includes(undefined) ? undefined : bool(false);
  }

  private binary(node: Extract<FormulaNode, { kind: 'binary' }>): Value | undefined {
    const { op } = node;
    if (op === '&&') return this.every([node.left, node.right]);
    if (op === '||') return this.some([node.left, node.right]);
    const [left, right] = [this.of(node.left), this.of(node.right)];
    if (!left || !right) return undefined;
    if (op === '=' || op === '==' || op === '<>' || op === '!=') {
      const same = equal(left, right);
      return same === undefined ? undefined : bool(op.startsWith('=') === same);
    }
    if (left.kind === 'moment' && right.kind === 'moment') {
      return compared(op, left.value - right.value);
    }
    if (left.kind !== 'number' || right.kind !== 'number') return undefined;
    switch (op) {
      case '+':
        return { kind: 'number', value: left.value + right.value };
      case '-':
        return { kind: 'number', value: left.value - right.value };
      case '*':
        return { kind: 'number', value: left.value * right.value };
      default:
        return compared(op, sameNumber(left.value, right.value) ? 0 : left.value - right.value);
    }
  }
}

/** A literal's value; `null`, and a text written with an escape, are not known. */
function literalOf(value: string): Value | undefined {
  if (value === 'true' || value === 'false') return bool(value === 'true');
  if (value.startsWith('number:')) {
    return { kind: 'number', value: Number(value.slice('number:'.length)) };
  }
  if (!value.startsWith('text:') || value.includes('\\')) return undefined;
  return { kind: 'text', value: value.slice('text:'.length) };
}

const negation = (value: boolean | undefined): Value | undefined =>
  value === undefined ? undefined : bool(!value);

/** Two decimals a computer keeps an epsilon apart are one number to the org. */
const sameNumber = (a: number, b: number): boolean =>
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** An ordering, from the difference of its sides. */
function compared(op: string, difference: number): Value | undefined {
  switch (op) {
    case '<':
      return bool(difference < 0);
    case '<=':
      return bool(difference <= 0);
    case '>':
      return bool(difference > 0);
    case '>=':
      return bool(difference >= 0);
    default:
      return undefined;
  }
}

/** A text's own words, blank read as empty; undefined for what is no text. */
function wordsOf(value: Value): string | undefined {
  if (value.kind === 'text' || value.kind === 'picklist') return value.value;
  return value.kind === 'blank' && value.of !== 'other' ? '' : undefined;
}

/** Whether two texts are one, told only when they are the same or differ by more than case. */
function sameText(a: Value, b: Value): Value | undefined {
  const [left, right] = [wordsOf(a), wordsOf(b)];
  if (left === undefined || right === undefined) return undefined;
  if (left === right) return bool(true);
  return left.toLowerCase() === right.toLowerCase() ? undefined : bool(false);
}

/** Whether two values are equal; undefined for two the evaluation does not compare. */
function equal(a: Value, b: Value): boolean | undefined {
  if (a.kind === 'boolean' && b.kind === 'boolean') return a.value === b.value;
  if (a.kind === 'number' && b.kind === 'number') return sameNumber(a.value, b.value);
  if (a.kind === 'moment' && b.kind === 'moment') return a.value === b.value;
  // Two ids that differ may name one record once the run links them.
  if (a.kind === 'id' && b.kind === 'id') return a.value === b.value ? true : undefined;
  const same = sameText(a, b);
  return same?.kind === 'boolean' ? same.value : undefined;
}

/** The functions whose answer an update changes by itself. */
const TOLD_BY_THE_WRITE: ReadonlySet<string> = new Set(['ISNEW', 'ISCHANGED', 'PRIORVALUE']);

/** What a formula reads a lookup's record under: `Account.Phone` of `AccountId`, `Site__r` of `Site__c`. */
function relationshipOf(lookup: string): string {
  return lookup.endsWith('__c') ? `${lookup.slice(0, -1)}r` : lookup.replace(/id$/, '');
}

/**
 * Whether what a formula comes to may differ once the lookups are filled in:
 * it names one of them, or its record, a value only the org computes, or
 * whether the record is new or changed. One that reads none of those answers
 * the update as it answered the insert the record went in by.
 */
function mayChange(node: FormulaNode, record: RuledRecord): boolean {
  switch (node.kind) {
    case 'literal':
      return false;
    case 'not':
    case 'negative':
      return mayChange(node.arg, record);
    case 'binary':
      return mayChange(node.left, record) || mayChange(node.right, record);
    case 'call':
      return TOLD_BY_THE_WRITE.has(node.name) || node.args.some((arg) => mayChange(arg, record));
    case 'reference': {
      const { name } = node;
      if (name.startsWith('$') || name.startsWith('recordtype.')) return false;
      const [first] = name.split('.');
      if (name.includes('.')) {
        return [...record.filled.keys()].some((lookup) => relationshipOf(lookup) === first);
      }
      return record.filled.has(name) || record.fields.get(name)?.createable !== true;
    }
  }
}

/**
 * A rule's error condition formula, ready to be evaluated on records, or
 * undefined for one that cannot be taken apart.
 *
 * @param formula - The rule's `errorConditionFormula`, as its metadata gives it.
 */
export function ruleOnUpdate(formula: string): ((record: RuledRecord) => RuleVerdict) | undefined {
  let node: FormulaNode;
  try {
    node = parse(formula);
  } catch (err: unknown) {
    if (err instanceof UnreadableFormula) return undefined;
    throw err;
  }
  return (record) => {
    if (!mayChange(node, record)) return 'passes';
    const refused = new Evaluation(record, 'update').truth(node);
    if (refused === undefined) return 'unknown';
    if (!refused) return 'passes';
    // Refused as it is inserted already, the record goes again without the
    // field the rule shows on: what its update then meets is not known.
    return new Evaluation(record, 'insert').truth(node) === true ? 'unknown' : 'refuses';
  };
}
