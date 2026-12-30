import { describe, expect, it } from 'vitest';
import {
  filterInWords,
  refusalWithoutFilterValues,
  valuesToType,
  withoutFilterValues,
} from './filterWords.js';

describe('filterInWords', () => {
  it.each([
    ["LastName = 'Quorvath'", "LastName = '…'"],
    ["LastName = 'O\\'Quorvath' AND Email != null", "LastName = '…' AND Email != null"],
    [
      "LastName LIKE 'Quor%' OR Account.Owner.Name = 'Roe'",
      "LastName LIKE '…' OR Account.Owner.Name = '…'",
    ],
    ['Birthdate = 1980-02-03', 'Birthdate = …'],
    [
      "Age__c > 43 AND Amount > USD5000 AND City__c = 'Lyon'",
      "Age__c > … AND Amount > … AND City__c = '…'",
    ],
    ["NOT (Name = 'x') AND NOT Phone LIKE '%123%'", "NOT (Name = '…') AND NOT Phone LIKE '…'"],
    ["LastName='Quorvath'AND FirstName='Ilse'", "LastName='…'AND FirstName='…'"],
    ["LastName = 'Élise 李'", "LastName = '…'"],
  ])('hides each value %s compares with', (filter, said) => {
    expect(filterInWords(filter)).toBe(said);
  });

  it('says the values of a list once, whose number would tell how many people it names', () => {
    expect(
      filterInWords("Name IN ('Jane Quorvath', 'Ilse Roe') AND Skills__c INCLUDES ('a;b','c')"),
    ).toBe("Name IN ('…') AND Skills__c INCLUDES ('…')");
  });

  it('hides the values of a semi-join and of a function too', () => {
    expect(
      filterInWords(
        "Id IN (SELECT ContactId FROM CampaignMember WHERE Status = 'Sent') AND Email = 'a@b.example'",
      ),
    ).toBe("Id IN (SELECT ContactId FROM CampaignMember WHERE Status = '…') AND Email = '…'");
    expect(filterInWords("DISTANCE(Home__c, GEOLOCATION(48.85, 2.35), 'km') < 20")).toBe(
      "DISTANCE(Home__c, GEOLOCATION(…), '…') < …",
    );
  });

  it('keeps the functions a condition calls, and what it calls them on', () => {
    for (const [filter, said] of [
      ['CALENDAR_YEAR(Birthdate) = 1980', 'CALENDAR_YEAR(Birthdate) = …'],
      ['DAY_ONLY(convertTimezone(CreatedDate)) = TODAY', undefined],
      ["NOT(toLabel (Status) = 'Open')", "NOT(toLabel (Status) = '…')"],
      ['SELECT COUNT(Id), Name FROM Contact GROUP BY ROLLUP(Name) HAVING COUNT(Id) > 1', undefined],
    ] as const) {
      expect(filterInWords(filter)).toBe(said ?? filter.replace('> 1', '> …'));
    }
  });

  it('keeps what names no one: null, true and false, a date word, a limit, a date of the platform', () => {
    for (const filter of [
      'Email != null AND IsPersonAccount = true',
      'LastModifiedDate = LAST_N_DAYS:30 AND CreatedDate >= 2025-01-01T00:00:00Z',
      'Id != null LIMIT 1',
    ]) {
      expect(filterInWords(filter)).toBe(filter);
    }
  });

  it('keeps each date word of the language, and no other word that begins as one', () => {
    const units = ['WEEK', 'MONTH', 'QUARTER', 'YEAR', 'FISCAL_QUARTER', 'FISCAL_YEAR'];
    const words = [
      ...['YESTERDAY', 'TODAY', 'tomorrow', 'LAST_90_DAYS', 'NEXT_90_DAYS'],
      ...units.flatMap((unit) => [`LAST_${unit}`, `THIS_${unit}`, `next_${unit.toLowerCase()}`]),
      ...['DAY', ...units].flatMap((unit) => [
        ...[`LAST_N_${unit}S:3`, `NEXT_N_${unit}S:12`, `N_${unit}S_AGO:365`],
      ]),
    ];
    for (const word of words) {
      expect(filterInWords(`CloseDate >= ${word}`)).toBe(`CloseDate >= ${word}`);
    }
    for (const word of ['LAST_QUORVATH', 'NEXT_DAY', 'LAST_N_DAYS', 'N_QUORVATHS_AGO:3']) {
      expect(filterInWords(`CloseDate >= ${word}`)).toBe('CloseDate >= …');
    }
  });

  it('keeps the fields, the order and the bound of a whole query', () => {
    expect(
      filterInWords(
        "SELECT Id, Name FROM Contact WHERE LastName = 'Quorvath' ORDER BY CreatedDate DESC, Id LIMIT 50",
      ),
    ).toBe(
      "SELECT Id, Name FROM Contact WHERE LastName = '…' ORDER BY CreatedDate DESC, Id LIMIT 50",
    );
  });

  it('keeps the bound that follows a value, whatever its digits', () => {
    const bounded = (value: string): string[] =>
      [' LIMIT 5', ' LIMIT 20', ' LIMIT 2000 OFFSET 100', '\nlimit\t45 FOR VIEW'].map(
        (bound) => `LastName = '${value}'${bound}`,
      );
    expect(bounded('Quorvath').map(filterInWords)).toEqual(bounded('…'));
    expect(filterInWords('Age__c > 40 LIMIT 20')).toBe('Age__c > … LIMIT 20');
    expect(filterInWords("LastName IN ('Quorvath', 'Doe') LIMIT 20")).toBe(
      "LastName IN ('…') LIMIT 20",
    );
  });

  it.each([
    ['LastName = Quorvath AND FirstName = Ilse', 'LastName = … AND FirstName = …'],
    ['Company = Smith and Sons', 'Company = …'],
    ["LastName = 'O'Quorvath'", "LastName = '…'"],
    ["LastName = 'Quorvath", "LastName = '…"],
    ['LastName = "Quorvath"', 'LastName = "…"'],
    ['LastName = ‘Quorvath’', 'LastName = ‘…’'],
    ['Jane Quorvath', '…'],
    ['LastName = Quorvath (Ilse) AND Age__c > 40', 'LastName = … AND Age__c > …'],
    ["LastName = 'Quorvath' (née Roe, from Lyon) LIMIT 5", "LastName = '…' LIMIT 5"],
    ['LastName = Quorvath (Ilse', 'LastName = …'],
    ['LastName LIKE (Quorvath)', 'LastName LIKE …'],
    ['Quorvath (Ilse)', '…'],
    ['Quorvath!', '…!'],
    ['LastName = Quorvath from Lyon AND Age__c > 40', 'LastName = … AND Age__c > …'],
    ['LastName = Last_Quorvath', 'LastName = …'],
    ['LastName = This_Is_Quorvath:12', 'LastName = …'],
    ["LastName = 'O'Quorvath'\nAND Email != null", "LastName = '…'\nAND Email != null"],
  ])('hides the name in %s, which no org takes for a filter', (filter, said) => {
    expect(filterInWords(filter)).toBe(said);
  });
});

describe('withoutFilterValues', () => {
  it('hides the values of the query an org quotes over a caret, which goes on pointing at its word', () => {
    expect(
      withoutFilterValues(
        "INVALID_FIELD: \nContact WHERE LastName = 'Quorvath' AND Nme = 'x'\n" +
          `${' '.repeat(40)}^\nERROR at Row:1:Column:60\nNo such column 'Nme' on entity 'Contact'.`,
      ),
    ).toBe(
      "INVALID_FIELD: \nContact WHERE LastName = '…' AND Nme = '…'\n" +
        `${' '.repeat(33)}^\nERROR at Row:1:Column:60\nNo such column 'Nme' on entity 'Contact'.`,
    );
  });

  it('hides them where the message was put on one line, and where the words of a run come before it', () => {
    expect(
      withoutFilterValues(
        "INVALID_FIELD: FROM Contact WHERE Email = 'ilse@quorvath.example' ^ ERROR at Row:1:Column:30",
      ),
    ).toBe("INVALID_FIELD: FROM Contact WHERE Email = '…' ^ ERROR at Row:1:Column:30");
    expect(
      withoutFilterValues(
        "Skipped: reading the Account records failed (INVALID_FIELD: \nWHERE LastName = 'Quorvath'\n" +
          "      ^\nERROR at Row:1:Column:3\nNo such column 'LastName' on entity 'Account'.)",
      ),
    ).toBe(
      "Skipped: reading the Account records failed (INVALID_FIELD: \nWHERE LastName = '…'\n" +
        "      ^\nERROR at Row:1:Column:3\nNo such column 'LastName' on entity 'Account'.)",
    );
  });

  it('hides a value the part of the query quoted begins inside of', () => {
    expect(
      withoutFilterValues(
        "MALFORMED_QUERY: \norvath' AND Foo = 3 LIMIT 5\n            ^\nERROR at Row:1:Column:60\nunexpected token: 'Foo'",
      ),
    ).toBe(
      "MALFORMED_QUERY: …' AND Foo = … LIMIT 5\n       ^\nERROR at Row:1:Column:60\nunexpected token: 'Foo'",
    );
  });

  it('hides a value a refusal quotes alone, and keeps a word of the language', () => {
    expect(
      withoutFilterValues(
        "INVALID_QUERY_FILTER_OPERATOR: \nFROM Contact WHERE AccountId = 'Quorvath'\n" +
          `${' '.repeat(19)}^\nERROR at Row:1:Column:41\ninvalid ID field: Quorvath`,
      ),
    ).toBe(
      "INVALID_QUERY_FILTER_OPERATOR: \nFROM Contact WHERE AccountId = '…'\n" +
        `${' '.repeat(19)}^\nERROR at Row:1:Column:41\ninvalid ID field: …`,
    );
    expect(withoutFilterValues('For input string: "900000000001"')).toBe('For input string: "…"');
    expect(withoutFilterValues('MALFORMED_QUERY: unexpected token: Quorvath')).toBe(
      'MALFORMED_QUERY: unexpected token: …',
    );
    for (const said of [
      'MALFORMED_QUERY: unexpected token: <EOF>',
      "MALFORMED_QUERY: unexpected token: 'LIMIT'",
    ]) {
      expect(withoutFilterValues(said)).toBe(said);
    }
  });

  it('keeps the caret on its own line, under its word, past a quote the filter leaves open', () => {
    expect(
      withoutFilterValues(
        "MALFORMED_QUERY: \nContact WHERE LastName = 'O'Quorvath'\n" +
          `${' '.repeat(27)}^\nERROR at Row:1:Column:44\nunexpected token: 'Quorvath'`,
      ),
    ).toBe(
      "MALFORMED_QUERY: \nContact WHERE LastName = '…'\n" +
        `${' '.repeat(25)}^\nERROR at Row:1:Column:44\nunexpected token: '…'`,
    );
    for (const open of ['"', '’']) {
      expect(
        withoutFilterValues(
          `MALFORMED_QUERY: \nWHERE Foo = 3 AND LastName = ${open}Quorvath\n` +
            '      ^\nERROR at Row:1:Column:7\nNo such column',
        ),
      ).toBe(
        `MALFORMED_QUERY: \nWHERE Foo = … AND LastName = ${open}…\n` +
          '      ^\nERROR at Row:1:Column:7\nNo such column',
      );
    }
  });

  it.each([
    ["unexpected token: 'Jane Quorvath'", "unexpected token: '…'"],
    ["unexpected token: 'O'Quorvath'", "unexpected token: '…'"],
    ["unexpected token: 'Jane; Quorvath) (x)'", "unexpected token: '…'"],
    ["unexpected token: 'Jane Quorvath", "unexpected token: '…"],
    [
      "(unexpected token: 'Jane Quorvath'), so it wasn't read",
      "(unexpected token: '…'), so it wasn't read",
    ],
    ['unexpected token: "Jane Quorvath"', 'unexpected token: "…"'],
    ["unexpected token: '''", "unexpected token: '''"],
  ])('hides all that stands between the quotes of a token not expected: %s', (message, said) => {
    expect(withoutFilterValues(`MALFORMED_QUERY: ${message}`)).toBe(`MALFORMED_QUERY: ${said}`);
  });

  it('leaves the names of the object and the field in the refusal when a value is the same word', () => {
    const refused = (value: string): string =>
      `INVALID_FIELD: \nFROM Contact WHERE Nme = '${value}'\n${' '.repeat(19)}^\n` +
      "ERROR at Row:1:Column:34\nNo such column 'Nme' on entity 'Contact'.";
    for (const value of ['Contact', 'Nme']) {
      expect(withoutFilterValues(refused(value))).toBe(refused('…'));
    }
    // Quoted by itself anywhere else, the same word is the value.
    expect(
      withoutFilterValues(
        "INVALID_FIELD: \nFROM Contact WHERE Id = 'Contact'\n^\n" +
          "ERROR at Row:1:Column:34\n'Contact' is no Id of the entity 'Contact'",
      ),
    ).toContain("\n'…' is no Id");
  });

  it('hides the query in the address a request that did not reach the org is named by', () => {
    expect(
      withoutFilterValues(
        'request to https://acme.example/services/data/v66.0/query?q=SELECT%20Id%20FROM%20Contact' +
          '%20WHERE%20LastName%20%3D%20%27Quorvath%27 failed, reason: socket hang up',
      ),
    ).toBe(
      'request to https://acme.example/services/data/v66.0/query?q=… failed, reason: socket hang up',
    );
  });

  it('leaves any other message as it is', () => {
    for (const said of [
      'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record: 001000000000001AAA',
      "INVALID_TYPE: sObject type 'Region__c' is not supported.",
      "The org's own words: it won't take this, nor 'that'.",
    ]) {
      expect(withoutFilterValues(said)).toBe(said);
    }
  });

  it('reads a long message in no more than a moment', () => {
    const long = `INVALID_FIELD: ${"Name = 'Quorvath' AND ".repeat(5_000)}\n^\nERROR at Row:1:Column:9`;
    expect(withoutFilterValues(long)).not.toContain('Quorvath');
  });
});

describe('valuesToType', () => {
  it('says a line to type lacks its values, and nothing of a filter that compares with none', () => {
    expect(valuesToType("LastName = 'Quorvath'")).toBe(', with its own values in the place of …');
    expect(valuesToType('Email != null AND CreatedDate = LAST_N_DAYS:30')).toBe('');
    expect(valuesToType('')).toBe('');
  });
});

describe('refusalWithoutFilterValues', () => {
  const REFUSED =
    "\nSELECT Id FROM Contact WHERE LastNme = 'Quorvath'\n" +
    `${' '.repeat(29)}^\nERROR at Row:1:Column:30\nNo such column 'LastNme' on entity 'Contact'.`;

  it('hides the values of the query each error of the answer quotes, its code and its fields kept', () => {
    const body = JSON.stringify([{ message: REFUSED, errorCode: 'INVALID_FIELD', fields: ['x'] }]);

    const said = refusalWithoutFilterValues(body);

    expect(said).not.toContain('Quorvath');
    expect(JSON.parse(said)).toEqual([
      {
        message: REFUSED.replace('Quorvath', '…'),
        errorCode: 'INVALID_FIELD',
        fields: ['x'],
      },
    ]);
  });

  it('leaves any other body as the org wrote it, to the byte', () => {
    for (const body of [
      '[ { "message" : "Required fields are missing: [LastName]", "errorCode" : "REQUIRED" } ]',
      '<error>For input string: "x"</error>',
      '',
    ]) {
      expect(refusalWithoutFilterValues(body)).toBe(body);
    }
  });
});
