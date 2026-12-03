import { describe, expect, it, vi } from 'vitest';
import {
  dataChangeOrgOfRegistry,
  erasedObjectsOfRun,
  keepDataChange,
  maskedFieldsOfRun,
} from './dataChangesKept.js';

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
