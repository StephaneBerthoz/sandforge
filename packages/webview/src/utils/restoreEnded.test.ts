import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import fr from '../i18n/locales/fr.json';
import { restoreEndedWords } from './restoreEnded';

const ENDED = {
  org: 'uat',
  written: 1200,
  unchanged: 0,
  failed: 0,
};
const words = (ended: Parameters<typeof restoreEndedWords>[0], told: string[] = []) =>
  restoreEndedWords(ended, i18n.t.bind(i18n), told);

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('restoreEndedWords', () => {
  it('says each count it has, the org’s refusal, and what its caller words of the rest', () => {
    expect(
      words(
        {
          ...ENDED,
          unchanged: 1,
          failed: 3,
          refusal: { objectApiName: 'Contact', said: 'Name is required.' },
          maskingCounts: true,
          listed: true,
        },
        ['A duplicate rule wrote 3 sets.'],
      ),
    ).toBe(
      "The restore of uat ended. 1,200 records written back. 1 already held the backup's " +
        'values. The org refused 3, which stay as they are. ' +
        'The org said, of Contact: Name is required. The masking its backup was taken for still ' +
        'counts: a rewind, an undo and a replay still ask about it. The Backups tab of DataOps ' +
        'says what is left as it was, or could not be read back, and why. A duplicate rule wrote 3 sets.',
    );
  });

  it('says of the records someone changed while their update waited that the same restore puts them back', () => {
    expect(words({ ...ENDED, changedMeanwhile: 2 })).toBe(
      'The restore of uat ended. 1,200 records written back. 2 were left as someone changed them ' +
        'while their update waited to go again: the same restore, run again, puts them back.',
    );
  });

  it('says that you stopped it, in the interface language', async () => {
    await i18n.changeLanguage('fr');
    const said = words({ ...ENDED, written: 1, cancelled: true });
    expect(said).toContain(
      'Vous avez arrêté la restauration de uat avant la fin : relancez la même restauration pour remettre le reste.',
    );
    expect(said).toContain('1 enregistrement réécrit.');
    // Its page lists nothing of it: it is not sent there.
    expect(said).not.toContain('Sauvegardes');
  });

  it('names the slices to put back after those of a masking it did', async () => {
    const left = {
      ...ENDED,
      leftMasked: {
        objectApiName: 'Account',
        slices: [3],
        after: { objectApiName: 'Contact', slices: [1, 2] },
      },
    };
    expect(words(left)).toMatch(
      /what it put back of Account \(slices: 3\) is still masked.* Restore Contact \(slices: 1, 2\) after it/,
    );
    await i18n.changeLanguage('fr');
    expect(words(left)).toMatch(
      /comptes personnels.* Account \(tranches : 3\).* Contact \(tranches : 1, 2\)/,
    );
  });

  it('says how many records it took for what an update of the Sync run wrote late', async () => {
    const late = {
      ...ENDED,
      landedLate: [
        { objectApiName: 'Contact', count: 1200 },
        { objectApiName: 'Lead', count: 3 },
      ],
    };
    expect(words(late)).toMatch(/not for changes made since: Contact \(1,200\), Lead \(3\)\.$/);
    await i18n.changeLanguage('fr');
    expect(words(late)).toMatch(
      /Une mise à jour de l'exécution Sync est restée sans réponse.* : Contact \(1\s200\), Lead \(3\)\.$/u,
    );
  });

  it('says how many records it kept for a job of the Sync run it could not read back', async () => {
    const kept = { ...ENDED, keptLate: [{ objectApiName: 'Contact', count: 1200 }] };
    expect(words(kept)).toMatch(/were kept as changed since: Contact \(1,200\)\.$/);
    await i18n.changeLanguage('fr');
    expect(words(kept)).toMatch(/son job Bulk API n'a pas pu être relu.* : Contact \(1\s200\)\.$/u);
  });

  it('says on how many records the org no longer takes a value, of which fields, and why', async () => {
    const refused = {
      ...ENDED,
      valuesRefused: {
        total: 1200,
        fields: [
          {
            objectApiName: 'Contact',
            field: 'Email',
            count: 1199,
            reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
          },
          { objectApiName: 'Lead', field: 'Website', count: 1, reason: '' },
        ],
      },
      listed: true as const,
    };
    expect(words(refused)).toBe(
      'The restore of uat ended. 1,200 records written back. On 1,200 records, the org no longer ' +
        'takes a value of the backup, and the field keeps what it holds now: Contact.Email, 1,199 ' +
        '(INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>); Lead.Website, 1. The ' +
        'Backups tab of DataOps says what is left as it was, or could not be read back, and why.',
    );

    await i18n.changeLanguage('fr');
    const one = { ...refused.valuesRefused, total: 1 };
    expect(words({ ...refused, valuesRefused: one })).toMatch(
      /Sur 1 enregistrement, l'org n'accepte plus une valeur de la sauvegarde.* : Contact\.Email, 1\s199 \(INVALID_EMAIL_ADDRESS/u,
    );
  });

  it('says of which fields the org was not asked to take a value, and why, apart from one it refused', async () => {
    const field = (name: string, more: object) => ({
      objectApiName: 'Case',
      field: name,
      count: 3,
      reason: 'words of the log',
      ...more,
    });
    const kept = {
      ...ENDED,
      valuesRefused: {
        total: 1200,
        fields: [
          field('ClosedDate', { leftOut: 'notWritable' as const }),
          field('Old__c', { leftOut: 'notInOrg' as const }),
          field('Secret__c', { leftOut: 'notCompared' as const }),
          field('UnitPrice', { leftOut: 'standardPrice' as const }),
          field('SuppliedEmail', { reason: 'INVALID_EMAIL_ADDRESS: <value>' }),
        ],
      },
    };
    expect(words(kept)).toContain(
      'On 1,200 records, a field keeps what the org holds now, and not the value of the backup: ' +
        'Case.ClosedDate, 3 (the user SandForge connects as may not write it); ' +
        'Case.Old__c, 3 (the org no longer has it, or hides it from the user SandForge connects as); ' +
        'Case.Secret__c, 3 (not compared: the user SandForge connects as may not write it, and ' +
        'what the org holds could not be read); ' +
        'Case.UnitPrice, 3 (it uses the standard price, which the org holds at another amount); ' +
        'Case.SuppliedEmail, 3 (INVALID_EMAIL_ADDRESS: <value>).',
    );
    await i18n.changeLanguage('fr');
    const said = words(kept);
    expect(said).toContain("Case.ClosedDate, 3 (l'utilisateur avec lequel SandForge se connecte");
    expect(said).not.toContain('words of the log');
    expect(said).not.toContain("n'accepte plus");
  });

  it('says of which objects the backup had only part, of how many records, and why', async () => {
    const short = {
      ...ENDED,
      shortfall: [
        { objectApiName: 'Contact', held: 550, of: 1000, why: 'not_found' as const },
        { objectApiName: 'Lead', held: 5000, of: 12345, why: 'cap' as const },
        { objectApiName: 'Case', held: 200, why: 'failure' as const },
        { objectApiName: 'Task', held: 0, why: 'not_reached' as const },
        { objectApiName: 'Event', held: 40 },
      ],
      listed: true as const,
    };
    expect(words(short)).toBe(
      'The restore of uat ended. 1,200 records written back. The backup had only part of the ' +
        'records of these objects, and the others stay as they are: Contact, 550 of the 1,000 it ' +
        'lists (the others are no longer on this machine); Lead, 5,000 of 12,345 (the backup ' +
        'stopped at its cap); Case, its first records alone: 200 (the read failed as the backup was taken); ' +
        'Task, none (the backup stopped before it); Event, its first records alone: 40. The Backups tab of ' +
        'DataOps says what is left as it was, or could not be read back, and why.',
    );

    await i18n.changeLanguage('fr');
    const said = words(short);
    expect(said).toContain("La sauvegarde n'avait qu'une partie des enregistrements");
    expect(said).toMatch(/Contact, 550 sur les 1\s000 qu'elle liste/u);
    expect(said).toContain("Task, aucun (la sauvegarde s'est arrêtée avant)");
    expect(said).not.toMatch(/\{\{|common\./u);
  });
});
