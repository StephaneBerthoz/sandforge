import { describe, expect, it } from 'vitest';

import { MAX_STATEMENT_URI_CHARS, uriLength } from '../common/wideRead.js';
import {
  NO_FIELD_LISTED,
  OBJECTS_PER_STATEMENT,
  fieldDefinitionsStatement,
  readFieldDefinitions,
  type ToolingPage,
  type ToolingRead,
} from './fieldDefinitions.js';

/** The objects a statement names, after `=` or in its `IN` list. */
function objectsNamed(soql: string): string[] {
  const list = /QualifiedApiName (?:= '(\w+)'|IN \(([^)]*)\))$/.exec(soql);
  if (!list) return [];
  if (list[1] !== undefined) return [list[1]];
  return (list[2] ?? '').split(',').map((name) => name.trim().replace(/^'|'$/g, ''));
}

/**
 * A Tooling reader that answers each statement from `pages`, by the objects it
 * names: a statement naming an object that refuses is refused whole, as the
 * org refuses a statement; the rows of several objects come back together,
 * each with its object, as the org answers one statement.
 */
function readerOf(
  pages: Record<string, ToolingPage | Error>,
  more?: ToolingPage,
): ToolingRead & {
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    query(soql: string) {
      asked.push(soql);
      const objects = objectsNamed(soql);
      const answers = objects.map((object) => pages[object]);
      const refusal = answers.find((answer) => answer instanceof Error);
      if (refusal instanceof Error) return Promise.reject(refusal);
      if (objects.length === 1) {
        const answer = answers[0];
        if (answer === undefined) return Promise.reject(new Error(`no page for ${objects[0]}`));
        return Promise.resolve(answer as ToolingPage);
      }
      const pagesOf = answers.filter((answer): answer is ToolingPage => answer !== undefined);
      return Promise.resolve({
        done: pagesOf.every((page) => page.done),
        ...(pagesOf.find((page) => !page.done)?.nextRecordsUrl
          ? { nextRecordsUrl: pagesOf.find((page) => !page.done)?.nextRecordsUrl }
          : {}),
        records: objects.flatMap((object) =>
          ((pages[object] as ToolingPage | undefined)?.records ?? []).map((row) => ({
            EntityDefinition: { QualifiedApiName: object },
            ...(row as Record<string, unknown>),
          })),
        ),
      });
    },
    ...(more === undefined ? {} : { more: () => Promise.resolve(more) }),
  };
}

describe('readFieldDefinitions', () => {
  it('reads compliance groups, sensitivity, usage and history tracking by field', async () => {
    const reader = readerOf({
      Contact: {
        done: true,
        records: [
          {
            QualifiedApiName: 'Email',
            ComplianceGroup: 'GDPR;PII',
            SecurityClassification: 'Restricted',
            BusinessStatus: 'Active',
            IsFieldHistoryTracked: true,
          },
          {
            QualifiedApiName: 'Department',
            ComplianceGroup: null,
            SecurityClassification: null,
            BusinessStatus: null,
            IsFieldHistoryTracked: false,
          },
        ],
      },
    });

    const { objects, requests } = await readFieldDefinitions(reader, ['Contact']);

    expect(requests).toBe(1);
    const contact = objects.get('Contact');
    expect(contact?.refused).toBeUndefined();
    expect(contact?.fields.get('email')).toEqual({
      name: 'Email',
      complianceGroups: ['GDPR', 'PII'],
      securityClassification: 'Restricted',
      businessStatus: 'Active',
      historyTracked: true,
    });
    expect(contact?.fields.get('department')).toEqual({
      name: 'Department',
      complianceGroups: [],
      historyTracked: false,
    });
  });

  it('keeps an object whose read the org refused, with its answer, and reads the others', async () => {
    const reader = readerOf({
      Lead: new Error('INSUFFICIENT_ACCESS: View Setup is required'),
      Contact: {
        done: true,
        records: [{ QualifiedApiName: 'Phone', IsFieldHistoryTracked: true }],
      },
    });

    const { objects, requests } = await readFieldDefinitions(reader, ['Lead', 'Contact']);

    // The two in one statement, refused whole; then each alone, so that
    // Lead's refusal does not take Contact with it.
    expect(requests).toBe(3);
    expect(objects.get('Lead')).toEqual({
      fields: new Map(),
      refused: 'INSUFFICIENT_ACCESS: View Setup is required',
    });
    expect(objects.get('Contact')?.fields.get('phone')?.historyTracked).toBe(true);
  });

  it('follows the pages of a long object when the caller can, and refuses it when not', async () => {
    const first: ToolingPage = {
      done: false,
      nextRecordsUrl: '/services/data/v62.0/tooling/query/01g-2000',
      records: [{ QualifiedApiName: 'A__c' }],
    };
    const second: ToolingPage = { done: true, records: [{ QualifiedApiName: 'B__c' }] };

    const followed = await readFieldDefinitions(readerOf({ Big__c: first }, second), ['Big__c']);
    expect([...(followed.objects.get('Big__c')?.fields.keys() ?? [])]).toEqual(['a__c', 'b__c']);
    expect(followed.requests).toBe(2);

    const stuck = await readFieldDefinitions(readerOf({ Big__c: first }), ['Big__c']);
    expect(stuck.objects.get('Big__c')?.refused).toBe(
      'FieldDefinition answered more than one page',
    );
  });

  it('asks each object once, however often it is named', async () => {
    const reader = readerOf({ Contact: { done: true, records: [] } });

    await readFieldDefinitions(reader, ['Contact', 'Contact']);

    expect(reader.asked).toHaveLength(1);
  });

  it('refuses an answer whose rows carry no field name rather than guess', async () => {
    const reader = readerOf({ Contact: { done: true, records: [{ ComplianceGroup: 'GDPR' }] } });

    const { objects } = await readFieldDefinitions(reader, ['Contact']);

    expect(objects.get('Contact')?.refused).toBe(
      'FieldDefinition answered a row with no field name',
    );
  });

  it('reads several objects in one statement, each row given to its object', async () => {
    const reader = readerOf({
      Contact: { done: true, records: [{ QualifiedApiName: 'Email', ComplianceGroup: 'GDPR' }] },
      Lead: { done: true, records: [{ QualifiedApiName: 'Phone' }] },
    });

    const { objects, requests } = await readFieldDefinitions(reader, ['Contact', 'Lead']);

    expect(requests).toBe(1);
    expect(reader.asked).toEqual([fieldDefinitionsStatement(['Contact', 'Lead'])]);
    expect(objects.get('Contact')?.fields.get('email')?.complianceGroups).toEqual(['GDPR']);
    expect([...(objects.get('Lead')?.fields.keys() ?? [])]).toEqual(['phone']);
  });

  it('takes an object the org answers without one field of it as not answered, alone or among others', async () => {
    const reader = readerOf({
      Contact: { done: true, records: [{ QualifiedApiName: 'Email' }] },
      Case: { done: true, records: [] },
    });

    const among = await readFieldDefinitions(reader, ['Contact', 'Case']);
    const alone = await readFieldDefinitions(reader, ['Case']);

    expect(among.objects.get('Contact')?.refused).toBeUndefined();
    expect(among.objects.get('Case')).toEqual({ fields: new Map(), refused: NO_FIELD_LISTED });
    expect(alone.objects.get('Case')).toEqual({ fields: new Map(), refused: NO_FIELD_LISTED });
    // No row of it is an answer: it is not asked again.
    expect(among.requests).toBe(1);
  });

  it('gives a row to its object whatever the case the org writes it in', async () => {
    const reader: ToolingRead = {
      query: async () => ({
        done: true,
        records: [
          { EntityDefinition: { QualifiedApiName: 'Contact' }, QualifiedApiName: 'Email' },
          { EntityDefinition: { QualifiedApiName: 'Lead' }, QualifiedApiName: 'Phone' },
        ],
      }),
    };
    const { objects } = await readFieldDefinitions(reader, ['contact', 'Lead']);
    expect(objects.get('contact')?.fields.has('email')).toBe(true);
    expect(objects.get('Lead')?.fields.has('phone')).toBe(true);
  });

  it('names at most OBJECTS_PER_STATEMENT objects a statement, and keeps each within the URI budget', async () => {
    const names = Array.from({ length: OBJECTS_PER_STATEMENT * 2 + 3 }, (_, i) => `Object${i}__c`);
    const reader = readerOf(Object.fromEntries(names.map((n) => [n, { done: true, records: [] }])));

    const { requests } = await readFieldDefinitions(reader, names);

    expect(requests).toBe(3);
    for (const soql of reader.asked) {
      expect(objectsNamed(soql).length).toBeLessThanOrEqual(OBJECTS_PER_STATEMENT);
      expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
    }
    const long = Array.from(
      { length: OBJECTS_PER_STATEMENT },
      (_, i) => `ns${i}__${'x'.repeat(70)}__c`,
    );
    const longReader = readerOf(
      Object.fromEntries(long.map((n) => [n, { done: true, records: [] }])),
    );
    await readFieldDefinitions(longReader, long);
    for (const soql of longReader.asked) {
      expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
    }
  });

  it('follows the pages of a statement of several objects', async () => {
    const first: ToolingPage = {
      done: false,
      nextRecordsUrl: '/services/data/v62.0/tooling/query/01g-2000',
      records: [{ EntityDefinition: { QualifiedApiName: 'Contact' }, QualifiedApiName: 'Email' }],
    };
    const second: ToolingPage = {
      done: true,
      records: [{ EntityDefinition: { QualifiedApiName: 'Lead' }, QualifiedApiName: 'Phone' }],
    };
    const reader: ToolingRead = { query: async () => first, more: async () => second };

    const { objects, requests } = await readFieldDefinitions(reader, ['Contact', 'Lead']);

    expect(requests).toBe(2);
    expect(objects.get('Lead')?.fields.has('phone')).toBe(true);
  });

  it('takes no row of a statement of several objects that does not say its object, and reads each alone', async () => {
    const reader = readerOf({
      Contact: { done: true, records: [{ QualifiedApiName: 'Email' }] },
      Lead: { done: true, records: [{ QualifiedApiName: 'Phone' }] },
    });
    const statements: string[] = [];
    const bare: ToolingRead = {
      query: async (soql) => {
        statements.push(soql);
        const page = await reader.query(soql);
        // The org's rows without their object: of one object, they are its own.
        return {
          ...page,
          records: page.records.map((row) =>
            Object.fromEntries(
              Object.entries(row as Record<string, unknown>).filter(
                ([key]) => key !== 'EntityDefinition',
              ),
            ),
          ),
        };
      },
    };

    const { objects, requests } = await readFieldDefinitions(bare, ['Contact', 'Lead']);

    expect(requests).toBe(3);
    expect(statements[0]).toBe(fieldDefinitionsStatement(['Contact', 'Lead']));
    expect(objects.get('Contact')?.fields.has('email')).toBe(true);
    expect(objects.get('Lead')?.refused).toBeUndefined();
  });

  it('asks the statement of several objects by EntityDefinition, with no disjunction', () => {
    const soql = fieldDefinitionsStatement(['Contact', 'Lead']);
    expect(soql).toBe(
      'SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, ComplianceGroup, ' +
        'SecurityClassification, BusinessStatus, IsFieldHistoryTracked FROM FieldDefinition ' +
        "WHERE EntityDefinition.QualifiedApiName IN ('Contact', 'Lead')",
    );
    expect(soql).not.toMatch(/\bOR\b/);
    expect(() => fieldDefinitionsStatement(["Contact' OR Name != '"])).toThrow(/Invalid/);
  });
});
