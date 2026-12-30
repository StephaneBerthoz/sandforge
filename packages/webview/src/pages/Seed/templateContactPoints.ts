import type {
  FieldRule,
  SeedContactPointFields,
  SeedExecutionResult,
  SeedRow,
} from '@sandforge/shared';
import {
  EMAIL_ADDRESS,
  WRITTEN_PHONE,
  contactPointOf,
  isNumberOfPhoneField,
  isReservedEmailDomain,
  isShortOfAPhone,
  isWholePhone,
  isWrittenPhone,
  namesAPhone,
  plainDigits,
  takesText,
} from '@sandforge/shared';

/** The part of a template's object read here, as the wizard's own field configurations give it too. */
export interface ContactPointsObject {
  objectApiName: string;
  fieldRules: ReadonlyArray<Pick<FieldRule, 'fieldApiName' | 'fieldType' | 'ruleType' | 'config'>>;
  rows?: readonly SeedRow[];
}

/** The type of a field, as the org gives it, else as its rule does; a text when neither is known. */
type TypeOfField = (fieldApiName: string, ruleType?: string) => string;

/** Whether a text holds an address or a number the run replaces, as it reads one. */
function holdsOne(text: string, isItsNumber: boolean): boolean {
  return (
    (isItsNumber && isWholePhone(text)) ||
    [...text.matchAll(EMAIL_ADDRESS)].some(([, , domain]) => !isReservedEmailDomain(domain)) ||
    [...plainDigits(text).matchAll(WRITTEN_PHONE)].some(([number]) => isWrittenPhone(number))
  );
}

/** Whether a rule sets one: in a field that holds one alone, any other text goes as it is typed. */
function ruleSetsOne(fieldApiName: string, type: string, text: string): boolean {
  const kind = contactPointOf(fieldApiName, type);
  if (!kind) return false;
  const isPhoneText = kind === 'phone' && type.toLowerCase() !== 'phone';
  return !(isPhoneText && isShortOfAPhone(text)) && holdsOne(text, kind === 'phone');
}

/** Whether a row's value, or a pick's, is one: an address or a number in any of their texts. */
function givenHoldsOne(fieldApiName: string, type: string, text: string): boolean {
  return (
    takesText(type) &&
    holdsOne(text, namesAPhone(fieldApiName) || isNumberOfPhoneField(fieldApiName, type, text))
  );
}

/**
 * The text a rule writes that its author typed, rather than drew or read of a
 * record, as the first record gets it: a sequence with its number, a pattern
 * with its digits.
 */
function typedText({ ruleType, config }: Pick<FieldRule, 'ruleType' | 'config'>): string {
  const start = String(config.sequenceStart ?? 1);
  const text = config.sequencePrefix ?? '';
  switch (ruleType) {
    case 'static':
      return String(config.staticValue ?? '');
    case 'sequence':
      return text.includes('{n}') ? text.split('{n}').join(start) : `${text}${start}`;
    case 'formula':
      return config.formula ?? '';
    case 'regex':
      return (config.regexPattern ?? '').replace(/#/g, '1');
    default:
      return '';
  }
}

/** How the type of an object's field is told: by the org's describe first. */
export function typesOf(
  objectApiName: string,
  described: readonly SeedContactPointFields[],
): TypeOfField {
  const types = new Map(
    described
      .filter((object) => object.objectApiName === objectApiName)
      .flatMap(({ fields }) => fields.map(({ name, type }) => [name, type] as const)),
  );
  return (fieldApiName, ruleType) => types.get(fieldApiName) ?? ruleType ?? 'string';
}

/**
 * The email and phone fields a template sets itself to an address or a number
 * someone may be reached at, `Contact.Email`: the ones the run replaces, and
 * offers to keep, told by the words and the types the run reads them by
 * (`contactPointOf`).
 *
 * @param described - The fields the org says hold one, once it is read: until
 *   then a field goes by its rule's type and its name.
 */
export function contactPointFieldsSet(
  objects: readonly ContactPointsObject[],
  described: readonly SeedContactPointFields[] = [],
): string[] {
  const set = new Set<string>();
  for (const { objectApiName, fieldRules, rows } of objects) {
    const typeOf = typesOf(objectApiName, described);
    const ruleTypes = new Map(fieldRules.map((rule) => [rule.fieldApiName, rule.fieldType]));
    for (const rule of fieldRules) {
      const { fieldApiName, fieldType, ruleType, config } = rule;
      const type = typeOf(fieldApiName, fieldType);
      const setsOne =
        ruleType === 'picklist_random'
          ? (config.picklistValues ?? []).some((value) => givenHoldsOne(fieldApiName, type, value))
          : ruleSetsOne(fieldApiName, type, typedText(rule));
      if (setsOne) set.add(`${objectApiName}.${fieldApiName}`);
    }
    for (const row of rows ?? []) {
      for (const [field, value] of Object.entries(row.values)) {
        const type = typeOf(field, ruleTypes.get(field));
        if (givenHoldsOne(field, type, String(value ?? ''))) set.add(`${objectApiName}.${field}`);
      }
    }
  }
  return [...set];
}

/** The email and phone fields a run said it replaced, `Contact.Email`: offered to be kept by the next. */
export function contactPointFieldsReplaced(
  result: Pick<SeedExecutionResult, 'objectResults'>,
): string[] {
  return result.objectResults.flatMap(({ objectApiName, contactPointsReplaced = [] }) =>
    contactPointsReplaced.map(({ field }) => `${objectApiName}.${field}`),
  );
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
