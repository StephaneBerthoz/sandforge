import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SINCE,
  T0,
  clock,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  undone,
  type Taken,
} from '../../src/test/rewindTestOrg.js';
import {
  EMAIL,
  EMAIL_OBJECTS,
  EmailOrg,
  RELATION,
  anEmail,
  goneForGood,
  sendsAnEmail,
} from '../../src/test/rewindEmailOrg.js';
import { rewindLines, undoLines } from '../sandforge-checkpoint.js';

vi.mock('../../src/core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Salesforce deletes the task an email names with the email. The rewind that
 * deleted both said the task `deleted since the preview`, and the undo of one
 * that had made them again `deleted since the rewind`, though nobody else had
 * touched the org.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

const CHECKPOINT = { checkpointId: 'ck-1', name: 'Before UAT', ignoredFields: [] };
const SENT = { checkpointId: 'ck-1', passes: 1, apiRequests: { used: 3, leftToday: 90 } };

/** The lines of the rewind of `t`, once previewed, and its id. */
async function rewind(
  t: Taken,
  request: NonNullable<Parameters<typeof rewound>[2]>['request'] = {},
): Promise<{ said: string; rewindId: string }> {
  const result = resultOf(await rewound(t, (await previewed(t)).previewId, { request }));
  expect(result.status).toBe('success');
  const lines = rewindLines('DEV-SB', CHECKPOINT, { ...result, ...SENT });
  return { said: lines.join('\n'), rewindId: result.rewindId };
}

/** The lines of the undo of the rewind `rewindId`. */
async function undo(t: Taken, rewindId: string): Promise<string> {
  const result = await undone(t, rewindId);
  expect(result.status).toBe('success');
  return undoLines('DEV-SB', CHECKPOINT, { ...result, ...SENT, residual: [] }).join('\n');
}

const emailTaken = async (): Promise<Taken> => {
  const t = await taken(anEmail, new EmailOrg(), EMAIL_OBJECTS);
  clock.now = SINCE;
  return t;
};

/** No line says someone deleted what the act deleted itself. */
function saysNobodyDeleted(said: string): void {
  expect(said).not.toContain('gone already');
  expect(said).not.toContain('deleted since the preview');
  expect(said).not.toContain('deleted since the rewind');
}

describe('the lines of a rewind over an email and its task made since', () => {
  it('count both deleted, the task with the record it hangs from, then both brought back', async () => {
    const t = await emailTaken();
    sendsAnEmail(t.org);

    const { said, rewindId } = await rewind(t);

    // The email, its relation and its task.
    expect(said).toContain('deleted 3 record(s) added since the checkpoint');
    expect(said).toContain(', 2 of them with the record they hang from');
    saysNobodyDeleted(said);

    const undoing = await undo(t, rewindId);
    expect(undoing).toContain(
      'brought back 3 record(s) the rewind deleted, 2 of them with the record they hang from',
    );
    saysNobodyDeleted(undoing);
  });
});

describe('the lines of the undo of a rewind that made an email again', () => {
  it('count its tasks among those it deleted', async () => {
    const t = await emailTaken();
    goneForGood(t, ['Task', RELATION, EMAIL]);
    const { rewindId } = await rewind(t, { acceptRecreate: true });

    const said = await undo(t, rewindId);

    // The email, its three relations and its two tasks.
    expect(said).toContain('deleted again 6 record(s) the rewind made again');
    saysNobodyDeleted(said);
  });
});
