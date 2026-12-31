/**
 * What a field says a person is, in the words of Spanish, Portuguese, German,
 * Italian, Dutch and Japanese written in Latin letters: their gender, their
 * marital status, their nationality, their origin, their religion, their
 * opinions, their union, their health, a disability. The detector reads them
 * in English and in French (`PIIDetector`), and an org names its fields in its
 * own language: a `Geschlecht__c` was copied where a `Gender__c` was replaced.
 *
 * Some of those words mean something else as often: "género" is a kind of
 * music, "raza" the breed of a dog, "disabilita" the order to switch something
 * off, "Behinderung" what holds up a building site, "PCD" the diameter of a
 * wheel. Those are read beside someone's name on the same object, and alone in
 * their own: a `Genero_Musical__c` is none.
 *
 * Pure: words in, a reading out.
 */

import { saysWhoseOrWhich, wordsOf } from '@sandforge/shared';

import { wordsRegex } from './wordsRegex.js';

/** What a field says of a person, by the detector's own label for it. */
export interface AttributeReading {
  label:
    | 'sexual_orientation'
    | 'gender'
    | 'salutation'
    | 'marital_status'
    | 'nationality'
    | 'ethnic_origin'
    | 'religion'
    | 'political_opinion'
    | 'union_membership'
    | 'disability'
    | 'health';
  /** Whether it is one beside someone's name alone. */
  beside?: true;
}

interface AttributeWords {
  label: AttributeReading['label'];
  /** What says it and nothing else. */
  sure: readonly string[];
  /** What means something else as often. */
  doubtful?: readonly string[];
}

/** Whose origin or whose belief, in the words that make it one. */
const ORIGIN =
  '(?:origen|origem|origine|grupo|gruppo|identidad|identidade|pertenencia|pertenca|appartenenza)';
const BELIEF =
  '(?:creencias?|crencas?|credo|afiliacion|afiliacao|filiacao|confesion|orientacion|orientacao|appartenenza|orientamento)';

/**
 * The words, those that hold another's first: a "sexuelle Orientierung" is no
 * sex. Written without an accent and in lower case, as an API name has them
 * and as a label is read.
 */
const ATTRIBUTES: readonly AttributeWords[] = [
  {
    label: 'sexual_orientation',
    sure: [
      '(?:orientacion|orientacao|preferencia|identidad|identidade) sexual',
      'sexuelle (?:orientierung|ausrichtung|praeferenz|identitaet)',
      '(?:orientamento|preferenza) sessuale',
      'seksuele (?:geaardheid|orientatie|voorkeur|gerichtheid)',
    ],
  },
  {
    label: 'gender',
    sure: [
      'sexo',
      'identidade? de genero|pronombres?|pronomes?',
      'geschlecht|geschlechtsidentitae?t|pronomen',
      'sesso|identita di genere|pronomi',
      'geslacht|genderidentiteit|voornaamwoorden',
      'seibetsu|seijinin',
    ],
    doubtful: ['genero|genere'],
  },
  { label: 'salutation', sure: ['anrede|briefanrede|aanhef'] },
  {
    label: 'marital_status',
    sure: [
      'estado civil',
      'familienstand|zivilstand|personenstand',
      'stato civile',
      'burgerlijke staat|huwelijkse staat',
      'konin (?:jou?kyou?|jou?tai)|kikon mikon',
    ],
  },
  {
    label: 'nationality',
    sure: [
      'nacionalidade?s?',
      'nationalitae?t(?:en)?|staatsangeh(?:oe|o)rigkeit(?:en)?|staatsb(?:ue|u)rgerschaft(?:en)?',
      'nazionalita',
      'nationaliteit(?:en)?|staatsburgerschap',
      'kokuseki',
    ],
    doubtful: ['ciudadania|cidadania|cittadinanza'],
  },
  {
    label: 'ethnic_origin',
    sure: [
      `etnias?|${ORIGIN} etnic[oa]`,
      '(?:origen|origem|grupo) racial',
      'ethnische[rsn]? (?:herkunft|zugeh(?:oe|o)rigkeit|gruppe|abstammung)|ethnizitae?t',
      'origine razziale',
      'etniciteit|etnische (?:afkomst|herkomst|achtergrond|groep)',
      'jinshu|minzoku',
    ],
    doubtful: ['raza|raca|cor raca|razza|rasse'],
  },
  {
    label: 'religion',
    sure: [
      `religiao|${BELIEF} religios[oa]s?`,
      'religionszugeh(?:oe|o)rigkeit|religionsgemeinschaft|konfession|konfessionszugeh(?:oe|o)rigkeit',
      'religione',
      'religie|godsdienst|geloofsovertuiging|kerkgenootschap',
      'shuu?kyou?',
    ],
    doubtful: ['confesion|confissao|confessione|geloof|credo'],
  },
  {
    label: 'political_opinion',
    sure: [
      '(?:opinion(?:es)?|opiniao|opinioes|afiliacion|filiacao|afiliacao|ideologia|preferencias?) (?:politicas?|partidaria)',
      '(?:partido|partito|orientamento) politico|opinion[ei] politic(?:a|he)',
      'politische[rsn]? (?:meinung(?:en)?|einstellung|ueberzeugung(?:en)?|gesinnung|zugeh(?:oe|o)rigkeit)',
      'parteizugeh(?:oe|o)rigkeit|parteimitglied(?:schaft)?',
      'politieke (?:voorkeur|overtuiging|opvatting(?:en)?|gezindheid)',
    ],
  },
  {
    label: 'union_membership',
    sure: [
      '(?:afiliacion|filiacao|afiliacao|cuota|delegad[oa]) sindical|sindicalizad[oa]',
      'afiliad[oa] (?:a |al |ao )?(?:un |um )?sindicato',
      'gewerkschaft(?:en)?|gewerkschaftszugeh(?:oe|o)rigkeit|gewerkschaftsmitglied(?:schaft)?',
      '(?:iscrizione|tessera|adesione|appartenenza|sigla|delega) sindacale|iscritt[oa] (?:al )?sindacato',
      'vakbond|vakbondslid(?:maatschap)?|lid (?:van )?vakbond',
      'rou?dou? kumiai|kumiaiin',
    ],
    doubtful: ['sindicato|sindacato'],
  },
  {
    label: 'disability',
    sure: [
      'discapacidad(?:es)?|discapacitad[oa]|minusvalia|minusvalid[oa]|incapacidad permanente',
      '(?:pessoa|portador|portadora) (?:com|de) deficiencia',
      'grad (?:der )?behinderung|behinderungsgrad|(?:schwer|geh|seh|koerper)behinder(?:t|te|ter|ung)',
      'schwerbehindertenausweis|gleichgestellt mit schwerbehinderten',
      'invalidita civile|invalid[oa] civile|persona con disabilita?',
      '(?:grado|percentuale) (?:di )?(?:invalidita|invalid[oa]|disabilita?)',
      '(?:lichamelijke|verstandelijke|geestelijke|visuele) beperking|arbeidsbeperking|arbeidshandicap',
      'arbeidsongeschikt(?:heid)?|invaliditeit',
      'shou?gaisha|shou?gai (?:techou?|toukyu|shubetsu)',
    ],
    // Not "invalido" alone: said of a lead or an email, it is one that is not valid.
    doubtful: [
      'deficiencia|disabilita?|disabile|invalidita|persona invalida|pcd|behinderung|beperking|shou?gai',
    ],
  },
  {
    label: 'health',
    sure: [
      '(?:estado|problemas?|condicion|condiciones|datos?) de (?:la )?salud|enfermedad(?:es)?|alergias?',
      '(?:grupo|tipo) sanguineo|(?:historial?|historico|prontuario|expediente|informe|antecedentes?) (?:clinic|medic)[oa]s?',
      '(?:estado|problemas?|condicao|condicoes|dados?) de saude|doencas?|embarazo|gravidez',
      'gesundheitszustand|gesundheitsdaten|gesundheitsproblem(?:e)?|krankheit(?:en)?|krankheitsbild|krankengeschichte',
      'vorerkrankung(?:en)?|allergien|blutgruppe|schwangerschaft',
      '(?:stato|condizioni|problemi|dati) (?:di |della )?salute|malatti[ae]|patologi[ae]|allergi[ae]',
      'gruppo sanguigno|cartella clinica|anamnesi|gravidanza',
      'gezondheidstoestand|gezondheidsproblemen|ziektes?|ziektebeeld|aandoening(?:en)?|bloedgroep|zwangerschap',
      'kenkou? ?(?:jou?tai|jou?kyou?)|byou?ki|byou?reki|jibyou?|ketsuekigata',
    ],
    doubtful: ['salud|saude|gesundheit|salute|gezondheid|kenkou?'],
  },
];

/** The words of each, compiled once: those that say it, and those in doubt. */
const READ = ATTRIBUTES.map(({ label, sure, doubtful }) => ({
  label,
  sure: wordsRegex(...sure),
  doubtful: doubtful ? wordsRegex(...doubtful) : undefined,
}));

/**
 * What a name says besides what someone is: a count, a check of it, what a
 * company, a law or a survey does about it, and an animal's or a ship's own.
 */
const SAYS_SOMETHING_ELSE = wordsRegex(
  'numero de|n de|anzahl|cantidad|quantidade|quantita|aantal|total(?:e|es)?|count',
  '(?:verificad|validad|comprobad|confirmad)[oa]s?|(?:verificat|validat|confermat|controllat)[oa]',
  'verified|geprueft|gepruft|validiert|bestaetigt|bestatigt|ueberprueft|gecontroleerd|geverifieerd|bevestigd',
  'politica de|ley|lei|legge|gesetz|wet',
  'ministerio|secretaria|instituto|empresa|compania|producto|produto|prodotto|produkt|unternehmen|azienda|bedrijf',
  'encuesta|umfrage|sondaggio|pesquisa|enquete|proyecto|projeto|progetto|projekt|project',
  'perro|gato|mascota|animal(?:es|is)?|cachorro|cane|gatto|animale|hund|katze|pferd|tier|hond|kat|dier',
  'buque|barco|navio|schiff|nave|schip|houjin|hojin',
);

/** What stands beside the word in the name of a field that says it of someone, and which part of it. */
const OF_SOMEONE = wordsOf(
  'tiene con posee padece presenta es son hat haben ist sind mit liegt vor ha hanno possiede e tem com possui ' +
    'heeft hebben met is umu',
  'declarada declarado declaradas reconocida reconocido reconhecida reconhecido riconosciuta dichiarata ' +
    'anerkannt gemeldet erkend gemeld',
  'grado grau grad graad porcentaje percentual prozent percentuale percentage tipo art soort nivel',
  'nacimiento nascimento nascita geburt geboorte origen origem origine doble dupla doppia doppelte dubbele',
);

/** Whether every word of a name but those read says whose it is, which one, or that someone has it. */
function saysNothingElse(words: string, read: string): boolean {
  return words
    .replace(read, ' ')
    .split(' ')
    .every((word) => word === '' || saysWhoseOrWhich(word) || OF_SOMEONE.has(word));
}

/**
 * Whether a checkbox says "disabilita", switch it off, and not that someone
 * has a disability: in Italian the two differ by an accent an API name drops,
 * with the letter under it (`Disabilit__c`).
 */
function isAnOrder(words: string, type: string): boolean {
  return type === 'boolean' && /\bdisabilita\b/.test(words) && !HAS_ONE.test(words);
}

/** The types a "PCD" says someone in: a box, a list or a text. */
const SAYS_YES_OR_WHICH =
  /^(?:boolean|picklist|multipicklist|combobox|string|textarea|encryptedstring)$/;

/**
 * Whether "PCD", "pessoa com deficiência", is something measured or planned:
 * the pitch circle diameter of a wheel, a planned completion date.
 */
function isAMeasureOrADate(words: string, type: string): boolean {
  return /\bpcd\b/.test(words) && !SAYS_YES_OR_WHICH.test(type);
}

/** That someone has one, in Italian. */
const HAS_ONE = wordsRegex('ha|hanno|con|presenta|possiede|riconosciuta|dichiarata');

/**
 * What the words of a field say a person is, in one of those languages:
 * undefined for nothing, and for a name that says something else besides.
 *
 * A checkbox is read by its words alone, each of them saying it of someone:
 * unticked by a run, a `Consentimiento_Datos_Salud__c` would say that they
 * refused.
 *
 * @param words - The words of an API name or of a label, without an accent, one space between them.
 * @param type - The field's type.
 */
export function attributeSaidIn(words: string, type: string): AttributeReading | undefined {
  for (const { label, sure, doubtful } of READ) {
    const said = sure.exec(words);
    if (said) {
      if (SAYS_SOMETHING_ELSE.test(words)) return undefined;
      if (type === 'boolean' && !saysNothingElse(words, said[0])) return undefined;
      return { label };
    }
    const maybe = doubtful?.exec(words);
    if (maybe) {
      const isOne =
        saysNothingElse(words, maybe[0]) &&
        !isAnOrder(words, type) &&
        !isAMeasureOrADate(words, type);
      return isOne ? { label, beside: true } : undefined;
    }
  }
  return undefined;
}
