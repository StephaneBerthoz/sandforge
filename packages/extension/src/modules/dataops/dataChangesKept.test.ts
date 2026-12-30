import { describe, expect, it, vi } from 'vitest';
import {
  MaskingKept,
  dataChangeOrgOfRegistry,
  erasedObjectsOfRun,
  keepDataChange,
  maskedFieldsOfRun,
  tellingWhatItSends,
} from './dataChangesKept.js';
import { RowsDigest } from './rowsDigest.js';

const REGISTERED = '00D000000000001AAA';
const REFRESHED = '00D000000000009AAA';

describe('keepDataChange', () => {
  it('keeps the change under the Organization Id the registry holds, and the one a refresh gave the org since, without asking the org', async () => {
    const mark = vi.fn().mockResolvedValue(undefined);

    await keepDataChange(
      { registered: REGISTERED, refreshed: REFRESHED },
      { kind: 'masked', fields: ['Contact.Email'] },
      () => undefined,
      'dataops:anonymize op-1',
      mark,
    );

    expect(mark.mock.calls).toEqual([
      [REGISTERED, { kind: 'masked', fields: ['Contact.Email'] }],
      [REFRESHED, { kind: 'masked', fields: ['Contact.Email'] }],
    ]);
  });

  it('keeps it once for the two forms of one org', async () => {
    const mark = vi.fn().mockResolvedValue(undefined);

    await keepDataChange(
      { registered: REGISTERED.slice(0, 15), refreshed: REGISTERED },
      { kind: 'erased', objects: ['Contact'] },
      () => undefined,
      'erase',
      mark,
    );

    expect(mark).toHaveBeenCalledTimes(1);
  });

  it('reads the ids from the registry and from a refresh it detected', () => {
    expect(
      dataChangeOrgOfRegistry(
        {
          orgManager: { getOrg: () => ({ orgId: REGISTERED }) },
          sandboxRefreshes: { organizationIdOf: () => REFRESHED },
        },
        'org-1',
      ),
    ).toEqual({ registered: REGISTERED, refreshed: REFRESHED });
    expect(dataChangeOrgOfRegistry({ orgManager: { getOrg: () => undefined } }, 'org-1')).toEqual(
      {},
    );
  });

  it('says in a warning, naming the run and what it changed, why the change was not kept, and never throws', async () => {
    const log = vi.fn();
    const failing = vi.fn().mockRejectedValue(new Error('EACCES: permission denied'));

    await keepDataChange(
      { registered: REGISTERED },
      { kind: 'masked', fields: ['Contact.Email', 'Contact.Phone'] },
      log,
      'dataops:anonymize op-1',
      failing,
    );
    await keepDataChange({}, { kind: 'erased', objects: ['Contact'] }, log, 'erase req-1', failing);

    expect(log.mock.calls.map(([line]) => line as string)).toEqual([
      "[WARN] dataops:anonymize op-1: not kept beside the org's checkpoints (EACCES: permission " +
        'denied): a rewind to one taken before it would not know it masked Contact.Email, ' +
        'Contact.Phone',
      "[WARN] erase req-1: not kept beside the org's checkpoints (no Organization Id is known " +
        'of the org): a rewind to one taken before it would not know it erased Contact',
    ]);
  });

  it('says what a rewind would not know of values that went back, when that could not be kept', async () => {
    const log = vi.fn();
    const what = 'dataops:rollback of run-1';
    const from = '2026-11-21T08:00:00.000Z';

    await keepDataChange({}, { kind: 'restoring', from, fields: ['Contact.Email'] }, log, what);
    await keepDataChange(
      {},
      { kind: 'restored', run: 'run-1', fields: ['Contact.Email'] },
      log,
      what,
    );

    const unkept =
      "[WARN] dataops:rollback of run-1: not kept beside the org's checkpoints (no Organization " +
      'Id is known of the org): a rewind to one taken before ';
    expect(log.mock.calls.map(([line]) => line as string)).toEqual([
      `${unkept}a masking it brings values back of would not know them masked again`,
      `${unkept}the masking still reads its fields as masked`,
    ]);
  });

  it('keeps nothing of a run that changed nothing', async () => {
    const mark = vi.fn();

    await keepDataChange(
      { registered: REGISTERED },
      { kind: 'masked', fields: [] },
      () => undefined,
      'x',
      mark,
    );

    expect(mark).not.toHaveBeenCalled();
  });
});

describe('maskedFieldsOfRun', () => {
  it('names the fields of each object the run masked rows of, or sent rows to with no answer, but its Id and the person flag', () => {
    const select = new Map([
      ['Contact', 'Id, Email, Phone'],
      ['Account', 'Id, PersonEmail, IsPersonAccount'],
      ['Lead', 'Id, Email'],
    ]);

    expect(
      maskedFieldsOfRun(
        [
          { objectApiName: 'Contact', masked: 3, unanswered: 0 },
          { objectApiName: 'Account', masked: 0, unanswered: 2 },
          { objectApiName: 'Lead', masked: 0, unanswered: 0 },
          { objectApiName: 'Case', masked: 1, unanswered: 0 },
        ],
        select,
      ),
    ).toEqual(['Contact.Email', 'Contact.Phone', 'Account.PersonEmail']);
    // Refused, but its answer lost first: the record may hold its mask.
    const lead = { objectApiName: 'Lead', masked: 0, unanswered: 0, mayBeMasked: 1 };
    expect(maskedFieldsOfRun([lead], select)).toEqual(['Lead.Email']);
  });
});

describe('MaskingKept', () => {
  const keeping = (): { mark: ReturnType<typeof vi.fn>; run: MaskingKept } => {
    const mark = vi.fn().mockResolvedValue(undefined);
    const run = new MaskingKept(
      'run-1',
      () => ({ registered: REGISTERED }),
      () => undefined,
      mark,
    );
    run.reads('Contact', 'Id, Email, Phone');
    run.reads('Lead', 'Id, Email');
    return { mark, run };
  };

  it('keeps none of the flags a masking reads beside the fields it writes', async () => {
    const { mark, run } = keeping();
    run.reads('Event', 'Id, Subject, IsChild');
    run.reads('Account', 'Id, Name, IsPersonAccount');

    await run.beforeWrite('Event');
    await run.beforeWrite('Account');

    expect(mark.mock.calls.map(([, { fields }]) => fields as string[])).toEqual([
      ['Event.Subject'],
      ['Account.Name'],
    ]);
  });

  it('keeps the fields of an object before its first write alone, then what the run wrote over as it ends, with the rows of each object it read to its end', async () => {
    const { mark, run } = keeping();
    const contacts = [{ Id: '003000000000001AAA' }, { Id: '003000000000002AAA' }];
    const read = new RowsDigest();
    for (const { Id } of contacts) read.add(Id);

    run.rows('Contact', contacts.slice(0, 1));
    await run.beforeWrite('Contact');
    run.rows('Contact', contacts.slice(1));
    await run.beforeWrite('Contact');
    run.rows('Lead', [{ Id: '00Q000000000001AAA' }]);
    await run.beforeWrite('Lead');
    await run.ended([
      { objectApiName: 'Contact', masked: 2, unanswered: 0, done: true },
      { objectApiName: 'Lead', masked: 1, unanswered: 0, done: false },
    ]);

    expect(mark.mock.calls.map(([, change]) => change)).toEqual([
      { kind: 'masking', fields: ['Contact.Email', 'Contact.Phone'], run: 'run-1' },
      { kind: 'masking', fields: ['Lead.Email'], run: 'run-1' },
      {
        kind: 'masked',
        fields: ['Contact.Email', 'Contact.Phone', 'Lead.Email'],
        run: 'run-1',
        rows: { Contact: read.toString() },
        whole: ['Contact'],
      },
    ]);
  });

  it('names the set of a run in slices, or the run a resume carries on, and says none of its rows', async () => {
    const { mark, run } = keeping();

    run.rows('Lead', [{ Id: '00Q000000000001AAA' }]);
    await run.beforeWrite('Lead', 'set-1');
    await run.ended([{ objectApiName: 'Lead', masked: 1, unanswered: 0, done: true }], 'set-1');

    expect(mark.mock.calls.map(([, change]) => change)).toEqual([
      { kind: 'masking', fields: ['Lead.Email'], run: 'run-1', set: 'set-1' },
      { kind: 'masked', fields: ['Lead.Email'], run: 'run-1', set: 'set-1', whole: ['Lead'] },
      { kind: 'finished', of: 'set-1' },
    ]);
  });

  it('says a resume went through though it had nothing left to write, and not one stopped again', async () => {
    const done = { objectApiName: 'Contact', masked: 0, unanswered: 0, done: true };
    const nothingLeft = keeping();
    await nothingLeft.run.ended([done], 'run-0');
    expect(nothingLeft.mark.mock.calls.map(([, change]) => change)).toEqual([
      { kind: 'finished', of: 'run-0' },
    ]);

    const stopped = keeping();
    await stopped.run.beforeWrite('Lead', 'run-0');
    await stopped.run.ended(
      [done, { objectApiName: 'Lead', masked: 1, unanswered: 0, done: false }],
      'run-0',
    );
    // Refused before it counted what it had left.
    const refused = keeping();
    await refused.run.ended([], 'run-0');
    expect(refused.mark).not.toHaveBeenCalled();
    expect(stopped.mark.mock.calls.map(([, change]) => (change as { kind: string }).kind)).toEqual([
      'masking',
      'masked',
    ]);
  });

  it('says whole no object it held to a filter', async () => {
    const { mark, run } = keeping();
    run.reads('Contact', 'Id, Email', true);
    await run.beforeWrite('Contact');
    await run.ended([{ objectApiName: 'Contact', masked: 1, unanswered: 0, done: true }]);

    expect(mark.mock.calls.at(-1)?.[1]).toEqual({
      kind: 'masked',
      fields: ['Contact.Email'],
      run: 'run-1',
    });
  });

  it.each([
    ['of which it left records its snapshot holds no copy of', { notInSnapshot: 1 }],
    ['records of which were created once it had read past them', { createdDuring: 1 }],
    ['of which it could not tell whether any were', { createdUntold: true as const }],
    ['a record of which holds a value still', { values: { keep: 1 } }],
  ])('says whole no object %s', async (_what, left) => {
    const { mark, run } = keeping();
    await run.beforeWrite('Contact');
    await run.ended([{ objectApiName: 'Contact', masked: 1, unanswered: 0, done: true, ...left }]);

    expect(mark.mock.calls.at(-1)?.[1]).toEqual({
      kind: 'masked',
      fields: ['Contact.Email', 'Contact.Phone'],
      run: 'run-1',
    });
  });

  it('says nothing of it is left once the org refused every record it sent, and keeps nothing of a run that sent none', async () => {
    const refused = keeping();
    await refused.run.beforeWrite('Contact');
    await refused.run.ended([{ objectApiName: 'Contact', masked: 0, unanswered: 0, done: true }]);
    expect(refused.mark.mock.calls.at(-1)).toEqual([
      REGISTERED,
      { kind: 'unmasked', run: 'run-1' },
    ]);

    const none = keeping();
    await none.run.ended([{ objectApiName: 'Contact', masked: 0, unanswered: 0, done: true }]);
    expect(none.mark).not.toHaveBeenCalled();
  });
});

describe('erasedObjectsOfRun', () => {
  const outcome = {
    objects: [
      { objectApiName: 'Contact', done: 2 },
      { objectApiName: 'Lead', done: 0 },
    ],
  };

  it('names the objects it wrote records of', () => {
    expect(erasedObjectsOfRun(outcome, ['Contact', 'Lead'], false)).toEqual(['Contact']);
  });

  it('names every object it sent records of once it stopped part way, its last call unanswered', () => {
    expect(erasedObjectsOfRun(outcome, ['Contact', 'Lead'], true)).toEqual(['Contact', 'Lead']);
  });

  it('names none of one stopped before its first call', () => {
    expect(erasedObjectsOfRun({ objects: [] }, new Set(), true)).toEqual([]);
  });
});

describe('tellingWhatItSends', () => {
  it('adds each object as it is sent records of, before the org answers, and passes the call on', async () => {
    const sent = new Set<string>();
    const seen: string[][] = [];
    const session = {
      query: vi.fn(),
      update: vi.fn(async () => void seen.push([...sent])),
      destroy: vi.fn(async () => Promise.reject(new Error('socket hang up'))),
    };
    const telling = tellingWhatItSends(session as never, sent) as unknown as typeof session & {
      update(objectApiName: string, records: object[], condition: object): Promise<unknown>;
      destroy(objectApiName: string, ids: string[]): Promise<unknown>;
    };
    expect(telling.query).toBe(session.query);

    const condition = { unmodifiedSince: Date.parse('2026-10-22T14:00:00.000Z') };
    await telling.update('Contact', [{ Id: '003000000000001AAA' }], condition);
    await expect(telling.destroy('Lead', ['00Q000000000001AAA'])).rejects.toThrow('hang up');

    expect(seen).toEqual([['Contact']]);
    expect(session.update).toHaveBeenCalledWith(
      'Contact',
      [{ Id: '003000000000001AAA' }],
      condition,
    );
    expect([...sent]).toEqual(['Contact', 'Lead']);
  });
});
