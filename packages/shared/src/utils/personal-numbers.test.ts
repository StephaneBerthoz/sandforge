import { describe, expect, it } from 'vitest';

import { apiNameWords } from './contact-points.js';
import {
  countsOrMeasures,
  isNumberType,
  namesAnIdentityNumber,
  personalNumberOf,
  saysSomethingOfAPaper,
  wholeDigitsOf,
} from './personal-numbers.js';

/** A whole number of eighteen digits, what Setup gives a Number field when nobody changes it. */
const WHOLE = { precision: 18, scale: 0 };

const kindOf = (name: string, room = WHOLE) => personalNumberOf(name, 'double', room);

describe('personalNumberOf', () => {
  it('tells a phone held as a number by the words that give a text to one', () => {
    for (const name of [
      'Mobile__c',
      'Mobile_Number__c',
      'Telephone__c',
      'Portable__c',
      'WhatsApp__c',
      'WhatsApp_Number__c',
      'Phone_Number__c',
      'HomePhone__c',
      'Numero_De_Telephone__c',
      'Telephone_Bureau__c',
      'Tel_2__c',
      'Fax__c',
      'SMS_Number__c',
      'Contact_Mobile__pc',
      'acme__Mobile__c',
      'Second_Phone__c',
    ]) {
      expect(kindOf(name), name).toBe('phone');
    }
  });

  it('reads whose number it is before it, whatever the words count elsewhere', () => {
    for (const name of [
      'After_Hours_Phone__c',
      'Business_Hours_Phone__c',
      'Subscription_Contact_Phone__c',
      'Users_Phone__c',
      'Brand_Manager_Phone__c',
      'Level_2_Phone__c',
      'Cost_Center_Phone__c',
      'Budget_Owner_Phone__c',
      'Bank_Account_Manager_Phone__c',
      'Phone_Number_Of_Contact__c',
    ]) {
      expect(kindOf(name), name).toBe('phone');
      expect(countsOrMeasures(name, 'double'), name).toBe(false);
    }
    for (const name of [
      'Plan_Member_SSN__c',
      'Data_Subject_SSN__c',
      'Plan_Holder_Passport__c',
      'Fee_Payer_SSN__c',
      'Country_Manager_SSN__c',
      'Class_Teacher_Passport__c',
    ]) {
      expect(kindOf(name), name).toBe('identity');
      expect(countsOrMeasures(name, 'double'), name).toBe(false);
    }
    expect(kindOf('Expense_Card_Number__c')).toBe('account');
    expect(countsOrMeasures('Expense_Card_Number__c', 'double')).toBe(false);
  });

  it('tells the numbers that identify someone, and those of a card or an account', () => {
    for (const name of [
      'SSN__c',
      'SSN_Last_4__c',
      'NIR__c',
      'Social_Security_Number__c',
      'Numero_Securite_Sociale__c',
      'Num_Secu__c',
      'National_Id__c',
      'NationalID__c',
      'Passport__c',
      'Passport_Number__c',
      'Numero_Passeport__c',
      'Driver_License_Number__c',
      'Identity_Card_Number__c',
    ]) {
      expect(kindOf(name), name).toBe('identity');
    }
    for (const name of [
      'IBAN__c',
      'Card_Number__c',
      'CreditCardNumber__c',
      'Credit_Card__c',
      'Numero_Carte__c',
      'Bank_Account__c',
      'Bank_Account_Number__c',
      'Compte_Bancaire__c',
    ]) {
      expect(kindOf(name), name).toBe('account');
    }
  });

  it('leaves the counts, the amounts and the references that look like them', () => {
    for (const name of [
      'Phone_Count__c',
      'Phones__c',
      'Number_Of_Calls__c',
      'Number_Of_Phone__c',
      'Mobile_Usage__c',
      'Telephone_Minutes__c',
      'Nb_Portables__c',
      'Nb_Portable__c',
      'Mobile_Cost__c',
      'Cout_Portable__c',
      'Cout_Mensuel_Du_Portable__c',
      'Total_Phone__c',
      'Client_Nb_Telephone__c',
      'Phone_Extension__c',
      'Phone_Country_Code__c',
      'SMS__c',
      'SMS_Sent__c',
      'Hotel__c',
      'Card_Limit__c',
      'Card_Balance__c',
      'Loyalty_Card_Number__c',
      'Credit_Card_Limit__c',
      'Passport_Fee__c',
      'Passport_Expiry_Year__c',
      'Bank_Account_Balance__c',
      'Solde_Compte_Bancaire__c',
      'Account_Balance__c',
      'Account_Number__c',
      'Order_Number__c',
      'Invoice_Number__c',
      'Contract_Number__c',
      'Case_Number__c',
      'NumberOfEmployees',
      'Amount__c',
    ]) {
      expect(kindOf(name), name).toBeUndefined();
    }
  });

  it('leaves what is counted by the way it came, by what it is or by how it was paid', () => {
    for (const name of [
      'Orders_Mobile__c',
      'Leads_Mobile__c',
      'Visitors_Mobile__c',
      'Users_Mobile__c',
      'Visitors_New_Mobile__c',
      'Devices_Mobile__c',
      'Lignes_Mobile__c',
      'Contrats_Mobile__c',
      'Sales_Mobile__c',
      'Ventes_Portable__c',
      'Stock_Portable__c',
      'Stock_Mobile_Phone__c',
      'Battery_Cell__c',
      'Battery_Cell_Number__c',
      'Leads_WhatsApp__c',
      'Orders_Phone__c',
      'Commandes_Telephone__c',
      'Contracts_Fax__c',
      'Orders_Credit_Card__c',
      'Demandes_Passeport__c',
      'Mobile_Verified__c',
      'Headphone__c',
    ]) {
      expect(kindOf(name), name).toBeUndefined();
    }
  });

  it('takes a mobile for a number where the word before says whose it is, or which one', () => {
    for (const name of [
      'Client_Mobile__c',
      'Plan_Member_Mobile__c',
      'Orders_Contact_Mobile__c',
      'Emergency_Contact_Cell__c',
      'After_Hours_Mobile__c',
      'Level_2_Mobile__c',
      'Verified_Mobile__c',
      'Account_WhatsApp__c',
      'Mobile_Technicien__c',
      'Orders_Mobile_Number__c',
      'Sales_Phone__c',
      'Visitors_Phone__c',
    ]) {
      expect(kindOf(name), name).toBe('phone');
    }
  });

  const list = (names: string): string[] => names.trim().split(/\s+/);

  it('tells a phone in the other languages, in Italian and in Dutch', () => {
    const named = list(`
      Telefono__c Telefono_Movil__c Numero_De_Telefono__c Telefono_Cliente__c Movil__c M_vil__c
      Movil_Contacto__c Celular__c Celular_2__c Telefone__c Telefone_Residencial__c Fone__c
      Telemovel__c Telefon__c Telefonnummer__c Handynummer__c Handy__c Kunden_Handy__c Diensthandy__c
      Mobil__c Mobilnummer__c Rufnummer__c Telefon_Geschaeftlich__c Cellulare__c Telefono_Casa__c
      Telefoon__c Telefoonnummer__c Mobiel__c Mobiel_Klant__c Denwa_Bango__c Keitai__c`);
    expect(named.filter((name) => kindOf(name) !== 'phone')).toEqual([]);
  });

  it('tells a national number, a passport or a licence there', () => {
    const named = list(`
      DNI__c Numero_DNI__c DNI_Cliente__c NIE__c CPF__c CPF_Do_Titular__c Numero_CPF__c CNH__c
      CURP__c Numero_Seguridad_Social__c Pasaporte__c Numero_Pasaporte__c Cedula_De_Identidad__c
      Steuernummer__c Steuer_Id__c SteuerID__c Steueridentifikationsnummer__c
      Sozialversicherungsnummer__c Personalausweisnummer__c Reisepassnummer__c Codice_Fiscale__c
      Passaporto__c Carta_Identita__c BSN__c Burgerservicenummer__c Paspoortnummer__c
      Carteira_De_Identidade__c Passaporte__c`);
    expect(named.filter((name) => kindOf(name) !== 'identity')).toEqual([]);
  });

  it('leaves there what counts, costs or only looks like one', () => {
    const named = list(`
      Handy_Tip__c Handy_Score__c Consumo_Movil__c Coste_Telefono__c Cantidad_Telefonos__c
      Numero_De_Celulares__c Telefonos__c Pedidos_Movil__c Lineas_Movil__c Contratos_Telefono__c
      Gasto_Mensual_Movil__c Custo_Do_Celular__c Pedidos_Celular__c Quantidade_De_Telefones__c
      Telefonkosten__c Kosten_Telefon__c Anzahl_Handys__c Anzahl_Telefon__c Anrufe_Handy__c
      Verbrauch_Mobil__c Costo_Cellulare__c Ordini_Cellulare__c Kosten_Mobiel__c Aantal_Telefoon__c
      Plan_Movil__c App_Movil__c Tipo_Telefono__c Prefijo_Telefono__c Vorwahl_Telefon__c
      Montant_CPF__c Heures_CPF__c Dossiers_CPF__c Droits_CPF__c Nie_Kontaktiert__c Cantidad_DNI__c
      Costo_Pasaporte__c Gebuehr_Reisepass__c Steuersatz__c Steuerklasse__c Codice_Cliente__c
      Codice_Prodotto__c Codigo_Fiscal_Producto__c Tipo_Documento_Identidad__c Pais_Pasaporte__c
      Pays_Passeport__c Categorie_Permis_Conduire__c Regimen_Seguridad_Social__c
      Status_Steuernummer__c Soort_Paspoort__c`);
    expect(named.filter((name) => kindOf(name) !== undefined)).toEqual([]);
  });

  it('asks for whole numbers of eight digits where the name leaves a doubt', () => {
    expect(kindOf('Mobile__c', { precision: 16, scale: 2 })).toBeUndefined();
    expect(kindOf('Mobile__c', { precision: 5, scale: 0 })).toBeUndefined();
    expect(kindOf('Passport__c', { precision: 6, scale: 0 })).toBeUndefined();
    expect(kindOf('Passport__c', { precision: 9, scale: 0 })).toBe('identity');
    // Decimals say an amount, whatever else the name says but a number.
    for (const name of ['Securite_Sociale__c', 'Social_Security__c', 'Telephone_2__c']) {
      expect(kindOf(name, { precision: 16, scale: 2 }), name).toBeUndefined();
    }
    for (const name of ['NIR__c', 'Num_Secu__c', 'Card_Number__c']) {
      expect(kindOf(name, { precision: 18, scale: 2 }), name).toBeDefined();
    }
    // The name says it for sure, a word for a number beside it or not.
    expect(kindOf('Mobile_Number__c', { precision: 16, scale: 2 })).toBe('phone');
    expect(kindOf('SSN_Last_4__c', { precision: 4, scale: 0 })).toBe('identity');
    // No number to dial is held in five digits, whatever the name says.
    expect(kindOf('Phone_Number__c', { precision: 5, scale: 0 })).toBeUndefined();
    expect(personalNumberOf('Mobile__c', 'int', { digits: 9 })).toBe('phone');
    expect(personalNumberOf('Mobile__c', 'int', { digits: 4 })).toBeUndefined();
  });

  it('reads the name alone where the describe gives no room', () => {
    expect(personalNumberOf('Mobile__c', 'double')).toBe('phone');
    expect(personalNumberOf('Mobile_Usage__c', 'double')).toBeUndefined();
  });

  it('reads no other type: an amount, a percentage, a text', () => {
    for (const type of ['currency', 'percent', 'string', 'phone', 'picklist', 'boolean', 'date']) {
      expect(personalNumberOf('Mobile__c', type, WHOLE), type).toBeUndefined();
    }
  });
});

describe('namesAnIdentityNumber', () => {
  const read = (names: string): string[] =>
    names
      .trim()
      .split(/\s+/)
      .filter((name) => namesAnIdentityNumber(apiNameWords(name)));

  it('tells a text for the number of a person or of their papers, in French and in the other languages', () => {
    const names = `
      Numero_Passeport__c Passeport__c Permis_De_Conduire__c Carte_Identite__c Carte_d_identit__c
      CNI__c Numero_CNI__c Num_Secu__c DNI__c DNI_Conyuge__c Numero_DNI__c NIE__c Pasaporte__c
      Seguridad_Social__c Cedula_Ciudadania__c Documento_De_Identidad__c Licencia_De_Conducir__c
      CPF__c CPF_Do_Cliente__c Passaporte__c Carteira_De_Identidade__c Steuernummer__c SteuerID__c
      Steuer_Identifikationsnummer__c Sozialversicherungsnummer__c SVNR__c Ausweisnummer__c
      Personalausweis__c Reisepass__c Codice_Fiscale__c Passaporto__c Carta_D_Identita__c BSN__c
      Rijksregisternummer__c Paspoort__c Rijbewijsnummer__c Kojin_Bango__c`;
    expect(read(names)).toEqual(names.trim().split(/\s+/));
  });

  it('leaves what is said of a paper or of a scheme: its type, its country, where and when it was issued, its status, its cost', () => {
    const names = `
      Tipo_Documento_Identidad__c Tipo_Documento_De_Identidad__c Pais_Pasaporte__c Pays_Passeport__c
      Lugar_Expedicion_Pasaporte__c Categorie_Permis_Conduire__c Tipo_Licencia_Conducir__c
      Regimen_Seguridad_Social__c Statut_Passeport__c
      Pasaporte_Vencimiento__c Fecha_Caducidad_Pasaporte__c Pasaporte_Vigente__c
      Orgao_Emissor_Carteira_Identidade__c Validade_Passaporte__c Categoria_Carteira_Motorista__c
      Passeport_Date_Expiration__c Passeport_Delivre_Par__c Permis_Conduire_Categorie__c
      Reisepass_Gueltig_Bis__c Reisepass_Ausstellungsland__c Fuehrerschein_Klasse__c
      Steuernummer_Status__c Land_Reisepass__c Paese_Passaporto__c Scadenza_Carta_Identita__c
      Tipo_Passaporto__c Soort_Identiteitskaart__c Paspoort_Vervaldatum__c
      Rijbewijs_Categorie__c Passaporto_Rilasciato_Da__c Pasaporte_Country__c
      Statut_Numero_Secu__c Costo_Pasaporte__c Frais_Passeport__c`;
    expect(read(names)).toEqual([]);
    // As Setup draws them from a label with an accent.
    expect(
      read(`
        Pa_s_del_pasaporte__c R_gimen_Seguridad_Social__c Cat_gorie_du_permis_de_conduire__c
        Expedici_n_Pasaporte__c Validit_du_passeport__c Reisepass_g_ltig_bis__c`),
    ).toEqual([]);
  });

  it('reads one that says its number too, whatever it says beside', () => {
    const names = `
      Numero_Pasaporte__c Documento_De_Identidad__c Numero_Pasaporte_Vigente__c
      Tipo_Y_Numero_Documento_Identidad__c Passeport_Numero_Et_Expiration__c
      Numero_De_Passeport_Et_Pays__c Pasaporte_Espanol__c Pasaporte_Conyuge__c Pasaporte_2__c
      Nombre_Pasaporte__c Pais_Director_Pasaporte__c`;
    expect(read(names)).toEqual(names.trim().split(/\s+/));
  });

  it('reads one joined to what is said of it, and neither two things said of it nor of two papers', () => {
    const both = `
      Passeport_et_Pays__c Pasaporte_y_Pais__c Pais_y_Pasaporte__c Pasaporte_con_Vencimiento__c
      Passaporto_e_Stato__c Passaporte_e_Validade__c Reisepass_und_Ausstellungsland__c
      Reisepass_mit_Ablaufdatum__c Paspoort_en_Land__c Codice_Fiscale_e_Tipo__c DNI_y_Pais__c
      CPF_e_Estado__c Tipo_y_Numero_DNI__c`;
    expect(read(both)).toEqual(both.trim().split(/\s+/));
    expect(
      read(`
        Pays_et_Type_Passeport__c Tipo_y_Pais_Pasaporte__c Pasaporte_Tipo_y_Pais__c
        Fecha_y_Lugar_Expedicion_Pasaporte__c Tipo_e_Stato_Passaporto__c
        Passeport_en_Cours_de_Validite__c Pasaporte_Expedido_en_Pais__c
        Date_Expiration_Passeport_et_Carte_Identite__c Fecha_y_Lugar_Expedicion_DNI__c
        CPF_et_Formation__c Noch_nie_und_Datum__c Estado_CPF__c`),
    ).toEqual([]);
  });

  it('leaves the letters that say something else, and words that only look like them', () => {
    expect(
      read(`
        Dossier_CPF__c Eligible_CPF__c Organisme_CPF__c Nie_Kontaktiert__c Noch_Nie__c DNI_Risk__c
        BSN_Network__c Steuersatz__c Steuerklasse__c Steuerberater__c Codice_Cliente__c
        Codice_Prodotto__c Codigo_Cliente__c Seguridad__c Carta__c Carteira__c Documento__c
        Licencia__c Permis__c Permis_Construire__c Carte_Fidelite__c Personalnummer__c
        Kundennummer__c Vertragsnummer__c Reference__c`),
    ).toEqual([]);
  });
});

describe('what is read of a field of numbers', () => {
  it('tells its type, and its digits before the decimals', () => {
    expect(['double', 'Int', 'long'].every(isNumberType)).toBe(true);
    expect(['currency', 'percent', 'string'].some(isNumberType)).toBe(false);
    expect(wholeDigitsOf({ precision: 18, scale: 2 })).toBe(16);
    expect(wholeDigitsOf({ digits: 9, precision: 0, scale: 0 })).toBe(9);
    expect(wholeDigitsOf({ precision: 0, scale: 0, digits: 0 })).toBeUndefined();
  });

  it('tells a count or a sum by the words of its name', () => {
    expect(countsOrMeasures('Phone_Count__c', 'double')).toBe(true);
    expect(countsOrMeasures('Passport_Fee__c', 'currency')).toBe(true);
    expect(countsOrMeasures('Number_Of_Phone__c', 'double')).toBe(true);
    expect(countsOrMeasures('Phone__c', 'double')).toBe(false);
    expect(countsOrMeasures('Phone_Count__c', 'string')).toBe(false);
    for (const name of [
      'Number_Of_Calls__c',
      'Nb_Portables__c',
      'Total_Phones__c',
      'Phone_Count_2__c',
      'Phone_Minutes_Used__c',
      'Phone_Cost_Per_Month__c',
      'Passport_Fee_EUR__c',
      'Card_Limit__c',
      'Credit_Card_Balance__c',
      'Solde_Compte_Bancaire__c',
      'Cout_Portable__c',
    ]) {
      expect(countsOrMeasures(name, 'double'), name).toBe(true);
    }
  });

  it('takes for a count no name that leaves a doubt, nor one that counts something else', () => {
    for (const name of [
      // What stands after the phone is no count of it.
      'Phone_Used__c',
      'Phone_Level__c',
      'Phone_Plan__c',
      'Phone_Status__c',
      'Passport_Expiry_Year__c',
      // A sum, a limit, and nothing that says of what.
      'Total__c',
      'Contact_Points__c',
      'Max_Value__c',
    ]) {
      expect(countsOrMeasures(name, 'double'), name).toBe(false);
    }
  });
});

describe('saysSomethingOfAPaper', () => {
  const says = (name: string) => saysSomethingOfAPaper(apiNameWords(name));

  it('tells what is said of a paper from the paper and its number', () => {
    for (const name of [
      'Passport_Country__c',
      'Passport_Type__c',
      'Passport_Status__c',
      'Passport_Expiry_Date__c',
      'Passport_Number_Status__c',
      'Passport_No_Issue_Date__c',
      'Country_Of_Passport__c',
      'Drivers_License_State__c',
      'SSN_Verified__c',
    ]) {
      expect(says(name), name).toBe(true);
    }
    for (const name of [
      'Passport__c',
      'Passport_Number__c',
      'Passport_Type_And_Number__c',
      'Valid_Passport_Number__c',
      'Country_Manager_Passport__c',
      'State_Drivers_License__c',
      'Drivers_License_2__c',
    ]) {
      expect(says(name), name).toBe(false);
    }
  });

  it('says nothing of a name with no words', () => {
    expect(saysSomethingOfAPaper([])).toBe(false);
    expect(saysSomethingOfAPaper(['and'])).toBe(false);
  });

  it('tells a paper or its number joined to what is said of it, which holds both', () => {
    for (const name of [
      'Drivers_License_Number_and_State__c',
      'Driverslicense_and_State__c',
      'State_or_Drivers_License__c',
      'SSN_plus_Status__c',
      'SSN_and_Visa_Status__c',
      'SSN_and_Drivers_License_State__c',
      'Passport_and_Passport_Country__c',
      'Country_of_Passport_and_SSN__c',
      'Passport_Country_and_Number__c',
      'Country_and_Number_of_Passport__c',
      'Passport_and_Issuing_Country__c',
      'Passport_and_Marital_Status__c',
    ]) {
      expect(says(name), name).toBe(false);
    }
  });

  it('tells two things said of a paper from the paper, and one said of two papers', () => {
    for (const name of [
      'Passport_Country_and_State__c',
      'Country_and_Type_of_Passport__c',
      'Country_and_Passport_Type__c',
      'Passport_Verified_and_Valid__c',
      'Passport_and_Visa_Expiry_Date__c',
      'Passport_and_Work_Permit_Type__c',
      'Country_of_Passport_and_ID_Card__c',
      'E_Passport_Type__c',
    ]) {
      expect(says(name), name).toBe(true);
    }
  });
});
