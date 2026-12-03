import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg } from '@sandforge/shared';
import { OrgCard } from './OrgCard';
import { orgTypeLabel } from '../../utils/orgFormatters';

const mockOrg: SalesforceOrg = {
  id: 'org-1',
  alias: 'Dev Sandbox',
  username: 'dev@sandbox.com',
  instanceUrl: 'https://dev-sandbox.my.salesforce.com',
  orgId: '00Dxx0000001gEQ',
  orgType: 'Sandbox',
  sandboxType: 'Developer',
  authMethod: 'oauth_web',
  safetyTier: OrgSafetyTier.LOW,
  appearance: { color: '#10B981', icon: 'cloud', position: 0 },
  metadata: { apiVersion: '59.0', edition: 'Developer', features: [] },
  status: 'connected',
  lastConnected: '2024-01-01T00:00:00Z',
  tags: ['dev', 'team-a'],
};

describe('OrgCard', () => {
  const defaultProps = {
    org: mockOrg,
    onSelect: vi.fn(),
    onEdit: vi.fn(),
    onDisconnect: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('says a scratch org past its date expired and is gone, and offers no reconnect', () => {
    // It read "Session Expired" with Try Reconnect, whose import leaves such
    // an org out: nothing changed.
    const onReconnect = vi.fn();
    const expired: SalesforceOrg = {
      ...mockOrg,
      orgType: 'Scratch',
      status: 'expired',
      metadata: { ...mockOrg.metadata, expirationDate: '2020-01-31' },
    };
    render(<OrgCard {...defaultProps} org={expired} onReconnect={onReconnect} />);

    const date = new Date('2020-01-31T00:00:00').toLocaleDateString('en');
    expect(screen.getByText(`Expired on ${date}`)).toBeTruthy();
    expect(screen.getByTestId('org-scratch-expired-org-1').textContent).toBe(
      `This scratch org expired on ${date}: Salesforce deletes a scratch org when it expires, ` +
        'and no reconnect brings it back. Create a new one and import it, then disconnect this one.',
    );
    expect(screen.queryByTestId('org-reconnect-org-1')).toBeNull();
    expect(screen.queryByText('Session Expired')).toBeNull();
  });

  it('still offers a reconnect for an expired session of any other org', () => {
    render(
      <OrgCard {...defaultProps} org={{ ...mockOrg, status: 'expired' }} onReconnect={vi.fn()} />,
    );
    expect(screen.getByTestId('org-reconnect-org-1')).toBeTruthy();
  });

  it('should render org alias and username', () => {
    render(<OrgCard {...defaultProps} />);
    expect(screen.getByText('Dev Sandbox')).toBeDefined();
    expect(screen.getByText('dev@sandbox.com')).toBeDefined();
  });

  it('should render status badge', () => {
    render(<OrgCard {...defaultProps} />);
    expect(screen.getByText(/Connected/)).toBeDefined();
  });

  it('should render env type badge', () => {
    render(<OrgCard {...defaultProps} />);
    // mockOrg has tag 'dev' which maps to 'DEV'
    expect(screen.getByTestId('org-type-badge-org-1')).toBeDefined();
    expect(screen.getByTestId('org-type-badge-org-1').textContent).toBe('DEV');
  });

  it('should render tags', () => {
    render(<OrgCard {...defaultProps} />);
    expect(screen.getByText('dev')).toBeDefined();
    expect(screen.getByText('team-a')).toBeDefined();
  });

  it('should call onSelect when card is clicked', () => {
    const onSelect = vi.fn();
    render(<OrgCard {...defaultProps} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId('org-card-org-1'));
    expect(onSelect).toHaveBeenCalledWith('org-1');
  });

  it('should highlight when selected', () => {
    render(<OrgCard {...defaultProps} selected />);
    const card = screen.getByTestId('org-card-org-1');
    expect(card.className).toContain('ring-1');
  });

  it('says in words which org is the current one, the org every panel works on', () => {
    // A click on a card changes the org of every panel, and the card said so
    // with a coloured outline alone.
    const { rerender } = render(<OrgCard {...defaultProps} selected />);
    expect(screen.getByTestId('org-current-org-1').textContent).toBe('Current org');

    rerender(<OrgCard {...defaultProps} selected={false} />);
    expect(screen.queryByTestId('org-current-org-1')).toBeNull();
    expect(screen.getByTestId('org-card-org-1').textContent).not.toContain('Current org');
  });

  it('offers to bring a refreshed sandbox back into service, without selecting the card itself', () => {
    // A refreshed sandbox read Session Expired and Try Reconnect, and nothing
    // more, though SandForge had noticed the refresh.
    const onBringBack = vi.fn();
    const onSelect = vi.fn();
    const refreshed = { ...mockOrg, status: 'expired' as const };
    render(
      <OrgCard
        {...defaultProps}
        org={refreshed}
        onSelect={onSelect}
        onReconnect={vi.fn()}
        onBringBack={onBringBack}
      />,
    );

    const button = screen.getByTestId('org-bring-back-org-1');
    expect(button.textContent).toBe('Bring back into service');
    fireEvent.click(button);
    expect(onBringBack).toHaveBeenCalledWith(refreshed);
    expect(onSelect).not.toHaveBeenCalled();
    // The reconnect it needs first stays beside it.
    expect(screen.getByTestId('org-reconnect-org-1')).toBeDefined();
  });

  it('offers no Bring back into service where the page gives no refresh to recover from', () => {
    render(<OrgCard {...defaultProps} />);
    expect(screen.queryByTestId('org-bring-back-org-1')).toBeNull();
  });

  it('should call onEdit when Edit is clicked', () => {
    const onEdit = vi.fn();
    render(<OrgCard {...defaultProps} onEdit={onEdit} />);
    fireEvent.click(screen.getByText('Edit'));
    expect(onEdit).toHaveBeenCalledWith(mockOrg);
  });

  it('should call onDisconnect when Disconnect is clicked', () => {
    const onDisconnect = vi.fn();
    render(<OrgCard {...defaultProps} onDisconnect={onDisconnect} />);
    fireEvent.click(screen.getByText('Disconnect'));
    expect(onDisconnect).toHaveBeenCalledWith('org-1');
  });

  it('selects the org from the button on its name, the card itself being no button around its buttons', () => {
    // The card was role="button" around Reconnect, Open, Edit and Disconnect:
    // nested controls a screen reader does not announce.
    const onSelect = vi.fn();
    render(<OrgCard {...defaultProps} onSelect={onSelect} selected={false} />);

    const card = screen.getByTestId('org-card-org-1');
    expect(card.getAttribute('role')).toBeNull();
    expect(card.getAttribute('tabindex')).toBeNull();

    const select = screen.getByRole('button', { name: mockOrg.alias, pressed: false });
    fireEvent.click(select);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('org-1');
  });

  it('opens the org in the browser without selecting the card', () => {
    const onOpenInBrowser = vi.fn();
    const onSelect = vi.fn();
    render(<OrgCard {...defaultProps} onSelect={onSelect} onOpenInBrowser={onOpenInBrowser} />);

    fireEvent.click(screen.getByTestId('org-open-org-1'));

    expect(screen.getByTestId('org-open-org-1').textContent).toBe('Open in browser');
    expect(onOpenInBrowser).toHaveBeenCalledWith(mockOrg);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('offers no Open button when the page gives no way to open the org', () => {
    render(<OrgCard {...defaultProps} />);
    expect(screen.queryByTestId('org-open-org-1')).toBeNull();
  });

  it.each(['expired', 'error'] as const)(
    'should offer a reconnect on a %s org without selecting the card',
    (status) => {
      const onReconnect = vi.fn();
      const onSelect = vi.fn();
      const org = { ...mockOrg, status };
      render(<OrgCard {...defaultProps} org={org} onSelect={onSelect} onReconnect={onReconnect} />);

      fireEvent.click(screen.getByTestId('org-reconnect-org-1'));

      expect(onReconnect).toHaveBeenCalledWith(org);
      expect(onSelect).not.toHaveBeenCalled();
    },
  );

  it.each(['connected', 'refreshing'] as const)(
    'should offer no reconnect on a %s org',
    (status) => {
      render(<OrgCard {...defaultProps} org={{ ...mockOrg, status }} onReconnect={vi.fn()} />);
      expect(screen.queryByTestId('org-reconnect-org-1')).toBeNull();
    },
  );

  it('should derive orgTypeLabel correctly', () => {
    const t = i18n.getFixedT('en');
    expect(orgTypeLabel({ ...mockOrg, orgType: 'Production' }, t)).toBe('PROD');
    expect(orgTypeLabel({ ...mockOrg, orgType: 'Scratch' }, t)).toBe('SCRATCH');
    expect(orgTypeLabel({ ...mockOrg, tags: ['uat'] }, t)).toBe('UAT');
    expect(orgTypeLabel({ ...mockOrg, tags: [], sandboxType: 'Full' }, t)).toBe('FULL');
    expect(orgTypeLabel({ ...mockOrg, tags: [], sandboxType: undefined }, t)).toBe('SANDBOX');
  });

  it('says a sandbox kind was deduced from its data storage, and how SandForge reads it for sure', () => {
    // The storage tells a kind, it does not prove it: a Full copy of a small
    // production org may read as a Partial Copy.
    render(
      <OrgCard
        {...defaultProps}
        org={{ ...mockOrg, tags: ['uat'], sandboxType: 'Full', sandboxTypeFrom: 'storage' }}
      />,
    );
    expect(screen.getByTestId('org-type-badge-org-1').textContent).toBe('UAT');
    expect(screen.getByTestId('org-sandbox-type-deduced-org-1').textContent).toBe(
      'FULL, deduced from its data storage: connect its production org too, and SandForge ' +
        'reads the kind from its list of sandboxes.',
    );
  });

  it.each([
    ['listed by its production org', { sandboxType: 'Full', sandboxTypeFrom: 'license' }],
    ['of no kind read', { sandboxType: undefined, sandboxTypeFrom: undefined }],
    [
      'no longer a sandbox',
      { orgType: 'Scratch', sandboxType: 'Full', sandboxTypeFrom: 'storage' },
    ],
  ] as const)('says nothing of a deduction for an org %s', (_label, over) => {
    render(<OrgCard {...defaultProps} org={{ ...mockOrg, ...over }} />);
    expect(screen.queryByTestId('org-sandbox-type-deduced-org-1')).toBeNull();
  });

  it('writes the type badge in the language of the page, as the side panel does', async () => {
    // The card called the formatter without a translation function and wrote
    // FULL and PARTIAL in every language.
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    try {
      render(<OrgCard {...defaultProps} org={{ ...mockOrg, tags: [], sandboxType: 'Full' }} />);
      expect(screen.getByTestId('org-type-badge-org-1').textContent).toBe('COMPLET');
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
