import {
  DataRowsReplySchema,
  EMAIL_ADDRESS,
  WRITTEN_PHONE,
  isReservedEmailDomain,
  isWholePhone,
  isWrittenPhone,
  namesAPhone,
  parseModelJson,
  replaceInPlainDigits,
  type FieldRule,
} from '@sandforge/shared';

import { LOCALE_DATA, isReservedPhone, localeOfPhone, reservedPhone } from './LocaleData';

export { EMAIL_ADDRESS, WRITTEN_PHONE, isWrittenPhone } from '@sandforge/shared';

/** Function signature for calling an AI model */
export type CallAIFn = (prompt: string) => Promise<string>;

/** Maximum number of records to request per AI call to avoid token limits */
const MAX_RECORDS_PER_CALL = 50;

/**
 * The locale of a number put in place of one whose country the model did not
 * write: the locale a seed generates in when nothing names one.
 */
const DEFAULT_PHONE_LOCALE = 'en_US';

/**
 * What the prompt asks of contact details. A model asked for realistic values
 * writes real-looking addresses and numbers, and some of them are somebody's:
 * a sandbox whose flows mail or text new records would reach that person. The
 * answer is held to the same rules afterwards (see {@link reachNobody}): the
 * prompt is a request the model may not honour.
 */
const CONTACT_RULES: readonly string[] = [
  'Contact details must reach nobody:',
  '- every email address uses example.com, example.net, example.org, or a domain ending in .example, .invalid or .test, such as jane.doe@acme.example;',
  `- every phone number takes one of these forms, X being any digit: ${Object.values(LOCALE_DATA)
    .map((locale) => locale.phoneFormats[0])
    .join(', ')}.`,
];

/**
 * Generates data records using an AI model.
 * Builds structured prompts from field rules and an optional persona,
 * then parses JSON array responses from the AI.
 */
export class AIDataGenerator {
  private readonly callAI: CallAIFn;

  constructor(callAI: CallAIFn) {
    this.callAI = callAI;
  }

  /**
   * Generate records by prompting the AI with field rules and persona context.
   * Splits large requests into batches to respect token limits. Every email
   * address and phone number of the answer reaches nobody: see
   * {@link reachNobody}.
   */
  async generate(
    fieldRules: FieldRule[],
    count: number,
    persona?: string,
  ): Promise<Record<string, unknown>[]> {
    if (count <= 0 || fieldRules.length === 0) {
      return [];
    }

    const results: Record<string, unknown>[] = [];
    let remaining = count;
    const phoneFields = new Set(
      fieldRules
        .filter((rule) => rule.fieldType?.toLowerCase() === 'phone')
        .map((rule) => rule.fieldApiName),
    );
    const replacement = phoneReplacement();

    while (remaining > 0) {
      const batchSize = Math.min(remaining, MAX_RECORDS_PER_CALL);
      const prompt = buildPrompt(fieldRules, batchSize, persona);
      const response = await this.callAI(prompt);
      const parsed = parseAIResponse(response);
      results.push(...parsed.map((record) => reachNobody(record, phoneFields, replacement)));
      remaining -= batchSize;
    }

    return results.slice(0, count);
  }
}

/**
 * What {@link reachNobody} puts in place of a phone number someone may hold:
 * a number nobody holds in the locale its country code names, or in the
 * default one, each replacement a number of its own.
 */
export function phoneReplacement(): (written: string) => string {
  let replaced = 0;
  return (written) => reservedPhone(localeOfPhone(written) ?? DEFAULT_PHONE_LOCALE, replaced++);
}

/**
 * Build a structured prompt describing the fields and desired output format.
 * Includes persona context when provided.
 */
export function buildPrompt(fieldRules: FieldRule[], count: number, persona?: string): string {
  const fieldDescriptions = fieldRules.map((rule) => {
    const parts = [`- ${rule.fieldApiName} (${rule.ruleType})`];
    if (rule.config.aiPrompt) {
      parts.push(`: ${rule.config.aiPrompt}`);
    }
    if (rule.config.minValue !== undefined || rule.config.maxValue !== undefined) {
      parts.push(` [range: ${rule.config.minValue ?? ''}..${rule.config.maxValue ?? ''}]`);
    }
    if (rule.config.minLength !== undefined || rule.config.maxLength !== undefined) {
      parts.push(` [length: ${rule.config.minLength ?? ''}..${rule.config.maxLength ?? ''}]`);
    }
    return parts.join('');
  });

  const lines: string[] = [];

  if (persona) {
    lines.push(`Persona: ${persona}`);
    lines.push('');
  }

  lines.push(`Generate exactly ${count} JSON objects with these fields:`);
  lines.push(...fieldDescriptions);
  lines.push('');
  lines.push(...CONTACT_RULES);
  lines.push('');
  lines.push('Return ONLY a JSON array of objects. No markdown, no explanation.');

  return lines.join('\n');
}

/**
 * Parse the AI response string into an array of record objects.
 * Handles responses wrapped in markdown code blocks. An array keeps its
 * objects, a single object is one record, any other JSON value is none.
 * @throws Error when the reply is not JSON.
 */
export function parseAIResponse(response: string): Record<string, unknown>[] {
  return parseModelJson(DataRowsReplySchema, response);
}

/**
 * The record with its contact details made to reach nobody: an email address
 * on a domain that is not reserved moves to one that is (`acme.com` becomes
 * `acme.example`), and a phone number nobody holds stays while any other is
 * replaced by `replacement`. A phone field — by its rule's type or by its name
 * — has its whole value checked; any other text has its addresses and the
 * numbers written in it checked.
 *
 * The prompt asks for the same, which a model does not always do: the answer
 * is the model's, and the check runs on every one.
 */
export function reachNobody(
  record: Record<string, unknown>,
  phoneFields: ReadonlySet<string>,
  replacement: (written: string) => string,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(record)) {
    safe[field] = reachNobodyIn(field, value, phoneFields, replacement);
  }
  return safe;
}

function reachNobodyIn(
  field: string,
  value: unknown,
  phoneFields: ReadonlySet<string>,
  replacement: (written: string) => string,
): unknown {
  const phoneField = phoneFields.has(field) || namesAPhone(field);
  // A model writes a number as a JSON number now and then.
  const written =
    typeof value === 'number' ? String(value) : typeof value === 'string' ? value : undefined;
  if (phoneField && written !== undefined && isWholePhone(written)) {
    return isReservedPhone(written) ? value : replacement(written);
  }
  if (typeof value !== 'string') return value;
  const reached = value.replace(EMAIL_ADDRESS, (address: string, local: string, domain: string) =>
    isReservedEmailDomain(domain) ? address : `${local}@${reservedDomainFor(domain)}`,
  );
  return replaceInPlainDigits(reached, WRITTEN_PHONE, (number) =>
    isWrittenPhone(number) && !isReservedPhone(number) ? replacement(number) : undefined,
  );
}

/**
 * The domain with its top-level label replaced by the reserved `example`:
 * `acme.com` becomes `acme.example`, which keeps the name the model chose and
 * belongs to nobody.
 */
function reservedDomainFor(domain: string): string {
  return `${domain.split('.').slice(0, -1).join('.')}.example`;
}
