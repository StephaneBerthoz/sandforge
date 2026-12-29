import { describe, it, expect } from 'vitest';

import type { ForgeTargetFlow, ForgeTargetObjectAutomation } from '../types/forge.types.js';
import type { ForgeAutomationWrite } from './forge-target-automation.js';
import {
  assignPermsetCommand,
  automationByWrite,
  blindedBy,
  bypassAssignmentsOf,
  bypassPermissionsOf,
  emailSendersOf,
  emailsPerInsertOf,
  emailsPerWriteOf,
  firedOnInsert,
  firedOnRemovalOf,
  firedOnRemovalStepsOf,
  firedOnWriteOf,
  heldBypassPermissionsOf,
  hiddenBy,
  hidingPackageOf,
  notAllRead,
  removalBypassesOf,
  removalRisksOf,
  removalStepsBypassesOf,
  removalStepsWithSweep,
  removalStepsWrites,
  sweepTakenObjects,
} from './forge-target-automation.js';
import { mutePlanOf, stillRunningOf } from './automation-mute.js';

/** A flow read with its start condition, naming no permission unless told. */
function flow(overrides: Partial<ForgeTargetFlow> = {}): ForgeTargetFlow {
  return {
    apiName: 'Case_After_Create',
    label: 'Case after create',
    timing: 'afterSave',
    startsOn: 'create',
    condition: 'read',
    permissions: [],
    ...overrides,
  };
}

/** An object of the run, and what the target runs on it. */
function object(overrides: Partial<ForgeTargetObjectAutomation> = {}): ForgeTargetObjectAutomation {
  return { objectApiName: 'Case', flows: [], triggers: [], ...overrides };
}

describe('automationByWrite', () => {
  it('lists a flow that starts on a created record under the insert alone', () => {
    const created = flow();
    expect(automationByWrite(object({ flows: [created] }))).toEqual([
      {
        write: 'insert',
        fired: [{ kind: 'flow', name: 'Case after create', when: 'after', flow: created }],
      },
    ]);
  });

  it('lists a flow that starts on a record created or updated under both writes', () => {
    const both = flow({
      label: 'Case defaults',
      timing: 'beforeSave',
      startsOn: 'createAndUpdate',
    });
    const byWrite = automationByWrite(object({ flows: [both] }));
    expect(byWrite.map((entry) => entry.write)).toEqual(['insert', 'update']);
    expect(byWrite.map((entry) => entry.fired[0].when)).toEqual(['before', 'before']);
  });

  it('lists a flow that starts on an updated record under the update alone', () => {
    const updated = flow({ startsOn: 'update' });
    expect(automationByWrite(object({ flows: [updated] })).map((entry) => entry.write)).toEqual([
      'update',
    ]);
  });

  it('lists a flow that runs before a delete under the delete, before it', () => {
    const deleted = flow({ timing: 'beforeDelete', startsOn: 'delete' });
    expect(automationByWrite(object({ flows: [deleted] }))).toEqual([
      {
        write: 'delete',
        fired: [{ kind: 'flow', name: 'Case after create', when: 'before', flow: deleted }],
      },
    ]);
  });

  it('says of a trigger whether it runs before the write, after it or both, write by write', () => {
    const byWrite = automationByWrite(
      object({
        triggers: [
          {
            name: 'CaseTrigger',
            events: ['beforeInsert', 'afterInsert', 'afterUpdate', 'beforeDelete'],
          },
        ],
      }),
    );
    expect(byWrite).toEqual([
      {
        write: 'insert',
        fired: [{ kind: 'trigger', name: 'CaseTrigger', when: 'beforeAndAfter' }],
      },
      { write: 'update', fired: [{ kind: 'trigger', name: 'CaseTrigger', when: 'after' }] },
      { write: 'delete', fired: [{ kind: 'trigger', name: 'CaseTrigger', when: 'before' }] },
    ]);
  });

  it('leaves out a trigger that runs only on an undelete, which no run makes', () => {
    expect(
      automationByWrite(
        object({ triggers: [{ name: 'CaseUndelete', events: ['afterUndelete'] }] }),
      ),
    ).toEqual([]);
  });

  it('orders a write as the platform runs it: flows before the save, triggers, flows after it', () => {
    const after = flow({ label: 'After' });
    const before = flow({ label: 'Before', timing: 'beforeSave' });
    const [insert] = automationByWrite(
      object({
        flows: [after, before],
        triggers: [{ name: 'Trigger', events: ['beforeInsert'] }],
      }),
    );
    expect(insert.fired.map((fired) => fired.name)).toEqual(['Before', 'Trigger', 'After']);
  });

  it('lists nothing for an object that runs nothing', () => {
    expect(automationByWrite(object())).toEqual([]);
  });

  it('runs the workflow rules and the processes after the triggers and before the flows after the save', () => {
    const afterFlow = flow({ label: 'After flow' });
    const rule = flow({ apiName: 'Case_Rule', label: 'Case rule', startsOn: 'createAndUpdate' });
    const process = flow({ apiName: 'Case_Process', label: 'Case process' });
    const byWrite = automationByWrite(
      object({
        flows: [afterFlow],
        triggers: [{ name: 'CaseTrigger', events: ['afterInsert'] }],
        processes: [process],
        workflowRules: [rule],
      }),
    );
    expect(byWrite).toEqual([
      {
        write: 'insert',
        fired: [
          { kind: 'trigger', name: 'CaseTrigger', when: 'after' },
          { kind: 'workflowRule', name: 'Case rule', when: 'after', flow: rule },
          { kind: 'process', name: 'Case process', when: 'after', flow: process },
          { kind: 'flow', name: 'After flow', when: 'after', flow: afterFlow },
        ],
      },
      {
        write: 'update',
        fired: [{ kind: 'workflowRule', name: 'Case rule', when: 'after', flow: rule }],
      },
    ]);
  });

  it('marks quiet what a permission held by the user the run writes as keeps from doing anything', () => {
    const quiet = flow({ permissions: [{ name: 'Load_Data', bypass: true, held: true }] });
    const loud = flow({
      label: 'Loud',
      permissions: [
        { name: 'Load_Data', bypass: true, held: false },
        { name: 'Run_Sync', bypass: false, held: true },
      ],
    });
    const [insert] = automationByWrite(object({ flows: [quiet, loud] }));
    expect(insert.fired.map((fired) => [fired.name, fired.keptQuiet ?? false])).toEqual([
      ['Case after create', true],
      ['Loud', false],
    ]);
  });
});

describe('emailsPerInsertOf', () => {
  it('counts the emails each inserted record makes the target send, per object and daily limit', () => {
    const welcome = flow({
      label: 'Contact welcome',
      messages: [
        { kind: 'email', name: 'Send welcome', limit: 'SingleEmail' },
        { kind: 'email', name: 'Send follow up', limit: 'SingleEmail' },
        { kind: 'email', name: 'Alert owner', limit: 'DailyWorkflowEmails' },
        { kind: 'notification', name: 'Notify owner' },
      ],
    });
    const onUpdate = flow({
      label: 'Contact changed',
      startsOn: 'update',
      messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
    });

    expect(
      emailsPerInsertOf({
        objects: [object({ objectApiName: 'Contact', flows: [welcome, onUpdate] })],
      }),
    ).toEqual([
      { objectApiName: 'Contact', limit: 'SingleEmail', perRecord: 2, sentBy: ['Contact welcome'] },
      {
        objectApiName: 'Contact',
        limit: 'DailyWorkflowEmails',
        perRecord: 1,
        sentBy: ['Contact welcome'],
      },
    ]);
  });

  it("counts nothing of a flow a bypass the run's user holds keeps quiet", () => {
    const quiet = flow({
      permissions: [{ name: 'Skip', bypass: true, held: true }],
      messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
    });

    expect(emailsPerInsertOf({ objects: [object({ flows: [quiet] })] })).toEqual([]);
  });
});

describe('emailsPerWriteOf', () => {
  it('counts the emails each record a write updates or deletes makes the target send, as an insert’s are counted', () => {
    const onUpdate = flow({
      label: 'Contact changed',
      startsOn: 'update',
      messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
    });
    const onBoth = flow({
      label: 'Contact saved',
      startsOn: 'createAndUpdate',
      messages: [{ kind: 'email', name: 'Alert owner', limit: 'DailyWorkflowEmails' }],
    });
    const automation = {
      objects: [object({ objectApiName: 'Contact', flows: [onUpdate, onBoth] })],
    };

    expect(emailsPerWriteOf(automation, 'update')).toEqual([
      { objectApiName: 'Contact', limit: 'SingleEmail', perRecord: 1, sentBy: ['Contact changed'] },
      {
        objectApiName: 'Contact',
        limit: 'DailyWorkflowEmails',
        perRecord: 1,
        sentBy: ['Contact saved'],
      },
    ]);
    expect(emailsPerWriteOf(automation, 'insert')).toEqual(emailsPerInsertOf(automation));
    expect(emailsPerWriteOf(automation, 'delete')).toEqual([]);
    // No flow starts on an undelete.
    expect(emailsPerWriteOf(automation, 'undelete')).toEqual([]);
  });
});

describe('emailSendersOf', () => {
  const inserts = (_object: string, write: ForgeAutomationWrite): boolean => write === 'insert';
  /** What still runs of a read with no mute, as every gate takes it before it asks. */
  const sendersOf = (
    objects: ForgeTargetObjectAutomation[],
    writes?: (objectApiName: string, write: ForgeAutomationWrite) => boolean,
    options: { applyAssignmentRules?: boolean } = {},
  ) => {
    const read = { objects };
    return emailSendersOf(stillRunningOf(read, undefined, writes), { ...options, writes });
  };

  it('counts a Send Email, an email alert, a definition not read and a package’s flow, each with why', () => {
    const contact = object({
      objectApiName: 'Contact',
      flows: [
        flow({
          label: 'Welcome email',
          messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
        }),
        flow({ label: 'Past the bound', apiName: 'Past_The_Bound', condition: 'notRead' }),
        flow({ label: 'Packaged', apiName: 'pkg__Packaged', condition: 'unreadable' }),
      ],
      workflowRules: [
        flow({
          label: 'Welcome rule',
          apiName: 'Welcome_Rule',
          messages: [{ kind: 'email', name: 'Alert owner', limit: 'DailyWorkflowEmails' }],
        }),
      ],
    });

    expect(sendersOf([contact], inserts)).toEqual([
      { objectApiName: 'Contact', kind: 'workflowRule', name: 'Welcome rule', why: 'email' },
      { objectApiName: 'Contact', kind: 'flow', name: 'Welcome email', why: 'email' },
      { objectApiName: 'Contact', kind: 'flow', name: 'Past the bound', why: 'notRead' },
      {
        objectApiName: 'Contact',
        kind: 'flow',
        name: 'Packaged',
        why: 'notRead',
        hiddenByPackage: 'pkg',
      },
    ]);
  });

  it('names the package that hides a definition: the one the read found, or the namespace of its name', () => {
    const named = [
      flow({ condition: 'unreadable', hiddenByPackage: 'shelter_kit' }),
      flow({ condition: 'unreadable', apiName: 'pkg__Packaged' }),
      // Refused for another reason, past the bound, or read.
      flow({ condition: 'unreadable', apiName: 'Refused' }),
      flow({ condition: 'notRead', apiName: 'pkg__Past_The_Bound' }),
      flow({ apiName: 'pkg__Template' }),
    ];
    expect(named.map(hidingPackageOf)).toEqual([
      'shelter_kit',
      'pkg',
      undefined,
      undefined,
      undefined,
    ]);
    expect(named.map(hidingPackageOf).map(hiddenBy)).toEqual([
      { hiddenByPackage: 'shelter_kit' },
      { hiddenByPackage: 'pkg' },
      {},
      {},
      {},
    ]);
  });

  it('counts a flow another calls whose definition was not read, under its own name, beside what the caller sends', () => {
    const calling = flow({
      label: 'On contact',
      messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
      callsUnread: [{ name: 'Remind', hiddenByPackage: 'pkg' }],
    });
    const quiet = flow({ label: 'Plain', callsUnread: [{ name: 'Remind' }, { name: 'Gone' }] });
    const contact = object({ objectApiName: 'Contact', flows: [calling, quiet] });

    expect(sendersOf([contact], inserts)).toEqual([
      { objectApiName: 'Contact', kind: 'flow', name: 'On contact', why: 'email' },
      {
        objectApiName: 'Contact',
        kind: 'flow',
        name: 'Remind',
        why: 'notRead',
        hiddenByPackage: 'pkg',
      },
      { objectApiName: 'Contact', kind: 'flow', name: 'Gone', why: 'notRead' },
    ]);
    expect([calling, quiet, flow({ condition: 'notRead' }), flow({})].map(notAllRead)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it('counts no Apex trigger, no flow before the save left unread, and nothing that sends no email', () => {
    const contact = object({
      objectApiName: 'Contact',
      triggers: [{ name: 'ContactTrigger', events: ['afterInsert'] }],
      flows: [
        flow({ label: 'Defaults', timing: 'beforeSave', condition: 'notRead' }),
        flow({
          label: 'Notify owner',
          messages: [{ kind: 'notification', name: 'Bell' }],
        }),
        flow({ label: 'Plain', condition: 'read' }),
      ],
    });

    expect(sendersOf([contact], inserts)).toEqual([]);
  });

  it('counts a flow left unread that runs before a delete, which may send, and nothing on an undelete', () => {
    const account = object({
      objectApiName: 'Account',
      triggers: [{ name: 'AccountUndelete', events: ['afterUndelete'] }],
      flows: [
        flow({
          label: 'Before delete',
          timing: 'beforeDelete',
          startsOn: 'delete',
          condition: 'unreadable',
        }),
      ],
    });

    expect(sendersOf([account], (_o, write) => write === 'delete')).toEqual([
      { objectApiName: 'Account', kind: 'flow', name: 'Before delete', why: 'notRead' },
    ]);
    expect(sendersOf([account], (_o, write) => write === 'undelete')).toEqual([]);
  });

  it('names a flow that fires on two writes the run makes once', () => {
    const both = flow({
      label: 'Contact saved',
      startsOn: 'createAndUpdate',
      messages: [{ kind: 'email', name: 'Alert owner', limit: 'DailyWorkflowEmails' }],
    });

    expect(sendersOf([object({ objectApiName: 'Contact', flows: [both] })])).toEqual([
      { objectApiName: 'Contact', kind: 'flow', name: 'Contact saved', why: 'email' },
    ]);
  });

  it('counts the assignment rules of the objects the run writes only when it applies them', () => {
    const cases = object({
      objectApiName: 'Case',
      assignmentRules: [{ name: 'Support queue' }],
    });
    const leads = object({ objectApiName: 'Lead', assignmentRules: [{ name: 'Lead routing' }] });
    const writesCases = (objectApiName: string, write: ForgeAutomationWrite): boolean =>
      objectApiName === 'Case' && write === 'insert';

    expect(sendersOf([cases, leads], writesCases, { applyAssignmentRules: true })).toEqual([
      { objectApiName: 'Case', kind: 'assignmentRule', name: 'Support queue', why: 'assignment' },
    ]);
    expect(sendersOf([cases, leads], writesCases)).toEqual([]);
    expect(sendersOf([cases, leads], writesCases, { applyAssignmentRules: false })).toEqual([]);
  });

  it('counts nothing a bypass the user holds keeps quiet, nor what the mute’s plan keeps quiet', () => {
    const welcome = (held: boolean): ForgeTargetFlow =>
      flow({
        label: 'Welcome email',
        permissions: [{ name: 'Skip_Welcome', bypass: true, held }],
        messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
      });
    const quiet = { objects: [object({ objectApiName: 'Contact', flows: [welcome(true)] })] };
    expect(emailSendersOf(stillRunningOf(quiet, undefined, inserts))).toEqual([]);

    const read = {
      objects: [object({ objectApiName: 'Contact', flows: [welcome(false)] })],
      bypassGrants: [
        {
          permission: 'Skip_Welcome',
          permissionSets: [{ name: 'Skip_All', label: 'Skip all', grants: 1 }],
        },
      ],
    };
    expect(emailSendersOf(stillRunningOf(read, undefined, inserts))).toHaveLength(1);
    expect(emailSendersOf(stillRunningOf(read, mutePlanOf(read, inserts), inserts))).toEqual([]);
  });
});

describe('bypassPermissionsOf', () => {
  it('names each permission that keeps a flow quiet once, in name order', () => {
    const automation = {
      objects: [
        object({
          flows: [
            flow({ permissions: [{ name: 'Case_BypassFlow', bypass: true }] }),
            flow({
              permissions: [
                { name: 'Bypass_All', bypass: true },
                { name: 'Case_BypassFlow', bypass: true },
              ],
            }),
          ],
        }),
        object({
          objectApiName: 'Contact',
          flows: [flow({ permissions: [{ name: 'Bypass_All', bypass: true }] })],
        }),
      ],
    };
    expect(bypassPermissionsOf(automation)).toEqual(['Bypass_All', 'Case_BypassFlow']);
  });

  it('leaves out a permission a start condition names without keeping the flow quiet for it', () => {
    // `{!$Permission.Run_Sync}` alone starts the flow for the users who hold
    // it: assigning it would make the flow fire, not keep it quiet.
    const automation = {
      objects: [object({ flows: [flow({ permissions: [{ name: 'Run_Sync', bypass: false }] })] })],
    };
    expect(bypassPermissionsOf(automation)).toEqual([]);
  });

  it('names the permissions that keep a process or a workflow rule quiet too', () => {
    const automation = {
      objects: [
        object({
          processes: [flow({ permissions: [{ name: 'Skip_Processes', bypass: true }] })],
          workflowRules: [flow({ permissions: [{ name: 'Skip_Rules', bypass: true }] })],
        }),
      ],
    };
    expect(bypassPermissionsOf(automation)).toEqual(['Skip_Processes', 'Skip_Rules']);
  });
});

describe('heldBypassPermissionsOf', () => {
  it('names the bypass permissions the user the run writes as holds, and no other', () => {
    const automation = {
      objects: [
        object({
          flows: [
            flow({
              permissions: [
                { name: 'Load_Data', bypass: true, held: true },
                { name: 'Bypass_All', bypass: true, held: false },
                { name: 'Run_Sync', bypass: false, held: true },
              ],
            }),
          ],
          workflowRules: [flow({ permissions: [{ name: 'Skip_Rules', bypass: true }] })],
        }),
      ],
    };
    expect(heldBypassPermissionsOf(automation)).toEqual(['Load_Data']);
  });
});

describe('blindedBy', () => {
  it('is blinded by a part read whole, not by one read item by item', () => {
    expect(blindedBy([{ part: 'workflowRules', reason: 'x' }])).toBe(true);
    expect(blindedBy([{ part: 'flows', reason: 'x' }])).toBe(true);
    expect(
      blindedBy([
        { part: 'conditions', reason: 'x' },
        { part: 'definitions', reason: 'x' },
        { part: 'userPermissions', reason: 'x' },
      ]),
    ).toBe(false);
    expect(blindedBy([])).toBe(false);
  });
});

describe('firedOnInsert', () => {
  it('counts the flows and the triggers that fire as the run inserts, and nothing else', () => {
    const automation = {
      objects: [
        object({
          flows: [
            flow(),
            flow({ startsOn: 'createAndUpdate', timing: 'beforeSave' }),
            flow({ startsOn: 'update' }),
            flow({ startsOn: 'delete', timing: 'beforeDelete' }),
          ],
          triggers: [
            { name: 'CaseTrigger', events: ['beforeInsert', 'afterInsert'] },
            { name: 'CaseUpdate', events: ['afterUpdate'] },
          ],
        }),
        object({ objectApiName: 'Contact', flows: [flow()] }),
      ],
    };
    // Two flows and a trigger on Case, a flow on Contact.
    expect(firedOnInsert(automation)).toBe(4);
  });

  it('counts none when nothing fires on an insert', () => {
    expect(firedOnInsert({ objects: [object({ flows: [flow({ startsOn: 'update' })] })] })).toBe(0);
  });

  it('counts the processes and the workflow rules of an insert, and not what is kept quiet for the run', () => {
    const automation = {
      objects: [
        object({
          flows: [flow({ permissions: [{ name: 'Load_Data', bypass: true, held: true }] })],
          processes: [flow({ label: 'Case process' })],
          workflowRules: [
            flow({ label: 'Case rule', startsOn: 'createAndUpdate' }),
            flow({ label: 'Case edit rule', startsOn: 'update' }),
          ],
        }),
      ],
    };
    // The process and the rule of an insert; the flow is quiet for this run.
    expect(firedOnInsert(automation)).toBe(2);
  });
});

describe('bypassAssignmentsOf', () => {
  const grants = {
    bypassGrants: [
      {
        permission: 'Bypass_Flows',
        permissionSets: [
          { name: 'Bypass_Automation', label: 'Bypass automation', grants: 1 },
          { name: 'Integration_User', label: 'Integration user', grants: 140 },
        ],
      },
      { permission: 'Skip_Rules', permissionSets: [] },
    ],
  };

  it('gives the smallest permission set that holds a bypass, and the others after it', () => {
    expect(bypassAssignmentsOf(grants, ['Bypass_Flows'])).toEqual([
      {
        permission: 'Bypass_Flows',
        permissionSet: { name: 'Bypass_Automation', label: 'Bypass automation', grants: 1 },
        others: [{ name: 'Integration_User', label: 'Integration user', grants: 140 }],
      },
    ]);
  });

  it('gives no permission set for a bypass none holds', () => {
    expect(bypassAssignmentsOf(grants, ['Skip_Rules'])).toEqual([
      { permission: 'Skip_Rules', others: [] },
    ]);
  });

  it('says nothing of a bypass whose permission sets were not looked up', () => {
    expect(bypassAssignmentsOf(grants, ['Never_Read'])).toEqual([]);
    expect(bypassAssignmentsOf({}, ['Bypass_Flows'])).toEqual([]);
  });

  it('matches a bypass whatever its case', () => {
    expect(bypassAssignmentsOf(grants, ['bypass_flows'])[0]?.permissionSet?.name).toBe(
      'Bypass_Automation',
    );
  });
});

describe('assignPermsetCommand', () => {
  it('writes the Salesforce CLI command that assigns the permission set to the user', () => {
    expect(assignPermsetCommand('Bypass_Automation', 'TARGET-DEV', 'user@example.com.dev')).toBe(
      'sf org assign permset --name Bypass_Automation --target-org TARGET-DEV ' +
        '--on-behalf-of user@example.com.dev',
    );
  });

  it('keeps a namespaced permission set under its prefix, as the CLI reads it', () => {
    expect(assignPermsetCommand('ns__Bypass', 'dev', 'u@example.com')).toContain(
      '--name ns__Bypass ',
    );
  });

  it('quotes a word a shell would split or expand', () => {
    expect(assignPermsetCommand('Bypass', 'My dev org', 'u@example.com')).toContain(
      '--target-org "My dev org" ',
    );
    expect(assignPermsetCommand('Bypass', 'a$b', 'u@example.com')).toContain(
      '--target-org "a\\$b" ',
    );
  });
});

describe('removalRisksOf', () => {
  const beforeDelete = flow({ label: 'Case guard', startsOn: 'delete', timing: 'beforeDelete' });

  it('names the flows before a delete and the triggers on one, a package trigger apart', () => {
    const automation = {
      objectsRead: ['Account', 'Case'],
      objects: [
        object({
          flows: [flow(), beforeDelete],
          triggers: [
            { name: 'CaseDelete', events: ['beforeDelete'] },
            { name: 'pkg.CaseAudit', events: ['afterDelete', 'afterInsert'] },
            { name: 'CaseInsert', events: ['beforeInsert'] },
          ],
        }),
      ],
    };

    expect(removalRisksOf(automation)).toEqual([
      { objectApiName: 'Case', kind: 'flow', name: 'Case guard' },
      { objectApiName: 'Case', kind: 'trigger', name: 'CaseDelete' },
      { objectApiName: 'Case', kind: 'packageTrigger', name: 'pkg.CaseAudit' },
    ]);
  });

  it('names the objects whose records lock the rows under them past Draft', () => {
    expect(
      removalRisksOf({ objectsRead: ['Account', 'Order', 'OrderItem', 'Contract'], objects: [] }),
    ).toEqual([
      { objectApiName: 'Order', kind: 'lock' },
      { objectApiName: 'Contract', kind: 'lock' },
    ]);
  });

  it('leaves out an object the run no longer writes, and a flow kept quiet for its user', () => {
    const quiet = flow({
      ...beforeDelete,
      label: 'Quiet guard',
      permissions: [{ name: 'Load_Data', bypass: true, held: true }],
    });
    const automation = {
      objectsRead: ['Case', 'Order'],
      objects: [object({ flows: [quiet] })],
    };

    expect(removalRisksOf(automation)).toEqual([{ objectApiName: 'Order', kind: 'lock' }]);
    expect(removalRisksOf(automation, new Set(['Order']))).toEqual([]);
  });

  it('names nothing when nothing runs on a delete and nothing locks', () => {
    expect(
      removalRisksOf({
        objectsRead: ['Case'],
        objects: [object({ flows: [flow()], triggers: [{ name: 'T', events: ['afterInsert'] }] })],
      }),
    ).toEqual([]);
  });
});

describe('firedOnWriteOf, on an undelete', () => {
  it('fires the triggers that run after an undelete, after it', () => {
    const automation = {
      objects: [
        object({
          triggers: [
            { name: 'CaseAll', events: ['beforeInsert', 'afterDelete', 'afterUndelete'] },
            { name: 'CaseRestore', events: ['afterUndelete'] },
          ],
        }),
      ],
    };
    expect(firedOnWriteOf(automation, 'undelete')).toEqual([
      { objectApiName: 'Case', write: 'undelete', kind: 'trigger', name: 'CaseAll', when: 'after' },
      {
        objectApiName: 'Case',
        write: 'undelete',
        kind: 'trigger',
        name: 'CaseRestore',
        when: 'after',
      },
    ]);
  });

  it('fires no flow, process or workflow rule, whatever save or delete starts them', () => {
    const automation = {
      objects: [
        object({
          flows: [
            flow({ startsOn: 'createAndUpdate' }),
            flow({ apiName: 'Guard', timing: 'beforeDelete', startsOn: 'delete' }),
          ],
          processes: [flow({ apiName: 'Case_Process', label: 'Case process' })],
          workflowRules: [flow({ apiName: 'Case_Rule', startsOn: 'createAndUpdate' })],
          triggers: [{ name: 'CaseSave', events: ['beforeInsert', 'afterUpdate', 'beforeDelete'] }],
        }),
      ],
    };
    expect(firedOnWriteOf(automation, 'undelete')).toEqual([]);
  });
});

describe('firedOnRemovalStepsOf', () => {
  const afterUpdate = flow({
    apiName: 'Account_Update',
    label: 'Account update',
    startsOn: 'update',
  });
  const automation = {
    objects: [
      object({
        objectApiName: 'Account',
        flows: [afterUpdate],
        triggers: [{ name: 'AccountRestore', events: ['afterUndelete'] }],
      }),
      object({
        objectApiName: 'Order',
        flows: [flow({ apiName: 'Order_Update', label: 'Order update', startsOn: 'update' })],
        triggers: [{ name: 'OrderGuard', events: ['beforeDelete'] }],
      }),
      object({
        objectApiName: 'Case',
        triggers: [{ name: 'CaseAll', events: ['afterUpdate', 'afterDelete', 'afterUndelete'] }],
      }),
    ],
  };

  it('lists what fires step by step, as the removal writes: brought back, given back, set to Draft, deleted', () => {
    expect(
      firedOnRemovalStepsOf(automation, {
        bringBack: ['Account'],
        giveBack: ['Account'],
        setToDraft: ['Order'],
        delete: ['Order'],
      }),
    ).toEqual([
      {
        step: 'bringBack',
        objectApiName: 'Account',
        write: 'undelete',
        kind: 'trigger',
        name: 'AccountRestore',
        when: 'after',
      },
      {
        step: 'giveBack',
        objectApiName: 'Account',
        write: 'update',
        kind: 'flow',
        name: 'Account update',
        when: 'after',
      },
      {
        step: 'setToDraft',
        objectApiName: 'Order',
        write: 'update',
        kind: 'flow',
        name: 'Order update',
        when: 'after',
      },
      {
        step: 'delete',
        objectApiName: 'Order',
        write: 'delete',
        kind: 'trigger',
        name: 'OrderGuard',
        when: 'before',
      },
    ]);
  });

  it('fires each write only on the objects whose records that step writes', () => {
    // Case's records are only brought back: its update and its delete do not run.
    expect(
      firedOnRemovalStepsOf(automation, { bringBack: ['Case'], delete: ['Order'] }).map(
        (fired) => `${fired.step} ${fired.objectApiName} ${fired.name}`,
      ),
    ).toEqual(['bringBack Case CaseAll', 'delete Order OrderGuard']);
  });

  it('lists nothing for a removal that writes nothing', () => {
    expect(firedOnRemovalStepsOf(automation, {})).toEqual([]);
  });

  it('fires what runs on insert as a rewind makes records again, after it brings back and before it gives back', () => {
    const made = {
      objects: [
        object({
          objectApiName: 'Account',
          flows: [flow({ apiName: 'Account_New', label: 'Account new', startsOn: 'create' })],
          triggers: [{ name: 'AccountRestore', events: ['afterUndelete', 'beforeInsert'] }],
        }),
      ],
    };
    expect(
      firedOnRemovalStepsOf(made, { bringBack: ['Account'], recreate: ['Account'] }).map(
        (fired) => `${fired.step} ${fired.write} ${fired.name}`,
      ),
    ).toEqual([
      'bringBack undelete AccountRestore',
      // The trigger, then the flow after the save, as the platform runs them.
      'recreate insert AccountRestore',
      'recreate insert Account new',
    ]);
  });

  it('leaves the steps of a Forge removal as it fired them: the drafted, then every delete', () => {
    const steps = firedOnRemovalStepsOf(automation, {
      setToDraft: ['Order'],
      delete: ['Account', 'Order', 'Case'],
    });
    expect(steps.map(({ step: _step, ...fired }) => fired)).toEqual(
      firedOnRemovalOf(automation, ['Order']),
    );
  });
});

describe('removalStepsWithSweep', () => {
  it('counts what a sweep deletes among the removal’s deletes, and in no other step', () => {
    const steps = removalStepsWithSweep(
      { bringBack: ['Case'], setToDraft: ['Order'], delete: ['Order', 'Account'] },
      ['Asset', 'Account'],
    );

    expect(steps).toEqual({
      bringBack: ['Case'],
      setToDraft: ['Order'],
      delete: ['Order', 'Account', 'Asset'],
    });
    expect(removalStepsWrites(steps)('Asset', 'delete')).toBe(true);
    expect(removalStepsWrites(steps)('Asset', 'update')).toBe(false);
  });

  it('gives a removal that deletes nothing of the run the sweep’s deletes', () => {
    expect(removalStepsWithSweep({ giveBack: ['Contact'] }, ['Task']).delete).toEqual(['Task']);
  });

  it('leaves the steps as they are without a sweep', () => {
    const steps = { delete: ['Account'] };
    expect(removalStepsWithSweep(steps, [])).toBe(steps);
  });
});

describe('sweepTakenObjects', () => {
  const FOUND = {
    found: [
      {
        objectApiName: 'Task',
        count: 2,
        names: [],
        classes: { made: 1, madeOver: 0, late: 1, untied: 0 },
      },
      {
        objectApiName: 'Asset',
        count: 1,
        names: [],
        classes: { made: 0, madeOver: 1, late: 0, untied: 0 },
      },
      {
        objectApiName: 'Event',
        count: 1,
        names: [],
        classes: { made: 0, madeOver: 0, late: 1, untied: 0 },
      },
      {
        objectApiName: 'Note',
        count: 1,
        names: [],
        classes: { made: 0, madeOver: 0, late: 0, untied: 1 },
      },
      { objectApiName: 'FeedItem', count: 10_000, names: [], overBound: true as const },
    ],
    untied: { objects: [{ objectApiName: 'Note', count: 1 }] },
  };

  it('names what it ties to the run, and no object past the bound', () => {
    expect(sweepTakenObjects(FOUND, {})).toEqual(['Task', 'Asset']);
  });

  it('adds what came late, and what is tied to nothing, each when asked', () => {
    expect(sweepTakenObjects(FOUND, { sweepLate: true })).toEqual(['Task', 'Asset', 'Event']);
    expect(sweepTakenObjects(FOUND, { sweepUntied: true })).toEqual(['Task', 'Asset', 'Note']);
  });

  it('leaves out what is tied to nothing, or came late, while that is refused, and everything of a sweep refused', () => {
    const untied = { objects: FOUND.untied.objects, refusal: 'Hand work, likely.' };
    expect(sweepTakenObjects({ ...FOUND, untied }, { sweepUntied: true })).toEqual([
      'Task',
      'Asset',
    ]);
    expect(
      sweepTakenObjects({ ...FOUND, lateRefusal: 'A run named by none.' }, { sweepLate: true }),
    ).toEqual(['Task', 'Asset']);
    expect(sweepTakenObjects({ ...FOUND, refusal: 'No window.' }, {})).toEqual([]);
  });
});

describe('removalStepsBypassesOf', () => {
  const bypassed = (name: string, startsOn: ForgeTargetFlow['startsOn']): ForgeTargetFlow =>
    flow({
      apiName: name,
      label: name,
      startsOn,
      ...(startsOn === 'delete' ? { timing: 'beforeDelete' as const } : {}),
      permissions: [{ name: `Skip_${name}`, bypass: true, held: false }],
    });
  const automation = {
    objects: [
      object({
        objectApiName: 'Account',
        flows: [bypassed('OnUpdate', 'update'), bypassed('OnDelete', 'delete')],
      }),
    ],
  };

  it('names the bypasses of what the steps that write an object fire, and no other', () => {
    expect(removalStepsBypassesOf(automation, { giveBack: ['Account'] })).toEqual([
      'Skip_OnUpdate',
    ]);
    expect(removalStepsBypassesOf(automation, { delete: ['Account'] })).toEqual(['Skip_OnDelete']);
    expect(removalStepsBypassesOf(automation, { bringBack: ['Account'] })).toEqual([]);
  });

  it('names what a Forge removal names for the same steps', () => {
    expect(
      removalStepsBypassesOf(automation, { setToDraft: ['Account'], delete: ['Account'] }),
    ).toEqual(removalBypassesOf(automation, ['Account']));
  });
});
