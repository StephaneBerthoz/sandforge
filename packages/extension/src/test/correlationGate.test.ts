import { win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HANDLER_TYPES, PROBE, toTsPath, unique } from './correlationGate.js';

/*
 * What the gate needs no TypeScript program for. Its rules are proven on
 * probes, and the real tree walked, by `src/bridge/handlerErrorChannels*.test.ts`,
 * apart from the unit test runs.
 */
describe('correlationGate', () => {
  it('compares paths the way TypeScript writes them, on every platform', () => {
    // Checked on any runner: a real win32 path goes in, TypeScript's form
    // comes out. Without the normalisation this is exactly the comparison
    // that failed on windows-latest.
    expect(toTsPath(win32.join('D:\\a', 'src', 'bridge', 'handlers', 'HandlerTypes.ts'))).toBe(
      'D:/a/src/bridge/handlers/HandlerTypes.ts',
    );
    expect(HANDLER_TYPES).not.toContain('\\');
    expect(PROBE).not.toContain('\\');
  });

  it('lists each finding once, in order', () => {
    expect(unique(['b.ts:2', 'a.ts:1', 'b.ts:2'])).toEqual(['a.ts:1', 'b.ts:2']);
  });
});
