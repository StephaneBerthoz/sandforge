import { describe, expect, it } from 'vitest';

import { namePartOf } from './namedPersonFields.js';

const partsOf = (fields: string, objectApiName = 'Contact') =>
  Object.fromEntries(
    fields
      .trim()
      .split(/\s+/)
      .map((field) => [field, namePartOf(objectApiName, field, 'string')]),
  );

const all = (fields: string, part: string | undefined) =>
  Object.fromEntries(
    fields
      .trim()
      .split(/\s+/)
      .map((field) => [field, part]),
  );

describe('namePartOf', () => {
  it('reads a first name, whichever or whoever it is of', () => {
    const fields = `Prenom__c Vorname__c First_Name__c Kunde_Vorname__c Preferred_First_Name__c
      Spouse_First_Name__c Prenom__pc crm__Prenom__c Given_Name__c`;
    expect(partsOf(fields)).toEqual(all(fields, 'first'));
  });

  it('reads which first name it is after the word as before it, by the words a text is read by', () => {
    const fields = `Prenom_usage__c Prenoms_usuels__c Usage_Prenom__c Prenom_d_usage__c
      First_Name_Preferred__c First_Name_Legal__c`;
    expect(partsOf(fields)).toEqual(all(fields, 'first'));
    // What a first name is used for is none.
    const none = 'Prenom_Usage_Count__c First_Name_Usage_Source__c';
    expect(partsOf(none)).toEqual(all(none, undefined));
  });

  it('reads a first name whatever says whose it is, before a whole name or a last one', () => {
    const fields = `Emergency_Contact_First_Name__c Guardian_Given_Name__c Patient_Prenom__c
      Ehepartner_Vorname__c Key_Contact_First_Name__c Initial_Contact_First_Name__c
      Emergency_Contact_First_Name_2__c Prenom_du_conjoint__c First_Name_of_Spouse__c
      Vorname_des_Kindes__c`;
    expect(partsOf(fields)).toEqual(all(fields, 'first'));
  });

  it('reads a middle name, the platform’s and an admin’s', () => {
    const fields = `MiddleName Middle_Name__c Spouse_Middle_Name__c Middlename__c Middle_Name__pc
      Second_Prenom__c Deuxieme_Prenom__c SecondPrenom__c Zweiter_Vorname__c`;
    expect(partsOf(fields)).toEqual(all(fields, 'middle'));
  });

  it('reads the first and the last name in one field as a whole one', () => {
    const fields = `Nom_Prenom__c Prenom_Nom__c Nom_et_Prenom__c FirstName_LastName__c
      Last_Name_First_Name__c Nachname_Vorname__c VornameName__c Nombre_y_Apellidos__c
      First_and_Last_Name__c`;
    expect(partsOf(fields)).toEqual(all(fields, 'whole'));
  });

  it('reads none in a code, a key, an id, an initial or a sound made of a name', () => {
    const fields = `First_Name_Code__c FirstName_Key__c Last_Name_Initial__c LastNameSoundex__c
      Middle_Name_Initial__c Last_Name_Id__c Guardian_Name_Code__c First_Last_Name_Initials__c
      Code_Nom_de_famille__c Initiale_Prenom__c Initiales_du_prenom__c Cle_Prenom__c
      First_Name_Key_2__c`;
    expect(partsOf(fields)).toEqual(all(fields, undefined));
  });

  it('reads none where a word it does not know follows a part of a name', () => {
    const fields = `Prenom_Patronyme__c FirstName_LN__c First_Name_Changed_By__c
      Last_Name_Source__c Middle_Name_Checked_By__c Surname_Prefix__c`;
    expect(partsOf(fields)).toEqual(all(fields, undefined));
  });

  it('reads a last name, and "Nom" alone, which only a rule of another reading names', () => {
    const fields = `Last_Name__c Nom_de_famille__c Nom_de_naissance__c Nachname__c Maiden_Name__c
      Customer_Surname__c Apellidos__c Nom__c crm__Nom__c Last_Name_2__c LastNameLocal
      Nom_de_famille_du_conjoint__c Emergency_Contact_Last_Name__c Kundennachname__c`;
    expect(partsOf(fields)).toEqual(all(fields, 'last'));
  });

  it('reads a whole name, on an object whose records are not things', () => {
    const fields = 'SuppliedName AssistantName Guardian_Name__c Nom_Complet__c Nom_du_client__c';
    expect(partsOf(fields, 'Case')).toEqual(all(fields, 'whole'));
    expect(namePartOf('Contact', 'Full_Name__c', 'string')).toBe('whole');
    expect(namePartOf('Quote', 'QuoteToName', 'string')).toBe('whole');
    expect(namePartOf('Product2', 'Full_Name__c', 'string')).toBeUndefined();
  });

  it('reads the names of Spanish, Portuguese, German, Italian and Dutch forms', () => {
    const first = `Primer_Nombre__c Nombre_de_Pila__c Primeiro_Nome__c Vorname_des_Kunden__c
      Roepnaam__c Voornaam_Contact__c`;
    const middle = 'Segundo_Nombre__c Segundo_Nome__c Nome_do_Meio__c';
    const last = `Apellido_Paterno__c Sobrenome__c Nome_de_Familia__c Cognome__c Cognome_Cliente__c
      Familienname__c Geburtsname__c Familienaam__c Geboortenaam__c`;
    expect(partsOf(first)).toEqual(all(first, 'first'));
    expect(partsOf(middle)).toEqual(all(middle, 'middle'));
    expect(partsOf(last)).toEqual(all(last, 'last'));
  });

  it('reads the half its language gives a name alone, which only a rule of another reading names', () => {
    const first = 'Nombre__c Nome__c Mei__c';
    const last = 'Name__c Naam__c Sei__c';
    expect(partsOf(first)).toEqual(all(first, 'first'));
    expect(partsOf(last)).toEqual(all(last, 'last'));
    // Whole beside the word that says so, or in the English "Spouse Name".
    const whole = 'Nombre_Completo__c Nombre_Paciente__c Spouse_Name__c Nom_Client__c';
    expect(partsOf(whole)).toEqual(all(whole, 'whole'));
  });

  it('reads none in the name of something else, nor in a field that says no name', () => {
    const fields = `CustomField__c Company_Website__c Product_Name__c Nom_du_produit__c
      Nom_de_fichier__c Nombre_Producto__c Nome_Fantasia__c Middle_Office__c
      National_Id__c Middleware_Name__c Name_Tag__c`;
    expect(partsOf(fields)).toEqual(all(fields, undefined));
  });

  it('reads none in a field that takes no name, nor where the rule does not say the type', () => {
    expect(namePartOf('Contact', 'Last_Name_Changed__c', 'boolean')).toBeUndefined();
    expect(namePartOf('Contact', 'Prenom__c', 'picklist')).toBeUndefined();
    expect(namePartOf('Contact', 'Prenom__c', undefined)).toBeUndefined();
  });
});
