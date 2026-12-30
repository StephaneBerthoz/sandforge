import { describe, expect, it, vi } from 'vitest';

import {
  NotHeldTally,
  changedSinceRun,
  heldAfterWrite,
  mergedById,
  rowsToRestore,
  sameValue,
  withoutRecords,
} from './restoreDiff.js';

/** A fake contact id, the length of a real one. */
const contactId = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/**
 * An org that answers a read by Id with the rows it holds, each with the
 * columns the read names; the statements it was sent are kept.
 */
function orgHolding(rows: Array<Record<string, unknown>>) {
  const sent: string[] = [];
  const query = vi.fn(async (soql: string) => {
    sent.push(soql);
    const match = /^SELECT (.+) FROM \w+ WHERE Id IN \((.*)\)$/.exec(soql);
    if (!match) throw new Error(`unexpected query: ${soql}`);
    const columns = match[1].split(', ');
    const wanted = new Set(match[2].split(', ').map((quoted) => quoted.slice(1, -1)));
    const records = rows
      .filter((row) => wanted.has(String(row.Id)))
      .map((row) => Object.fromEntries(columns.map((column) => [column, row[column] ?? null])));
    return { totalSize: records.length, records };
  });
  return { query, sent };
}

describe('sameValue', () => {
  it('takes an empty value for the same whether the answer leaves it out or says null', () => {
    expect(sameValue(null, undefined)).toBe(true);
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue('', null)).toBe(false);
  });

  it('takes a number and its text for the same value, and two texts that differ for two', () => {
    expect(sameValue(1200, '1200')).toBe(true);
    expect(sameValue(true, 'true')).toBe(true);
    expect(sameValue('Manager', 'Director')).toBe(false);
    expect(sameValue('Manager', null)).toBe(false);
  });

  it('compares a compound value whole', () => {
    expect(sameValue({ city: 'Lyon' }, { city: 'Lyon' })).toBe(true);
    expect(sameValue({ city: 'Lyon' }, { city: 'Nantes' })).toBe(false);
  });
});

describe('rowsToRestore', () => {
  it('writes only the rows whose record the org no longer holds with every value, and counts the rest', async () => {
    const backup = [1, 2, 3, 4].map((n) => ({
      Id: contactId(n),
      LastName: `C${n}`,
      Title: 'Lead',
    }));
    const { query } = orgHolding([
      { Id: contactId(1), LastName: 'C1', Title: 'Lead' },
      { Id: contactId(2), LastName: 'C2', Title: 'Changed since' },
      { Id: contactId(3), LastName: 'C3', Title: 'Lead' },
      { Id: contactId(4), LastName: 'C4', Title: null },
    ]);

    const outcome = await rowsToRestore({ query }, 'Contact', backup);

    expect(outcome.write.map((row) => row.Id)).toEqual([contactId(2), contactId(4)]);
    expect(outcome.unchanged).toBe(2);
    expect(outcome.unread).toBeUndefined();
    // One read by Id, of the fields the restore would write.
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatch(/^SELECT Id, LastName, Title FROM Contact WHERE Id IN /);
  });

  it('writes a row whose record the read did not find, for the org to say what became of it', async () => {
    const backup = [{ Id: contactId(1), LastName: 'Gone' }];

    const outcome = await rowsToRestore(orgHolding([]), 'Contact', backup);

    expect(outcome).toEqual({ write: backup, unchanged: 0 });
  });

  it('writes every row, and says why, when the org cannot be read', async () => {
    const backup = [{ Id: contactId(1), LastName: 'C1' }];
    const query = vi.fn().mockRejectedValue(new Error("No such column 'Retired__c'"));

    const outcome = await rowsToRestore({ query }, 'Contact', backup);

    expect(outcome).toEqual({ write: backup, unchanged: 0, unread: "No such column 'Retired__c'" });
  });

  it('reads a wide object a few columns at a time, each read short of what a URL holds, and compares every field', async () => {
    const fields = Array.from({ length: 400 }, (_, n) => `Custom_Field_Number_${n}__c`);
    const row = (n: number, last: string) => ({
      Id: contactId(n),
      ...Object.fromEntries(fields.map((field) => [field, 'same'])),
      [fields[399]]: last,
    });
    const { query, sent } = orgHolding([row(1, 'same'), row(2, 'changed since')]);

    const outcome = await rowsToRestore({ query }, 'Contact', [row(1, 'same'), row(2, 'same')]);

    expect(outcome.write.map((r) => r.Id)).toEqual([contactId(2)]);
    expect(outcome.unchanged).toBe(1);
    expect(sent.length).toBeGreaterThan(1);
    for (const soql of sent) expect(encodeURIComponent(soql).length).toBeLessThan(16_000);
  });

  it('writes a row without an Id as it is, and reads nothing for a batch without one', async () => {
    const { query } = orgHolding([]);

    const outcome = await rowsToRestore({ query }, 'Contact', [{ LastName: 'No id' }]);

    expect(outcome).toEqual({ write: [{ LastName: 'No id' }], unchanged: 0 });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('heldAfterWrite', () => {
  it('reads again by Id the rows the org said it saved, and names by field those it holds otherwise, without a value', async () => {
    // A before-save flow set every title back: the org answered success.
    const org = orgHolding([
      { Id: contactId(1), Title: 'Set by the flow', LastName: 'One' },
      { Id: contactId(2), Title: 'Set by the flow', LastName: 'Two' },
      { Id: contactId(3), Title: 'Buyer', LastName: 'Three' },
    ]);

    const held = await heldAfterWrite(org, 'Contact', [
      { Id: contactId(1), Title: 'Buyer', LastName: 'One' },
      { Id: contactId(2), Title: 'Owner', LastName: 'Second' },
      { Id: contactId(3), Title: 'Buyer', LastName: 'Three' },
    ]);

    expect(held).toEqual({
      notHeld: 2,
      fields: { LastName: 1, Title: 2 },
      notHeldIds: [contactId(1), contactId(2)],
    });
    expect(org.sent).toHaveLength(1);
    expect(JSON.stringify(held)).not.toContain('Buyer');
  });

  it('counts as proven neither way a row the read again does not find, or whose field it does not answer', async () => {
    // An answer that names the record but not the field, as no org gives it.
    const org = {
      query: vi.fn().mockResolvedValue({ totalSize: 1, records: [{ Id: contactId(1) }] }),
    };

    const held = await heldAfterWrite(org, 'Contact', [
      { Id: contactId(1), Title: 'Buyer' },
      { Id: contactId(2), Title: 'Buyer' },
    ]);

    expect(held).toEqual({ notHeld: 0, fields: {}, unproven: 2 });
  });

  it('says why it could not read the org again, and proves nothing held then', async () => {
    const held = await heldAfterWrite(
      { query: vi.fn().mockRejectedValue(new Error('REQUEST_LIMIT_EXCEEDED')) },
      'Contact',
      [{ Id: contactId(1), Title: 'Buyer' }],
    );

    expect(held).toEqual({ notHeld: 0, fields: {}, unread: 'REQUEST_LIMIT_EXCEEDED' });
  });

  it('reads nothing of no row', async () => {
    const org = orgHolding([]);
    await expect(heldAfterWrite(org, 'Contact', [])).resolves.toEqual({ notHeld: 0, fields: {} });
    expect(org.sent).toEqual([]);
  });

  describe('of an encrypted field the user reads masked', () => {
    /** What names the encrypted fields read masked, and how often it was asked. */
    function readMasked(fields: string[], unread?: string) {
      const asked = vi.fn(async (_objectApiName: string) => fields);
      return Object.assign(asked, { unread: () => unread });
    }

    it('counts it as written and not read back, never as held otherwise', async () => {
      const org = orgHolding([
        { Id: contactId(1), Title: 'Buyer', Secret__c: 'XXXXX6789' },
        { Id: contactId(2), Title: 'Set by the flow', Secret__c: 'XXXXX4321' },
        { Id: contactId(3), Title: 'Buyer', Secret__c: null },
      ]);
      const masked = readMasked(['Secret__c']);

      const held = await heldAfterWrite(
        org,
        'Contact',
        [
          { Id: contactId(1), Title: 'Buyer', Secret__c: '123456789' },
          { Id: contactId(2), Title: 'Buyer', Secret__c: '987654321' },
          { Id: contactId(3), Title: 'Buyer', Secret__c: null },
        ],
        masked,
      );

      expect(held).toEqual({
        notHeld: 1,
        fields: { Title: 1 },
        notHeldIds: [contactId(2)],
        notReadBack: { rows: 2, fields: ['Secret__c'] },
      });
      expect(masked).toHaveBeenCalledTimes(1);
    });

    it('holds otherwise a field emptied where a value was written, or filled where none was: no mask hides it', async () => {
      const held = await heldAfterWrite(
        orgHolding([
          { Id: contactId(1), Secret__c: null },
          { Id: contactId(2), Secret__c: 'XXXXX4321' },
        ]),
        'Contact',
        [
          { Id: contactId(1), Secret__c: '123456789' },
          { Id: contactId(2), Secret__c: null },
        ],
        readMasked(['Secret__c']),
      );

      expect(held).toEqual({
        notHeld: 2,
        fields: { Secret__c: 2 },
        notHeldIds: [contactId(1), contactId(2)],
      });
    });

    it('keeps why the org would not say whether the user reads it in clear', async () => {
      const held = await heldAfterWrite(
        orgHolding([{ Id: contactId(1), Secret__c: 'XXXXX6789' }]),
        'Contact',
        [{ Id: contactId(1), Secret__c: '123456789' }],
        readMasked(['Secret__c'], 'REQUEST_LIMIT_EXCEEDED'),
      );

      expect(held.notReadBack).toEqual({
        rows: 1,
        fields: ['Secret__c'],
        unread: 'REQUEST_LIMIT_EXCEEDED',
      });
    });

    it('asks nothing of the fields when every row is held as written', async () => {
      const masked = readMasked(['Secret__c']);
      await heldAfterWrite(
        orgHolding([{ Id: contactId(1), Secret__c: '123456789' }]),
        'Contact',
        [{ Id: contactId(1), Secret__c: '123456789' }],
        masked,
      );

      expect(masked).not.toHaveBeenCalled();
    });
  });
});

describe('the reads of a restore, of the tasks an org archived', () => {
  const taskId = `00T${'0'.repeat(11)}1AAA`;

  /** An org whose one task is archived: a plain query leaves it out. */
  function archivedOrg(task: Record<string, unknown>) {
    return {
      query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
        const found = options?.scanAll === true && !soql.includes('IsDeleted = true');
        return { totalSize: found ? 1 : 0, records: found ? [task] : [] };
      }),
    };
  }

  it('find them before a write, after it, and once changed since a Sync run', async () => {
    const backup = [{ Id: taskId, Subject: 'As it was' }];
    const same = archivedOrg({ Id: taskId, Subject: 'As it was' });
    expect(await rowsToRestore(same, 'Task', backup)).toEqual({ write: [], unchanged: 1 });

    const other = archivedOrg({
      Id: taskId,
      Subject: 'Set by a flow',
      LastModifiedDate: '2026-10-21T00:00:00.000Z',
    });
    expect(await heldAfterWrite(other, 'Task', backup)).toEqual({
      notHeld: 1,
      fields: { Subject: 1 },
      notHeldIds: [taskId],
    });
    const changed = await changedSinceRun(
      other,
      'Task',
      [taskId],
      Date.parse('2026-10-20T00:00:00.000Z'),
    );
    expect([...changed]).toEqual([taskId.slice(0, 15)]);
  });
});

describe('NotHeldTally', () => {
  it('adds up, per object, the rows held otherwise and the fields, and says them with the likely cause', () => {
    const tally = new NotHeldTally();
    tally.add('Contact', { notHeld: 2, fields: { Title: 2 }, notHeldIds: ['003000000000001AAA'] });
    tally.add('Account', { notHeld: 0, fields: {} });
    tally.add('Contact', { notHeld: 1, fields: { Department: 1, Title: 1 } });

    expect(tally.total()).toBe(3);
    expect(tally.has('003000000000001')).toBe(true);
    expect(tally.has('003000000000002AAA')).toBe(false);
    expect(tally.answer()).toEqual({
      total: 3,
      objects: [{ objectApiName: 'Contact', count: 3, fields: ['Department', 'Title'] }],
    });
    expect(tally.sentence()).toBe(
      '; 3 written back that the org holds otherwise after the write — its automation (a ' +
        'before-save Flow, an Apex trigger, a workflow field update) set them again: Contact 3 ' +
        '(Department, Title)',
    );
  });

  it('says apart the rows whose encrypted field its user reads masked, and accuses no automation of them', () => {
    const tally = new NotHeldTally();
    tally.add('Contact', {
      notHeld: 0,
      fields: {},
      notReadBack: { rows: 2, fields: ['Secret__c'] },
    });

    expect(tally.total()).toBe(0);
    expect(tally.answer()).toBeUndefined();
    expect(tally.notReadBack()).toEqual({
      total: 2,
      objects: [{ objectApiName: 'Contact', count: 2, fields: ['Secret__c'] }],
    });
    expect(tally.sentence()).toBe(
      '; 2 written, not read back: the user SandForge connects as lacks View Encrypted Data and ' +
        'reads these fields masked, so nothing here tells what they hold now: Contact 2 (Secret__c)',
    );
    // Written, and not proven held: no checkpoint is told the org is back as it was.
    expect(tally.allHeld()).toBe(false);
  });

  it('says both when the automation set some again and others are read masked, and why the permission was not read', () => {
    const tally = new NotHeldTally();
    tally.add('Contact', {
      notHeld: 1,
      fields: { Title: 1 },
      notReadBack: { rows: 2, fields: ['Secret__c'], unread: 'REQUEST_LIMIT_EXCEEDED' },
    });

    expect(tally.sentence()).toBe(
      '; 1 written back that the org holds otherwise after the write — its automation (a ' +
        'before-save Flow, an Apex trigger, a workflow field update) set them again: Contact 1 ' +
        '(Title); 2 written, not read back: whether the user SandForge connects as has View ' +
        'Encrypted Data could not be read (REQUEST_LIMIT_EXCEEDED), so these fields may be read ' +
        'masked, and nothing here tells what they hold now: Contact 2 (Secret__c)',
    );
    expect(tally.notReadBack()?.encryptedUnread).toBe('REQUEST_LIMIT_EXCEEDED');
  });

  it('says nothing, and answers nothing, when the org held every row as written', () => {
    const tally = new NotHeldTally();
    tally.add('Contact', { notHeld: 0, fields: {} });

    expect(tally.answer()).toBeUndefined();
    expect(tally.sentence()).toBe('');
    expect(tally.allHeld()).toBe(true);
  });

  it.each([
    ['a row the read again did not find', { unproven: 1 }],
    ['a read that failed', { unread: 'REQUEST_LIMIT_EXCEEDED' }],
  ])('names no row held otherwise for %s, and does not say every one was held', (_, doubt) => {
    const tally = new NotHeldTally();
    tally.add('Contact', { notHeld: 0, fields: {}, ...doubt });
    tally.add('Contact', { notHeld: 0, fields: {} });

    expect(tally.answer()).toBeUndefined();
    expect(tally.allHeld()).toBe(false);
  });
});

describe('mergedById', () => {
  /** A backup's lines of one object, read again each time they are gone through. */
  const linesOf = (...batches: Array<Array<Record<string, unknown>>>) => ({
    async *[Symbol.asyncIterator]() {
      for (const batch of batches) yield batch;
    },
  });

  /** Every batch of a pass, as the restore goes through them. */
  async function passOf(
    rows: AsyncIterable<Array<Record<string, unknown>>>,
  ): Promise<Array<Array<Record<string, unknown>>>> {
    const batches: Array<Array<Record<string, unknown>>> = [];
    for await (const batch of rows) batches.push(batch);
    return batches;
  }

  it('holds each record once, each field as the last line that holds it kept it', async () => {
    // The target refused the first call, and someone gave the contact a phone
    // before the one that wrote it; the pass that set a lookup kept the account.
    const merged = mergedById(
      linesOf(
        [{ Id: contactId(1), Name: 'Before', Phone: null }],
        [{ Id: contactId(1).slice(0, 15), Phone: 'typed' }],
        [{ Id: contactId(1), AccountId: null }],
      ),
      200,
    );

    expect(await passOf(merged.batches)).toEqual([
      [{ Id: contactId(1), Name: 'Before', Phone: 'typed', AccountId: null }],
    ]);
    expect(merged.lines()).toBe(3);
  });

  it('hands the records on a batch of the size asked at a time, and as often as asked', async () => {
    const merged = mergedById(
      linesOf(
        [1, 2, 3].map((n) => ({ Id: contactId(n), Name: `Before ${n}` })),
        [{ Id: contactId(2), Title: 'Buyer' }],
      ),
      2,
    );

    const first = await passOf(merged.batches);
    const second = await passOf(merged.batches);

    expect(first.map((batch) => batch.map((row) => row.Name))).toEqual([
      ['Before 1', 'Before 2'],
      ['Before 3'],
    ]);
    expect(second).toEqual(first);
    expect(merged.lines()).toBe(4);
  });

  it('keeps a line that names no record as it is, for the org to answer', async () => {
    const merged = mergedById(linesOf([{ Name: 'No id' }, { Id: 'not-an-id', Name: 'Odd' }]), 200);

    expect(await passOf(merged.batches)).toEqual([
      [{ Name: 'No id' }, { Id: 'not-an-id', Name: 'Odd' }],
    ]);
  });
});

describe('changedSinceRun', () => {
  const RUN_END = Date.parse('2026-10-20T10:00:00.000Z');

  /** An org holding contacts with when each was last modified, and those in its recycle bin. */
  function orgSince(held: Record<string, string>, binned: string[] = []) {
    const query = vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
      const asked = new Set(
        (/Id IN \((.*)\)/.exec(soql)?.[1] ?? '').split(', ').map((quoted) => quoted.slice(1, -1)),
      );
      if (soql.endsWith('AND IsDeleted = true')) {
        const records = options?.scanAll ? binned.filter((id) => asked.has(id)) : [];
        return { records: records.map((Id) => ({ Id })) };
      }
      return {
        records: Object.entries(held)
          .filter(([id]) => asked.has(id))
          .map(([Id, LastModifiedDate]) => ({ Id, LastModifiedDate })),
      };
    });
    return { query };
  }

  it('names the records modified after the run ended and those deleted since, by their first fifteen characters', async () => {
    const org = orgSince(
      {
        [contactId(1)]: '2026-10-20T09:59:00.000+0000',
        [contactId(2)]: '2026-10-20T10:00:01.000+0000',
      },
      [contactId(3)],
    );

    const changed = await changedSinceRun(
      org,
      'Contact',
      [contactId(1), contactId(2), contactId(3), contactId(4)],
      RUN_END,
    );

    expect([...changed]).toEqual([contactId(2).slice(0, 15), contactId(3).slice(0, 15)]);
    // Only the records the read did not find are looked for in the bin.
    expect(org.query.mock.calls[1]?.[0]).toContain(`'${contactId(3)}', '${contactId(4)}'`);
    expect(org.query.mock.calls[1]?.[0]).not.toContain(contactId(1));
  });

  it('reads one an update of the run wrote late as unchanged since, until someone changes it', async () => {
    const landed = '2026-10-20T10:04:00.000+0000';
    const org = orgSince({
      [contactId(1)]: landed,
      [contactId(2)]: '2026-10-20T10:05:00.000+0000',
    });

    const late = { [contactId(1)]: landed, [contactId(2)]: landed };
    const ids = [contactId(1), contactId(2)];
    const changed = await changedSinceRun(org, 'Contact', ids, RUN_END, { late });

    expect([...changed]).toEqual([contactId(2).slice(0, 15)]);
  });

  it('reads one a person changed while the run was still writing as changed since, and by the dates alone where the org does not say who', async () => {
    const early = '2026-10-20T09:00:00.000+0000';
    const org = orgSince({ [contactId(1)]: early, [contactId(2)]: early });
    const judge = vi.fn(async () => undefined);
    const whose = (id: string) => (id === contactId(1) ? ({ by: 'someone' } as const) : undefined);
    const ids = [contactId(1), contactId(2)];

    const changed = await changedSinceRun(org, 'Contact', ids, RUN_END, {
      wroteOver: { judge, whose },
    });

    expect([...changed]).toEqual([contactId(1).slice(0, 15)]);
    expect(org.query.mock.calls[0]?.[0]).toContain('LastModifiedById');
    expect(judge).toHaveBeenCalledWith('Contact', [
      expect.objectContaining({ Id: contactId(1) }),
      expect.objectContaining({ Id: contactId(2) }),
    ]);

    org.query.mockRejectedValueOnce(new Error("No such column 'LastModifiedById'"));
    const dated = await changedSinceRun(org, 'Contact', ids, RUN_END, {
      wroteOver: { judge, whose: () => undefined },
    });
    expect(dated).toEqual(new Set());
  });

  it('reads every record the org holds as changed since a run whose end is unknown', async () => {
    const org = orgSince({ [contactId(1)]: '2020-01-01T00:00:00.000+0000' });

    const changed = await changedSinceRun(org, 'Contact', [contactId(1)], Number.NEGATIVE_INFINITY);

    expect([...changed]).toEqual([contactId(1).slice(0, 15)]);
  });

  it('reads two hundred records a query', async () => {
    const ids = Array.from({ length: 250 }, (_, n) => contactId(n + 1));
    const org = orgSince(Object.fromEntries(ids.map((id) => [id, '2026-10-20T09:00:00.000+0000'])));

    expect(await changedSinceRun(org, 'Contact', ids, RUN_END)).toEqual(new Set());
    expect(org.query).toHaveBeenCalledTimes(2);
  });
});

describe('withoutRecords', () => {
  it('leaves out the rows of the records named, each time the rows are gone through', async () => {
    const rows = {
      async *[Symbol.asyncIterator]() {
        yield [{ Id: contactId(1) }, { Id: contactId(2) }];
        yield [{ Id: contactId(3).slice(0, 15) }];
      },
    };
    const left = withoutRecords(
      rows,
      new Set([contactId(2).slice(0, 15), contactId(3).slice(0, 15)]),
    );
    const pass = async (): Promise<unknown[][]> => {
      const batches: unknown[][] = [];
      for await (const batch of left) batches.push(batch);
      return batches;
    };

    expect(await pass()).toEqual([[{ Id: contactId(1) }]]);
    expect(await pass()).toEqual([[{ Id: contactId(1) }]]);
  });
});
