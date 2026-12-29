import { describe, expect, it } from 'vitest';

import type { OrgRow } from './compositeQueries.js';
import { addOutsideWent, outsideGoing, type OutsideGoing } from './outsideWent.js';

async function* rows(...of: OrgRow[]): AsyncGenerator<OrgRow> {
  for (const row of of) yield await Promise.resolve(row);
}

const going = async (
  parents: OrgRow[],
  goes: (id: string) => boolean,
  root = (id: string) => id,
): Promise<OutsideGoing[]> => {
  const named: OutsideGoing[] = [];
  for await (const one of outsideGoing(rows(...parents), goes, root)) named.push(one);
  return named;
};

describe('what goes with the records a rewind deletes, outside the checkpoint', () => {
  it('names what hangs from the records it deletes, by the record it sends that takes them along', async () => {
    expect(
      await going(
        [
          { Id: 'account', held: { Contact: 2 } },
          { Id: 'contact', held: { Survey__c: 1 } },
          { Id: 'kept', held: { Contact: 5 } },
        ],
        (id) => id !== 'kept',
        (id) => (id === 'contact' ? 'account' : id),
      ),
    ).toEqual([
      { parent: 'account', held: { Contact: 2 } },
      { parent: 'account', held: { Survey__c: 1 } },
    ]);
  });

  it('names nothing of a file, whose links are counted apart', async () => {
    expect(await going([{ Id: 'file' }], () => true)).toEqual([]);
  });

  it('counts per object what went with the records that went, and nothing of those the org kept', async () => {
    const went = new Map([['Contact', 1]]);
    await addOutsideWent(
      went,
      rows(
        { parent: 'one', held: { Contact: 2, Task: 3 } },
        { parent: 'left', held: { Contact: 7 } },
      ),
      (id) => id === 'left',
    );
    expect(Object.fromEntries(went)).toEqual({ Contact: 3, Task: 3 });
  });
});
