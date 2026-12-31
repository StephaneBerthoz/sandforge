import { describe, it, expect, vi, beforeEach } from 'vitest';
import { forwardRef, useImperativeHandle } from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { PanelApp } from './PanelApp';
import { backToOwnPage } from './bridge/backToOwnPage';
import { useAppStore } from './stores/useAppStore';
import { useNotificationStore } from './stores/useNotificationStore';

const mockPostMessage = vi.fn();

vi.mock('./hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
  getVscodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

vi.mock('./bridge/BridgeProvider', () => ({
  BridgeProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="bridge">{children}</div>
  ),
}));

vi.mock('./motion/MotionProvider', () => ({
  MotionProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="motion-provider">{children}</div>
  ),
}));

vi.mock('./components/ui/FloatingToasts', () => ({
  FloatingToasts: () => <div data-testid="floating-toasts" />,
}));

vi.mock('./PanelRouter', () => ({
  PanelRouter: ({ moduleId }: { moduleId: string }) => {
    if (moduleId === 'crashing') {
      throw new Error('page render failed');
    }
    return (
      <>
        <div data-testid="panel-router">{moduleId}</div>
        <input type="checkbox" aria-label="box" data-testid="panel-router-box" />
      </>
    );
  },
}));

vi.mock('./components/CommandPalette/CommandPalette', () => ({
  CommandPalette: () => <div data-testid="command-palette" />,
}));

const mockWelcomeSkip = vi.hoisted(() => vi.fn());

vi.mock('./pages/Welcome/WelcomePage', () => ({
  WelcomePage: forwardRef<{ skip: () => void }, { onComplete: () => void }>(
    function WelcomePageStub({ onComplete }, ref) {
      useImperativeHandle(ref, () => ({
        skip: () => {
          mockWelcomeSkip();
          onComplete();
        },
      }));
      return (
        <>
          <button data-testid="welcome-page-stub" onClick={onComplete}>
            welcome
          </button>
          <button data-testid="welcome-page-last">next</button>
        </>
      );
    },
  ),
}));

vi.mock('./pages/Welcome/WhatsNewPage', () => ({
  WhatsNewPage: ({ version, onDismiss }: { version: string; onDismiss: () => void }) => {
    if (version === 'broken') throw new Error('overlay render failed');
    return (
      <>
        <button data-testid="whats-new-page-stub" onClick={onDismiss}>
          whats-new {version}
        </button>
        <button data-testid="whats-new-page-last">changelog</button>
      </>
    );
  },
}));

vi.mock('./components/EasterEgg/MojitoOverlay', () => ({
  MojitoOverlay: ({ onClose }: { onClose: () => void }) => (
    <button data-testid="mojito-overlay-stub" onClick={onClose}>
      mojito
    </button>
  ),
}));

describe('PanelApp', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useAppStore.setState({ currentRoute: 'home', showWelcome: false, showWhatsNew: false });
  });

  it('should render the panel-app container', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.getByTestId('panel-app')).toBeDefined();
  });

  it('places what a page positions absolutely within its main, which scrolls it', () => {
    // Unpositioned, an `sr-only` text far down a long page was placed against
    // the window and stretched the document: the panel scrolled twice.
    render(<PanelApp moduleId="monitor" />);
    const main = screen.getByTestId('panel-app');
    expect(main.tagName).toBe('MAIN');
    expect(main.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['relative', 'h-screen', 'overflow-auto']),
    );
  });

  it('should render within BridgeProvider', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.getByTestId('bridge')).toBeDefined();
  });

  it('should render PanelRouter with the moduleId', () => {
    render(<PanelApp moduleId="forge" />);
    const router = screen.getByTestId('panel-router');
    expect(router.textContent).toBe('forge');
  });

  it('should render FloatingToasts', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.getByTestId('floating-toasts')).toBeDefined();
  });

  it('should wrap the panel in MotionProvider', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.getByTestId('motion-provider')).toBeDefined();
  });

  it('should mount the CommandPalette', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.getByTestId('command-palette')).toBeDefined();
  });

  it('should not render the welcome overlay by default', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.queryByTestId('welcome-page-stub')).toBeNull();
  });

  it('should render the welcome overlay when showWelcome is set (onboarding:show)', async () => {
    useAppStore.setState({ showWelcome: true });
    render(<PanelApp moduleId="monitor" />);
    // The overlays load on demand: the first render waits for the chunk.
    expect(await screen.findByTestId('welcome-page-stub')).toBeDefined();
  });

  it('hides the welcome overlay on completion, and records nothing in the extension', async () => {
    // It sent onboarding:complete, whose flag nothing read.
    useAppStore.setState({ showWelcome: true });
    render(<PanelApp moduleId="monitor" />);
    fireEvent.click(await screen.findByTestId('welcome-page-stub'));

    expect(useAppStore.getState().showWelcome).toBe(false);
    expect(screen.queryByTestId('welcome-page-stub')).toBeNull();
    const types = mockPostMessage.mock.calls.map(
      (c: unknown[]) => (c[0] as { payload: { type: string } }).payload.type,
    );
    expect(types).not.toContain('onboarding:complete');
  });

  describe('what the panel shows, told to the extension', () => {
    /** The `panel:route` payloads the panel sent, in order. */
    const routesSent = (): Array<{ moduleId: string; route: string; overlay: boolean }> =>
      mockPostMessage.mock.calls
        .map((c: unknown[]) => (c[0] as { payload: { type: string; payload: unknown } }).payload)
        .filter((m) => m.type === 'panel:route')
        .map((m) => m.payload as { moduleId: string; route: string; overlay: boolean });

    it('says its own module on opening, with no overlay', () => {
      render(<PanelApp moduleId="help" />);

      expect(routesSent()).toEqual([{ moduleId: 'help', route: 'help', overlay: false }]);
    });

    it('says the module its page routed to, so the extension keeps that page while hidden', () => {
      render(<PanelApp moduleId="help" />);

      act(() => {
        useAppStore.getState().navigate('settings');
      });

      expect(routesSent().at(-1)).toEqual({ moduleId: 'help', route: 'settings', overlay: false });
    });

    it('says when an overlay opens over its page, and when it closes', async () => {
      render(<PanelApp moduleId="help" />);

      act(() => {
        useAppStore.setState({ showWelcome: true });
      });
      expect(routesSent().at(-1)).toEqual({ moduleId: 'help', route: 'help', overlay: true });

      fireEvent.click(await screen.findByTestId('welcome-page-stub'));
      expect(routesSent().at(-1)).toEqual({ moduleId: 'help', route: 'help', overlay: false });
    });
  });

  it('offers the way back over any page the panel goes on to, and none on its own', () => {
    // A step of Back into service opened Checkpoints in the same tab, and
    // nothing on it led back.
    render(<PanelApp moduleId="recovery" />);
    expect(screen.queryByTestId('panel-away')).toBeNull();

    act(() => {
      useAppStore.getState().navigate('checkpoint', { takeCheckpoint: true });
    });
    expect(screen.getByTestId('panel-router').textContent).toBe('checkpoint');

    fireEvent.click(screen.getByTestId('panel-away-back'));
    expect(screen.getByTestId('panel-router').textContent).toBe('recovery');
    expect(screen.queryByTestId('panel-away')).toBeNull();
  });

  it('keeps a page a box was ticked on when its command asks it back, and a page left holds nothing', () => {
    render(<PanelApp moduleId="recovery" />);
    act(() => {
      useAppStore.getState().navigate('checkpoint');
    });
    fireEvent.click(screen.getByTestId('panel-router-box'));
    act(() => backToOwnPage('recovery'));
    expect(screen.getByTestId('panel-router').textContent).toBe('checkpoint');

    act(() => {
      useAppStore.getState().navigate('dataops');
    });
    act(() => backToOwnPage('recovery'));
    expect(screen.getByTestId('panel-router').textContent).toBe('recovery');
  });

  it('should not render the whats-new overlay by default', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.queryByTestId('whats-new-page-stub')).toBeNull();
  });

  it('should render the whats-new overlay when showWhatsNew is set (whats-new:show)', async () => {
    useAppStore.setState({ showWhatsNew: true, whatsNewVersion: '1.6.0' });
    render(<PanelApp moduleId="monitor" />);
    expect((await screen.findByTestId('whats-new-page-stub')).textContent).toContain('1.6.0');
  });

  it('should hide the whats-new overlay on dismiss', async () => {
    useAppStore.setState({ showWhatsNew: true, whatsNewVersion: '1.6.0' });
    render(<PanelApp moduleId="monitor" />);
    fireEvent.click(await screen.findByTestId('whats-new-page-stub'));

    expect(useAppStore.getState().showWhatsNew).toBe(false);
    expect(screen.queryByTestId('whats-new-page-stub')).toBeNull();
  });

  it('should show the mojito overlay on easter-egg:show (sandforge.cheers)', async () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.queryByTestId('mojito-overlay-stub')).toBeNull();

    fireEvent(window, new MessageEvent('message', { data: { type: 'easter-egg:show' } }));

    expect(await screen.findByTestId('mojito-overlay-stub')).toBeDefined();
  });

  it('should hide the mojito overlay on close', async () => {
    render(<PanelApp moduleId="monitor" />);
    fireEvent(window, new MessageEvent('message', { data: { type: 'easter-egg:show' } }));
    fireEvent.click(await screen.findByTestId('mojito-overlay-stub'));

    expect(screen.queryByTestId('mojito-overlay-stub')).toBeNull();
  });

  it('should follow store navigation triggered by the global shortcuts (Ctrl+number)', () => {
    render(<PanelApp moduleId="monitor" />);
    expect(screen.getByTestId('panel-router').textContent).toBe('monitor');

    fireEvent.keyDown(document, { key: '4', ctrlKey: true });

    expect(useAppStore.getState().currentRoute).toBe('compare');
    expect(screen.getByTestId('panel-router').textContent).toBe('compare');
  });

  it('should follow store navigation triggered by chord shortcuts (G then key)', () => {
    render(<PanelApp moduleId="monitor" />);

    fireEvent.keyDown(document, { key: 'g' });
    fireEvent.keyDown(document, { key: 'f' });

    expect(useAppStore.getState().currentRoute).toBe('forge');
    expect(screen.getByTestId('panel-router').textContent).toBe('forge');
  });

  it('keeps the shortcuts and the palette after a page crash, and navigating away renders the new page', () => {
    // React reports the caught render error; keep the run output readable.
    const reportedError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<PanelApp moduleId="crashing" />);

    expect(screen.getByTestId('error-boundary')).toBeDefined();
    expect(screen.getByTestId('command-palette')).toBeDefined();
    expect(screen.getByTestId('floating-toasts')).toBeDefined();

    // The store already sits on 'home' (beforeEach), so go somewhere else to
    // produce a real route change.
    fireEvent.keyDown(document, { key: 'g' });
    fireEvent.keyDown(document, { key: 'm' });

    expect(screen.queryByTestId('error-boundary')).toBeNull();
    expect(screen.getByTestId('panel-router').textContent).toBe('monitor');
    reportedError.mockRestore();
  });

  it('moves focus into the welcome dialog, keeps Tab inside it, and skips the wizard on Escape', async () => {
    mockWelcomeSkip.mockClear();
    useAppStore.setState({ showWelcome: true });
    render(<PanelApp moduleId="monitor" />);
    // The wizard is a part of its own, fetched the first time it opens.
    const dialog = await screen.findByRole('dialog', { name: 'Welcome wizard' });
    const first = screen.getByTestId('welcome-page-stub');
    const last = screen.getByTestId('welcome-page-last');

    expect(dialog.contains(document.activeElement)).toBe(true);

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(last, { key: 'Escape' });
    // Through the wizard's own skip, so a ticked "Don't show again" is kept.
    expect(mockWelcomeSkip).toHaveBeenCalledOnce();
    expect(useAppStore.getState().showWelcome).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Welcome wizard' })).toBeNull();
  });

  it("moves focus into the what's new dialog, keeps Tab inside it, and closes it on Escape", async () => {
    useAppStore.setState({ showWhatsNew: true, whatsNewVersion: '1.6.0' });
    render(<PanelApp moduleId="monitor" />);
    const dialog = await screen.findByRole('dialog', { name: "What's new" });
    const first = screen.getByTestId('whats-new-page-stub');
    const last = screen.getByTestId('whats-new-page-last');

    expect(dialog.contains(document.activeElement)).toBe(true);

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: 'Escape' });
    expect(useAppStore.getState().showWhatsNew).toBe(false);
  });

  it('closes an overlay that fails, keeps the page and the bridge up, and says what did not load', async () => {
    // It rendered outside the page's boundary: the root boundary took down
    // the bridge and the page, and its Recover threw again on every press,
    // What's New still open in the store.
    const reportedError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useNotificationStore.setState({ notifications: [] });
    useAppStore.setState({ showWhatsNew: true, whatsNewVersion: 'broken' });
    render(<PanelApp moduleId="monitor" />);

    // It fails once it is drawn: fetched first, the first time it opens.
    await waitFor(() => expect(useAppStore.getState().showWhatsNew).toBe(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('error-boundary')).toBeNull();
    expect(screen.getByTestId('bridge')).toBeDefined();
    expect(screen.getByTestId('panel-router').textContent).toBe('monitor');
    const [toast] = useNotificationStore.getState().notifications;
    expect(toast).toMatchObject({ level: 'error', title: 'Part of this panel did not load' });
    expect(toast.actions?.[0].label).toBe('Reload panel');

    mockPostMessage.mockClear();
    toast.actions?.[0].onAction?.();
    expect(mockPostMessage.mock.calls.map((call) => call[0].payload.type)).toContain(
      'panel:reload',
    );
    reportedError.mockRestore();
  });

  it('should not clobber the panel module with the store default on mount', () => {
    // The store defaults to 'home'; the panel must keep rendering its own
    // module until a real navigation happens.
    render(<PanelApp moduleId="settings" />);
    expect(screen.getByTestId('panel-router').textContent).toBe('settings');
  });
});
