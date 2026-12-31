import { describe, expect, it } from 'vitest';

import { refusalsAnswered, type AnsweredByTheHandler } from './dataopsRefused.js';

const error = (payload: Record<string, unknown>): AnsweredByTheHandler => ({
  type: 'dataops:error',
  payload: { message: 'Why.', retryable: false, ...payload },
});
const wrote = (): boolean => true;
const wroteNone = (): boolean => false;

describe('refusalsAnswered', () => {
  it('gives the code and the words of a run the handler refused before its first write', () => {
    expect(refusalsAnswered(error({ code: 'MASKING_UNDER_WAY' }), wroteNone)).toEqual([
      { code: 'MASKING_UNDER_WAY', message: 'Why.' },
    ]);
  });

  it('gives when to come back, of a refusal that names it', () => {
    const retryAt = '2026-12-29T11:17:57Z';
    const code = 'RESTORE_CALL_UNDERWAY';
    expect(refusalsAnswered(error({ code, retryAt }), wroteNone)).toEqual([
      { code, message: 'Why.', retryAt },
    ]);
  });

  it('gives what else it was refused for, after the first', () => {
    const also = [{ code: 'EMAILS_NOT_ACCEPTED', message: 'Emails.' }, { code: 'NO_WORDS' }];
    expect(
      refusalsAnswered(error({ code: 'AUTOMATION_NOT_ACCEPTED', alsoRefused: also }), wroteNone),
    ).toEqual([
      { code: 'AUTOMATION_NOT_ACCEPTED', message: 'Why.' },
      { code: 'EMAILS_NOT_ACCEPTED', message: 'Emails.' },
    ]);
  });

  it('gives none of an answer that is no error, nor of a failure that names no reason', () => {
    expect(
      refusalsAnswered({ type: 'dataops:anonymize:response', payload: { code: 'X' } }, wroteNone),
    ).toEqual([]);
    for (const code of ['UNKNOWN', 'ANONYMIZE_ERROR', undefined])
      expect(refusalsAnswered(error({ code }), wroteNone)).toEqual([]);
    expect(refusalsAnswered({ type: 'dataops:error' }, wroteNone)).toEqual([]);
  });

  it('gives none of a run that wrote before it stopped', () => {
    const code = 'ORG_TEMPORARILY_UNREACHABLE';
    expect(refusalsAnswered(error({ code }), wrote)).toEqual([]);
    for (const counts of [
      { processed: 1, failed: 0 },
      { processed: 0, failed: 1 },
    ])
      expect(refusalsAnswered(error({ code, objects: [counts] }), wroteNone)).toEqual([]);
  });

  it('gives those of a run that only read back records an earlier run masked', () => {
    const objects = [{ processed: 4, alreadyMasked: 4, failed: 0 }];
    expect(refusalsAnswered(error({ code: 'SNAPSHOT_DAMAGED', objects }), wroteNone)).toHaveLength(
      1,
    );
  });

  it('takes the mute a refused masking held and gave back for no write of its records', () => {
    const refused = { code: 'SNAPSHOT_NOT_TAKEN', mutedAutomation: { released: true } };
    expect(refusalsAnswered(error(refused), wrote)).toHaveLength(1);
    // Past its count, what the org took may be a record of it.
    expect(refusalsAnswered(error({ ...refused, objects: [] }), wrote)).toEqual([]);
  });
});
