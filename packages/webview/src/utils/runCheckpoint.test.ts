import { describe, expect, it } from 'vitest';
import type { ConnectionFacts, RunCheckpointEstimate, RunCheckpointTaken } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import {
  CERTIFICATE_REFUSED,
  CERTIFICATE_REFUSED_SAID,
  SESSION_ENDED,
  SESSION_ENDED_SAID,
} from '../test/orgNotReached';
import {
  checkpointRefusalWords,
  codedErrorWords,
  panelRefusalWords,
  runCheckpointEstimateOf,
  runCheckpointOf,
  takenOrDeleted,
} from './runCheckpoint';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options);

const TAKEN: RunCheckpointTaken = {
  state: 'taken',
  checkpointId: 'ck-20261101-101540-a1b2',
  name: 'Before Forge run 2026-11-01 10:15 UTC',
  takenAt: '2026-11-01T10:15:40.000Z',
  expiresAt: '2026-11-08T10:15:40.000Z',
  objects: ['Account', 'Contact'],
  records: 38,
  bytes: 2_100_000,
  requests: 66,
  added: [],
  notHeld: [{ objectApiName: 'FeedItem', reason: 'Chatter posts are never held.' }],
};

const PLANNED: RunCheckpointEstimate = {
  state: 'planned',
  estimate: {
    records: 38,
    apiRequests: 68,
    apiRequestsLeft: 14_000,
    seconds: 44,
    bytes: 2_200_000,
  },
  objects: ['Account'],
  added: [],
  notHeld: [],
  keepDays: 7,
};

describe('codedErrorWords', () => {
  it('says an org not reached, and a session that ended after what was not done', () => {
    expect(codedErrorWords(CERTIFICATE_REFUSED, t)).toBe(CERTIFICATE_REFUSED_SAID);
    expect(codedErrorWords(SESSION_ENDED, t)).toBe(SESSION_ENDED_SAID);
  });

  it('says nothing of an error with no words of the panel, whatever it holds', () => {
    for (const payload of [
      undefined,
      null,
      'CERTIFICATE_NOT_TRUSTED',
      {},
      { code: 7, message: 'no' },
      { code: 'PLAN_ERROR', message: 'Contact was not described.' },
      { code: 'PLAN_ERROR', message: 'no', sessionEnded: true },
    ]) {
      expect(codedErrorWords(payload, t)).toBeUndefined();
    }
  });
});

describe('runCheckpointOf', () => {
  it('reads a checkpoint taken, and one deleted as the run wrote nothing', () => {
    expect(runCheckpointOf(TAKEN)).toEqual(TAKEN);
    expect(runCheckpointOf({ state: 'deleted', deleted: 'nothingWritten' })).toEqual({
      state: 'deleted',
      deleted: 'nothingWritten',
    });
    // A checkpoint kept until it is deleted has no date to be deleted on.
    expect(runCheckpointOf({ ...TAKEN, expiresAt: null })).toEqual({ ...TAKEN, expiresAt: null });
  });

  it('reads nothing from a field that is not one: an estimate, a checkpoint missing what a page shows', () => {
    expect(runCheckpointOf(undefined)).toBeUndefined();
    expect(runCheckpointOf('deleted')).toBeUndefined();
    expect(runCheckpointOf(PLANNED)).toBeUndefined();
    expect(runCheckpointOf({ ...TAKEN, checkpointId: '' })).toBeUndefined();
    expect(runCheckpointOf({ ...TAKEN, objects: [1] })).toBeUndefined();
    expect(runCheckpointOf({ ...TAKEN, notHeld: ['FeedItem'] })).toBeUndefined();
    expect(runCheckpointOf({ ...TAKEN, records: '38' })).toBeUndefined();
  });
});

describe('takenOrDeleted and runCheckpointEstimateOf', () => {
  it('tell a run’s checkpoint from a simulation’s estimate of one', () => {
    expect(takenOrDeleted(TAKEN)).toBe(TAKEN);
    expect(takenOrDeleted(PLANNED)).toBeUndefined();
    expect(takenOrDeleted(undefined)).toBeUndefined();
    expect(runCheckpointEstimateOf(PLANNED)).toBe(PLANNED);
    expect(runCheckpointEstimateOf(TAKEN)).toBeUndefined();
  });
});

describe('checkpointRefusalWords', () => {
  it.each([
    ['DISK', "This machine's disk has too little room for it."],
    [
      'RUN_WRITING',
      'Another SandForge run, take, rewind or undo is writing to the org: start this run once it has ended.',
    ],
    [
      'NOTHING_HELD',
      'It would hold none of the objects the run writes: each is left out, or of a kind no checkpoint holds.',
    ],
    [
      'TOO_MANY_RECORDS',
      'The objects it would hold have more records than a checkpoint takes: run without it, or leave objects out of the run.',
    ],
    ['API_BUDGET', 'Its API requests are past what the org has left today.'],
    ['PRODUCTION', 'SandForge takes no checkpoint of a production org.'],
    ['SCRATCH_EXPIRED', 'The scratch org has expired.'],
  ])('words %s', (reason, words) => {
    expect(checkpointRefusalWords(reason, t)).toBe(words);
  });

  it('says the output has it for a code with no words of its own, and for a take that failed', () => {
    expect(checkpointRefusalWords('OTHER_ORG', t)).toBe(
      'Its guards refused it: the SandForge output says why.',
    );
    expect(checkpointRefusalWords(undefined, t)).toBe(
      'It was refused, or could not be taken: the SandForge output says why.',
    );
  });
});

describe('panelRefusalWords', () => {
  const explained = i18n.t('errors.checkpointRefused.explanation');
  const action = i18n.t('errors.checkpointRefused.action');

  it('says what refused the checkpoint, by the code its error carries, between what happened and what to do', () => {
    expect(panelRefusalWords('CHECKPOINT_REFUSED', { checkpointRefusal: 'DISK' }, t)).toBe(
      `${explained} This machine's disk has too little room for it. ${action}`,
    );
  });

  it('says the output has why for a take that failed, whose error names no refusal', () => {
    expect(panelRefusalWords('CHECKPOINT_REFUSED', {}, t)).toBe(
      `${explained} It was refused, or could not be taken: the SandForge output says why. ${action}`,
    );
    // Read as the untrusted field of a message it is.
    expect(panelRefusalWords('CHECKPOINT_REFUSED', { checkpointRefusal: 3 }, t)).toContain(
      'the SandForge output says why',
    );
  });

  it('says a seed nobody could answer for in the catalogue’s words', () => {
    expect(panelRefusalWords('SEED_CONFIRMATION_UNAVAILABLE', {}, t)).toBe(
      `${i18n.t('errors.seedConfirmationUnavailable.explanation')} ${i18n.t(
        'errors.seedConfirmationUnavailable.action',
      )}`,
    );
  });

  it('adds no reason to another code, and leaves to the host what the panel does not word', () => {
    expect(panelRefusalWords('SYNC_WRITE_DECLINED', { checkpointRefusal: 'DISK' }, t)).toBe(
      `${i18n.t('errors.syncWriteDeclined.explanation')} ${i18n.t('errors.syncWriteDeclined.action')}`,
    );
    expect(panelRefusalWords('API_BUDGET_EXCEEDED', {}, t)).toBeUndefined();
    expect(panelRefusalWords(null, {}, t)).toBeUndefined();
  });
});

/** What the host says of each connection that failed, beside its code. */
const CONNECTIONS: ReadonlyArray<readonly [string, ConnectionFacts]> = [
  ['CERTIFICATE_NOT_TRUSTED', { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' }],
  ['CERTIFICATE_EXPIRED', { org: 'UAT', why: 'CERT_HAS_EXPIRED' }],
  ['CERTIFICATE_WRONG_NAME', { org: 'UAT', why: 'ERR_TLS_CERT_ALTNAME_INVALID' }],
  ['TLS_FAILED', { org: 'UAT', why: 'EPROTO' }],
  ['PROXY_NOT_TLS', { org: 'UAT', proxy: 'https://proxy.example (HTTPS_PROXY)', why: 'EPROTO' }],
  ['ORG_NOT_REACHED', { org: 'UAT', why: 'ENOTFOUND' }],
  [
    'PROXY_NOT_REACHED',
    { org: 'UAT', proxy: 'http://proxy.example (HTTPS_PROXY)', why: 'ECONNREFUSED' },
  ],
  ['PROXY_ADDRESS_UNREADABLE', { org: 'UAT', proxy: 'HTTPS_PROXY' }],
  ['PROXY_REFUSED', { org: 'UAT', proxy: 'http://proxy.example (HTTPS_PROXY)', status: 407 }],
  ['PROXY_REFUSED', { org: 'UAT', proxy: 'http://proxy.example (HTTPS_PROXY)', status: 502 }],
  ['PROXY_REFUSED', { org: 'UAT', proxy: 'http://proxy.example (HTTPS_PROXY)', status: 403 }],
  ['ORG_UNAVAILABLE', { org: 'UAT', status: 503 }],
  ['ORG_ADDRESS_EMPTY', { org: 'UAT', status: 420 }],
  ['ORG_ANSWERED_PAGE', { org: 'UAT', status: 403 }],
  ['ORG_AUTH_EXPIRED', { org: 'UAT' }],
  ['SCRATCH_ORG_EXPIRED', { org: 'UAT', why: '2026-01-31' }],
];

describe('panelRefusalWords, of a connection that failed', () => {
  const inLanguage = (language: string) => {
    const fixed = i18n.getFixedT(language);
    return (key: string, options?: Record<string, unknown>): string => fixed(key, options);
  };

  it('says in French the org, what probably opens its connection, and the variable that has its certificate taken', () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    const said = panelRefusalWords(
      'CERTIFICATE_NOT_TRUSTED',
      {
        message: 'CERTIFICATE_NOT_TRUSTED: "SF-TARGET" was not reached. The certificate…',
        connection: { org: 'SF-TARGET', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
      },
      inLanguage('fr'),
    );
    expect(said).toBe(
      "Le certificat présenté pour SF-TARGET n'est pas reconnu : un proxy d'entreprise ou un " +
        'antivirus ouvre sans doute la connexion. Ajoutez son certificat racine : nommez le ' +
        'fichier (PEM) dans la variable NODE_EXTRA_CA_CERTS de cette machine, puis relancez VS Code.',
    );
  });

  it.each(Object.entries({ en, fr, de, es, ja, 'pt-BR': ptBR }))(
    'names the org or the proxy, with nothing left to fill in and one text for each failure, in %s',
    (language, bundle) => {
      i18n.addResourceBundle(language, 'translation', bundle);
      const said = CONNECTIONS.map(([code, facts]) => {
        const words = panelRefusalWords(code, { connection: facts }, inLanguage(language)) ?? '';
        expect({
          code,
          named: words.includes('UAT') || words.includes(facts.proxy ?? '\0'),
        }).toEqual({ code, named: true });
        expect(words).not.toMatch(/\{\{|errors\.|--use-system-ca/);
        return words;
      });
      expect(new Set(said).size).toBe(CONNECTIONS.length);
    },
  );

  it('says in French the day a scratch org expired on, as a reader writes it', () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    expect(
      panelRefusalWords(
        'SCRATCH_ORG_EXPIRED',
        { connection: { org: 'SF-SCRATCH', why: '2026-01-31' } },
        inLanguage('fr'),
      ),
    ).toMatch(/^La scratch org SF-SCRATCH a expiré le .*2026 : Salesforce supprime/);
  });

  it('says the failure without the org where the host did not name it, whatever came in its place', () => {
    const unnamed = `${i18n.t('errors.orgNotReached.explanation')} ${i18n.t('errors.orgNotReached.action')}`;
    expect(panelRefusalWords('ORG_NOT_REACHED', {}, t)).toBe(unnamed);
    expect(panelRefusalWords('ORG_NOT_REACHED', { connection: 'UAT' }, t)).toBe(unnamed);
    expect(panelRefusalWords('ORG_NOT_REACHED', { connection: { org: 3, why: {} } }, t)).toBe(
      unnamed,
    );
  });
});
