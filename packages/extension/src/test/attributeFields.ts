/**
 * Fields that say what someone is, named in another language than English and
 * French, each with what the detector takes it for, and the names that only
 * look like one: one table every reader of an object is held to.
 */

import type { ReadField } from './everyReader.js';

/** An object of the table: what the detector takes, by API name, and what keeps its value. */
export interface AttributeObject {
  says: string;
  object: string;
  /** The fields taken, each with the detector's label for it, written `Name__c:type`, a text without. */
  taken: Record<string, string>;
  /** The fields left as they are, written the same way. */
  left: string[];
  /** The field that says the object holds someone's name, if one does. */
  person?: string;
}

export const ATTRIBUTE_OBJECTS: readonly AttributeObject[] = [
  {
    says: 'in Spanish',
    object: 'Paciente__c',
    person: 'Apellido__c',
    taken: {
      'Genero__c:picklist': 'gender',
      G_nero_Titular__c: 'gender',
      Sexo__c: 'gender',
      Identidad_de_Genero__c: 'gender',
      Orientacion_Sexual__c: 'sexual_orientation',
      'Estado_Civil__c:picklist': 'marital_status',
      Nacionalidad__c: 'nationality',
      Segunda_Nacionalidad__c: 'nationality',
      Ciudadania__c: 'nationality',
      Origen_Etnico__c: 'ethnic_origin',
      Raza__c: 'ethnic_origin',
      Creencias_Religiosas__c: 'religion',
      Afiliacion_Politica__c: 'political_opinion',
      Afiliaci_n_Sindical__c: 'union_membership',
      Sindicato__c: 'union_membership',
      Discapacidad__c: 'disability',
      'Porcentaje_Discapacidad__c:double': 'disability',
      'Tiene_Discapacidad__c:boolean': 'disability',
      Enfermedades__c: 'health',
      'Estado_de_Salud__c:textarea': 'health',
      Salud__c: 'health',
      Alergias__c: 'health',
      Grupo_Sanguineo__c: 'health',
      Historial_Clinico__c: 'health',
    },
    left: [
      'Genero_Musical__c',
      'Genero_Literario__c:picklist',
      'Estado__c:picklist',
      'Registro_Civil__c',
      'Politica_de_Genero__c',
      'Empresa_Nacionalidad__c',
      'Nacionalidad_Verificada__c:boolean',
      'Participacion_Ciudadania__c',
      'Edificio_Religioso__c',
      'Comida_Etnica__c',
      'Prestamo_Sindicado__c:currency',
      'Sindicato_Bancario__c',
      'Centro_de_Salud__c',
      'Consentimiento_Datos_de_Salud__c:boolean',
      'Ley_Discapacidad__c',
      'Encuesta_Discapacidad__c',
      'Genero_Cinematografico__c',
      'Sexo_Mascota__c:picklist',
      'Raza_del_Perro__c',
      'Alergenos__c',
      'Politica_de_Privacidad__c',
      'Partido_de_Futbol__c',
      'Nacional__c:boolean',
      'Numero_de_Nacionalidades__c',
      'Seguro_de_Salud__c',
      'Nacionalidad_del_Buque__c',
    ],
  },
  {
    says: 'in Portuguese',
    object: 'Paciente_BR__c',
    person: 'Sobrenome__c',
    taken: {
      'Genero__c:picklist': 'gender',
      Nacionalidade__c: 'nationality',
      Estado_Civil__c: 'marital_status',
      Religiao__c: 'religion',
      Religi_o__c: 'religion',
      Raca__c: 'ethnic_origin',
      Cor_Raca__c: 'ethnic_origin',
      Etnia__c: 'ethnic_origin',
      Deficiencia__c: 'disability',
      'Possui_Deficiencia__c:textarea': 'disability',
      'PCD__c:boolean': 'disability',
      'Candidato_PCD__c:picklist': 'disability',
      Filiacao_Sindical__c: 'union_membership',
      Opiniao_Politica__c: 'political_opinion',
      Doencas__c: 'health',
      Estado_de_Saude__c: 'health',
      Tipo_Sanguineo__c: 'health',
    },
    left: [
      'Genero_do_Produto__c',
      'Deficiencia_de_Estoque__c',
      'Estado_do_Pedido__c',
      'Plano_de_Saude_Status__c',
      'Cidadania_Corporativa__c',
      'Cor__c',
      'Pesquisa_Etnia__c',
      'Genero_Alimenticio__c',
      'Posto_de_Saude__c',
      'Partido__c',
      'Raca_do_Animal__c',
      'PCD_Status__c:picklist',
      'Vaga_PCD__c:boolean',
      'Imposto_Sindical_Pago__c:boolean',
    ],
  },
  {
    says: 'in German',
    object: 'Patient_DE__c',
    person: 'Nachname__c',
    taken: {
      'Geschlecht__c:picklist': 'gender',
      Anrede__c: 'salutation',
      'Familienstand__c:picklist': 'marital_status',
      Staatsangehoerigkeit__c: 'nationality',
      'Staatsangeh_rigkeit__c:picklist': 'nationality',
      Nationalitaet__c: 'nationality',
      Ethnische_Herkunft__c: 'ethnic_origin',
      Konfession__c: 'religion',
      Religionszugehoerigkeit__c: 'religion',
      Politische_Einstellung__c: 'political_opinion',
      Gewerkschaft__c: 'union_membership',
      'Gewerkschaftsmitglied__c:boolean': 'union_membership',
      Sexuelle_Orientierung__c: 'sexual_orientation',
      Behinderung__c: 'disability',
      'Schwerbehindert__c:boolean': 'disability',
      'Grad_der_Behinderung__c:double': 'disability',
      Blutgruppe__c: 'health',
      Gesundheitszustand__c: 'health',
      Vorerkrankungen__c: 'health',
    },
    left: [
      'Behinderung_Baustelle__c',
      'Verkehrsbehinderung__c',
      'Zustand__c',
      'Lagerstand__c',
      'Geschlecht_geprueft__c:boolean',
      'Gesundheitsamt__c',
      'Rasse_Hund__c',
      'Herkunft__c',
      'Anzahl_Krankheiten__c:double',
      'Gewerkschaft_Widerspruch__c:boolean',
      'Produkt_Nationalitaet__c',
      'Geschlecht_Hund__c',
      'Gesundheitswesen__c',
      'Krankenkasse__c',
      'Krankenhaus__c',
      'Nationalpark__c',
      'Konfessionsschule__c',
      'Behindertenparkplatz__c:boolean',
    ],
  },
  {
    says: 'in Italian',
    object: 'Paziente__c',
    person: 'Cognome__c',
    taken: {
      'Genere__c:picklist': 'gender',
      Sesso__c: 'gender',
      Stato_Civile__c: 'marital_status',
      Nazionalita__c: 'nationality',
      Nazionalit__c: 'nationality',
      Cittadinanza__c: 'nationality',
      Origine_Etnica__c: 'ethnic_origin',
      Religione__c: 'religion',
      Orientamento_Politico__c: 'political_opinion',
      Iscrizione_Sindacale__c: 'union_membership',
      Disabilita__c: 'disability',
      'Disabilit__c:boolean': 'disability',
      'Ha_Disabilita__c:boolean': 'disability',
      Invalidita_Civile__c: 'disability',
      'Invalido_Civile__c:boolean': 'disability',
      'Percentuale_Invalidita__c:double': 'disability',
      'Persona_Invalida__c:boolean': 'disability',
      Gruppo_Sanguigno__c: 'health',
      Stato_di_Salute__c: 'health',
      Patologie__c: 'health',
    },
    left: [
      'Genere_Merceologico__c',
      'Stato__c:picklist',
      'Disabilita_Notifiche__c:boolean',
      'Collegio_Sindacale__c',
      'Sindacato_di_Blocco__c',
      'Origine__c',
      'Bilancio_Civilistico__c',
      'Salute_Finanziaria__c',
      'Stato_Civile_Verificato__c:boolean',
      'Genere_Musicale__c',
      'Razza_Cane__c',
      'Nazionale__c',
      'Disabilitato__c:boolean',
      'Disabilita_Utente__c:boolean',
      'Politica_Commerciale__c',
    ],
  },
  {
    says: 'in Dutch',
    object: 'Patient_NL__c',
    person: 'Achternaam__c',
    taken: {
      Geslacht__c: 'gender',
      Aanhef__c: 'salutation',
      Burgerlijke_Staat__c: 'marital_status',
      Nationaliteit__c: 'nationality',
      Etniciteit__c: 'ethnic_origin',
      Geloofsovertuiging__c: 'religion',
      Godsdienst__c: 'religion',
      Politieke_Voorkeur__c: 'political_opinion',
      Vakbond__c: 'union_membership',
      Beperking__c: 'disability',
      'Arbeidsongeschikt__c:boolean': 'disability',
      Bloedgroep__c: 'health',
      Gezondheid__c: 'health',
      Aandoening__c: 'health',
    },
    left: [
      'Burgerlijke_Stand__c',
      'Beperking_Budget__c',
      'Staat__c',
      'Gezondheid_Project__c',
      'Geloofwaardigheid__c',
      'Afkomst_Product__c',
      'Politiek__c',
      'Vakgroep__c',
      'Beperking_Toegang__c:boolean',
      'Ziekenhuis__c',
      'Ziektekostenverzekeraar__c',
      'Nationale_Feestdag__c',
      'Vakbeurs__c',
    ],
  },
  {
    says: 'in Japanese written in Latin letters',
    object: 'Kanja__c',
    person: 'Myouji__c',
    taken: {
      Seibetsu__c: 'gender',
      Kokuseki__c: 'nationality',
      Shukyo__c: 'religion',
      Konin_Jokyo__c: 'marital_status',
      Jinshu__c: 'ethnic_origin',
      Rodo_Kumiai__c: 'union_membership',
      'Shogaisha__c:boolean': 'disability',
      Ketsuekigata__c: 'health',
      Byoreki__c: 'health',
    },
    left: [
      'Shogai_Bango_System__c',
      'Shogai_Hokoku__c',
      'Kumiai__c',
      'Kumiai_Ginko__c',
      'Kenko_Shokuhin__c',
      'Kenko_Hoken__c',
      'Shukyo_Hojin__c',
    ],
  },
  {
    says: 'a record that is not valid, in Spanish, Portuguese and Italian',
    object: 'Lead',
    person: 'LastName',
    taken: {},
    left: [
      'Invalido__c:boolean',
      'Invalida__c:picklist',
      'Lead_Invalido__c:boolean',
      'Es_Invalido__c:boolean',
      'Email_Invalido__c:boolean',
      'Contatto_Invalido__c',
      'Motivo_Invalido__c:picklist',
    ],
  },
  {
    says: 'a record that is not valid, picked in a list',
    object: 'Contact',
    person: 'LastName',
    taken: {},
    left: ['Invalido__c:picklist', 'Cliente_Invalido__c:picklist'],
  },
  {
    says: 'a planned date, beside the name of who holds it to it',
    object: 'Project__c',
    person: 'Manager_Last_Name__c',
    taken: {},
    left: ['PCD__c:date', 'Second_PCD__c:datetime', 'PCD_2__c:double'],
  },
  {
    says: 'the diameter of a wheel',
    object: 'Product2',
    taken: {},
    left: ['PCD__c:double', 'Wheel_PCD__c:double', 'PCD_2__c'],
  },
  {
    says: 'words that mean something else, with no one named beside them',
    object: 'Catalogo__c',
    taken: {},
    left: [
      'Genero__c:picklist',
      'Genere__c:picklist',
      'Raza__c',
      'Rasse__c',
      'Behinderung__c',
      'Beperking__c',
      'Disabilita__c:boolean',
      'Shogai__c',
      'Salute__c',
      'Sindicato__c',
      'Credo__c',
      'Deficiencia__c',
    ],
  },
];

/** The same field in English, by what the detector takes it for: how each reader treats one. */
const IN_ENGLISH: Readonly<Record<string, string>> = {
  gender: 'Gender__c',
  salutation: 'Salutation__c',
  sexual_orientation: 'Sexual_Orientation__c',
  marital_status: 'Marital_Status__c',
  nationality: 'Nationality__c',
  ethnic_origin: 'Ethnicity__c',
  religion: 'Religion__c',
  political_opinion: 'Political_Opinion__c',
  union_membership: 'Union_Membership__c',
  disability: 'Disability__c',
  health: 'Health_Condition__c',
};

/** A field as a describe gives it, of a name written `Name__c:type`. */
function fieldOf(written: string): ReadField {
  const [name = '', type = 'string'] = written.split(':');
  return { name, type, ...(type === 'string' && { length: 80 }) };
}

/** The fields of an object of the table as a describe gives them, the one that names someone first. */
export function fieldsOfAttributes({ person, taken, left }: AttributeObject): ReadField[] {
  return [...(person ? [person] : []), ...Object.keys(taken), ...left].map(fieldOf);
}

/** The field that says the same in English, of the same type, by the API name of each field taken. */
export function inEnglish({ taken }: AttributeObject): Map<string, ReadField> {
  return new Map(
    Object.entries(taken).map(([written, label]) => {
      const field = fieldOf(written);
      return [field.name, { ...field, name: IN_ENGLISH[label] ?? label }];
    }),
  );
}

/** What the detector takes each field for, by API name. */
export function labelsOfAttributes({ taken }: AttributeObject): Record<string, string> {
  return Object.fromEntries(
    Object.entries(taken).map(([written, label]) => [fieldOf(written).name, label]),
  );
}
