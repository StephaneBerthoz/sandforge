import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking of the users of an org, whom it would keep out: a made-up
 * Username and Email over every active one, the one who runs it included.
 * Asked for by name or by a rule, it is refused before the org is reached.
 */

const AUTOMATIC = 'tpl-auto-personal';
const SAVED = 'tpl-saved-users';

interface Posted {
  type: string;
  correlationId?: string;
  payload: Record<string, unknown>;
}

describe('a masking of objects none writes', () => {
  let config: ConfigStore;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    // Saved by a version that masked them: a rule on the users beside one on the contacts.
    new AnonymizationTemplateStore(config).save({
      id: SAVED,
      name: 'Everyone',
      description: '',
      complianceFramework: 'custom',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' },
        { fieldPattern: 'User.Email', ruleType: 'hash', description: '' },
      ],
      saved: true,
      createdAt: '2026-10-01T00:00:00.000Z',
    });
    vi.mocked(getJsforceConnection).mockRejectedValue(new Error('the org was reached'));
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => true) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
  });

  async function send(type: string, payload: Record<string, unknown>): Promise<Posted> {
    await handler.handle(
      inboundRequest({ id: 'req-1', type, timestamp: Date.now(), payload } as BaseMessage),
    );
    const answer = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as unknown as Posted)
      .filter((m) => m.type === `${type}:response` || m.type === 'dataops:error')
      .at(-1);
    if (!answer) throw new Error(`${type} was not answered`);
    return answer;
  }

  const ACTS = ['dataops:anonymize:coverage', 'dataops:anonymize:preview', 'dataops:anonymize'];
  const ASKED: Array<[string, Record<string, unknown>, string]> = [
    ['the users, by name', { templateId: AUTOMATIC, objects: ['User'] }, 'User'],
    ['the users, whatever the case', { templateId: AUTOMATIC, objects: ['user'] }, 'user'],
    ['the org’s own record', { templateId: AUTOMATIC, objects: ['Organization'] }, 'Organization'],
    [
      'a contact and a public group',
      { templateId: AUTOMATIC, objects: ['Contact', 'Group'] },
      'Group',
    ],
    ['every object of a template with a rule on the users', { templateId: SAVED }, 'User'],
  ];

  describe.each(ACTS)('%s', (act) => {
    it.each(ASKED)('refuses %s before the org is reached', async (_name, asked, named) => {
      const answer = await send(act, { orgId: 'org-1', ...asked });

      expect(answer).toMatchObject({
        type: 'dataops:error',
        correlationId: 'req-1',
        payload: { code: 'OBJECT_NEVER_MASKED' },
      });
      expect(answer.payload.message).toContain(`any rule on ${named} out of the template`);
      expect(getJsforceConnection).not.toHaveBeenCalled();
    });

    it('goes on to the org for the contacts of that template', async () => {
      const answer = await send(act, { orgId: 'org-1', templateId: SAVED, objects: ['Contact'] });
      expect(answer.payload.code).not.toBe('OBJECT_NEVER_MASKED');
    });
  });

  it('keeps no template with a rule on one, and says which', async () => {
    const answer = await send('dataops:anonymization-template:save', {
      name: 'Sender addresses',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'hash' },
        { fieldPattern: 'OrgWideEmailAddress.Address', ruleType: 'hash' },
      ],
    });

    expect(answer.payload).toMatchObject({ code: 'OBJECT_NEVER_MASKED' });
    expect(answer.payload.message).toContain('No masking writes OrgWideEmailAddress');
    expect(new AnonymizationTemplateStore(config).list().map(({ id }) => id)).toEqual([SAVED]);
  });
});
