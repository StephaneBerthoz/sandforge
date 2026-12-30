import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  AnonymizationTemplateImportResponse,
  BaseMessage,
  MaskingTemplateGaps,
} from '@sandforge/shared';
import { maskingTemplateFileText } from '@sandforge/shared';

import { DataOpsTemplateHandler } from './DataOpsTemplateHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/** An address the sample holds, which no answer may carry. */
const HELD = 'held.address@example.org';

/**
 * A contact org: an email, a mobile phone and a reference of a neutral name,
 * which the org classifies GDPR in Setup when `classified`; a sample holding
 * one address.
 */
function contactOrg(classified = false) {
  const field = (name: string, type: string) => ({
    name,
    label: name,
    type,
    updateable: true,
    createable: true,
    nillable: true,
    filterable: true,
  });
  const describe = vi.fn(async (name: string) => {
    if (name !== 'Contact') throw new Error(`The requested resource does not exist: ${name}`);
    return {
      name: 'Contact',
      label: 'Contact',
      queryable: true,
      fields: [
        { ...field('Id', 'id'), updateable: false },
        field('Email', 'email'),
        field('MobilePhone', 'phone'),
        field('Reference__c', 'string'),
      ],
    };
  });
  const query = vi.fn(async () => ({
    totalSize: 1,
    records: [{ Id: '003000000000001AAA', Email: HELD, MobilePhone: '+33 6 00 00 00 01' }],
  }));
  const tooling = {
    query: vi.fn(async () => ({
      done: true,
      records: classified
        ? [
            { QualifiedApiName: 'Reference__c', ComplianceGroup: 'GDPR' },
            // Classified, and hidden from the connected user: not in the describe.
            { QualifiedApiName: 'Hidden_Ref__c', ComplianceGroup: 'GDPR' },
          ]
        : [],
    })),
    queryMore: vi.fn(),
  };
  return { describe, query, tooling, sobject: vi.fn() };
}

function createDeps(): HandlerDeps {
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'dev' })) },
    orgRegistry: {},
    configStore,
    nextId: () => String(++id),
    infraServices: { piiDetector: new PIIDetector() },
  } as unknown as HandlerDeps;
}

function request(type: string, payload: Record<string, unknown>, id = `req-${type}`) {
  return inboundRequest({ id, type, timestamp: Date.now(), payload });
}

describe('DataOpsTemplateHandler', () => {
  let deps: HandlerDeps;
  let handler: DataOpsTemplateHandler;

  beforeEach(() => {
    vi.mocked(getJsforceConnection).mockReset();
    vi.mocked(getJsforceConnection).mockResolvedValue(contactOrg() as never);
    deps = createDeps();
    handler = new DataOpsTemplateHandler(deps);
  });

  const posted = (): Array<BaseMessage & { payload?: unknown }> =>
    vi.mocked(deps.broker.postToWebview).mock.calls.map((c) => c[0] as BaseMessage);
  const logged = (): string =>
    vi
      .mocked(deps.log)
      .mock.calls.map((c) => c[0])
      .join('\n');

  it('takes only its own messages', async () => {
    expect(await handler.handle(request('dataops:anonymization-templates', {}))).toBe(false);
    expect(posted()).toEqual([]);
  });

  describe('dataops:anonymize:gaps', () => {
    it('names the personal fields the template leaves, and the rule a copy adds, correlated to the request', async () => {
      const handled = await handler.handle(
        request(
          'dataops:anonymize:gaps',
          { orgId: 'org-1', templateId: 'tpl-ccpa-california', objects: ['Contact'] },
          'req-gaps',
        ),
      );

      expect(handled).toBe(true);
      const [reply] = posted();
      expect(reply?.type).toBe('dataops:anonymize:gaps:response');
      expect(reply?.correlationId).toBe('req-gaps');
      const gaps = reply?.payload as MaskingTemplateGaps;
      expect(gaps.templateId).toBe('tpl-ccpa-california');
      const contact = gaps.objects[0];
      expect(contact?.status === 'scanned' && contact.uncovered.map((f) => f.fieldApiName)).toEqual(
        ['MobilePhone'],
      );
      expect(gaps.proposed).toEqual([{ fieldPattern: 'Contact.MobilePhone', ruleType: 'fake' }]);
    });

    it('lets no value the sample read out, in its answer or its log', async () => {
      await handler.handle(
        request('dataops:anonymize:gaps', { orgId: 'org-1', templateId: 'tpl-gdpr-standard' }),
      );

      expect(JSON.stringify(posted())).not.toContain(HELD);
      expect(logged()).not.toContain(HELD);
      expect(logged()).toMatch(/uncovered=\d+ requests=\d+/);
    });

    it('refuses a template neither shipped nor saved, before it reaches the org', async () => {
      await handler.handle(
        request('dataops:anonymize:gaps', { orgId: 'org-1', templateId: 'tpl-gone' }),
      );

      const [reply] = posted();
      expect(reply?.type).toBe('dataops:error');
      expect(reply?.payload).toMatchObject({ code: 'TEMPLATE_NOT_FOUND' });
      expect(getJsforceConnection).not.toHaveBeenCalled();
    });

    it('names a field the org classifies as personal in Setup, whatever its name', async () => {
      vi.mocked(getJsforceConnection).mockResolvedValue(contactOrg(true) as never);

      await handler.handle(
        request('dataops:anonymize:gaps', {
          orgId: 'org-1',
          templateId: 'tpl-ccpa-california',
          objects: ['Contact'],
        }),
      );

      const gaps = posted()[0]?.payload as MaskingTemplateGaps;
      const contact = gaps.objects[0];
      expect(contact?.status === 'scanned' && contact.uncovered.map((f) => f.fieldApiName)).toEqual(
        expect.arrayContaining(['MobilePhone', 'Reference__c']),
      );
      expect(gaps.proposed).toContainEqual({
        fieldPattern: 'Contact.Reference__c',
        ruleType: 'fake',
      });
    });

    it('names apart a classified field the connected user cannot see, and proposes no rule for it', async () => {
      vi.mocked(getJsforceConnection).mockResolvedValue(contactOrg(true) as never);

      await handler.handle(
        request('dataops:anonymize:gaps', {
          orgId: 'org-1',
          templateId: 'tpl-ccpa-california',
          objects: ['Contact'],
        }),
      );

      const gaps = posted()[0]?.payload as MaskingTemplateGaps;
      const contact = gaps.objects[0];
      expect(contact?.status === 'scanned' && contact.hiddenClassified).toEqual([
        {
          fieldApiName: 'Hidden_Ref__c',
          orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
        },
      ]);
      expect(JSON.stringify(gaps.proposed)).not.toContain('Hidden_Ref__c');
    });

    it('reads a template the user saved', async () => {
      const saved = new AnonymizationTemplateStore(deps.configStore).create('Mine', [
        { fieldPattern: 'Contact.Email', ruleType: 'hash' },
      ]);

      await handler.handle(
        request('dataops:anonymize:gaps', { orgId: 'org-1', templateId: saved.id }),
      );

      expect(posted()[0]?.type).toBe('dataops:anonymize:gaps:response');
    });
  });

  describe('dataops:anonymization-template:import', () => {
    const importing = (content: string, fileName = 'template.masking.json') =>
      handler.handle(
        request('dataops:anonymization-template:import', { fileName, content }, 'req-import'),
      );
    const imported = () =>
      posted().find((m) => m.type === 'dataops:anonymization-template:import:response')?.payload as
        | AnonymizationTemplateImportResponse['payload']
        | undefined;

    it("saves the file as a template of the user's, with the rules it exported", async () => {
      const gdpr = ANONYMIZATION_TEMPLATES[0];
      await importing(maskingTemplateFileText({ ...gdpr, name: 'GDPR, mine' }));

      const answer = imported();
      expect(answer?.renamedFrom).toBeUndefined();
      expect(answer?.template).toMatchObject({ name: 'GDPR, mine', saved: true });
      // When it was saved orders the list, and is not the page's to read.
      expect(answer?.template).not.toHaveProperty('createdAt');
      expect(
        answer?.template.rules.map(({ fieldPattern, ruleType, config }) => ({
          fieldPattern,
          ruleType,
          ...(config ? { config } : {}),
        })),
      ).toEqual(
        gdpr.rules.map((rule) => ({
          fieldPattern: rule.fieldPattern,
          ruleType: rule.ruleType,
          ...('config' in rule ? { config: rule.config } : {}),
        })),
      );
      expect(new AnonymizationTemplateStore(deps.configStore).list()).toHaveLength(1);
    });

    it('renames a template whose name another goes by, and says the name the file gave', async () => {
      await importing(maskingTemplateFileText(ANONYMIZATION_TEMPLATES[0]));

      expect(imported()).toMatchObject({
        renamedFrom: 'GDPR Standard',
        template: { name: 'GDPR Standard (2)' },
      });
    });

    it('refuses a file with a rule on the users, whom no masking writes, and saves nothing', async () => {
      await importing(
        JSON.stringify({
          name: 'Everyone',
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'hash' },
            { fieldPattern: 'User.Email', ruleType: 'hash' },
          ],
        }),
      );

      const [reply] = posted();
      expect(reply?.type).toBe('dataops:error');
      expect(reply?.correlationId).toBe('req-import');
      expect(reply?.payload).toMatchObject({ code: 'OBJECT_NEVER_MASKED' });
      expect(String((reply?.payload as { message: string }).message)).toContain(
        'take any rule on User out of the template',
      );
      expect(new AnonymizationTemplateStore(deps.configStore).list()).toEqual([]);
    });

    it('refuses a file that holds a rule wrong, names the rule, and saves nothing', async () => {
      await importing(
        JSON.stringify({
          name: 'Broken',
          rules: [
            { fieldPattern: 'Contact.Email', ruleType: 'hash' },
            { fieldPattern: 'Contact.Phone', ruleType: 'constant' },
          ],
        }),
        'broken.json',
      );

      const [reply] = posted();
      expect(reply?.type).toBe('dataops:error');
      expect(reply?.correlationId).toBe('req-import');
      expect(reply?.payload).toMatchObject({
        code: 'TEMPLATE_FILE_INVALID',
        fileName: 'broken.json',
        problems: [{ rule: 2, field: 'Contact.Phone', code: 'constantValueMissing' }],
      });
      expect(String((reply?.payload as { message: string }).message)).toContain(
        'Rule 2 (Contact.Phone): A Constant rule needs the value it writes',
      );
      expect(new AnonymizationTemplateStore(deps.configStore).list()).toEqual([]);
    });
  });
});
