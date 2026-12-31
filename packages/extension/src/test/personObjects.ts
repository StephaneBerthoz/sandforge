/**
 * Objects an admin added, each with the fields that say what its records are:
 * people, whose `Name` is then replaced as a person's by a run that anonymizes
 * everything, or anything else, whose `Name` stays. One table every reader of
 * an object is held to.
 */

import type { ReadField } from './everyReader.js';

/** An object of the table: its fields beside its `Name`. */
export interface NamedObject {
  object: string;
  fields: ReadField[];
}

/** `Name__c`, a text of 80; `Name__c:date`, of another type. */
function fieldOf(written: string): ReadField {
  const [name = '', type = 'string'] = written.split(':');
  return { name, type, ...(type === 'string' ? { length: 80 } : {}) };
}

/** The `Name` of a record its user types, as a describe gives it. */
export const NAME: ReadField = { name: 'Name', type: 'string', length: 80 };

/** Written `Object__c: Field__c Field__c:type`, one a line. */
const objectsOf = (lines: string): NamedObject[] =>
  lines
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [object = '', fields = ''] = line.split(': ');
      return { object, fields: fields.split(/\s+/).filter(Boolean).map(fieldOf) };
    });

/** Those whose records are people, in the words of several languages. */
export const PEOPLE_BY_THEIR_FIELDS: readonly NamedObject[] = objectsOf(`
  Patient__c: Birthdate__c:date Blood_Type__c
  Patients__c: Patient_DOB__c:date
  Student__c: First_Name__c Grade_Level__c
  Loan_Applicant__c: Last_Name__c Amount__c:currency
  Volunteer__c: Personal_Email__c:email Team_Name__c
  Tenant__c: Home_Phone__c:phone
  Employee__c: Email__c:email Department__c
  Health_Profile__c: DOB__c
  Child__c: Child_Birth_Date__c:date
  Participant__c: Full_Name__c
  Beneficiary__c: Birthday__c:date
  acme__Donor__c: Birthday__c:date
  Record_42__c: First_Name__c Last_Name__c
  Adherent__c: Prenom__c Nom__c
  Salarie__c: Nom_de_famille__c
  Kursteilnehmer__c: Vorname__c Nachname__c
  Bewerberin__c: Geburtsdatum__c:date
  Paciente__c: Fecha_Nacimiento__c:date
  Jugador__c: Apellido__c Equipo__c
  Aluno__c: Data_Nascimento__c:date
  Dipendente__c: Cognome__c
  Medewerker__c: Voornaam__c Achternaam__c
  Kanja__c: Seinengappi__c:date
  Job_Applicant__c: Last_Name__c Email__c:email
  Study_Participant__c: Birthdate__c:date
  Office_Manager__c: First_Name__c Last_Name__c
  Registrant__c: First_Name__c Last_Name__c
  Job_Seeker__c: First_Name__c Last_Name__c
  Award_Winners__c: Last_Name__c
  Club_Player__c: Birthdate__c:date
  Intern__c: Email__c:email
`);

/** Those whose records are not, whatever they hold of someone. */
export const ANYTHING_ELSE: readonly NamedObject[] = objectsOf(`
  Product__c: Price__c:currency Color__c
  Store__c: Phone__c:phone Email__c:email
  Company__c: Contact_Last_Name__c Phone__c:phone
  Customer__c: Email__c:email Phone__c:phone
  Supplier__c: First_Name__c Last_Name__c
  Invoice__c: First_Name__c Last_Name__c Billing_Date__c:date
  Order_Line__c: Last_Name__c
  Project__c: Owner_First_Name__c Owner_Last_Name__c
  Vehicle__c: Driver_Birthdate__c:date
  Pet__c: Birthdate__c:date Breed__c
  Appointment__c: Birthdate__c:date First_Name__c
  Survey_Response__c: DOB__c Last_Name__c
  Employee_Review__c: First_Name__c Birthdate__c:date
  Household__c: Home_Phone__c:phone Family_Name__c
  Family__c: Mother_First_Name__c
  Client_Mapping__c: First_Name__c
  Integration_Log__c: Last_Name__c
  Head_Office__c: Home_Office_Phone__c:phone
  Record_42__c: Spouse_First_Name__c Emergency_Phone__c:phone
  Patient_File__c: Status__c Opened_On__c:date
  Facture_Client__c: Nom__c Prenom__c
  Rendez_Vous__c: Date_Naissance__c:date
  Rechnung__c: Vorname__c Nachname__c
  Mascota__c: Fecha_Nacimiento__c:date
  Fornitore__c: Cognome__c
  Office__c: First_Name__c Last_Name__c Email__c:email
  Branch__c: First_Name__c Last_Name__c
  Branches__c: First_Name__c Last_Name__c
  Event_Registration__c: First_Name__c Last_Name__c Birthdate__c:date
  Program_Enrollment__c: First_Name__c Last_Name__c
  Job_Application__c: First_Name__c Last_Name__c Email__c:email
  Applications__c: First_Name__c Last_Name__c
  Hospital_Admission__c: Birthdate__c:date
  Vacancies__c: Last_Name__c
  Job__c: First_Name__c Last_Name__c
  Position__c: First_Name__c Last_Name__c
  Offer__c: First_Name__c Last_Name__c
  Award_Nomination__c: First_Name__c Last_Name__c
  Legal_Matter__c: First_Name__c Last_Name__c
  Lawsuit__c: First_Name__c Last_Name__c
  Clinical_Trial__c: First_Name__c Last_Name__c
  Study__c: First_Name__c Last_Name__c
  Membership__c: First_Name__c Last_Name__c Birthdate__c:date
  Referral__c: First_Name__c Last_Name__c
  Candidature__c: Nom__c Prenom__c
  Demande__c: Nom__c Prenom__c
  Inscription_Eleve__c: Nom__c Prenom__c
  Inscripcion_Alumno__c: Apellido__c Fecha_Nacimiento__c:date
  Solicitud__c: Apellido__c
  Expediente__c: Apellido__c
  Inscricao__c: Sobrenome__c
  Iscrizione_Studente__c: Cognome__c
  Domanda__c: Cognome__c
  Antrag__c: Vorname__c Nachname__c
  Akte__c: Vorname__c Nachname__c
  Vorgang__c: Vorname__c Nachname__c
  Kursanmeldung__c: Vorname__c Nachname__c
  Patientenakte__c: Vorname__c Nachname__c
  Inschrijving__c: Voornaam__c Achternaam__c
`);
