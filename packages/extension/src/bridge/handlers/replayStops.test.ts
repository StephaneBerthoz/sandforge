import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FrozenReplayRequest } from '@sandforge/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { markDataChange } from '../../modules/checkpoint/dataChangeMarks.js';
import { organizationKey } from '../../modules/checkpoint/OrgCheckpointStore.js';
import type { ReplayPredatesInput } from '../../modules/checkpoint/replay/replayPredates.js';
import { replayStopOf, type ReplayStops } from './replayStops.js';

/*
 * What stops a replay read whole: what DataOps masked in its checkpoint's
 * org since, from the marks of a folder of the test's own, and the objects
 * of its conversion no org classified.
 */

const SOURCE = '00D000000000001AAA';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A replay of one contact and one case, of which no org said the classification. */
function replayOf(root: string): Omit<ReplayPredatesInput, 'accepted'> {
  return {
    folder: {
      dir: join(root, organizationKey(SOURCE), 'ck-20261120-100000-a1b2'),
      organizationId: organizationKey(SOURCE),
    },
    checkpoint: {
      name: 'Before demo',
      readFrom: '2026-11-20T10:00:00.000Z',
      org: { organizationId: SOURCE, username: 'dev@example.com.dev1', tier: 'sandbox' },
      objects: [{ objectApiName: 'Contact', fields: ['Id', 'Title'] }],
    },
    choices: { mask: true },
    target: { name: 'UAT', organizationId: '00D000000000002AAA' },
    converted: {
      conversion: {
        dataset: {
          objects: [
            {
              objectApiName: 'Contact',
              records: [{ referenceId: 'Contact-1', fields: { Title: 'CFO' } }],
            },
          ],
        },
        summary: {
          masked: {
            fields: [],
            classification: {
              checkpoint: [],
              target: [],
              detectorOnly: [
                { object: 'Case', reason: 'QUERY_TIMEOUT' },
                { object: 'Contact', reason: 'QUERY_TIMEOUT' },
              ],
            },
          },
        },
      },
      target: { describes: new Map() },
    },
  } as unknown as Omit<ReplayPredatesInput, 'accepted'>;
}

function newRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-replay-stops-'));
  dirs.push(dir);
  return dir;
}

const REQUEST = {} as FrozenReplayRequest;
const accepting = (...objects: string[]): FrozenReplayRequest => ({
  ...REQUEST,
  acceptUnreadClassification: objects,
});

describe('replayStopOf', () => {
  it('stops a load for the objects no one accepted by name, and says it of a preview without stopping it', async () => {
    const input = replayOf(newRoot());

    expect(await replayStopOf({}, input, accepting('CASE'), 'load', undefined)).toEqual({
      code: 'CLASSIFICATION_UNREAD',
      message: expect.stringMatching(
        /^The checkpoint keeps no classification of these objects, and UAT did not say .* of Contact \(QUERY_TIMEOUT\)\..*--accept-unread-classification Contact\. Nothing was written\.$/,
      ),
      params: { target: 'UAT', objects: 'Contact' },
    });

    const previewed: ReplayStops = {};
    expect(await replayStopOf(previewed, input, REQUEST, 'preview', undefined)).toBeUndefined();
    expect(previewed.classificationRefused).toMatchObject({
      code: 'CLASSIFICATION_UNREAD',
      params: { objects: 'Case, Contact' },
    });

    const accepted: ReplayStops = {};
    const both = accepting('Case', 'Contact');
    expect(await replayStopOf(accepted, input, both, 'preview', undefined)).toBeUndefined();
    expect(await replayStopOf({}, input, both, 'load', undefined)).toBeUndefined();
    expect(accepted).toEqual({ changedSince: undefined });
  });

  it('asks nothing of a replay it refuses for what DataOps masked since', async () => {
    const root = newRoot();
    await markDataChange(SOURCE, { kind: 'masked', fields: ['Contact.Title'] }, { root });
    const confirmUnreadClassification = vi.fn(async () => true);
    const window = { confirmUnreadClassification };

    const stop = await replayStopOf({}, replayOf(root), REQUEST, 'load', window);

    expect(stop?.code).toBe('REWIND_PREDATES_ERASURE');
    expect(confirmUnreadClassification).not.toHaveBeenCalled();

    const goes = { ...REQUEST, acceptUnmask: true };
    expect(await replayStopOf({}, replayOf(root), goes, 'load', window)).toBeUndefined();
    expect(confirmUnreadClassification).toHaveBeenCalledOnce();
  });
});
