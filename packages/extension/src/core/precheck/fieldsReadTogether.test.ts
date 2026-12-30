import { describe, expect, it } from 'vitest';

import { halfOfAName, halvesOfNamesIn, numbersReadBeside } from './fieldsReadTogether.js';

describe('halvesOfNamesIn', () => {
  it('takes the half of a name the field beside it does not hold, whosever it is', () => {
    expect([...halvesOfNamesIn(['Nom__c', 'Prenom__c', 'Statut__c'])]).toEqual(['Nom__c']);
    expect([...halvesOfNamesIn(['Nombre__c', 'Primer_Apellido__c'])]).toEqual(['Nombre__c']);
    expect([
      ...halvesOfNamesIn(['Nome_Cliente__c', 'Cognome_Cliente__c', 'Nome_Prodotto__c']),
    ]).toEqual(['Nome_Cliente__c']);
    expect([...halvesOfNamesIn(['Sei_Kana__c', 'Mei_Kana__c'])].sort()).toEqual([
      'Mei_Kana__c',
      'Sei_Kana__c',
    ]);
  });

  it('leaves a name with no half beside it, another one’s, and the record’s own', () => {
    expect(halvesOfNamesIn(['Nom__c', 'Nombre__c', 'Nome__c', 'Name__c']).size).toBe(0);
    expect(halvesOfNamesIn(['Nom_Produit__c', 'Prenom__c']).size).toBe(0);
    expect(halvesOfNamesIn(['Name', 'Vorname__c']).size).toBe(0);
  });
});

describe('halfOfAName', () => {
  it('says which half of a name a field known for someone’s holds', () => {
    for (const name of ['Nombre__c', 'Nombres__c', 'Nome__c', 'Nombre_Del_Contacto__c', 'Mei__c']) {
      expect(halfOfAName(name), name).toBe('first');
    }
    for (const name of ['Nom__c', 'Nom_Du_Client__c', 'Name__c', 'Naam__c', 'Sei__c']) {
      expect(halfOfAName(name), name).toBe('last');
    }
  });

  it('takes no whole name, no thing’s and not the record’s own for one', () => {
    for (const name of ['Nombre_Completo__c', 'Nom_Produit__c', 'Name', 'Prenom__c', 'Status__c']) {
      expect(halfOfAName(name), name).toBeUndefined();
    }
  });
});

describe('numbersReadBeside', () => {
  const isName = (name: string): boolean => name === 'LastName';

  it('takes a NIF beside a name and an RG beside a CPF', () => {
    expect([...numbersReadBeside(['LastName', 'NIF__c'], isName)]).toEqual(['NIF__c']);
    expect([...numbersReadBeside(['CPF__c', 'Numero_RG__c'], isName)]).toEqual(['Numero_RG__c']);
  });

  it('leaves them alone, and the same letters in the name of a thing', () => {
    expect(numbersReadBeside(['Name', 'NIF__c', 'RG__c'], isName).size).toBe(0);
    expect(numbersReadBeside(['LastName', 'NIF_Status__c'], isName).size).toBe(0);
    expect(numbersReadBeside(['CPF__c', 'RG_Region__c'], isName).size).toBe(0);
  });
});
