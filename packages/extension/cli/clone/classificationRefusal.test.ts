import { afterEach, describe, expect, it, vi } from 'vitest';

import { cloneClassificationRefusal } from './classificationRefusal.js';

const REFUSED = "INVALID_TYPE: sObject type 'FieldDefinition' is not supported.";
const read = {
  refused: ['Contact', 'Dossier__c'].map((objectApiName) => ({ objectApiName, message: REFUSED })),
};

afterEach(() => vi.unstubAllEnvs());

describe('cloneClassificationRefusal', () => {
  it('names the objects, what the org answered, the access to give and the flag that accepts them', () => {
    expect(cloneClassificationRefusal(read, {})).toEqual({
      code: 'CLASSIFICATION_UNREAD',
      message:
        'The source org did not say how it classifies in Setup the fields of Contact, Dossier__c ' +
        `(${REFUSED}). This run anonymizes, and a field that classification alone names as ` +
        'personal would be written as the source holds it. Give the user the source is read as ' +
        'the permission View Setup and Configuration, then run again; or leave them out; or ' +
        'accept that such a field is written as read: --accept-unread-classification ' +
        'Contact,Dossier__c.',
    });
  });

  it('is of the objects the line does not accept alone, and none once it accepts them all', () => {
    const accepting = (...acceptUnreadClassification: string[]) =>
      cloneClassificationRefusal(read, { acceptUnreadClassification });

    expect(accepting('contact')?.message).toContain('--accept-unread-classification Dossier__c.');
    expect(accepting('Contact', 'Dossier__c')).toBeUndefined();
  });

  it('names the key of the file to the reader of an environment, who gives no flag', () => {
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env');

    const said = cloneClassificationRefusal(read, {})?.message;
    expect(said).toContain(
      'accept: { unreadClassification: [Contact, Dossier__c] } in the resource.',
    );
    expect(said).not.toContain('--accept');
  });

  it('is none of a clone that anonymizes nothing, nor of one that read every classification', () => {
    expect(cloneClassificationRefusal(undefined, {})).toBeUndefined();
    expect(cloneClassificationRefusal({ refused: [] }, {})).toBeUndefined();
  });
});
