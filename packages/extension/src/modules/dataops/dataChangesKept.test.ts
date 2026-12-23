import { describe, expect, it, vi } from 'vitest';
import {
  MaskingKept,
  dataChangeOrgOfRegistry,
  erasedObjectsOfRun,
  keepDataChange,
  keepMaskingUndone,
  maskedFieldsOfRun,
  maskingUndoneBy,
} from './dataChangesKept.js';
import type { BackupSet, BackupSlice } from './slices/backupSet.js';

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

  it('keeps the fields of an object before its first write alone, then what the run wrote over as it ends', async () => {
    const { mark, run } = keeping();

    await run.beforeWrite('Contact');
    await run.beforeWrite('Contact');
    await run.beforeWrite('Lead');
    await run.ended([
      { objectApiName: 'Contact', masked: 3, unanswered: 0 },
      { objectApiName: 'Lead', masked: 0, unanswered: 0 },
    ]);

    expect(mark.mock.calls.map(([, change]) => change)).toEqual([
      { kind: 'masking', fields: ['Contact.Email', 'Contact.Phone'], run: 'run-1' },
      { kind: 'masking', fields: ['Lead.Email'], run: 'run-1' },
      { kind: 'masked', fields: ['Contact.Email', 'Contact.Phone'], run: 'run-1' },
    ]);
  });

  it('names the set of a run in slices', async () => {
    const { mark, run } = keeping();

    await run.beforeWrite('Lead', 'set-1');
    await run.ended([{ objectApiName: 'Lead', masked: 1, unanswered: 0 }], 'set-1');

    expect(mark.mock.calls.map(([, change]) => change)).toEqual([
      { kind: 'masking', fields: ['Lead.Email'], run: 'run-1', set: 'set-1' },
      { kind: 'masked', fields: ['Lead.Email'], run: 'run-1', set: 'set-1' },
    ]);
  });

  it('says nothing of it is left once the org refused every record it sent, and keeps nothing of a run that sent none', async () => {
    const refused = keeping();
    await refused.run.beforeWrite('Contact');
    await refused.run.ended([{ objectApiName: 'Contact', masked: 0, unanswered: 0 }]);
    expect(refused.mark.mock.calls.at(-1)).toEqual([
      REGISTERED,
      { kind: 'unmasked', run: 'run-1' },
    ]);

    const none = keeping();
    await none.run.ended([{ objectApiName: 'Contact', masked: 0, unanswered: 0 }]);
    expect(none.mark).not.toHaveBeenCalled();
  });
});

describe('maskingUndoneBy', () => {
  const slice = (index: number, state: BackupSlice['state']): BackupSlice =>
    ({ index, state, rows: 1 }) as BackupSlice;
  const setOf = (kind: BackupSet['kind'], slices: BackupSlice[]): BackupSet =>
    ({ setId: 'set-1', kind, objects: [{ objectApiName: 'Contact', slices }] }) as BackupSet;

  it('is the run whose own snapshot was written back, and none for a backup of another kind', () => {
    expect(maskingUndoneBy({ operationId: 'run-1-snapshot' })).toBe('run-1');
    expect(maskingUndoneBy({ operationId: 'backup-1' })).toBeUndefined();
  });

  it('is the set once every slice taken is written back, whatever the restore named', () => {
    const undone = setOf('masking', [
      slice(1, 'restored'),
      slice(2, 'restored'),
      slice(3, 'pending'),
    ]);
    expect(maskingUndoneBy({ operationId: 'set-1-s0002', set: undone })).toBe('set-1');
  });

  it('is none while a slice still holds what the masking wrote, nor of a backup in slices', () => {
    const left = setOf('masking', [slice(1, 'restored'), slice(2, 'masked')]);
    expect(maskingUndoneBy({ operationId: 'set-1-s0001', set: left })).toBeUndefined();
    const backup = setOf('backup', [slice(1, 'restored')]);
    expect(maskingUndoneBy({ operationId: 'set-1', set: backup })).toBeUndefined();
  });

  it('is kept beside the checkpoints of the org, and what could not be kept is said', async () => {
    const mark = vi.fn().mockResolvedValue(undefined);
    await keepMaskingUndone(
      { registered: REGISTERED },
      { operationId: 'run-1-snapshot' },
      () => undefined,
      mark,
    );
    await keepMaskingUndone(
      { registered: REGISTERED },
      { operationId: 'backup-1' },
      () => undefined,
      mark,
    );
    expect(mark.mock.calls).toEqual([[REGISTERED, { kind: 'unmasked', run: 'run-1' }]]);

    const log = vi.fn();
    await keepMaskingUndone({}, { operationId: 'run-1-snapshot' }, log, mark);
    expect(log.mock.calls).toEqual([
      [
        "[WARN] dataops:rollback of run-1: not kept beside the org's checkpoints (no " +
          'Organization Id is known of the org): a rewind to one taken before the masking still ' +
          'reads its fields as masked',
      ],
    ]);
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

  it('names every object it was to write once it stopped part way, its last call unanswered', () => {
    expect(erasedObjectsOfRun(outcome, ['Contact', 'Lead'], true)).toEqual(['Contact', 'Lead']);
  });
});
