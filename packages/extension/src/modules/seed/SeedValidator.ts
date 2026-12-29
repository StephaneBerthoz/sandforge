import {
  SEED_RELATION_LIMITS,
  SEED_ROW_LIMITS,
  acceptsGeneratedSentence,
  relationFor,
  resolveFakerMethod,
  seedLookups,
  seedKeyedRowsIssues,
  seedsStandardPricebook,
} from '@sandforge/shared';
import type {
  SeedLookup,
  SeedTemplate,
  SeedObjectConfig,
  SeedRelation,
  FieldRule,
  FieldRuleType,
} from '@sandforge/shared';

/** Result of a seed template validation */
export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: ValidationError[];
}

/** A single validation error or warning */
export interface ValidationError {
  field: string;
  message: string;
  /** Which entry of the object `field` names it is of, from 1, where the template gives several. */
  entry?: number;
}

/**
 * A refusal as a run's result says it. A result is read away from the template:
 * a message that names neither the object nor the field gets them in front,
 * and so does one of an object given more than once, with which entry it is.
 */
export function refusalText({ field, message, entry }: ValidationError): string {
  const at = /^objects\[([^\]]+)\](?:\.fieldRules\[([^\]]+)\]|\.(rows\[\d+\]))?/.exec(field);
  if (!at) return message;
  const [, object, rule, row] = at;
  const inside = rule ?? row;
  if (entry !== undefined) {
    return `${object} (entry ${entry})${inside === undefined ? '' : `.${inside}`}: ${message}`;
  }
  if (message.includes(object) && (rule === undefined || message.includes(rule))) return message;
  return `${inside === undefined ? object : `${object}.${inside}`}: ${message}`;
}

/** A record id as an org writes one: 15 letters and digits, or 18. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * What only a regular expression holds: an escape, a class of characters or a
 * number of repetitions. A mask is literal but for its `#`, so `REF[##]` is one.
 */
const REGEX_SYNTAX = /\\[a-zA-Z.]|\[[^\]#]+\]|\{\d+(,\d*)?\}/;

/**
 * What a text holds when it waits to be computed: a merge field, a custom field
 * by its API name or a function. A formula rule writes its text as it stands.
 */
const COMPUTED_TEXT = /\{!|\w__[cr]\b|\b[A-Z]{2,}\(/;

/** All valid field rule types for validation checks */
const VALID_RULE_TYPES: ReadonlySet<FieldRuleType> = new Set<FieldRuleType>([
  'static',
  'random',
  'sequence',
  'formula',
  'reference',
  'picklist_random',
  'ai_generate',
  'faker',
  'regex',
  'from_csv',
]);

/**
 * Validates seed templates before execution.
 * Checks structural integrity, field rule validity, reference targets,
 * circular dependencies, and record count constraints.
 */
export class SeedValidator {
  /**
   * Validate a seed template and return errors and warnings.
   * The template is considered valid only when there are zero errors.
   */
  validate(template: SeedTemplate): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: ValidationError[] = [];

    validateTemplateName(template, errors);
    validateObjects(template, errors, warnings);
    validateRelations(template, errors);
    if (template.objects?.length) validateKeyedRows(template, errors);
    validateReferenceTargets(template, errors);
    validateCircularDependencies(template, errors);

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  }
}

/** Validate that the template has a non-empty name */
function validateTemplateName(template: SeedTemplate, errors: ValidationError[]): void {
  if (!template.name || template.name.trim().length === 0) {
    errors.push({ field: 'name', message: 'Template name is required' });
  }
}

/** Validate the objects array and each object's configuration */
function validateObjects(
  template: SeedTemplate,
  errors: ValidationError[],
  warnings: ValidationError[],
): void {
  if (!template.objects || template.objects.length === 0) {
    errors.push({ field: 'objects', message: 'Template must have at least one object' });
    return;
  }

  for (const [at, obj] of template.objects.entries()) {
    const entry = entryOf(template, at);
    const found: { errors: ValidationError[]; warnings: ValidationError[] } = {
      errors: [],
      warnings: [],
    };
    validateObjectConfig(
      obj,
      found.errors,
      found.warnings,
      relationFor(obj.objectApiName, template.relations),
    );
    for (const error of found.errors) errors.push({ ...error, ...entry });
    for (const warning of found.warnings) warnings.push({ ...warning, ...entry });
  }
}

/** Which entry of its object the one at `at` is, from 1; nothing for an object given once. */
function entryOf(template: SeedTemplate, at: number): Pick<ValidationError, 'entry'> {
  const { objectApiName } = template.objects[at];
  const same = template.objects.filter((o) => o.objectApiName === objectApiName);
  return same.length > 1 ? { entry: same.indexOf(template.objects[at]) + 1 } : {};
}

/** Validate a single object configuration */
function validateObjectConfig(
  obj: SeedObjectConfig,
  errors: ValidationError[],
  warnings: ValidationError[],
  relation: SeedRelation | undefined,
): void {
  const prefix = `objects[${obj.objectApiName}]`;

  if (!obj.objectApiName || obj.objectApiName.trim().length === 0) {
    errors.push({ field: prefix, message: 'Object API name is required' });
  }

  if (obj.recordCount <= 0) {
    errors.push({
      field: `${prefix}.recordCount`,
      message: 'Record count must be positive',
    });
  }

  // A request to write records with no fields cannot be satisfied:
  // `FieldMapper.mapFields` answers an empty list for it, and the run then
  // reports "success, 0 created" — a silent no-op, which is the worst of the
  // answers available. Run against a real org, asking for five accounts this
  // way wrote nothing and said it had succeeded. A relation fills a lookup of
  // the object, which is a field to fill; so does a row that gives a value.
  if (
    obj.recordCount > 0 &&
    obj.fieldRules.length === 0 &&
    !relation &&
    !rowsGiveAValue(obj.rows)
  ) {
    errors.push({
      field: `${prefix}.fieldRules`,
      message: `${obj.objectApiName} asks for ${obj.recordCount} record(s) and names no field to fill: add at least one field rule`,
    });
  }

  if (obj.recordCount > 100000) {
    warnings.push({
      field: `${prefix}.recordCount`,
      message: 'Record count exceeds 100,000 — consider using grappe mode',
    });
  }

  if (obj.batchSize <= 0) {
    errors.push({
      field: `${prefix}.batchSize`,
      message: 'Batch size must be positive',
    });
  }

  for (const rule of obj.fieldRules) {
    validateFieldRule(rule, obj.objectApiName, errors);
  }

  if (obj.rows !== undefined) validateRows(obj.rows, prefix, errors);
}

/** Whether any row gives a field a value. */
function rowsGiveAValue(rows: SeedObjectConfig['rows']): boolean {
  return (
    Array.isArray(rows) &&
    rows.some((row) => isPlainObject(row?.values) && Object.keys(row.values).length > 0)
  );
}

/** Whether `value` is an object of fields, not an array nor null. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Check an object's rows as the schema does, for a template built in code,
 * which no schema reads: each named once by a key, each value one a field
 * takes. A key given twice would leave a child two rows to be placed under.
 */
function validateRows(rows: unknown, prefix: string, errors: ValidationError[]): void {
  if (!Array.isArray(rows) || rows.length === 0) {
    errors.push({ field: `${prefix}.rows`, message: 'Rows, when given, are at least one' });
    return;
  }
  const seen = new Set<string>();
  const most = SEED_ROW_LIMITS.maxKeyLength;
  for (const [index, row] of (rows as unknown[]).entries()) {
    const at = `${prefix}.rows[${index}]`;
    const shaped = isPlainObject(row) ? row : {};
    const { key, parentKey, values } = shaped;
    if (typeof key !== 'string' || key.length === 0 || key.length > most) {
      errors.push({
        field: `${at}.key`,
        message: `A row is named by a key of 1 to ${most} characters`,
      });
    } else if (seen.has(key)) {
      errors.push({
        field: `${at}.key`,
        message: `The key "${key}" names more than one row: each row is named once`,
      });
    } else {
      seen.add(key);
    }
    if (
      parentKey !== undefined &&
      (typeof parentKey !== 'string' || parentKey.length === 0 || parentKey.length > most)
    ) {
      errors.push({
        field: `${at}.parentKey`,
        message: `A row names its parent by a key of 1 to ${most} characters`,
      });
    }
    if (!isPlainObject(values)) {
      errors.push({
        field: `${at}.values`,
        message: 'A row gives its values as fields and values',
      });
      continue;
    }
    for (const [field, value] of Object.entries(values)) {
      if (!isRowValue(value)) {
        errors.push({
          field: `${at}.values[${field}]`,
          message:
            `${field} is given a value no field takes: a text of at most ` +
            `${SEED_ROW_LIMITS.maxTextLength} characters, a number, true or false, or null`,
        });
      }
    }
  }
}

/** Whether a row's value is one the schema admits. */
function isRowValue(value: unknown): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && value.length <= SEED_ROW_LIMITS.maxTextLength;
}

/**
 * Check what a template's rows break across its objects and relations, as
 * the schema does (`seedKeyedRowsIssues`), each issue said where it is.
 */
function validateKeyedRows(template: SeedTemplate, errors: ValidationError[]): void {
  const where = (path: Array<string | number>): string => {
    const [part, index, ...rest] = path;
    const object = part === 'objects' ? template.objects[Number(index)] : undefined;
    const relation = part === 'relations' ? template.relations?.[Number(index)] : undefined;
    const head = object
      ? `objects[${object.objectApiName}]`
      : relation
        ? `relations[${relation.childObject}.${relation.lookupField}]`
        : `${String(part)}[${String(index)}]`;
    return rest.reduce<string>(
      (field, step) => (typeof step === 'number' ? `${field}[${step}]` : `${field}.${step}`),
      head,
    );
  };
  // Rows not shaped as rows were said above; across objects they say nothing more.
  const shaped = template.objects.every(
    (o) => o.rows === undefined || (Array.isArray(o.rows) && o.rows.every(isPlainObject)),
  );
  if (!shaped) return;
  for (const issue of seedKeyedRowsIssues(template)) {
    const [part, at] = issue.path;
    errors.push({
      field: where(issue.path),
      message: issue.message,
      ...(part === 'objects' ? entryOf(template, Number(at)) : {}),
    });
  }
}

/** Validate a single field rule */
function validateFieldRule(
  rule: FieldRule,
  objectApiName: string,
  errors: ValidationError[],
): void {
  const prefix = `objects[${objectApiName}].fieldRules[${rule.fieldApiName}]`;

  if (!rule.fieldApiName || rule.fieldApiName.trim().length === 0) {
    errors.push({ field: prefix, message: 'Field API name is required' });
  }

  if (!VALID_RULE_TYPES.has(rule.ruleType)) {
    errors.push({
      field: `${prefix}.ruleType`,
      message: `Invalid rule type: ${rule.ruleType}`,
    });
  }

  validateRuleConfig(rule, prefix, `${objectApiName}.${rule.fieldApiName}`, errors);
}

/**
 * Validate rule-specific configuration requirements.
 *
 * @param prefix - Where the rule stands in the template, for a file's reader.
 * @param named - The field as a person names it, which a message says.
 */
function validateRuleConfig(
  rule: FieldRule,
  prefix: string,
  named: string,
  errors: ValidationError[],
): void {
  switch (rule.ruleType) {
    case 'reference':
      if (!rule.config.referenceObject) {
        errors.push({
          field: `${prefix}.config.referenceObject`,
          message: 'Reference rule requires a referenceObject',
        });
      }
      break;

    case 'picklist_random':
      if (!rule.config.picklistValues || rule.config.picklistValues.length === 0) {
        errors.push({
          field: `${prefix}.config.picklistValues`,
          message: 'Picklist rule requires at least one value',
        });
      }
      break;

    case 'faker':
      if (!rule.config.fakerMethod) {
        errors.push({
          field: `${prefix}.config.fakerMethod`,
          message: 'Faker rule requires a fakerMethod',
        });
      } else if (!resolveFakerMethod(rule.config.fakerMethod)) {
        // Refused here, before the first object is inserted: the generator
        // would throw only when it reached this object, after the objects
        // ahead of it had already been written to the org.
        errors.push({
          field: `${prefix}.config.fakerMethod`,
          message:
            `Faker method "${rule.config.fakerMethod}" of ${named} is not implemented: ` +
            'choose a method SandForge generates. No record was written.',
        });
      }
      break;

    case 'ai_generate':
      // A field the AI call leaves empty is filled with a generated sentence,
      // which a number, date, boolean, email or picklist field cannot hold.
      if (rule.fieldType !== undefined && !acceptsGeneratedSentence(rule.fieldType)) {
        errors.push({
          field: `${prefix}.ruleType`,
          message:
            `AI generation of ${named} writes text, which a "${rule.fieldType}" field cannot hold: ` +
            'choose another rule for this field. No record was written.',
        });
      }
      break;

    case 'regex':
      if (!rule.config.regexPattern) {
        errors.push({
          field: `${prefix}.config.regexPattern`,
          message:
            `The Regex rule of ${named} holds no pattern: write the value as it should look, ` +
            'such as ABC-#### for three letters and four digits. No record was written.',
        });
      } else if (REGEX_SYNTAX.test(rule.config.regexPattern)) {
        errors.push({
          field: `${prefix}.config.regexPattern`,
          message:
            `The pattern "${rule.config.regexPattern}" of ${named} is a regular expression, ` +
            'and would be written as it stands: only # is replaced, by a digit. Write the value ' +
            'as it should look, such as ABC-#### for three letters and four digits. No record ' +
            'was written.',
        });
      }
      break;

    case 'formula':
      // Nothing computes a formula: the rule writes its text on every record.
      if (!rule.config.formula) {
        errors.push({
          field: `${prefix}.config.formula`,
          message:
            `The Formula rule of ${named} holds no text, and ` +
            'nothing computes one: the field would stay empty on every record. Give the field ' +
            'another rule, such as Static Value. No record was written.',
        });
      } else if (COMPUTED_TEXT.test(rule.config.formula)) {
        errors.push({
          field: `${prefix}.config.formula`,
          message:
            `The formula "${rule.config.formula}" of ${named} ` +
            'would be written as it stands: nothing computes it. Give the field another rule: ' +
            'static for one value on every record, random, sequence or faker for one that ' +
            'changes. No record was written.',
        });
      }
      break;

    case 'from_csv':
      errors.push({
        field: `${prefix}.ruleType`,
        message:
          `The rule of ${named} takes a column of a CSV, and a run ` +
          'reads no file: the field would stay empty on every record. Import the file with CSV ' +
          'Upload in the Seed panel, or give the field another rule. No record was written.',
      });
      break;
  }
}

/**
 * Check each relation against the template it belongs to. A relation the run
 * cannot honour is refused before the first insert: found on the way, its
 * child object would be skipped after its parents had been written.
 */
function validateRelations(template: SeedTemplate, errors: ValidationError[]): void {
  const objectNames = new Set(template.objects.map((o) => o.objectApiName));
  const children = new Set<string>();

  for (const relation of template.relations ?? []) {
    const { childObject: child, lookupField: lookup, parentObject: parent } = relation;
    const field = `relations[${child}.${lookup}]`;

    if (!objectNames.has(child)) {
      errors.push({
        field,
        message: `The relation on ${child}.${lookup} fills an object the template does not write`,
      });
    }
    if (children.has(child)) {
      // Each relation decides how many records its child gets; two would
      // each claim the count.
      errors.push({
        field,
        message:
          `${child} has more than one relation: an object takes its record count from one ` +
          'relation, so keep one and let the other lookup draw from its field rule',
      });
    }
    children.add(child);

    if (relation.parents.kind === 'generated') {
      if (parent === child) {
        errors.push({
          field,
          message:
            `${child} records cannot point at ${child} records written by the same insert: draw ` +
            'the parents from records already in the org',
        });
      } else if (!objectNames.has(parent)) {
        errors.push({
          field,
          message: `The relation draws ${child}'s parents from the ${parent} records this run writes, and the template writes none`,
        });
      }
    } else if (relation.parents.kind === 'records') {
      const ids: readonly unknown[] = Array.isArray(relation.parents.ids)
        ? relation.parents.ids
        : [];
      const most = SEED_RELATION_LIMITS.maxExistingParents;
      if (ids.length < 1 || ids.length > most) {
        errors.push({
          field: `${field}.parents.ids`,
          message: `The relation on ${child}.${lookup} names between 1 and ${most} ${parent} records by id, not ${ids.length}`,
        });
      } else {
        const notIds = ids.filter((id) => typeof id !== 'string' || !RECORD_ID.test(id));
        const keys = ids
          .filter((id): id is string => typeof id === 'string')
          .map((id) => id.slice(0, 15));
        if (notIds.length > 0) {
          errors.push({
            field: `${field}.parents.ids`,
            message: `The relation on ${child}.${lookup} names ${notIds.length} parent(s) by something that is not a record id, 15 or 18 letters and digits: ${notIds.slice(0, 3).map(String).join(', ')}`,
          });
        } else if (new Set(keys).size !== keys.length) {
          errors.push({
            field: `${field}.parents.ids`,
            message: `The relation on ${child}.${lookup} names the same ${parent} record more than once: each parent is given once`,
          });
        }
      }
    } else if (
      !isWholeNumberIn(relation.parents.limit, 1, SEED_RELATION_LIMITS.maxExistingParents)
    ) {
      errors.push({
        field: `${field}.parents.limit`,
        message: `The relation on ${child}.${lookup} reads between 1 and ${SEED_RELATION_LIMITS.maxExistingParents} existing ${parent} records`,
      });
    }

    if (!isUsableDistribution(relation.distribution)) {
      errors.push({
        field: `${field}.distribution`,
        message: `The relation on ${child}.${lookup} gives each ${parent} a number of children it cannot use`,
      });
    }
  }
}

/** Whether `value` is a whole number from `min` to `max`. */
function isWholeNumberIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** Whether a distribution gives each parent a number of children the run can write. */
function isUsableDistribution(distribution: SeedRelation['distribution']): boolean {
  const most = SEED_RELATION_LIMITS.maxPerParent;
  switch (distribution.mode) {
    case 'perParent':
      return isWholeNumberIn(distribution.count, 1, most);
    case 'range':
      return (
        isWholeNumberIn(distribution.min, 0, most) &&
        isWholeNumberIn(distribution.max, 1, most) &&
        distribution.min <= distribution.max
      );
    case 'ratio':
      return (
        Number.isFinite(distribution.ratio) &&
        distribution.ratio >= SEED_RELATION_LIMITS.minRatio &&
        distribution.ratio <= most
      );
    case 'byKey':
      // Its children are its child's rows; what they name is checked with the rows.
      return true;
    default:
      return false;
  }
}

/**
 * Validate that all reference targets exist as objects in the template. A
 * rule on a lookup a relation fills is the relation's to answer, and one on
 * the standard price book the run's to match: every org has that book, and
 * none can create it.
 */
function validateReferenceTargets(template: SeedTemplate, errors: ValidationError[]): void {
  const objectNames = new Set(template.objects.map((o) => o.objectApiName));

  for (const [at, obj] of template.objects.entries()) {
    const relation = relationFor(obj.objectApiName, template.relations);
    for (const rule of obj.fieldRules) {
      if (relation && rule.fieldApiName === relation.lookupField) continue;
      if (seedsStandardPricebook(rule, objectNames)) continue;
      if (rule.ruleType === 'reference' && rule.config.referenceObject) {
        if (!objectNames.has(rule.config.referenceObject)) {
          errors.push({
            field: `objects[${obj.objectApiName}].fieldRules[${rule.fieldApiName}]`,
            message: `Reference target "${rule.config.referenceObject}" is not in the template`,
            ...entryOf(template, at),
          });
        }
      }
    }
  }
}

/** A lookup by which an entry of an object waits for the records of another. */
interface Wait extends SeedLookup {
  /** The place of the entry among the template's objects. */
  readonly at: number;
  readonly objectApiName: string;
}

/**
 * Refuse a template whose objects wait for one another, saying by which
 * lookups. An object given twice waits for what either entry points at, and
 * what points at it waits for both.
 */
function validateCircularDependencies(template: SeedTemplate, errors: ValidationError[]): void {
  const waits = template.objects.flatMap((obj, at) =>
    seedLookups(obj, template.relations).map((lookup): Wait => ({
      ...lookup,
      at,
      objectApiName: obj.objectApiName,
    })),
  );
  const visited = new Set<string>();

  /** The waits that lead from an object back to it, or to one waited through on the way. */
  function circleFrom(
    objectApiName: string,
    through: readonly Wait[],
  ): readonly Wait[] | undefined {
    const met = through.findIndex((wait) => wait.objectApiName === objectApiName);
    if (met >= 0) return through.slice(met);
    if (visited.has(objectApiName)) return undefined;
    for (const wait of waits) {
      if (wait.objectApiName !== objectApiName) continue;
      const circle = circleFrom(wait.parentObject, [...through, wait]);
      if (circle) return circle;
    }
    visited.add(objectApiName);
    return undefined;
  }

  for (const { objectApiName } of template.objects) {
    const circle = circleFrom(objectApiName, []);
    if (!circle) continue;
    errors.push(circularRefusal(template, waits, circle));
    return;
  }
}

/**
 * What is said of objects that wait for one another, and what writes them all
 * the same: accounts then their sub-accounts are a natural reason to give an
 * object twice, and `Circular dependency detected` alone said neither.
 */
function circularRefusal(
  template: SeedTemplate,
  waits: readonly Wait[],
  circle: readonly Wait[],
): ValidationError {
  const entriesOf = (name: string): number[] =>
    template.objects.flatMap((obj, at) => (obj.objectApiName === name ? [at] : []));
  const inAnotherRun = ({ objectApiName, fieldApiName, parentObject }: Wait): string =>
    `with a relation on ${objectApiName}.${fieldApiName} to ${parentObject} records already in the org`;
  /** The entries of the object that wait as this one does, when others do not. */
  const apart = (wait: Wait): number[] => {
    const waiting = new Set(
      waits.filter((other) => other.parentObject === wait.parentObject).map(({ at }) => at),
    );
    const entries = entriesOf(wait.objectApiName);
    const numbers = entries.flatMap((at, i) => (waiting.has(at) ? [i + 1] : []));
    return numbers.length < entries.length ? numbers : [];
  };

  const from = Math.max(
    0,
    circle.findIndex((wait) => apart(wait).length > 0),
  );
  const [first, ...others] = [...circle.slice(from), ...circle.slice(0, from)];
  const name = first.objectApiName;
  const lookup = `${name}.${first.fieldApiName}`;
  const whichever = entriesOf(name).length > 1 ? ', whichever entry they are of' : '';
  const chain = [first, ...others].map(
    (wait) =>
      `${wait.objectApiName}.${wait.fieldApiName} waits for the ${wait.parentObject} records`,
  );
  const numbers = apart(first);
  const said =
    others.length === 0
      ? `${lookup} points at ${name} records, and a run writes all the records of an object ` +
        `together${whichever}. Write the parents in one run, then these in another, ` +
        inAnotherRun(first)
      : `${chain.slice(0, -1).join(', ')}, and ${chain[chain.length - 1]}. ` +
        (numbers.length > 0
          ? `A run writes all the records of an object together${whichever}: write ` +
            `${numbers.length > 1 ? 'entries' : 'entry'} ${numbers.join(' and ')} of ${name} in ` +
            `another run, ${inAnotherRun(first)}`
          : 'None can be written first: take one of these lookups out of the template');
  const where =
    relationFor(name, template.relations)?.lookupField === first.fieldApiName
      ? { field: `relations[${lookup}]` }
      : {
          field: `objects[${name}].fieldRules[${first.fieldApiName}]`,
          ...entryOf(template, first.at),
        };
  return {
    ...where,
    message: `Circular dependency detected: ${said}. No record was written.`,
  };
}
