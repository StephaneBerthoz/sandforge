import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runNoteKeys, runTitleKeys } from '@sandforge/shared';
import i18n from '../i18n';
import de from '../i18n/locales/de.json';
import en from '../i18n/locales/en.json';
import es from '../i18n/locales/es.json';
import fr from '../i18n/locales/fr.json';
import ja from '../i18n/locales/ja.json';
import ptBR from '../i18n/locales/pt-BR.json';
import { runNoteText, runTitleText } from './runNotes';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja };
const REFUSAL = 'DUPLICATE_VALUE: duplicate value found on record 001000000000001AAA.';
const NOT_LINKED =
  'Not linked to the record the target names: Phone holds a phone number of the range kept for ' +
  "fiction, which two people may share, and that record does not carry this one's name.";
/** What no key says by itself: what joins the items of a list, and an option a sentence names. */
const BESIDE = [
  'runNotes.and',
  'runNotes.or',
  'runNotes.andMore',
  'runNotes.ways.neutralize',
  'runNotes.ways.delete',
];

/** The text one catalogue holds under a key, or its last plural form. */
function textAt(catalogue: object, key: string): string | undefined {
  const at = (path: string): unknown =>
    path
      .split('.')
      .reduce<unknown>(
        (held, name) => (held as Record<string, unknown> | undefined)?.[name],
        catalogue,
      );
  const said = at(key) ?? at(`${key}_other`);
  return typeof said === 'string' ? said : undefined;
}

describe('runNoteText', () => {
  beforeAll(() => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    [
      'refused or held back by an earlier part of this run',
      'Account 001000000000001AAA : refusé ou retenu par une partie précédente de cette exécution',
    ],
    [
      "a person account's contact goes in with its account, which this run did not write",
      "Account 001000000000001AAA : le contact d'un compte personnel entre avec son compte, que " +
        "cette exécution n'a pas écrit",
    ],
    // The target's own words stay as they came.
    [
      'DUPLICATE_VALUE: duplicate value found',
      'Account 001000000000001AAA: DUPLICATE_VALUE: duplicate value found',
    ],
    [
      'UNABLE_TO_LOCK_ROW: unable to obtain access — sent again 3 times, waiting longer each ' +
        'time: the target still could not lock a record the write needed.',
      'Account 001000000000001AAA: UNABLE_TO_LOCK_ROW: unable to obtain access — Renvoyé 3 fois, ' +
        "après une attente chaque fois plus longue : la cible n'a toujours pas pu verrouiller un " +
        "enregistrement dont l'écriture avait besoin.",
    ],
  ])('says what a row held back waits for: %s', async (why, said) => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(i18n.t, `Contact 003000000000001AAA: Account 001000000000001AAA: ${why}`),
    ).toBe(`Contact 003000000000001AAA: ${said}`);
  });

  it('says why a refused row is linked to none and what has it written, under what the target said', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(
        i18n.t,
        `${REFUSAL} ${NOT_LINKED} To have it written as a new record, give it another number in ` +
          "the source, or leave Phone out of Contact's fields (--exclude Contact.Phone).",
      ),
    ).toBe(
      `${REFUSAL} Pas lié à l'enregistrement que la cible nomme : Phone contient un numéro de ` +
        'téléphone de la plage réservée à la fiction, que deux personnes peuvent partager, et ' +
        "cet enregistrement ne porte pas le nom de celui-ci. Pour qu'il soit écrit comme un " +
        'nouvel enregistrement, donnez-lui un autre numéro dans la source, ou laissez Phone hors ' +
        'des champs de Contact (--exclude Contact.Phone).',
    );
  });

  it('says each call of updates that failed, those the org answered for as it did', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(
        i18n.t,
        "Taken, and left as the platform copied them, without the fields of the source's lines: " +
          '200 not updated: socket hang up | 0QL000000000001AAA: The org gave no answer for it. | ' +
          '12 not sent: the run was cancelled first',
      ),
    ).toMatch(
      new RegExp(
        ' : 200 non mis à jour : socket hang up \\| ' +
          "0QL000000000001AAA: L'org n'a rien répondu pour cet enregistrement. \\| " +
          "12 non envoyés : l'exécution a été annulée avant$",
        'u',
      ),
    );
  });

  it('says what a Bulk API job wrote and refused that no row was matched to, the ids past ten counted', async () => {
    await i18n.changeLanguage('fr');
    const ids = Array.from({ length: 10 }, (_, n) => `0010000000000${String(10 + n)}AAA`);
    expect(
      runNoteText(
        i18n.t,
        'No result returned by Bulk API job; the job wrote 12 record(s) no row was matched to: ' +
          `${ids.join(', ')} and 2 more; it did not write 3 row(s) no row was matched to, the ` +
          'first for: REQUIRED_FIELD_MISSING: no name',
      ),
    ).toBe(
      "Le job Bulk API n'a renvoyé aucun résultat pour cet enregistrement. Le job a écrit 12 " +
        "enregistrements qui n'ont pu être rapprochés d'aucune ligne envoyée : " +
        `${ids.join(', ')} et 2 de plus. Lignes qu'il n'a pas écrites, impossibles à rapprocher ` +
        'elles aussi : 3, la première pour cette raison : REQUIRED_FIELD_MISSING: no name',
    );
  });

  it('says what a filter kept out of the clone, and the clone that reads it', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(
        i18n.t,
        '2 Case records under the records cloned were left out by the filter on Case. A clone ' +
          'without that filter reads them.',
      ),
    ).toBe(
      '2 enregistrements Case sous les enregistrements clonés ont été laissés de côté par le ' +
        'filtre sur Case. Un clone sans ce filtre les copie.',
    );
  });

  it('says that Salesforce gave no reason, whatever the writer called it', async () => {
    await i18n.changeLanguage('fr');
    for (const said of ['Unknown error', 'Bulk error', 'Refused without a reason']) {
      expect(runNoteText(i18n.t, said)).toBe(fr.runNotes.answer.noReason);
    }
  });

  it('names the option of the page a sentence sends to, in the page’s language', async () => {
    await i18n.changeLanguage('fr');
    const said = runNoteText(
      i18n.t,
      'Not linked to the record the target names, which may be another one: the copy drew Phone ' +
        'itself, a contact point that reaches no one. With the emails and phone numbers written ' +
        'as read (tick Keep emails and phone numbers as they are), it is linked to the record ' +
        'that holds its own value, or written when none does.',
    );
    expect(said).toContain(`cochez ${fr.runResults.contactPoints.keep}`);
    expect(said).not.toContain('{{');
  });

  it('names the button that deletes what a clone created as the page calls it', async () => {
    await i18n.changeLanguage('fr');
    const line =
      'PERSON_ACCOUNT_NOT_WRITTEN: this is the contact of a person account this clone read and ' +
      'could not write. Salesforce creates it with its account and takes no copy of it alone. ' +
      'Under Account, these results say why the account was not written. Correct that, click ' +
      'Delete what this run created, then run the clone again.';
    const said = runNoteText(i18n.t, line);
    expect(said).toMatch(/^PERSON_ACCOUNT_NOT_WRITTEN: c'est le contact d'un compte personnel/);
    expect(said).toContain(`cliquez sur « ${fr.runRemoval.sync.remove} », puis relancez le clone.`);
  });

  it.each(Object.entries(LOCALES))(
    'holds the name of that button as the button has it in %s',
    (_language, catalogue) => {
      expect(catalogue.runNotes.ways.delete).toBe(catalogue.runRemoval.sync.remove);
    },
  );

  it('says which rule refused a record at the top of the page, and why it went no further', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(
        i18n.t,
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Adresse interdite — Validation rule No_Invalid of the ' +
          'target refused the row without naming a field. It reads Email, which the run wrote ' +
          'unreachable: none of the other forms that reach no one was taken, and the target ' +
          'requires Email.',
      ),
    ).toBe(
      'FIELD_CUSTOM_VALIDATION_EXCEPTION: Adresse interdite — La règle de validation No_Invalid ' +
        "de la cible a refusé la ligne sans nommer de champ. Elle lit ce que l'exécution a rendu " +
        "injoignable : Email. Aucune des autres formes qui ne joignent personne n'a été " +
        'acceptée, et la cible exige Email.',
    );
  });

  it('says what a clone’s graph stopped before, and the depth that brings it', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(
        i18n.t,
        '2 AccountContactRelation records of the Account and Contact records cloned were left ' +
          'out: the graph of this clone stops before AccountContactRelation. A clone 3 levels ' +
          'deep, with a higher cap on its objects, brings them.',
      ),
    ).toBe(
      '2 enregistrements AccountContactRelation des enregistrements Account et Contact clonés ont ' +
        "été laissés de côté : le graphe de ce clone s'arrête avant AccountContactRelation. Un " +
        "clone de profondeur 3, avec un plafond d'objets plus haut, les apporte.",
    );
  });

  it('says what a task linked to the platform’s went without, and leaves the refusal whole', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(
        i18n.t,
        '1 linked without Status: the target refused the update, CUSTOM: done, or closed',
      ),
    ).toBe('1 liée sans Status : la cible a refusé la mise à jour. CUSTOM: done, or closed');
  });

  it('counts the fields past the five a sentence names', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(
        i18n.t,
        'Written with A__c, B__c and 3 more, which this org requires and the template names no ' +
          'rule for.',
      ),
    ).toContain('A__c, B__c et 3 de plus');
  });

  it('says what the run says of a refusal a note of the row holds', async () => {
    await i18n.changeLanguage('fr');
    const said = runNoteText(
      i18n.t,
      `Sent again without Fax after the first refusal: ${REFUSAL} ${NOT_LINKED} [Phone]`,
    );
    expect(said).toContain(`Renvoyé sans Fax, après ce refus : ${REFUSAL} Pas lié à`);
    expect(said).toMatch(/celui-ci\. \[Phone\]$/);
  });

  it('names with "or" what a clone found under none of its names', async () => {
    await i18n.changeLanguage('fr');
    expect(
      runNoteText(i18n.t, 'No BusinessHours of the target org is named "Day" or "Night" either.'),
    ).toBe("Aucun BusinessHours de l'org cible ne se nomme non plus « Day », ou « Night ».");
  });

  it.each(Object.entries(LOCALES))(
    'sends to the buttons and the tabs of the clone as %s calls them',
    (_, held) => {
      const owners = textAt(held, 'runNotes.forge.inactiveOwners');
      for (const label of [
        'runResults.owners.title',
        'forge.phaseName.review',
        'forgeRun.review.controlsTab',
      ]) {
        expect(owners, label).toContain(textAt(held, label));
      }
      expect(textAt(held, 'runNotes.forge.draft.shortWaysOut')).toContain(
        textAt(held, 'forgeRun.retryFailed'),
      );
    },
  );

  it('says what hit a limit on a call of a seed, after the object it names', async () => {
    await i18n.changeLanguage('fr');
    const said = (who: string): string =>
      runNoteText(
        i18n.t,
        `Contact: ${who} hit Too many SOQL queries on a call of 150: sent 75 at a time, 1 call more.`,
      );
    const end =
      ' a dépassé Too many SOQL queries sur un appel de 150 : les enregistrements ont été ' +
      'envoyés par 75 à la fois, 1 appel de plus.';
    expect(said('Ledger_Trigger')).toBe(`Contact: Ledger_Trigger${end}`);
    expect(said("The target's automation")).toBe(
      `Contact : un déclencheur ou un Flow de la cible${end}`,
    );
  });

  it('says of a call that never reached the org what stopped it, by the proxy and the org it names', async () => {
    await i18n.changeLanguage('fr');
    const said = (text: string): string => runNoteText(i18n.t, text);
    const neverSent =
      'The connection to Sales UAT was lost before the call was sent: the org ' +
      'never had it. Check the network of this machine, then try again. Where it goes out ' +
      'through a proxy, HTTPS_PROXY names it.';
    const itsWords =
      "La connexion à Sales UAT a été perdue avant l'envoi de l'appel : l'org ne " +
      "l'a jamais reçu. Vérifiez le réseau de cette machine, puis réessayez. Si elle sort par " +
      'un proxy, HTTPS_PROXY le nomme.';
    expect(said(neverSent)).toBe(itsWords);
    expect(said(`socket hang up; sent again: ${neverSent}`)).toBe(
      `socket hang up ; renvoyé : ${itsWords}`,
    );
    expect(
      said(
        'PROXY_REFUSED: The proxy the "http.proxy" setting of VS Code names, ' +
          'http://proxy.example.test:8080, refused the call to acme.my.salesforce.com: it asks ' +
          'for a user and a password (HTTP 407 Proxy Authentication Required).',
      ),
    ).toBe(
      'PROXY_REFUSED: Le proxy indiqué par le réglage « http.proxy » de VS Code ' +
        "(http://proxy.example.test:8080) a refusé l'appel vers acme.my.salesforce.com : il " +
        'demande un utilisateur et un mot de passe (HTTP 407 Proxy Authentication Required).',
    );
    expect(
      said('Connection failed for "uat": Sales UAT could not be reached (getaddrinfo ENOTFOUND).'),
    ).toBe(
      "La connexion à « uat » a échoué : Sales UAT n'a pas pu être atteinte (getaddrinfo ENOTFOUND).",
    );
  });

  it("says what the run had changed of a record, after the target's refusal of it", async () => {
    const line =
      "REQUIRED_FIELD_MISSING: Niveau manquant (the run left out of the source's record what the " +
      'target does not take: Level__c: "Urgent" not a value of the field in the target, left out; ' +
      'it replaced in the source\'s record what the target does not take: Tier__c: "Or" not ' +
      'allowed for record type Web, replaced by "Argent", the first value record type Web allows: ' +
      'the field is required and has no default there)';
    await i18n.changeLanguage('fr');
    expect(runNoteText(i18n.t, line)).toBe(
      "REQUIRED_FIELD_MISSING: Niveau manquant (de l'enregistrement source, l'exécution a laissé " +
        'de côté ce que la cible n\'accepte pas : Level__c : "Urgent" — pas une valeur du champ ' +
        'dans l\'org cible, laissée de côté ; elle a remplacé : Tier__c : "Or" — non autorisée ' +
        "pour le type d'enregistrement Web, remplacée par Argent, la première valeur qu'autorise " +
        "le type d'enregistrement Web : le champ est obligatoire et ce type d'enregistrement ne " +
        'lui donne pas de valeur par défaut)',
    );
  });

  it('gives back any other line as it came', async () => {
    await i18n.changeLanguage('fr');
    expect(runNoteText(i18n.t, REFUSAL)).toBe(REFUSAL);
  });

  it.each(Object.entries(LOCALES))(
    'holds every sentence in %s, with what each names',
    (_, held) => {
      const holes = (text = ''): string[] => [...new Set(text.match(/\{\{\w+\}\}/g) ?? [])].sort();
      for (const key of [...runNoteKeys(), ...runTitleKeys(), ...BESIDE]) {
        expect(textAt(held, key), key).toBeTruthy();
        expect(holes(textAt(held, key)), key).toEqual(holes(textAt(en, key)));
      }
    },
  );
});

describe('runTitleText', () => {
  beforeAll(() => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says what a line of a clone is about, its counts and what the platform writes among it', async () => {
    await i18n.changeLanguage('fr');
    const said = (text: string): string => runTitleText(i18n.t, text);
    expect(said('AccountId → Account (1 record)')).toBe('AccountId → Account (1 enregistrement)');
    expect(said('FeedItemId → tracked change (3 records)')).toBe(
      'FeedItemId → changement suivi (3 enregistrements)',
    );
    expect(said('Contact batch 1/3: 200 records not written')).toBe(
      'Contact, lot 1/3 : 200 enregistrements non écrits',
    );
    expect(said('Contact batch 1/3, by REST: 2 records may have been written')).toBe(
      'Contact, lot 1/3, par REST : 2 enregistrements peut-être écrits',
    );
    expect(said('Case: at least 2 left out by its filter')).toBe(
      'Case : au moins 2 laissés de côté par son filtre',
    );
    expect(said('(node-level skip)')).toBe("(l'objet entier)");
    expect(said('CaseComment: at least 30 left out, past the graph')).toBe(
      'CaseComment : au moins 30 laissés de côté, au-delà du graphe',
    );
  });

  it('gives back the name of one record as it came', async () => {
    await i18n.changeLanguage('fr');
    const name = 'Order 801000000000001AAA Status=Activated';
    expect(runTitleText(i18n.t, name)).toBe(name);
  });
});
