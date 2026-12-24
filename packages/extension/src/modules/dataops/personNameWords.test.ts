import { describe, expect, it } from 'vitest';

import { namesAWholePerson } from './personNameWords.js';

const list = (names: string): string[] => names.trim().split(/\s+/);

/** Of these fields, those the words of the name give to a person on an object. */
const taken = (names: string, object = 'Contact'): string[] =>
  list(names).filter((name) => namesAWholePerson(object, name));

describe('namesAWholePerson', () => {
  it('reads a full name, or a name beside a word that says a person, in English', () => {
    const names = `
      Full_Name__c FullName__c Fullname__c Legal_Full_Name__c Full_Legal_Name__c Preferred_Name__c
      Married_Name__c Birth_Name__c Spouse_Name__c SpouseName__c Spousename__c Husband_s_Name__c
      Mothers_Name__c Emergency_Contact_Name__c Emergency_Contact_1_Name__c Contact_Name_2__c
      Contact2_Name__c Site_Contact_Name__c Guardian_Full_Name__c Beneficiary_Name__c
      Patient_Name__c Employee_Full_Name__c Customer_Name__c CustomerName__c Customer_Legal_Name__c
      Name_of_Spouse__c Name_of_Emergency_Contact__c Name_of_the_Patient__c Next_of_Kin_Name__c
      Account_Holder_Name__c CardHolderName Name_on_Card__c Domestic_Partner_Name__c
      Mother_in_Law_Name__c Co_Applicant_Name__c Account_Manager_Name__c Sales_Rep_Name__c
      ns__Guardian_Name__c Children_Names__c`;
    expect(taken(names)).toEqual(list(names));
  });

  it('reads them in French, German, Spanish and Portuguese, each in its own order', () => {
    const names = `
      Nom_Complet__c Nomcomplet__c Nom_du_client__c Nom_Client__c Nomclient__c Client_Nom__c
      Nom_Conjoint__c Nom_Contact_Urgence__c Contact_Urgence_Nom__c Nom_du_contact_commercial__c
      Nom_du_Responsable_Legal__c Nom_de_jeune_fille__c Nom_d_usage__c Nom_complet_du_client__c
      Vollname__c Vollstaendiger_Name__c Kundenname__c Kunde_Name__c Name_des_Kunden__c
      Mitarbeitername__c Ehepartner_Name__c Name_Ansprechpartner__c Notfallkontakt_Name__c
      Nombre_Completo__c Nombrecompleto__c Nombre_Contacto__c Contacto_Nombre__c Nombre_Conyuge__c
      Nombre_del_Cliente__c Nombre_del_contacto_de_emergencia__c
      Nome_Completo__c Nome_do_Cliente__c Nome_da_Mae__c Nome_Contato__c Nome_do_Conjuge__c`;
    expect(taken(names)).toEqual(list(names));
  });

  it('leaves the name of a thing, of a company or of a login, and what is said of a name', () => {
    expect(
      taken(`
        Product_Name__c Productname__c File_Name__c Filename__c Parent_Account_Name__c Username__c
        User_Name__c Campaign_Name__c Name_Changed__c Contact_Name_Changed__c Customer_Name_Type__c
        Client_Company_Name__c Contact_Account_Name__c Parent_Name__c Partner_Name__c
        Supplier_Name__c Vendor_Name__c Agent_Name__c Host_Name__c Hostname__c Domain_Name__c
        Legal_Name__c Company_Name__c Account_Name__c Trade_Name__c Brand_Name__c Display_Name__c
        Short_Name__c Nickname__c Code_Name__c Project_Name__c Territory_Name__c Bank_Name__c
        School_Name__c Main_Name__c Name__c Customer_Segment_Name__c Contact_List_Name__c
        Employee_Program_Name__c Child_Object_Name__c Patient_Group_Name__c Name_Match_Score__c
        Product_Full_Name__c Full_Product_Name__c Preferred_Supplier_Name__c Fullname_Format__c
        Customer_Code__c Customer__c Contact__c`),
    ).toEqual([]);
  });

  it('leaves them in the other languages, and a French count, which a Spanish name reads like', () => {
    expect(
      taken(`
        Nom__c Nom_du_produit__c Nom_de_fichier__c Nom_Campagne__c Nom_Societe__c Nom_Commercial__c
        Nom_commercial_client__c Nom_du_compte_client__c Produktname__c Firmenname__c Benutzername__c
        Dateiname__c Nombre__c Nombre_Producto__c Nombre_Legal__c Nombre_Clients__c
        Nombre_de_clientes__c Nombre_Contacts__c Nombre_d_employes__c Nombre_de_patients__c
        Nome__c Nome_Fantasia__c Nome_Produto__c Nome_Arquivo__c Nome_da_Conta__c`),
    ).toEqual([]);
  });

  it("reads a full name that says no person on a person's object alone, and one that says who on any", () => {
    for (const object of ['Contact', 'Lead', 'Case', 'Quote', 'Order', 'Patient__c']) {
      expect(taken('Full_Name__c Nom_Complet__c', object), object).toHaveLength(2);
    }
    for (const object of ['Product2', 'Asset', 'Campaign', 'Product_Line__c', 'Projet__c']) {
      expect(taken('Full_Name__c Nom_Complet__c', object), object).toEqual([]);
      expect(taken('Customer_Name__c Nom_du_client__c', object), object).toHaveLength(2);
    }
  });
});
