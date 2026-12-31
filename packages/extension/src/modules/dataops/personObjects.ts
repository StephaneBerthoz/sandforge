/**
 * Whether an object an admin added is a person's: its own fields hold their
 * first or last name, their birthdate, or a private email or phone. The `Name`
 * of its records is then the person's own, "Marie Durand", which the mode
 * `everything` replaces as one (`everythingKindOf`). It was read as any text
 * of one line, so a name that no contact and no other field of the run held
 * stayed as the source held it.
 *
 * What the fields say is held against what the object is called. A `Name` is
 * as often a number or a title someone finds the record by: an invoice keeps
 * its own though it has a first and a last name on it, and so do a visit, an
 * application, an office, a household, a supplier, a product and a dog with a
 * birthdate, each known by a word of what it is called. What they hold
 * is read all the same as a text is, for the names the record's other fields
 * hold. And a field that says whose it is says nothing of the record, unless
 * the object is called so: a project has an `Owner_First_Name__c`, and
 * `Patient_DOB__c` is the birthdate of a `Patient__c`.
 *
 * A name typed as the record's number is, "P-00042", is taken with the others
 * of its object: nothing but its values tells it. One the org numbers itself
 * is written by nobody, and stays (`autoNumber`).
 *
 * Pure: names and types in, a yes or a no out.
 */

import { contactPointOf, PEOPLE_WORDS, wordsOf } from '@sandforge/shared';

import { halvesOfNamesIn } from '../../core/precheck/fieldsReadTogether.js';
import { apiNameWords, isPersonNameField } from '../../core/precheck/PIIDetector.js';
import { isBirthdate } from './birthdateWords.js';
import { isOfThingsOrOfAProgram, namesAWholePerson, saysAPerson } from './personNameWords.js';

/** What is read of a field: its name, and what a describe says of it where one is at hand. */
export interface PersonObjectField {
  name: string;
  /** Left out, the name alone says what the field holds. */
  type?: string | undefined;
  createable?: boolean;
  updateable?: boolean;
  calculated?: boolean;
}

/** An object an admin added, of a package or not. */
const CUSTOM_OBJECT = /__c$/i;

/**
 * What an object is called whose records a number, a title or a place names:
 * by one of these words, unless the last one says a person, `Order_Contact__c`.
 */
const NAMED_OTHERWISE = wordsOf(
  // What is billed, sold, paid or signed.
  'invoice bill billing receipt order quote quotation proposal estimate payment transaction refund ' +
    'transfer contract agreement deal opportunity sale sales purchase expense budget fund salary ' +
    'payroll payslip loan mortgage lease rental policy subscription warranty donation gift grant ' +
    'pledge sponsorship voucher coupon discount price',
  // What happens, on a day.
  'case ticket incident complaint claim issue bug visit encounter appointment booking reservation ' +
    'meeting session interview call conversation interaction trip travel tour shift schedule absence ' +
    'leave vacation timesheet attendance consultation procedure operation surgery delivery shipment ' +
    'task todo activity step milestone phase stage history',
  // What is written, sent or answered.
  'note comment message email mail letter notification alert reminder survey questionnaire question ' +
    'response answer feedback review evaluation assessment rating score test exam result grade sample ' +
    'specimen form submission request diagnosis prescription treatment allergy immunization ' +
    'vaccination symptom certificate certification diploma passport permit card badge ticket chart ' +
    'consent preference',
  // What ties two records, or gathers several.
  'relationship relation link junction association assignment allocation role group club community ' +
    'network household household family team committee list segment entry line detail summary',
  // Where someone lives, or is reached.
  'address phone property house home apartment flat unit bed ward parcel portal page channel account',
  // A company, or a place of business.
  'supplier vendor partner dealer distributor reseller broker agency bank hospital clinic pharmacy ' +
    'laboratory lab school university college academy shop restaurant hotel practice foundation charity ' +
    'institution employer business',
  // What someone asks for, is taken in, holds or is given.
  'registration enrollment enrolment application admission candidacy nomination award scholarship ' +
    'membership referral placement internship apprenticeship participation screening position vacancy ' +
    'job offer opening',
  // Where work is done, or a matter is heard.
  'branch office matter lawsuit litigation dispute appeal petition hearing settlement proceeding trial ' +
    'study investigation inspection audit accident seminar conference webinar workshop wedding',
  // What is born, and nobody.
  'pet animal dog cat horse cattle cow livestock litter breed puppy',
  // French.
  'facture commande devis paiement virement contrat accord vente achat depense pret bail abonnement ' +
    'don ticket reclamation sinistre visite rendez rdv reunion entretien appel echange voyage conge ' +
    'absence presence livraison tache etape historique commentaire courrier lettre relance enquete ' +
    'questionnaire reponse avis evaluation examen resultat echantillon formulaire diagnostic ordonnance ' +
    'traitement allergie certificat diplome passeport permis carte lien foyer famille groupe equipe ' +
    'liste ligne adresse telephone logement maison appartement lit compte fournisseur partenaire ' +
    'revendeur distributeur courtier agence banque hopital clinique ecole universite magasin hotel ' +
    'association fondation employeur animal chien chat cheval ' +
    'inscription candidature admission adhesion participation demande dossier offre poste emploi vacance ' +
    'nomination prix recompense bourse stage sejour affaire litige proces procedure essai etude bureau ' +
    'succursale filiale parrainage recommandation accident',
  // German.
  'rechnung auftrag bestellung angebot zahlung vertrag verkauf kauf darlehen miete spende fall ' +
    'beschwerde schaden besuch termin sitzung gespraech anruf reise urlaub lieferung aufgabe schritt ' +
    'notiz kommentar nachricht brief umfrage antwort bewertung pruefung ergebnis probe formular diagnose ' +
    'rezept behandlung zertifikat zeugnis ausweis karte beziehung haushalt familie gruppe liste zeile ' +
    'adresse wohnung haus konto lieferant haendler partner bank krankenhaus klinik schule universitaet ' +
    'geschaeft verein stiftung arbeitgeber tier hund katze pferd ' +
    'anmeldung registrierung einschreibung bewerbung aufnahme zulassung antrag akte vorgang teilnahme ' +
    'mitgliedschaft stelle position arbeitsplatz vakanz nominierung auszeichnung preis empfehlung ' +
    'ueberweisung praktikum angelegenheit klage prozess verfahren studie versuch filiale niederlassung ' +
    'zweigstelle buero unfall',
  // Spanish and Portuguese.
  'factura pedido presupuesto pago transferencia contrato acuerdo venta compra gasto prestamo alquiler ' +
    'suscripcion donacion caso reclamacion incidencia visita cita reunion entrevista llamada viaje ' +
    'ausencia entrega tarea etapa historial nota comentario mensaje carta encuesta respuesta evaluacion ' +
    'examen resultado muestra formulario diagnostico receta tratamiento certificado diploma pasaporte ' +
    'tarjeta relacion hogar familia grupo lista linea direccion vivienda casa cuenta proveedor ' +
    'distribuidor agencia banco clinica escuela universidad tienda asociacion fundacion mascota perro ' +
    'gato caballo curso fatura orcamento pagamento acordo despesa emprestimo aluguel assinatura doacao ' +
    'reclamacao consulta agendamento reuniao ligacao viagem tarefa historico mensagem pesquisa resposta ' +
    'avaliacao exame amostra tratamento cartao familia linha endereco conta fornecedor parceiro escola ' +
    'universidade loja associacao fundacao animal cachorro cavalo ' +
    'registro inscripcion matricula solicitud admision candidatura expediente participacion membresia ' +
    'afiliacion derivacion remision puesto vacante empleo oferta nominacion premio beca asunto demanda ' +
    'juicio litigio proceso ensayo estudio sucursal oficina accidente ' +
    'inscricao solicitacao requerimento admissao participacao afiliacao encaminhamento indicacao vaga ' +
    'cargo emprego assunto acao processo ensaio estudo filial escritorio acidente',
  // Italian and Dutch.
  'fattura ordine preventivo pagamento bonifico contratto accordo vendita acquisto spesa prestito affitto ' +
    'abbonamento donazione reclamo appuntamento riunione colloquio chiamata viaggio assenza consegna ' +
    'attivita fase storico messaggio lettera sondaggio risposta valutazione esame risultato campione ' +
    'modulo ricetta trattamento certificato passaporto tessera relazione nucleo famiglia gruppo elenco ' +
    'riga indirizzo casa conto fornitore rivenditore agenzia banca ospedale scuola universita negozio ' +
    'associazione fondazione animale cane gatto cavallo ' +
    'registrazione iscrizione domanda richiesta candidatura ammissione adesione partecipazione pratica ' +
    'fascicolo segnalazione posto posizione impiego offerta nomina premio causa processo studio ' +
    'sperimentazione filiale ufficio sede infortunio ' +
    'factuur bestelling offerte betaling overeenkomst verkoop aankoop lening huur abonnement gift klacht ' +
    'bezoek afspraak vergadering gesprek reis verlof levering taak stap notitie opmerking bericht enquete ' +
    'antwoord beoordeling examen resultaat monster formulier recept behandeling certificaat paspoort kaart ' +
    'relatie huishouden gezin groep lijst regel adres woning huis rekening leverancier bank ziekenhuis ' +
    'school winkel vereniging stichting dier hond kat paard ' +
    'registratie inschrijving aanmelding sollicitatie aanvraag opname toelating deelname lidmaatschap ' +
    'verwijzing dossier zaak functie vacature baan aanbod nominatie prijs rechtszaak proef studie ' +
    'onderzoek filiaal kantoor vestiging ongeval',
);

/** The same at the end of a word German and Dutch write in one: `Kursanmeldung__c`, `Patientenakte__c`. */
const COMPOUND_NAMED_OTHERWISE =
  /(?:anmeldung|registrierung|bewerbung|antrag|akte|vorgang|verfahren|mitgliedschaft|angebot|vertrag|rechnung|bestellung|auftrag|termin|studie|inschrijving|aanmelding|aanvraag|dossier|factuur|afspraak|vacature|lidmaatschap)$/;

/** Whether an object called so has another `Name` than a person's, one record or several: `Applications__c`. */
const isNamedOtherwise = (word: string): boolean =>
  COMPOUND_NAMED_OTHERWISE.test(word) ||
  [word, word.replace(/s$/, ''), word.replace(/es$/, ''), word.replace(/ies$/, 'y')].some((each) =>
    NAMED_OTHERWISE.has(each),
  );

/**
 * The first word of an object called as French, Spanish, Portuguese and
 * Italian do, whose last one says a person: a client's invoice, a patient's
 * file.
 */
const OF_SOMEONE = wordsOf(
  'facture commande devis paiement contrat visite dossier document compte demande ' +
    'rendez rdv ordonnance adresse reclamation famille carte liste groupe type role ' +
    'factura pedido presupuesto pago contrato visita expediente cita cuenta solicitud direccion ' +
    'tarjeta lista grupo tipo familia fatura orcamento pagamento consulta conta solicitacao endereco ' +
    'cartao fattura ordine preventivo contratto pratica appuntamento conto richiesta indirizzo ' +
    'tessera elenco gruppo famiglia ficha ' +
    'inscription candidature adhesion participation offre poste etude essai affaire sejour ' +
    'registro inscripcion matricula admision candidatura participacion oferta puesto estudio ensayo ' +
    'asunto demanda oficina beca inscricao admissao requerimento participacao vaga estudo processo ' +
    'iscrizione domanda ammissione partecipazione adesione offerta posizione causa ufficio fascicolo',
);

/** The words for a person that say a company, several people, or what is asked for one, as often. */
const NOT_ONE_PERSON = wordsOf(
  'supplier fournisseur vendor dealer reseller revendeur distributor distributeur broker courtier ' +
    'partner partners partenaire family famille proveedor distribuidor fornecedor parceiro lieferant ' +
    'haendler makler familie fornitore leverancier kazoku users staff hr rh referral',
);

/** Those that are never a company: a plain email or phone of theirs is their own. */
const NEVER_A_COMPANY = wordsOf(
  'person people patient patients student students pupil pupils employee employees nurse nurses doctor ' +
    'physician dentist therapist teacher teachers tutor trainer coach instructor volunteer volunteers ' +
    'applicant applicants candidate candidates attendee attendees passenger passengers traveler ' +
    'traveller child children spouse guardian caregiver worker workers technician resident residents ' +
    'athlete player players intern interns trainee trainees apprentice apprentices mentor mentee ' +
    'seeker seekers winner winners officer officers judge judges juror jurors speaker speakers ' +
    'researcher investigator',
  'personne patiente etudiant etudiante eleve employe salarie collaborateur collaboratrice medecin ' +
    'infirmier infirmiere formateur formatrice enseignant enseignante benevole candidat candidate ' +
    'stagiaire passager enfant conjoint conjointe technicien technicienne joueur',
  'patientin schueler schuelerin studentin mitarbeiter mitarbeiterin arzt aerztin lehrer lehrerin ' +
    'bewerber bewerberin teilnehmer teilnehmerin praktikant praktikantin ehrenamtlicher',
  'persona paciente estudiante alumno alumna empleado empleada trabajador trabajadora medico medica ' +
    'profesor profesora candidato candidata voluntario voluntaria participante jugador pessoa estudante ' +
    'aluno aluna funcionario funcionaria colaborador colaboradora empregado empregada professor professora',
  'paziente studente studentessa alunno alunna dipendente impiegato impiegata insegnante volontario ' +
    'volontaria persoon leerling werknemer medewerker arts docent kandidaat vrijwilliger deelnemer',
  'kanja shain jugyoin gakusei seito',
);

/** Words that say an email or a phone is someone's own, away from their work. */
const PRIVATE = wordsOf(
  'personal private home perso personnel personnelle prive privee domicile maison privat zuhause ' +
    'particular pessoal residencial domicilio casa personale privato privata abitazione thuis jitaku kojin',
);

/** A home that is a company's: a head office, a nursing home, the page a site opens on. */
const NOBODYS_HOME =
  /\b(?:casa matriz|maison mere|home (?:office|branch|page|care)|(?:care|nursing) home)\b/;

/** The person a record is, whoever they are, said by a field of it: nobody else. */
const THEMSELVES = wordsOf('person personne persona pessoa persoon individual honnin');

/** A last name in the words that say a family. */
const FAMILY_NAME = /\b(?:family name|nom de famille|nome (?:de|da|do|di) (?:familia|famiglia))\b/;

/** A word without the letter of its plural, to read `Patients__c` as `Patient_DOB__c` says it. */
const one = (word: string): string => (word.length > 4 ? word.replace(/[sn]$/, '') : word);

const isAPerson = (word: string): boolean =>
  !NOT_ONE_PERSON.has(word) &&
  (PEOPLE_WORDS.has(word) || NEVER_A_COMPANY.has(word) || saysAPerson(word));

/** What an object is called: a person, nothing that says otherwise, or something its `Name` is of. */
type Called = 'person' | 'neither' | 'other';

function calledOf(objectApiName: string, words: readonly string[]): Called {
  const [first = ''] = words;
  const last = words.at(-1) ?? '';
  if (isAPerson(last) && !(words.length > 1 && OF_SOMEONE.has(first))) return 'person';
  if (words.some((word) => isNamedOtherwise(word) || NOT_ONE_PERSON.has(word))) return 'other';
  return isOfThingsOrOfAProgram(objectApiName) ? 'other' : 'neither';
}

/** What each object asked about is called: the lookups of a run name the same few. */
const names = new Map<string, Called>();

function calledByItsName(objectApiName: string): Called {
  if (!CUSTOM_OBJECT.test(objectApiName)) return 'other';
  let called = names.get(objectApiName);
  if (called === undefined) {
    called = calledOf(objectApiName, apiNameWords(objectApiName));
    names.set(objectApiName, called);
  }
  return called;
}

/**
 * Whether the records of an object an admin added may be people, by what it is
 * called alone: no visit and no invoice is. Its fields say the rest
 * ({@link isPersonObject}).
 */
export const mayBePeople = (objectApiName: string): boolean =>
  calledByItsName(objectApiName) !== 'other';

/** Whether an object an admin added is called as a person is, `Patient__c`. */
export const isCalledAPerson = (objectApiName: string): boolean =>
  calledByItsName(objectApiName) === 'person';

/** Whether people write a field: what the org computes, a contact's birthdate shown beside it, is not the record's own. */
const isItsOwn = ({ calculated, createable, updateable }: PersonObjectField): boolean =>
  calculated !== true && (createable !== false || updateable !== false);

const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);
const isText = ({ type = 'string' }: PersonObjectField): boolean =>
  TEXT_TYPES.has(type.toLowerCase());

/** What tells, of the fields of an object, whether each is of the person a record is. */
function readerOf(objectApiName: string): (name: string) => boolean {
  const called = new Set(apiNameWords(objectApiName).map(one));
  return (name) =>
    apiNameWords(name)
      .join(' ')
      .replace(FAMILY_NAME, 'surname')
      .split(' ')
      .every(
        (word) =>
          (!PEOPLE_WORDS.has(word) && !saysAPerson(word)) ||
          THEMSELVES.has(word) ||
          called.has(one(word)),
      );
}

/** Whether a field holds the birthdate of a person, whatever its type where none is said. */
const holdsABirthdate = ({ name, type }: PersonObjectField): boolean =>
  type === undefined
    ? isBirthdate(name, 'date') || isBirthdate(name, 'string')
    : isBirthdate(name, type.toLowerCase());

/** The objects read, each once for the fields it was read with: a row at a time asks for the same. */
const readings = new Map<string, boolean>();

/**
 * Whether the records of an object are people, by its own fields and what it
 * is called: see the module's comment. A platform's object is none: a contact
 * and a lead have their name in parts, and the others are told by name.
 *
 * @param objectApiName - The object.
 * @param fields - Its fields, or those a run anonymizes of it.
 */
export function isPersonObject(
  objectApiName: string,
  fields: readonly PersonObjectField[],
): boolean {
  if (!CUSTOM_OBJECT.test(objectApiName)) return false;
  const own = fields.filter((field) => field.name !== 'Name' && isItsOwn(field));
  const key = [objectApiName, ...own.map(({ name, type }) => `${name}:${type ?? ''}`)].join('\n');
  let reading = readings.get(key);
  if (reading === undefined) {
    reading = readTogether(objectApiName, own);
    readings.set(key, reading);
  }
  return reading;
}

function readTogether(objectApiName: string, own: readonly PersonObjectField[]): boolean {
  const words = apiNameWords(objectApiName);
  const called = calledOf(objectApiName, words);
  if (called === 'other') return false;
  if (namesOfThePerson(objectApiName, own).length > 0) return true;
  // A chapter and a branch have a full name too: a person's is read where the object says one.
  if (called === 'person' && wholeNamesOfThePerson(objectApiName, own).length > 0) return true;
  const isTheirs = readerOf(objectApiName);
  const theirs = own.filter(({ name }) => isTheirs(name));
  if (theirs.some(holdsABirthdate)) return true;
  const isNeverACompany =
    called === 'person' && NEVER_A_COMPANY.has(words.at(-1) ?? '') && !words.includes('company');
  return theirs.some(({ name, type = 'string' }) => {
    if (contactPointOf(name, type) === undefined) return false;
    const said = apiNameWords(name);
    return (
      isNeverACompany ||
      (said.some((word) => PRIVATE.has(word)) && !NOBODYS_HOME.test(said.join(' ')))
    );
  });
}

/**
 * The fields of an object that hold a first, a middle or a last name of the
 * person its record is: none that says whose, `Spouse_First_Name__c`.
 */
export function namesOfThePerson(
  objectApiName: string,
  fields: readonly PersonObjectField[],
): string[] {
  const isTheirs = readerOf(objectApiName);
  const texts = fields.filter(isText).map(({ name }) => name);
  const halves = halvesOfNamesIn(texts);
  return texts.filter((name) => (isPersonNameField(name) || halves.has(name)) && isTheirs(name));
}

/** The fields that hold the whole name of the person its record is, `Full_Name__c`, their `Name` aside. */
export function wholeNamesOfThePerson(
  objectApiName: string,
  fields: readonly PersonObjectField[],
): string[] {
  const isTheirs = readerOf(objectApiName);
  return fields
    .filter(isText)
    .map(({ name }) => name)
    .filter((name) => namesAWholePerson(objectApiName, name) && isTheirs(name));
}

/**
 * Of a run that anonymizes everything, the line that names the objects whose
 * `Name` it replaces as a person's, or nothing when there is none: what the
 * object is called says nothing of it, and a number someone types there goes
 * with the names.
 */
export function peopleByTheirFieldsLine(objects: readonly string[]): string[] {
  if (objects.length === 0) return [];
  const one = objects.length === 1;
  return [
    `replaced as ${one ? "a person's name" : "people's names"}: ` +
      `${objects.map((object) => `${object}.Name`).join(', ')}, since ` +
      `${one ? 'the object has' : 'each object has'} a first or last name, a birthdate or a ` +
      'personal email or phone, so its records are treated as people; a number typed there is ' +
      'replaced too',
  ];
}
