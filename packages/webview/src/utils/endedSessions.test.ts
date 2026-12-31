import { describe, it, expect } from 'vitest';
import '../i18n';
import i18n from 'i18next';
import { endedSessionOrg, noteEndedSession } from './endedSessions';
import { panelRefusalWords } from './runCheckpoint';

describe('the org a sentence of an ended session is of', () => {
  const words = (code: string, payload: Record<string, unknown>) =>
    panelRefusalWords(code, payload, (key, options) => i18n.t(key, options)) ?? null;

  it('is the one the error named, as its words are given', () => {
    const said = words('ORG_AUTH_EXPIRED', { orgId: 'org-1' });

    expect(said).not.toBeNull();
    expect(endedSessionOrg(said)).toBe('org-1');
  });

  it('is unknown of an error that names none, of another failure and of no error', () => {
    noteEndedSession('A session ended, and its org is not said.', undefined);
    noteEndedSession('A session ended, and its org is not said.', '');

    expect(endedSessionOrg('A session ended, and its org is not said.')).toBeUndefined();
    expect(endedSessionOrg(words('SCRATCH_ORG_EXPIRED', { orgId: 'org-2' }))).toBeUndefined();
    expect(endedSessionOrg(null)).toBeUndefined();
  });
});
