import type { Connection } from 'jsforce';
import { describe, expect, it, vi } from 'vitest';

import { BackupNotWholeError, endedBeforeDone } from '../../modules/dataops/backupErrors.js';
import { everyRow } from './wholeSnapshot.js';

/** An org that answers its rows page after page, the last one without its `done` when `cut`. */
function org(pages: string[][], cut = false): Pick<Connection, 'query' | 'queryMore'> {
  const page = (n: number) => ({
    done: n === pages.length - 1 && !cut,
    records: (pages[n] ?? []).map((Id) => ({ Id })),
    ...(n < pages.length - 1 ? { nextRecordsUrl: String(n + 1) } : {}),
  });
  return {
    query: vi.fn(async () => page(0)),
    queryMore: vi.fn(async (url: string) => page(Number(url))),
  } as unknown as Pick<Connection, 'query' | 'queryMore'>;
}

describe('everyRow', () => {
  it('reads page after page to the last, through the recycle bin when asked', async () => {
    const conn = org([['a', 'b'], ['c']]);
    expect(await everyRow(conn, 'SELECT Id FROM Contact', true, 'Contact')).toEqual([
      { Id: 'a' },
      { Id: 'b' },
      { Id: 'c' },
    ]);
    expect(conn.query).toHaveBeenCalledWith(
      'SELECT Id FROM Contact',
      expect.objectContaining({ scanAll: true, autoFetch: false }),
    );
  });

  it('keeps no part of a read the org stopped answering, which may be asked again', async () => {
    const read = everyRow(org([['a'], ['b']], true), 'SELECT Id FROM Contact', false, 'Contact');
    await expect(read).rejects.toBeInstanceOf(BackupNotWholeError);
    await expect(read).rejects.toMatchObject({
      message: endedBeforeDone('Contact', 2).message,
      retryable: true,
    });
  });
});
