import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { formatStoredDate } from '../../utils/formatters';
import { callNamedOf, removalErrorShown, removalRefusalWords } from './removalRefusalWords';

const AT = '2026-11-14T14:02:00.000Z';
const on = (date: string): string => formatStoredDate(date, 'yyyy-MM-dd HH:mm')!;

/** What a removal refused under `code` says, of a run in DEV. */
const words = (
  code: string | null,
  payload: Record<string, unknown> | null = null,
  of: { callUnswept?: string; notKept?: string; elsewhere?: boolean } = {},
): string | undefined =>
  removalRefusalWords(i18n.t, { errorCode: code, errorPayload: payload }, { org: 'DEV', ...of });

describe('removalRefusalWords, on a page in French', () => {
  beforeEach(async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
  });
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['NOT_KEPT', 'SandForge ne garde plus la liste de ce que cette exécution a créé'],
    ['RUNNING', "L'exécution écrit encore"],
    ['ORG_GONE', "n'est plus connectée : reconnectez-la"],
    ['DUPLICATE', 'est déjà en cours de suppression'],
    ['REMOVAL_RUNNING', 'est déjà en cours de suppression'],
    ['NOT_INITIALIZED', 'Rechargez la fenêtre'],
    ['ALREADY_REMOVED', 'a déjà été supprimé'],
    ['NOTHING_TO_REMOVE', "n'a rien créé à supprimer"],
    ['JOB_UNDERWAY', 'Attendez la fin du job'],
    ['RUN_NOT_IN_HISTORY', "n'est plus dans l'historique de Forge"],
    ['NOT_RECORDED', 'avant que Forge garde'],
    ['JOURNAL_GONE', 'étaient gardés dans son journal'],
    ['IN_FLIGHT_UNREAD', "Reconnectez l'org"],
    ['SWEEP_UNAVAILABLE', "L'historique de Forge ne contient plus cette exécution"],
  ])('says %s, each key found', (code, said) => {
    expect(words(code)).toContain(said);
    expect(words(code)).not.toMatch(/\{\{|runRemoval|errors\./);
  });

  it('dates what an earlier removal took, and names what it left to settle', () => {
    expect(words('ALREADY_REMOVED', { removedAt: AT })).toBe(
      `Ce que cette exécution a créé a déjà été supprimé, le ${on(AT)}.`,
    );
    expect(words('ALREADY_REMOVED', { removedAt: AT, setsKept: true })).toContain(
      "les ensembles d'enregistrements en double",
    );
    const call = { objectApiName: 'Contact', rows: 1200 };
    const named = words(
      'ALREADY_REMOVED',
      { removedAt: AT, call },
      { callUnswept: 'runRemoval.sync.callUnswept' },
    );
    expect(named).toContain(callNamedOf(i18n.t, call));
    expect(named).toContain('« Balayer d');
  });

  it('says what the other parts of a clone still hold, and where that goes', () => {
    const held =
      "Ce clonage s'est fait en plusieurs parties, l'une ayant repris ou relancé l'autre : les " +
      'autres ont encore 3 enregistrements dans DEV. Supprimez-les depuis la partie qui les a ' +
      "écrits, sur sa propre ligne de l'historique.";
    expect(words('NOTHING_TO_REMOVE', { otherPartsHold: 3 })).toBe(
      `Cette exécution n'a rien créé à supprimer. ${held}`,
    );
    expect(words('ALREADY_REMOVED', { removedAt: AT, otherPartsHold: 3 })).toBe(
      `Ce que cette exécution a créé a déjà été supprimé, le ${on(AT)}. ${held}`,
    );
  });

  it('names the calls settled at the person’s word of a run nothing of which is left', () => {
    const said = words('NOTHING_TO_REMOVE', {
      accepted: [{ objectApiName: 'Contact', at: AT, settledAt: '2026-11-14T15:30:00.000Z' }],
    });
    expect(said).toContain("cette exécution n'a créé aucun enregistrement à supprimer");
    expect(said).toContain(
      `Un appel de Contact, parti le ${on(AT)}, a été réglé avec votre accord le ${on('2026-11-14T15:30:00.000Z')}`,
    );
  });

  it('names each Bulk API job that still writes, and from when one left open is aborted', () => {
    const said = words('JOB_UNDERWAY', {
      jobsRunning: [
        { jobId: '750000000000001AAA', objectApiName: 'Contact', rows: 2100, state: 'InProgress' },
        {
          jobId: '750000000000002AAA',
          objectApiName: 'Case',
          rows: 1,
          state: 'Open',
          openUntil: AT,
        },
      ],
    });
    expect(said).toMatch(
      /^Le job Bulk API 750000000000001AAA, de 2\s100 lignes Contact, n'est pas terminé dans DEV\./,
    );
    expect(said).toContain(
      `Le job Bulk API 750000000000002AAA est encore ouvert dans DEV, avec 1 ligne Case qu'il peut écrire. Une suppression lancée à partir du ${on(AT)} l'abandonne`,
    );
    expect(said).toContain("Rien n'a été supprimé. Attendez la fin du job");
  });

  it('promises nothing of what a job the org would not let be read wrote, and says how long it is waited for', () => {
    const job = { objectApiName: 'Case', rows: 12, notRead: 'INSUFFICIENT_ACCESS', retryAt: AT };
    const unread = { ...job, jobId: '750000000000002AAA' };
    const said = words('JOB_UNDERWAY', { jobsUnread: [unread] });
    expect(said).toBe(
      "Le job Bulk API 750000000000002AAA, de 12 lignes Case, n'a pas pu être relu dans DEV et les " +
        `écrit peut-être encore. À partir du ${on(AT)}, DEV ne garde plus aucun job de ce jour-là, ` +
        "et une suppression n'attend plus celui-ci. Rien n'a été supprimé.",
    );
    // Once a person said it has ended, only the time its size takes is waited for.
    expect(words('JOB_UNDERWAY', { jobsUnread: [{ ...unread, settled: true }] })).toBe(
      "Le job Bulk API 750000000000002AAA, de 12 lignes Case, n'a pas pu être relu dans DEV. Vu sa " +
        `taille, il sera terminé le ${on(AT)} : relancez la suppression à partir de là. Ce qu'il a ` +
        "écrit reste dans DEV, sauf si « Balayer d'abord » est coché et le trouve. Rien n'a été " +
        'supprimé.',
    );
    // Beside a job the org says is running, whose rows the next removal takes, each is said apart.
    const both = words('JOB_UNDERWAY', {
      jobsRunning: [
        { jobId: '750000000000001AAA', objectApiName: 'Contact', rows: 2, state: 'InProgress' },
      ],
      jobsUnread: [unread],
    });
    expect(both).toMatch(/^Le job Bulk API 750000000000001AAA, .* n'est pas terminé dans DEV\./);
    expect(both).toContain('Attendez la fin du job');
    expect(both).toContain("750000000000002AAA, de 12 lignes Case, n'a pas pu être relu dans DEV");
    expect(both?.match(/Rien n'a été supprimé/g)).toHaveLength(1);
  });

  it('names the rows of a call the target may still be running, and from when to remove again', () => {
    const said = words('CALL_UNDERWAY', {
      callsRunning: [{ objectApiName: 'Contact', rows: 10, sentAt: AT, until: AT }],
    });
    expect(said).toMatch(/^10 lignes Contact sont parties dans des appels/);
    expect(said).toContain("Rien n'a été supprimé");
    expect(said).toContain('Demandez de nouveau la suppression à partir du ');
    // Of a refusal that names no call, the banner keeps the sentence and its hint.
    expect(words('CALL_UNDERWAY')).toBeUndefined();
  });

  it('names a Bulk API job not read back, whose records no file names', () => {
    const said = words('NOTHING_TO_REMOVE', {
      jobsUnread: [{ jobId: '750000000000002AAA', objectApiName: 'Case', rows: 12 }],
    });
    expect(said).toContain("cette exécution n'a créé aucun enregistrement à supprimer");
    expect(said).toContain("de 12 lignes Case, n'a pas pu être relu");
  });

  it('keeps what the org and the disk answered, in the page’s sentence', () => {
    expect(words('IN_FLIGHT_UNREAD', { reason: 'ECONNREFUSED.' })).toContain(
      "L'org a répondu : ECONNREFUSED. ",
    );
    expect(
      words('JOURNAL_UNAVAILABLE', { path: '/runs/run-1.ndjson', reason: 'ENOSPC' }),
    ).toContain('/runs/run-1.ndjson (ENOSPC)');
    expect(words('JOURNAL_UNAVAILABLE')).toBeUndefined();
  });

  it('says a run another window writes, and a page’s own words of a run not kept', () => {
    expect(words('RUNNING', null, { elsewhere: true })).toContain('dans une autre fenêtre');
    expect(words('NOT_KEPT', null, { notKept: 'seed.removal.notKept' })).toContain('seed');
  });

  it('says what a masking left stopped keeps from being given back, with what to do and no hint', () => {
    const error =
      'No more Contact records were put back: a masking left stopped on this org would leave ' +
      'them unmasked once resumed. Its journal was not read (EIO: i/o error). Then start this again.';
    expect(removalErrorShown(i18n.t, { error, errorCode: 'REMOVE_ERROR' }, { org: 'DEV' })).toEqual(
      {
        message:
          "Plus aucun enregistrement Contact n'a été remis : un masquage resté arrêté sur cette " +
          "org les laisserait non masqués une fois repris. Son journal n'a pas été lu (EIO: i/o " +
          'error). Relancez ensuite.',
      },
    );
  });

  it('leaves the banner what the org answered, with its code, and no hint under words of its own', () => {
    const of = { org: 'DEV' };
    expect(
      removalErrorShown(i18n.t, { error: 'INVALID_SESSION_ID', errorCode: 'UNDO_ERROR' }, of),
    ).toEqual({ message: 'INVALID_SESSION_ID', code: 'UNDO_ERROR' });
    expect(removalErrorShown(i18n.t, { error: 'x', errorCode: 'ORG_GONE' }, of)).toEqual({
      message: words('ORG_GONE'),
    });
  });
});
