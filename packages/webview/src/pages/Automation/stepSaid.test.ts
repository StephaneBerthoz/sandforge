import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stepWordKeys } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { stepText } from './stepSaid';

const LOCALES = { en, fr, de, es, 'pt-BR': ptBR, ja } as const;

/** The words a catalogue holds under a key, with a count or without. */
function heldUnder(catalogue: unknown, key: string): string | undefined {
  const at = key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? ((node as Record<string, unknown>)[part] ??
            (node as Record<string, unknown>)[`${part}_other`])
          : undefined,
      catalogue,
    );
  return typeof at === 'string' ? at : undefined;
}

beforeAll(async () => {
  for (const [language, catalogue] of Object.entries(LOCALES)) {
    i18n.addResourceBundle(language, 'translation', catalogue);
  }
  await i18n.changeLanguage('fr');
});
afterAll(async () => {
  await i18n.changeLanguage('en');
});

const inFrench = (text: string): string => stepText(i18n.t, text);
/** Thousands and signs apart by a space the language chooses, told as a plain one. */
const plain = (text: string): string => text.replace(/[\u00a0\u202f]/g, ' ');

describe('what a step says, in the interface language', () => {
  it.each(Object.entries(LOCALES))('has its words in %s', (_, catalogue) => {
    expect(stepWordKeys().filter((key) => heldUnder(catalogue, key) === undefined)).toEqual([]);
  });

  it('says a Sync with its counts, its name and its org kept', () => {
    const said = plain(
      inFrench(
        'Synced "Accounts to dev" into dev: 1,200 records written, 0 failed and 2 skipped of 1,202 read.',
      ),
    );
    expect(said).toBe(
      '« Accounts to dev » synchronisé vers dev. Lus : 1 202, écrits : 1 200, en échec : 0, ignorés : 2.',
    );
  });

  it('names the field a Sync step writes that came since its object was last read whole', () => {
    const said = plain(
      inFrench(
        'Synced "Accounts to dev" into dev: 0 records written, 0 failed and 0 skipped of 0 read; ' +
          "Account read from the last run's watermark; the run writes Region__c, Tier__c of " +
          'Account, which it did not when it last read that object in full: 412 records not ' +
          'changed since hold a value there that no delta run writes: have it written by a full ' +
          'run, "Run full next time" beside the configuration, or its mode set to full.',
      ),
    );
    expect(said).toContain("l'exécution écrit Region__c, Tier__c de Account, ce qu'elle ne");
    expect(said).toMatch(/n'écrit : 412\. Lancez la configuration en complet pour les copier\.$/);
  });

  it('says why a Rewind step was refused, and what lifts it', () => {
    const said = plain(
      inFrench(
        "Undo couldn't bring back 3 Contact record(s) this rewind deletes: Salesforce undeletes " +
          'them only with their parent, which stays. Rewind refused; turn on acceptNoUndo in the ' +
          'step and confirm it again to rewind all the same. No record was written.',
      ),
    );
    expect(said).toBe(
      "L'annulation ne pourrait pas rétablir 3 enregistrements Contact que ce retour arrière " +
        "supprime : Salesforce ne les rétablit qu'avec leur parent, qui reste. Retour arrière " +
        "refusé ; dans l'étape, acceptez les suppressions que « Annuler » ne pourrait pas " +
        "ramener, puis confirmez de nouveau l'étape pour revenir en arrière quand même. Rien " +
        "n'a été écrit.",
    );
  });

  it('names what sends the emails a masking step is refused for', () => {
    const said = inFrench(
      'Anonymize step "Mask": dev delivers every email its automation sends (Setup > ' +
        'Deliverability: All email), and what still runs as this masking writes its records sends ' +
        'some: flow "Notify", process "Old" (its definition was not read) and 2 more on Contact; ' +
        'workflow rule "A, b. C" (hidden by the package acme) on Lead. They go to the addresses ' +
        'the records and the alerts name: those of the records this masking writes, as they hold ' +
        "them, the records' owners, the records already in dev, and an address an alert names. " +
        'Nothing was written. Turn on acceptEmails in the step to mask all the same, set the ' +
        "org's deliverability to System email only, or turn off what sends them.",
    );
    expect(said).toMatch(/^Étape « Mask » : dev délivre tous les e-mails/);
    expect(said).toContain('Flow « Notify » sur Contact');
    expect(said).toContain("Processus « Old » sur Contact (sa définition n'a pas été lue)");
    expect(said).toContain('Règle de workflow « A, b. C » sur Lead');
    expect(said).toContain('acme');
    expect(said).not.toMatch(/\b(?:which|step|records|flow "|delivers)\b/);
  });

  it('says what a masking step left in part, the fields kept listed as the language lists them', () => {
    expect(
      inFrench(
        '5 of Contact still hold their values; 10 masked in part (Lead: Description, Email (3) ' +
          'and LastName kept; Case: A__c, B__c and 3 more kept).',
      ),
    ).toBe(
      'Gardent encore leurs valeurs : Contact 5 ; masqués en partie : 10 (Lead : Description, ' +
        'Email (3) et LastName gardés, Case : A__c, B__c et 3 autres champs gardés).',
    );
  });

  it('says what a masking step had masked when it was cancelled, and what it left', () => {
    const said = inFrench(
      'Anonymize step "Mask" was cancelled: it masked 4 records in dev before the stop, and 3 ' +
        'still hold their values; no snapshot was kept.',
    );
    expect(said).toContain(
      "Enregistrements qu'elle a masqués dans dev avant l'arrêt : 4, gardant encore leurs valeurs : 3",
    );
    expect(said).not.toMatch(/\b(?:before|still|hold)\b/);
  });

  it('says whose changes the posts a masking left say, and why it made some', () => {
    const said = inFrench(
      'Feed: 5 post(s) of the masked records still hold a value of a masked field (LeadFeed 5): ' +
        'this run made 3 of them, because a duplicate rule refused the update that makes no ' +
        'post, and the org then took the other; the others say changes it did not make. A run ' +
        'asked to delete the field history deletes them all. The run stopped before it counted ' +
        'those of 6 masked record(s).',
    );
    expect(said).toContain('une règle de doublon a refusé');
    expect(said).toContain("les autres disent des modifications qu'elle n'a pas faites");
    expect(said).toMatch(/l'exécution s'étant arrêtée avant : 6\.$/);
    expect(said).not.toMatch(/\b(?:post|because|the|run)\b/);
  });

  it('names what fires as a masking step writes', () => {
    const said = inFrench(
      'Anonymize step "Mask": dev runs automation as this masking writes over its records: ' +
        'Contact: flow "Notify" (as it is masked, after save); Lead: Apex trigger LeadTrigger ' +
        '(as it is masked, before and after save). Nothing was written. Turn on ' +
        'acceptAutomation in the step to mask all the same, or turn that automation off in dev ' +
        'first.',
    );
    expect(said).toContain(
      'Flow « Notify » sur Contact ; Déclencheur Apex « LeadTrigger » sur Lead. Rien',
    );
  });

  it("gives what refuses a step in the words of its own page, after the step's name", () => {
    const said = plain(
      inFrench(
        'Anonymize step "Mask": This masking would make dev send about 1200 single emails (3 per ' +
          'Contact), 5 of 15 left today: past them, each record whose flow fails in the save is ' +
          "refused (CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails stop for the rest of " +
          'the day. Turn off what sends them, or mask fewer records. Nothing was written.',
      ),
    );
    expect(said).toMatch(/^Étape « Mask » : /);
    expect(said).toContain('1 200 e-mails');
    expect(said).not.toContain('Turn off');
  });

  it.each([
    ['Pipeline sync cancelled (confirmation declined).', fr.refusals.syncDeclined],
    [
      'The seed was cancelled before it wrote anything. Nothing was written.',
      fr.common.refusal.seedWriteDeclined,
    ],
    [
      'Operation blocked by Production Guard: gelé.',
      fr.common.refusal.guardBlocked.replace('{{reason}}', 'gelé.'),
    ],
  ])('says what refused a Seed or a Sync step before it started: %s', (text, said) => {
    expect(inFrench(text)).toBe(said);
  });

  it("gives an org's own words as they came, and says the rest", () => {
    expect(inFrench('socket hang up')).toBe('socket hang up');
    expect(inFrench('Pre-check "Gate" failed on uat: socket hang up.')).toBe(
      'La vérification préalable « Gate » a échoué sur uat : socket hang up.',
    );
  });

  it('sets a bracket apart from what goes on after it', () => {
    expect(
      inFrench(
        'Anonymize step "Mask" was cancelled: it masked 5 records in dev (1 more held nothing to ' +
          'mask) before the stop, and 2 still hold their values; no snapshot was kept.',
      ),
    ).toContain(") avant l'arrêt");
  });

  it('writes Japanese with its own signs', async () => {
    await i18n.changeLanguage('ja');
    const said = stepText(i18n.t, 'Step "Pause" timed out after 1000 ms. Nothing was written.');
    await i18n.changeLanguage('fr');
    expect(said).toBe(
      'ステップ「Pause」は 1,000 ms でタイムアウトしました。何も書き込まれていません。',
    );
  });

  it('gives an hour at the clock of who reads it', () => {
    // The run writes it in UTC; these tests read at a clock nine hours ahead.
    const said = inFrench(
      'Rewound dev to the checkpoint ck-1: 2 deleted, 1 given their values back, 1 brought back ' +
        'from the recycle bin, with 12 API requests; Undo on the Checkpoints page reverses it ' +
        'until 2026-11-14T02:01:00.000Z.',
    );
    expect(said).toContain('11:01');
    expect(said).not.toContain('02:01');
  });
});
