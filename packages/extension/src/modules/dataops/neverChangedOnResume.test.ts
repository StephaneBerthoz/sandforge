import type { AnonymizationTemplateRule } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';

import type { MaskingTally } from './maskingTally.js';
import {
  countedOnce,
  mayHoldSome,
  onesToWrite,
  sliceThoseThatChange,
  toTryAgain,
} from './neverChangedOnResume.js';

const rulesOn = (fieldPattern: string): AnonymizationTemplateRule[] => [
  {
    fieldPattern: fieldPattern as AnonymizationTemplateRule['fieldPattern'],
    ruleType: 'fake',
    description: '',
  },
];
const EMAILS = { objectApiName: 'EmailMessage', rules: rulesOn('EmailMessage.FromName') };
const CONTACTS = { objectApiName: 'Contact', rules: rulesOn('Contact.LastName') };
const id = (n: number): string => `02s${String(n).padStart(12, '0')}AAA`;

describe('the records a resume tries again', () => {
  it('are the drafts of the emails named, and every other record named', () => {
    expect(toTryAgain(EMAILS, 'Id, FromName', [id(1), id(2)])).toBe(
      `SELECT Id, FromName FROM EmailMessage WHERE Id IN ('${id(1)}', '${id(2)}') AND Status = '5'`,
    );
    expect(toTryAgain(CONTACTS, 'Id', [id(1)])).toBe(
      `SELECT Id FROM Contact WHERE Id IN ('${id(1)}')`,
    );
  });

  it('are, of a slice, asked of the org for the emails alone', async () => {
    const rows = [{ Id: id(1) }, { Id: id(2) }];
    const read = vi.fn(async () => [{ Id: id(2) }]);

    expect(mayHoldSome(EMAILS)).toBe(true);
    await expect(onesToWrite(EMAILS, rows, read)).resolves.toEqual([rows[1]]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(mayHoldSome(CONTACTS)).toBe(false);
    await expect(onesToWrite(CONTACTS, rows, read)).resolves.toBe(rows);
    await expect(onesToWrite(EMAILS, [], read)).resolves.toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('the emails left for want of a copy', () => {
  const of = (ids: string[], done = true) => ({
    tally: { objectApiName: 'EmailMessage', neverChanged: 5 } as MaskingTally,
    progress: {
      objectApiName: 'EmailMessage',
      done,
      afterId: id(300),
      refused: [],
      notInSnapshot: { records: ids.length, ids },
    },
  });

  it('are not counted a second time among those no one may change', async () => {
    const work = of([id(1), id(2)]);
    const read = vi.fn(async (_soql: string) => [{ Id: id(2) }]);

    await countedOnce(EMAILS, work, read);

    expect(work.tally.neverChanged).toBe(4);
    expect(read.mock.calls).toEqual([
      [`SELECT Id FROM EmailMessage WHERE Id IN ('${id(1)}', '${id(2)}') AND Status != '5'`],
    ]);
  });

  it('are asked two hundred at a time, those the resume does not meet again alone', async () => {
    const work = of(
      Array.from({ length: 450 }, (_, i) => id(i + 1)),
      false,
    );
    const read = vi.fn(async (_soql: string) => []);

    await countedOnce(EMAILS, work, read);

    expect(read.mock.calls.map(([soql]) => soql.match(/02s/g)?.length)).toEqual([200, 100]);
    expect(work.tally.neverChanged).toBe(5);
  });

  it('cost no request where none was counted, nor of another object', async () => {
    const read = vi.fn(async () => []);
    const none = of([id(1)]);
    none.tally.neverChanged = 0;
    await countedOnce(EMAILS, none, read);
    await countedOnce(
      CONTACTS,
      { ...of([id(1)]), tally: { objectApiName: 'Contact' } as never },
      read,
    );
    await countedOnce(EMAILS, of([]), read);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('the slices a resume has still to take', () => {
  it('hold the drafts alone, and what the filter of another object says', () => {
    const set = {
      objects: [{ objectApiName: 'EmailMessage' }, { objectApiName: 'Contact', where: "A = 'b'" }],
    };
    sliceThoseThatChange(set, () => "Status = '5'");
    expect(set.objects).toEqual([
      { objectApiName: 'EmailMessage', where: "Status = '5'" },
      { objectApiName: 'Contact', where: "A = 'b'" },
    ]);
  });
});
