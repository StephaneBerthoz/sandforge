import { describe, expect, it } from 'vitest';
import {
  VALIDATED_SENDER,
  contactPointOf,
  holdsRecipients,
  isNumberOfPhoneField,
  isReservedEmailDomain,
  isShortOfAPhone,
  isWholePhone,
  isWrittenPhone,
  namesAPhone,
  takesText,
} from './contact-points.js';

describe('holdsRecipients', () => {
  it('names the fields of an email that take addresses alone, and no text named for one', () => {
    expect(['ToAddress', 'CcAddress', 'BccAddress', 'RelationAddress'].every(holdsRecipients)).toBe(
      true,
    );
    expect(holdsRecipients('Notification_Email__c')).toBe(false);
  });
});

describe('contactPointOf', () => {
  it('tells an email or a phone field by its type, whatever its name', () => {
    expect(contactPointOf('Backup__c', 'email')).toBe('email');
    expect(contactPointOf('Direct_Line__c', 'phone')).toBe('phone');
  });

  it('tells a text by the words of its name', () => {
    expect(contactPointOf('Courriel__c', 'string')).toBe('email');
    expect(contactPointOf('Tel__c', 'string')).toBe('phone');
    expect(contactPointOf('SMS_Number__c', 'string')).toBe('phone');
    for (const name of ['WhatsApp__c', 'WhatsApp_Number__c', 'ContactWhatsApp__c', 'Whatsapp__c']) {
      expect(contactPointOf(name, 'string'), name).toBe('phone');
    }
    expect(contactPointOf('ToAddress', 'textarea')).toBe('email');
    expect(contactPointOf('RelationAddress', 'string')).toBe('email');
  });

  it("tells the copy of an email's sender, which an org describes as a restricted picklist", () => {
    expect(contactPointOf(VALIDATED_SENDER, 'picklist')).toBe('email');
    expect(contactPointOf('ValidatedFromAddress', 'PICKLIST')).toBe('email');
    // An org's own field of that name is another field.
    expect(contactPointOf('ValidatedFromAddress__c', 'picklist')).toBeUndefined();
  });

  it('leaves a flag, a choice, and a name that only holds the letters of one', () => {
    expect(contactPointOf('Email_Opt_Out__c', 'boolean')).toBeUndefined();
    expect(contactPointOf('Phone_Type__c', 'picklist')).toBeUndefined();
    expect(contactPointOf('Hotel_Name__c', 'string')).toBeUndefined();
    expect(contactPointOf('Mailbox_Size__c', 'string')).toBeUndefined();
  });
});

/** Texts given to a phone number in the other languages of the product, in Italian and in Dutch. */
const PHONES_ELSEWHERE = `
  Telefono__c Telefonos__c Telefono_2__c Telefono_Movil__c Numero_De_Telefono__c Telefono_Fijo__c
  Tel_fono__c Tlf__c Tfno_Contacto__c Telefono_Emergencias__c TelefonoOficina__c acme__Telefono__pc
  Movil__c M_vil__c Movil_Contacto__c Contacto_Movil__c Numero_Movil__c Movil_Emergencias__c
  Celular__c Celular_2__c Celular_Esposa__c Numero_De_Celular__c
  Telefone__c Telefone_Residencial__c Telefone_Do_Responsavel__c Fone__c Fone_Comercial__c
  Telemovel__c Celular_Do_Cliente__c
  Telefon__c Telefonnummer__c Telefon_Privat__c Kunde_Telefon__c Kundentelefon__c Mobiltelefon__c
  Handynummer__c Handynr__c Handy__c Handy_Nummer__c Handy_2__c Handy_Privat__c Kunden_Handy__c
  Diensthandy__c Mobil__c Mobil_Privat__c Mobilnummer__c Mobilfunknummer__c Rufnummer__c
  Festnetznummer__c Telefax__c Faxnummer__c Telefonnummern__c
  Cellulare__c Cellulare_Cliente__c Numero_Cellulare__c Telefono_Casa__c Telefono_Ufficio__c
  Telefoon__c Telefoonnummer__c Telefoon_Prive__c Mobiel__c Mobielnummer__c Mobiel_Klant__c
  Gsmnummer__c Denwa__c DenwaBango__c Denwabango__c Keitai__c Keitai_Bango__c T_l_phone__c`;

const EMAILS_ELSEWHERE = `
  Correo__c Correo_Electronico__c Correo_Electr_nico__c Correos_Electronicos__c Correo_Contacto__c
  Direccion_Correo__c Correo_Movil__c Correio_Eletronico__c Correio_Electronico__c
  Posta_Elettronica__c Mailadresse__c E_Mail_Adresse__c EMailAdresse__c Emailadresse__c
  Emailadres__c E_mailadres__c Emailaddress__c Courriels__c`;

/**
 * Texts whose names are made of the same words and hold no number and no
 * address: an adjective in English, a thing sold or used, a cell of the body,
 * what is said of a phone, the post.
 */
const LIKE_THEM = `
  Handy_Tip__c Handy_Tips__c Handy_Links__c Very_Handy__c Handyman__c Handy_Guide__c Unhandy__c
  Movil_App__c App_Movil__c Plan_Movil__c Producto_Movil__c Banca_Movil__c Unidad_Movil__c
  Movil_Marca__c Movil_Modelo__c Red_Celular__c Terapia_Celular__c Celular_Operadora__c
  Terapia_Cellulare__c Rete_Cellulare__c Fone_De_Ouvido__c App_Mobil__c Mobil_Tarif__c Exxon_Mobil__c
  Mobiele_App__c Mobiel_Abonnement__c Keitai_App__c
  Tipo_Telefono__c Telefono_Tipo__c Modelo_Telefono__c Marca_Telefone__c Operadora_Telefone__c
  Telefon_Modell__c Telefon_Anbieter__c Notas_Telefono__c Vorwahl_Telefon__c Prefisso_Telefono__c
  Telefonica__c Telefonat__c Telefonkosten__c Telefonvertrag__c Telefonia__c Telefonata__c
  Hotelnummer__c Automobilnummer__c Shandy__c
  Correo_Postal__c Correo_Certificado__c Correos__c Correio__c Posta__c Correos_Oficina__c`;

const list = (names: string): string[] => names.trim().split(/\s+/);

describe('contactPointOf, in the other languages', () => {
  it('tells a text for a phone in Spanish, Portuguese, German, Italian, Dutch and romanized Japanese', () => {
    const named = list(PHONES_ELSEWHERE);
    expect(named.filter((name) => contactPointOf(name, 'string') !== 'phone')).toEqual([]);
    // A choice or a flag of the same name is none.
    expect(named.filter((name) => contactPointOf(name, 'picklist') !== undefined)).toEqual([]);
  });

  it('tells a text for an email address, whatever the language writes in one word or in two', () => {
    const named = list(EMAILS_ELSEWHERE);
    expect(named.filter((name) => contactPointOf(name, 'string') !== 'email')).toEqual([]);
  });

  it('leaves the names made of the same words that hold neither', () => {
    expect(list(LIKE_THEM).filter((name) => contactPointOf(name, 'string') !== undefined)).toEqual(
      [],
    );
  });

  it('reads a value typed for one of them as its number, as in English', () => {
    expect(isNumberOfPhoneField('Movil__c', 'string', '612345678')).toBe(true);
    expect(isNumberOfPhoneField('Handy_Tip__c', 'string', '612345678')).toBe(false);
    expect(['Celular__c', 'Handynummer__c', 'Movil__c', 'Keitai__c'].every(namesAPhone)).toBe(true);
    expect(['Handy_Tip__c', 'Plan_Movil__c', 'Terapia_Celular__c'].some(namesAPhone)).toBe(false);
  });
});

describe('isNumberOfPhoneField', () => {
  it('takes any number of a phone field, and one long enough of a text named for one', () => {
    expect(isNumberOfPhoneField('Direct_Line__c', 'phone', '1234')).toBe(true);
    expect(isNumberOfPhoneField('SMS_Number__c', 'string', '4158675309')).toBe(true);
    expect(isNumberOfPhoneField('Phone_Extension__c', 'string', '1234')).toBe(false);
    expect(isNumberOfPhoneField('AccountNumber', 'string', '4158675309')).toBe(false);
    expect(isNumberOfPhoneField('Direct_Line__c', 'phone', 'ask for Jane')).toBe(false);
  });
});

describe('the values that hold one', () => {
  it('tells a number written to be dialled from a date and a short code', () => {
    expect(isWholePhone('+33 6 12 34 56 78')).toBe(true);
    expect(isWholePhone('after six')).toBe(false);
    expect(isWrittenPhone('06 12 34 56 78')).toBe(true);
    expect(isWrittenPhone('01/02/2026')).toBe(false);
    expect(isShortOfAPhone('ext. 1234')).toBe(true);
    expect(isShortOfAPhone('612 34 56')).toBe(false);
  });

  it('reads the digits of any script by their value, and no more a phone in what has too few', () => {
    expect(isWholePhone('٠٥٠ ١٢٣ ٤٥٦٧')).toBe(true);
    expect(isWholePhone('（０３）１２３４－５６７８')).toBe(true);
    expect(isWholePhone('۰۹۱۲ دفتر')).toBe(false);
    expect(isShortOfAPhone('داخلي ١٢٣٤')).toBe(true);
    expect(isShortOfAPhone('٠٥٠ ١٢٣ ٤٥٦٧')).toBe(false);
    expect(isNumberOfPhoneField('SMS_Number__c', 'string', '९८७६५ ४३२१०')).toBe(true);
    expect(isNumberOfPhoneField('AccountNumber', 'string', '९८७६५ ४३२१०')).toBe(false);
  });

  it('tells the domains no mailbox is at', () => {
    expect(isReservedEmailDomain('mail.example.com')).toBe(true);
    expect(isReservedEmailDomain('acme.invalid')).toBe(true);
    expect(isReservedEmailDomain('example.acme.com')).toBe(false);
  });
});

describe('the fields read by their name or type alone', () => {
  it('tells a phone by its name without its suffix, and the types that take no text', () => {
    expect(['MobilePhone', 'Telefono__c', 'Tel__c', 'Fax__pc'].every(namesAPhone)).toBe(true);
    expect(['Hotel__c', 'Telling__c', 'Email'].some(namesAPhone)).toBe(false);
    expect(['string', 'phone', 'picklist', 'url'].every(takesText)).toBe(true);
    expect(['double', 'date', 'Boolean', 'currency'].some(takesText)).toBe(false);
  });
});
