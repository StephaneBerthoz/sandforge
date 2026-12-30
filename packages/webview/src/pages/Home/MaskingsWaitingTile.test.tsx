import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import type { SalesforceOrg } from '@sandforge/shared';
import { MaskingsWaitingTile } from './MaskingsWaitingTile';
import { keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';

let data: unknown;
let error: string | null;
const refetch = vi.fn();
const asked = vi.fn();
vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown) => {
    asked(type, payload);
    return { data, loading: false, error, errorCode: null, refetch };
  },
}));

const org = (id: string, alias: string): SalesforceOrg => ({ id, alias }) as SalesforceOrg;
const ORGS = [org('org-1', 'dev1'), org('org-2', 'uat')];
const masking = (id: string, orgId: string, more: Record<string, unknown> = {}) => ({
  id,
  orgId,
  templateId: 'tpl-1',
  objects: ['Contact'],
  ...more,
});

beforeEach(() => {
  vi.clearAllMocks();
  data = null;
  error = null;
});

describe('the maskings that stopped, on Home', () => {
  it('names each, org by org, with what it left, and opens Masking on its org', () => {
    data = {
      maskings: [
        masking('run-1', 'org-1', { left: 1200 }),
        masking('run-2', 'org-2', { objects: ['Lead', 'Case'] }),
        masking('run-3', 'org-1', { left: 1, objects: [] }),
      ],
    };
    const onOpen = vi.fn();
    render(<MaskingsWaitingTile orgs={ORGS} onOpen={onOpen} />);
    // Of every org, and counted in none: Home reads what this machine keeps.
    expect(asked).toHaveBeenCalledWith('dataops:maskings-waiting', {});
    expect(screen.getByTestId('home-waiting-run-1')).toHaveTextContent(
      'Contact on dev1: 1,200 records keep their values',
    );
    expect(screen.getByTestId('home-waiting-run-2')).toHaveTextContent(
      'Lead, Case on uat: records left with their values',
    );
    expect(screen.getByTestId('home-waiting-run-3')).toHaveTextContent(
      'Objects not kept on dev1: 1 record keeps its values',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Masking on uat' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('org-2');
  });

  it('reads the list again as the panel is come back to', () => {
    render(<MaskingsWaitingTile orgs={ORGS} onOpen={vi.fn()} />);
    expect(refetch).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says the list could not be read, and reads it again', async () => {
    error = 'No answer in 30 s.';
    const { container, rerender } = render(<MaskingsWaitingTile orgs={ORGS} onOpen={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Whether a masking stopped before its end, and left records with their values, could not be read: No answer in 30 s.',
    );
    pressFromTheKeyboard(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);

    error = null;
    data = { maskings: [masking('run-1', 'org-1')] };
    rerender(<MaskingsWaitingTile orgs={ORGS} onOpen={vi.fn()} />);
    await keyboardWentOnTo();
    expect(container.contains(document.activeElement)).toBe(true);
    data = { maskings: [] };
    rerender(<MaskingsWaitingTile orgs={ORGS} onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says nothing before the answer, with none, of one still writing, or of an org gone', () => {
    const { container, rerender } = render(<MaskingsWaitingTile orgs={ORGS} onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    data = {
      maskings: [masking('run-1', 'org-1', { goesOn: true }), masking('run-2', 'org-9')],
    };
    rerender(<MaskingsWaitingTile orgs={ORGS} onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
