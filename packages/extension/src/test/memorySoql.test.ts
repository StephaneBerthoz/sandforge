import { describe, it, expect } from 'vitest';
import { parseSoql, refuseBareIntegers, selectFrom, type SoqlRow } from './memorySoql';

const A1 = '001000000000001AAA';
const A2 = '001000000000002AAA';
const A3 = '001000000000003AAA';

const ROWS: SoqlRow[] = [
  { Id: A1, Name: 'Acme', Rating: 3, SystemModstamp: '2026-10-20T18:59:03.000Z', IsDeleted: false },
  {
    Id: A2,
    Name: 'Globex',
    Rating: null,
    SystemModstamp: '2026-10-20T18:59:04.000Z',
    IsDeleted: true,
  },
  { Id: A3, Name: null, Rating: 1, SystemModstamp: '2026-10-20T18:59:05.000Z', IsDeleted: false },
];

const ids = (soql: string): unknown[] => selectFrom(ROWS, parseSoql(soql)).map((row) => row.Id);

describe('parseSoql and selectFrom', () => {
  it('reads the columns, a WHERE clause under AND, OR and parentheses, the order and the limit', () => {
    const statement = parseSoql(
      "SELECT Id, Name FROM Account WHERE (Name = 'Acme' OR Rating = 1) AND IsDeleted = false " +
        'ORDER BY Rating DESC LIMIT 5',
    );

    expect(statement).toMatchObject({
      object: 'Account',
      columns: ['Id', 'Name'],
      orderBy: [{ field: 'Rating', descending: true }],
      limit: 5,
    });
    expect(selectFrom(ROWS, statement).map((row) => row.Id)).toEqual([A1, A3]);
    expect(ids('SELECT Id FROM Account LIMIT 2')).toEqual([A1, A2]);
  });

  it('reads a column of the record a lookup names', () => {
    expect(parseSoql('SELECT Id, Owner.Name FROM Account').columns).toEqual(['Id', 'Owner.Name']);
  });

  it('reads COUNT() as a statement of no columns', () => {
    expect(parseSoql('SELECT COUNT() FROM Account WHERE IsDeleted = true').columns).toBeNull();
    expect(ids('SELECT COUNT() FROM Account WHERE IsDeleted = true')).toEqual([A2]);
  });

  it('compares an id by its first fifteen characters, given either length', () => {
    expect(ids(`SELECT Id FROM Account WHERE Id IN ('${A1.slice(0, 15)}', '${A3}')`)).toEqual([
      A1,
      A3,
    ]);
    expect(ids(`SELECT Id FROM Account WHERE Id = '${A2.slice(0, 15)}'`)).toEqual([A2]);
    expect(ids(`SELECT Id FROM Account WHERE Id NOT IN ('${A2.slice(0, 15)}')`)).toEqual([A1, A3]);
  });

  it('drops the milliseconds of a date-time literal and honours its offset, so < and >= split the rows exactly', () => {
    // Half a second past 18:59:04 counts as 18:59:04 itself: the row stamped
    // then is at or after it, not before.
    expect(ids('SELECT Id FROM Account WHERE SystemModstamp < 2026-10-20T18:59:04.500Z')).toEqual([
      A1,
    ]);
    expect(ids('SELECT Id FROM Account WHERE SystemModstamp >= 2026-10-20T18:59:04.500Z')).toEqual([
      A2,
      A3,
    ]);
    expect(ids('SELECT Id FROM Account WHERE SystemModstamp < 2026-10-20T20:59:04+02:00')).toEqual([
      A1,
    ]);
    expect(ids('SELECT Id FROM Account WHERE SystemModstamp <= 2026-10-20T18:59:03.999Z')).toEqual([
      A1,
    ]);
  });

  it('reads YESTERDAY as the start of the day before', () => {
    const now = new Date().toISOString();
    const rows = [
      { Id: A1, SystemModstamp: now },
      { Id: A2, SystemModstamp: '2026-10-20T18:59:04.000Z' },
    ];
    const since = parseSoql('SELECT Id FROM Account WHERE SystemModstamp >= YESTERDAY');

    expect(selectFrom(rows, since)).toEqual([rows[0]]);
  });

  it('keeps empty values under != and leaves them out of < and >', () => {
    expect(ids("SELECT Id FROM Account WHERE Name != 'Acme'")).toEqual([A2, A3]);
    expect(ids('SELECT Id FROM Account WHERE Rating > 0')).toEqual([A1, A3]);
    expect(ids('SELECT Id FROM Account WHERE Rating = null')).toEqual([A2]);
    expect(ids('SELECT Id FROM Account WHERE Name <> null')).toEqual([A1, A2]);
  });

  it('finds under INCLUDES the rows that hold one of the values among theirs', () => {
    const rows = [
      { Id: 'a', Tags__c: 'Red;Blue' },
      { Id: 'b', Tags__c: 'Blue' },
      { Id: 'c', Tags__c: 'Blueish' },
      { Id: 'd', Tags__c: null },
    ];
    const statement = parseSoql("SELECT Id FROM Account WHERE Tags__c INCLUDES ('Blue', 'Pink')");

    expect(selectFrom(rows, statement).map(({ Id }) => Id)).toEqual(['a', 'b']);
  });

  it('orders empty values first going up and last going down, dates as instants', () => {
    expect(ids('SELECT Id FROM Account ORDER BY Rating')).toEqual([A2, A3, A1]);
    expect(ids('SELECT Id FROM Account ORDER BY Rating DESC')).toEqual([A1, A3, A2]);
    const dated: SoqlRow[] = [
      { Id: A1, At: '2026-10-20T18:59:05.000+02:00' },
      { Id: A2, At: '2026-10-20T17:59:04.000Z' },
    ];
    expect(
      selectFrom(dated, parseSoql('SELECT Id FROM Account ORDER BY At DESC LIMIT 1'))[0].Id,
    ).toBe(A2);
  });

  it('refuses a statement it cannot read rather than select nothing', () => {
    for (const soql of [
      "SELECT Id FROM Account WHERE Name LIKE 'A%'",
      'SELECT Parent.Parent.Parent.Parent.Parent.Parent.Name FROM Account',
      "SELECT Id FROM Account WHERE Owner.Name = 'Acme'",
      'SELECT Id FROM Account ORDER BY Owner.Name',
      'SELECT Id FROM Account GROUP BY Name',
      "SELECT Id FROM Account WHERE (Name = 'Acme'",
      'SELECT Id FROM Account WHERE IsDeleted > true',
      'SELECT Id FROM Account WHERE Name < null',
      'SELECT Id FROM Account LIMIT many',
    ]) {
      expect(() => parseSoql(soql), soql).toThrow();
    }
  });

  it('refuses a date alone compared to a date-time field, in the code and words a scratch org refused it with', () => {
    for (const field of ['CreatedDate', 'LastModifiedDate', 'SystemModstamp']) {
      const soql = `SELECT COUNT() FROM Account WHERE ${field} >= 2026-11-13`;
      expect(() => parseSoql(soql), soql).toThrow(
        expect.objectContaining({
          errorCode: 'INVALID_FIELD',
          message:
            `value of filter criterion for field '${field}' must be of type dateTime and ` +
            'should not be enclosed in quotes',
        }),
      );
    }
    // The same day as an instant is read, as is a date compared to a field of dates.
    expect(ids('SELECT Id FROM Account WHERE SystemModstamp >= 2026-10-20T18:59:04Z')).toEqual([
      A2,
      A3,
    ]);
    expect(() => parseSoql('SELECT Id FROM Task WHERE ActivityDate >= 2026-11-13')).not.toThrow();
  });

  it('refuses an integer past 2,147,483,647 written bare, in the code and words of a scratch org', () => {
    const list = '(900000000001, 900000000002, 900000000003)';
    const soql = `SELECT Legacy_Num__c FROM Account WHERE Legacy_Num__c IN ${list}`;

    expect(() => parseSoql(soql)).toThrow(
      expect.objectContaining({
        errorCode: 'MALFORMED_QUERY',
        message: expect.stringMatching(
          /^\n.*900000000001, .*\n {36}\^\nERROR at Row:1:Column:59\nFor input string: "900000000001"$/,
        ),
      }),
    );
    expect(() => refuseBareIntegers('SELECT Id FROM Account WHERE N__c = -2147483648')).toThrow(
      'For input string: "-2147483648"',
    );
  });

  it('reads such a number written with a point or an exponent, a smaller one bare, and digits in a text', () => {
    const rows: SoqlRow[] = [{ Id: A1, N__c: 900000000001 }];
    for (const literal of ['900000000001.0', '9.00000000001E11']) {
      const soql = `SELECT Id FROM Account WHERE N__c = ${literal}`;
      expect(selectFrom(rows, parseSoql(soql)), literal).toHaveLength(1);
    }
    for (const literal of ['2147483647', "'900000000001'", '2026-10-20T18:59:04.500Z']) {
      expect(() => refuseBareIntegers(`SELECT Id FROM X WHERE N__c > ${literal}`)).not.toThrow();
    }
  });
});
