import { describe, it, expect, vi } from 'vitest';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../../core/common/wideRead.js';
import { parseSoql, selectFrom, type SoqlRow } from '../../../test/memorySoql.js';
import type { FieldOfARefusal } from './refusalReads.js';
import { ValuesHeld, type ValueAsked } from './valuesHeld.js';

/** The values an org that holds `rows` answers of, and the statements it was asked. */
function org(
  rows: readonly SoqlRow[],
  {
    fields,
    refuses,
  }: { fields?: readonly FieldOfARefusal[]; refuses?: (soql: string) => string | undefined } = {},
) {
  const asked: string[] = [];
  const records = vi.fn(async (soql: string) => {
    asked.push(soql);
    const refused = refuses?.(soql);
    if (refused) throw new Error(refused);
    return selectFrom(rows, parseSoql(soql));
  });
  const described = fields && new Map(fields.map((field) => [field.name.toLowerCase(), field]));
  return { asked, held: new ValuesHeld(records, async () => described) };
}

const email = (value: string): ValueAsked => ({ field: 'Email', value });
const JANE = { Id: '003000000000009AAA', Email: 'jane@acme.com', Phone: '+33639981234' };

describe('ValuesHeld', () => {
  it('asks for every value of an object in one statement, and tells the record that holds each', async () => {
    const { asked, held } = org([JANE]);
    const phone: ValueAsked = { field: 'Phone', value: '+33639981234' };
    await held.ask('Contact', [email('jane@acme.com'), email('joe@acme.com'), phone, phone]);

    expect(asked).toEqual([
      "SELECT Id, Email, Phone FROM Contact WHERE Email IN ('jane@acme.com', 'joe@acme.com') OR " +
        "Phone IN ('+33639981234')",
    ]);
    expect(held.of('Contact', email('jane@acme.com'))).toEqual({ field: 'Email', id: JANE.Id });
    expect(held.of('Contact', phone)).toEqual({ field: 'Phone', id: JANE.Id });
    expect(held.of('Contact', email('joe@acme.com'))).toBeUndefined();
    // Of a value it was never asked, it knows nothing.
    expect(held.of('Contact', email('ann@acme.com'))).toBe('unread');
    expect(held.of('Lead', email('jane@acme.com'))).toBe('unread');
  });

  it('tells the record whatever the case it holds the value or its columns in, as the target compares them', async () => {
    const held = new ValuesHeld(
      async () => [{ id: JANE.Id, email: 'Jane@Acme.com' }],
      async () => undefined,
    );
    await held.ask('Contact', [email('jane@ACME.com')]);

    expect(held.of('contact', email('JANE@acme.com'))).toEqual({ field: 'Email', id: JANE.Id });
  });

  it('asks again at each call, for the run writes between two', async () => {
    const rows: SoqlRow[] = [];
    const { asked, held } = org(rows);
    await held.ask('Contact', [email('jane@acme.com')]);
    expect(held.of('Contact', email('jane@acme.com'))).toBeUndefined();
    rows.push(JANE);
    await held.ask('Contact', [email('jane@acme.com')]);

    expect(held.of('Contact', email('jane@acme.com'))).toMatchObject({ id: JANE.Id });
    expect(asked).toHaveLength(2);
    await held.ask('Contact', []);
    expect(asked).toHaveLength(2);
  });

  it('writes a value as the statement reads it, its quotes and line ends escaped', async () => {
    const value = "o'neil@acme.com\njoe@acme.com";
    const { asked, held } = org([]);
    await held.ask('Contact', [email(value)]);

    expect(asked[0]).toContain("Email IN ('o\\'neil@acme.com\\njoe@acme.com')");
  });

  it('asks in as many statements as the values take, none longer than the target reads', async () => {
    const values = Array.from({ length: 900 }, (_, i) => email(`o'neil.${i}@acme.example.com`));
    const { asked, held } = org([{ Id: JANE.Id, Email: "o'neil.899@acme.example.com" }]);
    await held.ask('Contact', values);

    expect(asked.length).toBeGreaterThan(1);
    for (const soql of asked) {
      expect(uriLength(soql) + 2 * (soql.match(/'/g)?.length ?? 0)).toBeLessThanOrEqual(
        MAX_STATEMENT_URI_CHARS,
      );
    }
    expect(held.of('Contact', values[899])).toMatchObject({ id: JANE.Id });
    expect(held.of('Contact', values[0])).toBeUndefined();
  });

  it('takes a field no query filters on to hold nothing, described so or refused so', async () => {
    const values = [{ field: 'Body__c', value: 'jane@acme.com' }, email('jane@acme.com')];
    const described = org([JANE], { fields: [{ name: 'body__c', filterable: false }] });
    await described.held.ask('Contact', values);
    expect(described.asked).toHaveLength(1);

    const refused = org([JANE], {
      refuses: (soql) =>
        /WHERE.*Body__c/.test(soql)
          ? "field 'Body__c' can not be filtered in a query call"
          : undefined,
    });
    await refused.held.ask('Contact', values);

    for (const { held } of [described, refused]) {
      expect(held.of('Contact', values[0])).toBeUndefined();
      expect(held.of('Contact', values[1])).toMatchObject({ field: 'Email', id: JANE.Id });
    }
  });

  it('leaves unread what the target would not answer, and never throws', async () => {
    const { held } = org([JANE], { refuses: () => 'REQUEST_LIMIT_EXCEEDED' });
    await held.ask('Contact', [email('jane@acme.com')]);
    await held.ask('Not an object', [email('jane@acme.com')]);
    expect(held.of('Contact', email('jane@acme.com'))).toBe('unread');
    expect(held.of('Not an object', email('jane@acme.com'))).toBe('unread');

    const blind = new ValuesHeld(undefined, async () => undefined);
    await blind.ask('Contact', [email('jane@acme.com')]);
    expect(blind.of('Contact', email('jane@acme.com'))).toBe('unread');
  });

  it('leaves out the record the row itself writes over, by its id or by what it is matched on', async () => {
    const { held } = org([{ ...JANE, Key__c: 'K-1' }]);
    const byId = { ...email('jane@acme.com'), own: { field: 'Id', value: JANE.Id.slice(0, 15) } };
    const byKey = { ...email('jane@acme.com'), own: { field: 'Key__c', value: 'k-1' } };
    const other = { ...email('jane@acme.com'), own: { field: 'Key__c', value: 'K-2' } };
    await held.ask('Contact', [byId, byKey, other]);

    expect(held.of('Contact', byId)).toBeUndefined();
    expect(held.of('Contact', byKey)).toBeUndefined();
    expect(held.of('Contact', other)).toMatchObject({ id: JANE.Id });
  });
});
