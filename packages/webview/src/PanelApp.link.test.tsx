import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import './i18n';
import { PanelApp } from './PanelApp';
import { useAppStore } from './stores/useAppStore';
import { useNotificationStore } from './stores/useNotificationStore';

/**
 * A link on a panel already open, through the panel's own bridge: what it
 * shows is what the link is held to, whatever page the panel was opened on.
 */

vi.mock('./hooks/useVSCodeApi', () => {
  const api = { postMessage: vi.fn(), getState: () => undefined, setState: () => undefined };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

/** Each page by its route, with a state of its own: a page left loses it. */
vi.mock('./PanelRouter', async () => {
  const { useState } = await import('react');
  const Page = ({ route }: { route: string }) => {
    const [running, setRunning] = useState(false);
    return (
      <section data-testid={`page-${route}`}>
        <button onClick={() => setRunning(true)}>Start</button>
        {running && <button>Stop</button>}
      </section>
    );
  };
  return {
    PanelRouter: ({ moduleId }: { moduleId: string }) => <Page key={moduleId} route={moduleId} />,
  };
});

const TEMPLATE = 'prebuilt-service-cloud-starter';

/** The link's ask, as the extension posts it to the panel. */
function link(route: string, seedTemplateId?: string): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `intent-${Math.random()}`,
          type: 'navigation:intent',
          timestamp: Date.now(),
          payload: { route, fromLink: true, ...(seedTemplateId ? { seedTemplateId } : {}) },
        },
      }),
    );
  });
}

describe('a link on a panel already open', () => {
  beforeEach(() => {
    useAppStore.setState({ currentRoute: 'home', navigationIntent: null });
    useNotificationStore.setState({ notifications: [] });
  });

  it('opens its template on a new Seed panel', () => {
    render(<PanelApp moduleId="seed" />);
    link('seed', TEMPLATE);

    expect(screen.getByTestId('page-seed')).toBeDefined();
    expect(useAppStore.getState().navigationIntent?.seedTemplateId).toBe(TEMPLATE);
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  it.each([
    ['seed', TEMPLATE, 'A link asks for Seed'],
    ['forge', undefined, 'A link asks for Forge'],
  ])(
    'leaves a run under way on another page of the %s panel, its Stop with it',
    (panel, template, title) => {
      render(<PanelApp moduleId={panel} />);
      act(() => useAppStore.getState().navigate('checkpoint'));
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));

      link(panel, template);

      expect(screen.getByTestId('page-checkpoint')).toBeDefined();
      expect(screen.getByRole('button', { name: 'Stop' })).toBeDefined();
      expect(screen.getByText(title)).toBeDefined();
    },
  );

  it('is followed once the person went back to the page it names', () => {
    render(<PanelApp moduleId="seed" />);
    act(() => useAppStore.getState().navigate('checkpoint'));
    link('seed', TEMPLATE);
    act(() => useAppStore.getState().navigate('seed'));
    link('seed', TEMPLATE);

    expect(useAppStore.getState().navigationIntent?.seedTemplateId).toBe(TEMPLATE);
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  it('goes Home from a panel that showed only its own page', () => {
    // The store said Home from the start: asked for Home, it had nothing to change.
    render(<PanelApp moduleId="seed" />);
    act(() => useAppStore.getState().navigate('home'));

    expect(screen.getByTestId('page-home')).toBeDefined();
  });
});
