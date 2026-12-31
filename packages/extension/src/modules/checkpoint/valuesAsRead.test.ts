import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { newPrintKey } from '../../core/common/rowPrints.js';
import { keyToPrintUnder, MACHINE_KEY_FILE } from '../forge/machinePrintKey.js';
import { changedByThePlatform, printBefore1960, printOf, ValuesAsRead } from './valuesAsRead.js';

const ID = '001000000000001AAA';

/** What the machine's prints are made under. */
const keyed = (value: unknown): number => printOf(value, keyToPrintUnder() ?? '');

describe('printOf', () => {
  it('is one value’s alone, in sixteen bits, and never none', () => {
    const values = ['Energy', 'energy', 'Mining', 1, '1', true, false, 0, '2026-10-05', ' '];
    const key = 'A'.repeat(43);
    const print = (value: unknown): number => printOf(value, key);
    const prints = values.map(print);
    expect(new Set(prints).size).toBe(values.length);
    for (const print of prints) {
      expect(print).toBeGreaterThan(0);
      expect(print).toBeLessThanOrEqual(0xffff);
    }
    expect(print('Energy')).toBe(print('Energy'));
  });

  it('is another under another key, and none of what the value alone gives', () => {
    const values = ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com'];
    const under = (key: string): number[] => values.map((value) => printOf(value, key));

    expect(under(newPrintKey())).not.toEqual(under(newPrintKey()));
    expect(under(newPrintKey())).not.toEqual(values.map(printBefore1960));
  });

  it('takes an empty value, an absent one and none for one: the org gives one for the other', () => {
    for (const print of [keyed, printBefore1960]) {
      expect(print(null)).toBe(print(undefined));
      expect(print('')).toBe(print(null));
      expect(print(0)).not.toBe(print(null));
    }
  });
});

describe('changedByThePlatform', () => {
  it('names the lookups, which a delete empties and an undelete fills, and what an opportunity sums of its products', () => {
    const described = {
      fields: [
        { name: 'Name', type: 'string' },
        { name: 'Amount', type: 'currency' },
        { name: 'CampaignId', type: 'reference' },
      ],
    };
    expect([...changedByThePlatform('Opportunity', described)]).toEqual([
      'campaignid',
      'amount',
      'totalopportunityquantity',
      'expectedrevenue',
    ]);
    expect([...changedByThePlatform('Invoice__c', described)]).toEqual(['campaignid']);
    expect([...changedByThePlatform('Invoice__c', undefined)]).toEqual([]);
  });
});

describe('ValuesAsRead', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-values-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const read = (...lines: unknown[]): Promise<ValuesAsRead> => {
    const file = join(dir, 'giveBack.ndjson');
    writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    return ValuesAsRead.read(file);
  };

  it('tells a value typed since from the one the read found, and one in a field that held the checkpoint’s', async () => {
    const values = await read({ Id: ID, fields: ['Name'], prints: [keyed('Renamed')] });

    expect(values.changed(ID, ['Name'], { Name: 'Renamed' })).toBe(false);
    expect(values.changed(ID, ['Name'], { Name: 'Typed since' })).toBe(true);
    // Only the fields that differ from the checkpoint are asked of: the industry did not then.
    expect(values.changed(ID, ['Name', 'Industry'], { Name: 'Renamed', Industry: 'Mining' })).toBe(
      true,
    );
    expect(values.changed(ID, [], { Industry: 'Mining' })).toBe(false);
  });

  it('still tells it by what a version before 1.96.0 kept, under no key', async () => {
    const other = '001000000000002AAA';
    const values = await read(
      { Id: ID, fields: ['Name'], seen: [printBefore1960('Renamed')] },
      { Id: other, fields: ['Name'], prints: [keyed('Renamed')] },
    );

    for (const id of [ID, other]) {
      expect(values.changed(id, ['Name'], { Name: 'Renamed' })).toBe(false);
      expect(values.changed(id, ['Name'], { Name: 'Typed since' })).toBe(true);
    }
  });

  it('says nothing of what it cannot tell, its key gone from the machine', async () => {
    const line = { Id: ID, fields: ['Name'], prints: [keyed('Renamed')] };
    rmSync(join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', MACHINE_KEY_FILE));

    const values = await read(line);

    expect(values.changed(ID, ['Name'], { Name: 'Typed since' })).toBe(false);
  });

  it('says nothing of a record whose line says no value, nor of one it holds no line of', async () => {
    const values = await read({ Id: ID, fields: ['Name'] });
    expect(values.changed(ID, ['Name'], { Name: 'Typed since' })).toBe(false);
    expect(values.changed('001000000000002AAA', ['Name'], { Name: 'Typed since' })).toBe(false);
    const none = await ValuesAsRead.read(join(dir, 'nowhere.ndjson'));
    expect(none.changed(ID, ['Name'], { Name: 'Typed since' })).toBe(false);
  });
});
