import { describe, it, expect } from 'vitest';
import { comparedAs, meets, plainStatementOf, withoutListed } from './plainStatements.js';

const KIM = '003000000000001AAA';
const LEE = '003000000000002AAA';

describe('plainStatementOf', () => {
  it('reads the fields, the object and each condition of a statement', () => {
    const asked = plainStatementOf(
      `SELECT Id, ContactId FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN ('${KIM}', '${LEE}')`,
    );
    expect(asked).toEqual({
      objectApiName: 'AccountContactRelation',
      fields: ['Id', 'ContactId'],
      conditions: [
        { field: 'IsDirect', oneOf: new Set(['true']) },
        { field: 'ContactId', oneOf: new Set([KIM.slice(0, 15), LEE.slice(0, 15)]) },
      ],
    });
  });

  it('reads a date and later, and a value held in quotes with one of its own', () => {
    const { conditions } =
      plainStatementOf(
        "SELECT Id FROM Task WHERE Subject = 'It\\'s in' AND CreatedDate >= 2026-01-02T03:04:05.000Z",
      ) ?? {};
    expect(conditions).toEqual([
      { field: 'Subject', oneOf: new Set(["It's in"]) },
      { field: 'CreatedDate', since: Date.parse('2026-01-02T03:04:05.000Z') },
    ]);
  });

  it.each([
    ['joined by OR', "SELECT Id FROM Task WHERE Subject = 'a' OR Subject = 'b'"],
    ['negated', `SELECT Id FROM Task WHERE WhoId NOT IN ('${KIM}')`],
    ['in an order', "SELECT Id FROM Task WHERE Subject = 'a' ORDER BY Id"],
    ['of a count', 'SELECT COUNT() FROM Task WHERE IsClosed = true'],
    ['of a related field', "SELECT Id, Who.Name FROM Task WHERE Subject = 'a'"],
    ['under no condition', 'SELECT Id FROM Task'],
  ])('leaves a statement %s unread', (_, soql) => {
    expect(plainStatementOf(soql)).toBeUndefined();
  });
});

describe('meets', () => {
  it('compares an id by either of its lengths, and a date by its instant', () => {
    const record = { WhoId: KIM, CreatedDate: '2026-01-02T04:04:05.000+0100', IsWhat: false };
    expect(meets(record, { field: 'WhoId', oneOf: new Set([KIM.slice(0, 15)]) })).toBe(true);
    expect(meets(record, { field: 'WhoId', oneOf: new Set([LEE.slice(0, 15)]) })).toBe(false);
    expect(meets(record, { field: 'IsWhat', oneOf: new Set(['false']) })).toBe(true);
    const at = Date.parse('2026-01-02T03:04:05.000Z');
    expect(meets(record, { field: 'CreatedDate', since: at })).toBe(true);
    expect(meets(record, { field: 'CreatedDate', since: at + 1 })).toBe(false);
  });

  it('holds an empty field for none of the values asked, but null', () => {
    expect(meets({}, { field: 'WhoId', oneOf: new Set([comparedAs(KIM)]) })).toBe(false);
    expect(meets({}, { field: 'WhoId', oneOf: new Set(['null']) })).toBe(true);
  });
});

describe('withoutListed', () => {
  const kim = (value: string): boolean => value === KIM;

  it('takes the values out of a list, and leaves the others', () => {
    expect(withoutListed(`SELECT Id FROM Contact WHERE Id IN ('${KIM}', '${LEE}')`, kim)).toBe(
      `SELECT Id FROM Contact WHERE Id IN ('${LEE}')`,
    );
  });

  it('says there is nothing to ask when one list is left with none', () => {
    expect(
      withoutListed(`SELECT Id FROM Task WHERE WhoId IN ('${KIM}') AND WhatId IN ('${LEE}')`, kim),
    ).toBeUndefined();
  });

  it('returns a statement with none of them as it is', () => {
    const soql = `SELECT Id FROM Contact WHERE Id IN ('${LEE}','${LEE}')`;
    expect(withoutListed(soql, kim)).toBe(soql);
  });
});
