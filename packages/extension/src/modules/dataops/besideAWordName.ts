/**
 * What the words beside a first name that is a word as well say of it, in a
 * text about its person: "Spoke with Hope. Close the hope file, we hope to
 * hear from her."
 *
 * The sentence is asked for the word, and never for the name. Where nothing
 * beside it says the word, "the hope file", "colis de claire", "clément
 * préfère le mail", it is the person: a word lost costs less than a person left
 * readable. What a word is said with goes by what it is:
 * - an auxiliary, "will", by its subject or the verb after it;
 * - a verb, "mark", "hope", by its subject, by what asks for it, "please mark",
 *   or by what it is done to, "mark the case";
 * - an adjective, "max", "claire", by the verb "to be", or by what it is said
 *   of, "max amount", "la réponse claire";
 * - a noun, "faith", "pierre", by its article or its other word, "in good
 *   faith", "mur en pierre";
 * - a month or a season by its preposition or its number, "due in june";
 * - a small word, "elle", "les", or one a business text says all day, "case",
 *   "cash", by itself: beside it, only a word that says someone tells the person.
 *
 * Pure: a text and where the name stands in it, what it says there out.
 */

import {
  bothAreWords,
  isAThingAsWell,
  isAVerbToo,
  isAWordInLowerCase,
  isAWordOfNoCapital,
  isBeforeAVerb,
  isNoVerb,
  maySayTheVerb,
} from './commonWordNames.js';
import {
  hasItsSubject,
  isCalledBefore,
  isSomeoneAfter,
  isWhatTheThingIs,
  saysWillThere,
} from './firstNameAlone.js';

/** What a first name says where it stands: its person, the word it also is, or either of them. */
export type SaysThere = 'person' | 'either' | 'word';

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Small words of a sentence, which a text about anyone says. */
const SMALL = setOf(`
  elle ella elles lui mes nos una mia tua sua nella della per else nur min mit bin man any all
  you her him they bien vite son bon bonne cher chere juste parfait gut frei neu
`);

/** What a business text says all day, of its records and of money. */
const OF_ANY_BUSINESS = setOf('case page job cash general major');

/** Months, then seasons, a feast, a day and a time of it. */
const MONTH = setOf('june juni juli august april avril mai may');
const TIME = setOf('summer autumn winter noel dawn eve primavera domingo');

/** What a sentence does to a thing, besides the verbs of `commonWordNames.ts`. */
const DOES_A_THING = setOf('love trace pierce carry skip wade');

/** Of all these verbs, those that are no noun: "the drew file" is his. */
const NO_NOUN = setOf('may rob sue drew pierce carry skip wade');

/** Adjectives of English and of German, which stand before their noun. */
const QUALITY = setOf(`
  max rich frank rusty sunny sandy misty stormy true noble loyal early young long happy lucky precious
  sincere red blue gray royal sterling roman christian ebony ivory ernst rein
`);

/** Adjectives of French, Spanish, Italian and Portuguese, which stand after theirs. */
const QUALITY_AFTER = setOf(`
  claire clair clara chiara clement clemente constant constante modeste aime aimee desire desiree
  blanche blanca bianca branca honore prospere fidele celeste amado amada justo bella bela linda cara
  cari vera serena martial urbain
`);

/** Nouns the pairs of `commonWordNames.ts` do not hold, in the languages that give them no capital. */
const NOUN_OF_NO_CAPITAL = setOf(`
  don norma sole amor vida sol mar sal dia dolores remedios salvador ida pilar lilas flore flora franco
`);

/** The same, of English. */
const NOUN = setOf(`
  baron bishop marshal ford sage ward lane van west song sun honey sugar candy cherry gale storm legend
  blessing kit dot herb basil art star norm
`);

/** Of the names read so, a word of a language no text is read in: "ben" and "sam" are someone. */
const NO_WORD_HERE = setOf('ben dan dag sam');

/** Words, whatever their case, none within another, right after a name or right before it. */
const wordsAfter = (list: string): RegExp =>
  new RegExp(`^\\s+(?:${list})(?![\\p{L}\\p{M}\\p{N}])`, 'iu');
const wordsBefore = (list: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${list})(?:\\s+|\\s*['\u2019]\\s?)$`, 'iu');

const each = (words: Readonly<Record<string, string>>, by: typeof wordsAfter) =>
  new Map(Object.entries(words).map(([word, list]) => [word, by(list)]));

/** What stands after a word so often that nobody is meant: "max amount", "grant request". */
const SAID_WITH_AFTER = each(
  {
    amber: 'alerts?|lights?',
    angel: 'investors?',
    art: 'directors?|gallery|works?|department|direction|school|class(?:es)?|supplies',
    bill: 'payments?|amounts?|dates?|numbers?|totals?|cycles?|of\\s+(?:lading|materials|exchange)',
    chance: 'of|to|that',
    christian: 'church|faith|holidays?|music|values',
    constant: 'rate|speed|flow|changes?',
    constante: '[ée]volution|augmentation|hausse|baisse|progression',
    dolores: 'de',
    dot: 'com',
    faith: 'in|based',
    flora: '(?:y|e|and)\\s+fauna',
    flore: 'et\\s+(?:la\\s+)?faune',
    franco: '(?:de\\s+)?(?:porte?|f[áa]brica|domicile|domicilio|bordo?|sede)',
    frank:
      'discussions?|conversations?|exchanges?|talks?|feedback|opinions?|answers?|assessment|advice',
    grace: 'periods?',
    grant:
      'requests?|applications?|agreements?|funding|awards?|amounts?|money|program(?:me)?s?|' +
      'proposals?|schemes?|recipients?',
    ida: '(?:y|e)\\s+(?:vuelta|volta)',
    kit: 'contents|includes|numbers?',
    long: 'terms?|time|run|way|delays?|lists?|enough|as',
    luz: 'solar|natural|de\\s+emergencia',
    marine: 'marchande|nationale',
    mark:
      '(?:\\p{L}+\\s+){0,3}as\\s+(?:done|read|unread|paid|closed|resolved|completed?|sent|spam|' +
      'delivered|shipped|open|received|won|lost)',
    max:
      'power|speed|lengths?|widths?|heights?|depth|sizes?|capacity|voltage|current|load|values?|' +
      'amounts?|numbers?|users?|qty|quantit(?:y|ies)|prices?|rates?|limits?|temperature|pressure|' +
      'discount|duration|scores?|volume|budget|age|days|hours|minutes|seconds|characters|chars|' +
      'digits|retries|attempts|records|rows|items|units|seats|persons?|people|guests|percent|' +
      'per|of\\s+\\d+|autoris[ée]e?',
    olive: 'oil|trees?|green',
    pierre:
      'naturelle|ponce|taill[ée]e|pr[ée]cieuse|calcaire|tombale|angulaire|reconstitu[ée]e|' +
      '(?:de|[àa])\\s+(?:taille|b[âa]tir|parement)',
    rich: 'text|content|media|data|snippets?|features?|in|experience|formatting|menu',
    roman: 'numerals?|empire|law',
    rose:
      'gardens?|petals?|bush(?:es)?|water|gold|windows?|wine|p[âa]le|clair|vif|fonc[ée]e?|' +
      'bonbon|poudr[ée]e?|des\\s+sables',
    royal: 'mail|family|court|blue',
    ruby: 'on\\s+rails|gems?',
    star: 'ratings?|reviews?|hotels?',
    sterling: 'silver|pounds?',
    storm: 'damages?|warnings?|drains?',
    sugar: 'free|content|cane',
    summer: 'seasons?|sales?|collections?|camps?|holidays?|breaks?|time|vacations?|months',
    van: 'rentals?|hire|drivers?|loads?|de|der|den|het',
    west: 'coast|wing|side|region|end',
    winter: 'seasons?|sales?|collections?|holidays?|breaks?|time|months|t[iy]res?',
    young: 'people|persons?|adults?|children',
  },
  wordsAfter,
);

/** The same before it: "10 users max", "in good faith", "la factura de luz". */
const SAID_WITH_BEFORE = each(
  {
    art: 'modern|fine|contemporary|[oœ]e?uvres?\\s+d|objets?\\s+d|state\\s+of\\s+the',
    chance: 'good|last|second|any|no|another|by|par|bonne',
    clement: 'temps|climat',
    dot: 'polka',
    eve: "christmas|year['\u2019]?s|on\\s+the",
    faith: 'good|bad|blind|full',
    grace: 'coup\\s+de|[ée]tat\\s+de|d[ée]lai\\s+de',
    guy: 'nice|good|delivery|new|other',
    hope: 'high|last|little|no|there\\s+is|with\\s+the',
    ida: '(?:billetes?|viajes?|vuelos?|bilhetes?|viagem|voos?)\\s+de',
    jean: 'pantalons?|vestes?|chemises?|jupes?',
    kit: 'starter|installation|repair|spare|tool|aid|service',
    lane: 'fast|bus|right|left',
    long: 'how|too|as|so',
    luz:
      '(?:facturas?|recibos?|cortes?|contador|compa[ñn][íi]a|consumo|a[ñn]os?|punto|rayo|haz|' +
      'suministro|cable|falta|foco|conta)\\s+de|sin|hay',
    mar: '(?:nivel\\s+d)?el|al',
    marine: 'bleue?s?',
    mark: 'question|check|tick|quality|trade|exclamation|bench',
    martial: 'arts?|loi|cour',
    max:
      '\\d+(?:[.,]\\d+)?\\s*(?:%|€|[ck]?[gm]|mm|h|min|eur|euros?|users?|people|persons?|personnes|' +
      'pers|days?|jours|hours?|heures|minutes|items?|units?|pi[èe]ces|pcs|lignes|rows)?|au|amount|' +
      'quantity|poids|montant|vitesse|charge|prix|quantit[ée]|value',
    olive: 'huile\\s+d|vert|green',
    page: 'home|web|front|landing|full|next|previous',
    pierre:
      '(?:murs?|tables?|sols?|dalles?|blocs?|escaliers?|maisons?|fa[çc]ades?|plans?|colonnes?|' +
      'carri[èe]res?|pav[ée]s?|parements?)\\s+de',
    rose: '(?:bouquets?|eau|huile|bois|parfum|sirop|couleur|teinte)(?:\\s+de)?|red|white|pink',
    sol: '(?:puesta|salida)\\s+de|del|al',
    star: 'gold|rising|two|three|four|five',
    sterling: 'pounds?',
    sugar: 'brown|no|added',
    urbain: 'transports?|r[ée]seau|chauffage|milieu|centre|tissu',
    van: 'delivery|rental',
    victoire: 'belle|grande|cette',
    west: 'north|south|to\\s+the',
  },
  wordsBefore,
);

/** What one calls by whose it is: "the hope file", "colis de claire", "close the june order". */
const CALLED_BY = setOf(`
  file files folder dossier account accounts order orders parcel package case cases request invoice
  contract quote ticket email mail message call address phone visit meeting appointment post
  colis commande facture demande fiche courriel rdv
`);

/** Of these, what no month and no case has: "parcel of june". */
const OF_A_PERSON = setOf(`
  file folder dossier parcel package email mail message letter call address phone visit meeting
  colis fiche courriel appel avis rdv
`);

/** What an adjective or a noun stands before in English, and no one's name does as often. */
const A_THING = setOf(`
  access agreement amount answer approach area bank box budget business campaign card centre center change
  channel class club code collection colour color company content copy cost country course culture
  customer customers damage data date day days deal delay delivery department design detail details
  director discount discussion document education event exchange experience feedback field fields film
  food form format fund gallery group history holiday hotel house idea industry information interest
  issue item items kit language law level light line list loan loss management market material materials
  media menu model month museum name network number offer option oil opinion paper part party people
  period place plan point policy position price process product products profile program programme
  project property quality question range rate rating reason record release report result results review
  room sale sales sample season section sector service services share shipment shop side size skin
  solution source space stock store story street style subject supplies supply surface system table
  talk task tax team term terms text theme time title tone tool tools trade type unit update use user
  users value values version view water weather week weight wine wood words work world year years
`);

/** What stands before a noun and says which one: "a grant", "our hope", "no chance". */
const WHICH = setOf(`
  a an this these those his her our your their its my no each every any some another new
  der die das den dem des ein eine einen einem einer unser unsere kein keine
`);

/** The same of the languages that give a noun no capital: "la pierre", "une rose". */
const WHICH_OF_NO_CAPITAL = setOf(`
  le la les l un une des du au aux ce cet cette ces notre votre leur nos vos son sa ses mon ma mes
  el los las una este esta ese esa nuestro nuestra su mi del al il lo gli questo questa nostro nostra
  o os as um uma nosso nossa da do dos
`);

/** What stands before someone as before a thing: "parcel of drew", "chez mark", "file for will". */
const OF_SOMEONE = setOf(`
  of for from with about at de d pour avec chez par vers via und von mit bei para con com por
`);

/** After "to", or "à", whom something is said or sent: "spoke to hope", "demandé à claire". */
const SAID_TO = setOf(`
  spoke speak speaking spoken talk talked talking write wrote written reply replied sent send given give
  gave said email call listen listened according parcel letter message belongs thanks
  parler parle dire dit demander demande ecrire ecrit envoyer envoye rappeler repondre repondu donner donne
  llamar llamado decir dicho pedir pedido enviar enviado escribir ligar dizer falar
`);

/** What asks for a verb whatever follows it: "please mark", "do not sue". */
const ASKS_FOR_IT = wordsBefore(
  "please|kindly|not|never|don['\u2019]?t|didn['\u2019]?t|let\\s+(?:us|me)",
);

/** What goes before a verb, or before a name, as often. */
const LEADS_TO_IT = setOf(`
  to and then or can could should must would might shall will do did does just now also really still only
  always sincerely truly
`);

/** A subject and its auxiliary: "we will", "they should". */
const IT_WILL =
  /(?<![\p{L}\p{M}])(?:i|we|you|he|she|they|it|who)\s+(?:can|could|should|must|would|might|may|shall|will|do|did|does)\s+$/iu;

/** What a verb is done to, right after it: "mark the case", "hope this helps", "drew up". */
const DONE_TO = setOf(`
  the a an it its this that these those all any each every both my our your his her their me him them us
  you we he she they i up down everything everyone things
`);

/** Whom a message greets, and what goes on without a comma: "Hi hope you are well". */
const GREETING = setOf('hi hello thanks merci bonjour hola');

/** After "hope" alone. */
const HOPED = setOf('to for so not');

/** Of what follows "will", what follows a name as often: "will at reception", "will from Acme". */
const AFTER_ANYONE = setOf(
  'at by for from in of on with to too a an any all both either even as and there that some against',
);

/** Of these, what goes on to a verb after "will": "will at least need", "will for now stay". */
const GOES_ON_TO_A_VERB =
  /^\s+(?:at\s+(?:least|most|once|first|all)|by\s+(?:then|now|default|the)|for\s+(?:now|sure|the)|from\s+(?:now|then)|in\s+(?:turn|time|fact|future|any|no|all|the)|on\s+(?:average|the)|with\s+(?:this|that|the|it)|of\s+course|to|too|as|an?|any|all|both|either|even)(?!\p{L})/iu;

/** "A préféré", "a bien reçu", "a besoin": what someone did or has, in French. */
const HAS_DONE =
  /^\s+(?:(?:nous|vous)\s+|[lmnt]['\u2019]\s?)?a\s+(?:(?:bien|d[ée]j[àa]|pas|encore|toujours)\s+)?(?:\p{L}*[ée]e?s?|eu|fait|vu|pris|mis|re[çc]u|rendu|voulu|choisi|promis|transmis|ouvert|besoin|une?|des|rendez|rdv)(?![\p{L}\p{M}])/iu;

/** What people alone do: "case prefers mail". */
const DOES_AS_SOMEONE = wordsAfter(
  'prefers|agrees|thinks|hopes|insists|complains|lives|replies|writes|says|wants|likes|' +
    'pr[ée]f[èe]re|veut|pense|souhaite|accepte|refuse|insiste|habite|attend|passera|rappellera|' +
    'prefiere|quiere|piensa|prefere|quer|preferisce|vuole|m[öo]chte',
);

/** What is someone's: "hope's file", but "summer's end" is no one's for sure. */
const POSSESSIVE = /^['\u2019]s(?![\p{L}\p{M}])/iu;

/** Met with, or spoken to: what no "with" of a manner follows, "handle with grace". */
const MET_WITH = new RegExp(
  '(?<![\\p{L}\\p{M}])(?:vue?s?|rdv|rendez-vous|r[ée]union|parl\\p{L}*|[ée]chang\\p{L}*|' +
    'discut\\p{L}*|appel|d[ée]jeuner|point|call|chat|meeting|met|meet|spoke|spoken|speak|talk\\p{L}*|' +
    'lunch|habl\\p{L}*|reuni[óo]n|visto|reuni[ãa]o|falei|parlato|gesprochen|telefoniert)\\s+' +
    '(?:\\p{L}+\\s+)?(?:avec|with|con|com|mit)\\s+$',
  'iu',
);

/** What is done with it, or without: "avec prudence", "con gracia". */
const A_MANNER = setOf(`
  grace faith joy patience prudence constance clarity harmony harmonie love honor honour mercy charity
  luz gracia esperanza amor consuelo graca
`);
const WITH = wordsBefore('avec|with|con|com|mit');
const WITHOUT = wordsBefore('sans|without|sin|sem|senza|ohne');

/** Where a month or a season is said, and no one: "due in june", "fin avril". */
const AT_THAT_TIME = wordsBefore(
  'in|by|until|till|since|during|before|after|next|last|this|mid|early|late|every|end|' +
    "en|fin|d[ée]but|mi|courant|jusqu['\u2019]en|d[èe]s|avant|apr[èe]s|cet|cette|joyeux|merry|" +
    'im|bis|seit|ab|ende|anfang|mitte|n[äa]chsten|letzten|hasta|desde|pr[óo]ximo|cada|el|este|at',
);
const OF_A_TIME = setOf('from to of for de d du a à and or et');

/** What makes an adjective of the word after it: "to be frank", "the delay is long". */
const IS_SO = wordsBefore(
  'be|being|been|is|are|was|were|more|most|very|too|so|quite|really|less|sounds?|looks?|feels?|seems?|' +
    'est|sont|[ée]tait|[ée]taient|soit|[êe]tre|sera|seront|reste|restent|semble|para[îi]t|plus|assez|' +
    'moins|trop|peu|pas|bien|tr[èe]s|jamais|' +
    'es|est[áa]|son|muy|m[áa]s|sea|è|molto|pi[ùu]|é|s[ãa]o|muito|ist|sind|war|sehr|nicht|zu',
);

/** Before such a verb, a question, "is max there?", or what presents someone, "c'est claire", "this is max". */
const IS_ASKED = /(?:^|[.!?:;,\n]\s*)(?:(?:who|where|when|how)\s+)?(?:is|was)\s+$/iu;
const EST_ASKED =
  /(?:^|[.!?:;\n\u00bf]\s*)(?:(?:qui|o[ùu]|quand|wo|wer|wann|qui[ée]n|d[óo]nde)\s+)?(?:est|ist|war|est[áa])\s+$/iu;
const ASKS = /^[^.!\n]*\?/;
const IT_IS_THEM =
  /(?<![\p{L}\p{M}])(?:c['\u2019]?est|(?:this|here|name|contact|caller)\s+(?:is|was))\s+$/iu;

/** What French says is clear, constant or white: "une réponse claire", "page blanche". */
const SAID_SO = wordsBefore(
  'r[ée]ponses?|explications?|consignes?|situations?|fa[çc]on|mani[èe]re|voix|eau|id[ée]es?|r[èe]gles?|' +
    'couleurs?|proc[ée]dures?|vision|version|respuestas?|ideas?|informaci[óo]n|agua|resposta|risposta|' +
    'temp[ée]rature|vitesse|pression|d[ée]bit|qualit[ée]|d[ée]lais?|r[ée]sultat|effet|date|' +
    'pages?|cartes?|nuits?|feuilles?|peinture|casa|pared|carta',
);

/** The names of a colour, and what French says is of one: "papier rose", "bleu olive". */
const A_COLOUR = setOf('rose marine violette olive prune cerise ambre perle emeraude lilas');
const COLOURED = wordsBefore(
  'papiers?|cartons?|tissus?|robes?|pantalons?|vestes?|pulls?|chemises?|gilets?|vins?|[ée]tiquettes?|' +
    'boutons?|encres?|fonds?|rubans?|stylos?|feuilles?|bordereaux?|peintures?|marqueurs?|stickers?|' +
    'uniformes?|bleue?s?|verts?|gris|tons?',
);

/** Who does it, before a French verb whose participle is a first name: "il aime", "le client désire". */
const VERB_OF_FRENCH = /^(?:aime|d[ée]sire|honore)$/iu;
const ITS_SUBJECT = wordsBefore('il|elle|on|je|j|tu|qui|ne|n|client|cliente|contact|soci[ée]t[ée]');
const WHAT_IT_TAKES =
  /^\s+(?:(?:les?|la|une?|des|du|bien|beaucoup|pas|que|ce|cette)\s+\p{L}|l['\u2019])/iu;

/**
 * A number right after the word, "page 3", "max. 10"; and what is none of it:
 * a time, a date or a phone number, "call hope 10:30".
 */
const NUMBER_AFTER = /^\s+(?:n[°ºo]\.?\s*|#\s*)?\d/iu;
const NUMBER_AFTER_A_SIGN = /^\s*[#:.]\s*\d/u;
const TIME_OR_PHONE_AFTER =
  /^\s*[:.]?\s*(?:\+\d|\d{1,2}(?:[:h/.-]\d{1,2}|\s?(?:h|[ap]\.?m)(?!\p{L}))|\d(?:[\s.-]?\d){7,})/iu;
const NUMBER_BEFORE = /(?<![\p{N}/.:-])\d{1,6}\s+$/u;
const A_DAY_BEFORE = /(?<!\p{N})\d{1,2}(?:st|nd|rd|th|er|\.)?\s+(?:de\s+)?$/iu;

/** A verb as "will" is followed by: in lower case, no accent, nor the end of another form. */
const A_BARE_VERB = /^\s+(?!\p{L}*(?:ed|ing|[^s]s)(?!\p{L}))[a-z]{3,}(?!\p{L})/u;

/** What joins two sentences: whoever does it comes after, "puis will passe demain". */
const JOINS = setOf(
  'puis et ou mais car donc que quand si and or but if when because that y e o und',
);

/** A greeting or the end of a sentence before the word: "Hi, hope you are well". */
const APART = /[,.!?;:]\s*$/;

/** The one or two words right before a name, and the one right after it. */
const WORDS_BEFORE =
  /(?:(\p{L}[\p{L}\p{M}]*)(?:\s+|\s*['\u2019]\s?))?(\p{L}[\p{L}\p{M}]*)(?:\s+|\s*['\u2019]\s?)$/u;
const WORD_AFTER = /^\s+(\p{L}[\p{L}\p{M}]*)/u;

/** How far on each side of a name the words beside it are read. */
const REACH = 40;

/** A word without its case nor its accents. */
const folded = (word: string): string =>
  word
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

/** A first name where it stands: what is on each side of it. */
interface Stands {
  /** As written, and without its case nor its accents. */
  name: string;
  first: string;
  /** The text before it and after it. */
  lead: string;
  tail: string;
  /** The word before it, the one before that, and the one after, folded; empty for none. */
  previous: string;
  earlier: string;
  next: string;
  /**
   * Whether it is called, met, or said whose something is, "ask hope", "parcel
   * of hope"; and whether what is after it is what someone does, "hope said".
   */
  called: boolean;
  acts: boolean;
}

/** Whether a first name, one word without its case nor its accents, is a word of some sentence as well. */
export function isAWordToo(first: string): boolean {
  if (NO_WORD_HERE.has(first)) return false;
  return (
    isAWordInLowerCase(first) ||
    isAThingAsWell(first) ||
    [SMALL, MONTH, TIME, DOES_A_THING, QUALITY, QUALITY_AFTER, NOUN, NOUN_OF_NO_CAPITAL].some(
      (words) => words.has(first),
    )
  );
}

/** Whether what stands beside a first name says someone and no thing: they are called, met, or do something. */
export function isSomeoneThere(text: string, start: number, end: number): boolean {
  const lead = text.slice(Math.max(0, start - REACH), start);
  const tail = text.slice(end, end + REACH);
  return isCalledBefore(lead) || MET_WITH.test(lead) || acts(tail);
}

/**
 * Whether what stands before a name calls them, meets them or speaks to them,
 * or says whose something is: "ask hope", "spoke to hope", "parcel of hope".
 */
export function isSaidOfSomeone(lead: string): boolean {
  const [, earlier = '', previous = ''] = WORDS_BEFORE.exec(lead) ?? [];
  const [one, other] = [folded(previous), folded(earlier)];
  return (
    (isCalledBefore(lead) && !APART.test(lead)) ||
    MET_WITH.test(lead) ||
    (/^(?:to|a)$/.test(one) && SAID_TO.has(other)) ||
    (OF_SOMEONE.has(one) && OF_A_PERSON.has(other))
  );
}

/** Whether a word, without its case nor its accents, is what someone has and no thing: a file, a call. */
export const isWhatSomeoneHas = (word: string): boolean => OF_A_PERSON.has(word);

/** Whether what stands after a first name is what someone does, or has done. */
const acts = (tail: string): boolean =>
  isSomeoneAfter(tail) || HAS_DONE.test(tail) || DOES_AS_SOMEONE.test(tail);

/**
 * What a first name says where it stands in a text about its person: see the
 * module's comment. One that is no word says its person.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function saysThere(text: string, start: number, end: number): SaysThere {
  const name = text.slice(start, end);
  const first = folded(name);
  if (!isAWordToo(first)) return 'person';
  const lead = text.slice(Math.max(0, start - REACH), start);
  const tail = text.slice(end, end + REACH);
  const [, earlier = '', previous = ''] = WORDS_BEFORE.exec(lead) ?? [];
  const [one, other] = [folded(previous), folded(earlier)];
  const at: Stands = {
    name,
    first,
    lead,
    tail,
    previous: one,
    earlier: other,
    next: folded(WORD_AFTER.exec(tail)?.[1] ?? ''),
    called: isSaidOfSomeone(lead),
    acts: acts(tail),
  };
  const together =
    SAID_WITH_AFTER.get(first)?.test(tail) === true ||
    SAID_WITH_BEFORE.get(first)?.test(lead) === true ||
    (bothAreWords(first, at.next) && !CALLED_BY.has(at.next)) ||
    bothAreWords(at.previous, first);
  if (together) return 'word';
  const counted = ofANumber(at);
  if (counted !== undefined) return counted;
  if (SMALL.has(first)) return 'either';
  if (isATime(first)) {
    const time = ofATime(at);
    if (time !== undefined) return time;
  }
  if (isBeforeAVerb(first)) return ofAnAuxiliary(at, saysWillThere(text, start, first, at.next));
  if (OF_ANY_BUSINESS.has(first)) return ofABusinessWord(at);
  if (POSSESSIVE.test(tail)) return ofANoun(at) ?? 'person';
  if (isAVerbToo(first) || DOES_A_THING.has(first)) return ofAVerb(at, hasItsSubject(text, start));
  if (QUALITY_AFTER.has(first)) return ofAQualityAfter(at);
  if (at.previous === 'in') return 'word';
  if (QUALITY.has(first)) return ofAQuality(at);
  return ofAThing(at);
}

/** Whether a word says when: a month, a season. */
const isATime = (first: string): boolean => MONTH.has(first) || TIME.has(first);

/** What a number beside the word says, "page 3", "20 miles"; undefined where it says nothing of it. */
function ofANumber({ first, lead, tail, called, acts }: Stands): SaysThere | undefined {
  if (QUALITY_AFTER.has(first) || first === 'hope' || first === 'sue') return undefined;
  const isDated = isATime(first);
  const isMeasured = isDated || first === 'max' || OF_ANY_BUSINESS.has(first);
  if (!TIME_OR_PHONE_AFTER.test(tail)) {
    if (NUMBER_AFTER.test(tail)) return isMeasured ? 'word' : 'either';
    if (isMeasured && NUMBER_AFTER_A_SIGN.test(tail)) return 'word';
  }
  if (isDated) return A_DAY_BEFORE.test(lead) ? 'word' : undefined;
  if (called || acts || isAVerbToo(first) || !NUMBER_BEFORE.test(lead)) return undefined;
  return first === 'miles' ? 'word' : 'either';
}

/** After what says which one: undefined where nothing does, or where it is as well what is someone's. */
function ofANoun(at: Stands): SaysThere | undefined {
  const { first, lead, tail, previous, next, called, acts } = at;
  if (called || NO_NOUN.has(first)) return undefined;
  if (previous === 'the') {
    if (isWhatTheThingIs(first, tail)) return 'word';
    return A_THING.has(next) ? 'either' : undefined;
  }
  if (NOUN_OF_NO_CAPITAL.has(first) || isAWordOfNoCapital(first)) {
    if (WHICH_OF_NO_CAPITAL.has(previous)) return acts ? 'either' : 'word';
  }
  if (!WHICH.has(previous) || IS_ASKED.test(lead.replace(/\p{L}+\s+$/u, ''))) return undefined;
  if (CALLED_BY.has(next)) return undefined;
  // "Envoyé a hope" is "à" typed in haste.
  return previous !== 'a' && !acts && isWhatTheThingIs(first, tail) ? 'word' : 'either';
}

function ofATime(at: Stands): SaysThere | undefined {
  if (at.called || at.acts) return undefined;
  if (AT_THAT_TIME.test(at.lead)) return 'word';
  if (OF_A_TIME.has(at.previous)) return 'either';
  // An auxiliary has its own noun to follow it, "may order".
  if (isBeforeAVerb(at.first)) return at.previous === 'the' ? 'either' : undefined;
  if (A_THING.has(at.next)) return 'either';
  if (CALLED_BY.has(at.next)) {
    return MONTH.has(at.first) || !OF_A_PERSON.has(at.next) ? 'either' : 'person';
  }
  return ofANoun(at);
}

function ofAnAuxiliary(at: Stands, itsSubject: boolean): SaysThere {
  const { first, lead, tail, previous, earlier, next, called, acts } = at;
  if (itsSubject) return 'word';
  if (acts || POSSESSIVE.test(tail) || IS_ASKED.test(lead)) return 'person';
  const noun = ofANoun(at);
  if (noun !== undefined) return noun;
  const verb = maySayTheVerb(first, next);
  if (called) {
    // "To call will back" asks for him; "the call will close" and "thanks will do" do not.
    const isUnsure = previous === 'call' ? !LEADS_TO_IT.has(earlier) : GREETING.has(previous);
    return verb && isUnsure ? 'either' : 'person';
  }
  if (previous === 'the' || OF_SOMEONE.has(previous)) return 'person';
  if (verb && !AFTER_ANYONE.has(next)) return 'word';
  if (verb) return GOES_ON_TO_A_VERB.test(tail) ? 'either' : 'person';
  const goesOn = previous !== '' && !JOINS.has(previous) && !isNoVerb(next);
  return goesOn && A_BARE_VERB.test(tail) ? 'either' : 'person';
}

function ofAVerb(at: Stands, itsSubject: boolean): SaysThere {
  const { first, lead, previous, next, called, acts } = at;
  const noun = ofANoun(at);
  if (acts) return noun ?? 'person';
  if (itsSubject) return 'word';
  const done = DONE_TO.has(next) || (first === 'hope' && HOPED.has(next));
  if (called) return done && GREETING.has(previous) ? 'either' : 'person';
  if (ASKS_FOR_IT.test(lead) || IT_WILL.test(lead)) return 'word';
  if (noun !== undefined) return noun;
  if (A_MANNER.has(first) && WITH.test(lead)) return 'either';
  if (previous === 'the' || OF_SOMEONE.has(previous) || IS_ASKED.test(lead)) return 'person';
  if (previous === 'in') return 'word';
  const leads = previous === '' || LEADS_TO_IT.has(previous);
  if (done) return leads ? 'word' : 'either';
  if (first === 'hope' || !maySayTheVerb(first, next) || AFTER_ANYONE.has(next)) return 'person';
  return LEADS_TO_IT.has(previous) ? 'word' : 'either';
}

function ofABusinessWord(at: Stands): SaysThere {
  const { previous, next, called, acts } = at;
  if (WHICH.has(previous) || previous === 'the') return CALLED_BY.has(next) ? 'either' : 'word';
  return called || (acts && !WHICH_OF_NO_CAPITAL.has(previous)) ? 'person' : 'either';
}

/** Whether the sentence asks who or where they are, or presents them. */
const asksOfThem = ({ lead, tail }: Stands): boolean =>
  IS_ASKED.test(lead) || IT_IS_THEM.test(lead) || (EST_ASKED.test(lead) && ASKS.test(tail));

function ofAQuality(at: Stands): SaysThere {
  const { first, lead, tail, previous, next, called, acts } = at;
  if (called || acts) return 'person';
  if (asksOfThem(at)) return 'person';
  if (IS_SO.test(lead)) return 'word';
  if (previous === 'the' && isWhatTheThingIs(first, tail)) return 'word';
  return A_THING.has(next) ? 'either' : 'person';
}

function ofAQualityAfter(at: Stands): SaysThere {
  const { name, lead, tail, previous, earlier, called, acts } = at;
  if (called || acts) return 'person';
  if (VERB_OF_FRENCH.test(name.normalize('NFC'))) {
    if (ITS_SUBJECT.test(lead)) return 'word';
    if (WHAT_IT_TAKES.test(tail) && !OF_SOMEONE.has(previous)) return 'word';
  }
  // "Elle a aimé", and "donné a aimé".
  if (/^(?:a|ai|ont|avait|ete)$/.test(previous) && /[ée]e?s?$/iu.test(name)) return 'either';
  if (asksOfThem(at)) return 'person';
  if (IS_SO.test(lead) || SAID_SO.test(lead)) return 'word';
  if (WHICH_OF_NO_CAPITAL.has(previous)) return 'either';
  // "Simple et claire", or "paul et claire".
  return /^(?:et|y|e|ou|o|ni)$/.test(previous) && earlier !== '' ? 'either' : 'person';
}

function ofAThing(at: Stands): SaysThere {
  const { first, lead, previous, next, called, acts } = at;
  const noCapital = NOUN_OF_NO_CAPITAL.has(first) || isAWordOfNoCapital(first);
  if (noCapital && previous === 'en') return 'word';
  const noun = ofANoun(at);
  if (noun !== undefined) return noun;
  if (called || acts) return 'person';
  if (A_MANNER.has(first) && WITH.test(lead)) return 'either';
  if (WITHOUT.test(lead)) return 'either';
  if (A_COLOUR.has(first) && COLOURED.test(lead)) return 'word';
  if (noCapital) return /^(?:de|du|des|d|en)$/.test(next) ? 'either' : 'person';
  return A_THING.has(next) ? 'either' : 'person';
}
