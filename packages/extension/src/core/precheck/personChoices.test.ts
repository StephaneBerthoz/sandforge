import { describe, expect, it } from 'vitest';

import { saysAnOptOut, speaksOfAChoice } from './personChoices.js';

/** The names of a list, one per word. */
const listed = (names: string): string[] => names.trim().split(/\s+/);

/** Of the names of a list, those read as `says`, each its own label. */
const read = (says: typeof saysAnOptOut, names: string): string[] =>
  listed(names).filter((name) => says(name, name));

/** Of labels of a field whose name says nothing, those read as `says`. */
const labelled = (says: typeof saysAnOptOut, labels: readonly string[]): string[] =>
  labels.filter((label) => says('Flag_1__c', label));

describe('saysAnOptOut', () => {
  it('reads the platform’s opt-outs and an admin’s, by the words of the API name', () => {
    const names = `HasOptedOutOfEmail HasOptedOutOfFax PersonHasOptedOutOfEmail DoNotCall
      PersonDoNotCall HasOptedOutTracking crm__HasOptedOutOfMobile__pc Email_Opt_Out__c
      SmsOptOut__c Optout__c Religion_Opt_Out__c Opt_Out_Of_Ethnicity_Survey__c
      Unsubscribed__c Do_Not_Contact__c Do_Not_Sell__c Ne_Pas_Contacter__c Desinscrit__c`;
    expect(read(saysAnOptOut, names)).toEqual(listed(names));
  });

  it('reads a refusal, an objection and a withdrawn consent, in English and in French', () => {
    const names = `Refus_Contact__c Refuse__c Marketing_Refusal__c Refus_Enquete_Religion__c
      Opposition_Demarchage__c Oppose_Prospection__c GDPR_Objection__c Objects_To_Profiling__c
      Ne_Plus_Contacter__c Stop_SMS__c StopSMS__c Stop_Pub__c No_Marketing__c DNC__c
      Do_Not_Process__c Processing_Restricted__c Should_Not_Be_Contacted__c
      Consent_Withdrawn__c Consent_Refused__c Consent_Revoked__c Withdrawn_Consent__c
      Marketing_Consent_Has_Been_Withdrawn__c No_Consent__c Declined_Marketing__c
      Consentement_Retire__c Retrait_Du_Consentement__c Sans_Consentement__c Pas_De_Demarchage__c
      Desabonne__c Bloctel__c ShouldForget Right_To_Be_Forgotten__c Droit_Oubli__c`;
    expect(read(saysAnOptOut, names)).toEqual(listed(names));
  });

  it('reads one by its label, accents, apostrophes and hyphens included', () => {
    const labels = [
      'Health survey opt-out',
      'Désabonnée des e-mails',
      "Refuse d'être contacté",
      'Refuse d’être contactée',
      'Opposition au démarchage',
      "S'oppose à la prospection",
      'Ne souhaite pas être contacté',
      'Ne souhaite plus recevoir de SMS',
      "N'a pas donné son accord",
      'Consentement refusé',
      "Doesn't want to be contacted",
      'Objects to profiling',
      'No e-mails',
    ];
    expect(labelled(saysAnOptOut, labels)).toEqual(labels);
    expect(labelled(saysAnOptOut, ['Declared disability', 'Né en France'])).toEqual([]);
  });

  it('leaves what accepts, what is health data, and a word that holds one', () => {
    expect(
      read(
        saysAnOptOut,
        `Email_Opt_In__c Marketing_Consent__c Consent_Given__c Subscribed__c
        Do_Not_Resuscitate__c Ne_Pas_Reanimer__c Optional__c Option_Outdoor__c Disability__c
        Adopt_Outreach__c Processed__c Unforgettable__c Ne_En_France__c`,
      ),
    ).toEqual([]);
  });

  it('leaves what was refused to the person, what no one asked, and the same words of something else', () => {
    expect(
      read(
        saysAnOptOut,
        `Credit_Refused__c Visa_Refused__c Refus_De_Pret__c Dossier_Refuse__c Card_Declined__c
        Application_Withdrawn__c Refuse_Collection__c Opposition_Party_Member__c
        Political_Opposition__c Opposition_Carte__c Mise_En_Opposition__c Opposite_Sex__c
        Sales_Objection_Handled__c Objective_Met__c Object_Checked__c Bus_Stop__c Stop_Payment__c
        Non_Stop_Flight__c No_Show__c No_Email_Address__c No_Contact_Since_March__c
        Never_Contacted__c Not_Contacted__c Sans_Contact__c`,
      ),
    ).toEqual([]);
  });
});

describe('speaksOfAChoice', () => {
  it('reads a consent, a refusal or an objection wherever its word stands, a refusal of any thing too', () => {
    const names = `Marketing_Consent__c Consent_Given__c Email_Opt_In__c Subscribed__c
      Accepts_Marketing__c Autorise_Photo__c CanStorePiiElsewhere Refus_Contact__c
      Credit_Refused__c Do_Not_Invite__c`;
    expect(read(speaksOfAChoice, names)).toEqual(listed(names));
  });

  it('reads one by a label in another language', () => {
    const labels = [
      'Accord RGPD',
      'Einwilligung Newsletter',
      'Widerspruch gegen Werbung',
      'Werbesperre',
      'Consentimiento de datos',
      'Se opone al tratamiento',
      'No contactar',
      'Não contatar',
      'Consenso marketing',
      '同意済み',
      'メール配信停止',
    ];
    expect(labelled(speaksOfAChoice, labels)).toEqual(labels);
  });

  it('leaves what says who someone is, and what none of these words says', () => {
    expect(
      read(
        speaksOfAChoice,
        `RQTH__c Flag_9__c Disability__c Has_Allergy__c Smoker__c Is_Minor__c Permis_B__c
        Do_Not_Resuscitate__c Ne_Pas_Reanimer__c Refuse_Collection__c Opposition_Party_Member__c
        Opposite_Sex__c Optional__c Ne_En_France__c`,
      ),
    ).toEqual([]);
  });
});
