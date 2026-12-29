import { describe, expect, it, vi } from 'vitest';
import type { AnonymizationTemplateRule } from '@sandforge/shared';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { AutomaticMaskingPlans } from './automaticMaskingPlans.js';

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
    expect(plans.frozen('org-1')?.plan).toMatchObject({ frozen: true, objects: ['Contact'] });
    expect(plans.frozen('org-2')).toBeUndefined();
    expect(reads).not.toHaveBeenCalled();
  });

  /** The rules a run that stopped on `org-1` kept: the email alone. */
  const emailKept = (orgId: string): AnonymizationTemplateRule[] | undefined =>
    orgId === 'org-1'
      ? [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }]
      : undefined;

  it('gives the rules kept to a resume alone, and every run the org’s', async () => {
    const { plans } = plansOver(contactOrg(), emailKept);
    const rulesOf = async (orgId: string, resume?: boolean): Promise<string[]> =>
      (await plans.of(orgId, ['Contact'], 'kept', resume)).plan.rules.map((r) => r.fieldPattern);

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
    const kept = plans.frozen('org-1');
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
});
