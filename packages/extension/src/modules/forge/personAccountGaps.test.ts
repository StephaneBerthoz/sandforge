import { describe, expect, it, vi } from 'vitest';
import type { ForgeGap } from '@sandforge/shared';
import { gapsHeldToPersonAccounts, personAccountSoql } from './personAccountGaps.js';

const PERSON = '001000000000001AAA';

const gap = (over: Partial<ForgeGap> = {}): ForgeGap => ({
  id: 'required_field_missing|Account|Birth_Date__pc||',
  kind: 'required_field_missing',
  severity: 'blocking',
  source: 'metadata',
  objectApiName: 'Account',
  field: 'Birth_Date__pc',
  rows: 0,
  detail: { type: 'date' },
  decisions: ['set_default', 'exclude_object'],
  ...over,
});

const WITH_PERSONS = [{ name: 'Name' }, { name: 'IsPersonAccount' }];
const TARGET = [{ name: 'Name' }, { name: 'LastName' }];

describe('gapsHeldToPersonAccounts', () => {
  it('leaves what looks alike, and asks the source nothing of it', async () => {
    const alike = [
      // Required of every account.
      gap({ field: 'Region__c' }),
      // A lookup filter refuses nothing by the field being empty.
      gap({ kind: 'lookup_filter', severity: 'warning' }),
      // A packaged field whose name merely ends alike.
      gap({ field: 'Region_pc__c' }),
      gap({ field: 'PersonGrade__c' }),
      // The suffix of a person account's field, on another object.
      gap({ objectApiName: 'Case' }),
    ];
    const ask = vi.fn(async () => true);

    expect(
      await gapsHeldToPersonAccounts(alike, {
        source: WITH_PERSONS,
        target: TARGET,
        scope: {},
        ask,
      }),
    ).toEqual(alike);
    expect(ask).not.toHaveBeenCalled();
  });

  it('keeps the order and the rest of each gap', async () => {
    const said = await gapsHeldToPersonAccounts([gap(), gap({ field: 'Region__c' })], {
      source: WITH_PERSONS,
      target: TARGET,
      scope: {},
      ask: async () => true,
    });

    expect(said).toEqual([
      gap({ detail: { type: 'date', personAccountsOnly: true } }),
      gap({ field: 'Region__c' }),
    ]);
  });

  it('only warns a run that stops at a number of rows, or takes those of a query', async () => {
    for (const scope of [
      { maxRecordsPerObject: 10 },
      { inputMode: 'soql', queryScope: 'records', soqlQuery: 'SELECT Id FROM Account' },
    ] as const) {
      const [said] = await gapsHeldToPersonAccounts([gap()], {
        source: WITH_PERSONS,
        target: TARGET,
        scope,
        ask: async () => true,
      });
      expect(said?.severity).toBe('warning');
    }
  });

  it('asks of the account cloned alone, by an id a query may hold', async () => {
    const asked: string[] = [];
    const ask = async (soql: string): Promise<boolean> => {
      asked.push(soql);
      return true;
    };
    for (const recordId of [PERSON, '003000000000001AAA', "001' OR Name != '"]) {
      await gapsHeldToPersonAccounts([gap()], {
        source: WITH_PERSONS,
        target: TARGET,
        scope: { inputMode: 'record', recordId },
        ask,
      });
    }

    expect(asked).toEqual([
      personAccountSoql(PERSON),
      personAccountSoql(undefined),
      personAccountSoql(undefined),
    ]);
    expect(personAccountSoql(PERSON)).toBe(
      `SELECT Id FROM Account WHERE IsPersonAccount = true AND Id = '${PERSON}' LIMIT 1`,
    );
  });

  it("only warns of a company's name a clone of a person account leaves out, and holds a clone of a company to it", async () => {
    const name = gap({ field: 'Name' });
    const said = async (holds: boolean, recordId = PERSON, target = TARGET) => {
      const [first] = await gapsHeldToPersonAccounts([name], {
        source: WITH_PERSONS,
        target,
        scope: { inputMode: 'record', recordId },
        ask: async () => holds,
      });
      return first?.severity;
    };

    expect(await said(true)).toBe('warning');
    expect(await said(false)).toBe('blocking');
    // A clone of another object writes the accounts it reaches, of either kind.
    expect(await said(true, '003000000000001AAA')).toBe('blocking');
    // A target without person accounts takes each as a business account.
    expect(await said(true, PERSON, [{ name: 'Name' }])).toBe('blocking');
  });
});
