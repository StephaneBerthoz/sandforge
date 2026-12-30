import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { MaskingEndedShort, MaskingStopped } from '@sandforge/shared';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { maskingEndedShortWords, maskingStoppedWords, readMaskingStopped } from './maskingStopped';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});

const STOPPED: MaskingStopped = {
  org: 'DevSandbox',
  cause: 'session',
  masked: 200,
  nothingToMask: 1,
  left: [{ objectApiName: 'Lead', records: 630 }],
  resume: { id: 'run-1', savedAt: '2026-12-28T10:00:00.000Z' },
};

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('maskingStoppedWords', () => {
  it('says why the masking stopped, what it masked, what held nothing, what is left and how to go on', async () => {
    expect(maskingStoppedWords({ maskingStopped: STOPPED }, t)).toBe(
      'The masking of DevSandbox stopped: the session with the org has expired. 200 records ' +
        'masked. 1 held nothing to mask. 630 keep their original values (Lead 630). Reconnect ' +
        'the org on the Organizations page: Resume then masks only what is left.',
    );

    await i18n.changeLanguage('fr');
    expect(maskingStoppedWords({ maskingStopped: STOPPED }, t)).toBe(
      "Le masquage de DevSandbox s'est arrêté : la session avec l'org a expiré. 200 " +
        "enregistrements masqués. 1 n'avait rien à masquer. 630 gardent leurs valeurs " +
        "d'origine (Lead 630). Reconnectez l'org depuis la page Organisations : « Reprendre » ne " +
        'masque ensuite que ce qui reste.',
    );
  });

  it('says apart the records masked in part and the fields they keep, and not as left', async () => {
    const inPart = [
      { objectApiName: 'Lead', records: 30, fields: [{ field: 'Email', records: 30 }] },
    ];
    const stopped = { ...STOPPED, butForAField: 30, inPart };
    expect(maskingStoppedWords({ maskingStopped: stopped }, t)).toContain(
      '200 records masked. 30 records masked in part: Email kept. 1 held nothing to mask. 600 ' +
        'keep their original values (Lead 600).',
    );
    await i18n.changeLanguage('fr');
    expect(maskingStoppedWords({ maskingStopped: stopped }, t)).toContain(
      '30 enregistrements masqués en partie : ils gardent Email.',
    );
  });

  it('says of the records left how many have their text redacted already', async () => {
    const stopped = { ...STOPPED, textsAlone: 200 };
    expect(maskingStoppedWords({ maskingStopped: stopped }, t)).toContain(
      '(Lead 630). 200 of them have their text redacted already, their other values as they were.',
    );
    await i18n.changeLanguage('fr');
    expect(maskingStoppedWords({ maskingStopped: { ...stopped, textsAlone: 1 } }, t)).toContain(
      "(Lead 630). 1 d'entre eux a déjà son texte caviardé, ses autres valeurs telles qu'elles",
    );
  });

  it('says of the records left how many may be masked, the answer to their update lost', async () => {
    const stopped = { ...STOPPED, mayBeMasked: 200 };
    expect(maskingStoppedWords({ maskingStopped: stopped }, t)).toContain(
      '(Lead 630). 200 of them may be masked all the same: the answer to their update was lost.',
    );
    await i18n.changeLanguage('fr');
    expect(maskingStoppedWords({ maskingStopped: { ...stopped, mayBeMasked: 1 } }, t)).toContain(
      "(Lead 630). 1 d'entre eux est peut-être masqué tout de même : la réponse à sa mise à jour",
    );
  });

  it('says of the records left how many someone changed while their update waited to go again', () => {
    expect(
      maskingStoppedWords({ maskingStopped: { ...STOPPED, changedMeanwhile: 2 } }, t),
    ).toContain(
      '(Lead 630). 2 of them were left as someone changed them while their update waited to go again.',
    );
  });

  it('quotes what the network or the org said, its full stop once, and offers no Resume of a run none was kept of', () => {
    const unkept = { ...STOPPED, resume: undefined };
    const refused = maskingStoppedWords(
      {
        maskingStopped: {
          ...unkept,
          cause: 'refused',
          said: 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access.',
          duplicatesUnread: true,
        },
      },
      t,
    );
    expect(refused).toContain(
      'stopped: UNABLE_TO_LOCK_ROW: unable to obtain exclusive access. 200',
    );
    expect(refused).toContain('duplicate rules wrote meanwhile could not be read');
    expect(refused).not.toContain('Resume');

    const network = maskingStoppedWords(
      { maskingStopped: { ...STOPPED, cause: 'network', said: 'socket hang up' } },
      t,
    );
    expect(network).toContain('could not be reached (socket hang up)');
    expect(network).toContain('Resume masks only what is left.');
  });

  it('says nothing of an error that is no stopped masking, nor of one whose counts do not read', () => {
    expect(maskingStoppedWords({ message: 'refused' }, t)).toBeUndefined();
    expect(readMaskingStopped(null)).toBeUndefined();
    expect(readMaskingStopped({ maskingStopped: { ...STOPPED, masked: '200' } })).toBeUndefined();
    expect(readMaskingStopped({ maskingStopped: { ...STOPPED, cause: 'other' } })).toBeUndefined();
    expect(readMaskingStopped({ maskingStopped: STOPPED })).toBe(STOPPED);
  });
});

describe('maskingEndedShortWords', () => {
  const ENDED: MaskingEndedShort = {
    why: 'ended',
    org: 'DevSandbox',
    masked: 1298,
    nothingToMask: 0,
    left: [
      { objectApiName: 'Lead', records: 1 },
      { objectApiName: 'Contact', records: 1 },
    ],
    refusal: { objectApiName: 'Lead', said: 'Company is required.' },
  };

  it('says what a masking left, and the first refusal in the words of the org', async () => {
    expect(maskingEndedShortWords(ENDED, t)).toBe(
      'The masking of DevSandbox ended. 1,298 records masked. 2 keep their original values ' +
        '(Lead 1 and Contact 1). The org said, of Lead: Company is required.',
    );
    await i18n.changeLanguage('fr');
    const said = maskingEndedShortWords({ ...ENDED, why: 'cancelled' }, t);
    expect(said).toContain('Vous avez arrêté le masquage de DevSandbox avant la fin.');
    expect(said).toContain("2 gardent leurs valeurs d'origine");
  });

  it('says of records all masked in part which fields they keep, where it said none was masked', () => {
    const fields = ['Description', 'LastName', 'Email'].map((field) => ({ field, records: 8 }));
    const ended: MaskingEndedShort = {
      ...ENDED,
      masked: 0,
      left: [{ objectApiName: 'Lead', records: 8 }],
      butForAField: 8,
      inPart: [{ objectApiName: 'Lead', records: 8, fields }],
      refusal: undefined,
    };
    expect(maskingEndedShortWords(ended, t)).toBe(
      'The masking of DevSandbox ended. 8 records masked in part: Description, LastName and ' +
        'Email kept.',
    );
  });

  it('says the sets the duplicate rules wrote, or else the items they added', () => {
    const ended = { ...ENDED, refusal: undefined };
    const said = (more: Partial<MaskingEndedShort>): string =>
      maskingEndedShortWords({ ...ended, why: 'apiLimit', left: [], ...more }, t);
    expect(said({})).toContain('nearly all its API requests of the day');
    expect(said({ duplicateSets: 2 })).toContain('wrote 2 duplicate record sets');
    expect(said({ duplicateItems: 1 })).toContain('added 1 item to duplicate record sets');
  });
});
