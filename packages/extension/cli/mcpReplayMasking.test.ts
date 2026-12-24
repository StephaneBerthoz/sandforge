import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVERYTHING_ADDS, replayMaskingWords } from './anonymizationWords.js';
import {
  REPLAY_EVERYTHING_WORDS,
  replayMaskingFlags,
  replayMaskingLines,
  replayRefusedFirst,
} from './mcpReplayMasking.js';

const MASKED = { choices: { mask: true, owners: 'same' } };
const EVERYTHING = { choices: { mask: true, anonymizationMode: 'everything' } };

afterEach(() => vi.unstubAllEnvs());

describe('the masking of checkpoint_replay', () => {
  it('names what the mode adds in the words of the command, and that the person is asked', () => {
    expect(REPLAY_EVERYTHING_WORDS).toContain(EVERYTHING_ADDS);
    expect(REPLAY_EVERYTHING_WORDS).toContain('Ask the person using you');
  });

  it('writes mask and everything as their flags, and neither on the line of a verification', () => {
    expect(replayMaskingFlags({ dryRun: true })).toEqual([]);
    expect(replayMaskingFlags({ dryRun: true, mask: true })).toEqual(['--mask']);
    expect(replayMaskingFlags({ dryRun: false, anonymizeEverything: true })).toEqual([
      '--anonymize-everything',
    ]);
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    expect(replayMaskingFlags({ dryRun: true, mask: false })).toEqual(['--anonymize-everything']);
    expect(replayMaskingFlags({ verify: true })).toEqual([]);
  });

  it('refuses a key given as an argument without repeating it, and everything turned off', () => {
    const key = replayRefusedFirst({ key: 'a secret value' });
    expect(key).toContain('checkpoint_replay takes no key (key)');
    expect(key).not.toContain('a secret value');
    expect(replayRefusedFirst({ anonymizeEverything: false })).toContain(
      'anonymizeEverything takes true alone',
    );
    expect(replayRefusedFirst({ keyEnv: 'TEAM_KEY', anonymizeEverything: true })).toBeUndefined();
  });

  it('says what a replay masks from its answer, a dry run refused included, and nothing of one that wrote nothing', () => {
    const said = (words: string) => `This replay is masked. ${words}`;
    // Refused, a dry run still says what the replay would copy; the replay itself wrote nothing.
    expect(replayMaskingLines({ dryRun: true, mask: true }, 1, MASKED)[0]).toBe(
      said(replayMaskingWords('standard')),
    );
    expect(replayMaskingLines({ dryRun: false, mask: true }, 1, MASKED)).toEqual([]);
    // Partial, it wrote: what it copied is said, and no question is left to ask.
    expect(replayMaskingLines({ dryRun: false, anonymizeEverything: true }, 3, EVERYTHING)).toEqual(
      [said(replayMaskingWords('everything'))],
    );
    for (const answer of [undefined, 'text', {}, { choices: { mask: false } }]) {
      expect(replayMaskingLines({ dryRun: true }, 0, answer)).toEqual([]);
    }
    expect(replayMaskingLines({ verify: true }, 0, MASKED)).toEqual([]);
  });
});
