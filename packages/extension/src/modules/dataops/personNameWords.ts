/**
 * Whether a field's API name says it holds the name of a person, whole:
 * a full name (`Full_Name__c`, `Nom_Complet__c`), or a name beside a word that
 * says whose (`Spouse_Name__c`, `Nom_du_client__c`, `Kundenname__c`), in
 * English, French, German, Spanish and Portuguese. Read by the mode
 * `everything` alone (`everythingKindOf`): the detector names first, middle
 * and last names, in both modes (`isPersonNameField`).
 *
 * "Name" says nothing by itself, nor does "nom", "nombre" or "nome": a
 * product, a file, a campaign and an account have one. The words of the API
 * name are read in order, each by what it is, and the name must be the
 * person's: `Customer_Name__c` is, `Customer_Segment_Name__c` is the
 * segment's, `Contact_Name_Changed__c` says something of the name and holds
 * none. A word that names a thing or a company as often as a person —
 * "user", a login; "partner" and "supplier", companies; "parent", a record;
 * "host", "agent", "driver" — gives no name to a person.
 *
 * Pure: names in, a yes or a no out.
 */

import { apiNameWords } from '../../core/precheck/PIIDetector.js';

/** The words of one language, each written as an API name has it: no accent, lower case. */
interface NameLanguage {
  /** Name. */
  name: readonly string[];
  /** Someone. */
  person: readonly string[];
  /** Says the name is a person's whole one, or which of theirs: full, preferred, maiden. */
  full: readonly string[];
  /** Of, of the. */
  link: readonly string[];
  /** Says which person, between or after the others: emergency, primary, legal. */
  which: readonly string[];
  /**
   * The same, where it follows the person alone: "nom contact commercial" is
   * a salesperson's name, "nom commercial" a company's trade name.
   */
  after?: readonly string[];
}

const words = (list: string): readonly string[] => list.trim().split(/\s+/);

const LANGUAGES: readonly NameLanguage[] = [
  {
    name: words('name names'),
    person: words(`
      person people spouse spouses husband husbands wife wives mother mothers father fathers mom dad
      son daughter child children
      sibling brother sister grandmother grandfather guardian guardians caregiver carer relative kin heir
      beneficiary beneficiaries dependent patient patients resident nurse doctor physician dentist
      therapist counselor employee employees colleague coworker supervisor manager worker technician
      assistant representative rep salesperson recruiter contact contacts customer customers client
      clients applicant applicants candidate candidates nominee attendee attendees participant
      participants registrant invitee student students pupil teacher tutor trainer coach instructor
      borrower cosigner guarantor landlord lessee insured policyholder cardholder accountholder
      signatory signer witness victim claimant complainant requester requestor caller subscriber donor
      volunteer passenger traveler traveller recipient member owner author approver lawyer attorney
      ceo cfo cto`),
    full: words('full complete preferred married birth'),
    link: words('of the a for'),
    which: words(
      'emergency primary secondary main legal alternate official first second third local s',
    ),
  },
  {
    name: words('nom noms'),
    person: words(`
      personne conjoint conjointe epoux epouse mari femme mere pere enfant enfants fils fille frere
      soeur tuteur tutrice garant garante beneficiaire patient patiente resident residente medecin
      employe employee salarie salariee collaborateur collaboratrice gestionnaire technicien
      technicienne responsable gerant gerante dirigeant dirigeante directeur directrice president
      presidente conseiller conseillere contact contacts interlocuteur interlocutrice client cliente
      clients candidat candidate demandeur demandeuse participant participante etudiant etudiante
      eleve formateur formatrice emprunteur emprunteuse locataire proprietaire assure assuree
      souscripteur souscriptrice adherent adherente titulaire signataire mandataire temoin heritier
      heritiere destinataire referent referente avocat avocate notaire`),
    full: words('complet complets entier usage patronymique marital maritale'),
    link: words('de du des d la le les l au a'),
    which: words(
      'urgence principal principale secondaire legal legale nouveau nouvelle ancien ancienne ' +
        'premier premiere deuxieme second seconde',
    ),
    after: words(
      'commercial commerciale technique final finale direct directe administratif administrative ' +
        'facturation livraison',
    ),
  },
  {
    name: words('name namen'),
    person: words(`
      person ehepartner ehepartners ehepartnerin ehegatte ehegatten ehemann ehemanns ehefrau mutter
      vater vaters kind kindes kinder sohn sohnes tochter bruder bruders schwester vormund vormunds
      betreuer betreuers betreuerin angehoerige angehoerigen angehoeriger beguenstigte beguenstigten
      beguenstigter patient patienten patientin arzt arztes aerztin mitarbeiter mitarbeiters
      mitarbeiterin leiter leiters leiterin vertreter vertreters vertreterin geschaeftsfuehrer
      geschaeftsfuehrers geschaeftsfuehrerin inhaber inhabers inhaberin eigentuemer eigentuemers
      kontakt kontakts kontakte kontaktperson notfallkontakt notfallkontakts ansprechpartner
      ansprechpartners ansprechpartnerin kunde kunden kundin bewerber bewerbers bewerberin
      antragsteller antragstellers antragstellerin teilnehmer teilnehmers teilnehmerin schueler
      schuelers schuelerin studenten studentin mieter mieters mieterin versicherter versicherten
      versicherungsnehmer versicherungsnehmers kontoinhaber kontoinhabers empfaenger empfaengers`),
    full: words(
      'voll voller vollstaendiger vollstaendige vollstandiger kompletter bevorzugter geburts',
    ),
    link: words('des der dem den die das vom von einer eines'),
    which: words('gesetzlicher gesetzlichen erster ersten zweiter zweiten'),
  },
  {
    name: words('nombre nombres'),
    // Singular where French has the same word: "nombre de clientes" counts them.
    person: words(`
      persona conyuge esposo esposa marido mujer madre padre padres hijo hija hijos hijas hermano
      hermana tutor tutora beneficiario beneficiaria paciente medico medica empleado empleada
      trabajador trabajadora responsable gerente representante contacto contactos cliente solicitante
      candidato candidata participante estudiante alumno alumna profesor profesora asegurado asegurada
      titular propietario propietaria inquilino inquilina firmante testigo heredero heredera
      destinatario destinataria`),
    full: words('completo completos'),
    link: words('de del la el los las'),
    which: words('emergencia principal legal secundario primer primero segundo'),
    after: words('comercial tecnico final directo facturacion entrega'),
  },
  {
    name: words('nome nomes'),
    person: words(`
      pessoa conjuge esposo esposa marido mulher mae pai filho filha filhos filhas irmao irma tutor
      tutora responsavel beneficiario beneficiaria paciente medico medica funcionario funcionaria
      empregado empregada colaborador colaboradora gerente representante contato contacto contatos
      contactos cliente clientes solicitante candidato candidata participante estudante aluno aluna
      professor professora segurado segurada titular proprietario proprietaria inquilino inquilina
      signatario testemunha herdeiro herdeira destinatario destinataria`),
    full: words('completo completos'),
    link: words('de do da dos das'),
    which: words('emergencia principal legal secundario primeiro segundo'),
    after: words('comercial tecnico final direto faturamento entrega'),
  },
];

/**
 * Words that say one thing together, written as one the lists hold. "Name on
 * card" is its holder's; a maiden name in French is "de jeune fille".
 */
const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:account|card|policy|contract) holder\b/g, 'cardholder'],
  [/\bnext of kin\b/g, 'kin'],
  [/\b(?:domestic|life) partner\b/g, 'spouse'],
  [/\bco (?=(?:applicant|borrower|signer|worker)\b)/g, ''],
  [/\b(?:mother|father|brother|sister) in law\b/g, 'relative'],
  [/^name on (?:the )?(?:credit |bank |payment )?card\b/, 'name cardholder'],
  [/\bjeune fille\b/g, 'usage'],
];

/** What may follow a name and still be one: a number, the script or the version it is written in. */
const TRAILING: ReadonlySet<string> = new Set([
  'text',
  'txt',
  'local',
  'kana',
  'kanji',
  'phonetic',
  'old',
  'new',
]);

/** The shortest person's word read inside another: "sonname" is nobody's. */
const SHORTEST_IN_A_WORD = 4;

/** What a word is, one letter for each: a name reads as the shape its words make. */
type Shape = 'N' | 'P' | 'F' | 'L' | 'W' | 'C' | 'D' | 'T' | 'X';

/** "Site contact full name 2": whatever comes before, the person, then the name. */
const PERSON_THEN_NAME = /^[^N]*P[DLWC]*F?N[FDT]*$/;

/** "Name of the emergency contact", "nom complet du client final". */
const NAME_THEN_PERSON = /^N[LFW]*P[LFWCD]*$/;

/** "Full legal name", "nom complet": whose, the object says. */
const FULL_NAME = /^(?:[FW]*F[FW]*N|NL*F[LFW]*)[DT]*$/;

/** One language's words, each with what it is. */
const VOCABULARIES: ReadonlyArray<ReadonlyMap<string, Shape>> = LANGUAGES.map(
  ({ name, person, full, link, which, after = [] }) =>
    new Map<string, Shape>([
      ...after.map((word): [string, Shape] => [word, 'C']),
      ...which.map((word): [string, Shape] => [word, 'W']),
      ...link.map((word): [string, Shape] => [word, 'L']),
      ...full.map((word): [string, Shape] => [word, 'F']),
      ...person.map((word): [string, Shape] => [word, 'P']),
      ...name.map((word): [string, Shape] => [word, 'N']),
    ]),
);

/**
 * What a word is in a language, or both words of one written together:
 * "kundenname", "fullname", "nomclient".
 */
function shapeOf(word: string, vocabulary: ReadonlyMap<string, Shape>): string {
  const whole = vocabulary.get(word);
  if (whole !== undefined) return whole;
  if (/^\d+$/.test(word)) return 'D';
  if (TRAILING.has(word)) return 'T';
  for (const [name, shape] of vocabulary) {
    if (shape !== 'N') continue;
    for (const [beside, order] of [
      [word.endsWith(name) ? word.slice(0, -name.length) : '', 'before'],
      [word.startsWith(name) ? word.slice(name.length) : '', 'after'],
    ] as const) {
      if (beside.length < SHORTEST_IN_A_WORD) continue;
      const said = vocabulary.get(beside);
      if (said === 'P' || said === 'F') return order === 'before' ? `${said}N` : `N${said}`;
    }
  }
  return 'X';
}

/** What the words of an API name say of a name: a person's by a word, whole by another, or neither. */
type NameReading = 'person' | 'full' | undefined;

/** Each API name read once: a run asks for every field of every row. */
const readings = new Map<string, NameReading>();

function readingOf(apiName: string): NameReading {
  if (readings.has(apiName)) return readings.get(apiName);
  let phrase = apiNameWords(apiName).join(' ');
  for (const [pattern, word] of PHRASES) phrase = phrase.replace(pattern, word);
  const read = phrase.split(' ').filter((word) => word !== '');
  let reading: NameReading;
  for (const vocabulary of VOCABULARIES) {
    const shape = read.map((word) => shapeOf(word, vocabulary)).join('');
    if (PERSON_THEN_NAME.test(shape) || NAME_THEN_PERSON.test(shape)) {
      reading = 'person';
      break;
    }
    if (FULL_NAME.test(shape)) reading = 'full';
  }
  readings.set(apiName, reading);
  return reading;
}

/**
 * Objects whose full name is a thing's: a product's, a file's, a place's. A
 * word of the API name of the object, standard or an admin's.
 */
const THINGS: ReadonlySet<string> = new Set(
  words(`
    product products pricebook asset assets item items sku part parts material inventory stock
    campaign campaigns project projects program programme event events course courses class training
    content document documents file files folder attachment template templates report reports
    dashboard location locations site sites place region territory country city building room store
    vehicle vehicles machine equipment device model metadata setting settings config configuration
    mapping log logs server environment field object queue brand category type status company
    companies organization organisation department team produit produits article articles campagne
    projet dossier fichier modele lieu entreprise societe produkt projekt firma artikel standort
    producto proyecto empresa archivo produto projeto arquivo`),
);

/**
 * Whether a field holds a person's name, whole, by the words of its API name.
 * A full name that says no person is not read on an object of things: a
 * product's `Full_Name__c` is the product's.
 *
 * @param objectApiName - The object the field belongs to.
 * @param apiName - The field's API name.
 */
export function namesAWholePerson(objectApiName: string, apiName: string): boolean {
  const reading = readingOf(apiName);
  if (reading !== 'full') return reading === 'person';
  return !apiNameWords(objectApiName).some((word) => THINGS.has(word));
}
