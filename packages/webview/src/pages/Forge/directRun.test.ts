import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { adoptDiscoveredGraph, sendDiscovery } from './directRun';
import { objectsToClassify } from './useForgeClassification';
import i18n from '../../i18n';
import { CERTIFICATE_REFUSED, CERTIFICATE_REFUSED_SAID } from '../../test/orgNotReached';

/** The id each request is sent under, by its type. */
const SENT_AS: Record<string, string> = {
  'forge:execute': 'wv-run-1',
  'forge:classification:request': 'wv-classification-1',
};
const mockSendBridgeMessage = vi.fn((type: string, payload?: unknown) => {
  void payload;
  return SENT_AS[type] ?? 'wv-other';
});
vi.mock('../../bridge/sendBridgeMessage', () => ({
  sendBridgeMessage: (type: string, payload?: unknown) => mockSendBridgeMessage(type, payload),
}));

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '003000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-src',
  targetOrgId: 'org-tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
};

/** A Contact as discovery returns it with anonymization on: every PII field selected. */
const DISCOVERED: ForgeGraph = {
  nodes: [
    {
      objectApiName: 'Contact',
      recordCount: 1,
      fieldCount: 40,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: ['Email', 'Title', 'Description'],
      anonymizeFields: ['Email', 'Title', 'Description'],
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 30,
      estimatedSizeMB: 0,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
  ],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

/** The request of the discovery the Clone directly waits on. */
const DISCOVERY = 'wv-discover-1';

/** The extension posting `type`, answering `correlationId`, with no screen to take it. */
function extensionSays(type: string, payload: unknown, correlationId: unknown = DISCOVERY): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { id: `ext-${type}`, type, timestamp: Date.now(), correlationId, payload },
    }),
  );
}

/** What the request of `type` was sent with, if it was. */
function sent(type: string): Record<string, unknown> | undefined {
  const call = mockSendBridgeMessage.mock.calls.find(([asked]) => asked === type);
  return call?.[1] as Record<string, unknown> | undefined;
}

/** What the run was sent, if it was. */
const executed = (): Record<string, unknown> | undefined => sent('forge:execute');

/** The run's Contact, as it was sent. */
const executedContact = (): ForgeGraph['nodes'][number] | undefined =>
  (executed()?.graph as ForgeGraph | undefined)?.nodes[0];

describe('adoptDiscoveredGraph — the fields a template kept', () => {
  const EVERYTHING: ForgeConfig = { ...CONFIG, anonymizationMode: 'everything' };
  const selected = (): string[] | undefined =>
    useForgeStore.getState().graph?.nodes[0]?.anonymizeFields;

  beforeEach(() => {
    const store = useForgeStore.getState();
    store.reset();
    store.setAnonymizationPresetId('preset:gdpr-default');
  });

  it('sets the preset and the fields of a template of the mode standard aside in a run that anonymizes everything', () => {
    const store = useForgeStore.getState();
    store.setAnonymizeFieldChoices(
      [{ objectApiName: 'Contact', fieldNames: ['Email'] }],
      'standard',
    );
    store.setConfig(EVERYTHING);

    adoptDiscoveredGraph(DISCOVERED);

    expect(selected()).toEqual(['Email', 'Title', 'Description']);
    // Review names no preset over fields it did not choose.
    expect(useForgeStore.getState().anonymizationPresetId).toBe('');
  });

  it('keeps the name of the template it set aside for Review to say, until another graph lands', () => {
    const store = useForgeStore.getState();
    const choices = [{ objectApiName: 'Contact', fieldNames: ['Email'] }];
    const setAside = (): string | null => useForgeStore.getState().templateSetAside;
    store.setAnonymizeFieldChoices(choices, 'standard', 'Open cases');
    store.setConfig(EVERYTHING);
    adoptDiscoveredGraph(DISCOVERED);
    expect(setAside()).toBe('Open cases');

    // Applied as it stands: nothing to say.
    store.setConfig(CONFIG);
    adoptDiscoveredGraph(DISCOVERED);
    expect(setAside()).toBeNull();

    // A graph no discovery answered with takes nothing of the template's.
    store.setConfig(EVERYTHING);
    adoptDiscoveredGraph(DISCOVERED);
    store.setGraph(DISCOVERED);
    expect(setAside()).toBeNull();
  });

  it('leaves as it is the field the source org classifies that the template copied as it was, and no other', () => {
    const store = useForgeStore.getState();
    const choices = [{ objectApiName: 'Contact', fieldNames: ['Email'], asRead: ['Badge__c'] }];
    const field = { complianceGroups: ['GDPR'], classification: 'PII' as const };
    const read = {
      objects: [{ objectApiName: 'Contact', fields: { Badge__c: field, Tier__c: field } }],
      requests: 1,
      refused: [],
    };
    store.setAnonymizeFieldChoices(choices, 'standard', 'Open cases');
    store.setConfig(CONFIG);
    adoptDiscoveredGraph(DISCOVERED);
    store.applyOrgClassification(read);
    expect(selected()).toEqual(['Email', 'Tier__c']);
    expect(useForgeStore.getState().graph?.nodes[0]?.piiFields).toContain('Badge__c');

    // Set aside with the rest of what the template chose.
    store.setConfig(EVERYTHING);
    adoptDiscoveredGraph(DISCOVERED);
    store.applyOrgClassification(read);
    expect(selected()).toContain('Badge__c');
  });

  it('selects a checkbox the source org classifies in the mode everything, which unticks it, and leaves an opt-out', () => {
    const store = useForgeStore.getState();
    const classification = { complianceGroups: ['GDPR'], classification: 'PII' as const };
    const kept = { objectApiName: 'Contact', classification };
    const read = {
      objects: [],
      requests: 1,
      refused: [],
      copied: [
        { ...kept, fieldApiName: 'Flag_3__c', kind: 'checkbox' as const },
        { ...kept, fieldApiName: 'Flag_4__c', kind: 'optOut' as const },
      ],
    };
    const copied = (): string[] =>
      (useForgeStore.getState().graph?.classification?.copied ?? []).map((c) => c.fieldApiName);

    store.setConfig(EVERYTHING);
    adoptDiscoveredGraph(DISCOVERED);
    store.applyOrgClassification(read);
    expect(selected()).toContain('Flag_3__c');
    expect(copied()).toEqual(['Flag_4__c']);

    // A standard run copies both, and Review names them.
    store.setConfig(CONFIG);
    adoptDiscoveredGraph(DISCOVERED);
    store.applyOrgClassification(read);
    expect(selected()).not.toContain('Flag_3__c');
    expect(copied()).toEqual(['Flag_3__c', 'Flag_4__c']);
  });

  it.each([
    ['standard', CONFIG, ['Email', 'Title', 'Description']],
    ['everything', EVERYTHING, ['Email', 'Title', 'Description']],
  ] as const)(
    'reads the fields again in the mode %s where the template names none on any object, and keeps its name for Review to say',
    (_mode, config, expected) => {
      // Saved from a run that started from a graph selecting none.
      const store = useForgeStore.getState();
      store.setAnonymizationPresetId('');
      const choices = [{ objectApiName: 'Contact', fieldNames: [] }];
      store.setAnonymizeFieldChoices(choices, 'standard', 'Open cases');
      store.setConfig(config);

      adoptDiscoveredGraph(DISCOVERED);

      expect(selected()).toEqual(expected);
      const { templateSetAside, templateNamedNone } = useForgeStore.getState();
      expect(templateSetAside ?? templateNamedNone).toBe('Open cases');
      useForgeStore.getState().setGraph(DISCOVERED);
      expect(useForgeStore.getState().templateNamedNone).toBeNull();
    },
  );

  it('sets aside, with its lists, the preset of a template that names no field', () => {
    const store = useForgeStore.getState();
    const choices = [{ objectApiName: 'Contact', fieldNames: [] }];
    store.setAnonymizeFieldChoices(choices, 'standard', 'Open cases');
    store.setConfig(CONFIG);

    adoptDiscoveredGraph(DISCOVERED);

    expect(selected()).toEqual(['Email', 'Title', 'Description']);
    // Review names no preset over fields it did not choose.
    expect(useForgeStore.getState()).toMatchObject({
      templateNamedNone: 'Open cases',
      anonymizationPresetId: '',
    });
  });

  it('takes a template that lists only the field Review had ticked for the org for one that names none', () => {
    // Saved by an earlier version from a standard run that had selected none.
    const store = useForgeStore.getState();
    const [contact] = DISCOVERED.nodes;
    const account = { ...contact!, objectApiName: 'Account', piiFields: ['Phone'] };
    const graph = { ...DISCOVERED, nodes: [contact!, { ...account, anonymizeFields: ['Phone'] }] };
    const choices = [
      { objectApiName: 'Contact', fieldNames: ['Ref__c'] },
      { objectApiName: 'Account', fieldNames: [] },
    ];
    store.setAnonymizeFieldChoices(choices, 'standard', 'Open cases');
    store.setConfig(CONFIG);

    adoptDiscoveredGraph(graph);
    const field = { complianceGroups: ['GDPR'], classification: 'PII' as const };
    store.applyOrgClassification({
      objects: [{ objectApiName: 'Contact', fields: { Ref__c: field } }],
      requests: 1,
      refused: [],
    });

    expect(useForgeStore.getState().graph?.nodes.map((node) => node.anonymizeFields)).toEqual([
      ['Email', 'Title', 'Description', 'Ref__c'],
      ['Phone'],
    ]);
    expect(useForgeStore.getState().templateNamedNone).toBe('Open cases');
  });

  it('keeps those of a template saved in the mode, and those of any in a standard run', () => {
    const store = useForgeStore.getState();
    const choices = [
      { objectApiName: 'Contact', fieldNames: ['Email', 'Title'], asRead: ['Description'] },
    ];
    store.setAnonymizeFieldChoices(choices, 'everything');
    store.setConfig(EVERYTHING);
    adoptDiscoveredGraph(DISCOVERED);
    expect(selected()).toEqual(['Email', 'Title']);

    store.setAnonymizeFieldChoices(choices, 'standard');
    store.setConfig(CONFIG);
    adoptDiscoveredGraph(DISCOVERED);
    expect(selected()).toEqual(['Email', 'Title']);
  });

  it('anonymizes what is found personal since the template was saved, in a run that anonymizes everything', () => {
    const store = useForgeStore.getState();
    const choices = [{ objectApiName: 'Contact', fieldNames: ['Email'], asRead: ['Title'] }];
    store.setAnonymizeFieldChoices(choices, 'everything');
    store.setConfig(EVERYTHING);
    adoptDiscoveredGraph(DISCOVERED);
    expect(selected()).toEqual(['Email', 'Description']);

    store.setAnonymizeFieldChoices(choices, 'standard');
    store.setConfig(CONFIG);
    adoptDiscoveredGraph(DISCOVERED);
    expect(selected()).toEqual(['Email']);
  });

  it('sets aside a preset picked on Review of a standard run, and keeps which one for Review to name', () => {
    const store = useForgeStore.getState();
    store.setConfig(CONFIG);
    adoptDiscoveredGraph(DISCOVERED);
    expect(selected()).toEqual(['Email']);

    store.setConfig(EVERYTHING);
    adoptDiscoveredGraph(DISCOVERED);

    expect(selected()).toEqual(['Email', 'Title', 'Description']);
    // Review names no preset over fields it did not choose.
    expect(useForgeStore.getState()).toMatchObject({
      anonymizationPresetId: '',
      presetSetAside: 'preset:gdpr-default',
    });
    store.setGraph(DISCOVERED);
    expect(useForgeStore.getState().presetSetAside).toBeNull();
  });

  it('keeps a preset picked on Review of a run that anonymizes everything, and any in a standard one', () => {
    const store = useForgeStore.getState();
    store.setConfig(EVERYTHING);
    store.setAnonymizationPresetId('preset:gdpr-default');
    adoptDiscoveredGraph(DISCOVERED);
    expect(selected()).toEqual(['Email']);

    store.setConfig(CONFIG);
    adoptDiscoveredGraph(DISCOVERED);
    expect(selected()).toEqual(['Email']);
    expect(useForgeStore.getState()).toMatchObject({
      anonymizationPresetId: 'preset:gdpr-default',
      presetSetAside: null,
    });
  });
});

describe('directRun — a Clone directly that anonymizes, and how the source org classifies its fields', () => {
  const CLASSIFICATION = SENT_AS['forge:classification:request'];
  const GDPR = { complianceGroups: ['GDPR'], classification: 'PII' as const };

  beforeEach(() => {
    mockSendBridgeMessage.mockClear();
    const store = useForgeStore.getState();
    store.reset();
    store.setConfig(CONFIG);
    store.awaitDirectRun(DISCOVERY);
    store.setPhase('discovery');
    extensionSays('forge:discover:response', { graph: DISCOVERED });
  });

  it('asks the source org before it starts, and waits for its answer', () => {
    expect(sent('forge:classification:request')).toEqual({
      sourceOrgId: 'org-src',
      objects: ['Contact'],
    });
    expect(executed()).toBeUndefined();
    const state = useForgeStore.getState();
    expect(state.phase).toBe('discovery');
    expect(state.directDiscoveryId).toBe(CLASSIFICATION);
  });

  it('anonymizes what the org alone classifies, whatever the name of the field, as a run from Review does', () => {
    extensionSays(
      'forge:classification:response',
      {
        objects: [{ objectApiName: 'Contact', fields: { Badge__c: GDPR } }],
        requests: 1,
        refused: [],
      },
      CLASSIFICATION,
    );

    expect(executedContact()?.anonymizeFields).toEqual([
      'Email',
      'Title',
      'Description',
      'Badge__c',
    ]);
    expect(executed()?.reviewSkipped).toBe(true);
    const state = useForgeStore.getState();
    expect(state.phase).toBe('execution');
    expect(state.directDiscoveryId).toBeNull();
  });

  it('keeps which objects it read, so that Review reads one put back in the run after it', () => {
    // Stopped at its gate, the run goes back to Review, where an object left
    // out is put back: what the org classifies on it was never read.
    extensionSays(
      'forge:classification:response',
      { objects: [], requests: 1, refused: [] },
      CLASSIFICATION,
    );

    const { config, graph } = useForgeStore.getState();
    expect(graph?.classification?.readFor).toEqual(['Contact']);
    const lead = { ...graph!.nodes[0]!, objectApiName: 'Lead' };
    expect(objectsToClassify(config, { ...graph!, nodes: [...graph!.nodes, lead] })).toEqual([
      'Lead',
    ]);
  });

  it('starts all the same when the org refuses to say, and keeps what it refused for the screens to say', () => {
    const refused = [{ objectApiName: 'Contact', message: 'INSUFFICIENT_ACCESS' }];
    extensionSays(
      'forge:classification:response',
      { objects: [], requests: 1, refused },
      CLASSIFICATION,
    );

    expect(executedContact()?.anonymizeFields).toEqual(['Email', 'Title', 'Description']);
    expect(useForgeStore.getState().graph?.classification).toEqual({
      readFor: ['Contact'],
      requests: 1,
      refused,
    });
  });

  it('starts all the same when the read fails whole, every object kept as one not read', () => {
    extensionSays(
      'forge:classification:error',
      { message: 'The read took too long.', code: 'TIMEOUT' },
      CLASSIFICATION,
    );

    expect(executed()?.reviewSkipped).toBe(true);
    expect(useForgeStore.getState().graph?.classification).toEqual({
      // None was read: Review, gone back to, reads them.
      readFor: [],
      requests: 0,
      refused: [{ objectApiName: 'Contact', message: 'The read took too long.' }],
    });
  });

  it('names the objects a certificate kept unread in the words of the page', () => {
    extensionSays('forge:classification:error', CERTIFICATE_REFUSED, CLASSIFICATION);

    expect(useForgeStore.getState().graph?.classification?.refused).toEqual([
      { objectApiName: 'Contact', message: CERTIFICATE_REFUSED_SAID },
    ]);
  });

  it('takes no answer to another read, nor one that comes once it was left', () => {
    const answer = { objects: [], requests: 1, refused: [] };
    extensionSays('forge:classification:response', answer, 'wv-classification-other');
    extensionSays('forge:classification:error', { message: 'Not this one' }, null);
    expect(executed()).toBeUndefined();
    expect(useForgeStore.getState().directDiscoveryId).toBe(CLASSIFICATION);

    useForgeStore.getState().settleDirectRun();
    useForgeStore.getState().setPhase('input');
    extensionSays('forge:classification:response', answer, CLASSIFICATION);
    expect(executed()).toBeUndefined();
  });
});

describe('directRun — the answer to a Clone directly, page or no page', () => {
  /** A run that does not anonymize, which asks nothing more of the source org. */
  const AS_READ: ForgeConfig = { ...CONFIG, anonymizePII: false };

  beforeEach(() => {
    mockSendBridgeMessage.mockClear();
    const store = useForgeStore.getState();
    store.reset();
    store.setConfig(AS_READ);
    store.awaitDirectRun(DISCOVERY);
    store.setPhase('discovery');
  });

  it('starts the run as its discovery answers, with no screen open to take the answer', () => {
    extensionSays('forge:discover:response', { graph: DISCOVERED });

    expect(sent('forge:classification:request')).toBeUndefined();
    expect(executed()).toEqual({
      graph: DISCOVERED,
      config: AS_READ,
      anonymizationRules: useForgeStore.getState().anonymizationRules,
      reviewSkipped: true,
    });
    const state = useForgeStore.getState();
    expect(state.phase).toBe('execution');
    expect(state.executionRequestId).toBe('wv-run-1');
    expect(state.reviewSkipped).toBe(true);
    expect(state.directDiscoveryId).toBeNull();
  });

  it('takes no answer to another discovery, nor one with no graph', () => {
    extensionSays('forge:discover:response', { graph: DISCOVERED }, 'wv-discover-other');
    extensionSays('forge:discover:response', { graph: DISCOVERED }, null);
    extensionSays('forge:discover:response', { graph: null });

    expect(executed()).toBeUndefined();
    expect(useForgeStore.getState().directDiscoveryId).toBe(DISCOVERY);
    expect(useForgeStore.getState().phase).toBe('discovery');
  });

  it('takes nothing once no Clone directly waits, nor any discovery', () => {
    useForgeStore.getState().settleDirectRun();

    extensionSays('forge:discover:response', { graph: DISCOVERED });

    expect(executed()).toBeUndefined();
    expect(useForgeStore.getState().graph).toBeNull();
  });

  it('starts nothing for a Clone directly whose discovery was superseded, and says why', () => {
    extensionSays('forge:discover:error', {
      message: 'The discovery was stopped (English, from the extension).',
      code: 'DISCOVERY_SUPERSEDED',
      retryable: true,
    });
    extensionSays('forge:discover:response', { graph: DISCOVERED });

    const state = useForgeStore.getState();
    expect(state.directDiscoveryId).toBeNull();
    expect(state.directDiscoveryError).toBe(i18n.t('forge.discoverySuperseded'));
    expect(executed()).toBeUndefined();
  });

  it('keeps the error its discovery ended on for the screen, and starts nothing', () => {
    extensionSays('forge:discover:error', { message: 'INVALID_SESSION_ID: session expired' });
    extensionSays('forge:discover:response', { graph: DISCOVERED });

    expect(executed()).toBeUndefined();
    const state = useForgeStore.getState();
    expect(state.directDiscoveryError).toBe('INVALID_SESSION_ID: session expired');
    expect(state.directDiscoveryId).toBeNull();
    expect(state.phase).toBe('discovery');
  });

  it('says in the words of the page that a certificate kept its discovery from the org', () => {
    extensionSays('forge:discover:error', CERTIFICATE_REFUSED);

    expect(useForgeStore.getState().directDiscoveryError).toBe(CERTIFICATE_REFUSED_SAID);
  });

  it('starts nothing for a Clone directly left before its discovery answered', () => {
    useForgeStore.getState().settleDirectRun();
    useForgeStore.getState().setPhase('input');

    extensionSays('forge:discover:response', { graph: DISCOVERED });

    expect(executed()).toBeUndefined();
    expect(useForgeStore.getState().phase).toBe('input');
  });

  it('ignores a message from another origin', () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://example.invalid',
        data: {
          id: 'ext-forged',
          type: 'forge:discover:response',
          correlationId: DISCOVERY,
          payload: { graph: DISCOVERED },
        },
      }),
    );

    expect(executed()).toBeUndefined();
  });
});

describe('directRun — the answer to the discovery the screen waits on, page or no page', () => {
  beforeEach(() => {
    mockSendBridgeMessage.mockClear();
    const store = useForgeStore.getState();
    store.reset();
    store.setConfig(CONFIG);
    store.awaitDiscovery(DISCOVERY);
    store.setPhase('discovery');
  });

  it('puts its graph in the store as Review will send it, with no screen open, and starts no run', () => {
    useForgeStore.getState().setAnonymizationPresetId('preset:gdpr-default');

    extensionSays('forge:discover:response', { graph: DISCOVERED });

    const state = useForgeStore.getState();
    expect(state.graph?.nodes[0].anonymizeFields).toEqual(['Email']);
    expect(state.discoveryId).toBeNull();
    expect(state.phase).toBe('discovery');
    expect(executed()).toBeUndefined();
  });

  it('keeps the error its discovery ended on for the screen, with no screen open', () => {
    extensionSays('forge:discover:error', { message: 'INVALID_SESSION_ID: session expired' });
    extensionSays('forge:discover:response', { graph: DISCOVERED });

    const state = useForgeStore.getState();
    expect(state.discoveryError).toBe('INVALID_SESSION_ID: session expired');
    expect(state.discoveryId).toBeNull();
    expect(state.graph).toBeNull();
  });

  it.each([
    ['DISCOVERY_SUPERSEDED', 'forge.discoverySuperseded'],
    ['DISCOVERY_STOPPED', 'forge.discoveryStopped'],
  ])(
    'says in the user’s language that its discovery was stopped (%s), and stops waiting on it',
    (code, key) => {
      // Stopped for a newer discovery, or from Live Operations, it answered
      // nothing, and the screen waited on it for good.
      extensionSays('forge:discover:error', {
        message: 'The discovery was stopped (English, from the extension).',
        code,
        retryable: true,
      });

      const state = useForgeStore.getState();
      expect(state.discoveryId).toBeNull();
      expect(state.discoveryError).toBe(i18n.t(key));
      expect(state.discoveryError).not.toContain('English');
    },
  );

  it('says a record the source does not hold in the page’s words, and offers no graph of an earlier record', () => {
    // The graph of the record before stayed under the error, its Review and
    // its Execute with it, for a run whose record is not there.
    const { setGraph } = useForgeStore.getState();
    setGraph(DISCOVERED);
    extensionSays('forge:discover:error', {
      message: 'The Contact record to clone is not in the source org',
      code: 'RECORD_NOT_FOUND',
      retryable: true,
      objectApiName: 'Contact',
      filtered: false,
    });

    const state = useForgeStore.getState();
    expect(state.discoveryError).toContain(`The Contact record ${CONFIG.recordId} is not in`);
    expect(state.graph).toBeNull();

    // Of another discovery, it takes nothing.
    setGraph(DISCOVERED);
    extensionSays(
      'forge:discover:error',
      { message: '', code: 'RECORD_NOT_FOUND', objectApiName: 'Contact' },
      'wv-discover-other',
    );
    expect(useForgeStore.getState().graph).not.toBeNull();
  });

  it('takes no answer or error of another discovery, nor an answer with no graph', () => {
    extensionSays('forge:discover:response', { graph: DISCOVERED }, 'wv-discover-other');
    extensionSays('forge:discover:response', { graph: DISCOVERED }, null);
    extensionSays('forge:discover:error', { message: 'Not this one' }, 'wv-discover-other');
    extensionSays('forge:discover:response', { graph: null });

    const state = useForgeStore.getState();
    expect(state.graph).toBeNull();
    expect(state.discoveryError).toBeNull();
    expect(state.discoveryId).toBe(DISCOVERY);
  });

  it('never puts the graph of a discovery replaced by a newer one in place of the newer one’s', () => {
    const newer = 'wv-discover-2';
    const newerGraph: ForgeGraph = { ...DISCOVERED, totalRecords: 7 };
    useForgeStore.getState().awaitDiscovery(newer);

    // The replaced one answers before the newer one, then after it.
    extensionSays('forge:discover:response', { graph: DISCOVERED });
    expect(useForgeStore.getState().graph).toBeNull();
    extensionSays('forge:discover:response', { graph: newerGraph }, newer);
    extensionSays('forge:discover:response', { graph: DISCOVERED });
    extensionSays('forge:discover:error', { message: 'Aborted' });

    expect(useForgeStore.getState().graph).toBe(newerGraph);
    expect(useForgeStore.getState().discoveryError).toBeNull();
  });

  it('takes nothing of a discovery left for the input screen', () => {
    useForgeStore.getState().settleDiscovery();
    useForgeStore.getState().setPhase('input');

    extensionSays('forge:discover:response', { graph: DISCOVERED });
    extensionSays('forge:discover:error', { message: 'Aborted' });

    expect(useForgeStore.getState().graph).toBeNull();
    expect(useForgeStore.getState().discoveryError).toBeNull();
  });

  it('ignores a message from another origin', () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://example.invalid',
        data: {
          id: 'ext-forged',
          type: 'forge:discover:response',
          correlationId: DISCOVERY,
          payload: { graph: DISCOVERED },
        },
      }),
    );

    expect(useForgeStore.getState().graph).toBeNull();
    expect(useForgeStore.getState().discoveryId).toBe(DISCOVERY);
  });
});

describe('sendDiscovery', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
    useForgeStore.getState().setPhase('discovery');
  });

  it('waits on the discovery it sends, a Clone directly’s only when it is asked to be', () => {
    const send = vi.fn();

    sendDiscovery(send, CONFIG);
    const [plain] = send.mock.calls[0] as [{ id: string; type: string; payload: unknown }];
    expect(plain.type).toBe('forge:discover');
    expect(plain.payload).toEqual({ config: CONFIG });
    expect(useForgeStore.getState().discoveryId).toBe(plain.id);
    expect(useForgeStore.getState().directDiscoveryId).toBeNull();

    sendDiscovery(send, CONFIG, true);
    const [direct] = send.mock.calls.at(-1) as [{ id: string }];
    expect(useForgeStore.getState().directDiscoveryId).toBe(direct.id);
    expect(useForgeStore.getState().discoveryId).toBeNull();
  });

  it('stops the discovery it still waited on, by its request, before it sends the next', () => {
    // The extension no longer stops a discovery for a newer one — that
    // silenced another panel's — and the replaced one's answer is not taken.
    const send = vi.fn();
    sendDiscovery(send, CONFIG);
    const [first] = send.mock.calls[0] as [{ id: string }];

    sendDiscovery(send, CONFIG);

    const sent = send.mock.calls.slice(1).map(([m]) => m as { type: string; payload: unknown });
    expect(sent.map((m) => m.type)).toEqual(['forge:abort', 'forge:discover']);
    expect(sent[0].payload).toEqual({ requestId: first.id });
  });

  it('sends no stop when no discovery waits', () => {
    const send = vi.fn();
    sendDiscovery(send, CONFIG);

    expect(send.mock.calls.map(([m]) => (m as { type: string }).type)).toEqual(['forge:discover']);
  });
});

describe('adoptDiscoveredGraph', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
  });

  it('narrows the fields to anonymize to the preset the run kept', () => {
    useForgeStore.getState().setConfig(CONFIG);
    useForgeStore.getState().setAnonymizationPresetId('preset:gdpr-default');

    adoptDiscoveredGraph(DISCOVERED);

    expect(useForgeStore.getState().graph?.nodes[0].anonymizeFields).toEqual(['Email']);
  });

  it('leaves the graph as discovered for a run that does not anonymize', () => {
    useForgeStore.getState().setConfig({ ...CONFIG, anonymizePII: false });
    useForgeStore.getState().setAnonymizationPresetId('preset:gdpr-default');

    adoptDiscoveredGraph(DISCOVERED);

    expect(useForgeStore.getState().graph).toBe(DISCOVERED);
  });

  it('puts back the fields a template anonymized, over its preset and among those found', () => {
    useForgeStore.getState().setConfig(CONFIG);
    useForgeStore.getState().setAnonymizationPresetId('preset:gdpr-default');
    useForgeStore
      .getState()
      .setAnonymizeFieldChoices([
        { objectApiName: 'Contact', fieldNames: ['Title', 'Description', 'Birthdate'] },
      ]);

    adoptDiscoveredGraph(DISCOVERED);

    expect(useForgeStore.getState().graph?.nodes[0].anonymizeFields).toEqual([
      'Title',
      'Description',
    ]);
  });

  it('leaves out of the graph the objects the run’s config leaves out', () => {
    useForgeStore.getState().setConfig({ ...CONFIG, excludedObjects: ['Contact'] });

    adoptDiscoveredGraph(DISCOVERED);

    expect(useForgeStore.getState().graph?.nodes[0]).toMatchObject({
      included: false,
      leftOutByUser: true,
    });
  });
});
