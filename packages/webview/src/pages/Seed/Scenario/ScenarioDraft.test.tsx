import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { BaseMessage, SalesforceOrg } from '@sandforge/shared';
import { RETAIL_ORDERS_PACK } from '@sandforge/shared';
import '../../../i18n';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { ScenarioDraft } from './ScenarioDraft';
import { useScenarioDraftKept } from './scenarioDraftKept';
import { keyboardOn, pressFromTheKeyboard } from '../../../test/keyboardFocus';
import { useAppStore } from '../../../stores/useAppStore';

function sent(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

function answer(requestType: string, type: string, payload: unknown): void {
  const request = sent(requestType).pop();
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${Math.random()}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

const DEV = {
  id: 'org-dev',
  alias: 'DEV',
  orgType: 'Scratch',
  status: 'connected',
} as unknown as SalesforceOrg;

describe('ScenarioDraft', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useScenarioDraftKept.setState(useScenarioDraftKept.getInitialState());
  });

  it('says what leaves, and shows the text as it will be sent, its address masked', () => {
    render(<ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText(/Never a record\./)).toBeTruthy();
    fireEvent.change(screen.getByTestId('scenario-draft-text'), {
      target: { value: 'Write to jane@gmail.com' },
    });

    fireEvent.click(screen.getByTestId('btn-scenario-draft-preview'));
    answer('ai:scenario-draft', 'ai:scenario-draft:response', {
      success: true,
      sentText: 'Write to jane@gmail.example',
    });

    expect(screen.getByTestId('scenario-draft-masked').textContent).toContain(
      'Write to jane@gmail.example',
    );
  });

  it('opens Settings on its AI tab when no key is set', () => {
    // Its "Open Settings" landed on General, a click away from the key.
    const navigate = vi.fn();
    useAppStore.setState({ navigate });
    render(<ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    fireEvent.change(screen.getByTestId('scenario-draft-text'), { target: { value: 'A shop' } });
    fireEvent.click(screen.getByTestId('btn-scenario-draft-start'));
    answer('ai:scenario-draft', 'ai:scenario-draft:response', {
      success: false,
      code: 'AI_NOT_CONFIGURED',
    });

    fireEvent.click(
      within(screen.getByTestId('scenario-draft-not-configured')).getByRole('button'),
    );

    expect(navigate).toHaveBeenCalledWith('settings', { settingsTab: 'ai' });
  });

  it('tells the draft the Case picklists and the agent of the org picked', () => {
    render(<ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    fireEvent.change(screen.getByTestId('scenario-draft-text'), { target: { value: 'A shop' } });
    fireEvent.change(screen.getByTestId('scenario-draft-org'), { target: { value: 'org-dev' } });
    answer('seed:scenario:agents', 'seed:scenario:agents:response', {
      orgId: 'org-dev',
      agents: {
        kind: 'agents',
        agents: [
          {
            id: '16j000000000001AAA',
            name: 'Retail_Service_Agent',
            topics: [{ name: 'Order_Issues', described: true, actions: [], unnamedActions: 0 }],
            unnamedTopics: 0,
            variables: [{ name: 'CaseId' }],
          },
        ],
      },
      project: { kind: 'none' },
      casePicklists: { Status: ['New', 'Closed'] },
    });
    fireEvent.change(screen.getByTestId('scenario-draft-agent'), {
      target: { value: 'Retail_Service_Agent' },
    });

    fireEvent.click(screen.getByTestId('btn-scenario-draft-start'));

    // Its topics' names, never its ids or its variables.
    expect(sent('ai:scenario-draft').pop()?.payload).toEqual({
      text: 'A shop',
      language: 'en_US',
      casePicklists: { Status: ['New', 'Closed'] },
      agent: { topics: [{ name: 'Order_Issues', actions: [] }] },
    });
  });

  it('shows which topics a stopped draft wrote, and opens the review once the pack is whole', () => {
    const onDrafted = vi.fn();
    render(<ScenarioDraft orgs={[DEV]} onDrafted={onDrafted} onBack={vi.fn()} />);
    fireEvent.change(screen.getByTestId('scenario-draft-text'), { target: { value: 'A shop' } });
    fireEvent.click(screen.getByTestId('btn-scenario-draft-start'));
    fireEvent.click(screen.getByTestId('btn-scenario-draft-stop'));
    expect(sent('ai:tool:cancel')).toHaveLength(1);

    const { topics, ...rest } = RETAIL_ORDERS_PACK;
    answer('ai:scenario-draft', 'ai:scenario-draft:response', {
      success: false,
      code: 'CANCELLED',
      draft: {
        ...rest,
        topics: topics.map((topic, i) =>
          i === 0 ? topic : { key: topic.key, label: topic.label, utterances: topic.utterances },
        ),
      },
    });
    const partial = screen.getByTestId('scenario-draft-partial');
    expect(partial.textContent).toContain(`${topics[0].label}Written`);
    expect(partial.textContent).toContain(`${topics[1].label}Incomplete`);
    expect(onDrafted).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('btn-scenario-draft-resume'));
    answer('ai:scenario-draft', 'ai:scenario-draft:response', {
      success: true,
      pack: RETAIL_ORDERS_PACK,
    });
    expect(onDrafted).toHaveBeenCalledWith(RETAIL_ORDERS_PACK);
  });

  it('is found again as it was left, its key set meanwhile, and goes on from the topics written', () => {
    const page = <ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />;
    const { unmount } = render(page);
    fireEvent.change(screen.getByTestId('scenario-draft-text'), { target: { value: 'A shop' } });
    fireEvent.change(screen.getByTestId('scenario-draft-language'), { target: { value: 'fr' } });
    fireEvent.change(screen.getByTestId('scenario-draft-org'), { target: { value: 'org-dev' } });
    const { topics, ...rest } = RETAIL_ORDERS_PACK;
    const written = { ...rest, topics };
    fireEvent.click(screen.getByTestId('btn-scenario-draft-start'));
    answer('ai:scenario-draft', 'ai:scenario-draft:response', {
      success: false,
      error: 'overloaded',
      draft: written,
    });
    fireEvent.click(screen.getByTestId('btn-scenario-draft-resume'));
    answer('ai:scenario-draft', 'ai:scenario-draft:response', {
      success: false,
      code: 'AI_NOT_CONFIGURED',
    });
    expect(screen.getByTestId('scenario-draft-not-configured')).toBeTruthy();
    unmount();

    render(page);
    expect(screen.getByTestId<HTMLTextAreaElement>('scenario-draft-text').value).toBe('A shop');
    expect(screen.getByTestId<HTMLSelectElement>('scenario-draft-language').value).toBe('fr');
    expect(screen.getByTestId<HTMLSelectElement>('scenario-draft-org').value).toBe('org-dev');
    expect(screen.queryByTestId('scenario-draft-not-configured')).toBeNull();
    fireEvent.click(screen.getByTestId('btn-scenario-draft-resume'));
    expect(sent('ai:scenario-draft').pop()?.payload).toMatchObject({
      text: 'A shop',
      language: 'fr',
      draft: written,
    });
  });

  it('goes on while its page is left: its Stop is there again, then the review of its pack', () => {
    const onDrafted = vi.fn();
    const page = <ScenarioDraft orgs={[DEV]} onDrafted={onDrafted} onBack={vi.fn()} />;
    const first = render(page);
    fireEvent.change(screen.getByTestId('scenario-draft-text'), { target: { value: 'A shop' } });
    fireEvent.click(screen.getByTestId('btn-scenario-draft-start'));
    first.unmount();

    const second = render(page);
    expect(screen.getByTestId('scenario-draft-busy')).toBeTruthy();
    expect(screen.getByTestId('btn-scenario-draft-stop')).toBeTruthy();
    second.unmount();
    answer('ai:scenario-draft', 'ai:scenario-draft:response', {
      success: true,
      pack: RETAIL_ORDERS_PACK,
    });
    expect(onDrafted).not.toHaveBeenCalled();

    const third = render(page);
    expect(onDrafted).toHaveBeenCalledExactlyOnceWith(RETAIL_ORDERS_PACK);
    third.unmount();
    // Its review opened: the page starts another draft, from the description it holds.
    render(page);
    expect(onDrafted).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId<HTMLTextAreaElement>('scenario-draft-text').value).toBe('A shop');
    expect(screen.queryByTestId('btn-scenario-draft-resume')).toBeNull();
  });

  it('keeps no org removed since it was picked', () => {
    const { unmount } = render(<ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    fireEvent.change(screen.getByTestId('scenario-draft-org'), { target: { value: 'org-dev' } });
    unmount();
    mockPostMessage.mockClear();
    render(<ScenarioDraft orgs={[]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByTestId<HTMLSelectElement>('scenario-draft-org').value).toBe('');
    expect(sent('seed:scenario:agents')).toEqual([]);
  });

  it('keeps the keyboard on what says it drafts, on Stop once pressed, then on what says it stopped, and the same resumed', () => {
    render(<ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    fireEvent.change(screen.getByTestId('scenario-draft-text'), { target: { value: 'A shop' } });
    const { topics, ...rest } = RETAIL_ORDERS_PACK;

    // Start goes while it drafts, up to a quarter of an hour, and Stop with its end.
    for (const button of ['btn-scenario-draft-start', 'btn-scenario-draft-resume']) {
      pressFromTheKeyboard(screen.getByTestId(button));
      expect(keyboardOn()).toBe('scenario-draft-busy');

      pressFromTheKeyboard(screen.getByTestId('btn-scenario-draft-stop'));
      expect(keyboardOn()).toBe('btn-scenario-draft-stop');
      answer('ai:scenario-draft', 'ai:scenario-draft:response', {
        success: false,
        code: 'CANCELLED',
        draft: { ...rest, topics },
      });
      expect(keyboardOn()).toBe('scenario-draft-stopped');
    }
  });

  it.each([
    ['why it failed', { success: false, error: 'overloaded' }, 'scenario-draft-failure'],
    [
      'the key it needs',
      { success: false, code: 'AI_NOT_CONFIGURED' },
      'scenario-draft-not-configured',
    ],
  ])('hands the keyboard to %s, where the draft goes no further', (_what, payload, said) => {
    render(<ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    fireEvent.change(screen.getByTestId('scenario-draft-text'), { target: { value: 'A shop' } });
    pressFromTheKeyboard(screen.getByTestId('btn-scenario-draft-start'));
    answer('ai:scenario-draft', 'ai:scenario-draft:response', payload);
    expect(keyboardOn()).toBe(said);
  });

  it('leaves the keyboard to a person who went on typing while it drafts', () => {
    render(<ScenarioDraft orgs={[DEV]} onDrafted={vi.fn()} onBack={vi.fn()} />);
    const text = screen.getByTestId('scenario-draft-text');
    fireEvent.change(text, { target: { value: 'A shop' } });
    pressFromTheKeyboard(screen.getByTestId('btn-scenario-draft-start'));
    act(() => text.focus());
    answer('ai:scenario-draft', 'ai:scenario-draft:response', { success: false, error: 'late' });
    expect(keyboardOn()).toBe('scenario-draft-text');
  });
});
