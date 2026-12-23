import { describe, it, expect, vi } from 'vitest';
import { readAtCommonVersion } from './commonVersion';

/** What `GET /services/data` answers: every version the org serves, oldest first. */
function serving(from: number, to: number): Array<{ label: string; url: string; version: string }> {
  const versions = [];
  for (let v = from; v <= to; v += 1) {
    versions.push({ label: `Release ${v}`, url: `/services/data/v${v}.0`, version: `${v}.0` });
  }
  return versions;
}

/** A connection stored at `stored`, whose org serves up to `newest`, or does not say. */
function org(stored: string, newest?: number) {
  return {
    version: stored,
    request: vi.fn((url: string) =>
      newest !== undefined && url === '/services/data'
        ? Promise.resolve(serving(31, newest))
        : Promise.reject(new Error('read ECONNRESET')),
    ),
  };
}

describe('readAtCommonVersion', () => {
  it('reads both orgs at the newest version both serve, where the lower of two stale stored versions hid what later ones add', async () => {
    // Added by username and password, the source was stored at 62.0; the
    // target was imported before the last release. Both run 66.0.
    const source = org('62.0', 66);
    const target = org('65.0', 66);

    expect(await readAtCommonVersion(source, target)).toBe('66.0');
    expect([source.version, target.version]).toEqual(['66.0', '66.0']);
    expect(source.request.mock.calls).toEqual([['/services/data']]);
    expect(target.request.mock.calls).toEqual([['/services/data']]);
  });

  it('reads two orgs on two releases at the newest the older one serves, whichever it is', async () => {
    const preview = org('66.0', 67);
    const current = org('66.0', 66);

    expect(await readAtCommonVersion(preview, current)).toBe('66.0');
    expect([preview.version, current.version]).toEqual(['66.0', '66.0']);

    const older = org('60.0', 65);
    const newer = org('66.0', 66);
    expect(await readAtCommonVersion(newer, older)).toBe('65.0');
    expect([newer.version, older.version]).toEqual(['65.0', '65.0']);
  });

  it('keeps the stored version of an org that does not say what it serves, one it served when it was added', async () => {
    const source = org('66.0', 66);
    const target = org('64.0');

    expect(await readAtCommonVersion(source, target)).toBe('64.0');
    expect([source.version, target.version]).toEqual(['64.0', '64.0']);
  });

  it('changes nothing when a version does not read as one, and says the first', async () => {
    const source = org('67.0');
    const target = org('');

    expect(await readAtCommonVersion(source, target)).toBe('67.0');
    expect([source.version, target.version]).toEqual(['67.0', '']);
  });
});
