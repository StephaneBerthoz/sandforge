import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETAIL_ORDERS_PACK } from '@sandforge/shared';
import '../../../i18n';

interface Sent {
  id: string;
  type: string;
  payload?: Record<string, unknown>;
}

/** What VS Code keeps of the webview when it is loaded again. */
const webview = vi.hoisted(() => ({
  state: undefined as unknown,
  posted: [] as unknown[],
}));
vi.mock('../../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: (envelope: { payload: unknown }) => {
      webview.posted.push(envelope.payload);
    },
    getState: () => webview.state,
    setState: (state: unknown) => {
      webview.state = state;
    },
  };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

type Kept = typeof import('./scenarioDraftKept');

/** The webview loaded, or loaded again: the module starts from what it kept. */
async function loaded(): Promise<Kept> {
  vi.resetModules();
  return import('./scenarioDraftKept');
}

const lastSent = (): Sent => webview.posted.at(-1) as Sent;

/** The extension answers `request`, on `type`. */
function answer(type: string, request: Sent, payload: unknown): void {
  const data = { id: 'h-1', type, timestamp: 0, correlationId: request.id, payload };
  window.dispatchEvent(new MessageEvent('message', { data }));
}

const { topics, ...rest } = RETAIL_ORDERS_PACK;
const WRITTEN = {
  ...rest,
  topics: topics.map((topic, index) =>
    index === 0 ? topic : { key: topic.key, label: topic.label, utterances: topic.utterances },
  ),
};

describe('the scenario being drafted', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    webview.state = { seedDraft: 'kept too' };
    webview.posted = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is found again once the webview was loaded again, beside what else it keeps', async () => {
    const before = await loaded();
    before.changeDraftForm({ text: 'A shop', language: 'de', orgId: 'org-dev' });
    before.askForDraft({ text: 'A shop', language: 'de' });
    answer('ai:scenario-draft:response', lastSent(), { success: false, draft: WRITTEN });

    const after = (await loaded()).useScenarioDraftKept.getState();
    expect(after.form).toEqual({
      text: 'A shop',
      language: 'de',
      orgId: 'org-dev',
      agentName: '',
    });
    expect(after.partial).toEqual(WRITTEN);
    expect(after.request).toBeNull();
    expect(webview.state).toMatchObject({ seedDraft: 'kept too' });
  });

  it('takes the answer of the draft that was under way as the webview was loaded again', async () => {
    (await loaded()).askForDraft({ text: 'A shop', language: 'en_US' });
    const request = lastSent();

    const { useScenarioDraftKept } = await loaded();
    expect(useScenarioDraftKept.getState().request?.id).toBe(request.id);
    // The answer to another draft, a preview of the text say, is not its own.
    answer('ai:scenario-draft:response', { ...request, id: 'other' }, { success: true });
    expect(useScenarioDraftKept.getState().request?.id).toBe(request.id);

    answer('ai:scenario-draft:response', request, { success: true, pack: RETAIL_ORDERS_PACK });
    expect(useScenarioDraftKept.getState()).toMatchObject({
      request: null,
      partial: null,
      pack: RETAIL_ORDERS_PACK,
    });
  });

  it('is stopped even when no answer comes, its topics kept', async () => {
    const { askForDraft, stopDraft, useScenarioDraftKept, STOP_ANSWER_MS } = await loaded();
    useScenarioDraftKept.setState({ partial: WRITTEN });
    askForDraft({ text: 'A shop', language: 'en_US', draft: WRITTEN });
    const request = lastSent();

    stopDraft();
    expect(lastSent()).toMatchObject({
      type: 'ai:tool:cancel',
      payload: { requestId: request.id },
    });
    vi.advanceTimersByTime(STOP_ANSWER_MS - 1);
    expect(useScenarioDraftKept.getState().request).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(useScenarioDraftKept.getState()).toMatchObject({
      request: null,
      answer: { code: 'CANCELLED' },
      partial: WRITTEN,
    });
  });

  it('says why a request was not taken, or never answered, and keeps the topics', async () => {
    const { askForDraft, useScenarioDraftKept, DRAFT_TIMEOUT_MS } = await loaded();
    const said = (): string | null => useScenarioDraftKept.getState().error;
    useScenarioDraftKept.setState({ partial: WRITTEN });

    askForDraft({ text: 'A shop', language: 'en_US' });
    answer('ai:error', lastSent(), { message: 'The text is too long.' });
    expect(said()).toBe('The text is too long.');

    askForDraft({ text: 'A shop', language: 'en_US' });
    expect(said()).toBeNull();
    answer('bridge:error', lastSent(), { reason: 'unknown-type' });
    expect(said()).toContain('ai:scenario-draft');

    askForDraft({ text: 'A shop', language: 'en_US' });
    vi.advanceTimersByTime(DRAFT_TIMEOUT_MS);
    expect(said()).toContain('900');
    expect(useScenarioDraftKept.getState()).toMatchObject({ request: null, partial: WRITTEN });
  });

  it('starts from nothing when what was kept does not read', async () => {
    webview.state = { scenarioDraft: '{"form":' };
    expect((await loaded()).useScenarioDraftKept.getState()).toMatchObject({
      form: { text: '', language: 'en_US' },
      partial: null,
      request: null,
    });
  });
});
