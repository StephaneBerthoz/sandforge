/**
 * Whether the word a last name or a company's name also is stands in a text for
 * itself: "Colour: White", "Sent: Monday, May 4", "SELECT Id FROM Case",
 * "List Price", "Thank You", "Total: 12 500 EUR", "Next step", "PO Box 123".
 * On the records of Mr White or of the company Total, each of these was written
 * over with a made-up name, wherever the word has its capital.
 *
 * What stands beside it tells, and only that: a day beside a date, a colour
 * after "Colour:", a keyword in a query, an amount, the other word of a phrase
 * any text writes. Where nothing does, "seen with White", it is the name.
 *
 * - `word`: it is the word, and nobody is meant;
 * - `either`: it reads as the word, "the Price", "a White shirt", and the
 *   sentence may be of the person all the same: it stays, and a verification
 *   lists it to read again.
 *
 * Pure: a text and where the word stands in it, what it says there out.
 */

import { isOfTheCalendar } from './commonLastNames.js';

const NO_LETTER_BEFORE = String.raw`(?<![\p{L}\p{M}\p{N}])`;
const NO_LETTER_AFTER = String.raw`(?![\p{L}\p{M}\p{N}])`;

/** Words, whatever their case, right before a word or right after it, on its line. */
const before = (list: string): RegExp =>
  new RegExp(`${NO_LETTER_BEFORE}(?:${list})[^\\S\\r\\n]+$`, 'iu');
const after = (list: string): RegExp =>
  new RegExp(`^[^\\S\\r\\n]+(?:${list})${NO_LETTER_AFTER}`, 'iu');

/** How far around a word it is told, and how far before it a query may start. */
const REACH = 48;
const REACH_OF_A_QUERY = 600;

/* ------------------------------------------------------------------ dates */

const MONTHS_AND_DAYS =
  'jan(?:uary|vier|uar|eiro)?|feb(?:ruary|ruar|rero)?|f[ée]v(?:rier|ereiro)?|mar(?:ch|s|zo|[çc]o)?|m[äa]rz|apr(?:il|ile)?|avr(?:il)?|' +
  'abr(?:il)?|may|mai|mayo|maio|maggio|june?|juin|juni|junio|junho|giugno|jul(?:y|i|io|ho)?|juil(?:let)?|luglio|aug(?:ust)?|ao[ûu]t|agosto|' +
  'sep(?:t|tember|tembre|tiembre)?|set(?:embro|tembre)?|oct(?:ober|obre|ubre)?|okt(?:ober)?|out(?:ubro)?|ott(?:obre)?|' +
  'nov(?:ember|embre|iembre|embro)?|dec(?:ember)?|d[ée]c(?:embre)?|dez(?:ember|embro)?|dic(?:iembre|embre)?|' +
  'mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|' +
  'lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag|' +
  'lunes|martes|mi[ée]rcoles|jueves|viernes|s[áa]bado|domingo|segunda|ter[çc]a|quarta|quinta|sexta|' +
  'luned[ìi]|marted[ìi]|mercoled[ìi]|gioved[ìi]|venerd[ìi]|sabato|domenica|' +
  'spring|summer|autumn|fall|winter|printemps|[ée]t[ée]|automne|hiver|fr[üu]hling|sommer|herbst';

/** A date, an hour, a part of the day or another day right after a day or a month: "Monday, May 4", "Freitag, 4. Mai", "Monday morning". */
const DATE_AFTER = new RegExp(
  '^(?:[^\\S\\r\\n]*,)?[^\\S\\r\\n]*(?:' +
    `(?:the[^\\S\\r\\n]+|le[^\\S\\r\\n]+|den[^\\S\\r\\n]+|el[^\\S\\r\\n]+)?\\d|` +
    `(?:${MONTHS_AND_DAYS})${NO_LETTER_AFTER}|` +
    `(?:[-\\u2013\\u2014/&+]|to|through|thru|until|till|and|or|au|[àa]|et|ou|bis|und|oder|a|al|y|e|o)[^\\S\\r\\n]*(?:${MONTHS_AND_DAYS})${NO_LETTER_AFTER}|` +
    '(?:at|[àa]|um|a\\s+las|[àa]s|alle)[^\\S\\r\\n]+\\d|' +
    `(?:morning|afternoon|evening|night|noon|matin|apr[èe]s[- ]midi|soir|midi|prochain|dernier|fr[üu]h|vormittag|nachmittag|` +
    `mittag|abend|nacht|por\\s+la\\s+(?:ma[ñn]ana|tarde|noche)|de\\s+manh[ãa]|mattina|pomeriggio|sera|next|last|inclusive|onwards)${NO_LETTER_AFTER})`,
  'iu',
);

/** The same right before it: "Sent: Monday", "Monday to Friday", "closed Monday", "4 May", "every Friday". */
const DATE_BEFORE = new RegExp(
  '(?:' +
    `${NO_LETTER_BEFORE}(?:sent|date[sd]?|day|days|due|when|start|end|deadline|opened|closed|created|received|delivery|envoy[ée]e?|re[çc]ue?|jour|` +
    '[ée]ch[ée]ance|quand|gesendet|datum|tag|f[äa]llig|empfangen|enviado|fecha|d[íi]a|recibido|data|recebido|inviato|giorno|scadenza)' +
    '["\'*]{0,2}[^\\S\\r\\n]*[:=][^\\S\\r\\n]*["\'*]{0,2}|' +
    `${NO_LETTER_BEFORE}(?:${MONTHS_AND_DAYS})[^\\S\\r\\n]*(?:,|[-\\u2013\\u2014/&+]|to|through|thru|until|till|and|or|au|[àa]|et|ou|bis|und|oder|al|a|y|e)[^\\S\\r\\n]*|` +
    `${NO_LETTER_BEFORE}(?:on|by|until|till|from|since|before|after|every|each|next|last|this|open|closed|due|arriv(?:es|ed|ing|al)|deliver(?:y|ed)|` +
    'livr[ée]e?|livraison|ferm[ée]e?|ouverte?|pr[ée]vue?|chaque|tous\\s+les|le|ce|du|d[èe]s|depuis|avant|am|ab|bis|seit|vor|nach|jeden|n[äa]chsten|geschlossen|ge[öo]ffnet|' +
    'el|los|este|pr[óo]ximo|cada|hasta|desde|cerrado|abierto|na|nesta|toda|pr[óo]xima|fechado|aberto|ogni|chiuso|aperto)[^\\S\\r\\n]+)$',
  'iu',
);

/* ----------------------------------------------------------------- labels */

/** Labels a quality, a kind or a state stands after: "Colour: White", `"status": "Green"`, "Object: Case". */
const LABEL_OF_A_THING = new RegExp(
  `${NO_LETTER_BEFORE}(?:colou?rs?|couleurs?|coloris|teinte|farben?|farbton|cor(?:es)?|colores|colore|colori|finish|finition|` +
    'status|statuts?|[ée]tat|zustand|estados?|stato|stage|phase|type|types|typ|tipo|kind|sort|size|sizes|taille|gr[öo](?:ß|ss)e|tama[ñn]o|' +
    'tamanho|talla|taglia|material|mat[ée]riau|mati[èe]re|priority|priorit[ée]|priorit[äa]t|prioridad|prioridade|severity|gravit[ée]|level|niveau|' +
    'category|cat[ée]gorie|kategorie|categor[íi]a|categoria|object|objects|sobject|entity|field|champ|feld|campo|table|tabelle|tabla|' +
    'rating|flag|light|unit|unit[ée]|einheit|unidad|shape|theme|season|saison|model|mod[èe]le|modell|modelo|modello|product|produit|produkt|producto|produto|prodotto)' +
    '["\'*]{0,2}[^\\S\\r\\n]*[:=][^\\S\\r\\n]*["\'*]{0,2}$',
  'iu',
);

const CURRENCY =
  '(?:€|\\$|£|¥|%|k€|eur(?:os?)?|usd|gbp|chf|cad|aud|brl|jpy|mxn|dollars?|francs?|ht|ttc|excl|incl)';

/** An amount after a word: right after its colon, "White: 45 EUR"; or, of one that says money, whatever parts them, "Total | 12 500 EUR". */
const AMOUNT = `(?:${CURRENCY}[^\\S\\r\\n]?\\d|\\d[\\d .,'\\u2019]*[^\\S\\r\\n]?${CURRENCY}(?![\\p{L}\\p{N}]))`;
const NOTE_BEFORE_IT = '^[^\\S\\r\\n]*(?:\\([^()\\r\\n]{1,16}\\)[^\\S\\r\\n]*)?';
const AMOUNT_AFTER = new RegExp(`${NOTE_BEFORE_IT}[:=][^\\S\\r\\n]*${AMOUNT}`, 'iu');
/** "Devis Total 2027" says when. */
const NO_YEAR = '(?!(?:19|20)\\d\\d(?![\\d.,]|[^\\S\\r\\n]\\d))';
const AMOUNT_BESIDE = new RegExp(
  `${NOTE_BEFORE_IT}(?:[:;|=,\\t(\\u2013\\u2014-][^\\S\\r\\n]*)?(?:${AMOUNT}|${NO_YEAR}\\d)`,
  'iu',
);
const OF_MONEY: ReadonlySet<string> = new Set(
  (
    'price prices total totals cash bill bills cost costs prix cout couts preis preise kosten precio precios coste costo custo preco prezzo ' +
    'tax taxes taxe steuer impuesto fee fees frais gebuhr credit debit discount remise rabatt descuento rate rates tarif tarifs tarifa ' +
    'amount montant betrag importe balance solde saldo marge net gross brut netto brutto rent loyer miete deposit caution'
  ).split(' '),
);
/** A document or a job right before a word, "Facture Total 4417", and a number right after it that is no amount: whose it is. */
const DOCUMENT_BEFORE = before(
  'factures?|contrats?|devis|commandes?|cde|avoirs?|avenants?|dossiers?|affaires?|projets?|offres?|relances?|abonnements?|chantiers?|' +
    'contracts?|quotes?|quotations?|proposals?|agreements?|renewals?|deals?|tickets?|projects?|invoices?|orders?|' +
    'rechnung(?:en)?|vertrag|angebote?|auftrag|bestellung(?:en)?|projekte?|facturas?|contratos?|pedidos?|presupuestos?|ofertas?|proyectos?|' +
    'faturas?|or[çc]amentos?|propostas?|projetos?|fattur[ae]|contratt[oi]|preventiv[oi]|ordin[ei]|offert[ae]|progett[oi]',
);
const BARE_NUMBER_AFTER = new RegExp(
  `^[^\\S\\r\\n]*[(,\\u2013\\u2014-]?[^\\S\\r\\n]*\\d+(?![\\d.,]*\\d|[^\\S\\r\\n]\\d{3}(?!\\d)|[^\\S\\r\\n]?${CURRENCY}(?![\\p{L}\\p{N}]))`,
  'iu',
);
const VALUE_AFTER =
  /^["'*]{0,2}[^\S\r\n]*[:=][^\S\r\n]*["'*]{0,2}(?:[-+]?\d|(?:true|false|null|n\/a)(?![\p{L}\p{N}]))/iu;
/** An answer after a colon: the value of a thing, or what someone said, "White: no, she refuses". */
const ANSWER_AFTER =
  /^["'*]{0,2}[^\S\r\n]*[:=][^\S\r\n]*["'*\u201c\u00ab]{0,2}[^\S\r\n]*(?:yes|no|oui|non|ja|nein|s[íi]|n[ãa]o)(?![\p{L}\p{N}])/iu;

/** A phone right after it: whose it is, no value of the word. */
const PHONE_AFTER = /^[^\S\r\n]*[:,(|-]?[^\S\r\n]*(?:\+[^\S\r\n]?\d|0\d(?:[ .()/-]{0,2}\d){7})/u;

/* ------------------------------------------------------------------- code */

/** What a program, a query or a merge field writes right before or right after a name of an object: "Case__c", "List<Case>", "{!Case.Id}". */
const CODE_BEFORE = /(?:[\p{L}\p{N}_]<|[$\\]|\{!?|::|__)$/u;
const CODE_AFTER =
  /^(?:__|::|\[\]|\((?:\)|[A-Za-z_]\w*\s*=)|\.(?:Id|Name|Subject|Status|Owner(?:Id)?|CaseNumber|Description|Priority|Origin|Type|Reason|Account(?:Id)?|Contact(?:Id)?|[A-Za-z]\w*__[cr])(?![\p{L}\p{N}_]))/u;

/** The keywords a query names an object after, and what makes it a query. */
const FROM_BEFORE = /(?:^|[\s(])(?:FROM|JOIN|INTO|UPDATE|TYPEOF|ON|from|join|into)[^\S\r\n]+$/u;
const A_QUERY = /(?:^|[\s("'[{=:])(?:SELECT|INSERT|UPDATE|DELETE|FIND|select|find)\s/u;
const OF_AN_OBJECT = before(
  'sobject|object|objet|objekt|objeto|oggetto|trigger\\s+\\w+\\s+on|table',
);

/* ---------------------------------------------------------------- phrases */

/**
 * What stands before a word and after it in the phrases any text writes of the
 * thing: "List Price", "Price List". One that is said of someone as often is
 * none of them, "phone Case", "Page is down", "Next headquarters".
 */
interface Phrases {
  before?: RegExp;
  after?: RegExp;
  /** Whether someone may be meant all the same, "Long call yesterday". */
  isUnsure?: true;
}

/** The same, each as the words it is made of. */
type PhrasesSaid = { [side in 'before' | 'after']?: string } & Pick<Phrases, 'isUnsure'>;

/** Of a list of words, those another one, "Total"'s and "Price"'s, is said with. */
const phrases = (words: Readonly<Record<string, PhrasesSaid>>): ReadonlyMap<string, Phrases> =>
  new Map(
    Object.entries(words).flatMap(([names, said]) => {
      const read: Phrases = {
        ...(said.before === undefined ? {} : { before: before(said.before) }),
        ...(said.after === undefined ? {} : { after: after(said.after) }),
        ...(said.isUnsure ? { isUnsure: true } : {}),
      };
      return names.split(' ').map((name) => [name, read] as const);
    }),
  );

/** A word in lower case right after another, which goes on with it: none of those a name goes on with. */
const ANY_THING =
  '(?-i:(?!(?:and|or|is|was|has|had|will|would|can|may|does|did|for|at|on|in|to|from|by|with|who|says?|wants?|asks?|needs?|calls?|et|ou|est|' +
  'a|en|pour|chez|sur|qui|avec|veut|und|oder|ist|hat|war|will|f[üu]r|bei|mit|y|es|ha|para|con|e|foi|com|che)(?![\\p{L}\\p{M}]))\\p{Ll}\\p{L}+)';

const PHRASES = phrases({
  price: {
    before:
      'list|unit|total|net|gross|best|sales?|selling|purchase|market|full|base|fixed|high(?:est)?|low(?:est|er)?|retail|special|final|' +
      'average|cost|target|catalogu?e?|standard|public|new|old|current|regular|reduced|half|good|great|fair|right|same|share|stock',
    after:
      'list|lists|book|books|range|increase|decrease|reduction|quote|quotation|tag|match|point|per|incl\\S*|excl\\S*|drop|change|cut|cap|includes|' +
      'on\\s+request|request|enquiry|inquiry|review|update',
  },
  total: {
    before:
      'grand|sub|net|gross|running|combined|order|invoice|cart|overall|due|new|montant|prix|co[ûu]t|somme|au|importe|precio|gesamt|valor|' +
      'pre[çc]o|importo|prezzo',
    after:
      'amounts?|price|cost|costs|due|of|numbers?|value|hours?|days?|count|paid|incl\\S*|excl\\S*|ht|ttc|net|gross|weight|qty|quantity|units?|' +
      'items?|to\\s+pay|invoiced|billed|sales(?!\\s+(?:teams?|reps?|managers?|directors?|offices?|contacts?|people|agents?))|revenue|time|loss|' +
      '[àa]\\s+(?:payer|r[ée]gler|facturer)|g[ée]n[ée]ral|hors|d(?:es?|u)(?!\\s+(?-i:\\p{Lu}))|a\\s+pagar|general|' +
      'geral|generale|da\\s+pagare|dovuto|para',
  },
  next: {
    before: "what['\u2019]?s|(?<!follow\\s+)up",
    after:
      'steps?|weeks?|weekend|months?|years?|days?|time|morning|afternoon|evening|quarter|season|actions?|meetings?|calls?|one|visits?|' +
      'appointments?|deliver(?:y|ies)|shipments?|payments?|instal?ments?|releases?|versions?|phases?|stages?|milestones?|reviews?|tasks?|topics?|' +
      `(?:${MONTHS_AND_DAYS})|to\\s+(?:the|an?|my|our|your|his|her|their|it|them|nothing)|of\\s+kin|in\\s+(?:line|the\\s+(?:queue|list|series))|` +
      'on\\s+(?:the|our|my|your)\\s+(?:list|agenda)',
  },
  free: {
    before: 'feel|toll|duty|tax|cost|sugar|gluten|hands|risk|rent|trouble|completely|\\d+',
    after:
      'shipping|deliver(?:y|ies)|trials?|texts?|gifts?|samples?|entry|returns?|wi-?fi|access|space|quotes?|until|of\\s+(?:charge|cost|any|all)',
  },
  box: {
    before:
      'p\\.?\\s?o\\.?|post\\s+office|postal|black|white|drop|dialog(?:ue)?|tool|sand|letter|set[- ]?top|cardboard|gift|juke|' +
      'empty|full|parcel|shipping|bo[îi]te',
    after: 'numbers?|(?:no|nr)\\.?\\s*\\d+|size|contents?|of|#?\\d+',
  },
  page: {
    before:
      'home|front|landing|first|last|next|previous|web|login|error|main|cover|title|product|full|detail|single|status',
    after:
      'loads?|loading|views?|layouts?|numbers?|title|header|footer|break|size|speed|count|#?\\d+|not\\s+found|is\\s+blank|' +
      'does\\s+not\\s+(?:load|open|display|exist|render|work)',
  },
  case: {
    before:
      'support|open|new|test|use|business|edge|worst|best|base|upper|lower|special|close|closed|escalated|parent|child|related|' +
      'legal|court|urgent|existing|service|original|previous|second|same|merge|reopen|escalate|linked',
    after:
      'study|studies|numbers?|n°|(?:no|nr)\\.?\\s*#?\\d+|owner|status|id|ids|origin|reason|subject|types?|records?|management|manager|feed|comments?|queue|' +
      'priority|sensitive|escalation|closure|history|details?|description|object|layout|page|handling|resolution|assignment|#?\\d+|' +
      'is\\s+(?:closed|resolved)',
  },
  you: {
    before:
      'thank|thanking|if|when|as|what|how|are|do|did|can|could|would|will|should|have|miss|love|where|why|hope|before|after|than|may|might|must',
    after:
      'are|have|were|do|can|could|should|must|may|might|need|want|would|get|see|know|and|so|too|very|for|all|there|then|soon|again|will|did|had|in\\s+advance|sir|sirs|madam|both|to',
  },
  best: {
    isUnsure: true,
    before: 'all\\s+the|at|second|very|next|as',
    after:
      'regards|wishes|practices?|prices?|offers?|way|time|before|if|to|of|in|case|seller|sellers|effort|efforts|quality|option|solution|results?|value|deal|match|guess',
  },
  good: {
    isUnsure: true,
    before: 'very|so|not|is|sounds|looks|all|for|as|in|too|pretty',
    after:
      'morning|afternoon|evening|day|night|news|luck|idea|job|work|quality|condition|to|for|faith|will|customer|point|question|and|enough|friday|service|health',
  },
  cash: {
    isUnsure: true,
    before: 'petty|in|by|pay|paid|for|net|hard',
    after:
      'flow|payments?|back|on|desk|register|only|price|advance|refund|account|balance|drawer|in|out|value|deposit|collection|discount|sales?',
  },
  bill: {
    before: 'electricity|water|gas|energy|utility|final|monthly|hospital|medical|unpaid',
    after:
      'to(?=[^\\S\\r\\n]*:)|payments?|amounts?|dates?|numbers?|totals?|cycles?|due|of\\s+(?:lading|materials|exchange)|run\\s+date|\\d+',
  },
  day: {
    isUnsure: true,
    before:
      'good|per|same|next|one|first|last|bank|business|working|all|rest|half|full|pay|launch|to|christmas|new\\s+year\\S*',
    after: 'shift|shifts|off|one|two|trip|rate|rates|care|by|to|of|after|before|job|time|\\d+',
  },
  night: {
    isUnsure: true,
    before: 'good|last|per|one|first|all|at|over|late|tomorrow|to|mid|monday|friday|saturday',
    after: 'shifts?|time|rate|rates|watch|delivery|guard|before|\\d+',
  },
  post: {
    isUnsure: true,
    before: 'by|blog|in|last|first|new|royal|par|goal|job|social|facebook|linkedin',
    after:
      'office|code|codes|box|it|on|to|sales?|date|dated|room|man|go-?live|mortem|deployment|production|\\d+',
  },
  field: {
    isUnsure: true,
    before:
      'custom|required|text|date|in\\s+the|new|formula|lookup|name|email|phone|status|picklist|input|empty|service|open',
    after:
      'service|names?|values?|types?|trips?|teams?|sales|engineers?|history|labels?|of|is\\s+(?:required|empty)|level|work|agent',
  },
  park: {
    isUnsure: true,
    before: 'car|theme|business|industrial|retail|science|national|water|solar|wind',
    after: 'and\\s+ride|avenue|lane|road|street|place|view|hotel',
  },
  banks: { isUnsure: true, before: 'all|many|most|power|data|food', after: 'are|and|holidays?' },
  long: {
    isUnsure: true,
    before: 'how|as|so|too|very|all\\s+day|cm|mm|metres?|meters?|m',
    after:
      'terms?|time|run|way|delays?|lists?|enough|as|story|distance|weekend|haul|lead|standing|text|call|wait|overdue|beach|island',
  },
  short: {
    isUnsure: true,
    before: 'in|too|very|run|fall|cut|stock\\s+is',
    after:
      'terms?|time|notice|list|circuit|text|name|delays?|cut|stay|sleeves?|stories|story|break|of|by|description|code|message|supply|delivery|call',
  },
  major: {
    isUnsure: true,
    before: 'next',
    after:
      'issues?|incidents?|versions?|releases?|accounts?|problems?|changes?|customers?|updates?|outages?|defects?|bug|concern|part|works?|account',
  },
  young: {
    isUnsure: true,
    before: 'too|very',
    after: 'people|persons?|adults?|children|professionals?|team|company',
  },
  small: {
    isUnsure: true,
    before: 'too|very|x|size',
    after: `${ANY_THING}|business(?:es)?|parcels?|claims?`,
  },
  little: { isUnsure: true, before: 'too|very', after: ANY_THING },
  early: {
    isUnsure: true,
    before: 'too|very|as',
    after:
      'morning|access|bird|delivery|payment|stage|as|closing|retirement|access|warning|next|in|on',
  },
  late: {
    isUnsure: true,
    before: 'too|very|is|are|was|days?|weeks?',
    after: 'payments?|fees?|delivery|deliveries|night|for|by|in|on|morning|arrival|shipments?',
  },
  new: {
    isUnsure: true,
    before: 'brand|as|is',
    after: `${ANY_THING}|york|zealand|customers?|orders?|case|contact|account|lead|version|year|address|number|price|contract|user|business`,
  },
  express: {
    isUnsure: true,
    before: 'by|in|en|via|per|colis|livraison|env[íi]o|american|dhl|fedex|ups',
    after: `${ANY_THING}|delivery|shipping|mail|post|service|parcel|checkout|lane`,
  },
  orange: {
    isUnsure: true,
    before: 'in|light|dark|fresh|bright',
    after: 'juice|juices|zest|peel|light|alert|line|card',
  },
  bonjour: { after: '\\p{L}+|,|!' },
  merci: { after: '\\p{L}+|,|!' },
  bon: { isUnsure: true, before: "tr[èe]s|c['\u2019]est", after: ANY_THING },
  petit: {
    isUnsure: true,
    before: 'tr[èe]s|tout|trop|au',
    after:
      'd[ée]jeuner|colis|format|mod[èe]le|probl[èe]me|prix|[ée]lectrom[ée]nager|souci|geste|rappel|mot',
  },
  grand: {
    isUnsure: true,
    before: 'tr[èe]s|tout|trop|au',
    after:
      'total|format|mod[èe]le|public|merci|nombre|colis|compte|comptes|choix|probl[èe]me|parc|paris|est|ouest',
  },
  prix: {
    before: 'au|bon|petit|hors|liste\\s+de|juste|meilleurs?|quel|ancien|nouveau',
    after:
      "unitaire|total|net|brut|ht|ttc|de|d['\u2019]achat|du|des|public|catalogue|barr[ée]|moyen|au|hors|fixe|remis[ée]",
  },
  preis: {
    before: 'guter|neuer|alter|im|pro|bester',
    after: 'pro|je|inkl\\S*|exkl\\S*|netto|brutto|ab|auf|liste',
  },
  precio: {
    before: 'buen|mejor|nuevo|lista\\s+de',
    after: 'unitario|total|neto|bruto|de|por|especial|final',
  },
});

/** A word of these phrases that someone does to a thing: "Price books a room", "Page views the invoice". */
const DOES_TO_A_THING =
  /^[^\S\r\n]+(?:books?|lists?|views?|loads?|sets?|calls?|reviews?|updates?|requests?|quotes?|visits?|returns?|changes?|cuts?|drops?|matche?s?|samples?|texts?|created|paid|invoiced|billed)[^\S\r\n]+(?:the|an?|our|his|her|their|my|your|this|that|it|us|me|them|him|back|again)(?![\p{L}\p{M}])/iu;

/** What a sentence says of someone after a label, "Status: White is ill", where a colour or a kind says nothing. */
const SAID_AFTER_A_LABEL =
  /^[^\S\r\n]+(?:is|was|has|had|will|would|can|cannot|may|must|should|does|did|to|wants?|est|[ée]tait|a|avait|va|veut|doit|peut|ist|war|hat|hatte|wird|will|soll|es|era|est[áa]|ha|tiene|quiere|[ée]|foi|tem|quer|[èe]|vuole)(?![\p{L}\p{M}])/iu;

/* ---------------------------------------------------------------- colours */

const COLOUR =
  'white|black|green|red|blue|gr[ae]y|brown|orange|yellow|pink|purple|violet|gold|silver|beige|navy|cream|' +
  'blanc|blanche|noire?|verte?|rouge|bleue?|grise?|brune?|marron|jaune|ros[ea]|dor[ée]|argent|' +
  'wei(?:ß|ss)|schwarz|gr[üu]n|gruen|rot|blau|grau|braun|gelb|' +
  'blanco|blanca|negr[oa]|verde|roj[oa]|azul|gris|amarill[oa]|branc[oa]|pret[oa]|vermelh[oa]|amarel[oa]|cinza|' +
  'bianc[oa]|ner[oa]|ross[oa]|giall[oa]|blu|grigi[oa]';
const A_COLOUR = new RegExp(`^(?:${COLOUR})$`, 'iu');

/** Another colour beside one, "Black/White", "Green, Red and Blue", and what a colour is said with, "in White", "dark Green". */
const JOINS_COLOURS = String.raw`(?:[^\S\r\n]*[/,;|&+-][^\S\r\n]*|[^\S\r\n]+(?:and|or|et|ou|und|oder|y|o|e|on|sur)[^\S\r\n]+)`;
const COLOUR_BEFORE = new RegExp(
  `${NO_LETTER_BEFORE}(?:(?:${COLOUR})${JOINS_COLOURS}|(?:in|en|em|colou?r|couleur|coloris|farbe|in\\s+der\\s+farbe|cor|colore|light|dark|bright|off|pale|matt?e?|gloss|snow|navy|clair|papel|size)[^\\S\\r\\n]+)$`,
  'iu',
);
const COLOUR_AFTER = new RegExp(
  `^(?:${JOINS_COLOURS}(?:${COLOUR})${NO_LETTER_AFTER}|[^\\S\\r\\n]+(?:colou?r(?:ed)?|paint|shirts?|t-shirts?|cars?|box(?:es)?|wine|paper|lights?|ink|cables?|buttons?|screens?|doors?|papers?|` +
    'labels?|lists?|goods|card|cards|status|zone|version|model|edition|finish|leather|cotton|peinture|vin|papier|voiture|farbe|lack|papel|vino|pintura|energy|tea|space|board)' +
    `${NO_LETTER_AFTER})`,
  'iu',
);

/* ------------------------------------------------------------ determiners */

/**
 * What stands before a thing and before no last name, and what one calls by
 * whose it is all the same: "the White account".
 */
const DETERMINER =
  /(?<![\p{L}\p{M}\p{N}])(?:the|an?|this|that|these|those|each|every|any|no|our|your|their|its|his|her|my|per|un|une|ce|cet|cette|ces|mon|ma|mes|notre|votre|nos|vos|leurs?|el|los|este|esta|nuestro|nuestra|der|die|das|dem|den|ein|eine|einen|einem|einer|kein|keine|unser|unsere|ihr|ihre)[^\S\r\n]+$/iu;
/** The "a" of Spanish, Portuguese and Italian before whom one calls: "Llamar a Rose mañana". */
const TOLD_TO =
  /(?<![\p{L}\p{M}])(?:llam|rellam|habl|escrib|avis|contact|envi|mand|ped|pregunt|de[cç]|dig|dil|di|dar?|dad|lig|fal|respond|contest|chiam|richiam|scriv|parl|telefon|rispond|chied|visit|ver|vist|conoc|atend|recog|entreg|pag|devolv|informa?|agrade[cç]|ringrazi)\p{L}*[^\S\r\n]+a[^\S\r\n]+$/iu;
const THEIR_THING =
  /^(?:['\u2019]s|[^\S\r\n]+(?:accounts?|appointments?|calls?|cases?|contracts?|deals?|emails?|files?|folders?|famil(?:y|ies)|invoices?|meetings?|messages?|orders?|parcels?|quotes?|requests?|tickets?|visits?|project|site|group|team|renewal|opportunity|dossier|famille|contrat|konto|vertrag|familie|cuenta|contrato|familia)(?![\p{L}\p{M}]))/iu;

/** Who works for a company, and where: "a new Total employee". */
const THEIR_PEOPLE =
  /^[^\S\r\n]+(?:employees?|staff|contacts?|technicians?|engineers?|managers?|reps?|buyers?|drivers?|agents?|stores?|shops?|branch(?:es)?|offices?|headquarters|stations?|plants?|warehouses?|customers?|clients?|employ[ée]e?s?|salari[ée]e?s?|techniciens?|commercial|magasins?|agences?|si[èe]ge|mitarbeiter\p{L}*|techniker\p{L}*|filialen?|empleados?|t[ée]cnicos?|tiendas?|funcion[áa]ri[oa]s?|lojas?)(?![\p{L}\p{M}])/iu;

/** What a word says of the thing where it stands: itself, itself most likely, or nothing beside it does. */
export type SaysItself = 'word' | 'either' | undefined;

/** A word where it stands in a text, by its folded letters. */
export interface WordThere {
  text: string;
  start: number;
  end: number;
  /** It, without its case nor its accents; several, of a company called by a phrase, "Black Box". */
  word: string;
  /** Whether someone does something right after it: "Next called". */
  acts?: boolean;
  /** Whether what follows is done by someone or to a thing: "White refused". */
  mayAct?: boolean;
  /** Whether it is what a company is called by, which has sites, amounts and people of its own: "Shell: 45 sites". */
  isACompany?: boolean;
}

/** Whether a word is one an amount or a number is said of: "Total 45", "Box 12", and not "Shell 45". */
const isSaidWithANumber = (word: string): boolean => OF_MONEY.has(word) || PHRASES.has(word);

/** Whether what a word that says money stands for is an amount. */
export const saysMoney = (word: string): boolean => OF_MONEY.has(word);

/** Whether an article, or whose a thing is, stands right before a place of a text. */
export const isAfterAnArticle = (before: string): boolean => DETERMINER.test(before);

/** Whether a word stands in a program, a query or a merge field. */
function isInCode(text: string, start: number, near: string, next: string): boolean {
  if (CODE_AFTER.test(next) || CODE_BEFORE.test(near)) return true;
  if (OF_AN_OBJECT.test(near)) return true;
  return (
    FROM_BEFORE.test(near) && A_QUERY.test(text.slice(Math.max(0, start - REACH_OF_A_QUERY), start))
  );
}

/**
 * What a word that is a name as well says of itself where it stands: see the
 * module's comment.
 */
export function saysItself(there: WordThere): SaysItself {
  const { text, start, end, word, acts, mayAct, isACompany } = there;
  const near = text.slice(Math.max(0, start - REACH), start);
  const next = text.slice(end, end + REACH);
  const valued = isACompany && !isSaidWithANumber(word) ? 'either' : 'word';
  if (AMOUNT_AFTER.test(next)) return valued;
  if (PHONE_AFTER.test(next)) return undefined;
  // "Contrat Total 45 sites", and "Invoice Total 4417", a phrase that says the amount.
  const isOfADocument = DOCUMENT_BEFORE.test(near) && BARE_NUMBER_AFTER.test(next);
  if (OF_MONEY.has(word) && !isOfADocument && AMOUNT_BESIDE.test(next)) return 'word';
  if (VALUE_AFTER.test(next)) return valued;
  if (ANSWER_AFTER.test(next)) return 'either';
  if (LABEL_OF_A_THING.test(near)) {
    // "Status: White called": who did it, whatever the label.
    if (acts) return undefined;
    return mayAct || SAID_AFTER_A_LABEL.test(next) ? 'either' : 'word';
  }
  if (isInCode(text, start, near, next)) return 'word';
  if (isOfTheCalendar(word) && (DATE_AFTER.test(next) || DATE_BEFORE.test(near))) return 'word';
  const said = PHRASES.get(word);
  // "Der Preis hat angerufen": someone does it, but for the "you" of a sentence.
  if (said && (!acts || word === 'you')) {
    // "the new Total contract" is theirs.
    const isBefore = said.before?.test(near) && !THEIR_THING.test(next) && !THEIR_PEOPLE.test(next);
    if ((!isOfADocument && said.after?.test(next)) || isBefore) {
      return said.isUnsure || DOES_TO_A_THING.test(next) ? 'either' : 'word';
    }
  }
  if (A_COLOUR.test(word)) {
    if (COLOUR_AFTER.test(next) || COLOUR_BEFORE.test(near)) return 'either';
  }
  const isAThing = DETERMINER.test(near) && !THEIR_THING.test(next) && !TOLD_TO.test(near);
  return isAThing ? 'either' : undefined;
}
