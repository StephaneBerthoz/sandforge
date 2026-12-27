import { describe, expect, it } from 'vitest';
import { HAND_WORK_OBJECTS, isHandWorkObject } from './hand-work.js';

describe('isHandWorkObject', () => {
  it('knows the objects people fill by hand, whatever their case', () => {
    expect(HAND_WORK_OBJECTS.every(isHandWorkObject)).toBe(true);
    expect(isHandWorkObject('contact')).toBe(true);
  });

  it('leaves out what an automation fills, a custom object and a name that only holds one', () => {
    for (const name of ['Task', 'Invoice__c', 'AccountTeamMember', 'Account__c', 'OrderItem']) {
      expect(isHandWorkObject(name)).toBe(false);
    }
  });
});
