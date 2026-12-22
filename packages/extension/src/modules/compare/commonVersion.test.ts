import { describe, it, expect } from 'vitest';
import { readAtCommonVersion } from './commonVersion';

describe('readAtCommonVersion', () => {
  it('reads both orgs at the lower of their two versions, whichever holds it', () => {
    const source = { version: '67.0' };
    const target = { version: '66.0' };

    expect(readAtCommonVersion(source, target)).toBe('66.0');
    expect(source.version).toBe('66.0');
    expect(target.version).toBe('66.0');

    const added = { version: '62.0' };
    const imported = { version: '66.0' };
    expect(readAtCommonVersion(imported, added)).toBe('62.0');
    expect([imported.version, added.version]).toEqual(['62.0', '62.0']);
  });

  it('leaves two orgs at one version as they are', () => {
    const source = { version: '66.0' };
    const target = { version: '66.0' };

    expect(readAtCommonVersion(source, target)).toBe('66.0');
    expect([source.version, target.version]).toEqual(['66.0', '66.0']);
  });

  it('changes nothing when a version does not read as one, and says the first', () => {
    const source = { version: '67.0' };
    const target = { version: '' };

    expect(readAtCommonVersion(source, target)).toBe('67.0');
    expect([source.version, target.version]).toEqual(['67.0', '']);
  });
});
