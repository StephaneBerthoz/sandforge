import { describe, expect, it } from 'vitest';
import { quietStepsWords, REMOVAL_STEP_WORDS } from './removalStepsQuiet.js';

describe('quietStepsWords', () => {
  it('names the one object a removal deletes records of', () => {
    expect(quietStepsWords({ setToDraft: [], delete: ['Task'] })).toBe(
      'nothing fires on Task, the object it deletes records of',
    );
  });

  it('names the sets of the run apart, as read, never as an object it deletes records of', () => {
    // The removal of a seed of tasks that kept its user: "nothing fires on
    // the 2 object(s)", one object named to remove. Tasks have no duplicate
    // rule: the removal reads the sets, and a seed of them never leaves one.
    expect(quietStepsWords({ delete: ['Task', 'DuplicateRecordSet'] })).toBe(
      'nothing fires on Task, the object it deletes records of, nor on DuplicateRecordSet, ' +
        'which it reads for sets of those records to delete',
    );
    expect(quietStepsWords({ delete: ['Contact', 'Account', 'DuplicateRecordSet'] })).toBe(
      'nothing fires on Contact and Account, the objects it deletes records of, nor on ' +
        'DuplicateRecordSet, which it reads for sets of those records to delete',
    );
    // Its sets alone, none of the run's records left to take.
    expect(quietStepsWords({ delete: ['DuplicateRecordSet'] })).toBe(
      "nothing fires on DuplicateRecordSet, which it reads for sets of the run's records to delete",
    );
  });

  it('names five objects of a list at most, and counts the others', () => {
    // A Frozen load of 80 objects named all 80 on one line.
    const objects = Array.from({ length: 80 }, (_, at) => `Object_${at + 1}__c`);
    expect(quietStepsWords({ delete: [...objects, 'DuplicateRecordSet'] })).toBe(
      'nothing fires on Object_1__c, Object_2__c, Object_3__c, Object_4__c, Object_5__c and ' +
        '75 more, the objects it deletes records of, nor on DuplicateRecordSet, which it reads ' +
        'for sets of those records to delete',
    );
    expect(quietStepsWords({ giveBack: objects.slice(0, 6) })).toBe(
      'nothing fires on Object_1__c, Object_2__c, Object_3__c, Object_4__c, Object_5__c and 1 ' +
        `more, ${REMOVAL_STEP_WORDS.giveBack}`,
    );
    expect(quietStepsWords({ delete: objects.slice(0, 5) })).toBe(
      'nothing fires on Object_1__c, Object_2__c, Object_3__c, Object_4__c and Object_5__c, the ' +
        'objects it deletes records of',
    );
  });

  it('names each other step apart, after the delete, in the order the removal writes them', () => {
    expect(
      quietStepsWords({
        setToDraft: ['Order'],
        giveBack: ['Account'],
        recreate: ['Lead'],
        bringBack: ['Contact'],
        delete: ['Order', 'Account'],
      }),
    ).toBe(
      'nothing fires on Order and Account, the objects it deletes records of; nor on Contact, ' +
        `${REMOVAL_STEP_WORDS.bringBack}; nor on Lead, ${REMOVAL_STEP_WORDS.recreate}; nor on ` +
        `Account, ${REMOVAL_STEP_WORDS.giveBack}; nor on Order, ${REMOVAL_STEP_WORDS.setToDraft}`,
    );
  });

  it('names an object once, however many times a step lists it', () => {
    expect(quietStepsWords({ giveBack: ['Account', 'Account'], delete: ['Case', 'Case'] })).toBe(
      'nothing fires on Case, the object it deletes records of; nor on Account, given back its ' +
        'values from before the run',
    );
  });

  it('says it writes no record when no step names an object, and that a sweep deletes none', () => {
    expect(quietStepsWords({})).toBe('nothing fires: it writes no record');
    expect(quietStepsWords({ delete: [] }, true)).toBe('nothing fires: it deletes no record');
  });
});
