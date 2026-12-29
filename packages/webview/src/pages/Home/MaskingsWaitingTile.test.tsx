import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '../../i18n';
import type { SalesforceOrg } from '@sandforge/shared';
import { MaskingsWaitingTile } from './MaskingsWaitingTile';

let data: unknown;
const asked = vi.fn();
vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown) => {
    asked(type, payload);
    return { data, loading: false, error: null, errorCode: null, refetch: vi.fn() };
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
