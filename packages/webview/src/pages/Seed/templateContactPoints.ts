import type { FieldRule, SeedRow } from '@sandforge/shared';

/** The part of a template's object read here, as the wizard's own field configurations give it too. */
export interface ContactPointsObject {
  objectApiName: string;
  fieldRules: ReadonlyArray<Pick<FieldRule, 'fieldApiName' | 'fieldType' | 'ruleType' | 'config'>>;
  rows?: readonly SeedRow[];
}

/** An email address inside a text, its domain apart. */
const ADDRESS = /[^\s@<>"',;]+@([^\s@<>"',;]+\.[^\s@<>"',;.]+)/g;
/** The domains no mailbox can be at: an address there is written as it is. */
const RESERVED_DOMAIN = /(^|\.)(example\.(com|net|org)|example|invalid|test)$/i;
/** A field a name says holds an email or a phone number, where its rule gives no type. */
const EMAIL_NAME = /e-?mail/i;
const PHONE_NAME = /phone|mobile|fax/i;
/** The types a text named for one can have: `HasOptedOutOfEmail` is a checkbox. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'email', 'phone']);
/** Fewer digits are an extension or a code, not a number to dial. */
const LEAST_DIGITS = 7;

function holdsAnAddress(text: string): boolean {
  return [...text.matchAll(ADDRESS)].some(([, domain]) => !RESERVED_DOMAIN.test(domain ?? ''));
}

/** Digits, and the `#` a pattern draws one for. */
function digitsOf(text: string): number {
  return text.replace(/[^\d#]/g, '').length;
}

/** The texts a rule writes that its author typed, rather than drew or read of a record. */
function typedTexts({ ruleType, config }: Pick<FieldRule, 'ruleType' | 'config'>): unknown[] {
  switch (ruleType) {
    case 'static':
      return [config.staticValue];
    case 'sequence':
      return [config.sequencePrefix];
    case 'formula':
      return [config.formula];
    case 'regex':
      return [config.regexPattern];
    case 'picklist_random':
      return config.picklistValues ?? [];
    default:
      return [];
  }
}

function setsOne(fieldApiName: string, fieldType: string | undefined, texts: unknown[]): boolean {
  const type = fieldType?.toLowerCase();
  if (type !== undefined && !TEXT_TYPES.has(type)) return false;
  const isEmail = type === 'email' || EMAIL_NAME.test(fieldApiName);
  const isPhone = type === 'phone' || PHONE_NAME.test(fieldApiName);
  return texts.some((text) => {
    if (typeof text !== 'string' && typeof text !== 'number') return false;
    const written = String(text);
    return (isEmail && holdsAnAddress(written)) || (isPhone && digitsOf(written) >= LEAST_DIGITS);
  });
}

/**
 * The email and phone fields a template sets itself to an address or a number
 * someone may be reached at, `Contact.Email`: the ones the run replaces, and
 * offers to keep. Told from the rules and the rows alone, before the org is
 * read: what a run replaced is said by its result.
 */
export function contactPointFieldsSet(objects: readonly ContactPointsObject[]): string[] {
  const fields = new Set<string>();
  for (const { objectApiName, fieldRules, rows } of objects) {
    const types = new Map(fieldRules.map((rule) => [rule.fieldApiName, rule.fieldType]));
    for (const rule of fieldRules) {
      if (setsOne(rule.fieldApiName, rule.fieldType, typedTexts(rule))) {
        fields.add(`${objectApiName}.${rule.fieldApiName}`);
      }
    }
    for (const row of rows ?? []) {
      for (const [field, value] of Object.entries(row.values)) {
        if (setsOne(field, types.get(field), [value])) fields.add(`${objectApiName}.${field}`);
      }
    }
  }
  return [...fields];
}

/** The rules the wizard's run writes its objects by, as its field configurations hold them. */
export function rulesOfTheRun(
  fieldConfigs: ReadonlyArray<{
    objectApiName: string;
    fields: ReadonlyArray<{
      fieldApiName: string;
      type: string;
      ruleType: FieldRule['ruleType'];
      config: Record<string, unknown>;
    }>;
  }>,
  selectedObjects: readonly string[],
): ContactPointsObject[] {
  return fieldConfigs
    .filter(({ objectApiName }) => selectedObjects.includes(objectApiName))
    .map(({ objectApiName, fields }) => ({
      objectApiName,
      fieldRules: fields.map(({ fieldApiName, type, ruleType, config }) => ({
        fieldApiName,
        fieldType: type,
        ruleType,
        config: config as FieldRule['config'],
      })),
    }));
}

/**
 * A template with the choice its run was given: the key left out when it is
 * off, so that a template whose file keeps them, unticked, keeps none.
 */
export function withContactPointsKept<T extends { keepContactPoints?: boolean }>(
  template: T,
  keep: boolean,
): T {
  const asked = { ...template };
  if (keep) asked.keepContactPoints = true;
  else delete asked.keepContactPoints;
  return asked;
}
