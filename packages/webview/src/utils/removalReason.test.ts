import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { removalReasonKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { removalReasonText } from './removalReason';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };
const t = i18n.t.bind(i18n);

/** What stands under a key of `words`, its plural form of many where it has some. */
function heldUnder(words: unknown, key: string): unknown {
  const names = key.split('.');
  const last = names.pop() ?? '';
  let group = words as Record<string, unknown>;
  for (const name of names) group = group[name] as Record<string, unknown>;
  return group[last] ?? group[`${last}_other`];
}

beforeAll(() => {
  for (const [language, words] of Object.entries(LOCALES)) {
    i18n.addResourceBundle(language, 'translation', words, true, true);
  }
});
afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('removalReasonText', () => {
  it.each(Object.entries(LOCALES))('has every reason in %s', (_language, words) => {
    for (const key of removalReasonKeys()) expect(heldUnder(words, key), key).toBeTruthy();
  });

  it('says one of ours in the interface language, its numbers and plural too', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'The user SandForge connects as may not delete Contact records in this org: the 1200 ' +
          'record(s) of the run stay, and were not sent.',
        t,
      ),
    ).toMatch(
      /^L'utilisateur avec lequel SandForge se connecte ne peut pas supprimer d'enregistrements Contact dans cette org : 1\s200 enregistrements de l'exécution restent, et n'ont pas été envoyés\.$/u,
    );
    expect(
      removalReasonText(
        'The user SandForge connects as may not delete Contact records in this org: the 1 ' +
          'record(s) of the run stay, and were not sent.',
        t,
      ),
    ).toContain("1 enregistrement de l'exécution reste, et n'a pas été envoyé.");
  });

  it('says why an order stayed activated, the org’s words as they came', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'Not set back to Draft for the delete, and still Activated: the org refused it — ' +
          'FIELD_CUSTOM_VALIDATION_EXCEPTION: It stays active',
        t,
      ),
    ).toBe(
      "Pas repassé à Draft pour la suppression, et toujours Activated : l'org l'a refusé — " +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: It stays active',
    );
  });

  it('says why records were left when what others change was not read, and what to do', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'What others change in Account as SandForge writes could not be read (QUERY_TIMEOUT: too ' +
          'long), so none of these records was written over or deleted: what they hold now may be ' +
          'someone else’s. Run the same again to have them read again.',
        t,
      ),
    ).toBe(
      "Impossible de lire ce que d'autres modifient dans Account pendant que SandForge écrit " +
        "(QUERY_TIMEOUT: too long), aucun de ces enregistrements n'a donc été écrasé ni supprimé : " +
        "ce qu'ils contiennent maintenant est peut-être à quelqu'un d'autre. Relancez la même " +
        "opération pour qu'ils soient relus.",
    );
  });

  it('says that someone, or the org’s automation, changed a record before its values came', async () => {
    await i18n.changeLanguage('fr');
    const automation =
      "The org's own automation changed it again each time it was about to be given its values " +
      'back, so it was left as it is (ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE: entity failed ' +
      'If-Unmodified-Since test on update). Run it again once that automation is through.';
    const left = removalReasonText(
      `Status set to Draft for the delete, and left there: the org refused Activated back — ${automation}`,
      t,
    );
    expect(left).toMatch(/^Statut passé à Draft pour la suppression/);
    expect(left).toContain("L'automatisation de l'org l'a modifié de nouveau");
    expect(left).toContain('(ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE: ');
    expect(
      removalReasonText(
        '2 written by Salesforce with an email went without WhoId: changed by someone before ' +
          'the rewind gave it the checkpoint’s values, left as it is now',
        t,
      ),
    ).toBe(
      '2 tâches écrites par Salesforce avec un e-mail sont restées sans WhoId : modifiée par ' +
        "quelqu'un avant que le retour arrière lui donne les valeurs du point de contrôle, " +
        'laissée telle quelle',
    );
  });

  it('names the relations to make again in the interface language, those left out counted', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        '12 of them are of accounts that stay. Make them again in the org: contact ' +
          '003000000000001AAA to account 001000000000001AAA, contact 003000000000002AAA to ' +
          'account 001000000000001AAA, and 10 more.',
        t,
      ),
    ).toBe(
      "12 d'entre elles concernent des comptes qui restent. Recréez-les dans l'org : contact " +
        '003000000000001AAA vers compte 001000000000001AAA, contact 003000000000002AAA vers ' +
        'compte 001000000000001AAA, et 10 de plus.',
    );
  });

  it('lists the fields a value was left on as the language lists them', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'Contact.Email, Contact.Phone: the value from before is no longer taken ' +
          '(INVALID_EMAIL_ADDRESS: no) — left as the run wrote it',
        t,
      ),
    ).toBe(
      "Contact.Email et Contact.Phone : la valeur d'avant n'est plus acceptée " +
        "(INVALID_EMAIL_ADDRESS: no) — laissé tel que l'exécution l'a écrit",
    );
  });

  it('writes the time records may be asked again as the language does', async () => {
    await i18n.changeLanguage('fr');
    const said = removalReasonText(
      'Bulk API job 750000000000001AAA, which writes them, is open and never closed: it writes ' +
        'nothing unless it is closed, and is ended when read again from 2026-12-08T08:10:00.000Z',
      t,
    );
    expect(said).toMatch(/^Le job Bulk API 750000000000001AAA, qui les porte, est ouvert/);
    expect(said).not.toMatch(/T08:10|\{\{/);
  });

  it('says what became of records sent again, and nothing of what became of none', async () => {
    const said =
      'The org could not lock 1200 record(s) (UNABLE_TO_LOCK_ROW), each sent again up to 3 ' +
      'times, a wait before each: 1199 deleted, 1 still refused.';
    await i18n.changeLanguage('fr');
    expect(removalReasonText(said, t)).toMatch(
      /^L'org n'a pas pu verrouiller 1\s200 enregistrements .* : 1\s199 supprimés et 1 encore refusé\.$/u,
    );
    await i18n.changeLanguage('ja');
    expect(removalReasonText(said, t)).toMatch(/削除 1,199 件.*まだ拒否されているもの 1 件。$/u);
  });

  it('says of records kept on the second try that someone changed them', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'Refused at first, sent again once the rest had gone: 2 deleted, 1 kept, changed by ' +
          'someone since they were first sent, 3 refused again.',
        t,
      ),
    ).toBe(
      "Refusés d'abord, renvoyés une fois le reste supprimé : 2 supprimés, 1 gardé, modifié par " +
        "quelqu'un depuis son premier envoi et 3 encore refusés.",
    );
  });

  it('says of an order left in Draft, or of all of them, which and why', async () => {
    await i18n.changeLanguage('fr');
    const order = '801000000000001AAA';
    expect(
      removalReasonText(
        `Order ${order}: Not set back to Draft for the delete, and still Activated: the org ` +
          'refused it — LOCKED: no',
        t,
      ),
    ).toMatch(new RegExp(`^Order ${order} : (?!Not set).*LOCKED: no$`, 'u'));
    expect(
      removalReasonText(
        'Order: Status set to Draft for the delete, and not read back to be restored: reset. ' +
          `Set to Draft, with the status each had: ${order} (Activated).`,
        t,
      ),
    ).toBe(
      'Order : Statut passé à Draft pour la suppression, et pas relu pour être rétabli : reset. ' +
        `Passés à Draft, avec le statut que chacun avait : ${order} (Activated).`,
    );
  });

  it('says a reason held in another in that language too', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'Relations of its contacts to other accounts could not be deleted: The org gave no answer for it.',
        t,
      ),
    ).toBe(
      "Les relations de ses contacts avec d'autres comptes n'ont pas pu être supprimées : L'org n'a donné aucune réponse pour lui.",
    );
  });

  it('says the object to add to a rewind that left a record for it', async () => {
    await i18n.changeLanguage('fr');
    const left =
      'Kept: records of Order this rewind leaves as they are hang from it: its deletion would ' +
      'delete them too, or Salesforce refuses it while they are there.';
    const known =
      'Gardé : des enregistrements de Order que ce retour arrière laisse tels quels en ' +
      "dépendent : sa suppression les supprimerait aussi, ou Salesforce la refuse tant qu'ils sont là.";
    expect(removalReasonText(`${left} Rewind Order with it to put it back.`, t)).toBe(
      `${known} Incluez Order dans le retour arrière pour le remettre en place.`,
    );
    expect(
      removalReasonText(left.replace('Order', 'an object this rewind was not limited to'), t),
    ).toBe(known.replace('Order', 'un objet hors de ce retour arrière'));
  });

  it('counts in that language what the org runs and does not name', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'Kept as it is: Salesforce answered it is no longer in the recycle bin, and making it ' +
          "again runs what Maple UAT runs as it is created (Case: 'Greet' and 3 more), which this " +
          'rewind did not ask about. Rewind again: its preview counts it to make again, and asks.',
        t,
      ),
    ).toContain("ce que Maple UAT exécute à sa création (Case: 'Greet' et 3 de plus)");
  });

  it('says each of two reasons given as one', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'LOCKED: no — Contact: given back once the Case, Order records hanging from it that the ' +
          'rewind deletes were gone, as those records held some of its values in place',
        t,
      ),
    ).toBe(
      'LOCKED: no — Contact : valeurs rendues une fois supprimés les enregistrements Case et Order ' +
        "qui en dépendent et que le retour arrière supprime, car ils figeaient certaines d'entre elles",
    );
  });

  it('says why a masking left stopped kept records from being put back', async () => {
    await i18n.changeLanguage('fr');
    expect(
      removalReasonText(
        'No more Contact records were put back: the masking in slices set-1 is still open, and ' +
          'those it has to mask again could not be noted — ENOSPC: no space left on device. Free ' +
          'room on the disk and restore again, or give that masking up first.',
        t,
      ),
    ).toMatch(/^Plus aucun enregistrement Contact n'a été remis/);
  });

  it("leaves the org's own words as they came", async () => {
    await i18n.changeLanguage('fr');
    const said = 'DELETE_FAILED: a Case still names it in AccountId';
    expect(removalReasonText(said, t)).toBe(said);
  });
});
