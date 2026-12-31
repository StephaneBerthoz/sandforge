import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import { everythingKindOf, READ_ALONE } from './everyPersonalField.js';
import { redactShortText } from './shortTextRedaction.js';

/**
 * What the mode `everything` must not take for someone's — the name of a
 * licence, the link of a pull request, an order number in the groups of a
 * phone — held beside what it must still replace: a word added for one is a
 * loss in the other.
 */

/** The fields of a list, one object a line and those that follow it: `Name__c`, or `Name__c:url`. */
function fieldsOf(list: string): Array<{ object: string; name: string; type: string }> {
  let object = '';
  return list
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((word) => {
      if (word.endsWith(':')) {
        object = word.slice(0, -1);
        return [];
      }
      const [name, type = 'string'] = word.split(':');
      return [{ object, name, type }];
    });
}

const detector = new PIIDetector();

/** Those of a list the mode `everything` replaces, as `Object.Field`. */
const replacedOf = (list: string): string[] =>
  fieldsOf(list)
    .filter(
      ({ object, name, type }) =>
        everythingKindOf(object, { name, type }, READ_ALONE) !== undefined ||
        personalFieldsByApiName(detector, [{ name, type }]).length > 0,
    )
    .map(({ object, name }) => `${object}.${name}`);

const allOf = (list: string): string[] =>
  fieldsOf(list).map(({ object, name }) => `${object}.${name}`);

const THINGS = `
  Integration_Log__c: API_Client_Name__c HTTP_Client_Name__c Client_Name__c
    Event_Subscriber_Name__c Class_Full_Name__c User_Name__c
  Integration_Setting__c: OAuth_Client_Name__c
  Event_Bus__c: Subscriber_Name__c
  Job__c: Batch_Worker_Name__c
  Chatbot__c: Virtual_Assistant_Name__c
  Prompt__c: AI_Assistant_Name__c
  Deployment__c: Package_Manager_Name__c
  Repository__c: Full_Name__c
  Flow_Definition__c: Full_Name__c
  Metadata_Component__c: Full_Name__c
  User_Story_Metadata__c: Full_Name__c
  Apex_Error__c: Method_Name__c
  Import_Mapping__c: Child_Object_Name__c Child_Name__c Dependent_Field_Name__c
  Contact: Username__c Contact_Role_Name__c Name_Changed__c Customer_Name_Status__c
    Full_Name_Format__c Birth_Certificate_Issue_Date__c:date Birthday_Email_Sent_Date__c:date
    Last_Birthday_Card_Sent__c:date Geburtsurkunde_Ausgestellt_am__c:date
    Geburtstagsmail_Gesendet_am__c:datetime Geburtstagsgruss_Datum__c:date
    Ultimo_Email_Cumpleanos__c:datetime Fecha_Envio_Felicitacion_Cumpleanos__c:date
    Fecha_Permiso_Nacimiento__c:date Geboorteakte_Datum__c:date
    Certidao_Nascimento_Emissao__c:date Data_rilascio_atto_di_nascita__c:date
    Home__GeocodeAccuracy__s:picklist
  Cluster__c: Host_Name__c Domain_Name__c
  Subscription_Plan__c: Full_Name__c
  Medication__c: Full_Name__c
  Drug__c: Nom_Complet__c
  Species__c: Full_Name__c
  License__c: Full_Name__c
  Service__c: Full_Name__c
  Currency__c: Full_Name__c
  Prestation__c: Nom_Complet__c
  Medicamento__c: Nombre_Completo__c
  Skill__c: Full_Name__c
  Feature__c: Full_Name__c
  Policy__c: Policy_Full_Name__c Death_Benefit_Date__c:date Death_Date_Verified_On__c:date
  Contract: Contract_Full_Name__c Renascimento_Data__c:date
  Product2: Full_Name__c Complete_Name__c Product_Full_Name__c Product_Name__c Second_Name__c
    Local_Name__c Product_Website__c:url Datasheet_Web_Page__c:url Product_Page__c:url
  Opportunity: Project_Name__c Customer_Segment_Name__c Customer_Group_Name__c
    Customer_Project_Name__c Contact_Center_Name__c Contact_List_Name__c
  Case: File_Name__c Queue_Name__c Case_Owner_Queue_Name__c Ticket_URL__c:url Jira_Link__c:url
  Asset: Site_Name__c Site__c
  Campaign: Campaign_Name__c
  Account: Parent_Account_Name__c
  Course__c: Trainer_Course_Name__c
  Territory__c: Local_Name__c
  Clinic__c: Resident_Program_Name__c
  Object_Config__c: Record_Owner_Name_Field__c
  Team__c: Name_of_Team__c
  Commande__c: Nom_Produit__c Nom_du_projet_client__c Nom_projet_client__c Nombre_clients__c
    Nombre_de_patients__c Nombre_Participants__c Nombre_Titulaires__c Nombre_total_candidats__c
    Nom_du_modele__c Nom_fichier_client__c
  Chantier__c: Nom_Client_Site__c
  Enquete__c: Nombre_personne__c Nombre_contact__c Nombre_contacts__c Nombre_final__c
  Foyer__c: Nombre_enfants__c Nombre_salarie__c Nombre_client__c
  Session__c: Nom_session_formateur__c
  Auftrag__c: Projektname__c Produktname__c Dateiname__c Benutzername__c Kundengruppe_Name__c
    Kundenprojekt_Name__c
  Pedido__c: Nombre_Producto__c Nombre_Proyecto_Cliente__c Nombre_Campana__c Nome_Produto__c
    Nome_do_Projeto__c
  Ordine__c: Nome_File__c Nome_Prodotto__c
  Order_NL__c: Projectnaam__c
  Employee__c: Fin_Conge_Naissance__c:date
  User_Story__c: GitHub_PR_URL__c:url GitHub_Repository_URL__c:url Github_Branch_Link__c:url
    GitHub_Commit__c:url
  Training__c: Vimeo_Embed_URL__c:url YouTube_Embed_Code__c
  Project__c: SharePoint_Site_URL__c:url Site_Photo_URL__c:url Site_Plan_Link__c:url
    Site_Inspection_Link__c:url Test_Site_URL__c:url
  Risk__c: Risk_Profile_URL__c:url
  Lead: Web_Page__c Website_Page__c Website_Form_Name__c LinkedIn_Campaign_URL__c:url
    LinkedIn_Status__c Facebook_Lead_Id__c Website__c:picklist
  Order: Website_Order_Number__c Web_Site_Id__c
  Invoice__c: Vendor_Code__c Bank_Name__c Cost_Center_Name__c Ledger_Account_Name__c
  Site__c: Latitude_Precision__c:double Street_Count__c:double City_Tax_Rate__c:double
    City_Population__c:double Zip_File_Size__c:double Country__c:picklist
    Code_Postal_Count__c:double Code_Postal_Valide__c:picklist Code_Promo__c
  Delivery__c: Address_Type__c:picklist Address_Status__c:picklist Address_Verified__c:picklist
    Order_State__c:picklist Current_State__c:picklist Sales_Country__c:picklist
    Phone_Country_Code__c:picklist Country_Count__c:double
    Delivery_State__c:picklist Shipping_State__c:picklist
`;

/**
 * Read as someone's though a thing's here: a person works a job as a machine
 * does, a Spanish name is written as a French count, a channel is a
 * company's as often as a course's, and the last ones are the detector's or
 * an address's by their words.
 */
const THINGS_REPLACED = `
  EmailMessage__c: Email_Client_Name__c
  Job__c: Worker_Name__c
  Session__c: Nombre_participante__c
  Foyer__c: Nombre_responsable__c Nombre_patient__c
  Training__c: YouTube_Link__c:url
  Invoice__c: IP_Address__c
  Delivery__c: Address_Type__c
`;

const PEOPLE = `
  Contact: Full_Name__c Spouse_Name__c Mothers_Maiden_Name__c Mother_s_Name__c Next_of_Kin_Name__c
    Preferred_Name__c npo02__Household_Member_Name__c Child_1_Name__c Name_of_Spouse__c
    Name_of_Child_2__c LinkedIn__c Twitter_Handle__c Personal_Website__c:url Date_of_Birth__c:date
    DOB__c:date Spouse_DOB__c:date Child_Birthday__c:date Date_of_Death__c:date Home__Street__s
    Home__CountryCode__s:picklist Home__Latitude__s:double Home_Address_Line_1__c
    Address_Line_2__c Home_City__c Billing_City__c:picklist Home_Country__c:picklist
    Home_Country__c Billing_State__c:picklist Shipping_Country__c:picklist
    Delivery_Country__c:picklist Geo_Latitude__c:double Geo_Longitude__c:double Postal_Code__c:double
    Zip_Code__c:double Street_Number__c:double Home_State__c:picklist Ville__c:picklist
    Code_Postal__c Code_Postal__c:double Code_Postal_Facturation__c
    Mailing_Country_Code__c:picklist Residence_City_2__c:combobox Nom_complet__c Nom_du_conjoint__c Nom_de_jeune_fille__c
    Nom_d_usage__c Nom_marital__c Nom_Prenom__c Date_de_naissance__c:date Adresse_domicile__c
    Vollstaendiger_Name__c Name_des_Ehepartners__c Geburtsname__c Geburtsdatum__c:date
    Geburtstag_Kind_1__c:date Nombre_completo__c Nombre_del_conyuge__c Nombre_y_Apellidos__c
    Fecha_de_Nacimiento__c:date Fecha_Nac__c:date Nome_Completo__c Nome_da_Mae__c
    Nome_do_Responsavel__c Data_de_Nascimento__c:date Dt_Nascimento__c:date
    Data_di_nascita__c:date Geboortedatum__c:date
  Patient__c: FullName__c
  Case: Emergency_Contact_Name__c Caller_Name__c Contact_Full_Name__c Nombre_Cliente__c
    Nome_Cliente__c
  Policy__c: Beneficiary_1_Name__c Policy_Holder_Name__c PolicyholderName__c
  Student__c: Parent_Guardian_Name__c
  Opportunity: Sales_Rep_Name__c Account_Manager_Name__c Signatory_Name__c Nom_du_signataire__c
  Order: Recipient_Name__c Ship_To_Contact_Name__c Name_Empfaenger__c
  Payment__c: Cardholder_Name__c Name_on_Card__c Account_Holder_Name__c
  npe01__OppPayment__c: npe01__Donor_Name__c
  Employee__c: HR_Employee_Full_Name__c Line_Manager_Name__c
  Booking__c: Passenger_1_Name__c
  Lead: Co_Applicant_Name__c
  Account: CEO_Name__c Owner_Full_Name__c Authorized_Signer_Name__c Corporate_Website__c:url
    LinkedIn_URL__c:url Nom_du_dirigeant__c Nom_du_representant_legal__c Nom_Gerant__c
    Site_Internet__c:url Name_Ansprechpartner__c Kundenname__c Name_Geschaeftsfuehrer__c
    Webseite__c:url Pagina_Web__c:url
  Loan__c: Borrower_Name__c Guarantor_Full_Name__c
  Contrat__c: Nom_Assure__c Nom_du_souscripteur__c Nom_beneficiaire_1__c
  Contract: Nombre_representante_legal__c
`;

const linesOf = (list: string): string[] =>
  list
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const redacted = (text: string): string =>
  redactShortText(text, {
    digest: (input) => createHmac('sha256', 'key').update(input).digest('hex'),
    length: 255,
  });

const CODES = `
  314-159-2653
  PO 212-555-0123
  Order 4155551234
  Order #415-555-1234
  Bin 415-555-1234
  Zone 415-555-1234
  Shelf 312.456.7890
  WO 415-555-1234
  Work order 415-555-1234
  RMA 415-555-1234
  Claim 415-555-1234
  Claim number 415-555-1234
  Account 415-555-1234
  Acct 415-555-1234
  Customer no 415-555-1234
  Customer number 415-555-1234
  Reservation 415-555-1234
  Booking 415-555-1234
  Booking ref. 415-555-1234
  Quote # 415-555-1234
  Quote #415-555-1234
  Policy no. 415 555 1234
  Policy number is 415 555 1234
  Policy: 415 555 1234
  Shipment 415 555 1234
  Parcel 415 555 1234
  Asset 415 555 1234
  Meter 415 555 1234
  Meter reading 234 567 8901
  Compteur 01 23 45 67 89
  Compteur n° 01 23 45 67 89
  PDL 02 34 56 78 90
  Lot 01 22 33 44 55
  Code 05 10 15 20 25
  Tirage 05 12 23 34 45
  Loto 05 12 23 34 45
  Pointures 04 05 06 07 08
  Mesures 03 06 09 12 15
  Tailles 02 04 06 08 10
  05 10 15 20 25
  02 04 06 08 10
  Semaine 01 03 05 07 09
  Horaires 08 12 14 18 20
  CIP 03 40 09 30 00
  MAC 00-1A-2B-3C-4D-5E
  MAC 00 11 22 33 44 55
  MAC 00-11-22-33-44-55
  MAC 01-23-45-67-89-10
  v1.2.3.4
  10.0.12.34
  192.168.10.254
  010.012.034.056
  172.16.254.1
  Version 02.10.33.45.67
  Build 02.10.33.45.67
  Section 01.02.04.06.08
  Classement 01.05.02.08.03
  OID 1.3.6.1.4.1
  CFC 01-23-45-67-89
  Date 01-02-2024
  2024-05-06 12:34:56
  24 05 06 12 34
  06-05-24 12-34
  Le 06 12 24 14 30
  06.12.24 14.30
  RDV 06 12 24 14 30
  1200 x 800 x 600
  0800 x 0600 x 0400
  Item 020 1234 5678
  Ref 020 1234 5678
  Part 012 3456 7890
  Serial 0123 456 7890
  S/N 0123 456 7890
  SN 0123 456 7890
  SN: 0123-456-7890
  Drawing 0123-456-7890
  Plan n° 0123-456-7890
  DWG 012-345-6789
  Mat. 0123 456 7890
  Material 0123 456 789
  Matériel 0412 345 678
  Référence interne 0123 456 7890
  Inventaire 0123 456 7890
  Article Nr 0123 456 7890
  Artikel 0123 456 7890
  Artikelnummer 0123 456 7890
  Vorgang 0123 456 7890
  Kundennummer 0123 456 7890
  Kunden-Nr. 0123 456 7890
  Kontonummer 0123 456 7890
  Zählernummer 0123 456 7890
  Pedido 912 34 56 78
  Expediente 912 34 56 78
  Albarán 612 34 56 78
  Pólizas 612 34 56 78
  Matricula 0123 456 789
  KvK 06 12345678
  Dossier 06-12345678
  Zaak 06-12345678
  Factuur 06-12345678
  Factuurnummer 06-12345678
  Lotto 0471 23 45 67
  BE 0412.345.678
  TVA BE 0412 345 678
  BTW 0412 345 678
  BCE 0412.345.678
  KBO 0412.345.678
  N° entreprise 0412.345.678
  Entreprise 0412 345 678
  ABN 51 824 753 556
  ACN 004 085 616
  ACN 0412 345 678
  RSIN 020 123 456
  732 829 320
  732 829 320 00074
  SIRET 732 829 320 00074
  INSEE 2 69 05 49 588 157
  GR 10 11 02 03 04 05
  CEP 11 98765-4321
  Processo 11 98765-4321
  Total 234 567 8901
  Montant 234 567 8901 EUR
  EUR 234 567 8901
  $234 567 8901
  Range 200-300-4000
  Specs 220-240-5060
  Voltage 220-240-5060
  NSN 5330-00-123-4567
  ISBN 978-2-07-036822-8
  ISBN 2 07 036822 8
  ISBN 207-036-8228
  EAN 3 017620 422003
  Hotline case 415-555-1234
  Tel Aviv 12345678
  Tel Aviv office 0123456789
  Cell 12345678
  Cell line 0612345678
  Cell B12 0612345678
  Mobile app 0612345678
  Mobile 12345678
  Mobile 0612345678901
  iPhone 0612345678
  Phone case 0612345678
  Phone order 0612345678
  Phone 20240506
  Fax 20240506
  GSM 0612345678901234
  Phone S/N 356938035643809
  Phone 356938035643809
  Mobile IMEI 356938035643809
  Mobile 356938035643809
  Tel ref 0612345678
  Tel. ref. 4155551234
  Phone ticket 0612345678
  Phones: 12345678 units
  Telefon 12345678 Stk
  Phones 10000000
  Telephones 25000000
  Phone budget 25000000
  Phone 25 000 000
  Phone 1 250 000 USD
  Phone 1 250 000
  Phone 12 500 000
  Phones sold 12 500 000
  Fax 2 500 000
  SMS 0612345678
`;

/**
 * Codes written as a phone is, which no word tells from one: a phone kept in
 * a copy is worse than a code replaced.
 */
const CODES_REPLACED = `
  212-555-0123
  415-555-1234
  312.456.7890
  Order (new) 415 555 1234
  Order confirmed 415 555 1234
  Référence 01 23 45 67 89
  Commande 01 23 45 67 89
  Commande n° 01 23 45 67 89
  Facture 02 11 22 33 44
  Numéros 05 12 23 34 45
  01 01 02 03 05
  01-02-03-05-08
  01.02.03.05.08
  Compte 01-23-45-67-89
  06 05 24 12 34
  06 12 24 14 30
  05 06 24 09 15
  020 1234 5678
  06-12345678
  0032 12 34 56 78
  0033 12 34 56
  0049 1234 5678 90
  11 98765-4321
  (12) 3456-7890
  Lei (11) 9876-5432
  1 234 567 8901
  220-240-5060
  DOT 0123 456 7890
  CAS 415-555-1234
  PC portable 0612345678
  Portable 0612345678
  Phone 12345678
  Handy 0151234567
  Tel n° 123 456 789
  Fax 123 456 789
`;

const PHONES = `
  06 12 34 56 78
  06.12.34.56.78
  06-12-34-56-78
  01 99 00 12 34
  (212) 555-0123
  (212)555-0123
  212-555-0123
  212.555.0123
  1-800-555-0199
  1 (800) 555-0199
  020 7946 0958
  Call 415-555-1234
  Rappeler Mme X au 06 12 34 56 78
  Rappeler Mme X au 33 6 12 34 56 78
  Tel 0612345678
  Tél : 0612345678
  Tel: 0612345678 / 0145678901
  Tel 06/12/34/56/78
  0612 34 56 78
  Mobile: 0612345678
  Mob. 0612345678
  Portable : 06.12.34.56.78
  port 06 12 34 56 78
  Cell 4155551234
  Phone (415) 555 1234
  Phone 415 5551234
  Handy 0151 23456789
  Tel. 030 1234567
  0171 1234567
  0171-1234567
  Tel 089 / 123 456 78
  Movil 612345678
  612 34 56 78
  Tel 612 345 678
  Tlf. 912 345 678
  (11) 98765-4321
  11 98765-4321
  Celular 11987654321
  02 1234 5678
  06-12345678
  Tel 010-1234567
  0412 345 678
  (02) 9876 5432
  0471 23 45 67
  044 668 18 00
  090-1234-5678
  WhatsApp 0612345678
`;

/** Phones left as read: digits in a row or in groups that a code is written in as often. */
const PHONES_LEFT = `
  06/12/34/56/78
  06 12 34 5678
  Port. 0612345678
  030 1234567
  030/1234567
  0171/1234567
  612 345 678
  Cell. 347 1234567
  347 1234567
  347 123 4567
  Joindre au 0612345678
  Call me at 4155551234
  0612345678
`;

describe('what the mode everything takes for personal data', () => {
  it('leaves the names, dates and links of things', () => {
    expect(replacedOf(THINGS)).toEqual([]);
  });

  it('replaces the names, addresses, birthdates and links of people and companies', () => {
    expect(replacedOf(PEOPLE)).toEqual(allOf(PEOPLE));
  });

  it('replaces what reads as either', () => {
    expect(replacedOf(THINGS_REPLACED)).toEqual(allOf(THINGS_REPLACED));
  });

  it('leaves the codes, amounts, dates and versions of a one-line text', () => {
    expect(linesOf(CODES).filter((text) => redacted(text) !== text)).toEqual([]);
  });

  it('replaces its phone numbers, and the codes no word tells from one', () => {
    const read = [...linesOf(PHONES), ...linesOf(CODES_REPLACED)];
    expect(read.filter((text) => redacted(text) === text)).toEqual([]);
  });

  it('leaves the phones written as a code is, for the reader to look for', () => {
    expect(linesOf(PHONES_LEFT).filter((text) => redacted(text) !== text)).toEqual([]);
  });
});
