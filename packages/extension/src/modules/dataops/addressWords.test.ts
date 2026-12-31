import { describe, expect, it } from 'vitest';

import {
  isBesideAnAddress,
  namesAPostalCode,
  namesAProvince,
  readAsAnAddress,
  SURELY_AN_ADDRESS,
  type AddressBeside,
  type AddressReading,
} from './addressWords.js';

const read = (name: string, type?: string, size: object = {}): AddressReading | undefined =>
  readAsAnAddress({ name, ...(type ? { type } : {}), ...size });

describe('readAsAnAddress', () => {
  it('takes the words that say an address and nothing else, whichever address it is', () => {
    for (const name of [
      'Strasse__c',
      'StrasseHausnummer__c',
      'Rechnungsadresse__c',
      'Lieferadresse__pc',
      'ns__Wohnort__c',
      'PLZ__c',
      'Calle_Principal__c',
      'Ciudad_Nacimiento__c',
      'Rua__c',
      'Endereco_Entrega__c',
      'Indirizzo_Spedizione__c',
      'Numero_Civico__c',
      'Woonadres__c',
      'Postbus__c',
      'Genjusho__c',
    ]) {
      expect(read(name), name).toEqual(SURELY_AN_ADDRESS);
    }
  });

  it('leaves a name that says something else of it, or that only holds the letters of one', () => {
    for (const name of [
      'Tipo_Direccion__c',
      'Tipo_Endereco__c',
      'Soort_Adres__c',
      'Endereco_Verificado__c',
      'Adres_Gecontroleerd__c',
      'Indirizzo_IP__c',
      'Indirizzo_Posta_Elettronica__c',
      'Webadresse__c',
      'Servicio_a_Domicilio__c',
      'Domicilio_Digitale__c',
      'Fertigungsstrasse__c',
      'Standort__c',
      'Statiegeld__c',
      'Rural__c',
      'Capacity__c',
      'Capitolo__c',
      'Viaggio__c',
      // A key of a record, and a field of the platform's: neither is an admin's text.
      'Id_Domicilio__c',
      'Ort',
    ]) {
      expect(read(name), name).toBeUndefined();
    }
  });

  it('says which words mean something else too, and what must stand beside each', () => {
    expect(read('Direccion__c')).toEqual({ word: 'direccion', beside: 'any' });
    expect(read('Ort_2__c')).toEqual({ word: 'ort', beside: 'any' });
    expect(read('Comune__c')).toEqual({ word: 'comune', beside: 'custom' });
    expect(read('CAP__c')).toEqual({ word: 'cap', beside: 'custom', weak: true });
    for (const name of [
      'Direccion_Comercial__c',
      'Direccion_de_Obra__c',
      'Ort_der_Schulung__c',
      'CAP_Limit__c',
      'Annual_CAP__c',
      'Shipped_Via__c',
      'Comune_Denominatore__c',
      'Provincia_Vendite__c',
    ]) {
      expect(read(name), name).toBeUndefined();
    }
  });

  it('takes a postal code by the characters that go with it, and an address by its lines', () => {
    expect(read('CAP__c', 'string', { length: 5 })).toEqual(SURELY_AN_ADDRESS);
    expect(read('CEP__c', 'string', { length: 8 })).toEqual(SURELY_AN_ADDRESS);
    expect(read('CEP__c', 'string', { length: 9 })).toEqual(SURELY_AN_ADDRESS);
    expect(read('Direccion__c', 'textarea')).toEqual(SURELY_AN_ADDRESS);
    expect(read('CAP__c', 'string', { length: 50 })?.word).toBe('cap');
    expect(read('CEP__c', 'string', { length: 80 })?.word).toBe('cep');
    expect(read('Ort__c', 'textarea')?.word).toBe('ort');
  });

  it('reads a list or a number by names that say nothing but where', () => {
    expect(read('Ciudad__c', 'picklist')).toEqual(SURELY_AN_ADDRESS);
    expect(read('PLZ__c', 'double', { precision: 5, scale: 0 })).toEqual(SURELY_AN_ADDRESS);
    expect(read('Latitud__c', 'double')).toEqual(SURELY_AN_ADDRESS);
    // Beside an address, a code of five digits; an amount with decimals is a cap.
    expect(read('CAP__c', 'double', { precision: 5, scale: 0 })?.word).toBe('cap');
    expect(read('CAP__c', 'double', { precision: 16, scale: 2 })).toBeUndefined();
    for (const [name, type] of [
      ['Strasse_Laenge__c', 'double'],
      ['Calle_Peatonal__c', 'picklist'],
      ['Cidade_Turistica__c', 'picklist'],
    ] as const) {
      expect(read(name, type), name).toBeUndefined();
    }
  });
});

describe('readAsAnAddress, asked of the same field again', () => {
  it('keeps its answer, and another for another type or size', () => {
    const field = { name: 'Ort__c', type: 'string', length: 40 };
    const said = readAsAnAddress(field);
    expect(said).toMatchObject({ word: 'ort' });
    expect(readAsAnAddress({ ...field })).toBe(said);

    const code = { name: 'CAP__c', type: 'string' };
    const each = [
      { ...code, length: 5 },
      { ...code, length: 255 },
      { ...code, type: 'double', precision: 5, scale: 0 },
      { ...code, type: 'double', precision: 16, scale: 2 },
    ];
    const answers = [
      { word: '' },
      { word: 'cap', beside: 'custom', weak: true },
      { word: 'cap', beside: 'custom', weak: true },
      undefined,
    ];
    expect(each.map(readAsAnAddress)).toEqual(answers);
    expect(each.map(readAsAnAddress)).toEqual(answers);
  });
});

describe('isBesideAnAddress', () => {
  const named = (...words: Array<[string, AddressReading]>): AddressBeside => ({
    standard: false,
    named: new Map(words.map(([name, said]) => [name.toLowerCase(), said])),
  });
  const cap = read('CAP__c')!;
  const direccion = read('Direccion__c')!;

  it('asks for another word of an address, never for its own', () => {
    expect(isBesideAnAddress('PLZ__c', SURELY_AN_ADDRESS, named())).toBe(true);
    expect(isBesideAnAddress('CAP__c', cap, named(['CAP__c', cap]))).toBe(false);
    expect(isBesideAnAddress('CAP__c', cap, named(['CAP__c', cap], ['CAP_2__c', cap]))).toBe(false);
    expect(isBesideAnAddress('CAP__c', cap, named(['Indirizzo__c', SURELY_AN_ADDRESS]))).toBe(true);
    expect(isBesideAnAddress('CAP__c', cap, named(['Comune__c', read('Comune__c')!]))).toBe(true);
  });

  it('takes two acronyms for one address, and one for nothing', () => {
    const via: [string, AddressReading] = ['Via__c', read('Via__c')!];
    const cep: [string, AddressReading] = ['CEP__c', read('CEP__c')!];
    expect(isBesideAnAddress('CAP__c', cap, named(via))).toBe(false);
    expect(isBesideAnAddress('CAP__c', cap, named(via, cep))).toBe(true);
    expect(isBesideAnAddress('Direccion__c', direccion, named(via))).toBe(false);
  });

  it("takes an address of the platform's for a place, and not for an acronym", () => {
    const mailing: AddressBeside = { standard: true, named: new Map() };
    expect(isBesideAnAddress('Direccion__c', direccion, mailing)).toBe(true);
    expect(isBesideAnAddress('CAP__c', cap, mailing)).toBe(false);
  });
});

describe('namesAPostalCode', () => {
  it('tells the postal code from the rest of an address', () => {
    for (const name of ['PLZ__c', 'Rechnungsplz__c', 'CAP_Residenza__c', 'CEP__c', 'CP_2__c']) {
      expect(namesAPostalCode(name), name).toBe(true);
    }
    for (const name of ['PLZ_Ort__c', 'Strasse__c', 'CAP_Limit__c', 'Tipo_CEP__c', 'Capo__c']) {
      expect(namesAPostalCode(name), name).toBe(false);
    }
  });
});

describe('namesAProvince', () => {
  it('tells a province from a town', () => {
    expect(['Provincia__c', 'Bundesland__c', 'Provincie__c'].every(namesAProvince)).toBe(true);
    expect(['Ciudad__c', 'Ort__c', 'Provincial_Rate__c'].some(namesAProvince)).toBe(false);
  });
});
