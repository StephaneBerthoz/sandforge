import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { FrozenLoadCutShort } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { useFrozenStore } from '../../stores/useFrozenStore';
import { FrozenLoadsCutShort } from './FrozenLoadsCutShort';

const mockOrgState = {
  orgs: [
    { id: 'org-1', alias: 'Dev', status: 'connected', orgType: 'Sandbox', tags: [] },
    { id: 'org-2', alias: 'QA', status: 'connected', orgType: 'Sandbox', tags: [] },
  ],
};
vi.mock('../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: typeof mockOrgState) => unknown) => selector(mockOrgState),
}));

const CUT: FrozenLoadCutShort = {
  orgId: 'org-2',
  startedAt: '2026-12-27T14:05:00',
  loadedAt: '2026-12-27T14:05:09',
  call: { objectApiName: 'Contact', rows: 1500 },
};

describe('FrozenLoadsCutShort', () => {
  beforeEach(() => {
    useFrozenStore.setState({ tab: 'extract', targetOrgId: '' });
  });

  it('names the org, the load and the call with no target picked, and opens its card', () => {
    render(<FrozenLoadsCutShort loads={[CUT]} />);

    const notice = screen.getByTestId('frozen-load-cut-short-org-2');
    expect(notice.textContent).toContain(
      'The load into QA begun on 2026-12-27 14:05 stopped before its end, during a call of 1,500 Contact rows.',
    );
    expect(notice.textContent).toContain('With QA as the target, Load names what it left there');

    fireEvent.click(screen.getByTestId('frozen-load-cut-short-show-org-2'));

    expect(useFrozenStore.getState()).toMatchObject({ tab: 'load', targetOrgId: 'org-2' });
    // Already there: still said, with nothing left to open.
    expect(screen.getByTestId('frozen-load-cut-short-org-2')).toBe(notice);
    expect(screen.queryByTestId('frozen-load-cut-short-show-org-2')).toBeNull();
  });

  it('says a load killed between two calls, and one that named no record, whose card settles its call, each as it is', () => {
    render(
      <FrozenLoadsCutShort
        loads={[
          { orgId: 'org-1', startedAt: CUT.startedAt, loadedAt: CUT.loadedAt },
          { orgId: 'org-2', startedAt: CUT.startedAt, call: { objectApiName: 'Case', rows: 1 } },
        ]}
      />,
    );

    expect(screen.getByTestId('frozen-load-cut-short-org-1').textContent).toContain(
      'The load into Dev begun on 2026-12-27 14:05 stopped before its end.',
    );
    const noRecord = screen.getByTestId('frozen-load-cut-short-org-2').textContent;
    expect(noRecord).toContain('during a call of 1 Case row.');
    // Its card has the call: no more of a load refused that would say how to settle it.
    expect(noRecord).toContain(
      'With QA as the target, Load names what it left there and deletes it.',
    );
  });

  it('says its own journal stopped a load, and what to do before the next, of that load alone', () => {
    render(
      <FrozenLoadsCutShort
        loads={[
          { ...CUT, stoppedByFile: true },
          { ...CUT, orgId: 'org-1' },
        ]}
      />,
    );

    expect(screen.getByTestId('frozen-load-cut-short-file-org-2').textContent).toBe(
      'It stopped by itself: its journal, in the sas, took no more lines, and nothing was sent ' +
        'after that. Free some disk space, or restore the right to write in the sas, before ' +
        'you load again.',
    );
    expect(screen.queryByTestId('frozen-load-cut-short-file-org-1')).toBeNull();
  });

  it('says nothing where no load stopped, nor of an org this machine no longer holds', () => {
    const { container, rerender } = render(<FrozenLoadsCutShort loads={undefined} />);
    expect(container.innerHTML).toBe('');

    rerender(<FrozenLoadsCutShort loads={[{ ...CUT, orgId: 'org-gone' }]} />);
    expect(container.innerHTML).toBe('');
  });

  it('is said in the language of the page', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(<FrozenLoadsCutShort loads={[CUT]} />);
      expect(
        screen.getByTestId('frozen-load-cut-short-org-2').textContent?.replace(/\s/g, ' '),
      ).toContain(
        "Le chargement dans QA commencé le 2026-12-27 14:05 s'est arrêté avant la fin, pendant un appel de 1 500 lignes Contact.",
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });
});
