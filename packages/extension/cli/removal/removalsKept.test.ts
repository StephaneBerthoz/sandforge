import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writtenEarlier } from '../../src/test/writtenBy.js';
import { removalsKept } from './removalsKept.js';

const RUN = 'sandforge-seed-40b6a661-932c-4ae8-a39f-a25d6d3fae54';
let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-removals-'));
  file = join(dir, 'seed.removals.json');
  copyFileSync(writtenEarlier('seedSummaryRemovals'), file);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('what the removals of a run did, kept beside its summary', () => {
  it('is read as 1.94.0 wrote it', () => {
    expect(removalsKept(file, RUN)).toMatchObject({
      state: { undo: { deleted: 6 }, removalLeft: [] },
    });
  });

  it('is none where there is no file, and of another run told so', () => {
    expect(removalsKept(join(dir, 'none.json'), RUN)).toEqual({ none: true });
    expect(removalsKept(file, 'sandforge-seed-other')).toEqual({ ofAnother: true });
  });

  it('is never taken for none once it does not read: what does not is named', () => {
    const kept = readFileSync(file, 'utf8');
    writeFileSync(file, kept.replace('"deleted": 6', '"deleted": "six"'));
    expect(removalsKept(file, RUN)).toEqual({
      unread: expect.stringMatching(
        /^does not read as what earlier removals did \(undo\.deleted: /,
      ),
    });
    writeFileSync(file, kept.slice(0, 90));
    expect(removalsKept(file, RUN)).toEqual({
      unread: 'does not read as what earlier removals did: it is not JSON.',
    });
    mkdirSync(join(dir, 'folder.json'));
    expect(removalsKept(join(dir, 'folder.json'), RUN)).toEqual({
      unread: expect.stringMatching(/^cannot be read: /),
    });
  });
});
