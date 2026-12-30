/**
 * The words that stand beside a phone or a number in the API name of a field
 * and leave it someone's: a word for a number, which one it is, whose it is.
 * In English and French, then in the other languages the product speaks,
 * German, Spanish, Portuguese and Japanese written in Latin letters, and in
 * Italian and Dutch: an org names its fields in its own language, and a
 * `Kunden_Handy__c` is a customer's mobile as a `Client_Mobile__c` is.
 *
 * One list for the texts (`contact-points.ts`) and for the fields of numbers
 * (`personal-numbers.ts`). Each word as an API name has it: no accent, lower
 * case.
 */

/** Lists of words, each written as a sentence is, as one set. */
export function wordsOf(...lists: readonly string[]): ReadonlySet<string> {
  return new Set(lists.flatMap((list) => list.split(' ')));
}

/** A word for a number. */
export const NUMBER_WORD = /^(?:number|num|no|nr|nro|nbr|n|numero|nummer|identifier|bango)$/;

/** Words that say which number it is, where it rings or in what form it is held, and never whose. */
export const WHICH = wordsOf(
  'main principal principale primary secondary secondaire alternate alternative alt other autre ' +
    'preferred default backup new old nouveau ancien previous current first second last ' +
    'home domicile work office bureau business pro professional professionnel personal personnel ' +
    'perso private prive direct landline fixe fixed international intl national local emergency ' +
    'urgence raw clean cleaned formatted normalized full complete complet value valeur digits ' +
    'e de du d l la le of the',
  // Spanish and Portuguese.
  'casa domicilio trabajo oficina particular profesional secundario secundaria alternativo ' +
    'alternativa fijo fija nuevo nueva anterior antiguo otro otra actual completo completa directo ' +
    'directa emergencia emergencias urgencia urgencias del el los las y residencial residencia ' +
    'trabalho escritorio pessoal profissional novo nova antigo outro outra atual fixo fixa direto ' +
    'recado recados do da dos das primeiro segundo',
  // German.
  'privat private geschaeftlich geschaftlich dienstlich beruflich buero buro arbeit zuhause ' +
    'haupt notfall neu neue neues alte altes weitere weiteres erstes zweites zweite festnetz direkt ' +
    'des der dem den das vom von fuer',
  // Italian and Dutch.
  'ufficio lavoro abitazione privato privata aziendale secondario secondaria fisso fissa emergenza ' +
    'emergenze nuovo nuova vecchio altro altra diretto di della dello degli delle dei il ' +
    'thuis werk kantoor zakelijk hoofd nood noodgeval nieuw oud ander tweede vast vaste van het een',
  // Japanese.
  'jitaku kaisha kinmusaki',
);

/** The same, before it alone: after it, `Mobile_Verified__c` says whether it was. */
export const WHICH_BEFORE = wordsOf(
  'registered verified valid validated confirmed callback day evening night jour soir nuit',
);

/** Who a number is someone's by, before it in English and after it in French: one person, and never several. */
export const PEOPLE_WORDS = wordsOf(
  'client customer cust contact patient parent mother father mere pere child enfant son fils daughter ' +
    'fille brother frere sister soeur spouse conjoint conjointe husband mari wife epoux epouse family ' +
    'famille relative proche friend ami partner partenaire guardian tuteur tutor assistant assistante ' +
    'manager mgr director directeur directrice head chief chef responsable gerant supervisor ' +
    'superviseur leader owner proprietaire landlord bailleur tenant locataire occupant resident ' +
    'employee employe emp salarie worker staff colleague collegue hr rh recruiter recruteur agent ' +
    'broker courtier dealer reseller revendeur distributor distributeur supplier fournisseur vendor ' +
    'vendeur salesperson rep representative representant commercial consultant advisor adviser ' +
    'conseiller holder titulaire policyholder beneficiary beneficiaire nominee insured assure claimant ' +
    'applicant candidate candidat student etudiant eleve pupil teacher professeur enseignant trainer ' +
    'formateur coach doctor medecin docteur physician nurse infirmier infirmiere caregiver aidant ' +
    'member membre adherent subscriber abonne user utilisateur visitor visiteur guest invite host ' +
    'passenger passager traveler traveller voyageur person personne individual caller sender ' +
    'expediteur recipient destinataire driver chauffeur conducteur courier livreur technician ' +
    'technicien engineer ingenieur inspector inspecteur buyer acheteur seller prospect lead ' +
    'referrer referral parrain filleul guarantor garant witness temoin signatory signataire signer ' +
    'payer payeur donor donateur volunteer benevole lawyer avocat notary notaire accountant comptable ' +
    'secretary secretaire president ceo cfo coordinator coordinateur requester requestor demandeur ' +
    'author auteur subject debtor debiteur creditor creancier',
  // Spanish and Portuguese.
  'cliente clienta paciente contacto contato padre madre hijo hija conyuge esposo esposa marido mujer ' +
    'hermano hermana familiar amigo amiga tutora jefe jefa directora gerente encargado encargada ' +
    'empleado empleada trabajador trabajadora vendedor vendedora comercial agente proveedor ' +
    'distribuidor representante titular beneficiario beneficiaria asegurado asegurada solicitante ' +
    'candidato candidata alumno alumna estudiante profesor profesora medico medica enfermero enfermera ' +
    'socio socia miembro usuario usuaria visitante huesped persona remitente destinatario destinataria ' +
    'conductor conductora tecnico tecnica comprador propietario propietaria inquilino inquilina avalista ' +
    'testigo firmante pagador abogado abogada notario secretaria coordinador coordinadora autor deudor ' +
    'acreedor pai mae filho filha conjuge mulher irmao irma responsavel chefe diretor diretora ' +
    'funcionario funcionaria colaborador colaboradora trabalhador fornecedor parceiro segurado segurada ' +
    'requerente aluno aluna estudante professor professora enfermeiro enfermeira membro hospede pessoa ' +
    'remetente motorista proprietario proprietaria fiador testemunha signatario advogado advogada devedor ' +
    'credor',
  // German.
  'kunde kunden kundin patienten patientin kontakt kontaktperson ansprechpartner ansprechpartnerin mutter ' +
    'vater eltern kind sohn tochter bruder schwester ehepartner ehemann ehefrau partnerin freund familie ' +
    'vormund betreuer betreuerin mitarbeiter mitarbeiterin vertreter vertreterin verkaeufer lieferant ' +
    'haendler makler inhaber versicherter versicherten antragsteller bewerber schueler lehrer lehrerin ' +
    'arzt aerztin mitglied benutzer besucher gast absender empfaenger fahrer techniker kaeufer eigentuemer ' +
    'vermieter mieter buerge zeuge anwalt notar geschaeftsfuehrer',
  // Italian and Dutch.
  'contatto figlio figlia coniuge marito moglie fratello sorella amico responsabile direttore titolare ' +
    'dipendente venditore fornitore rappresentante assicurato richiedente studente insegnante paziente ' +
    'utente visitatore ospite mittente autista acquirente locatore garante testimone firmatario avvocato ' +
    'notaio segretaria referente klant contactpersoon moeder vader zoon dochter broer zus echtgenoot ' +
    'echtgenote vriend voogd medewerker werknemer verkoper leverancier vertegenwoordiger houder verzekerde ' +
    'aanvrager kandidaat leerling docent gebruiker bezoeker persoon afzender ontvanger bestuurder koper ' +
    'eigenaar huurder verhuurder advocaat',
  // Japanese.
  'kokyaku tantosha tantousha honnin kazoku',
);

/** Whose a number is besides, before it alone, and the countries it is dialled in. */
export const WHOSE = wordsOf(
  'account company entreprise societe support helpdesk reception hotline line ligne fr france us usa uk india',
  'empresa compania soporte recepcion centralita linea sucursal tienda suporte recepcao linha loja',
  'firma firmen unternehmen zentrale leitung empfang filiale azienda ditta assistenza negozio bedrijf receptie lijn winkel',
);

/** Whether a word beside a number says which one it is, or that it is one. */
export function saysWhichOne(word: string): boolean {
  return NUMBER_WORD.test(word) || /^\d+$/.test(word) || WHICH.has(word);
}

/** Whether words beside a number leave it someone's: each says that it is one, which one it is or whose. */
export function saysWhoseOrWhich(word: string): boolean {
  return saysWhichOne(word) || WHICH_BEFORE.has(word) || PEOPLE_WORDS.has(word) || WHOSE.has(word);
}
