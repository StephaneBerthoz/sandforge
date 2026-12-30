import { describe, expect, it } from 'vitest';

import { isNeverChanged } from './neverChanged.js';

describe('isNeverChanged', () => {
  it('says the emails and their relations, whatever the case of their name', () => {
    expect(['EmailMessage', 'emailmessage', 'EmailMessageRelation'].map(isNeverChanged)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('says no object a user changes, nor a name an object of every program has', () => {
    expect(['Task', 'Case', 'Email__c', 'constructor', ''].some(isNeverChanged)).toBe(false);
  });
});
