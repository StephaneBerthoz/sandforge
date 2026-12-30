/**
 * Objects whose fields are named for an address in another language than
 * English, each with those the mode `everything` takes for a part of one, and
 * what it leaves beside them: one table every reader of an object is held to,
 * the clone, the Sync, the masking, the inventory, the erasure, the replay.
 */

/** A field of the table, as a describe gives it, but for what a test adds. */
export interface TableField {
  name: string;
  type: string;
  length?: number;
  precision?: number;
  scale?: number;
}

/** An object of the table: its fields, and those taken for a part of an address. */
export interface AddressObject {
  /** What it shows. */
  says: string;
  object: string;
  fields: TableField[];
  taken: string[];
}

/** `Name__c`, a text of 255; `Name__c:5`, one of five; `Name__c:date`; `Name__c:double:5`, a number of five digits. */
function fieldOf(written: string): TableField {
  const [name = '', type = 'string', size] = written.split(':');
  if (/^\d+$/.test(type)) return { name, type: 'string', length: Number(type) };
  if (type === 'double') return { name, type, precision: Number(size ?? 18), scale: 0 };
  return { name, type, ...(type === 'string' ? { length: 255 } : {}) };
}

/** An object whose fields are written in two lists: those taken, then those left. */
function objectOf(says: string, object: string, taken: string, left: string): AddressObject {
  const listed = (words: string): string[] => words.split(/\s+/).filter(Boolean);
  const names = listed(taken);
  return {
    says,
    object,
    fields: [...names, ...listed(left)].map(fieldOf),
    taken: names.map((written) => fieldOf(written).name),
  };
}

export const ADDRESS_OBJECTS: readonly AddressObject[] = [
  objectOf(
    'a street, a town and a postal code in German',
    'Kunde__c',
    `Strasse__c Stra_e__c PLZ__c:10 Ort__c Hausnummer__c:10 Rechnungsadresse__c:textarea Lieferanschrift__c
      Wohnort__c Postleitzahl__c:double:5 Stadt__c:picklist Adresszusatz__c Ort_2__c Strasse_und_Nr__c`,
    `Ort_der_Veranstaltung__c Standort__c Lagerort__c Strasse_Laenge__c:double Webadresse__c
      PLZ_geprueft__c Produktionsstrasse__c Sorte__c Ortung__c Antwort__c Adresstyp__c`,
  ),
  objectOf(
    'the same in Spanish',
    'Paciente__c',
    `Direccion__c Direcci_n__c Calle__c Codigo_Postal__c:10 C_digo_Postal_Envio__c:10 Ciudad__c
      Ciudad_Facturacion__c:picklist Provincia__c Poblacion__c Direccion_2__c CP__c:10 Latitud__c:double
      Longitud__c:double Domicilio__c`,
    `Direccion_Comercial__c Direccion_General__c Direccion_Email__c Direccion_IP__c Direccion_Web__c
      Tipo_Direccion__c Tipo_Calle__c Direccion_Verificada__c Calle_Longitud__c:double
      Entrega_a_Domicilio__c Codigo_Cliente__c Fecha_Cambio_Domicilio__c Domiciliacion__c`,
  ),
  objectOf(
    'the same in Portuguese',
    'Cliente__c',
    `Endereco__c Endere_o__c Endereco_Cobranca__c Rua__c Bairro__c CEP__c:9 Cidade__c Complemento__c
      Municipio__c Logradouro__c`,
    `Endereco_Email__c Endereco_IP__c Endereco_Web__c Tipo_Endereco__c CEP_Valido__c
      Complemento_Alimentar__c Endereco_Eletronico__c Cidadania_Digital__c Rua_Total__c:double`,
  ),
  objectOf(
    'the same in Italian',
    'Cliente_IT__c',
    `Indirizzo__c Indirizzo_Residenza__c CAP__c:10 Citta__c Citt__c Via__c Comune__c Provincia__c:2
      Numero_Civico__c:10 Codice_Postale__c:10 CAP_2__c:double:5`,
    `Indirizzo_Email__c Indirizzo_IP__c Indirizzo_Web__c Indirizzo_di_Studio__c CAP_Limit__c
      Domicilio_Digitale__c Cittadinanza_Digitale__c Contatto_Via__c Created_Via__c In_Comune__c
      CAP_Importo__c:double Verificato_Indirizzo__c`,
  ),
  objectOf(
    'the same in Dutch',
    'Klant__c',
    `Straat__c Straatnaam__c Huisnummer__c:10 Postcode__c:10 Woonplaats__c Plaats__c Adres__c
      Factuuradres__c Bezoekadres__c Gemeente__c Huisnummer_Toevoeging__c:10`,
    `Emailadres__c Webadres__c IP_Adres__c Soort_Adres__c Plaatsing__c Plaats_in_de_Rij__c
      Statistiek__c Adres_Gecontroleerd__c`,
  ),
  objectOf(
    'the same in Japanese written in Latin letters, and a street in French',
    'Kokyaku__c',
    `Jusho__c Juusho_2__c Yubin_Bango__c:10 Shikuchoson__c Todofuken__c Rue__c`,
    `Jushou_Koukan__c:double Yubin_Kubun__c`,
  ),
  objectOf(
    'an Italian and a Brazilian postal code by the characters they take, with nothing beside them',
    'Consegna__c',
    'CAP__c:5 Spedizione_CAP__c',
    'Importo__c:double Note_Interne__c Limite_CAP__c:5',
  ),
  objectOf('the Brazilian one', 'Entrega__c', 'CEP__c:9', 'Prazo__c Valor__c:double'),
  objectOf(
    'a Spanish address over several lines',
    'Visita__c',
    'Direccion__c:textarea',
    'Motivo__c',
  ),
  objectOf(
    'whose address it is, or what it is for',
    'Envio__c',
    'Direccion_Entrega__c Direccion_Cliente__c Ort_Lieferung__c Comune_di_Nascita__c Plaats_Levering__c',
    'Direccion_Tecnica__c Direccion_Financiera__c',
  ),
  objectOf(
    'the management of a company, with no address beside it',
    'Proyecto__c',
    '',
    'Direccion__c Direccion_Regional__c Nombre__c Presupuesto__c:double',
  ),
  objectOf('the place of an event', 'Veranstaltung__c', '', 'Ort__c Raum__c Ort_Name__c'),
  objectOf('a plan under an acronym, and a platform', 'Audit__c', '', 'CAP__c Owner_Team__c'),
  objectOf('a platform under one', 'Integration__c', '', 'CEP__c:80 Endpoint__c:80'),
  objectOf('the length of a product', 'Producto__c', '', 'Longitud__c:double Color__c'),
  objectOf('the channel a request came by', 'Solicitud__c', '', 'Via__c Canal__c'),
  objectOf(
    'a cap on a rate',
    'Loan__c',
    '',
    'CAP__c:double:5 Rate__c:double CAP_Rate__c Market_Cap__c',
  ),
  objectOf('a sales area', 'Zona__c', '', 'Provincia__c:picklist Responsable_Zona__c'),
];

/**
 * Contacts: a mailing address stands beside a word that means a place or a
 * management elsewhere, and says nothing of an acronym or of a sales area.
 */
export const ADDRESSES_ON_A_CONTACT: readonly AddressObject[] = [
  objectOf(
    'beside an address of the platform',
    'Contact',
    'MailingStreet:textarea MailingCity:40 MailingPostalCode:20 Direccion__c Ort__c',
    'Direccion_Comercial__c Ort_der_Veranstaltung__c',
  ),
  ...['CAP__c', 'CEP__c:80', 'CP__c', 'Via__c', 'Provincia__c', 'Complemento__c'].map((field) =>
    objectOf(`${field} beside it`, 'Contact', 'MailingStreet:textarea MailingCity:40', field),
  ),
];
