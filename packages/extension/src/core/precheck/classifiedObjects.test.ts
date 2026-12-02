import { describe, expect, it } from 'vitest';

import { MAX_STATEMENT_URI_CHARS, uriLength } from '../common/wideRead.js';
import {
  CLASSIFIED_SEARCH_OBJECTS_PER_STATEMENT,
  classifiedFieldsStatement,
  readClassifiedObjects,
  writableObjectsOf,
} from './classifiedObjects.js';
import type { ToolingRead } from './fieldDefinitions.js';

/** The classified fields of the org: object, compliance groups, sensitivity level. */
const CLASSIFIED: Array<[string, string | null, string | null]> = [
  ['Contact', 'PII;GDPR', 'Restricted'],
  ['Patient__c', null, 'Confidential'],
  ['Note__c', null, 'Public'],
];

/** The org's Tooling reads: answers each statement with the classified fields of the objects it names. */
function org(refuse?: RegExp): ToolingRead & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql) => {
      asked.push(soql);
      if (refuse?.test(soql)) throw new Error('INVALID_FIELD: not filterable');
      const named = /IN \(([^)]*)\)/.exec(soql)?.[1] ?? '';
      const column = soql.endsWith('ComplianceGroup != null') ? 1 : 2;
      return {
        done: true,
        records: CLASSIFIED.filter(
          ([object, ...values]) => named.includes(`'${object}'`) && values[column - 1] !== null,
        ).map(([object, groups, level]) => ({
          EntityDefinition: { QualifiedApiName: object },
          QualifiedApiName: 'Field__c',
          ComplianceGroup: groups,
          SecurityClassification: level,
        })),
      };
    },
  };
}

describe('readClassifiedObjects', () => {
  it('finds the objects the org classifies a field of, by group or by a sensitive level, in two statements', async () => {
    const read = org();
    const search = await readClassifiedObjects(read, [
      'Account',
      'Contact',
      'Patient__c',
      'Note__c',
    ]);
    expect(search).toEqual({ objects: ['Contact', 'Patient__c'], requests: 2, refused: [] });
    expect(read.asked).toEqual([
      classifiedFieldsStatement(['Account', 'Contact', 'Patient__c', 'Note__c'], 'ComplianceGroup'),
      classifiedFieldsStatement(
        ['Account', 'Contact', 'Patient__c', 'Note__c'],
        'SecurityClassification',
      ),
    ]);
  });

  it('searches many objects in groups within the bound and the URI budget', async () => {
    const names = Array.from(
      { length: CLASSIFIED_SEARCH_OBJECTS_PER_STATEMENT + 5 },
      (_, i) => `Object${i}__c`,
    );
    const read = org();
    const search = await readClassifiedObjects(read, names);
    expect(search.requests).toBe(4);
    for (const soql of read.asked)
      expect(uriLength(soql)).toBeLessThanOrEqual(MAX_STATEMENT_URI_CHARS);
  });

  it('says a statement the org refuses, and keeps what the other found', async () => {
    const search = await readClassifiedObjects(org(/SecurityClassification != null$/), [
      'Contact',
      'Patient__c',
    ]);
    expect(search.objects).toEqual(['Contact']);
    expect(search.refused).toEqual(['INVALID_FIELD: not filterable']);
  });

  it('names no object with no disjunction and no unquoted name', () => {
    const soql = classifiedFieldsStatement(['Contact'], 'ComplianceGroup');
    expect(soql).toBe(
      'SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, ComplianceGroup, ' +
        'SecurityClassification FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName ' +
        "IN ('Contact') AND ComplianceGroup != null",
    );
    expect(soql).not.toMatch(/\bOR\b/);
    expect(() => classifiedFieldsStatement(["Contact' OR Name != '"], 'ComplianceGroup')).toThrow(
      /Invalid/,
    );
  });
});

describe('writableObjectsOf', () => {
  it('keeps the objects a person works with and a run may update', () => {
    expect(
      writableObjectsOf({
        sobjects: [
          { name: 'Contact', queryable: true, updateable: true, layoutable: true },
          { name: 'ContactHistory', queryable: true, updateable: false, layoutable: false },
          { name: 'ContactShare', queryable: true, updateable: true, layoutable: false },
          { name: 'Patient__c', queryable: true, updateable: true, layoutable: true },
        ],
      }),
    ).toEqual(['Contact', 'Patient__c']);
  });
});
