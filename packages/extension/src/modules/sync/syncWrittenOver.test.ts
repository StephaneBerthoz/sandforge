import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncExecutionResult } from '@sandforge/shared';

import { contactId, writtenOverOrgs } from '../../test/writtenOverOrgs.js';
import { syncLeftReads, syncWrittenOver } from './syncWrittenOver.js';

const result = (fields?: Record<string, string[]>): SyncExecutionResult =>
  ({
    status: 'success',
    objectResults: [],
    ...(fields ? { anonymization: { fields, saltFingerprint: 'f', saltSource: 'run' } } : {}),
  }) as unknown as SyncExecutionResult;

describe('syncWrittenOver', () => {
  it('is none for a run that writes the values of its source, whichever says so', () => {
    const conn = writtenOverOrgs().target as never as Connection;
    expect(syncWrittenOver(conn, {}, 'standard', () => {})).toBeUndefined();
    expect(syncWrittenOver(conn, { anonymize: false }, 'everything', () => {})).toBeUndefined();
    expect(syncWrittenOver(conn, {}, 'everything', () => {})).toBeDefined();
    const updates = [{ rows: 3, operation: 'update' }];
    expect(syncLeftReads({}, 'standard', updates)).toBe(0);
    expect(syncLeftReads({ anonymize: true }, 'standard', updates)).toBe(3);
  });

  it('notes what each call writes over, tells the run’s own hooks, and says what is left', async () => {
    const orgs = writtenOverOrgs(1);
    orgs.lines.push(contactId(1));
    const over = syncWrittenOver(
      orgs.target as never as Connection,
      { anonymize: true },
      undefined,
      () => {},
    );
    const own = { sending: vi.fn(() => undefined), answered: vi.fn() };
    const calls = over?.watching(own);
    const outcomes = [{ id: contactId(1), success: true, errors: [] }];
    calls?.answered('Contact', 'update', outcomes, [0]);
    expect(own.answered).toHaveBeenCalledWith('Contact', 'update', outcomes, [0], undefined);
    expect(await over?.said(result({ Contact: ['LastName'] }))).toMatchObject({
      anonymization: {
        historyLeft: [{ objectApiName: 'Contact', historyObject: 'ContactHistory', left: 1 }],
      },
    });
    // A short text it read may have held a value too: asked of as the fields it anonymized are.
    orgs.asked.length = 0;
    const texts = result({ Contact: ['Email'] });
    Object.assign(texts.anonymization ?? {}, { shortTexts: { Contact: ['LastName'] } });
    expect(await over?.said(texts)).toMatchObject({
      anonymization: { historyLeft: [{ left: 1 }] },
    });
    expect(orgs.asked.join()).toContain("'LastName'");
    const untold = result();
    expect(await over?.said(untold)).toBe(untold);
    const nothing = result({ Contact: ['Email'], Lead: [] });
    orgs.lines.length = 0;
    expect(await over?.said(nothing)).toBe(nothing);
    // A run that keeps nothing of its calls has hooks all the same.
    expect(over?.watching(undefined).sending('Contact', 'update', 1)).toBeUndefined();
  });
});
