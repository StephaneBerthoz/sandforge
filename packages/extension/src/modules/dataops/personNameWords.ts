/**
 * Whether a field's API name says it holds the name of a person, whole:
 * a full name (`Full_Name__c`, `Nom_Complet__c`), or a name beside a word that
 * says whose (`Spouse_Name__c`, `Nom_du_client__c`, `Kundenname__c`), in
 * English, French, German, Spanish, Portuguese, Italian and Dutch. Read by the mode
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
      technicienne responsable representant representante gerant gerante dirigeant dirigeante directeur directrice president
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
  {
    name: words('nome nomi nominativo'),
    // Singular where Portuguese has the same word, as Spanish and French above.
    person: words(`
      persona coniuge marito moglie madre padre figlio figlia figli fratello sorella tutore tutrice
      beneficiario beneficiaria paziente medico infermiere dipendente impiegato impiegata collaboratore
      collaboratrice responsabile direttore direttrice gestore rappresentante contatto contatti referente
      cliente richiedente candidato candidata partecipante studente studentessa alunno alunna insegnante
      assicurato assicurata titolare proprietario proprietaria inquilino inquilina firmatario testimone
      erede destinatario destinataria mittente`),
    full: words('completo completa intero'),
    link: words('di del della dello dei degli delle da d'),
    which: words('emergenza principale legale secondario primo secondo'),
    after: words('commerciale tecnico finale diretto fatturazione consegna'),
  },
  {
    name: words('naam namen'),
    person: words(`
      persoon partner echtgenoot echtgenote man vrouw moeder vader kind kinderen zoon dochter broer zus
      voogd begunstigde patient arts dokter verpleegkundige medewerker werknemer collega leidinggevende
      directeur vertegenwoordiger contact contactpersoon klant klanten kandidaat aanvrager deelnemer
      student leerling docent verzekerde rekeninghouder kaarthouder eigenaar huurder verhuurder
      ondertekenaar getuige erfgenaam ontvanger afzender`),
    full: words('volledige volledig'),
    link: words('van de het der een'),
    which: words('nood wettelijke wettelijk eerste tweede hoofd'),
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

/**
 * People who are as often a part of a program: an OAuth client, the subscriber
 * of an event, the worker of a batch, the child object of a mapping.
 */
const PROGRAM_PARTS: ReadonlySet<string> = new Set(
  words('client clients subscriber worker assistant caller child children dependent'),
);

/** The name of one, on any object: "OAuth client", "event subscriber", "virtual assistant". */
const PART_OF_A_PROGRAM =
  /\b(?:(?:api|o ?auth|https?|rest|soap|sso|saml|webhook) (?:client|caller|subscriber)|(?:event|topic|queue) subscriber|(?:batch|queue|background) worker|(?:virtual|ai) assistant|package manager)\b/;

/**
 * What the words of an API name say of a name: a person's by a word, by a word
 * a program has too, whole by another, or neither.
 */
type NameReading = 'person' | 'part' | 'full' | undefined;

/** Each API name read once: a run asks for every field of every row. */
const readings = new Map<string, NameReading>();

function readingOf(apiName: string): NameReading {
  if (readings.has(apiName)) return readings.get(apiName);
  let phrase = apiNameWords(apiName).join(' ');
  for (const [pattern, word] of PHRASES) phrase = phrase.replace(pattern, word);
  const read = phrase.split(' ').filter((word) => word !== '');
  let reading: NameReading;
  for (const vocabulary of PART_OF_A_PROGRAM.test(phrase) ? [] : VOCABULARIES) {
    const shape = read.map((word) => shapeOf(word, vocabulary)).join('');
    if (PERSON_THEN_NAME.test(shape) || NAME_THEN_PERSON.test(shape)) {
      const people = read.filter((word) => vocabulary.get(word) === 'P');
      const parts = people.length > 0 && people.every((word) => PROGRAM_PARTS.has(word));
      reading = parts ? 'part' : 'person';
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
    producto proyecto empresa archivo produto projeto arquivo
    license licence licenses licences lizenz licencia licenca plan plans service services prestation
    prestations dienstleistung leistung servicio servicos servico medication medications medicine drug
    drugs vaccine medicament medicaments medikament medicamento skill skills competence competences
    kompetenz habilidad habilidade feature features fonctionnalite repository repositories repo depot
    package packages paquet paket flow definition component module integration api currency currencies
    devise waehrung moneda moeda species espece especie language langue sprache idioma`),
);

/**
 * What an object holds one record of for each person, whatever the thing it is
 * about: the last word of its API name in English, "Service Request", the
 * first in French, Spanish and Portuguese, "Demande Prestation".
 */
const SOMEONE_LAST: ReadonlySet<string> = new Set([
  ...(LANGUAGES[0]?.person ?? []),
  ...words(`
    member members user users holder provider resource registration registrations enrollment
    enrollments enrolment inscription application applications admission membership request requests
    referral appointment appointments booking bookings reservation reservations`),
]);
const SOMEONE_FIRST: ReadonlySet<string> = new Set(
  words(`
    care membre adherent beneficiaire demandeur demande demandes inscription inscriptions adhesion
    reservation solicitud solicitudes inscripcion reserva solicitacao inscricao`),
);

/** An object a program writes or reads: what it holds under "client" is a program's as often. */
const OF_A_PROGRAM =
  /\b(?:integration|mapping|settings?|config|configuration|metadata|webhook|api|event bus|prompt|deployment)\b|^logs?\b|\b(?:error|event|sync|import|export|batch|job|debug|system|apex|callout|message|audit) logs?\b/;

/** What an object is, by the words of its API name. */
interface ObjectReading {
  /** Its records are things, each with a full name of its own. */
  things: boolean;
  /** A program writes or reads it, and it names nobody itself: never "Client Mapping". */
  program: boolean;
}

/** Each object read once, as its fields are. */
const objects = new Map<string, ObjectReading>();

function objectReadingOf(objectApiName: string): ObjectReading {
  const known = objects.get(objectApiName);
  if (known !== undefined) return known;
  const read = apiNameWords(objectApiName);
  const someone = SOMEONE_LAST.has(read.at(-1) ?? '') || SOMEONE_FIRST.has(read[0] ?? '');
  const reading: ObjectReading = {
    things: !someone && read.some((word) => THINGS.has(word)),
    program:
      OF_A_PROGRAM.test(read.join(' ')) &&
      !VOCABULARIES.some((vocabulary) => read.some((word) => vocabulary.get(word) === 'P')),
  };
  objects.set(objectApiName, reading);
  return reading;
}

/**
 * Whether a field holds a person's name, whole, by the words of its API name.
 * A full name that says no person is not read on an object of things: a
 * product's `Full_Name__c` is the product's. Nor is a client's, a
 * subscriber's or a worker's on an object of programs: an integration log's
 * `Client_Name__c` is the program that called.
 *
 * @param objectApiName - The object the field belongs to.
 * @param apiName - The field's API name.
 */
export function namesAWholePerson(objectApiName: string, apiName: string): boolean {
  const reading = readingOf(apiName);
  if (reading === 'full') return !objectReadingOf(objectApiName).things;
  if (reading === 'part') return !objectReadingOf(objectApiName).program;
  return reading === 'person';
}

/** Whether a word is someone's in one of these languages, "patient", "Kundin", "empleado". */
export function saysAPerson(word: string): boolean {
  return VOCABULARIES.some((vocabulary) => vocabulary.get(word) === 'P');
}

/**
 * Whether an object's records are things, or what a program writes or reads,
 * by the words of its API name: a product, a vehicle, an integration's log.
 */
export function isOfThingsOrOfAProgram(objectApiName: string): boolean {
  const { things, program } = objectReadingOf(objectApiName);
  return things || program;
}
