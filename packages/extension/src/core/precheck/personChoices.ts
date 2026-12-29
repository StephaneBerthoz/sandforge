import { apiNameWords } from '@sandforge/shared';

import { wordsRegex } from './wordsRegex.js';

/**
 * Whether a checkbox records what a person chose: a refusal, which no run
 * that anonymizes unticks whoever names the field personal, or a consent, a
 * refusal or an objection in words this file knows less well, which none
 * unticks when the org's classification alone names it.
 *
 * Unticked, "Refuse to be contacted" says the person agreed to it, and a
 * campaign run on the copy reaches someone who had asked for the opposite. A
 * checkbox left ticked by mistake says a little too much of them, and is
 * named; so in doubt, it is left.
 *
 * Read on the words of the API name and on the label, both without their
 * accents, apostrophes and hyphens.
 */

/** What someone asks not to have done to them, in English: "do not call", "never email". */
const DONE_TO_SOMEONE =
  '(?:call|contact|e ?mail|mail|phone|telephone|text|sms|fax|write to|visit|disturb|solicit|' +
  'canvass|market|target|track|profile|process|sell|share|disclose|publish|photograph)';

/** The same, after "not to be", "should not be": "contacted", "profiled". */
const HAD_DONE = `(?:${DONE_TO_SOMEONE}(?:e?d)?|sold|written to)`;

/** What reaches someone, and what is made of their data, in English and in French. */
const REACHES_SOMEONE =
  '(?:marketing|cold calls?|calls?|mailings?|e ?mailings?|e ?mails|sms|texts|newsletters?|' +
  'solicitations?|solicitors?|canvassing|advertising|ads|tracking|profiling|promotions?|spam|' +
  'demarchages?|prospection|publicites?|pub|sollicitations?|relances?|appels?|courriers?|' +
  'courriels|profilage)';

/** The same, begun with a verb in French: "ne plus contacter", "ne pas être démarché". */
const FAIT_A_QUELQU_UN =
  '(?:appel|contact|sollicit|demarch|relanc|rappel|derang|telephon|joindre|ecrire|envoy|transmettr|' +
  'transmis|partag|vendre|vendu|diffus|publi|trait|profil|ced|recevoir|photograph|film)[a-z]*';

/** A consent, by the words that name one. */
const CONSENT = '(?:consent|consents|consentements?|permissions?|opt ?in)';

/** What ends a consent, or says there was none. */
const WITHDRAWN =
  '(?:withdrawn|withdrew|refused|revoked|denied|declined|rejected|removed|withheld|rescinded|' +
  'cancell?ed|not given|not granted|retiree?|refusee?|revoquee?|annulee?|non donnee?)';

/**
 * What an organization refuses someone, or stops for its own reasons: a loan,
 * a visa, an application, a payment. Such a refusal is not the person's.
 */
const REFUSED_TO_THEM =
  '(?:credit|loan|mortgage|visa|application|claim|permit|entry|admission|payment|card|cheque|check|' +
  'invoice|order|delivery|shipment|quote|request|dossier|demande|candidature|pret|paiement|carte|' +
  'facture|commande|livraison|devis|remboursement|sinistre)';

/**
 * What says that someone asked not to be reached, tracked, sold or kept, in
 * the English and the French the detector reads what someone is in. Not "do
 * not" or "ne pas" alone: "do not resuscitate" is health data.
 */
const REFUSAL = wordsRegex(
  'opt(?:ed|ing|s)? ?outs?',
  'unsubscrib(?:e|ed|es)',
  'dnc',
  `do ?not ?${DONE_TO_SOMEONE}`,
  `(?:don ?t|never|must not|should not) ${DONE_TO_SOMEONE}`,
  // Not "never contacted", nor "not contacted", which say what was not done yet.
  `(?:not (?:to )?be|never be) ${HAD_DONE}`,
  '(?:do|does|did) not (?:want|wish|consent|agree|accept|allow|authori[sz]e)',
  '(?:don|doesn|didn) ?t (?:want|wish|consent|agree|accept|allow|authori[sz]e)',
  '(?:wish(?:es|ed)?|prefers?|preferred|ask(?:s|ed)?) not to',
  // "No email address", "no calls since March" say nothing the person asked.
  `no (?:more |further )?(?:${REACHES_SOMEONE}|e ?mail|contact|phone calls?|consent|permission)` +
    '(?! (?:address(?:es)?|numbers?|info|information|details?|data|known|found|provided|given|' +
    'made|logged|since|yet|role|person|budget|plan|source|owner|history|connue?|trouvee?|depuis))',
  `stop ?(?:all )?(?:${REACHES_SOMEONE}|e ?mail|mails?|contact(?:s|ing)?|calling|texting|processing)`,
  `(?:marketing|e ?mail|sms|mailing|newsletter|tracking|profiling|cookies) ` +
    '(?:declined|refused|prohibited|forbidden|disallowed|suppressed)',
  `(?:declin|reject|prohibit|forbid)(?:s|es|ed|den)? (?:all |any |to be )?(?:${REACHES_SOMEONE}|contact(?:ed)?|cookies)`,
  `exclu(?:de|ded|sion|re|e|es) (?:from|of|du|des|de la|de) (?:all )?(?:${REACHES_SOMEONE}|campaigns?|campagnes?)`,
  // An objection to a processing, not a buyer's a salesperson answers.
  '(?<!(?:sales|price|pricing|budget|buyer|buying) )objections?' +
    '(?! (?:handling|handled|overcome|resolved|training))',
  '(?:objects|objecting) to',
  'objected',
  `${CONSENT}(?: [a-z]+){0,3} ${WITHDRAWN}`,
  `(?:${WITHDRAWN}|withdraws?|withdrawal|revocation|revokes?|denies|declines|without|non|not|retrait|absence|sans)` +
    `(?: [a-z]+){0,2} ${CONSENT}`,
  'non consent(?:ant|ante|i|ie|ing)',
  // A right the GDPR gives: to be forgotten, to have a processing restricted.
  'should ?(?:be )?forg[eo]t(?:ten)?',
  'to be forgotten',
  'forget (?:me|them|person|contact|individual)',
  '(?:erasure|deletion) request(?:ed|s)?',
  'droit (?:a )?(?:l ?)?oubli',
  '(?:demande (?:de |d )?(?:effacement|suppression)|(?:effacement|suppression) demandee?)',
  '(?:processing restrict(?:ed|ion)|restrict(?:ed|ion)? (?:of |on )?processing|limitation du traitement)',
  // The lists people put their number on, in France and in Belgium.
  'bloctel',
  'liste (?:rouge|robinson)',
  // "Refuse collection" is a bin's, a loan refused a lender's.
  `(?<!${REFUSED_TO_THEM} )refus(?:e|es|ed|er|al|als|ing|ee|ees|ent)?` +
    `(?! (?:(?:de |d |du |of |a |to )?(?:la |le |un |une |the )?${REFUSED_TO_THEM}(?![a-z])|` +
    'collections?|collectors?|bins?|trucks?|disposal|containers?))',
  // Not a party's, nor what stops a card or a cheque.
  '(?<!(?:political|politique|carte|cheque|bancaire|cote|en) )oppos(?:es?|ed|ees?|ition|itions|er|ant|ants|ing)' +
    '(?! (?:part(?:y|ies|i|is)|leaders?|politique|bancaire|side|(?:(?:sur|de|du|a|au) )?(?:la |le |une? )?' +
    '(?:carte|cheque|cheques|cb|compte|paiement|prelevement)))',
  'desinscri(?:t|te|ts|tes|re|ption|ptions)',
  'desabonn(?:e|ee|es|ees|er|ement|ements)',
  `ne (?:[a-z]+ )?(?:plus|pas|jamais) (?:[a-z]+ ){0,2}${FAIT_A_QUELQU_UN}`,
  'ne (?:souhaite|veut|veux|desire|accepte|autorise|consent)(?:nt)? (?:pas|plus)',
  'n (?:accepte|autorise)(?:nt)? (?:pas|plus)',
  'n a (?:pas|plus) (?:accepte|autorise|consenti|donne)',
  'pas d accord',
  `(?:plus|pas) (?:de |d )(?:${REACHES_SOMEONE}|contacts?|e ?mails?|mails?)(?! (?:connue?|trouvee?|depuis|renseignee?))`,
  `(?:aucune?|sans) ${REACHES_SOMEONE}`,
  `interdi(?:t|te|ction) (?:de |d )?(?:(?:le |la |l )?${FAIT_A_QUELQU_UN}|${REACHES_SOMEONE})`,
  `(?:contact|${REACHES_SOMEONE}) (?:interdite?|refusee?)`,
);

/**
 * The words of a consent, a refusal or an objection, wherever they stand, in
 * the languages the panel speaks, and in Italian and Dutch. Wider than
 * {@link REFUSAL}: read of a checkbox nothing but the org's classification
 * names, where leaving one too many costs less than changing someone's answer.
 */
const CHOICE = wordsRegex(
  // A consent, given or not.
  'consent[a-z]*',
  'consenso',
  'agree(?:s|d|ment|ments)?',
  'd accord',
  'accords?',
  'accept[a-z]*',
  'opt(?:ed|s|ing)? ?ins?',
  '(?:un)?subscri[a-z]+',
  'abonn[a-z]+',
  '(?:un|non )?authori[sz][a-z]+',
  'autori[sz][a-z]+',
  'permi(?:t|ts|tted|ssion|ssions|so|te)',
  'allow(?:s|ed)?',
  '(?:can|may|ok to) ?(?:be )?(?:store|share|send|contact|call|e ?mail|text|process|sell)[a-z]*',
  // A refusal, an objection: not a party's, nor "opposite", nor a waste bin's.
  '(?:refuse?)(?! (?:collections?|collectors?|bins?|trucks?|disposal|containers?))',
  'refus(?:es|ed|er|al|als|ing|ee|ees|ent)',
  'object(?:s|ed|ing|ion|ions)',
  '(?<!(?:political|politique) )oppos(?!it(?:e|es)(?![a-z]))[a-z]+(?! (?:part(?:y|ies|i|is)|politique))',
  'declin[a-z]+',
  'reject[a-z]*',
  'den(?:y|ies|ied)',
  'withdr[a-z]+',
  'withh[eo]ld[a-z]*',
  'revo[ck][a-z]+',
  'revoqu[a-z]+',
  'prohibit[a-z]*',
  'forbid(?:s|den)?',
  'interdi[a-z]*',
  'exclu[a-z]+',
  'restrict[a-z]*',
  'suppress(?:ed|ion)',
  'forg[eo]t(?:ten)?',
  'oubli[a-z]*',
  '(?:do|does|must|should) ?not(?! ?(?:be )?(?:resuscitat|intubat|attempt))',
  '(?:don|doesn) ?t',
  'never',
  'stop[a-z]*',
  '(?:wish|souhait)[a-z]*',
  'ne (?:[a-z]+ )?(?:pas|plus|jamais)(?! (?:[a-z]+ ){0,2}reanim)',
  'n [a-z]+ (?:pas|plus|jamais)',
  // German, Spanish, Portuguese, Italian, Dutch.
  '(?:einwillig|zustimm|widersp|widerruf|verweiger|ablehn|abgelehn|erlaub|untersag)[a-z]*',
  '[a-z]*(?:sperre|gesperrt)',
  'nicht',
  '(?:rechaz|recus|rifiut|opon|revocad|revogad|revocat|retirad|ritirat)[a-z]*',
  '(?:no|nao|non) (?:contact|contat|contatt|llam|ligar|chiam|envi|invi|molest|perturb|disturb)[a-z]*',
  'toestemming',
  '(?:ge)?weiger[a-z]*',
  'bezwaar',
  'niet',
);

/** The same in Japanese, whose words stand side by side: consent, refusal, withdrawal, opt-in and opt-out, objection. */
const CHOICE_IN_JAPANESE =
  /同意|承諾|許可|拒否|拒絶|撤回|取り消し|オプトアウト|オプトイン|異議|反対|停止|不要|禁止/;

/** A label as the phrases are written: lowercased, without accents, one space for what parts its words. */
function plainWords(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/[\s'\u2019\-_./,:;()[\]?!&"]+/g, ' ')
    .trim();
}

/** Whether the words of an API name, or a label, hold one of the phrases. */
function says(phrases: RegExp, apiName: string, label: string): boolean {
  return phrases.test(apiNameWords(apiName).join(' ')) || phrases.test(plainWords(label));
}

/**
 * Whether a checkbox says what a person refused, by the words of its API name
 * or by its label: `HasOptedOutOfEmail`, `DoNotCall`, `Refus_Contact__c`,
 * "Opposition au démarchage", `Consent_Withdrawn__c`. Ticked, it says what
 * they refused, whatever it is of; unticked by a run, it says they agreed.
 *
 * @param apiName - The field's API name.
 * @param label - Its label, or its API name where the describe kept none.
 */
export function saysAnOptOut(apiName: string, label: string): boolean {
  return says(REFUSAL, apiName, label);
}

/**
 * Whether a checkbox speaks of a consent, a refusal or an objection at all,
 * `Marketing_Consent__c` and "Einwilligung Newsletter" among them: what no
 * run changes when nothing but the org's classification names the field.
 *
 * @param apiName - The field's API name.
 * @param label - Its label, or its API name where the describe kept none.
 */
export function speaksOfAChoice(apiName: string, label: string): boolean {
  return (
    saysAnOptOut(apiName, label) || says(CHOICE, apiName, label) || CHOICE_IN_JAPANESE.test(label)
  );
}
