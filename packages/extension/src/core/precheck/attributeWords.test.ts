import { describe, expect, it } from 'vitest';

import { apiNameWords } from '@sandforge/shared';

import { ATTRIBUTE_OBJECTS } from '../../test/attributeFields.js';
import { attributeSaidIn } from './attributeWords.js';

/** What the words of an API name say a person is. */
const read = (apiName: string, type = 'string') =>
  attributeSaidIn(apiNameWords(apiName).join(' '), type);

describe('attributeSaidIn', () => {
  it('reads the words of six languages, each for what it says', () => {
    expect(read('Geschlecht__c')).toEqual({ label: 'gender' });
    expect(read('Estado_Civil__c')).toEqual({ label: 'marital_status' });
    expect(read('Nazionalita__c')).toEqual({ label: 'nationality' });
    expect(read('Etniciteit__c')).toEqual({ label: 'ethnic_origin' });
    expect(read('Shukyo__c')).toEqual({ label: 'religion' });
    expect(read('Filiacao_Sindical__c')).toEqual({ label: 'union_membership' });
    expect(read('Schwerbehinderung__c')).toEqual({ label: 'disability' });
    expect(read('Grupo_Sanguineo__c')).toEqual({ label: 'health' });
  });

  it('reads a sexual orientation as one, and not as a sex', () => {
    expect(read('Orientacion_Sexual__c')).toEqual({ label: 'sexual_orientation' });
    expect(read('Sexuelle_Orientierung__c')).toEqual({ label: 'sexual_orientation' });
  });

  it('says of a word that means something else as often that it is one beside a name alone', () => {
    for (const name of ['Genero__c', 'Raza__c', 'Behinderung__c', 'Salute__c', 'Sindicato__c']) {
      expect(read(name)?.beside, name).toBe(true);
    }
  });

  it('reads none of what a table of look-alikes holds', () => {
    for (const { left, person } of ATTRIBUTE_OBJECTS) {
      if (person === undefined) continue;
      for (const written of left) {
        const [name = '', type] = written.split(':');
        expect(read(name, type), written).toBeUndefined();
      }
    }
  });

  it('reads a checkbox by its words alone, each of them saying it of someone', () => {
    expect(read('Tiene_Discapacidad__c', 'boolean')).toEqual({ label: 'disability' });
    expect(read('Discapacidad_Visita_Previa__c', 'boolean')).toBeUndefined();
    expect(read('Discapacidad_Visita_Previa__c', 'textarea')).toEqual({ label: 'disability' });
  });

  it('reads “disabilita” on a checkbox as the order to switch something off', () => {
    expect(read('Disabilita__c', 'boolean')).toBeUndefined();
    expect(read('Disabilita__c')).toEqual({ label: 'disability', beside: true });
    expect(read('Disabilit__c', 'boolean')).toEqual({ label: 'disability', beside: true });
    expect(read('Ha_Disabilita__c', 'boolean')).toEqual({ label: 'disability', beside: true });
  });

  it('reads “PCD” as someone with a disability beside a name, and never on a number or a date', () => {
    for (const type of ['boolean', 'picklist', 'string']) {
      expect(read('PCD__c', type), type).toEqual({ label: 'disability', beside: true });
    }
    for (const type of ['double', 'int', 'currency', 'percent', 'date', 'datetime']) {
      expect(read('PCD__c', type), type).toBeUndefined();
    }
    expect(read('Pessoa_com_Deficiencia__c', 'boolean')).toEqual({ label: 'disability' });
  });

  it('reads “invalido” as someone where a word says so, and not as a record that is not valid', () => {
    expect(read('Invalido_Civile__c', 'boolean')).toEqual({ label: 'disability' });
    expect(read('Grado_Invalidita__c', 'double')).toEqual({ label: 'disability' });
    expect(read('Persona_Invalida__c', 'boolean')).toEqual({ label: 'disability', beside: true });
    for (const name of ['Invalido__c', 'Invalida__c', 'Lead_Invalido__c', 'Es_Invalido__c']) {
      expect(read(name, 'boolean'), name).toBeUndefined();
      expect(read(name, 'picklist'), name).toBeUndefined();
    }
  });

  it('reads a label, its accents folded', () => {
    expect(attributeSaidIn('nacionalidad del titular', 'string')).toEqual({ label: 'nationality' });
    expect(attributeSaidIn('genero musical', 'string')).toBeUndefined();
  });
});
