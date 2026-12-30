import { render, screen } from '@testing-library/react';
import { cataloguedErrorCodes, panelWordingOf, type ConnectionFacts } from '@sandforge/shared';
import { describe, expect, it } from 'vitest';
import { ErrorBanner } from '../components/ui/ErrorBanner';
import { ENGLISH_PIECES } from '../i18n/englishPieces';

describe('the words of a hint', () => {
  it('are fetched by the first hint shown: the org’s words stand alone until they are in', async () => {
    render(
      <ErrorBanner
        message="UNABLE_TO_LOCK_ROW: unable to obtain exclusive access"
        code="UNABLE_TO_LOCK_ROW"
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain('unable to obtain exclusive access');
    expect(screen.queryByTestId('error-hint')).toBeNull();
    expect((await screen.findByTestId('error-hint')).textContent).toContain('→');
  });

  it('are not those a page words an error by itself, which come with the page', () => {
    const told: readonly string[] = ENGLISH_PIECES['errors-told'];
    const facts: ConnectionFacts[] = [
      {},
      { org: 'DEV' },
      { proxy: 'proxy.test:8080' },
      { org: 'DEV', proxy: 'proxy.test:8080', why: 'expired' },
      ...[401, 403, 404, 407, 500, 502, 503, 504].map((status) => ({ status })),
    ];
    const worded = cataloguedErrorCodes().flatMap((code) =>
      facts.flatMap((each) => {
        const wording = panelWordingOf(code, each);
        return wording ? [wording.explanationKey, wording.actionKey] : [];
      }),
    );
    expect(worded).not.toEqual([]);
    expect(worded.filter((key) => !told.includes(key.split('.')[1]))).toEqual([]);
  });
});
