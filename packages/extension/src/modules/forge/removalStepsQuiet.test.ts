import { describe, expect, it } from 'vitest';
import { quietStepsWords, REMOVAL_STEP_WORDS } from './removalStepsQuiet.js';

describe('quietStepsWords', () => {
  it('names the one object a removal deletes records of', () => {
    expect(quietStepsWords({ setToDraft: [], delete: ['Task'] })).toBe(
      'nothing fires on Task, the object it deletes records of',
    );
  });

  it('names every object of the delete, the sets of the run among them, where it gave their count', () => {
    // The removal of a seed of tasks that kept its user: "nothing fires on
    // the 2 object(s)", one object named to remove.
    expect(quietStepsWords({ delete: ['Task', 'DuplicateRecordSet'] })).toBe(
      'nothing fires on Task and DuplicateRecordSet, the objects it deletes records of',
    );
    expect(quietStepsWords({ delete: ['Contact', 'Account', 'DuplicateRecordSet'] })).toBe(
      'nothing fires on Contact, Account and DuplicateRecordSet, the objects it deletes records of',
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
