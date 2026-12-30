import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { AnonymizationTemplateRule } from '@sandforge/shared';

import { RequestTally, tallied } from '../../core/connection/requestTally.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { AutomaticMaskingPlans, readsOfPlan } from './automaticMaskingPlans.js';

/** An org whose contacts hold a first name, a last name and an email. */
function contactOrg() {
  const describe = vi.fn(async () => ({
    name: 'Contact',
    label: 'Contact',
    queryable: true,
    fields: [
      { name: 'Id', label: 'Id', type: 'id' },
      { name: 'FirstName', label: 'First', type: 'string', updateable: true, nillable: true },
      { name: 'LastName', label: 'Last', type: 'string', updateable: true },
      { name: 'Email', label: 'Email', type: 'email', updateable: true, nillable: true },
    ],
  }));
  const query = vi.fn(async () => ({ totalSize: 0, records: [] }));
  return { describe, query };
}

function plansOver(
  session = contactOrg(),
  keptRules: (orgId: string) => AnonymizationTemplateRule[] | undefined = () => undefined,
) {
  const reads = vi.fn(async () => ({ session }));
  return {
    plans: new AutomaticMaskingPlans({
      reads,
      detector: () => new PIIDetector(),
      shippedObjects: ['Contact'],
      keptRules,
    }),
    reads,
    session,
  };
}

describe('AutomaticMaskingPlans', () => {
  it('gives the confirmation and Apply the plan Preview made, and reads the org again for a Preview', async () => {
    const { plans, reads } = plansOver();

    const shown = await plans.plan('org-1', undefined, 'again');
    const applied = await plans.plan('org-1', undefined, 'kept');
    expect(applied).toBe(shown);
    expect(reads).toHaveBeenCalledTimes(1);

    await plans.plan('org-1', undefined, 'again');
    expect(reads).toHaveBeenCalledTimes(2);
    expect(shown.template.rules.map((r) => r.fieldPattern)).toEqual([
      'Contact.Email',
      'Contact.FirstName',
      'Contact.LastName',
    ]);
  });

  it('keeps a plan per org and per objects, and forgets an org’s once its run ends', async () => {
    const { plans, reads } = plansOver();
    await plans.plan('org-1', ['Contact'], 'kept');
    await plans.plan('org-2', ['Contact'], 'kept');
    await plans.plan('org-1', undefined, 'kept');
    expect(reads).toHaveBeenCalledTimes(3);

    plans.forget('org-1');
    await plans.plan('org-1', ['contact'], 'kept');
    await plans.plan('org-2', ['Contact'], 'kept');
    expect(reads).toHaveBeenCalledTimes(4);
  });

  it('gives a resume the rules the checkpoint of its run keeps, read from nothing', () => {
    const keptRules = (orgId: string): AnonymizationTemplateRule[] | undefined =>
      orgId === 'org-1'
        ? [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }]
        : undefined;
    const { plans, reads } = plansOver(contactOrg(), keptRules);
    expect(plans.frozen('org-1', {})?.plan).toMatchObject({ frozen: true, objects: ['Contact'] });
    expect(plans.frozen('org-2', {})).toBeUndefined();
    expect(reads).not.toHaveBeenCalled();
  });

  it('leaves a resume the objects its run began with, and names what a run masks today beside them', async () => {
    const people = contactOrg();
    const about = (name: string) => ({
      name,
      label: name,
      queryable: true,
      fields: [
        { name: 'Id', label: 'Id', type: 'id' },
        { name: 'Subject', label: 'Subject', type: 'combobox', updateable: true, nillable: true },
      ],
    });
    const contact = await people.describe();
    const describe = vi.fn(async (name: string) => (name === 'Contact' ? contact : about(name)));
    const session = { ...people, describe } as unknown as ReturnType<typeof contactOrg>;
    const plans = new AutomaticMaskingPlans({
      reads: async () => ({ session }),
      detector: () => new PIIDetector(),
      shippedObjects: ['Contact', 'Task', 'Event'],
      keptRules: () => [
        { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
        { fieldPattern: 'Contact.FirstName', ruleType: 'fake', description: '' },
        { fieldPattern: 'Contact.LastName', ruleType: 'fake', description: '' },
      ],
    });

    const resumed = await plans.of('org-1', undefined, 'kept', { resumeFrom: 'run-1' });
    expect(resumed.plan).toMatchObject({ frozen: true, objects: ['Contact'] });
    expect(resumed.plan).not.toHaveProperty('otherObjects');
    expect(await plans.since('org-1', undefined, resumed)).toEqual({
      recognizedSince: ['Task.Subject', 'Event.Subject'],
    });
  });

  /** The rules a run that stopped on `org-1` kept: the email alone. */
  const emailKept = (orgId: string): AnonymizationTemplateRule[] | undefined =>
    orgId === 'org-1'
      ? [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }]
      : undefined;

  it('gives the rules kept to a resume alone, and every run the org’s', async () => {
    const { plans } = plansOver(contactOrg(), emailKept);
    const rulesOf = async (orgId: string, resume?: boolean): Promise<string[]> =>
      (await plans.of(orgId, ['Contact'], 'kept', resume ? {} : undefined)).plan.rules.map(
        (r) => r.fieldPattern,
      );

    expect(await rulesOf('org-1', true)).toEqual(['Contact.Email']);
    expect(await rulesOf('org-1')).toEqual([
      'Contact.Email',
      'Contact.FirstName',
      'Contact.LastName',
    ]);
    // With none kept, a resume is given what the org says: its run refuses it.
    expect(await rulesOf('org-2', true)).toHaveLength(3);
  });

  it('names the fields the org gives that the rules kept do not mask, or says it could not read them', async () => {
    const session = contactOrg();
    const { plans } = plansOver(session, emailKept);
    const kept = plans.frozen('org-1', {});
    if (!kept) throw new Error('no rule kept');
    expect(await plans.since('org-1', undefined, kept)).toEqual({
      recognizedSince: ['Contact.FirstName', 'Contact.LastName'],
    });

    plans.forget('org-1');
    session.describe.mockRejectedValueOnce(new Error('INSUFFICIENT_ACCESS: no access to Contact'));
    expect(await plans.since('org-1', undefined, kept)).toEqual({
      recognizedSinceUnread: expect.stringContaining('INSUFFICIENT_ACCESS'),
    });
  });

  it('names a text the kept rules read for names and the org classifies as personal since', async () => {
    const people = contactOrg();
    const contact = await people.describe();
    const title = {
      name: 'Title',
      label: 'Title',
      type: 'string',
      updateable: true,
      nillable: true,
    };
    people.describe.mockResolvedValue({ ...contact, fields: [...contact.fields, title] });
    let classified = false;
    const tooling = {
      query: vi.fn(async () => {
        const records = classified ? [{ QualifiedApiName: 'Title', ComplianceGroup: 'PII' }] : [];
        return { totalSize: records.length, done: true, records };
      }),
    };
    const run: { rules?: AnonymizationTemplateRule[] } = {};
    const plans = new AutomaticMaskingPlans({
      reads: async () => ({ session: people, tooling }),
      detector: () => new PIIDetector(),
      shippedObjects: ['Contact'],
      keptRules: () => run.rules,
    });
    const how = (planned: { plan: { rules: ReadonlyArray<{ fieldPattern: string }> } }): unknown =>
      planned.plan.rules.find((rule) => rule.fieldPattern === 'Contact.Title');

    const before = await plans.of('org-1', undefined, 'again');
    expect(how(before)).toMatchObject({ ruleType: 'redact' });
    // A resume leaves nothing of a text it reads as a run would today.
    expect(await plans.since('org-1', undefined, before)).toEqual({});

    classified = true;
    run.rules = before.plan.rules.map(({ fieldPattern, ruleType }) => ({
      fieldPattern,
      ruleType: ruleType as AnonymizationTemplateRule['ruleType'],
      description: '',
    }));
    // Past the hour, the run is refused, and the field said once, by the rule it has now.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 });
    try {
      expect(await plans.ofRun('org-1', undefined, 'kept')).toEqual({
        changed: expect.stringMatching(
          /it now masks Contact\.Title \(fake\)\. Nothing was masked\./,
        ) as string,
      });
    } finally {
      vi.useRealTimers();
    }
    const resumed = await plans.of('org-1', undefined, 'again', {});
    expect(how(resumed)).toMatchObject({ ruleType: 'redact' });
    expect(await plans.since('org-1', undefined, resumed)).toEqual({
      recognizedSince: ['Contact.Title'],
    });
  });

  it('reads the org again for a plan shown more than an hour before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { plans, reads } = plansOver();
      await plans.plan('org-1', undefined, 'again');
      vi.setSystemTime(Date.now() + 59 * 60_000);
      await plans.plan('org-1', undefined, 'kept');
      expect(reads).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 2 * 60_000);
      await plans.plan('org-1', undefined, 'kept');
      expect(reads).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('for the run that masks', () => {
    const fieldsOf = (given: Awaited<ReturnType<AutomaticMaskingPlans['ofRun']>>): string[] =>
      'plan' in given ? given.plan.rules.map((r) => r.fieldPattern) : [];
    /** The contacts of the org gained a phone, which the detector names. */
    const withPhone = {
      name: 'Phone',
      label: 'Phone',
      type: 'phone',
      updateable: true,
      nillable: true,
    };

    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
    afterEach(() => vi.useRealTimers());

    it('takes the rules shown, and those read again past the hour while they are the same', async () => {
      const { plans, reads } = plansOver();
      const shown = await plans.of('org-1', undefined, 'kept');
      expect(await plans.ofRun('org-1', undefined, 'kept')).toBe(shown);
      vi.setSystemTime(Date.now() + 61 * 60_000);
      expect(fieldsOf(await plans.ofRun('org-1', undefined, 'kept'))).toEqual(fieldsOf(shown));
      expect(reads).toHaveBeenCalledTimes(2);
    });

    it('gives no rule past the hour when they are others than those shown, names what differs, and gives them once shown', async () => {
      const session = contactOrg();
      const { plans } = plansOver(session);
      await plans.of('org-1', undefined, 'kept');
      const contact = await session.describe();
      const [id, , ...others] = contact.fields;
      session.describe.mockResolvedValue({ ...contact, fields: [id, ...others, withPhone] });

      vi.setSystemTime(Date.now() + 61 * 60_000);
      const refused = await plans.ofRun('org-1', undefined, 'kept');
      expect(refused).toEqual({
        changed: expect.stringMatching(
          /not those shown before it.* now masks Contact\.Phone \(\w+\), and no longer masks Contact\.FirstName \(\w+\)\. Nothing was masked\./,
        ) as string,
      });

      const shown = await plans.of('org-1', undefined, 'kept');
      expect(fieldsOf(shown)).toContain('Contact.Phone');
      expect(await plans.ofRun('org-1', undefined, 'kept')).toBe(shown);
    });

    it('refuses rules other than those shown, though another run of the org read them meanwhile', async () => {
      const session = contactOrg();
      const { plans } = plansOver(session);
      await plans.of('org-1', undefined, 'kept');
      const contact = await session.describe();
      session.describe.mockResolvedValue({ ...contact, fields: [...contact.fields, withPhone] });
      // A pipeline's step on the same objects, shown to nobody.
      await plans.ofRun('org-1', undefined, 'again');
      plans.forget('org-1');

      expect(await plans.ofRun('org-1', undefined, 'kept')).toEqual({
        changed: expect.stringContaining('Contact.Phone') as string,
      });
    });

    it('refuses neither a run nobody was shown rules of, nor a resume', async () => {
      const session = contactOrg();
      const { plans } = plansOver(session, emailKept);
      expect(await plans.ofRun('org-1', undefined, 'kept')).toHaveProperty('plan');
      const contact = await session.describe();
      session.describe.mockResolvedValue({ ...contact, fields: [...contact.fields, withPhone] });

      expect(fieldsOf(await plans.ofRun('org-1', undefined, 'again'))).toContain('Contact.Phone');
      vi.setSystemTime(Date.now() + 61 * 60_000);
      expect(fieldsOf(await plans.ofRun('org-1', undefined, 'kept', {}))).toEqual([
        'Contact.Email',
      ]);
    });

    it('says when its rules were read from the org, and nothing of it for those a run kept', async () => {
      vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
      const { plans } = plansOver(contactOrg(), emailKept);
      expect((await plans.of('org-1', undefined, 'kept')).plan.readAt).toBe(
        '2026-12-01T10:00:00.000Z',
      );
      expect((await plans.of('org-1', undefined, 'kept', {})).plan).not.toHaveProperty('readAt');
    });
  });
});

describe('readsOfPlan', () => {
  const conn = {
    version: '64.0',
    request: vi.fn(async () => ({ sObjects: [{ name: 'Asset', count: 40 }] })),
  } as unknown as Connection;

  it('reads the org’s figures of all its objects in one request', async () => {
    const { others } = readsOfPlan(conn);
    if (others === undefined || !('figures' in others)) throw new Error('no figure is read');
    expect((await others.figures())?.get('Asset')).toBe(40);
  });

  it('looks for no other object in a command held to a number of requests', async () => {
    const held = new RequestTally();
    held.holdTo(40);
    expect(tallied(held, () => readsOfPlan(conn)).others).toEqual({ unread: 'MAX_REQUESTS' });
    const free = tallied(new RequestTally(), () => readsOfPlan(conn));
    expect(free.others).toHaveProperty('figures');
  });
});
