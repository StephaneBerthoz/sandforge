import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { m } from 'framer-motion';
import '../i18n';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { MotionProvider } from './MotionProvider';

vi.mock('./features', () => ({
  get default() {
    throw new TypeError(
      'Failed to fetch dynamically imported module: https://file+.vscode-resource.vscode-cdn.net/x/assets/chunks/features-a1.js',
    );
  },
}));

describe('MotionProvider, when the engine does not come', () => {
  afterEach(() => vi.restoreAllMocks());

  it('gives the panel to its error boundary, where a part that fades in stayed transparent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <ErrorBoundary>
        <MotionProvider>
          <m.div data-testid="page" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            Reports
          </m.div>
        </MotionProvider>
      </ErrorBoundary>,
    );
    // Drawn transparent while the engine is on its way.
    expect(Number(screen.getByTestId('page').style.opacity)).toBeLessThan(0.01);

    // The way back of a page whose file did not come: a new document.
    expect(await screen.findByTestId('error-reload-panel-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('page')).not.toBeInTheDocument();
  });
});
