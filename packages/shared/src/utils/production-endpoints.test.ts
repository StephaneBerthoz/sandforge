import { describe, expect, it } from 'vitest';
import type { ProductionEndpoints } from '../types/env.types.js';
import type { ForgeTargetAutomation, ForgeTargetObjectAutomation } from '../types/forge.types.js';
import { automationMayCallOut, productionEndpointsToSay } from './production-endpoints.js';

const FOUND: ProductionEndpoints = {
  productionHosts: ['acme.my.salesforce.com', 'login.salesforce.com'],
  found: [
    {
      source: 'namedCredential',
      name: 'Prod_Org',
      url: 'https://acme.my.salesforce.com/services',
      host: 'acme.my.salesforce.com',
      why: 'myDomain',
    },
  ],
};

const TRIGGERED: ForgeTargetObjectAutomation = {
  objectApiName: 'Contact',
  flows: [],
  triggers: [{ name: 'ContactSync', events: ['afterInsert'] }],
};

function read(
  over: Partial<Pick<ForgeTargetAutomation, 'objects' | 'unread' | 'endpoints'>>,
): Pick<ForgeTargetAutomation, 'objects' | 'unread' | 'endpoints'> {
  return { objects: [TRIGGERED], unread: [], endpoints: FOUND, ...over };
}

describe('the integrations a run’s question says', () => {
  it('are those found when something runs as the run writes', () => {
    expect(productionEndpointsToSay(read({}))).toBe(FOUND);
  });

  it('are said when a part of the automation was refused, which may hide what runs', () => {
    expect(
      productionEndpointsToSay(
        read({ objects: [], unread: [{ part: 'triggers', reason: 'refused' }] }),
      ),
    ).toBe(FOUND);
  });

  it('are not said when nothing runs to call them, nor when nothing names production', () => {
    expect(productionEndpointsToSay(read({ objects: [] }))).toBeUndefined();
    expect(
      productionEndpointsToSay(
        read({
          objects: [
            { objectApiName: 'Case', flows: [], triggers: [], assignmentRules: [{ name: 'R' }] },
          ],
        }),
      ),
    ).toBeUndefined();
    expect(productionEndpointsToSay(read({ endpoints: { ...FOUND, found: [] } }))).toBeUndefined();
    expect(productionEndpointsToSay(read({ endpoints: undefined }))).toBeUndefined();
  });

  it('are said not read when they could not be', () => {
    const unread = { ...FOUND, found: [], unread: 'Remote Sites: refused' };
    expect(productionEndpointsToSay(read({ endpoints: unread }))).toBe(unread);
  });
});

describe('whether what a run writes may call out of the org', () => {
  it('is so when a flow, a trigger, a process or a rule fires, or a part of the read was refused', () => {
    expect(automationMayCallOut(read({}))).toBe(true);
    expect(
      automationMayCallOut(read({ objects: [], unread: [{ part: 'flows', reason: 'refused' }] })),
    ).toBe(true);
    expect(automationMayCallOut(read({ objects: [] }))).toBe(false);
    // An Apex trigger on a change event of an object the run writes runs as well, after it.
    expect(
      automationMayCallOut({
        ...read({ objects: [] }),
        changeEvents: {
          published: ['Contact'],
          subscribers: [
            {
              objectApiName: 'Contact',
              kind: 'trigger',
              name: 'ContactChangeSync',
              event: 'ContactChangeEvent',
            },
          ],
        },
      }),
    ).toBe(true);
    expect(
      automationMayCallOut(
        read({ objects: [{ objectApiName: 'Lead', flows: [], triggers: [], duplicateRules: [] }] }),
      ),
    ).toBe(false);
  });
});
