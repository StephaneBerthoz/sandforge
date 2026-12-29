import { describe, expect, it, vi } from 'vitest';
import { answerBackupExport } from './backupExportAnswer.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

const FILE = '/home/me/exports/acme.json';

/** Answer an export with how its save went: the messages posted, and what the log keeps. */
function answered(saved: Parameters<typeof answerBackupExport>[3]): {
  messages: Array<{ type: string; payload: Record<string, unknown> }>;
  logged: string;
} {
  const postToWebview = vi.fn();
  const log = vi.fn();
  const deps = { broker: { postToWebview }, log, nextId: () => 'm-1' } as unknown as HandlerDeps;
  const msg = {
    id: 'export-1',
    type: 'backup:export',
    timestamp: 0,
    payload: { orgId: 'org-1', operationId: 'backup-1' },
  } as unknown as InboundRequest;
  answerBackupExport(deps, msg, 'backup-1', saved);
  return {
    messages: postToWebview.mock.calls.map(([message]) => message),
    logged: log.mock.calls.flat().join('\n'),
  };
}

describe('answerBackupExport', () => {
  it('says where the file went and what it holds, and leaves its place out of the log', () => {
    const objects = [{ objectApiName: 'Account', records: 3 }];

    const { messages, logged } = answered({ status: 'saved', path: FILE, result: objects });

    expect(messages).toEqual([
      expect.objectContaining({
        type: 'backup:export:result',
        payload: { operationId: 'backup-1', status: 'saved', path: FILE, objects },
      }),
    ]);
    expect(logged).toContain('saved');
    expect(logged).not.toContain('acme.json');
  });

  it('says a dialog dismissed as such, never as a failure', () => {
    expect(answered({ status: 'cancelled' }).messages).toEqual([
      expect.objectContaining({
        type: 'backup:export:result',
        payload: { operationId: 'backup-1', status: 'cancelled' },
      }),
    ]);
  });

  it('sends a disk that refused the file as an error the page has words for', () => {
    const { messages } = answered({
      status: 'error',
      message: 'ENOSPC: no space left on device, write',
      why: 'full',
      path: FILE,
    });

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'SAVE_REFUSED' },
    });
  });
});
