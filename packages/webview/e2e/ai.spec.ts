import { test, expect, type Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { MOCK_ORGS } from './fixtures';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * AI panel E2E.
 *
 * The panel is booted directly (`__SANDFORGE_MODULE__ = 'ai'`) because that is
 * how the extension opens it — there has been no in-app navigation sidebar
 * since 1.8.0.
 *
 * Two gates decide what this panel renders, and this file used to satisfy
 * neither:
 *
 * 1. `sandforge.ai.enabled` defaults to `false` (packages/extension/package.json).
 *    BridgeProvider asks the host with `ai:status` on mount and only flips
 *    `aiAvailable` when `ai:status:response` carries `enabled: true`. Until
 *    then AIPage renders `ai-not-configured`, so every wait on `ai-chat-panel`
 *    timed out against a perfectly healthy "configure your API key" screen.
 *    `openAIPanel` answers that request; the first describe below proves the
 *    gate is real by watching the panel refuse to mount without it.
 *
 * 2. BridgeProvider guards its mount burst with a ref, so StrictMode's second
 *    pass does not re-send: exactly one `org:list` and one `ai:status` per
 *    load, which is what `seedOrgs` / `respondToNext` correlate against.
 *
 * Everything the panel receives afterwards arrives through
 * `useMessageListener`, which dispatches on `type` alone, and is posted with
 * `sendExtensionMessage`. `ai:conversation:loaded` and `operation:failed` are
 * taken as they come. `ai:conversation:created` takes the place of the entry
 * the page made for the request it names: those posted here carry the id of
 * the `ai:conversation:create` above them, as the host's confirmations do.
 * `ai:chat:response` and `ai:error` reach every open panel, so the page takes
 * one only when it names a request the page sent: those posted here carry the
 * id of the `ai:chat` above them, as the host's replies do.
 */

/** Boot the app into the AI panel with the assistant left switched off. */
async function openAIPanelDisabled(page: Page): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'ai';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await bridge.respondToNext(
    'ai:status',
    'ai:status:response',
    { enabled: false },
    {
      timeout: 10_000,
    },
  );
  return bridge;
}

/** Boot the app into the AI panel with the assistant enabled and rendered. */
async function openAIPanel(page: Page): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'ai';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await bridge.respondToNext(
    'ai:status',
    'ai:status:response',
    { enabled: true },
    {
      timeout: 10_000,
    },
  );
  await page.waitForSelector('[data-testid="ai-chat-panel"]', { timeout: 10_000 });
  return bridge;
}

/**
 * Every outgoing message of a type, unwrapped from the post envelope.
 *
 * Since 1.5.0 the webview posts `{ protocolVersion, payload: message }`, so the
 * real `type` sits one level down. `MockBridge.getMessages` matches the
 * top-level `type` and therefore answers `[]` for every application message —
 * which is why the delete/NL2SOQL assertions in the quarantined version could
 * never have passed even with the panel mounted.
 */
async function outgoing(page: Page, type: string): Promise<Record<string, unknown>[]> {
  return page.evaluate((msgType) => {
    const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return msgs
      .map((m) => {
        const e = m as Record<string, unknown>;
        return (e.payload as Record<string, unknown> | undefined) ?? e;
      })
      .filter((m) => m.type === msgType) as Record<string, unknown>[];
  }, type);
}

/** Payloads of every outgoing message of a type, newest last. */
async function outgoingPayloads(page: Page, type: string): Promise<Record<string, unknown>[]> {
  const messages = await outgoing(page, type);
  return messages.map((m) => (m.payload as Record<string, unknown> | undefined) ?? {});
}

/** The id of the last message of `type` the page posted, which the host's reply names. */
async function lastSentId(page: Page, type: string): Promise<string> {
  const sent = await outgoing(page, type);
  const id = sent.at(-1)?.id;
  expect(typeof id).toBe('string');
  return id as string;
}

/** The id of the last `ai:chat` the page posted, which its answer names. */
async function lastChatId(page: Page): Promise<string> {
  return lastSentId(page, 'ai:chat');
}

/** Create a conversation and let the host confirm it with a real id. */
async function createConversation(page: Page, id: string, title: string): Promise<void> {
  await page.getByTestId('new-conversation-btn').click();
  await sendExtensionMessage(page, {
    type: 'ai:conversation:created',
    id: `evt-${id}`,
    correlationId: await lastSentId(page, 'ai:conversation:create'),
    payload: {
      conversation: { id, title, createdAt: new Date().toISOString() },
    },
  });
  await page.getByTestId(`conversation-item-${id}`).waitFor({ state: 'visible', timeout: 5000 });
}

test.describe('AI Module — availability gate', () => {
  test('keeps the chat panel behind sandforge.ai.enabled', async ({ page }) => {
    await openAIPanelDisabled(page);

    await expect(page.getByTestId('ai-not-configured')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AI Assistant not configured' })).toBeVisible();
    // The guidance is only useful if it points somewhere.
    await expect(page.getByRole('button', { name: 'Open AI settings' })).toBeVisible();
    await expect(page.getByTestId('ai-chat-panel')).toHaveCount(0);
  });

  test('sends Open AI settings to the AI section, its heading in view and its key field focused', async ({
    page,
  }) => {
    // It opened General, which holds the language alone, and the how-to made
    // up for it with "then the AI tab".
    await openAIPanelDisabled(page);

    await page.getByRole('button', { name: 'Open AI settings' }).click();

    await expect(page.getByTestId('ai-settings')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { level: 2, name: 'AI', exact: true })).toBeInViewport();
    await expect(page.getByTestId('ai-api-key-input')).toBeFocused();
    await expect(page.getByRole('tab')).toHaveCount(0);
  });

  test('comes back to the assistant from its settings, with the key saved in another tab', async ({
    page,
  }) => {
    // The Settings page took the assistant's tab for good: opening the
    // assistant again showed it still, and it said AI was off, with no key,
    // while the key had been saved in the Settings tab.
    await openAIPanelDisabled(page);
    const askedByThePanel = await lastSentId(page, 'ai:status');
    /** Answer the last status the page asked for, once it asked again after `previous`. */
    const answerStatus = async (
      previous: string,
      payload: Record<string, unknown>,
    ): Promise<string> => {
      await expect.poll(() => lastSentId(page, 'ai:status')).not.toBe(previous);
      const asked = await lastSentId(page, 'ai:status');
      await sendExtensionMessage(page, {
        type: 'ai:status:response',
        id: `resp-${asked}`,
        correlationId: asked,
        payload,
      });
      return asked;
    };

    await page.getByRole('button', { name: 'Open AI settings' }).click();
    const askedBySettings = await answerStatus(askedByThePanel, { enabled: false, hasKey: false });
    await expect(page.getByTestId('ai-save-key-btn')).toHaveText('Save key and turn on AI');
    await expect(page.getByTestId('ai-key-actions')).toHaveCount(0);

    // What the host pushes to every panel once AI is on: it names no key.
    const on = { enabled: true, provider: 'anthropic', model: 'claude-sonnet-5' };
    await sendExtensionMessage(page, {
      type: 'ai:status:response',
      id: 'ai-status-pushed',
      payload: on,
    });
    await answerStatus(askedBySettings, { ...on, hasKey: true });
    await expect(page.getByTestId('ai-key-actions')).toBeVisible();

    // What the module's command posts to a panel left on Settings.
    await sendExtensionMessage(page, {
      type: 'navigation:intent',
      id: 'intent-back',
      payload: { route: 'ai' },
    });
    await expect(page.getByTestId('ai-chat-panel')).toBeVisible();
    await expect(page.getByTestId('settings-page')).toHaveCount(0);
  });

  test('mounts the chat panel once the host reports AI enabled', async ({ page }) => {
    await openAIPanel(page);

    await expect(page.getByTestId('ai-chat-panel')).toBeVisible();
    await expect(page.getByTestId('ai-not-configured')).toHaveCount(0);
  });
});

test.describe('AI Module — Chat', () => {
  let bridge: MockBridge;

  test.beforeEach(async ({ page }) => {
    bridge = await openAIPanel(page);
  });

  test('asks the host for persisted conversations and shows the empty list', async ({ page }) => {
    // Mounting with AI available is what triggers the fetch; a panel that
    // renders "No conversations yet" without asking is showing a guess.
    await bridge.waitForMessage('ai:conversation:list', { timeout: 5000 });

    await expect(page.getByTestId('no-conversations')).toBeVisible();
    await expect(page.getByTestId('no-conversations')).toHaveText('No conversations yet');
  });

  test('invites the user to select or create a conversation', async ({ page }) => {
    await expect(
      page.getByRole('heading', { name: 'Select or create a conversation' }),
    ).toBeVisible();
    // No conversation selected means no input surface at all.
    await expect(page.getByTestId('chat-input')).toHaveCount(0);
  });

  test('displays the new conversation button', async ({ page }) => {
    await expect(page.getByTestId('new-conversation-btn')).toBeVisible();
    await expect(page.getByTestId('new-conversation-btn')).toBeEnabled();
  });

  test('creates a conversation and replaces the optimistic entry', async ({ page }) => {
    await page.getByTestId('new-conversation-btn').click();

    // The panel renders an optimistic `local-conv-*` row immediately and posts
    // the create request; both matter.
    await expect(page.locator('[data-testid^="conversation-item-local-conv-"]')).toHaveCount(1);
    const created = await outgoingPayloads(page, 'ai:conversation:create');
    expect(created).toHaveLength(1);
    // The button and the conversation it makes bear one name.
    expect(created[0].title).toBe('New conversation');

    await sendExtensionMessage(page, {
      type: 'ai:conversation:created',
      id: 'evt-conv-1',
      correlationId: await lastSentId(page, 'ai:conversation:create'),
      payload: {
        conversation: {
          id: 'conv-1',
          title: 'New conversation',
          createdAt: new Date().toISOString(),
        },
      },
    });

    await expect(page.getByTestId('conversation-item-conv-1')).toBeVisible({ timeout: 5000 });
    // The optimistic row is replaced, not duplicated.
    await expect(page.locator('[data-testid^="conversation-item-local-conv-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="conversation-item-"]')).toHaveCount(1);
    await expect(page.getByTestId('no-messages')).toBeVisible();
  });

  test('posts the typed message on ai:chat and shows it pending', async ({ page }) => {
    await createConversation(page, 'conv-2', 'Test Chat');

    await page.getByTestId('chat-input').fill('SELECT Id FROM Account');
    await page.getByTestId('send-btn').click();

    const sent = await outgoingPayloads(page, 'ai:chat');
    expect(sent).toHaveLength(1);
    expect(sent[0].conversationId).toBe('conv-2');
    expect(sent[0].message).toBe('SELECT Id FROM Account');

    // The user turn is echoed locally, the panel waits, and the composer is
    // cleared and locked until the answer arrives.
    await expect(page.getByTestId('message-bubble-user')).toHaveText('SELECT Id FROM Account');
    await expect(page.getByTestId('loading-indicator')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('chat-input')).toHaveValue('');
    await expect(page.getByTestId('chat-input')).toBeDisabled();
  });

  test('shows the answer as text with its code set apart, names the conversation, and releases the composer', async ({
    page,
  }) => {
    await createConversation(page, 'conv-3', 'Test');

    await page.getByTestId('chat-input').fill('Show all accounts');
    await page.getByTestId('send-btn').click();
    await expect(page.getByTestId('loading-indicator')).toBeVisible({ timeout: 5000 });

    const answer =
      "Here's the SOQL:\n```sql\nSELECT Id, Name FROM Account\n```\nThis query returns all Account records with their IDs and Names.";
    await sendExtensionMessage(page, {
      type: 'ai:chat:response',
      id: 'evt-chat-3',
      correlationId: await lastChatId(page),
      payload: {
        conversationId: 'conv-3',
        message: {
          id: 'msg-resp-1',
          role: 'assistant',
          content: answer,
          timestamp: new Date().toISOString(),
        },
        title: 'Show all accounts',
      },
    });

    const bubble = page.getByTestId('message-bubble-assistant');
    await expect(bubble).toBeVisible({ timeout: 5000 });
    // The bubble printed the Markdown as it came, fences and all: the query
    // is code now, its fences and language left out, between the text.
    await expect(bubble.locator('pre code')).toHaveText('SELECT Id, Name FROM Account');
    const text = await bubble.evaluate((el) => el.textContent ?? '');
    expect(text).not.toContain('```');
    expect(text).toContain("Here's the SOQL:");
    expect(text).toContain('This query returns all Account records with their IDs and Names.');
    // Its Copy copies the code alone.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await bubble.getByRole('button', { name: 'Copy code' }).click();
    await expect(bubble.getByRole('button', { name: 'Code copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'SELECT Id, Name FROM Account',
    );
    // The first answer names the conversation after its question.
    await expect(page.getByTestId('conversation-item-conv-3')).toContainText('Show all accounts');

    await expect(page.getByTestId('loading-indicator')).toHaveCount(0);
    await expect(page.getByTestId('chat-input')).toBeEnabled();
  });

  test('gates the send button on non-empty input', async ({ page }) => {
    await createConversation(page, 'conv-5', 'Empty Test');

    await expect(page.getByTestId('send-btn')).toBeDisabled();

    await page.getByTestId('chat-input').fill('Hello');
    await expect(page.getByTestId('send-btn')).toBeEnabled();

    // Whitespace is not a message.
    await page.getByTestId('chat-input').fill('   ');
    await expect(page.getByTestId('send-btn')).toBeDisabled();
  });

  test('an ai:error clears the pending state without losing the panel', async ({ page }) => {
    await createConversation(page, 'conv-4', 'Error Test');

    await page.getByTestId('chat-input').fill('Bad query');
    await page.getByTestId('send-btn').click();
    await expect(page.getByTestId('loading-indicator')).toBeVisible({ timeout: 5000 });

    // `ai:error` answers every AI channel and the host sends it to every open
    // panel: the page only takes the ones that name a request it sent, so the
    // failure has to carry the id of the chat above.
    await sendExtensionMessage(page, {
      type: 'ai:error',
      id: 'evt-err-1',
      correlationId: await lastChatId(page),
      payload: { message: 'AI service unavailable' },
    });

    // The spinner has to stop and the composer has to come back, otherwise a
    // single failed turn locks the conversation for good.
    await expect(page.getByTestId('ai-error-banner')).toContainText('AI service unavailable');
    await expect(page.getByTestId('loading-indicator')).toHaveCount(0);
    await expect(page.getByTestId('chat-input')).toBeEnabled();
    await expect(page.getByTestId('ai-chat-panel')).toBeVisible();
    // The host keeps a question that got no answer out of the conversation and
    // out of the next turn: it leaves the thread, and the composer holds it
    // again, to send as it is or reworded.
    await expect(page.getByTestId('message-bubble-user')).toHaveCount(0);
    await expect(page.getByTestId('chat-input')).toHaveValue('Bad query');
  });

  // An answer went to whatever thread was open when it came: asked in one
  // conversation and answered while another was open, it joined the other.
  test('keeps an answer with the conversation its question was asked in', async ({ page }) => {
    await createConversation(page, 'conv-cases', 'Cases');
    await page.getByTestId('chat-input').fill('Which object holds cases?');
    await page.getByTestId('send-btn').click();
    const chatId = await lastChatId(page);

    // The page asks one question at a time: in the conversation opened while
    // it waits, the composer stays locked and the thread says where the wait is.
    await createConversation(page, 'conv-leads', 'Leads');
    await expect(page.getByTestId('ai-waiting-elsewhere')).toHaveText(
      'Waiting for the answer to your question in “Cases”.',
    );
    await expect(page.getByTestId('loading-indicator')).toHaveCount(0);
    await expect(page.getByTestId('chat-input')).toBeDisabled();

    await sendExtensionMessage(page, {
      type: 'ai:chat:response',
      id: 'evt-chat-cases',
      correlationId: chatId,
      payload: {
        conversationId: 'conv-cases',
        message: {
          id: 'msg-cases-1',
          role: 'assistant',
          content: 'Case',
          timestamp: new Date().toISOString(),
        },
      },
    });

    await expect(page.getByTestId('ai-answered-elsewhere')).toContainText(
      'Your question in “Cases” has been answered.',
    );
    await expect(page.getByTestId('message-bubble-assistant')).toHaveCount(0);
    await expect(page.getByTestId('ai-waiting-elsewhere')).toHaveCount(0);
    await expect(page.getByTestId('chat-input')).toBeEnabled();

    await page.getByTestId('ai-answered-elsewhere-open').click();

    const loads = await outgoingPayloads(page, 'ai:conversation:load');
    expect(loads.at(-1)?.conversationId).toBe('conv-cases');
    await expect(page.getByTestId('ai-answered-elsewhere')).toHaveCount(0);
    await expect(page.getByTestId('conversation-item-conv-cases')).toHaveAttribute(
      'aria-current',
      'true',
    );
  });
});

test.describe('AI Module — Conversation management', () => {
  test.beforeEach(async ({ page }) => {
    await openAIPanel(page);
  });

  test('displays the conversation sidebar', async ({ page }) => {
    await expect(page.getByTestId('conversation-sidebar')).toBeVisible();
    await expect(page.getByTestId('conversation-list')).toBeVisible();
    await expect(page.getByTestId('conversation-list')).toHaveAttribute(
      'aria-label',
      'Conversations',
    );
  });

  test('loads a conversation history when one is selected', async ({ page }) => {
    await createConversation(page, 'conv-a', 'First');
    await createConversation(page, 'conv-b', 'Second');

    // Re-selecting the first one asks the host for its history.
    await page.getByTestId('conversation-item-conv-a').click();
    const loads = await outgoingPayloads(page, 'ai:conversation:load');
    expect(loads.map((p) => p.conversationId)).toContain('conv-a');

    await sendExtensionMessage(page, {
      type: 'ai:conversation:loaded',
      id: 'evt-loaded-a',
      payload: {
        conversation: {
          id: 'conv-a',
          title: 'First',
          messages: [
            {
              id: 'hist-1',
              role: 'user',
              content: 'How many accounts?',
              timestamp: new Date().toISOString(),
            },
            {
              id: 'hist-2',
              role: 'assistant',
              content: 'SELECT COUNT() FROM Account',
              timestamp: new Date().toISOString(),
            },
          ],
        },
      },
    });

    await expect(page.getByTestId('message-hist-1')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('message-bubble-assistant')).toHaveText(
      'SELECT COUNT() FROM Account',
    );
    await expect(page.getByTestId('no-messages')).toHaveCount(0);
  });

  test('deletes a conversation once asked', async ({ page }) => {
    await createConversation(page, 'conv-del-1', 'To Delete');

    // The delete asks first, naming the conversation, and Cancel keeps it.
    await page.getByRole('button', { name: 'Delete “To Delete”' }).click();
    await expect(page.getByTestId('delete-conversation-question-conv-del-1')).toContainText(
      'Delete the conversation “To Delete”? It cannot be brought back.',
    );
    await expect(page.getByTestId('delete-conversation-cancel-conv-del-1')).toBeFocused();
    await page.getByTestId('delete-conversation-cancel-conv-del-1').click();
    expect(await outgoingPayloads(page, 'ai:conversation:delete')).toEqual([]);

    await page.getByTestId('delete-conversation-conv-del-1').click();
    await page.getByTestId('delete-conversation-confirm-conv-del-1').click();

    const deletes = await outgoingPayloads(page, 'ai:conversation:delete');
    expect(deletes.map((p) => p.conversationId)).toContain('conv-del-1');

    // The row goes, and with it the chat area — the deleted conversation was
    // the active one.
    await expect(page.getByTestId('conversation-item-conv-del-1')).toHaveCount(0);
    await expect(page.getByTestId('no-conversations')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Select or create a conversation' }),
    ).toBeVisible();
  });
});

/**
 * The AI error resolver.
 *
 * The quarantined version "tested" this by typing the words "I got this error"
 * into the chat box, which posts `ai:chat` like any other sentence — it never
 * touched the resolver. The real surface is a failed operation: the extension
 * resolves it where it raises it and shows the suggestion once, as a VS Code
 * notification. The page asks nothing, because `operation:failed` reaches
 * every open panel.
 */
test.describe('AI Module — Error resolver', () => {
  test.beforeEach(async ({ page }) => {
    await openAIPanel(page);
  });

  test('does not ask the assistant about a failure it merely received', async ({ page }) => {
    await sendExtensionMessage(page, {
      type: 'operation:failed',
      id: 'evt-op-failed',
      payload: {
        operationId: 'op-42',
        error: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Amount must be positive',
        retryable: false,
      },
    });

    // Give the listener the same window a real request would have needed.
    await page.waitForTimeout(500);
    expect(await outgoing(page, 'ai:resolve-error')).toHaveLength(0);
  });
});
