import type { MaskingWaiting } from '@sandforge/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultBackupStoreOf } from './backupStore.js';
import { awaitedLines, sayExpired } from './backupsLeft.js';
import { commandOf, typedWord } from './invocation.js';

const stopped: MaskingWaiting = {
  id: 'mask-1',
  templateId: 'tpl-gdpr-standard',
  templateName: 'GDPR',
  objects: ['Contact'],
  left: 12,
  resume: { objects: ['Contact'] },
};
const start = `${commandOf('dataops')} anonymize --org DEV`;

afterEach(() => vi.restoreAllMocks());

describe('the snapshots a masking that did not end reads to go on', () => {
  it('are said as the retention leaves them, with the lines that end it, and nothing more of one deleted', () => {
    const said: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      said.push(String(chunk));
      return true;
    });
    const say = sayExpired('/tmp/of my own');

    say({ operationId: 'mask-1-snapshot', days: 30, orgId: 'DEV', awaitedBy: stopped });
    const left = said.splice(0).join('');
    expect(left).toContain('snapshot mask-1-snapshot, is past the retention of 30 day(s)');
    const store = `--store ${typedWord('/tmp/of my own')}`;
    expect(left).toContain(
      `to mask the rest: ${start} --template tpl-gdpr-standard --object Contact ${store} --resume\n`,
    );
    expect(left).toContain(`to give it up:    ${start} --abandon mask-1 ${store}\n`);

    say({ operationId: 'old', days: 30 });
    expect(said).toEqual([expect.stringMatching(/^deleted snapshot old: past the retention/)]);
  });

  it('are given with a refusal the lines that end each, the default store unnamed, and none of another refusal', () => {
    const lines = awaitedLines({ awaitedBy: [stopped] }, 'DEV', defaultBackupStoreOf());
    expect(lines.join('\n')).toContain('--object Contact --resume');
    expect(lines.join('\n')).not.toContain('--store');
    expect(awaitedLines({ code: 'BACKUP_BUSY' }, 'DEV', defaultBackupStoreOf())).toEqual([]);
    expect(awaitedLines(undefined, 'DEV', defaultBackupStoreOf())).toEqual([]);
  });
});
