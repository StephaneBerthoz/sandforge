import { describe, expect, it, vi } from 'vitest';
import type { ForgeTargetAutomation, ForgeTargetFlow } from '@sandforge/shared';
import { seedEmailEstimates } from '@sandforge/shared';
import {
  readSeedAutomation,
  seedAutomationLines,
  seedAutomationPreview,
  seedEmailGate,
  type SeedAutomationRead,
} from './seedAutomation.js';
import { seedWritesOfObjects } from './seedFit.js';
import { HIDDEN_FLOW_LABEL, HIDING_PACKAGE, readHiddenFlowOn } from '../../test/hiddenFlowOrg.js';

/** A flow of the target that runs after a contact is saved. */
function contactFlow(overrides: Partial<ForgeTargetFlow>): ForgeTargetFlow {
  return {
    apiName: 'Flow',
    label: 'Flow',
    timing: 'afterSave',
    startsOn: 'create',
    condition: 'read',
    permissions: [],
    ...overrides,
  };
}

/**
 * What a Developer Edition runs as contacts are created: a flow that emails
 * each one twice — once in the save, once after it — unless its user holds a
 * bypass; a workflow rule that emails each one; a flow that opens a task.
 */
function trapAutomation(
  options: { held?: boolean; ruleBypass?: boolean } = {},
): ForgeTargetAutomation {
  const bypass = { name: 'Trap_Bypass_Flow', bypass: true, held: options.held ?? false };
  return {
    objectsRead: ['Account', 'Contact', 'Case'],
    objects: [
      {
        objectApiName: 'Contact',
        flows: [
          contactFlow({
            apiName: 'Welcome_Email',
            label: 'Welcome Email',
            permissions: [bypass],
            paths: [{ kind: 'async' }],
            messages: [
              { kind: 'email', name: 'Send Welcome Email', limit: 'SingleEmail' },
              { kind: 'email', name: 'Send Follow Up Email', limit: 'SingleEmail' },
            ],
          }),
          contactFlow({ apiName: 'Follow_Up_Task', label: 'Follow Up Task', creates: ['Task'] }),
        ],
        triggers: [],
        workflowRules: [
          contactFlow({
            apiName: 'Contact_Welcome',
            label: 'Contact_Welcome',
            permissions: options.ruleBypass ? [bypass] : [],
            messages: [{ kind: 'email', name: 'Contact_Alert', limit: 'DailyWorkflowEmails' }],
          }),
        ],
      },
    ],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    bypassGrants: options.held
      ? []
      : [
          {
            permission: 'Trap_Bypass_Flow',
            permissionSets: [
              { name: 'Trap_Bypass', label: 'Trap Bypass', grants: 2 },
              { name: 'Admin_Extras', label: 'Admin Extras', grants: 40 },
            ],
          },
        ],
    requests: 7,
  };
}

/** A Developer Edition's daily email limits, its single emails untouched. */
const DE_LIMITS = {
  SingleEmail: { max: 15, remaining: 15 },
  DailyWorkflowEmails: { max: 8040, remaining: 8040 },
};

/** The CRM starter's counts, as the gallery shows them. */
const CRM_COUNTS = [
  { objectApiName: 'Account', recordCount: 25 },
  { objectApiName: 'Contact', recordCount: 75 },
  { objectApiName: 'Case', recordCount: 50 },
];

describe('seedAutomationPreview', () => {
  it('says what fires as each record is created, what it sends or creates, and the bypass that quiets it', () => {
    const preview = seedAutomationPreview(trapAutomation(), 'my-dev-org', DE_LIMITS);

    expect(preview.objects).toEqual([
      {
        objectApiName: 'Contact',
        entries: [
          {
            kind: 'workflowRule',
            name: 'Contact_Welcome',
            when: 'after',
            emails: 1,
            messages: [],
            creates: [],
            afterCommit: false,
            bypasses: [],
            keptQuiet: false,
            unread: false,
          },
          {
            kind: 'flow',
            name: 'Welcome Email',
            when: 'after',
            emails: 2,
            messages: [],
            creates: [],
            afterCommit: true,
            bypasses: [{ name: 'Trap_Bypass_Flow', held: false }],
            keptQuiet: false,
            unread: false,
          },
          {
            kind: 'flow',
            name: 'Follow Up Task',
            when: 'after',
            emails: 0,
            messages: [],
            creates: ['Task'],
            afterCommit: false,
            bypasses: [],
            keptQuiet: false,
            unread: false,
          },
        ],
      },
    ]);
    // As the trap Developer Edition took them, a contact at a time: the rule's
    // alert one single and one workflow email, the flow's two single emails
    // two of each.
    expect(preview.emailsPerRecord).toEqual([
      {
        objectApiName: 'Contact',
        limit: 'DailyWorkflowEmails',
        perRecord: 3,
        sentBy: ['Contact_Welcome', 'Welcome Email'],
      },
      {
        objectApiName: 'Contact',
        limit: 'SingleEmail',
        perRecord: 3,
        sentBy: ['Welcome Email', 'Contact_Welcome'],
        alertsAmong: true,
      },
    ]);
    expect(preview).toMatchObject({
      org: 'my-dev-org',
      objectsRead: ['Account', 'Contact', 'Case'],
      limits: DE_LIMITS,
      alertsAsSingle: true,
      bypasses: [{ permission: 'Trap_Bypass_Flow', permissionSet: 'Trap_Bypass' }],
      bypassesHeld: [],
      unread: [],
      blinded: false,
      conditionsNotRead: 0,
    });
  });

  it('plans the mute as the run does, and counts the emails that still go out while it holds', () => {
    const preview = seedAutomationPreview(trapAutomation(), 'my-dev-org', DE_LIMITS);

    expect(preview.mute?.assign.map((set) => set.permissionSet)).toEqual(['Trap_Bypass']);
    expect(preview.mute?.silenced.map((entry) => entry.name)).toEqual(['Welcome Email']);
    // The workflow rule's alert still goes out: counted once a contact against both limits.
    expect(preview.emailsPerRecordMuted?.map((e) => [e.limit, e.perRecord, e.sentBy])).toEqual([
      ['DailyWorkflowEmails', 1, ['Contact_Welcome']],
      ['SingleEmail', 1, ['Contact_Welcome']],
    ]);
    // Nothing to mute, neither.
    const held = seedAutomationPreview(trapAutomation({ held: true }), 'my-dev-org', DE_LIMITS);
    expect(held).not.toHaveProperty('mute');
    expect(held).not.toHaveProperty('emailsPerRecordMuted');
  });

  it('counts nothing a bypass the user holds keeps quiet', () => {
    const preview = seedAutomationPreview(
      trapAutomation({ held: true, ruleBypass: true }),
      'my-dev-org',
      DE_LIMITS,
    );
    expect(preview.emailsPerRecord).toEqual([]);
    expect(preview.bypassesHeld).toEqual(['Trap_Bypass_Flow']);
    expect(preview.bypasses).toEqual([]);
    expect(preview.objects[0].entries.filter((e) => e.keptQuiet).map((e) => e.name)).toEqual([
      'Contact_Welcome',
      'Welcome Email',
    ]);
    expect(preview).not.toHaveProperty('limits');
  });

  it('keeps why the limits could not be read, and counts the alerts as workflow emails then', () => {
    const preview = seedAutomationPreview(trapAutomation(), 'my-dev-org', {
      unread: 'INSUFFICIENT_ACCESS',
    });
    expect(preview.limitsUnread).toBe('INSUFFICIENT_ACCESS');
    expect(preview.alertsAsSingle).toBe(false);
    expect(preview.emailsPerRecord.map((e) => [e.limit, e.perRecord])).toEqual([
      ['DailyWorkflowEmails', 1],
      ['SingleEmail', 2],
    ]);
  });

  it('says a part the org refused, and that nothing found then says nothing', () => {
    const preview = seedAutomationPreview(
      {
        ...trapAutomation(),
        objects: [],
        unread: [{ part: 'flows', reason: 'INSUFFICIENT_ACCESS' }],
      },
      'my-dev-org',
      {},
    );
    expect(preview).toMatchObject({
      objects: [],
      unread: [{ part: 'flows', reason: 'INSUFFICIENT_ACCESS' }],
      blinded: true,
    });
  });
});

describe('readSeedAutomation', () => {
  it('reads the limits only when a record sends emails', async () => {
    const readLimits = vi.fn(async () => DE_LIMITS);
    const quiet = await readSeedAutomation({
      org: 'my-dev-org',
      objects: ['Account'],
      readAutomation: async () => ({ ...trapAutomation(), objects: [] }),
      readLimits,
    });
    expect(readLimits).not.toHaveBeenCalled();
    expect('preview' in quiet && quiet.preview.emailsPerRecord).toEqual([]);

    const sending = await readSeedAutomation({
      org: 'my-dev-org',
      objects: ['Contact'],
      readAutomation: async (objects) => ({ ...trapAutomation(), objectsRead: [...objects] }),
      readLimits,
    });
    expect(readLimits).toHaveBeenCalledOnce();
    expect('preview' in sending && sending.preview.limits).toEqual(DE_LIMITS);
  });

  it('says what may send and whether the org delivers it, read only when something may', async () => {
    const readDeliverability = vi.fn(async () => ({
      reading: { level: 'all' as const },
      requests: 1,
    }));
    const quiet = await readSeedAutomation({
      org: 'my-dev-org',
      objects: ['Account'],
      readAutomation: async () => ({ ...trapAutomation(), objects: [] }),
      readLimits: async () => DE_LIMITS,
      readDeliverability,
    });
    expect(readDeliverability).not.toHaveBeenCalled();
    expect('preview' in quiet && quiet.preview).not.toHaveProperty('deliverability');

    const sending = await readSeedAutomation({
      org: 'my-dev-org',
      objects: ['Contact'],
      readAutomation: async () => trapAutomation(),
      readLimits: async () => DE_LIMITS,
      readDeliverability,
    });
    expect(readDeliverability).toHaveBeenCalledOnce();
    expect('preview' in sending && sending.preview.deliverability).toMatchObject({
      reading: { level: 'all' },
      senders: expect.arrayContaining([
        expect.objectContaining({ objectApiName: 'Contact', name: 'Welcome Email', why: 'email' }),
      ]),
    });
  });

  it('counts the senders of what its inserts fire, not of what fires on an update it does not make', async () => {
    const onUpdate = trapAutomation();
    const contact = onUpdate.objects[0];
    if (contact === undefined) throw new Error('the trap automation has a Contact');
    const sending = await readSeedAutomation({
      org: 'my-dev-org',
      objects: ['Contact'],
      readAutomation: async () => ({
        ...onUpdate,
        objects: [
          {
            ...contact,
            flows: contact.flows.map((flow) => ({ ...flow, startsOn: 'update' as const })),
            workflowRules: [],
          },
        ],
      }),
      readLimits: async () => DE_LIMITS,
      readDeliverability: async () => ({ reading: { level: 'all' }, requests: 1 }),
    });

    expect('preview' in sending && sending.preview).not.toHaveProperty('deliverability');
  });

  it('plans no mute for a flow that starts on an update a seed does not make, and one for the article versions a scenario publishes', async () => {
    /** One flow a bypass keeps quiet, on an update of `objectApiName`. */
    const onUpdateOf = (objectApiName: string) => ({
      objectsRead: [objectApiName],
      objects: [
        {
          objectApiName,
          flows: [
            {
              apiName: 'On_update',
              label: 'On update',
              timing: 'afterSave' as const,
              startsOn: 'update' as const,
              condition: 'read' as const,
              permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
      bypassGrants: [
        {
          permission: 'Skip_Flows',
          permissionSets: [{ name: 'Skip_Flows_Set', label: 'Skip', grants: 1 }],
        },
      ],
    });
    const planOf = async (objectApiName: string, publishes?: boolean) => {
      const read = await readSeedAutomation({
        org: 'my-dev-org',
        objects: [objectApiName],
        readAutomation: async () => onUpdateOf(objectApiName),
        readLimits: async () => DE_LIMITS,
        ...(publishes === undefined
          ? {}
          : { writes: seedWritesOfObjects([objectApiName], publishes) }),
      });
      return 'preview' in read ? read.preview.mute : undefined;
    };

    expect(await planOf('Contact')).toBeUndefined();
    expect(await planOf('Contact', true)).toBeUndefined();
    // A template's seed inserts its articles and writes them no more.
    expect(await planOf('Knowledge__kav')).toBeUndefined();
    expect(await planOf('Knowledge__kav', false)).toBeUndefined();
    expect((await planOf('Knowledge__kav', true))?.assign).toHaveLength(1);
  });

  it('says what a run’s gate read as it is, reading nothing of its own', async () => {
    const readDeliverability = vi.fn(async () => ({
      reading: { level: 'all' as const },
      requests: 1,
    }));
    const said = { reading: { level: 'withheld' as const }, senders: [] };

    const read = await readSeedAutomation({
      org: 'my-dev-org',
      objects: ['Contact'],
      readAutomation: async () => trapAutomation(),
      readLimits: async () => DE_LIMITS,
      deliverability: said,
      readDeliverability,
    });

    expect(readDeliverability).not.toHaveBeenCalled();
    expect('preview' in read && read.preview.deliverability).toEqual(said);
  });

  it('says why when the automation or the limits could not be read, and never throws', async () => {
    expect(
      await readSeedAutomation({
        org: 'my-dev-org',
        objects: ['Contact'],
        readAutomation: async () => {
          throw new Error('Session expired or invalid');
        },
        readLimits: async () => DE_LIMITS,
      }),
    ).toEqual({ error: 'Session expired or invalid' });

    const read = await readSeedAutomation({
      org: 'my-dev-org',
      objects: ['Contact'],
      readAutomation: async () => trapAutomation(),
      readLimits: async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      },
    });
    expect('preview' in read && read.preview.limitsUnread).toBe('REQUEST_LIMIT_EXCEEDED');
  });
});

describe('seedEmailGate', () => {
  const read = (automation = trapAutomation(), limits: object = DE_LIMITS): SeedAutomationRead => ({
    preview: seedAutomationPreview(automation, 'my-dev-org', limits),
  });

  it('refuses the CRM starter on a Developer Edition whose contact automation emails each contact', () => {
    const gate = seedEmailGate(read(), CRM_COUNTS, 'my-dev-org');

    expect(gate.refusal).toBe(
      'The seed was refused before it wrote anything: its records would make my-dev-org send ' +
        'about 225 single emails (3 per Contact), 15 of 15 left today. Past what is left, a flow ' +
        'that sends in the save refuses its record (CANNOT_EXECUTE_FLOW_TRIGGER), and the ' +
        "org's own emails stop for the rest of the day. To seed it, lower the record counts, " +
        'set Contact to 0, turn off "Contact_Welcome" and "Welcome Email", or give the user the ' +
        'seed writes as the permission set Trap_Bypass, whose Trap_Bypass_Flow keeps "Welcome ' +
        'Email" quiet. Nothing was written.',
    );
    expect(gate.figures).toEqual({
      org: 'my-dev-org',
      limit: 'SingleEmail',
      emails: 225,
      remaining: 15,
      max: 15,
      objects: ['Contact'],
      senders: ['Contact_Welcome', 'Welcome Email'],
      bypasses: [
        { permission: 'Trap_Bypass_Flow', permissionSet: 'Trap_Bypass', quiets: ['Welcome Email'] },
      ],
    });
    expect(gate.unknown).toBeUndefined();
  });

  it('lets the seed through once its counts fit what is left', () => {
    const gate = seedEmailGate(
      read(),
      [
        { objectApiName: 'Account', recordCount: 25 },
        { objectApiName: 'Contact', recordCount: 5 },
      ],
      'my-dev-org',
    );
    expect(gate.refusal).toBeUndefined();
    expect(gate.checks.map((c) => [c.limit, c.emails, c.verdict])).toEqual([
      ['DailyWorkflowEmails', 15, 'fits'],
      ['SingleEmail', 15, 'fits'],
    ]);
  });

  it('counts the emails of both entries of an object the template gives twice', () => {
    const gate = seedEmailGate(
      read(),
      [
        { objectApiName: 'Contact', recordCount: 5 },
        { objectApiName: 'Contact', recordCount: 4 },
      ],
      'my-dev-org',
    );
    expect(gate.checks.map((c) => [c.limit, c.emails, c.verdict])).toEqual([
      ['DailyWorkflowEmails', 27, 'fits'],
      ['SingleEmail', 27, 'exceeds'],
    ]);
  });

  it('lets through a seed whose sender the user holds the bypass of', () => {
    const gate = seedEmailGate(
      read(trapAutomation({ held: true, ruleBypass: true })),
      CRM_COUNTS,
      'my-dev-org',
    );
    expect(gate).toEqual({ checks: [] });
  });

  it('warns and does not refuse when what the org has left could not be read', () => {
    const gate = seedEmailGate(
      read(trapAutomation(), { unread: 'INSUFFICIENT_ACCESS' }),
      CRM_COUNTS,
      'my-dev-org',
    );
    expect(gate.refusal).toBeUndefined();
    expect(gate.unknown).toEqual([
      'about 75 workflow emails, but what my-dev-org has left today could not be read (INSUFFICIENT_ACCESS)',
      'about 150 single emails, but what my-dev-org has left today could not be read (INSUFFICIENT_ACCESS)',
    ]);
  });

  it('says one email of a limit in the singular, past what is left and unread alike', () => {
    // A seed of one contact said "about 1 workflow emails".
    const one = [{ objectApiName: 'Contact', recordCount: 1 }];
    const unread = seedEmailGate(
      read(trapAutomation(), { unread: 'INSUFFICIENT_ACCESS' }),
      one,
      'my-dev-org',
    );
    expect(unread.unknown).toContain(
      'about 1 workflow email, but what my-dev-org has left today could not be read (INSUFFICIENT_ACCESS)',
    );

    // The workflow rule alone, which emails each contact once.
    const trap = trapAutomation();
    const ruleAlone = {
      ...trap,
      objects: trap.objects.map((object) => ({ ...object, flows: [] })),
    };
    const over = seedEmailGate(
      read(ruleAlone, {
        SingleEmail: { max: 15, remaining: 15 },
        DailyWorkflowEmails: { max: 8040, remaining: 0 },
      }),
      one,
      'my-dev-org',
    );
    expect(over.refusal).toContain('about 1 workflow email (1 per Contact), 0 of 8040 left today');
  });

  it('warns and does not refuse when the automation could not be read at all', () => {
    expect(seedEmailGate({ error: 'Session expired' }, CRM_COUNTS, 'my-dev-org')).toEqual({
      checks: [],
      unknown: [
        'what my-dev-org runs as these records are created could not be read (Session expired): ' +
          'the emails they make it send are not known',
      ],
    });
  });

  it('warns of a part of the automation it could not read, beside a refusal it can still make', () => {
    const automation = {
      ...trapAutomation(),
      unread: [{ part: 'triggers' as const, reason: 'INSUFFICIENT_ACCESS' }],
      conditionsNotRead: 2,
    };
    const gate = seedEmailGate(read(automation), CRM_COUNTS, 'my-dev-org');
    expect(gate.refusal).toContain('about 225 single emails');
    expect(gate.unknown).toEqual([
      'part of what my-dev-org runs could not be read: emails it sends may not be counted',
      '2 start condition(s) of my-dev-org not read: the emails of those flows are not counted',
    ]);
  });

  it('names a flow that calls one whose definition was not read, its emails not counted', () => {
    const automation = trapAutomation({ held: true, ruleBypass: true });
    automation.objects[0]?.flows.push(
      contactFlow({
        apiName: 'Partner_Notice',
        label: 'Partner Notice',
        callsUnread: [{ name: 'Remind' }],
      }),
    );
    expect(seedEmailGate(read(automation), CRM_COUNTS, 'my-dev-org').unknown).toEqual([
      'the emails of "Remind" (called by "Partner Notice") on Contact are not counted: what it ' +
        'does was not read',
    ]);
  });

  it('names the package that hides a flow, one that starts or one that is called, its emails not counted', async () => {
    // It said "what it does was not read" of a definition no user of the org
    // reads, and nothing of the package: a reader looked for a permission.
    const [hiding] = (await readHiddenFlowOn(['Contact'])).objects;
    const automation = trapAutomation({ held: true, ruleBypass: true });
    automation.objects[0]?.flows.push(
      ...(hiding?.flows ?? []),
      contactFlow({
        apiName: 'Partner_Notice',
        label: 'Partner Notice',
        callsUnread: [{ name: 'Remind', hiddenByPackage: HIDING_PACKAGE }],
      }),
    );

    expect(seedEmailGate(read(automation), CRM_COUNTS, 'my-dev-org').unknown).toEqual([
      `the emails of "${HIDDEN_FLOW_LABEL}" (hidden by the package ${HIDING_PACKAGE}) on Contact ` +
        `and "Remind" (hidden by the package ${HIDING_PACKAGE}, called by "Partner Notice") on ` +
        'Contact are not counted: what they do was not read',
    ]);
    const preview = seedAutomationPreview(automation, 'TGT', DE_LIMITS);
    const entries = preview.objects[0]?.entries ?? [];
    expect(entries.find((entry) => entry.name === HIDDEN_FLOW_LABEL)).toMatchObject({
      unread: true,
      hiddenByPackage: HIDING_PACKAGE,
    });
    expect(entries.find((entry) => entry.name === 'Partner Notice')).toMatchObject({
      unread: true,
      callsUnread: [{ name: 'Remind', hiddenByPackage: HIDING_PACKAGE }],
    });
    expect(entries.find((entry) => entry.name === 'Follow Up Task')).not.toHaveProperty(
      'hiddenByPackage',
    );
    const said = seedAutomationLines({ preview }, 'TGT').join('\n');
    expect(said).toContain(
      `flow "${HIDDEN_FLOW_LABEL}" (after save; hidden by the package ${HIDING_PACKAGE}: what it ` +
        'does was not read)',
    );
    expect(said).toContain(
      `flow "Partner Notice" (after save; it calls Remind (hidden by the package ${HIDING_PACKAGE}), ` +
        'not read)',
    );
  });

  it('names a flow fired after the save whose definition was refused, its emails not counted', () => {
    // Refused, its definition reads as no action at all: the gate counted it
    // as sending nothing, and only flows past the read's bound were said.
    const automation = trapAutomation({ held: true, ruleBypass: true });
    automation.objects[0]?.flows.push(
      contactFlow({ apiName: 'Partner_Notice', label: 'Partner Notice', condition: 'unreadable' }),
      contactFlow({
        apiName: 'Defaults',
        label: 'Defaults',
        timing: 'beforeSave',
        condition: 'unreadable',
      }),
    );
    const gate = seedEmailGate(read(automation), CRM_COUNTS, 'my-dev-org');
    expect(gate.refusal).toBeUndefined();
    expect(gate.unknown).toEqual([
      'the emails of "Partner Notice" on Contact are not counted: what it does was not read',
    ]);
    // A seed that creates no contact fires none of it.
    const noContacts = CRM_COUNTS.map((c) =>
      c.objectApiName === 'Contact' ? { ...c, recordCount: 0 } : c,
    );
    expect(seedEmailGate(read(automation), noContacts, 'my-dev-org').unknown).toBeUndefined();
  });

  it('comes to the figures the confirmation counts from the same read', () => {
    const { preview } = read() as { preview: Parameters<typeof seedEmailEstimates>[0] };
    for (const contacts of [0, 5, 6, 75]) {
      const counts = [...CRM_COUNTS.filter((c) => c.objectApiName !== 'Contact')];
      counts.push({ objectApiName: 'Contact', recordCount: contacts });
      const gate = seedEmailGate(read(), counts, 'my-dev-org');
      const estimates = seedEmailEstimates(
        preview,
        Object.fromEntries(counts.map((c) => [c.objectApiName, c.recordCount])),
      );
      expect(estimates.map((e) => [e.limit, e.emails, e.verdict, e.remaining])).toEqual(
        gate.checks.map((c) => [c.limit, c.emails, c.verdict, c.remaining]),
      );
    }
  });
});

describe('seedAutomationLines', () => {
  it('says per object what its inserts fire, the bypass that quiets it, and how alerts are counted', () => {
    expect(
      seedAutomationLines(
        { preview: seedAutomationPreview(trapAutomation(), 'TGT', DE_LIMITS) },
        'TGT',
      ),
    ).toEqual([
      'target automation: what TGT runs as these records are created',
      '  Contact: workflow rule "Contact_Welcome" (after save; 1 email(s) a record), flow ' +
        '"Welcome Email" (after save; 2 email(s) a record; then after commit; not for a user ' +
        'with Trap_Bypass_Flow (not held)), flow "Follow Up Task" (after save; creates Task)',
      '  bypass: Trap_Bypass_Flow keeps quiet what names it; permission set Trap_Bypass holds it',
      '  TGT counts its email alerts against its single emails too, as a Developer Edition does',
    ]);
  });

  it('says the integrations of a sandbox that still name production, which what runs may call', () => {
    const endpoints = {
      productionHosts: ['acme.my.salesforce.com', 'login.salesforce.com'],
      found: [
        {
          source: 'remoteSite' as const,
          name: 'Prod',
          url: 'https://acme.my.salesforce.com/',
          host: 'acme.my.salesforce.com',
          why: 'myDomain' as const,
        },
      ],
    };
    const preview = seedAutomationPreview({ ...trapAutomation(), endpoints }, 'TGT', DE_LIMITS);
    expect(preview.endpoints).toBe(endpoints);
    expect(seedAutomationLines({ preview }, 'TGT').slice(-3)).toEqual([
      '  integrations of TGT that still name production (1): what runs as the run writes may call them',
      "    Remote Site Prod: https://acme.my.salesforce.com/ (production's My Domain)",
      '    only acme.my.salesforce.com, login.salesforce.com are looked for: an ERP or a ' +
        'middleware is found by sandforge env audit, from the productionHosts a sandforge.yaml ' +
        'lists. SandForge changes none of them.',
    ]);
    // Nothing runs as the records are created: nothing calls them, and nothing is said.
    const quiet = seedAutomationPreview({ ...trapAutomation(), objects: [], endpoints }, 'TGT', {});
    expect(quiet.endpoints).toBeUndefined();
  });

  it('says a bypass held, a read that failed, and that nothing runs', () => {
    expect(
      seedAutomationLines(
        {
          preview: seedAutomationPreview(
            trapAutomation({ held: true, ruleBypass: true }),
            'TGT',
            {},
          ),
        },
        'TGT',
      ),
    ).toContain(
      '  bypass held: the user the seed writes as holds Trap_Bypass_Flow, and what names it stays quiet',
    );
    expect(seedAutomationLines({ error: 'Session expired' }, 'TGT')).toEqual([
      'target automation: what TGT runs as these records are created could not be read ' +
        '(Session expired): the emails they make it send are not known',
    ]);
    expect(
      seedAutomationLines(
        { preview: seedAutomationPreview({ ...trapAutomation(), objects: [] }, 'TGT', {}) },
        'TGT',
      ),
    ).toEqual([
      'target automation: what TGT runs as these records are created',
      '  nothing runs on them: no flow, Apex trigger, process or workflow rule',
    ]);
  });
});
