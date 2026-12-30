/**
 * Whether a field holds someone's birthdate, or the date of a death, by its
 * API name and its type, in the languages the detector reads a name in: what
 * the mode `everything` takes a date for one by (`everythingKindOf`), and what
 * says an object an admin added is a person (`personObjects`).
 *
 * Pure: a name and a type in, a yes or a no out.
 */

import { apiNameWords } from '../../core/precheck/PIIDetector.js';

/** Types a birthdate is written in, beside a text. */
const DATE_TYPES: ReadonlySet<string> = new Set(['date', 'datetime']);

/** Types a birthdate is written in as text. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/** Someone's birth, in a name, in English or in French; read on its words, `patient_dob`, too. */
const BIRTH = /birth|(?:^|_)(?:dob|born|nee?_le)(?:_|$)|naissance|date_naiss(?:_|$)/i;

/**
 * The same in German, Spanish, Portuguese, Italian, Dutch and Japanese written
 * in Latin letters, and the words a birthday has there. A rebirth is none: "renacimiento", "rinascita".
 */
const BIRTH_OTHER_LANGUAGES = new RegExp(
  [
    'geburts?_?(?:datum|tag)',
    '(?:^|_)(?:geburt|geboren|geb_datum)(?:_|$)',
    'geboorte_?(?:datum|dag)',
    '(?<!re)(?:nacimiento|nascimento)',
    '(?<!ri)nascita',
    '(?:^|_)(?:nacid[oa]|nascid[oa]|fec(?:ha)?_nac|data_nasc)(?:_|$)',
    'cumpleanos|compleanno|seinengappi|tanjou?bi',
  ].join('|'),
);

/** What records a birth, whose date is the day it was issued: a certificate, an entry of a register. */
const BIRTH_RECORD =
  /certific|certid|partida|(?:^|_)(?:act[ae]|atto|geburtsakte|extrait)(?:_|$)|urkunde|registro/;

/**
 * What is done for a birth, a birthday or a death, whose date is its own: a
 * mail, a card or a present, a leave, a check of the date itself.
 */
const DONE_FOR_IT = new RegExp(
  [
    // A mail or a card, sent.
    '(?:^|_)(?:e_?mails?|mails?|sms|courriels?|correo|sent|envoi|envoyee?|envio|enviad[oa]|inviat[oa]|gesendet|versendet|verzonden)(?:_|$)',
    'birthday_(?:cards?|calls?|gifts?|messages?|wish(?:es)?|greetings?|party|bonus|vouchers?|coupons?|discounts?|offers?|campaigns?|reminders?|leave)',
    'geburtstags_?(?:e_?mail|mail|gruss|gruesse|karte|geschenk|brief|gutschein|rabatt|aktion|anruf|feier)',
    '(?:^|_)(?:felicitacion(?:es)?|felicitacao|felicitations?|auguri|tarjeta|regalo|cadeau)(?:_|$)',
    // A leave.
    '(?:^|_)(?:leave|conges?|permiso|licenca|congedo|urlaub|verlof)(?:_|$)',
    // The day something was done of the date.
    '(?:verified|checked|confirmed|updated|modified|changed|recorded|requested)_(?:on|at|date)(?!_of)(?:_|$)',
  ].join('|'),
);

/** A company's birthday, the day it was founded: nobody's. */
const NOBODYS_BIRTHDAY = /(?:^|_)(?:company|store|shop|brand|product|website|club)_birth_?day/;

/** Someone's death. */
const DEATH = /death_?date|date_of_death/;

/**
 * A birthdate and nothing else, for a text, which may hold a place of birth
 * or what a birthdate was read on.
 */
const BIRTHDATE_WHOLE = new RegExp(
  '(?:^|_)(?:dob|birth_?(?:date|day)|date_of_birth|date_(?:de_)?naissance|geburts?_?(?:datum|tag)|' +
    'fecha_(?:de_)?nacimiento|data_(?:d[ei]_)?(?:nascimento|nascita)|geboorte_?datum|seinengappi)' +
    '(?:_(?:text|txt|\\d+))?$',
);

/**
 * Whether a field holds someone's birthdate, or the date of a death, by its
 * name and its type. A name that ends with the birthdate is one whatever
 * comes before, `Certificate_Birth_Date__c`.
 */
export function isBirthdate(name: string, type: string): boolean {
  const words = apiNameWords(name).join('_');
  if (NOBODYS_BIRTHDAY.test(words)) return false;
  if (BIRTHDATE_WHOLE.test(words)) return DATE_TYPES.has(type) || TEXT_TYPES.has(type);
  if (!DATE_TYPES.has(type) || BIRTH_RECORD.test(words) || DONE_FOR_IT.test(words)) return false;
  return (
    BIRTH.test(name) || BIRTH.test(words) || DEATH.test(words) || BIRTH_OTHER_LANGUAGES.test(words)
  );
}
