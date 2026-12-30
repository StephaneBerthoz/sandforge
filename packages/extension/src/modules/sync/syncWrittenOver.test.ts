import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncExecutionResult } from '@sandforge/shared';

import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { contactId, writtenOverOrgs } from '../../test/writtenOverOrgs.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { restCallsOpen } from './inFlightCall.js';
import { nodeSyncRunCreations } from './SyncRunCreations.js';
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
    expect(syncLeftReads({ anonymize: true }, 'standard', updates)).toBe(4);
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

  describe('an upsert that goes on through REST with the rows XML does not carry', () => {
    const FIRST = '2026-12-01T08:00:00.000Z';
    const SECOND = '2026-12-01T08:05:00.000Z';
    const RUN = 'run-1';
    let folder: string;

    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), 'sync-two-sends-'));
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(FIRST) });
    });
    afterEach(() => {
      vi.useRealTimers();
      rmSync(folder, { recursive: true, force: true });
    });

    it('is named by both sends: a sweep of a run killed in the second looks through what each created', async () => {
      const orgs = writtenOverOrgs(1);
      const conn = orgs.target as never as Connection;
      const over = syncWrittenOver(conn, { anonymize: true }, undefined, () => {});
      // The first send is answered five minutes later; the second never is.
      const soap = orgs.target._transport as { httpRequest: (sent: { body: string }) => object };
      const { httpRequest } = soap;
      soap.httpRequest = (sent) => {
        vi.setSystemTime(Date.parse(SECOND));
        return httpRequest(sent);
      };
      const contacts = orgs.target.sobject as (name: string) => Record<string, unknown>;
      const wentOn = new Promise<void>((resolve) => {
        orgs.target.sobject = (name: string) => ({
          ...contacts(name),
          upsert: () => {
            resolve();
            return new Promise(() => {});
          },
        });
      });
      const recorder = nodeSyncRunCreations(folder).recorder({
        ...{ runId: RUN, configId: 'nightly', configName: 'Nightly' },
        ...{ sourceOrgId: '00D000000000001AAA', targetOrgId: '00D000000000002AAA' },
      });
      const writer = new BulkDataWriter({
        ...{ connection: conn, bulkExecutor: new BulkApiExecutor(10_000) },
        ...{ bulkManager: new BulkApiManager(), onProgress: () => {}, log: () => {} },
        retryConfig: { maxRetries: 1, initialDelay: 0, jitter: false },
        ...{ outOfFeed: over?.outOfFeed, calls: over?.watching(syncWriterCalls(recorder)) },
      });
      void writer.upsert(
        'Contact',
        'Key__c',
        [
          { Key__c: 'K-new', LastName: 'Lee' },
          { Key__c: 'K-odd', LastName: 'L\u0001ee' },
        ],
        200,
      );
      await wentOn;

      const run = await nodeSyncRunCreations(folder).get(RUN);
      if (run === undefined) throw new Error('no run in its file');
      // The sweep's own window, from the run's first write to its last.
      expect(run).toMatchObject({ firstWrittenAt: FIRST, lastWriteAt: SECOND });
      const call = { objectApiName: 'Contact', rows: 2, at: SECOND, firstAt: FIRST };
      expect(restCallsOpen(run)).toEqual([call]);
      // It broke instead: it stays named by both.
      recorder.broken?.('Contact', 2);
      await recorder.end({ status: 'failure' });
      const broke = await nodeSyncRunCreations(folder).get(RUN);
      expect(broke && restCallsOpen(broke)).toEqual([{ ...call, broke: true }]);
    });
  });
});
