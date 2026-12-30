import { describe, expect, it } from 'vitest';
import { autopilotRefusalLines, leftOutOfTheAutopilot } from './autopilotLeftOut';

const REFUSED = {
  statusCode: 'REQUIRED_FIELD_MISSING',
  fields: ['Entity__c'],
  count: 2,
  message: 'Required fields are missing: [Entity__c]',
};

describe('autopilotRefusalLines', () => {
  it('says the code, the fields, how many and why, then what to do', () => {
    expect(autopilotRefusalLines([REFUSED])[0]).toBe(
      '      REQUIRED_FIELD_MISSING [Entity__c] x2: Required fields are missing: [Entity__c]',
    );
    const advised = autopilotRefusalLines([
      { statusCode: 'X', fields: [], count: 1, message: 'Cannot select a person account' },
    ]);
    expect(advised[0]).toBe('      X x1: Cannot select a person account');
    expect(advised[1]).toContain('        what to do: ');
  });

  it('names the rule of the plan a refusal of a record is by, and none for an update', () => {
    const byRule = {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      fields: [],
      count: 1,
      message: 'No',
    };
    const unread = { read: 0, rules: [], unread: 'no access' } as never;
    expect(autopilotRefusalLines([byRule], unread, 'Quote')[1]).toContain('validation rule');
    expect(autopilotRefusalLines([byRule], unread)).toHaveLength(1);
  });
});

describe('leftOutOfTheAutopilot', () => {
  it('counts the records refused per object, and leaves out an object written whole', () => {
    expect(
      leftOutOfTheAutopilot({
        failedObjects: [],
        objectOutcomes: {
          Account: { written: 2, linked: 0, failed: 0, refusals: [] },
          Quote: { written: 1, linked: 0, failed: 2, refusals: [REFUSED] },
        },
      }),
    ).toEqual([
      {
        objectApiName: 'Quote',
        count: 2,
        lines: ['  Quote: 1 written, 2 refused', ...autopilotRefusalLines([REFUSED])],
      },
    ]);
  });

  it('says of records written what each went without, counted among no refused one', () => {
    const left = leftOutOfTheAutopilot({
      failedObjects: [],
      objectOutcomes: {
        EventRelation: {
          written: 0,
          linked: 1,
          failed: 0,
          refusals: [],
          linkedWithout: [
            { field: 'IsInvitee', records: 1, why: 'refused', refusal: 'no invitee' },
          ],
        },
        AccountContactRelation: {
          written: 0,
          linked: 1,
          failed: 0,
          refusals: [],
          directRelations: {
            records: 1,
            given: 1,
            without: { records: 1, fields: ['Roles'], refusal: 'not a value' },
          },
        },
      },
      lookups: { Case: { filled: 0, refusals: [REFUSED], leftEmpty: 3 } },
      statuses: { Order: { applied: 0, refusals: [REFUSED], leftDraft: 1 } },
      namesInTexts: {
        people: 1,
        companies: 0,
        unread: [{ objectApiName: 'Contact', reason: 'INVALID_FIELD: FirstName' }],
      } as never,
    });

    expect(left.map(({ count }) => count)).toEqual([0, 0, 0, 0, 0]);
    const said = left.flatMap(({ lines }) => lines).join('\n');
    expect(said).toContain('  EventRelation: 1 linked without IsInvitee');
    expect(said).toContain('1 of them given without Roles');
    expect(said).toContain('  Case: 3 written, with a lookup left empty');
    expect(said).toContain('  Order: 1 written, a draft whose status was refused');
    expect(said).toContain('names not read');
  });

  it('says what stopped an object, or the run itself', () => {
    const left = leftOutOfTheAutopilot({
      fatalError: 'the target went away',
      failedObjects: ['Asset', 'Task', 'Case'],
      nodeErrors: { Asset: 'INVALID_TYPE: no such object' },
      objectOutcomes: {
        Task: {
          written: 1,
          linked: 0,
          failed: 3,
          refusals: [],
          notSent: 4,
          unanswered: 3,
          threw: 'socket hang up',
        },
        Case: { written: 0, linked: 0, failed: 0, refusals: [], notSent: 2, threw: 'LIMIT' },
      },
    });

    expect(left.flatMap(({ lines }) => lines)).toEqual([
      '  the run died with: the target went away',
      '  Task: 1 written, 3 refused, 4 not sent',
      '      FAILED part way: socket hang up',
      '      of the refused, 3 in a call no answer came for: the target may hold them',
      '  Case: 0 written, 0 refused, 2 not sent',
      '      FAILED: LIMIT',
      '  Asset: failed, INVALID_TYPE: no such object',
    ]);
  });
});
