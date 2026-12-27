import { describe, expect, it, vi } from 'vitest';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { automationQuestionOf, firingAsked } from './automationQuestion.js';
import type { AskedOfTheRun } from './firingAtTheRows.js';

/** A target with a trigger on each object named, as its records are created and updated. */
function triggersOn(...objects: string[]): ForgeTargetAutomation {
  return {
    objectsRead: objects,
    objects: objects.map((objectApiName) => ({
      objectApiName,
      flows: [],
      triggers: [{ name: `${objectApiName}Trigger`, events: ['beforeInsert', 'afterUpdate'] }],
    })),
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 1,
  };
}

/** A flow before an account's delete: nothing fires as the run writes, and its removal may be refused. */
const GUARDED: ForgeTargetAutomation = {
  ...triggersOn('Account'),
  objects: [
    {
      objectApiName: 'Account',
      flows: [
        {
          apiName: 'Account_Guard',
          label: 'Account guard',
          timing: 'beforeDelete',
          startsOn: 'delete',
          condition: 'read',
          permissions: [],
        },
      ],
      triggers: [],
    },
  ],
};

const TARGET = { org: 'DEV', orgTier: 'development' as const };
const fired = (objectApiName: string) => ({
  objectApiName,
  kind: 'trigger' as const,
  name: `${objectApiName}Trigger`,
});

function made(over: Partial<Omit<AskedOfTheRun, 'audit'>> = {}) {
  return {
    updated: [{ objectApiName: 'Order', steps: ['statuses' as const] }],
    writes: () => true,
    audit: { automationRead: vi.fn() },
    ...over,
  };
}

describe('the question a clone puts of what the target runs', () => {
  it('names what fires on the inserts, on the updates the run makes, and why it makes them', () => {
    const read = { automation: triggersOn('Account', 'Order') };
    const asked = automationQuestionOf(read, made(), TARGET, false);

    expect(asked.question).toMatchObject({
      stage: 'automation',
      org: 'DEV',
      fired: [fired('Account'), fired('Order')],
      firedOnUpdate: [fired('Order')],
      updateSteps: ['statuses'],
      unread: [],
    });
    expect(asked.question).not.toHaveProperty('rows');
    expect(asked.removalAlone).toBe(false);
  });

  it('is about the writes it is asked of alone, while the audit is told of all the run makes', () => {
    const read = { automation: triggersOn('Account', 'Contact', 'Order') };
    const about = made({ rows: 'read', asked: (name) => name === 'Contact' });
    const { question } = automationQuestionOf(read, about, TARGET, false);

    expect(question).toMatchObject({ rows: 'read', fired: [fired('Contact')], firedOnUpdate: [] });
    const [noted, updated, inserted] = about.audit.automationRead.mock.calls[0];
    expect(noted).toBe(read);
    expect(updated).toEqual(about.updated);
    expect(inserted('Account')).toBe(true);
  });

  it('is not put when nothing fires, all of it read, and nothing sends', () => {
    const asked = automationQuestionOf({ automation: triggersOn() }, made(), TARGET, true);
    expect(asked).toEqual({
      firing: { fired: [], firedOnUpdate: [], unread: [] },
      removalAlone: true,
    });
  });

  it('is put for the emails alone', () => {
    const deliverability = { reading: { level: 'all' as const }, senders: [] };
    const read = { automation: triggersOn() };
    const asked = automationQuestionOf(read, made(), TARGET, false, { deliverability });
    expect(asked.question).toMatchObject({ fired: [], deliverability });
    expect(asked.removalAlone).toBe(false);
  });

  it('is put for what could not be read', () => {
    const { question } = automationQuestionOf({ unread: 'timed out' }, made(), TARGET, false);
    expect(question?.unread).toEqual([{ part: 'automation', reason: 'timed out' }]);
  });

  it('is put for what may refuse a removal only when Review, which says it, was skipped', () => {
    const read = { automation: GUARDED };
    expect(automationQuestionOf(read, made(), TARGET, false).question).toBeUndefined();
    expect(automationQuestionOf(read, made(), TARGET, true)).toMatchObject({
      removalAlone: true,
      question: {
        removal: [{ objectApiName: 'Account', kind: 'flow', name: 'Account guard' }],
        bypass: [],
        assign: [],
      },
    });
  });
});

describe('firingAsked', () => {
  it('names every object the target runs something on, unless told which the run inserts', () => {
    const read = { automation: triggersOn('Account', 'Contact') };
    expect(firingAsked(read, []).fired).toEqual([fired('Account'), fired('Contact')]);
    expect(firingAsked(read, ['Contact'], (name) => name === 'Account')).toEqual({
      fired: [fired('Account')],
      firedOnUpdate: [fired('Contact')],
      unread: [],
    });
  });
});
