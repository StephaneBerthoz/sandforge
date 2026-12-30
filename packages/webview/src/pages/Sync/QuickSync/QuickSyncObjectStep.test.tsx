import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../../i18n';
import type { RelationshipSuggestion } from '@sandforge/shared';
import { useOrgStore } from '../../../stores/useOrgStore';
import { QuickSyncObjectStep } from './QuickSyncObjectStep';

/* ------------------------------------------------------------------ */
/* Mocks                                                               */
/* ------------------------------------------------------------------ */
const mockSuggestions = [
  { objectApiName: 'Account', label: 'Account', isAvailable: true, isAlreadySelected: false },
  { objectApiName: 'Contact', label: 'Contact', isAvailable: true, isAlreadySelected: false },
  {
    objectApiName: 'Opportunity',
    label: 'Opportunity',
    isAvailable: true,
    isAlreadySelected: false,
  },
  { objectApiName: 'Lead', label: 'Lead', isAvailable: true, isAlreadySelected: false },
  { objectApiName: 'Case', label: 'Case', isAvailable: false, isAlreadySelected: false },
];

const mockUseBridgeQuery = vi.fn();
vi.mock('../../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (...args: unknown[]) => mockUseBridgeQuery(...args),
}));

const mockDetectMutate = vi.fn();
let mockDetectState: {
  mutate: typeof mockDetectMutate;
  data: { suggestions: RelationshipSuggestion[] } | null;
  loading: boolean;
  error: string | null;
  reset: ReturnType<typeof vi.fn>;
};

vi.mock('../../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => mockDetectState,
}));

describe('QuickSyncObjectStep', () => {
  const defaultProps = {
    selectedObjects: [] as string[],
    parentObjects: [] as string[],
    sourceOrgId: 'org-1',
    onAddObject: vi.fn(),
    onRemoveObject: vi.fn(),
    onAddParentObject: vi.fn(),
    onNext: vi.fn(),
    canGoNext: false,
    onBack: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // The handler answers with a wrapped payload: { suggestions: [...] }
    mockUseBridgeQuery.mockReturnValue({
      data: { suggestions: mockSuggestions },
      loading: false,
      error: null,
      refetch: vi.fn(),
    });
    mockDetectState = {
      mutate: mockDetectMutate,
      data: null,
      loading: false,
      error: null,
      reset: vi.fn(),
    };
  });

  it('requests suggestions with the canonical { orgId, alreadySelected } payload', () => {
    render(<QuickSyncObjectStep {...defaultProps} selectedObjects={['Lead']} />);

    expect(mockUseBridgeQuery).toHaveBeenCalledWith(
      'quicksync:suggest-objects',
      { orgId: 'org-1', alreadySelected: ['Lead'] },
      { skip: false },
    );
  });

  it('says the objects of the source are being read until they come, once: not again for each pick', () => {
    mockUseBridgeQuery.mockReturnValue({
      data: null,
      loading: true,
      error: null,
      refetch: vi.fn(),
    });
    useOrgStore.setState({
      orgs: [{ id: 'org-1', alias: 'DEV-SB', username: 'dev@example.com' }] as never,
    });
    const { rerender } = render(<QuickSyncObjectStep {...defaultProps} />);
    expect(screen.getByTestId('quick-sync-objects-reading').textContent).toBe(
      'Reading the objects of DEV-SB…',
    );

    // Each pick asks for the suggestions again: the ones held stay, unsaid.
    mockUseBridgeQuery.mockReturnValue({
      data: { suggestions: mockSuggestions },
      loading: true,
      error: null,
      refetch: vi.fn(),
    });
    rerender(<QuickSyncObjectStep {...defaultProps} selectedObjects={['Account']} />);
    expect(screen.queryByTestId('quick-sync-objects-reading')).toBeNull();
    expect(screen.getByTestId('suggestion-chip-Contact')).toBeDefined();
  });

  it('says why the objects of the source could not be read, and reads them again on Retry', () => {
    const refetch = vi.fn();
    mockUseBridgeQuery.mockReturnValue({
      data: null,
      loading: false,
      error: 'INVALID_SESSION_ID: Session expired or invalid',
      errorCode: 'INVALID_SESSION_ID',
      refetch,
    });
    render(<QuickSyncObjectStep {...defaultProps} />);
    expect(screen.getByTestId('quick-sync-objects-error').textContent).toContain(
      'INVALID_SESSION_ID: Session expired or invalid',
    );
    fireEvent.click(screen.getByTestId('quick-sync-objects-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('renders suggestion chips', () => {
    render(<QuickSyncObjectStep {...defaultProps} />);

    expect(screen.getByTestId('quick-sync-suggestions')).toBeDefined();
    expect(screen.getByText('Account')).toBeDefined();
    expect(screen.getByText('Contact')).toBeDefined();
    expect(screen.getByText('Opportunity')).toBeDefined();
    expect(screen.getByText('Lead')).toBeDefined();
    expect(screen.getByText('Case')).toBeDefined();
  });

  it('clicking a suggestion chip calls onAddObject', () => {
    const onAddObject = vi.fn();
    render(<QuickSyncObjectStep {...defaultProps} onAddObject={onAddObject} />);

    fireEvent.click(screen.getByTestId('suggestion-chip-Account'));

    expect(onAddObject).toHaveBeenCalledWith('Account');
  });

  it('posts the canonical detect-relationships payload when an object is added', () => {
    render(<QuickSyncObjectStep {...defaultProps} selectedObjects={['Lead']} />);

    fireEvent.click(screen.getByTestId('suggestion-chip-Account'));

    expect(mockDetectMutate).toHaveBeenCalledWith({
      orgId: 'org-1',
      objectApiName: 'Account',
      alreadySelected: ['Lead', 'Account'],
    });
  });

  it('shows the relationship banner when detection returns a parent suggestion', () => {
    mockDetectState.data = {
      suggestions: [
        {
          childObject: 'Contact',
          parentObject: 'Account',
          lookupField: 'AccountId',
          relationshipType: 'lookup',
          suggestedInsertOrder: 0,
        },
      ],
    };
    render(<QuickSyncObjectStep {...defaultProps} selectedObjects={['Contact']} />);

    expect(screen.getByTestId('relationship-banner')).toBeDefined();
  });

  it('adding the parent from the banner calls onAddParentObject', () => {
    const onAddParentObject = vi.fn();
    mockDetectState.data = {
      suggestions: [
        {
          childObject: 'Contact',
          parentObject: 'Account',
          lookupField: 'AccountId',
          relationshipType: 'lookup',
          suggestedInsertOrder: 0,
        },
      ],
    };
    render(
      <QuickSyncObjectStep
        {...defaultProps}
        selectedObjects={['Contact']}
        onAddParentObject={onAddParentObject}
      />,
    );

    fireEvent.click(screen.getByTestId('relationship-add-btn'));

    expect(onAddParentObject).toHaveBeenCalledWith('Account');
  });

  it('does not show the banner when the parent is already selected', () => {
    mockDetectState.data = {
      suggestions: [
        {
          childObject: 'Contact',
          parentObject: 'Account',
          lookupField: 'AccountId',
          relationshipType: 'lookup',
          suggestedInsertOrder: 0,
        },
      ],
    };
    render(
      <QuickSyncObjectStep
        {...defaultProps}
        selectedObjects={['Contact', 'Account']}
        parentObjects={['Account']}
      />,
    );

    expect(screen.queryByTestId('relationship-banner')).toBeNull();
  });

  it('shows selected objects as removable badges', () => {
    render(<QuickSyncObjectStep {...defaultProps} selectedObjects={['Account', 'Contact']} />);

    const selectedArea = screen.getByTestId('quick-sync-selected-objects');
    expect(selectedArea).toBeDefined();
    expect(screen.getByTestId('remove-object-Account')).toBeDefined();
    expect(screen.getByTestId('remove-object-Contact')).toBeDefined();
  });

  it('draws the remove button of each object, named after it', () => {
    // On the codicon font, which never reaches a webview, the button was an
    // empty box beside each badge.
    const onRemoveObject = vi.fn();
    render(
      <QuickSyncObjectStep
        {...defaultProps}
        selectedObjects={['Account']}
        onRemoveObject={onRemoveObject}
      />,
    );

    const remove = screen.getByRole('button', { name: 'Remove Account' });
    expect(remove.querySelector('svg[data-testid="icon-close"]')).not.toBeNull();
    expect(remove.className).not.toContain('codicon');
    fireEvent.click(remove);
    expect(onRemoveObject).toHaveBeenCalledWith('Account');
  });

  it('draws the icon of the banner that offers a parent', () => {
    mockDetectState.data = {
      suggestions: [
        {
          childObject: 'Contact',
          parentObject: 'Account',
          lookupField: 'AccountId',
          relationshipType: 'lookup',
          suggestedInsertOrder: 0,
        },
      ],
    };
    render(<QuickSyncObjectStep {...defaultProps} selectedObjects={['Contact']} />);

    expect(
      screen.getByTestId('relationship-banner').querySelector('svg[data-testid="icon-info"]'),
    ).not.toBeNull();
  });

  it('finds by search an object of the source that is none of the five suggestions', () => {
    // The search looked among the five suggestions alone: Invoice__c, which
    // the handler had read from the source's catalogue, was nowhere to type.
    mockUseBridgeQuery.mockReturnValue({
      data: {
        suggestions: mockSuggestions,
        availableObjects: ['Account', 'Contact', 'Invoice__c', 'Invoice_Line__c'],
      },
      loading: false,
      error: null,
      refetch: vi.fn(),
    });
    const onAddObject = vi.fn();
    render(
      <QuickSyncObjectStep
        {...defaultProps}
        selectedObjects={['Account']}
        onAddObject={onAddObject}
      />,
    );

    fireEvent.change(screen.getByTestId('quick-sync-object-search'), {
      target: { value: 'invoice' },
    });

    expect(screen.getByTestId('search-result-Invoice__c')).toBeDefined();
    expect(screen.getByTestId('search-result-Invoice_Line__c')).toBeDefined();
    fireEvent.click(screen.getByTestId('search-result-Invoice__c'));
    expect(onAddObject).toHaveBeenCalledWith('Invoice__c');
  });

  it('says the parents could not be read, where proposing none read as none needed', () => {
    mockDetectState = { ...mockDetectState, error: 'The org did not answer.' };
    render(<QuickSyncObjectStep {...defaultProps} selectedObjects={['Contact']} />);
    const said = screen.getByTestId('quick-sync-relationships-error').textContent ?? '';
    expect(said).toContain('could not be read, so none is proposed here');
    expect(said).toContain('The org did not answer.');
  });

  it('says why a struck suggestion cannot be picked', () => {
    render(<QuickSyncObjectStep {...defaultProps} />);

    const chip = screen.getByTestId('suggestion-chip-Case');
    expect(chip.getAttribute('title')).toBe(
      'Case is not among the objects the source org lets SandForge read and create.',
    );
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('button', { name: /Case is not among the objects/ })).toBe(chip);
    fireEvent.click(chip);
    expect(defaultProps.onAddObject).not.toHaveBeenCalled();
  });

  it('next button disabled when no objects selected', () => {
    render(<QuickSyncObjectStep {...defaultProps} canGoNext={false} />);

    const btn = screen.getByTestId('quick-sync-object-next');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('next button enabled when objects are selected', () => {
    const onNext = vi.fn();
    render(
      <QuickSyncObjectStep
        {...defaultProps}
        selectedObjects={['Account']}
        canGoNext={true}
        onNext={onNext}
      />,
    );

    const btn = screen.getByTestId('quick-sync-object-next');
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(btn);
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});
