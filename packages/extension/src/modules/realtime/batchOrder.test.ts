import { describe, expect, it, vi } from 'vitest';
import { batchOrder } from './batchOrder';

/** Objects whose deletions take others' records along, as a target says. */
const TAKES: Record<string, string[]> = {
  Account: ['Contact', 'Opportunity'],
  Opportunity: ['OpportunityLineItem'],
  Lot__c: ['Parcel__c'],
  Parcel__c: ['Tree__c'],
  Ring__c: ['Loop__c'],
  Loop__c: ['Ring__c'],
};

const takenAlong = vi.fn(async (name: string) => new Set(TAKES[name]));

/**
 * The steps of a batch in their order, each change written `Object -id`, `+id`
 * created, `~id` updated, with the record it names or the field it changes
 * after it: a step of deletions between brackets.
 */
async function orderOf(...changes: string[]): Promise<string[]> {
  takenAlong.mockClear();
  const batch = changes.map((change) => {
    const [objectApiName, what, value] = change.split(' ');
    const changeType = { '-': 'DELETE', '+': 'CREATE', '~': 'UPDATE' }[what[0]] ?? '';
    return {
      objectApiName,
      changeType,
      recordIds: [`${objectApiName}${what.slice(1)}`.padEnd(18, '_')],
      values: value ? { [value]: value.padEnd(18, '_') } : {},
    };
  });
  const steps = await batchOrder(batch, [...batch.keys()], takenAlong);
  const places = steps.flatMap(({ parts }) => parts.flatMap(({ indexes }) => indexes));
  expect(places.sort((a, b) => a - b)).toEqual([...batch.keys()]);
  return steps.map(({ deletes, parts }) => {
    const said = parts.map(({ indexes }) => indexes.map((index) => changes[index]).join(', '));
    return deletes ? `[${said.join(', ')}]` : said.join(' and ');
  });
}

describe('batchOrder', () => {
  it('writes the accounts before the contacts, and every other object as its changes came', async () => {
    expect(await orderOf('Lead ~1', 'Contact ~1', 'Case +1', 'Account +1', 'Lead ~2')).toEqual([
      'Lead ~1, Lead ~2',
      'Account +1',
      'Contact ~1',
      'Case +1',
    ]);
    expect(takenAlong).not.toHaveBeenCalled();
  });

  it('deletes a record together with the one it hangs from, as far up as that goes', async () => {
    expect(await orderOf('Tree__c -1', 'Parcel__c -1', 'Lead ~1', 'Case -1', 'Lot__c -1')).toEqual([
      'Lead ~1',
      '[Case -1, Lot__c -1, Parcel__c -1, Tree__c -1]',
    ]);
    expect(await orderOf('Contact ~1', 'Contact -2', 'Account ~1', 'Account -2')).toEqual([
      'Account ~1',
      'Contact ~1',
      '[Account -2, Contact -2]',
    ]);
  });

  it('moves a record to another parent before its old one goes', async () => {
    expect(await orderOf('Account ~1', 'Contact ~1', 'Account -2')).toEqual([
      'Account ~1',
      'Contact ~1',
      '[Account -2]',
    ]);
    // Its change may come after the deletion, as the children of a merge do.
    expect(await orderOf('Account -2', 'Contact ~1')).toEqual(['Contact ~1', '[Account -2]']);
    // As far down as that goes.
    expect(await orderOf('Lot__c -1', 'Tree__c ~1')).toEqual(['Tree__c ~1', '[Lot__c -1]']);
  });

  it('moves it first whatever else of either object the batch writes', async () => {
    // A merge writes the account kept after it deletes the other.
    expect(await orderOf('Contact ~1', 'Account -2', 'Account ~3')).toEqual([
      'Contact ~1',
      '[Account -2]',
      'Account ~3',
    ]);
    expect(await orderOf('Contact -1', 'Contact ~2', 'Account -3')).toEqual([
      'Contact ~2',
      '[Account -3, Contact -1]',
    ]);
    expect(await orderOf('Contact ~1', 'Account -2', 'Account +3')).toEqual([
      'Contact ~1',
      '[Account -2]',
      'Account +3',
    ]);
    // Among creations that wait for a deletion of their object.
    expect(await orderOf('Contact -1', 'Contact +2', 'Contact ~3', 'Account -4')).toEqual([
      'Contact ~3',
      '[Account -4, Contact -1]',
      'Contact +2',
    ]);
  });

  it('writes a record after the one it names, created after the deletion of one of its key', async () => {
    expect(await orderOf('Lot__c ~1', 'Lot__c -1', 'Parcel__c +1', 'Lot__c +2')).toEqual([
      'Lot__c ~1',
      '[Lot__c -1]',
      'Parcel__c +1',
      'Lot__c +2',
    ]);
    expect(await orderOf('Lot__c -1', 'Parcel__c +1 Lot__c2', 'Lot__c +2')).toEqual([
      '[Lot__c -1]',
      'Lot__c +2',
      'Parcel__c +1 Lot__c2',
    ]);
    // Moved to the one created, a detail waits for it, and its old one goes first.
    expect(await orderOf('Lot__c -1', 'Lot__c +2', 'Parcel__c ~1 Lot__c2')).toEqual([
      '[Lot__c -1]',
      'Lot__c +2',
      'Parcel__c ~1 Lot__c2',
    ]);
  });

  it('keeps in their order the changes of a record created, deleted or changed twice', async () => {
    expect(await orderOf('Lead +1', 'Lead ~1', 'Lead -1', 'Lead +2', 'Lead ~2')).toEqual([
      'Lead +1, Lead ~1',
      '[Lead -1]',
      'Lead +2, Lead ~2',
    ]);
    expect(await orderOf('Contact ~1', 'Contact -2', 'Contact ~1', 'Account -3')).toEqual([
      'Contact ~1, Contact ~1',
      '[Account -3, Contact -2]',
    ]);
  });

  it.each([1, 2, 3, 4])(
    'keeps, of any batch, the order of the changes of one record, a deletion before what is created after it, and a move before the deletion it flees (%i)',
    async (seed) => {
      let at = seed;
      const pick = (n: number): number => (at = (at * 48_271) % 2_147_483_647) % n;
      for (let round = 0; round < 200; round++) {
        const alive = new Map<string, boolean>();
        const changes = Array.from({ length: 2 + pick(10) }, () => {
          const record = `${['Account', 'Contact', 'Opportunity', 'Lead'][pick(4)]} ${pick(4)}`;
          const kind = alive.get(record) === false ? '+' : ['~', '-'][pick(2)];
          alive.set(record, kind !== '-');
          return record.replace(' ', ` ${kind}`);
        });
        const written = (await orderOf(...changes)).join(', ').replace(/[[\]]/g, '').split(', ');
        const recordOf = (change: string): string => change.replace(/[-+~]/, '');
        const objectOf = (change: string): string => change.split(' ')[0];
        for (const record of alive.keys()) {
          expect(written.filter((one) => recordOf(one) === record)).toEqual(
            changes.filter((one) => recordOf(one) === record),
          );
        }
        const createdIn = new Set(changes.filter((one) => one.includes('+')).map(recordOf));
        changes.forEach((change, place) => {
          if (!change.includes('-')) return;
          for (const later of changes.slice(place + 1)) {
            if (!later.includes('+') || objectOf(later) !== objectOf(change)) continue;
            expect(written.indexOf(change), changes.join(', ')).toBeLessThan(
              written.lastIndexOf(later),
            );
          }
        });
        // A batch that creates none of them again has nothing to hold a move back.
        if (createdIn.size > 0) continue;
        for (const [parent, details] of Object.entries(TAKES)) {
          const deletion = written.findIndex((one) => one.startsWith(`${parent} -`));
          if (deletion < 0) continue;
          const movedAfter = written
            .slice(deletion)
            .filter((one) => details.some((detail) => one.startsWith(`${detail} ~`)));
          expect(movedAfter, changes.join(', ')).toEqual([]);
        }
      }
    },
  );

  it('takes the lines off before a price book changes, which the org keeps while one is on it', async () => {
    const lines = 'OpportunityLineItem -1';
    expect(await orderOf(lines, 'Opportunity ~1 Pricebook2Id', 'Opportunity -2')).toEqual([
      `[${lines}]`,
      'Opportunity ~1 Pricebook2Id',
      '[Opportunity -2]',
    ]);
    // Any other change of the object leaves a line to go with its own.
    expect(await orderOf(lines, 'Opportunity ~1 Name', 'Opportunity -2')).toEqual([
      'Opportunity ~1 Name',
      `[Opportunity -2, ${lines}]`,
    ]);
  });

  it('keeps every change of the batch, those of objects that take each other along included', async () => {
    expect(await orderOf('Ring__c -1', 'Loop__c -1', 'Lead -1')).toEqual([
      '[Ring__c -1, Loop__c -1, Lead -1]',
    ]);
    expect(await orderOf('Ring__c -1', 'Loop__c ~1', 'Loop__c -1', 'Ring__c ~1')).toEqual([
      'Loop__c ~1',
      '[Ring__c -1]',
      'Ring__c ~1',
      '[Loop__c -1]',
    ]);
  });

  it('asks nothing of the target for a batch with no two objects to order', async () => {
    await orderOf('Lot__c -1', 'Lot__c -2');
    await orderOf('Lot__c ~1', 'Parcel__c +1');
    expect(takenAlong).not.toHaveBeenCalled();
  });

  it('orders only the changes to write', async () => {
    const batch = ['Lead', 'Case', 'Lead'].map((objectApiName) => ({
      objectApiName,
      changeType: 'UPDATE',
    }));
    expect(await batchOrder(batch, [0, 1], takenAlong)).toEqual([
      { deletes: false, parts: [{ objectApiName: 'Lead', indexes: [0] }] },
      { deletes: false, parts: [{ objectApiName: 'Case', indexes: [1] }] },
    ]);
  });
});
