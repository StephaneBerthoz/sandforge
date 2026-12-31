import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkpointRefusalKeys } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { localInstant } from '../../utils/formatters';
import { checkpointErrorText, checkpointRefusalText, refusedOf } from './checkpointRefusal';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options ?? {});
const ORG = 'DEV-SB';

const AUTOMATION = {
  code: 'AUTOMATION',
  message:
    'DEV-SB: 1200 flow(s), trigger(s) or rule(s) of Case, Order run as the rewind brings ' +
    'records back, gives them their values back or deletes them. Rewind refused; accept that it ' +
    'runs to rewind all the same. Nothing was written.',
};
const RECREATE = {
  code: 'RECREATE',
  message:
    '1 Case record(s) deleted since are no longer in the recycle bin, or Salesforce keeps them ' +
    'there for good: this rewind makes them again from the checkpoint, with new Ids. Anything ' +
    'outside Salesforce that names their old Ids — an integration, a link, a report filter — no ' +
    'longer finds them. Rewind refused; accept that they get new Ids to rewind all the same. ' +
    'Nothing was written.',
};
const EMAILS = {
  code: 'EMAILS_DELIVERED',
  message: 'host words, --accept-emails',
  emails: {
    senders: [
      { kind: 'flow' as const, name: 'Case_touch', objectApiName: 'Case', why: 'email' as const },
      {
        kind: 'workflowRule' as const,
        name: 'Tell the owner',
        objectApiName: 'Order',
        why: 'email' as const,
      },
    ],
    reading: { level: 'all' as const },
  },
};

const inFrench = async (): Promise<void> => {
  i18n.addResourceBundle('fr', 'translation', fr, true, true);
  await i18n.changeLanguage('fr');
};
const inEnglish = async (): Promise<void> => {
  await i18n.changeLanguage('en');
};

describe('a refusal of a checkpoint, on a page in French', () => {
  beforeEach(inFrench);
  afterEach(inEnglish);

  it('says what the org runs as the rewind writes, its count and its objects as the page writes them', () => {
    const said = checkpointRefusalText(t, AUTOMATION, { orgName: ORG, kind: 'rewind' });
    expect(said).toMatch(
      /^DEV-SB : 1\s200 Flows, déclencheurs ou règles de Case et Order s'exécutent quand le retour arrière/,
    );
    expect(said).toMatch(/Aucun enregistrement n'a été écrit\.$/);
    expect(said).not.toContain('refused');
  });

  it('says each reason in turn, and once that nothing was written', () => {
    const said = checkpointRefusalText(
      t,
      {
        ...AUTOMATION,
        message: `${AUTOMATION.message} ${EMAILS.message}`,
        alone: AUTOMATION.message,
        alsoRefused: [RECREATE, EMAILS],
      },
      { orgName: ORG, kind: 'rewind' },
    );
    expect(said).toContain('1 enregistrement Case supprimé depuis');
    expect(said).toContain(
      'peut en envoyer : Flow « Case_touch » sur Case et Règle de workflow « Tell the owner » sur Order.',
    );
    // The box is named as the preview draws it.
    expect(said).toContain('Cochez « Laisser DEV-SB envoyer ces e-mails » dans l');
    expect(said?.match(/Aucun enregistrement n'a été écrit/g)).toHaveLength(1);
    expect(said).toMatch(/Aucun enregistrement n'a été écrit\.$/);
    expect(said).not.toContain('--accept');
  });

  it('names the way past the emails that the act refused offers', () => {
    const of = (kind: 'rewind' | 'undo', emails: object): string | undefined =>
      checkpointRefusalText(
        t,
        { ...EMAILS, emails: { ...EMAILS.emails, ...emails } },
        { orgName: ORG, kind },
      );
    expect(of('undo', {})).toContain("dans la confirmation de l'annulation");
    expect(of('rewind', { muteNotHeld: true })).toContain('Décochez la mise en sourdine');
    const unread = of('rewind', { reading: { unread: 'INVALID_TYPE' }, sendersUnread: 'x' });
    expect(unread).toContain('Impossible de lire si DEV-SB délivre');
    expect(unread).toContain('(INVALID_TYPE)');
    expect(unread).toContain("ce qui n'a pas pu être lu de ses automatisations");
  });

  it('says beside a masking since what else refused the rewind, the masking’s words last on nothing written', () => {
    const at = '2026-12-29T12:55:00.000Z';
    const said = checkpointRefusalText(
      t,
      {
        code: 'REWIND_PREDATES_ERASURE',
        message: 'both, in English',
        alone: 'the first, in English',
        reasons: [{ code: 'maskedSince', names: ['Account.Fax'], at }],
        alsoRefused: [AUTOMATION],
      },
      { orgName: ORG, kind: 'rewind' },
    );
    expect(said).toContain('Account.Fax');
    expect(said).toContain("s'exécutent quand le retour arrière");
    expect(said).not.toContain('in English');
    expect(said?.match(/n'a été écrit/g)).toHaveLength(1);
  });

  it('says a mute that failed as the other pages do', () => {
    const said = checkpointErrorText(t, 'the set could not be read back', 'MUTE', { orgName: ORG });
    expect(said).toContain('the set could not be read back');
    expect(said).not.toBe('the set could not be read back');
  });

  it('says that the question asked of a sandbox marked Staging was answered no', () => {
    const said = (act: string): string =>
      checkpointErrorText(
        t,
        `The question asked before the ${act} of DEV-SB, a sandbox marked Staging, was answered ` +
          'no. No record was read or written.',
        'GUARD_DECLINED',
        { orgName: ORG },
      );
    expect(said('rewind')).toBe(
      'Production Guard a posé sa question avant ce retour arrière, DEV-SB étant une sandbox ' +
        "marquée Préproduction, et la réponse a été non. Aucun enregistrement n'a été lu ni écrit.",
    );
    expect(said('undo')).toContain('avant cette annulation, DEV-SB étant');
  });

  it('names what holds the org, its process as a number that is no count', () => {
    expect(
      checkpointErrorText(
        t,
        'A checkpoint of DEV-SB is being taken (process 14242 on desk.example): rewind once it ' +
          'has ended. No record was read or written.',
        'LOCKED',
        { orgName: ORG },
      ),
    ).toBe(
      'Un point de contrôle de DEV-SB est en cours de création (processus 14242 sur ' +
        "desk.example). Faites le retour arrière une fois que ce sera terminé. Aucun enregistrement n'a été lu ni écrit.",
    );
  });

  it('says why a file cannot be imported, a size with its decimals as the language writes them', () => {
    const said = (message: string): string =>
      checkpointErrorText(t, message, 'IMPORT_DISK', { orgName: ORG });
    expect(
      said(
        'The checkpoint takes about 1536.5 MB on this machine, and its disk has 12.0 MB free: ' +
          'make room, then import it. Nothing was imported.',
      ),
    ).toMatch(
      /^Le point de contrôle demande environ 1\s536,5 Mo sur cette machine, et son disque en a 12 de libres : .* Rien n'a été importé\.$/,
    );
    expect(
      said(
        'This window no longer knows the file to import: click Import… and choose it again. Nothing ' +
          'was imported.',
      ),
    ).toContain(t('checkpoint.transfer.import'));
  });

  it('says what a masking left stopped keeps from being put back, why and what to do', () => {
    expect(
      checkpointErrorText(
        t,
        'No more Contact records were put back: a masking left stopped on this org would leave ' +
          'them unmasked once resumed. Where it stopped could not be kept (ENOSPC): free room on ' +
          'the disk. Then start this again.',
        'REWIND_FAILED',
        { orgName: ORG, kind: 'rewind' },
      ),
    ).toBe(
      "Plus aucun enregistrement Contact n'a été remis : un masquage resté arrêté sur cette org " +
        "les laisserait non masqués une fois repris. L'endroit où il s'est arrêté n'a pas pu être " +
        'gardé sur cette machine (ENOSPC) : libérez de la place sur le disque. Relancez ensuite.',
    );
  });

  // The tests run at Tokyo's clock, nine hours ahead: 22:15 UTC is the next day there.
  it.each([
    [
      'the undo of a rewind over its 15 days',
      'This rewind can no longer be undone: its 15 days ended on 2026-12-14 22:15 UTC, and what it ' +
        'deleted may have left the recycle bin. No record was read or written.',
      'terminés le 15 déc. 2026,',
    ],
    [
      'the undo of a rewind undone already',
      'This rewind can no longer be undone: it was undone on 2026-12-14 22:15 UTC, and what anyone ' +
        'changed since the rewind stays as it is. No record was read or written.',
      'annulé le 15 déc. 2026,',
    ],
    [
      'the rewind of a sandbox refreshed since',
      'This sandbox was refreshed on 2026-12-14 22:15 UTC: DEV-SB is another org now, and this ' +
        'checkpoint is of the org before it, which it no longer rewinds.',
      'rafraîchie le 15 déc. 2026 ',
    ],
    [
      'the import of a file of the org before a refresh',
      "The sandbox this file's checkpoint was taken of was refreshed on 2026-12-14 22:15 UTC: " +
        'DEV-SB is another org now, and the checkpoint can no longer be rewound to.',
      'rafraîchie le 15 déc. 2026 ',
    ],
  ])('gives the day at the clock of who reads it, for %s', (_what, message, said) => {
    expect(new Date('2026-12-14T22:15:00Z').getDate()).toBe(15);
    expect(checkpointErrorText(t, message, 'REFUSED', { orgName: ORG })).toContain(said);
  });

  it('keeps a reason it has no words for as it came, beside the ones it has', () => {
    const later = { code: 'LATER', message: 'Something of a later version.' };
    const said = checkpointRefusalText(
      t,
      { ...AUTOMATION, alone: AUTOMATION.message, alsoRefused: [later] },
      { orgName: ORG, kind: 'rewind' },
    );
    expect(said).toContain('Something of a later version.');
    expect(said).toContain('Flows, déclencheurs ou règles');
    expect(checkpointRefusalText(t, later, { orgName: ORG })).toBeUndefined();
    expect(checkpointErrorText(t, later.message, later.code, { orgName: ORG })).toBe(later.message);
  });
});

describe('a refusal of a checkpoint, read off its answer', () => {
  it('takes what the answer holds, and the banner’s words where it holds none', () => {
    expect(refusedOf(null, 'offline', 'BRIDGE_TIMEOUT')).toEqual({
      code: 'BRIDGE_TIMEOUT',
      message: 'offline',
    });
    expect(refusedOf({ ...EMAILS, alone: 'x' }, 'other')).toEqual({ ...EMAILS, alone: 'x' });
  });

  it('is said in English too, as the page writes its numbers and names its box', () => {
    const said = checkpointRefusalText(
      t,
      { ...AUTOMATION, alsoRefused: [EMAILS] },
      {
        orgName: ORG,
        kind: 'rewind',
      },
    );
    expect(said).toContain('1,200 flows, triggers or rules of Case and Order');
    expect(said).not.toContain('(s)');
  });
});

describe('a rewind or its undo that waits for a call of the rewind before', () => {
  const AGAIN = '2026-10-22T15:10:00Z';
  const when = (): string => localInstant(AGAIN, 'medium');
  beforeEach(inFrench);
  afterEach(inEnglish);

  it('says the records an undo waits for, and from when to ask again', () => {
    const said = checkpointErrorText(
      t,
      'The org may not be through with the rewind of DEV-SB: 1,200 Account record(s): their ' +
        'delete got no answer: the org may still be running it, which Salesforce lets last ten ' +
        'minutes at most, and what it writes would come after this read: ask again from ' +
        `${AGAIN}, in about 6 minute(s); 3 Contact record(s): Bulk API job 750000000000001AAA is ` +
        'still deleting them in the org: ask again once it has ended. Undone now, the rewind ' +
        'would write over what its undo put back. No record was written.',
      'RUN_WRITING',
      { orgName: ORG, kind: 'undo' },
    );
    expect(said).toMatch(
      /^DEV-SB n'en a peut-être pas fini avec le retour arrière : Account \(1\s200\) : l'appel/,
    );
    expect(said).toContain(
      `à partir du ${when()}, dans 6 min environ\u202f; Contact (3) : le job Bulk`,
    );
    expect(said).toMatch(/Aucun enregistrement n'a été écrit\.$/);
    expect(said).not.toContain('record(s)');
  });

  it('says which runs left the calls a rewind or an undo waits for', () => {
    const refused = (act: string): string =>
      'DEV-SB has not answered every call of the runs of SandForge that wrote to it, and may ' +
      'still be running them: a Sync, 200 Contact record(s): their update got no answer: the org ' +
      'may still be running it, which Salesforce lets last ten minutes at most, and what it ' +
      `writes would come after this read: ask again from ${AGAIN}, in about 6 minute(s); the ` +
      'deletion of what a run wrote, 1,200 Account record(s): Bulk API job 750000000000001AAA, ' +
      'which deletes them, could not be read back (no such job), and is priced to have ended by ' +
      `${AGAIN}: ask again from then. ${act} No record was written.`;
    const said = checkpointErrorText(
      t,
      refused('Rewound now, what they write would come after the rewind.'),
      'RUN_WRITING',
      { orgName: ORG, kind: 'rewind' },
    );
    expect(said).toMatch(/^DEV-SB n'a pas répondu à tous les appels des exécutions de SandForge/);
    expect(said).toContain("une exécution Sync, Contact (200) : l'appel qui les portait");
    expect(said).toMatch(
      /; la suppression de ce qu'une exécution a écrit, Account \(1\s200\) : le job/,
    );
    expect(said).toContain(`terminé au plus tard le ${when()}`);
    expect(said).toMatch(/après le retour arrière\. Aucun enregistrement n'a été écrit\.$/);
    expect(said).not.toMatch(/record\(s\)|a Sync|priced/);
    expect(
      checkpointErrorText(
        t,
        refused('Undone now, what they write would come after the undo.'),
        'RUN_WRITING',
        { orgName: ORG, kind: 'undo' },
      ),
    ).toContain("après l'annulation.");
    expect(
      checkpointErrorText(
        t,
        'A run of SandForge got no answer for a call that may have written after DEV-SB was ' +
          'read. Rewind again: it is read again first. No record was written.',
        'RUN_WRITING',
        { orgName: ORG, kind: 'rewind' },
      ),
    ).toMatch(/^Une exécution de SandForge n'a pas reçu de réponse .* DEV-SB.* relue\. Aucun/);
  });

  it('tells apart two jobs the org did not answer of', () => {
    const unread = (rows: number, why: string): string =>
      `${rows} Contact record(s): Bulk API job 750000000000001AAA, which writes them, could not ` +
      `be read back (${why}), and may still be running: ask again once the org answers for it`;
    const said = checkpointErrorText(
      t,
      `The org may not be through with the rewind of DEV-SB: ${unread(2, 'ETIMEDOUT')}; ` +
        `${unread(3, 'ECONNRESET')}. Undone now, the rewind would write over what its undo put ` +
        'back. No record was written.',
      'RUN_WRITING',
      { orgName: ORG, kind: 'undo' },
    );
    expect(said).toContain('relu (ETIMEDOUT) et tourne peut-être encore');
    expect(said).toContain('; Contact (3) : le job Bulk API');
    expect(said).toContain('relu (ECONNRESET) et tourne peut-être encore');
  });

  it('says the records a rewind stopped as it made again, and from when to rewind', () => {
    const last =
      'The last rewind of DEV-SB stopped during the call that made 2 Account record(s) again, ' +
      'which Salesforce may';
    const running = checkpointErrorText(
      t,
      `${last} still be running, ten minutes at most after it went: made again now, they would ` +
        `be there twice. Rewind again from ${AGAIN}, in about 6 minute(s). No record was written.`,
      'RUN_WRITING',
      { orgName: ORG, kind: 'rewind' },
    );
    expect(running).toContain("l'appel qui recréait 2 enregistrements Account");
    expect(running).toContain(`Relancez le retour arrière à partir du ${when()}`);
    const over = checkpointErrorText(
      t,
      `${last} have written after DEV-SB was read. Rewind again: it is read again first. No ` +
        'record was written.',
      'RUN_WRITING',
      { orgName: ORG, kind: 'rewind' },
    );
    expect(over).toContain('que Salesforce a pu écrire après la lecture de DEV-SB');
    expect(over).not.toContain('record(s)');
  });
});

/** Each text of a locale under its whole key. */
function textsOf(tree: object, at = ''): Map<string, string> {
  return new Map(
    Object.entries(tree).flatMap(([name, value]) =>
      typeof value === 'string'
        ? [[at + name, value] as const]
        : [...textsOf(value as object, `${at}${name}.`)],
    ),
  );
}

describe('the words of the refusals of a checkpoint', () => {
  it.each(Object.entries({ en, fr, de, es, 'pt-BR': ptBR, ja }))(
    'hold every one of them in %s',
    (_language, locale) => {
      const texts = textsOf(locale);
      const missing = checkpointRefusalKeys().filter(
        (key) => !texts.has(key) && !texts.has(`${key}_other`),
      );
      expect(missing).toEqual([]);
    },
  );
});
