import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { AIChatHandler, MAX_CONVERSATIONS } from './AIChatHandler.js';
import type { HandlerDeps, InboundRequest } from '../HandlerTypes.js';
import type { BaseMessage } from '@sandforge/shared';
import { inboundRequest } from '../../../test/mockFactories.js';
import { AIAssistant, type AICallFn, type AIModelConfig } from '../../../modules/ai/AIAssistant.js';
import { SessionBudget } from '../../../adapters/ai/tokenBudget/SessionBudget.js';
import { englishErrorMessage } from '../../../adapters/ai/errorMessages.js';

vi.mock('../../../core/common/extractErrorMessage.js', () => ({
  extractErrorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

/** In-memory store for ConfigStore mock. */
type StoreData = Record<string, { value: string; category: string }>;

function createMockConfigStore(): HandlerDeps['configStore'] & {
  _data: StoreData;
} {
  const data: StoreData = {};
  return {
    _data: data,
    get: vi.fn(<T>(key: string): T | undefined => {
      const entry = data[key];
      if (!entry) return undefined;
      return JSON.parse(entry.value) as T;
    }),
    set: vi.fn(<T>(key: string, value: T, category: string = 'general') => {
      data[key] = { value: JSON.stringify(value), category };
    }),
    delete: vi.fn((key: string): boolean => {
      if (!(key in data)) return false;
      delete data[key];
      return true;
    }),
    has: vi.fn((key: string) => key in data),
    getByCategory: vi.fn(),
    getAllKeys: vi.fn(() => Object.keys(data)),
    getKeysByPrefix: vi.fn((prefix: string) =>
      Object.keys(data).filter((k) => k.startsWith(prefix)),
    ),
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  } as unknown as HandlerDeps['configStore'] & { _data: StoreData };
}

function createMockDeps(): HandlerDeps {
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as unknown as HandlerDeps['stateSync'],
    orgManager: {} as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: createMockConfigStore(),
    secretVault: {
      hasSecret: vi.fn().mockResolvedValue(false),
      storeSecret: vi.fn().mockResolvedValue(undefined),
    } as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    nextId: vi.fn().mockReturnValue('test-id'),
  };
}

function createMsg(
  type: string,
  payload: Record<string, unknown> = {},
): InboundRequest & { payload: Record<string, unknown> } {
  return inboundRequest({ id: 'msg-1', type, timestamp: Date.now(), payload });
}

function createMockAssistant(
  overrides: Record<string, unknown> = {},
): NonNullable<Parameters<AIChatHandler['setAIAssistant']>[0]> {
  return {
    chat: vi.fn().mockResolvedValue({
      id: 'resp-1',
      role: 'assistant',
      content: 'Hello!',
      timestamp: new Date().toISOString(),
      tokenCount: 10,
    }),
    createConversation: vi.fn().mockReturnValue({
      id: 'conv-1',
      title: 'Test',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
      totalTokens: 0,
    }),
    getConversation: vi.fn().mockReturnValue(undefined),
    listConversations: vi.fn().mockReturnValue([]),
    deleteConversation: vi.fn().mockReturnValue(true),
    ...overrides,
  } as unknown as NonNullable<Parameters<AIChatHandler['setAIAssistant']>[0]>;
}

describe('AIChatHandler', () => {
  let handler: AIChatHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    deps = createMockDeps();
    handler = new AIChatHandler(deps);
  });

  it('returns false for unrelated message types', async () => {
    const result = await handler.handle(createMsg('org:list'));
    expect(result).toBe(false);
  });

  describe('what it says for itself', () => {
    /** The host's sentences, each told by its kind: the editor's language is the host's. */
    const inTheEditorsLanguage = (): void => {
      deps.services = {
        aiErrorMessage: (kind: string) => `<${kind}>`,
      } as unknown as HandlerDeps['services'];
    };
    const said = (): unknown[] =>
      (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map(([m]) => m.payload as { message?: string; error?: string })
        .map((payload) => payload.message ?? payload.error)
        .filter((text) => text !== undefined);

    it.each([
      ['ai:chat', { conversationId: 'c1', message: 'hello' }],
      ['ai:conversation:create', { title: 'Test' }],
    ])(
      '%s without an assistant: no key is stored, or AI is off when one is',
      async (type, payload) => {
        inTheEditorsLanguage();

        await handler.handle(createMsg(type, payload));
        vi.mocked(deps.secretVault.hasSecret).mockResolvedValue(true);
        await handler.handle(createMsg(type, payload));
        // The vault did not answer: AI is off all the same.
        vi.mocked(deps.secretVault.hasSecret).mockRejectedValue(new Error('keyring locked'));
        await handler.handle(createMsg(type, payload));

        expect(said()).toEqual(['<no-key>', '<off>', '<off>']);
      },
    );

    it('a conversation this machine no longer keeps, its id in the log alone', async () => {
      inTheEditorsLanguage();

      await handler.handle(createMsg('ai:conversation:load', { conversationId: 'conv-gone' }));

      expect(said()).toEqual(['<conversation-gone>']);
      expect(vi.mocked(deps.log).mock.calls.flat().join('\n')).toMatch(/not found.*conv-gone/);
    });

    it('a setting that could not be written', async () => {
      inTheEditorsLanguage();

      await handler.handle(createMsg('ai:settings', { enabled: true }));

      expect(said()).toEqual(['<setting-not-written>']);
    });

    it('is English with no host to word it', async () => {
      await handler.handle(createMsg('ai:chat', { conversationId: 'c1', message: 'hello' }));

      expect(said()).toEqual([
        'No Anthropic API key is stored. Save yours in SandForge Settings > AI > API key.',
      ]);
    });
  });

  describe('ai:chat', () => {
    it('sends error when aiAssistant is not set', async () => {
      const result = await handler.handle(
        createMsg('ai:chat', { conversationId: 'c1', message: 'hello' }),
      );
      expect(result).toBe(true);
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ai:error' }),
      );
    });

    it('sends chat response with correlationId', async () => {
      const conv = {
        id: 'conv-1',
        title: 'Test',
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'hi',
            timestamp: new Date().toISOString(),
          },
          {
            id: 'resp-1',
            role: 'assistant',
            content: 'Hello!',
            timestamp: new Date().toISOString(),
            tokenCount: 10,
          },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        totalTokens: 10,
      };
      const mockAssistant = createMockAssistant({
        getConversation: vi.fn().mockReturnValue(conv),
      });
      handler.setAIAssistant(mockAssistant);

      const msg = createMsg('ai:chat', {
        conversationId: 'conv-1',
        message: 'hi',
      });
      await handler.handle(msg);

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:chat:response',
          correlationId: 'msg-1',
        }),
      );
    });

    it('persists conversation to ConfigStore after chat', async () => {
      const conv = {
        id: 'conv-1',
        title: 'Test',
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'hi',
            timestamp: new Date().toISOString(),
          },
          {
            id: 'resp-1',
            role: 'assistant',
            content: 'Hello!',
            timestamp: new Date().toISOString(),
            tokenCount: 10,
          },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        totalTokens: 10,
      };
      const mockAssistant = createMockAssistant({
        getConversation: vi.fn().mockReturnValue(conv),
      });
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-1', message: 'hi' }));

      // Should have saved both the conversation and the index
      expect(deps.configStore.set).toHaveBeenCalledWith(
        'ai:conversation:conv-1',
        expect.objectContaining({ id: 'conv-1', title: 'Test' }),
        'ai',
      );
      expect(deps.configStore.set).toHaveBeenCalledWith(
        'ai:conversations:index',
        expect.arrayContaining([expect.objectContaining({ id: 'conv-1' })]),
        'ai',
      );
    });
  });

  describe('ai:conversation:create', () => {
    it('persists new conversation to ConfigStore', async () => {
      const mockAssistant = createMockAssistant();
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:conversation:create', { title: 'New Chat' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:conversation:created',
          correlationId: 'msg-1',
        }),
      );
      expect(deps.configStore.set).toHaveBeenCalledWith(
        'ai:conversation:conv-1',
        expect.objectContaining({ id: 'conv-1' }),
        'ai',
      );
    });

    it('sends error when aiAssistant is not set', async () => {
      await handler.handle(createMsg('ai:conversation:create', { title: 'Test' }));
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ai:error' }),
      );
    });
  });

  describe('ai:conversation:list', () => {
    it('returns conversations from ConfigStore index', async () => {
      const index = [
        {
          id: 'conv-1',
          title: 'Chat 1',
          createdAt: '2025-01-01T00:00:00Z',
          messageCount: 5,
        },
        {
          id: 'conv-2',
          title: 'Chat 2',
          createdAt: '2025-01-02T00:00:00Z',
          messageCount: 3,
        },
      ];
      deps.configStore.set('ai:conversations:index', index, 'ai');

      await handler.handle(createMsg('ai:conversation:list'));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:conversation:list:response',
          correlationId: 'msg-1',
          payload: expect.objectContaining({ conversations: index }),
        }),
      );
    });

    it('returns empty array when no conversations exist', async () => {
      await handler.handle(createMsg('ai:conversation:list'));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:conversation:list:response',
          payload: expect.objectContaining({ conversations: [] }),
        }),
      );
    });
  });

  describe('ai:conversation:load', () => {
    it('loads from memory when AI assistant is active', async () => {
      const conv = {
        id: 'conv-1',
        title: 'Test',
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'hi',
            timestamp: new Date().toISOString(),
          },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        totalTokens: 0,
      };
      const mockAssistant = createMockAssistant({
        getConversation: vi.fn().mockReturnValue(conv),
      });
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:conversation:load', { conversationId: 'conv-1' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:conversation:loaded',
          correlationId: 'msg-1',
        }),
      );
    });

    it('falls back to ConfigStore when not in memory', async () => {
      const persisted = {
        id: 'conv-old',
        title: 'Old Chat',
        messages: [
          {
            id: 'm1',
            role: 'user',
            content: 'old message',
            timestamp: '2025-01-01T00:00:00Z',
          },
        ],
        createdAt: '2025-01-01T00:00:00Z',
        updatedAt: '2025-01-01T00:00:00Z',
      };
      deps.configStore.set('ai:conversation:conv-old', persisted, 'ai');

      const mockAssistant = createMockAssistant({
        getConversation: vi.fn().mockReturnValue(undefined),
      });
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:conversation:load', { conversationId: 'conv-old' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:conversation:loaded',
          correlationId: 'msg-1',
          payload: expect.objectContaining({
            conversation: expect.objectContaining({ id: 'conv-old' }),
          }),
        }),
      );
    });

    it('sends error when conversation not found anywhere', async () => {
      const mockAssistant = createMockAssistant({
        getConversation: vi.fn().mockReturnValue(undefined),
      });
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:conversation:load', { conversationId: 'missing' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ai:error' }),
      );
    });
  });

  describe('ai:conversation:delete', () => {
    it('removes from ConfigStore and updates index', async () => {
      // Pre-populate ConfigStore
      const index = [
        {
          id: 'conv-1',
          title: 'Chat 1',
          createdAt: '2025-01-01',
          messageCount: 2,
        },
        {
          id: 'conv-2',
          title: 'Chat 2',
          createdAt: '2025-01-02',
          messageCount: 1,
        },
      ];
      deps.configStore.set('ai:conversations:index', index, 'ai');
      deps.configStore.set(
        'ai:conversation:conv-1',
        {
          id: 'conv-1',
          title: 'Chat 1',
          messages: [],
          createdAt: '2025-01-01',
          updatedAt: '2025-01-01',
        },
        'ai',
      );

      const mockAssistant = createMockAssistant();
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:conversation:delete', { conversationId: 'conv-1' }));

      // Should have deleted the conversation key
      expect(deps.configStore.delete).toHaveBeenCalledWith('ai:conversation:conv-1');

      // Index should be updated without conv-1
      const updatedIndex = deps.configStore.get<Array<{ id: string }>>('ai:conversations:index');
      expect(updatedIndex).toHaveLength(1);
      expect(updatedIndex?.[0]?.id).toBe('conv-2');

      // Should send deleted response with correlationId
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:conversation:deleted',
          correlationId: 'msg-1',
          payload: expect.objectContaining({ conversationId: 'conv-1' }),
        }),
      );
    });

    it('also deletes from in-memory AI assistant', async () => {
      const mockAssistant = createMockAssistant();
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:conversation:delete', { conversationId: 'c1' }));
      expect(mockAssistant.deleteConversation).toHaveBeenCalledWith('c1');
    });
  });

  describe('persisted conversation after a VS Code restart', () => {
    const MODEL_CONFIG: AIModelConfig = {
      provider: 'anthropic',
      model: 'test-model',
      maxTokens: 1024,
    };

    /** A conversation written to the store by a previous VS Code session. */
    function persistOldConversation(): void {
      deps.configStore.set(
        'ai:conversation:conv-old',
        {
          id: 'conv-old',
          title: 'Yesterday',
          messages: [
            {
              id: 'm1',
              role: 'user',
              content: 'which object holds cases',
              timestamp: '2025-01-01T10:00:00Z',
            },
            {
              id: 'm2',
              role: 'assistant',
              content: 'Case',
              timestamp: '2025-01-01T10:00:01Z',
              tokenCount: 4,
            },
          ],
          createdAt: '2025-01-01T10:00:00Z',
          updatedAt: '2025-01-01T10:00:01Z',
        },
        'ai',
      );
      deps.configStore.set(
        'ai:conversations:index',
        [
          {
            id: 'conv-old',
            title: 'Yesterday',
            createdAt: '2025-01-01T10:00:00Z',
            messageCount: 2,
          },
        ],
        'ai',
      );
    }

    /** A brand-new assistant, i.e. the empty memory a restart leaves behind. */
    function freshAssistant(): { assistant: AIAssistant; callFn: ReturnType<typeof vi.fn> } {
      const callFn = vi.fn().mockResolvedValue({
        content: 'Yes, Case.',
        tokenCount: 6,
        model: 'test-model',
        durationMs: 1,
      });
      return {
        assistant: new AIAssistant(callFn as unknown as AICallFn, MODEL_CONFIG),
        callFn,
      };
    }

    /** Every `ai:error` message the handler pushed, most recent last. */
    function errorMessages(): string[] {
      return (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
        .map(([m]) => m as { type: string; payload: { message?: string } })
        .filter((m) => m.type === 'ai:error')
        .map((m) => m.payload.message ?? '');
    }

    it('answers a chat on a conversation reloaded after the restart', async () => {
      persistOldConversation();
      const { assistant } = freshAssistant();
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:conversation:load', { conversationId: 'conv-old' }));
      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-old', message: 'sure?' }));

      expect(errorMessages()).toEqual([]);
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ai:chat:response' }),
      );
    });

    it('answers a chat on a persisted conversation that was never reloaded', async () => {
      persistOldConversation();
      const { assistant } = freshAssistant();
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-old', message: 'sure?' }));

      expect(errorMessages()).toEqual([]);
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ai:chat:response' }),
      );
    });

    it('sends the persisted history to the model, in order', async () => {
      persistOldConversation();
      const { assistant, callFn } = freshAssistant();
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-old', message: 'sure?' }));

      const sent = (
        callFn.mock.calls[0]?.[0] as Array<{ role: string; content: string }> | undefined
      )?.filter((m) => m.role !== 'system');
      expect(sent).toEqual([
        { role: 'user', content: 'which object holds cases' },
        { role: 'assistant', content: 'Case' },
        { role: 'user', content: 'sure?' },
      ]);
    });

    // Stored before 1.39.7, a conversation can hold a question whose call
    // failed and the question asked after it: sent side by side while both
    // stayed in the window, where the models are trained on turns that
    // alternate.
    it('sends the two questions in a row of a conversation stored before 1.39.7 as one turn, and stores them as they were', async () => {
      persistOldConversation();
      const stored = deps.configStore.get<{ messages: Array<Record<string, unknown>> }>(
        'ai:conversation:conv-old',
      );
      deps.configStore.set(
        'ai:conversation:conv-old',
        {
          ...stored,
          messages: [
            {
              id: 'm0',
              role: 'user',
              content: 'where are cases kept?',
              timestamp: '2025-01-01T09:59:00Z',
            },
            ...(stored?.messages ?? []),
          ],
        },
        'ai',
      );
      const { assistant, callFn } = freshAssistant();
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-old', message: 'sure?' }));

      const sent = (
        callFn.mock.calls[0]?.[0] as Array<{ role: string; content: string }> | undefined
      )?.filter((m) => m.role !== 'system');
      expect(sent).toEqual([
        { role: 'user', content: 'where are cases kept?\n\nwhich object holds cases' },
        { role: 'assistant', content: 'Case' },
        { role: 'user', content: 'sure?' },
      ]);
      const saved = deps.configStore.get<{ messages: Array<{ content: string }> }>(
        'ai:conversation:conv-old',
      );
      expect(saved?.messages.map((m) => m.content)).toEqual([
        'where are cases kept?',
        'which object holds cases',
        'Case',
        'sure?',
        'Yes, Case.',
      ]);
    });

    it('keeps the restored history when persisting the new exchange', async () => {
      persistOldConversation();
      const { assistant } = freshAssistant();
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-old', message: 'sure?' }));

      const saved = deps.configStore.get<{
        id: string;
        title: string;
        createdAt: string;
        messages: Array<{ content: string }>;
      }>('ai:conversation:conv-old');
      expect(saved?.title).toBe('Yesterday');
      expect(saved?.createdAt).toBe('2025-01-01T10:00:00Z');
      expect(saved?.messages.map((m) => m.content)).toEqual([
        'which object holds cases',
        'Case',
        'sure?',
        'Yes, Case.',
      ]);
    });

    it('still errors on a conversation id nothing ever persisted', async () => {
      const { assistant } = freshAssistant();
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'ghost', message: 'hi' }));

      // What the page asked for by an id it does not show is named in the log.
      expect(errorMessages()).toEqual([englishErrorMessage('conversation-gone')]);
      expect(vi.mocked(deps.log).mock.calls.flat().join('\n')).toContain('ghost');
    });

    it('drops a restored conversation from memory and store on delete', async () => {
      persistOldConversation();
      const { assistant } = freshAssistant();
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-old', message: 'sure?' }));
      // Without this the memory assertion below would pass whether or not the
      // chat restored the conversation in the first place.
      expect(assistant.getConversation('conv-old')).toBeDefined();
      await handler.handle(createMsg('ai:conversation:delete', { conversationId: 'conv-old' }));

      expect(assistant.getConversation('conv-old')).toBeUndefined();
      expect(deps.configStore.get('ai:conversation:conv-old')).toBeUndefined();
      expect(deps.configStore.get<Array<{ id: string }>>('ai:conversations:index')).toEqual([]);
    });
  });

  describe('the title the first answer sets', () => {
    // Every conversation kept the title it was created with, "New Chat", and
    // the list of fifty could not be told apart.
    it('is sent with the answer and kept in the index the list reads', async () => {
      const callFn = vi
        .fn<AICallFn>()
        .mockResolvedValue({ content: 'Case', tokenCount: 3, model: 'm', durationMs: 1 });
      const assistant = new AIAssistant(callFn, {
        provider: 'anthropic',
        model: 'test-model',
        maxTokens: 1024,
      });
      handler.setAIAssistant(assistant);
      await handler.handle(createMsg('ai:conversation:create', { title: 'New conversation' }));
      const [{ id }] = assistant.listConversations();

      await handler.handle(
        createMsg('ai:chat', { conversationId: id, message: 'Which object holds cases?' }),
      );
      await handler.handle(createMsg('ai:conversation:list'));

      const posted = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> });
      const answer = posted.find((m) => m.type === 'ai:chat:response');
      expect(answer?.payload.title).toBe('Which object holds cases?');
      const list = posted.find((m) => m.type === 'ai:conversation:list:response');
      expect(list?.payload.conversations).toEqual([
        expect.objectContaining({ id, title: 'Which object holds cases?', messageCount: 2 }),
      ]);
    });
  });

  describe('a question the model did not answer', () => {
    // The AI page drops a failed question from the thread on the strength of
    // this: reloaded, the conversation is what the next turn sends.
    it('is neither stored nor shown when the conversation is loaded again', async () => {
      const callFn = vi
        .fn<AICallFn>()
        .mockRejectedValueOnce(new Error('The model declined to answer this request.'))
        .mockResolvedValueOnce({ content: 'Case', tokenCount: 3, model: 'm', durationMs: 1 });
      const assistant = new AIAssistant(callFn, {
        provider: 'anthropic',
        model: 'test-model',
        maxTokens: 1024,
      });
      handler.setAIAssistant(assistant);
      await handler.handle(createMsg('ai:conversation:create', { title: 'Cases' }));
      const [{ id }] = assistant.listConversations();

      await handler.handle(createMsg('ai:chat', { conversationId: id, message: 'declined' }));
      await handler.handle(createMsg('ai:chat', { conversationId: id, message: 'which object?' }));
      await handler.handle(createMsg('ai:conversation:load', { conversationId: id }));

      const stored = deps.configStore.get<{ messages: Array<{ content: string }> }>(
        `ai:conversation:${id}`,
      );
      expect(stored?.messages.map((m) => m.content)).toEqual(['which object?', 'Case']);
      const loaded = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          ([m]) =>
            m as BaseMessage & {
              payload: { conversation?: { messages: Array<{ content: string }> } };
            },
        )
        .find((m) => m.type === 'ai:conversation:loaded');
      expect(loaded?.payload.conversation?.messages.map((m) => m.content)).toEqual([
        'which object?',
        'Case',
      ]);
    });
  });

  describe('a question asked while another waits in the same conversation', () => {
    /** An `ai:chat` request of its own id, as a panel sends it. */
    const ask = (id: string, conversationId: string, message: string) =>
      inboundRequest({
        id,
        type: 'ai:chat',
        timestamp: Date.now(),
        payload: { conversationId, message },
      });

    /**
     * A real assistant, set on the handler, whose calls to the model wait for
     * `answerAll`; each is answered "Case".
     */
    function waitingAssistant(): {
      assistant: AIAssistant;
      callFn: Mock<AICallFn>;
      answerAll: () => void;
    } {
      const answers: Array<() => void> = [];
      const callFn = vi.fn<AICallFn>(
        () =>
          new Promise((resolve) => {
            answers.push(() =>
              resolve({ content: 'Case', tokenCount: 3, model: 'test-model', durationMs: 1 }),
            );
          }),
      );
      const assistant = new AIAssistant(callFn, {
        provider: 'anthropic',
        model: 'test-model',
        maxTokens: 1024,
      });
      handler.setAIAssistant(assistant);
      return { assistant, callFn, answerAll: () => answers.forEach((answer) => answer()) };
    }

    /** Every message the handler posted, in order. */
    const postedMessages = () =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: { message?: unknown } });

    // A panel closed and opened again while a question waited knows nothing
    // of it, and its composer sent the next one: both went out, each without
    // the other in its history, and the store kept them in the order their
    // answers came.
    it('is refused with an error for its own request, and the first exchange alone is stored', async () => {
      const { assistant, callFn, answerAll } = waitingAssistant();
      await handler.handle(createMsg('ai:conversation:create', { title: 'Cases' }));
      const [{ id }] = assistant.listConversations();

      const first = handler.handle(ask('ask-1', id, 'which object holds cases?'));
      const second = handler.handle(ask('ask-2', id, 'and its fields?'));
      answerAll();
      await Promise.all([first, second]);

      expect(postedMessages().filter((m) => m.type === 'ai:error')).toEqual([
        expect.objectContaining({
          correlationId: 'ask-2',
          payload: {
            message:
              'An earlier question in this conversation is still waiting for its answer. ' +
              'Open the conversation again once it has come, then ask this one.',
          },
        }),
      ]);
      expect(
        postedMessages()
          .filter((m) => m.type === 'ai:chat:response')
          .map((m) => m.correlationId),
      ).toEqual(['ask-1']);
      expect(callFn).toHaveBeenCalledTimes(1);
      const stored = deps.configStore.get<{ messages: Array<{ content: string }> }>(
        `ai:conversation:${id}`,
      );
      expect(stored?.messages.map((m) => m.content)).toEqual(['which object holds cases?', 'Case']);
    });

    it('answers questions in two conversations at once, as before', async () => {
      const { assistant, answerAll } = waitingAssistant();
      await handler.handle(createMsg('ai:conversation:create', { title: 'Cases' }));
      await handler.handle(createMsg('ai:conversation:create', { title: 'Leads' }));
      const [cases, leads] = assistant.listConversations();

      const inCases = handler.handle(ask('ask-1', cases.id, 'which object holds cases?'));
      const inLeads = handler.handle(ask('ask-2', leads.id, 'which object holds leads?'));
      answerAll();
      await Promise.all([inCases, inLeads]);

      expect(postedMessages().filter((m) => m.type === 'ai:error')).toEqual([]);
      expect(
        postedMessages()
          .filter((m) => m.type === 'ai:chat:response')
          .map((m) => m.correlationId),
      ).toEqual(['ask-1', 'ask-2']);
    });
  });

  describe('a question stopped while it waits', () => {
    /** A real assistant whose calls wait until their signal aborts, as the adapter's do. */
    function stoppableAssistant(): { assistant: AIAssistant; callFn: Mock<AICallFn> } {
      const callFn = vi.fn<AICallFn>(
        (_messages, _config, options) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () =>
              reject(Object.assign(new Error('Request was aborted.'), { name: 'AbortError' })),
            );
          }),
      );
      const assistant = new AIAssistant(callFn, {
        provider: 'anthropic',
        model: 'test-model',
        maxTokens: 1024,
      });
      handler.setAIAssistant(assistant);
      return { assistant, callFn };
    }

    const postedMessages = () =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> });

    it('aborts the call and answers CANCELLED on the chat response, not ai:error', async () => {
      const { assistant, callFn } = stoppableAssistant();
      await handler.handle(createMsg('ai:conversation:create', { title: 'Cases' }));
      const [{ id }] = assistant.listConversations();

      const asked = handler.handle(
        inboundRequest({
          id: 'ask-1',
          type: 'ai:chat',
          timestamp: Date.now(),
          payload: { conversationId: id, message: 'a slow question' },
        }),
      );
      const signal = callFn.mock.calls[0][2]?.signal;
      expect(signal?.aborted).toBe(false);

      await handler.handle(createMsg('ai:chat:cancel', { conversationId: id }));
      await asked;

      expect(signal?.aborted).toBe(true);
      expect(postedMessages().filter((m) => m.type === 'ai:error')).toEqual([]);
      expect(postedMessages().filter((m) => m.type === 'ai:chat:response')).toEqual([
        expect.objectContaining({
          correlationId: 'ask-1',
          payload: { conversationId: id, code: 'CANCELLED' },
        }),
      ]);
      // Nothing of the question is kept, in memory or in the store.
      expect(assistant.getConversation(id)?.messages).toEqual([]);
      const stored = deps.configStore.get<{ messages: unknown[] }>(`ai:conversation:${id}`);
      expect(stored?.messages).toEqual([]);
    });

    it('leaves a conversation that waits on nothing as it is', async () => {
      stoppableAssistant();

      await handler.handle(createMsg('ai:chat:cancel', { conversationId: 'conv-idle' }));

      expect(postedMessages()).toEqual([]);
    });

    it('stops only the question of the conversation named', async () => {
      const { assistant, callFn } = stoppableAssistant();
      await handler.handle(createMsg('ai:conversation:create', { title: 'Cases' }));
      await handler.handle(createMsg('ai:conversation:create', { title: 'Leads' }));
      const [cases, leads] = assistant.listConversations();

      void handler.handle(createMsg('ai:chat', { conversationId: cases.id, message: 'q1' }));
      void handler.handle(createMsg('ai:chat', { conversationId: leads.id, message: 'q2' }));
      await handler.handle(createMsg('ai:chat:cancel', { conversationId: leads.id }));

      expect(callFn.mock.calls[0][2]?.signal?.aborted).toBe(false);
      expect(callFn.mock.calls[1][2]?.signal?.aborted).toBe(true);
      await handler.handle(createMsg('ai:chat:cancel', { conversationId: cases.id }));
    });
  });

  describe('an answer that comes once the assistant was replaced', () => {
    const CONFIG: AIModelConfig = { provider: 'anthropic', model: 'test-model', maxTokens: 1024 };

    /** A real assistant whose call to the model waits for `answer`, and is answered "Case". */
    function waitingAssistant(): { assistant: AIAssistant; answer: () => void } {
      let answer: () => void = () => undefined;
      const assistant = new AIAssistant(
        vi.fn<AICallFn>(
          () =>
            new Promise((resolve) => {
              answer = () =>
                resolve({ content: 'Case', tokenCount: 3, model: 'test-model', durationMs: 1 });
            }),
        ),
        CONFIG,
      );
      return { assistant, answer: () => answer() };
    }

    /** Every message the handler posted, in order. */
    const postedMessages = () =>
      vi.mocked(deps.broker.postToWebview).mock.calls.map(([m]) => m as BaseMessage);

    /** The messages the store holds of a conversation, as the AI page reloads them. */
    const storedContents = (id: string) =>
      deps.configStore
        .get<{ messages: Array<{ content: string }> }>(`ai:conversation:${id}`)
        ?.messages.map((m) => m.content);

    // A change to a `sandforge.ai.*` setting builds a new assistant while a
    // question waits, and the exchange was stored from that one: holding no
    // copy of the conversation, it left the answer the user read unstored;
    // holding one restored before the answer came, it stored that copy, which
    // lacked the exchange.
    it.each([
      ['knows nothing of the conversation', false],
      ['holds the copy the store had before the answer', true],
    ] as const)(
      'stores the exchange of the assistant that answered, and nothing of one that %s',
      async (_state, restored) => {
        const first = waitingAssistant();
        handler.setAIAssistant(first.assistant);
        await handler.handle(createMsg('ai:conversation:create', { title: 'Cases' }));
        const [{ id }] = first.assistant.listConversations();

        const asked = handler.handle(
          createMsg('ai:chat', { conversationId: id, message: 'which object holds cases?' }),
        );
        const replacement = new AIAssistant(vi.fn<AICallFn>(), CONFIG);
        const copy = deps.configStore.get<{ id: string; title: string; createdAt: string }>(
          `ai:conversation:${id}`,
        );
        if (restored && copy) {
          replacement.restoreConversation({
            ...copy,
            messages: [],
            updatedAt: copy.createdAt,
            totalTokens: 0,
          });
        }
        handler.setAIAssistant(replacement);
        expect(replacement.getConversation(id) !== undefined).toBe(restored);
        first.answer();
        await asked;

        expect(storedContents(id)).toEqual(['which object holds cases?', 'Case']);
        expect(replacement.getConversation(id)?.messages ?? []).toEqual([]);
        expect(postedMessages().map((m) => m.type)).toEqual([
          'ai:conversation:created',
          'ai:chat:response',
        ]);
      },
    );

    // Unchecking `sandforge.ai.enabled` takes the assistant away: the answer
    // that came after it was reported as an error of the handler's own, and
    // the exchange the model had answered was not stored.
    it('answers and stores the exchange when AI was turned off while the question waited', async () => {
      const first = waitingAssistant();
      handler.setAIAssistant(first.assistant);
      await handler.handle(createMsg('ai:conversation:create', { title: 'Cases' }));
      const [{ id }] = first.assistant.listConversations();

      const asked = handler.handle(
        createMsg('ai:chat', { conversationId: id, message: 'which object holds cases?' }),
      );
      handler.setAIAssistant(undefined);
      first.answer();
      await asked;

      expect(postedMessages().map((m) => m.type)).toEqual([
        'ai:conversation:created',
        'ai:chat:response',
      ]);
      expect(storedContents(id)).toEqual(['which object holds cases?', 'Case']);
    });
  });

  describe('message cap enforcement', () => {
    it('prunes messages exceeding 200 cap on save', async () => {
      // Create a conversation with 210 messages
      const messages = Array.from({ length: 210 }, (_, i) => ({
        id: `m-${i}`,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Message ${i}`,
        timestamp: new Date().toISOString(),
      }));
      const conv = {
        id: 'conv-big',
        title: 'Big Chat',
        messages,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        totalTokens: 0,
      };
      const mockAssistant = createMockAssistant({
        chat: vi.fn().mockResolvedValue({
          id: 'resp-new',
          role: 'assistant',
          content: 'Reply',
          timestamp: new Date().toISOString(),
          tokenCount: 5,
        }),
        getConversation: vi.fn().mockReturnValue(conv),
      });
      handler.setAIAssistant(mockAssistant);

      await handler.handle(createMsg('ai:chat', { conversationId: 'conv-big', message: 'test' }));

      // The saved conversation should have at most 200 messages
      const savedConv = deps.configStore.get<{
        messages: Array<{ id: string }>;
      }>('ai:conversation:conv-big');
      expect(savedConv).toBeDefined();
      expect(savedConv!.messages.length).toBeLessThanOrEqual(200);
    });
  });

  describe('correlationId propagation', () => {
    it('all responses include correlationId matching request id', async () => {
      const mockAssistant = createMockAssistant();
      handler.setAIAssistant(mockAssistant);

      // Test ai:conversation:create
      const createMsg1 = inboundRequest({
        id: 'req-create',
        type: 'ai:conversation:create',
        timestamp: Date.now(),
        payload: { title: 'T' },
      } as BaseMessage & { payload: Record<string, unknown> });
      await handler.handle(createMsg1);
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ correlationId: 'req-create' }),
      );

      // Test ai:status
      const statusMsg = inboundRequest({
        id: 'req-status',
        type: 'ai:status',
        timestamp: Date.now(),
        payload: {},
      } as BaseMessage & { payload: Record<string, unknown> });
      await handler.handle(statusMsg);
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ correlationId: 'req-status' }),
      );

      // Test ai:conversation:list
      const listMsg = inboundRequest({
        id: 'req-list',
        type: 'ai:conversation:list',
        timestamp: Date.now(),
        payload: {},
      } as BaseMessage & { payload: Record<string, unknown> });
      await handler.handle(listMsg);
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({ correlationId: 'req-list' }),
      );
    });
  });

  describe('ai:status', () => {
    it('returns status with correlationId', async () => {
      const result = await handler.handle(createMsg('ai:status'));
      expect(result).toBe(true);
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:status:response',
          correlationId: 'msg-1',
        }),
      );
    });

    // The AI page gauge starts empty each time it mounts and used to stay empty
    // until the next AI call pushed a fresh budget state.
    it('carries the shared token budget so a reopened AI page can show the gauge', async () => {
      const sessionBudget = new SessionBudget({ sessionId: 'ai-window', budget: 50_000 });
      sessionBudget.increment({
        input: 700,
        output: 300,
        cacheRead: 0,
        cacheCreate: 0,
        total: 1_000,
      });
      deps.services = { sessionBudget } as unknown as HandlerDeps['services'];
      (deps.secretVault.hasSecret as ReturnType<typeof vi.fn>).mockResolvedValue(true);
      handler.setAIAssistant(createMockAssistant());

      await handler.handle(createMsg('ai:status'));

      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .find((m) => m.type === 'ai:status:response');
      expect(response?.payload.budget).toMatchObject({ budget: 50_000, used: { total: 1_000 } });
      expect(response?.payload).not.toHaveProperty('usage');
    });

    // The Settings page shows this model next to the status. It named the
    // default whatever sandforge.ai.model said.
    it('names the model sandforge.ai.model names, which every AI call asks', async () => {
      deps.services = {
        getSandforgeSetting: <T>(key: string, fallback: T): T =>
          key === 'ai.model' ? ('claude-opus-4-8' as T) : fallback,
      } as unknown as HandlerDeps['services'];
      (deps.secretVault.hasSecret as ReturnType<typeof vi.fn>).mockResolvedValue(true);
      handler.setAIAssistant(createMockAssistant());

      await handler.handle(createMsg('ai:status'));

      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .find((m) => m.type === 'ai:status:response');
      expect(response?.payload).toMatchObject({ enabled: true, model: 'claude-opus-4-8' });
    });

    // The Settings page names the model the calls ask, and they ask it without
    // the spaces a pasted name kept around it.
    it('names the model sandforge.ai.model names without the spaces around it', async () => {
      deps.services = {
        getSandforgeSetting: <T>(key: string, fallback: T): T =>
          key === 'ai.model' ? (' claude-opus-4-8 ' as T) : fallback,
      } as unknown as HandlerDeps['services'];
      (deps.secretVault.hasSecret as ReturnType<typeof vi.fn>).mockResolvedValue(true);
      handler.setAIAssistant(createMockAssistant());

      await handler.handle(createMsg('ai:status'));

      const response = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
        .find((m) => m.type === 'ai:status:response');
      expect(response?.payload).toMatchObject({ enabled: true, model: 'claude-opus-4-8' });
    });

    // Emptied in the Settings editor, the setting holds an empty string: the
    // page named no model at all.
    it.each(['', '   '])(
      'names the default model when sandforge.ai.model holds %j',
      async (value) => {
        deps.services = {
          getSandforgeSetting: <T>(key: string, fallback: T): T =>
            key === 'ai.model' ? (value as T) : fallback,
        } as unknown as HandlerDeps['services'];
        (deps.secretVault.hasSecret as ReturnType<typeof vi.fn>).mockResolvedValue(true);
        handler.setAIAssistant(createMockAssistant());

        await handler.handle(createMsg('ai:status'));

        const response = vi
          .mocked(deps.broker.postToWebview)
          .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
          .find((m) => m.type === 'ai:status:response');
        expect(response?.payload).toMatchObject({ enabled: true, model: 'claude-sonnet-5' });
      },
    );
  });

  describe('ai:save-key', () => {
    it('saves key and responds with success and correlationId', async () => {
      const result = await handler.handle(
        inboundRequest(
          createMsg('ai:save-key', {
            apiKey: 'sk-test',
          }) as unknown as BaseMessage,
        ),
      );
      expect(result).toBe(true);
      expect(deps.secretVault.storeSecret).toHaveBeenCalledWith('ai.anthropic.key', 'sk-test');
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:save-key:response',
          correlationId: 'msg-1',
          payload: expect.objectContaining({ success: true }),
        }),
      );
    });

    it('turns AI on by writing sandforge.ai.enabled after the key is stored', async () => {
      const setSandforgeSetting = vi.fn().mockResolvedValue(undefined);
      deps.services = {
        setSandforgeSetting,
      } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(setSandforgeSetting).toHaveBeenCalledWith('ai.enabled', true);
    });

    // With sandforge.ai.enabled already true, writing it again raises no
    // configuration event, so nothing rebuilt the adapter: it kept the SDK
    // client built with the previous key until the window was reloaded.
    it('rebuilds the AI stack after storing the key, even when AI was already on', async () => {
      const reinitAI = vi.fn(() => Promise.resolve());
      deps.services = {
        setSandforgeSetting: vi.fn().mockResolvedValue(undefined),
        reinitAI,
      } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(reinitAI).toHaveBeenCalledTimes(1);
      expect(vi.mocked(deps.secretVault.storeSecret).mock.invocationCallOrder[0]).toBeLessThan(
        reinitAI.mock.invocationCallOrder[0],
      );
    });

    it('still reports success when rebuilding the AI stack fails', async () => {
      deps.services = {
        reinitAI: vi.fn(() => Promise.reject(new Error('keychain locked'))),
      } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:save-key:response',
          payload: expect.objectContaining({ success: true }),
        }),
      );
    });

    it('does not rebuild the AI stack when the key could not be stored', async () => {
      const reinitAI = vi.fn(() => Promise.resolve());
      deps.services = { reinitAI } as unknown as HandlerDeps['services'];
      (deps.secretVault.storeSecret as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('keychain locked'),
      );

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(reinitAI).not.toHaveBeenCalled();
    });

    it('does not enable AI when the key could not be stored', async () => {
      const setSandforgeSetting = vi.fn().mockResolvedValue(undefined);
      deps.services = {
        setSandforgeSetting,
      } as unknown as HandlerDeps['services'];
      (deps.secretVault.storeSecret as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('keychain locked'),
      );

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(setSandforgeSetting).not.toHaveBeenCalled();
      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:save-key:response',
          payload: expect.objectContaining({ success: false }),
        }),
      );
    });

    it('still reports success when the settings backend cannot enable AI', async () => {
      deps.services = {
        setSandforgeSetting: vi.fn().mockRejectedValue(new Error('config write refused')),
      } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:save-key:response',
          payload: expect.objectContaining({ success: true }),
        }),
      );
    });

    it('still reports success when no settings backend is injected at all', async () => {
      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:save-key:response',
          payload: expect.objectContaining({ success: true }),
        }),
      );
    });

    it('pushes a fresh ai:status:response so the webview flips without a reload', async () => {
      deps.services = {
        setSandforgeSetting: vi.fn().mockResolvedValue(undefined),
      } as unknown as HandlerDeps['services'];
      (deps.secretVault.hasSecret as ReturnType<typeof vi.fn>).mockResolvedValue(true);
      handler.setAIAssistant(createMockAssistant());

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(deps.broker.postToWebview).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ai:status:response',
          payload: expect.objectContaining({ enabled: true }),
        }),
      );
    });
  });

  describe('what a saved key turns on', () => {
    /** Settings written, in order, and a vault that holds a key once one is stored. */
    function withSettings(hadKey: boolean): Array<[string, unknown]> {
      const written: Array<[string, unknown]> = [];
      deps.services = {
        setSandforgeSetting: vi.fn(async (key: string, value: unknown) => {
          written.push([key, value]);
        }),
        getSandforgeSetting: vi.fn((_key: string, fallback: unknown) => fallback),
        reinitAI: vi.fn(() => Promise.resolve()),
      } as unknown as HandlerDeps['services'];
      vi.mocked(deps.secretVault.hasSecret).mockResolvedValue(hadKey);
      return written;
    }

    it('sends no failed run to the model after the first key is saved, unless the page was told yes', async () => {
      // Saved to try the chat, a key turned on the sending of every failed
      // run's error message too: the setting defaults to true.
      const written = withSettings(false);

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test' }));

      expect(written).toEqual([
        ['ai.errorResolution', false],
        ['ai.enabled', true],
      ]);
    });

    it('turns the fix suggestions on with the first key when the page was told yes', async () => {
      const written = withSettings(false);

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-test', errorResolution: true }));

      expect(written).toEqual([
        ['ai.errorResolution', true],
        ['ai.enabled', true],
      ]);
    });

    it('leaves the fix suggestions as they are when a key replaces another', async () => {
      const written = withSettings(true);

      await handler.handle(createMsg('ai:save-key', { apiKey: 'sk-other' }));

      expect(written).toEqual([['ai.enabled', true]]);
    });
  });

  describe('ai:settings', () => {
    it('turns AI off, rebuilds the stack, and says where AI stands', async () => {
      const setSandforgeSetting = vi.fn().mockResolvedValue(undefined);
      const reinitAI = vi.fn(() => Promise.resolve());
      deps.services = {
        setSandforgeSetting,
        reinitAI,
        getSandforgeSetting: vi.fn((_key: string, fallback: unknown) => fallback),
      } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:settings', { enabled: false }));

      expect(setSandforgeSetting).toHaveBeenCalledWith('ai.enabled', false);
      expect(reinitAI).toHaveBeenCalledTimes(1);
      const types = vi.mocked(deps.broker.postToWebview).mock.calls.map(([m]) => m.type);
      expect(types).toEqual(['ai:settings:response', 'ai:status:response']);
      expect(vi.mocked(deps.broker.postToWebview).mock.calls[0][0]).toMatchObject({
        correlationId: 'msg-1',
        payload: { success: true },
      });
    });

    it('turns the fix suggestions for failed runs off on their own', async () => {
      const setSandforgeSetting = vi.fn().mockResolvedValue(undefined);
      deps.services = { setSandforgeSetting } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:settings', { errorResolution: false }));

      expect(setSandforgeSetting).toHaveBeenCalledTimes(1);
      expect(setSandforgeSetting).toHaveBeenCalledWith('ai.errorResolution', false);
    });

    it('says the setting was not written when there is nothing to write it with', async () => {
      await handler.handle(createMsg('ai:settings', { enabled: true }));

      expect(vi.mocked(deps.broker.postToWebview).mock.calls[0][0]).toMatchObject({
        type: 'ai:settings:response',
        payload: { success: false },
      });
    });

    it('reports whether a key is stored and whether failed runs are sent, in its status', async () => {
      vi.mocked(deps.secretVault.hasSecret).mockResolvedValue(true);
      deps.services = {
        getSandforgeSetting: vi.fn((key: string, fallback: unknown) =>
          key === 'ai.errorResolution' ? false : fallback,
        ),
      } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:status'));

      expect(vi.mocked(deps.broker.postToWebview).mock.calls[0][0]).toMatchObject({
        type: 'ai:status:response',
        payload: { enabled: false, hasKey: true, errorResolution: false },
      });
    });
  });

  describe('ai:remove-key', () => {
    it('removes the key, turns AI off, deletes the conversations and rebuilds the stack', async () => {
      const store = deps.configStore as unknown as { _data: Record<string, unknown> };
      deps.configStore.set('ai:conversation:c1', { id: 'c1' }, 'ai');
      deps.configStore.set('ai:conversation:c2', { id: 'c2' }, 'ai');
      deps.configStore.set(
        'ai:conversations:index',
        [
          { id: 'c1', title: 'one', createdAt: '2026-10-01T00:00:00.000Z', messageCount: 2 },
          { id: 'c2', title: 'two', createdAt: '2026-10-02T00:00:00.000Z', messageCount: 4 },
        ],
        'ai',
      );
      const deleteSecret = vi.fn().mockResolvedValue(undefined);
      (deps.secretVault as unknown as { deleteSecret: typeof deleteSecret }).deleteSecret =
        deleteSecret;
      const assistant = createMockAssistant();
      handler.setAIAssistant(assistant);
      const setSandforgeSetting = vi.fn().mockResolvedValue(undefined);
      const reinitAI = vi.fn(() => Promise.resolve());
      deps.services = { setSandforgeSetting, reinitAI } as unknown as HandlerDeps['services'];

      await handler.handle(createMsg('ai:remove-key'));

      expect(deleteSecret).toHaveBeenCalledWith('ai.anthropic.key');
      expect(setSandforgeSetting).toHaveBeenCalledWith('ai.enabled', false);
      expect(reinitAI).toHaveBeenCalledTimes(1);
      expect(assistant.deleteConversation).toHaveBeenCalledWith('c1');
      expect(assistant.deleteConversation).toHaveBeenCalledWith('c2');
      expect(Object.keys(store._data).filter((k) => k.startsWith('ai:conversation:'))).toEqual([]);
      expect(deps.configStore.get('ai:conversations:index')).toEqual([]);
      expect(vi.mocked(deps.broker.postToWebview).mock.calls[0][0]).toMatchObject({
        type: 'ai:remove-key:response',
        correlationId: 'msg-1',
        payload: { success: true, conversationsDeleted: 2 },
      });
    });

    it('says it failed when the vault would not let go of the key', async () => {
      (deps.secretVault as unknown as { deleteSecret: () => Promise<void> }).deleteSecret = vi
        .fn()
        .mockRejectedValue(new Error('keychain locked'));

      await handler.handle(createMsg('ai:remove-key'));

      expect(vi.mocked(deps.broker.postToWebview).mock.calls[0][0]).toMatchObject({
        type: 'ai:remove-key:response',
        payload: { success: false, error: 'keychain locked' },
      });
    });
  });

  describe('how many conversations are kept', () => {
    it(`keeps the ${MAX_CONVERSATIONS} written to most recently, and deletes the others whole`, async () => {
      // Every conversation ever started stayed in VS Code's global state, in
      // full, AI off or the key gone.
      const index = Array.from({ length: MAX_CONVERSATIONS }, (_, i) => {
        const day = String(i + 1).padStart(2, '0');
        return {
          id: `old-${i}`,
          title: `old ${i}`,
          createdAt: `2026-01-01T00:00:${day.slice(-2)}.000Z`,
          // The first one was written to last of all: it stays.
          updatedAt: i === 0 ? '2026-09-30T00:00:00.000Z' : `2026-02-01T00:00:${day}.000Z`,
          messageCount: 2,
        };
      });
      deps.configStore.set('ai:conversations:index', index, 'ai');
      for (const entry of index) {
        deps.configStore.set(`ai:conversation:${entry.id}`, { id: entry.id }, 'ai');
      }
      const now = new Date().toISOString();
      const assistant = createMockAssistant({
        createConversation: vi.fn().mockReturnValue({
          id: 'new-1',
          title: 'New',
          createdAt: now,
          updatedAt: now,
          messages: [],
          totalTokens: 0,
        }),
      });
      handler.setAIAssistant(assistant);

      await handler.handle(createMsg('ai:conversation:create', { title: 'New' }));

      const kept = deps.configStore.get<Array<{ id: string }>>('ai:conversations:index') ?? [];
      expect(kept).toHaveLength(MAX_CONVERSATIONS);
      expect(kept.map((e) => e.id)).toContain('new-1');
      expect(kept.map((e) => e.id)).toContain('old-0');
      // The one written to least recently, the second, is gone, whole.
      expect(kept.map((e) => e.id)).not.toContain('old-1');
      expect(deps.configStore.get('ai:conversation:old-1')).toBeUndefined();
      expect(assistant.deleteConversation).toHaveBeenCalledWith('old-1');
      expect(deps.configStore.get('ai:conversation:old-2')).toBeDefined();
    });
  });

  describe('ai:conversation:delete-all', () => {
    it('deletes every conversation kept, those the index lost included, and says how many', async () => {
      deps.configStore.set('ai:conversation:c1', { id: 'c1' }, 'ai');
      deps.configStore.set('ai:conversation:stray', { id: 'stray' }, 'ai');
      deps.configStore.set(
        'ai:conversations:index',
        [{ id: 'c1', title: 'one', createdAt: '2026-10-01T00:00:00.000Z', messageCount: 2 }],
        'ai',
      );

      await handler.handle(createMsg('ai:conversation:delete-all'));

      expect(deps.configStore.get('ai:conversation:c1')).toBeUndefined();
      expect(deps.configStore.get('ai:conversation:stray')).toBeUndefined();
      expect(deps.configStore.get('ai:conversations:index')).toEqual([]);
      expect(vi.mocked(deps.broker.postToWebview).mock.calls[0][0]).toMatchObject({
        type: 'ai:conversation:deleted-all',
        correlationId: 'msg-1',
        payload: { count: 2 },
      });
    });
  });

  describe('payload validation', () => {
    it('rejects ai:chat without conversationId (INVALID_PAYLOAD)', async () => {
      const result = await handler.handle(createMsg('ai:chat', { message: 'hi' }));
      expect(result).toBe(true);

      const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(response.type).toBe('ai:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
    });

    it('rejects ai:save-key without apiKey (INVALID_PAYLOAD)', async () => {
      const result = await handler.handle(createMsg('ai:save-key', {}));
      expect(result).toBe(true);

      const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(response.type).toBe('ai:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
      expect(deps.secretVault.storeSecret).not.toHaveBeenCalled();
    });

    it('rejects ai:conversation:delete with a non-string conversationId', async () => {
      const result = await handler.handle(
        createMsg('ai:conversation:delete', { conversationId: 7 }),
      );
      expect(result).toBe(true);

      const response = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(response.type).toBe('ai:error');
      expect(response.payload.code).toBe('INVALID_PAYLOAD');
    });
  });
});
