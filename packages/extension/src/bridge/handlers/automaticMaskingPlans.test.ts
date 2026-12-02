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
});
