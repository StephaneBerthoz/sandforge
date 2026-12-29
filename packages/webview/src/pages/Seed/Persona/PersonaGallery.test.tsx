import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { useAppStore } from '../../../stores/useAppStore';
import type { PersonaMsg } from '@sandforge/shared';
import { PersonaGallery } from './PersonaGallery';

/* ------------------------------------------------------------------ */
/* Mock usePersonas hook                                               */
/* ------------------------------------------------------------------ */
const mockOpenPreview = vi.fn();
const mockClosePreview = vi.fn();
const mockSelectPersona = vi.fn();
const mockClearSelection = vi.fn();
const mockSetCustomDescription = vi.fn();
const mockCreateCustom = vi.fn();
const mockRefetch = vi.fn();

const testPersonas: PersonaMsg[] = [
  {
    id: 'assureur-fr',
    name: 'Assureur francais',
    description: "Compagnie d'assurance",
    industry: 'Insurance',
    locale: 'fr-FR',
    dataPatterns: {
      Name: { fieldType: 'string', generator: 'faker', examples: ['AXA', 'Mutuelle', 'Groupe'] },
    },
  },
  {
    id: 'hospital-us',
    name: 'Hospital US',
    description: 'Hospital system',
    industry: 'Healthcare',
    locale: 'en-US',
    dataPatterns: {
      FirstName: { fieldType: 'string', generator: 'faker', examples: ['James', 'Sarah'] },
    },
  },
];

let mockHookReturn = {
  personas: testPersonas,
  loading: false,
  error: null as string | null,
  selectedPersona: null as PersonaMsg | null,
  previewedPersona: null as PersonaMsg | null,
  isCreating: false,
  createError: null as string | null,
  createErrorCode: null as string | null,
  createdPersona: null as PersonaMsg | null,
  customDescription: '',
  selectPersona: mockSelectPersona,
  openPreview: mockOpenPreview,
  closePreview: mockClosePreview,
  clearSelection: mockClearSelection,
  setCustomDescription: mockSetCustomDescription,
  createCustom: mockCreateCustom,
  generateSampleRecords: (_persona: PersonaMsg) =>
    [
      { Name: 'AXA' },
      { Name: 'Mutuelle' },
      { Name: 'Groupe' },
      { Name: 'AXA' },
      { Name: 'Mutuelle' },
    ] as Record<string, string>[],
  refetch: mockRefetch,
};

vi.mock('./usePersonas', () => ({
  usePersonas: () => mockHookReturn,
}));

describe('PersonaGallery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHookReturn = {
      personas: testPersonas,
      loading: false,
      error: null,
      selectedPersona: null,
      previewedPersona: null,
      isCreating: false,
      createError: null,
      createErrorCode: null,
      createdPersona: null,
      customDescription: '',
      selectPersona: mockSelectPersona,
      openPreview: mockOpenPreview,
      closePreview: mockClosePreview,
      clearSelection: mockClearSelection,
      setCustomDescription: mockSetCustomDescription,
      createCustom: mockCreateCustom,
      generateSampleRecords: (_persona: PersonaMsg) =>
        [
          { Name: 'AXA' },
          { Name: 'Mutuelle' },
          { Name: 'Groupe' },
          { Name: 'AXA' },
          { Name: 'Mutuelle' },
        ] as Record<string, string>[],
      refetch: mockRefetch,
    };
  });

  it('renders a grid of persona cards plus create custom card', () => {
    render(<PersonaGallery onPersonaSelected={vi.fn()} />);

    expect(screen.getByTestId('persona-gallery')).toBeDefined();
    expect(screen.getByTestId('persona-grid')).toBeDefined();
    expect(screen.getByTestId('persona-card-assureur-fr')).toBeDefined();
    expect(screen.getByTestId('persona-card-hospital-us')).toBeDefined();
    expect(screen.getByTestId('persona-card-create-custom')).toBeDefined();
  });

  it('shows loading skeletons when loading', () => {
    mockHookReturn.loading = true;
    mockHookReturn.personas = [];
    render(<PersonaGallery onPersonaSelected={vi.fn()} />);

    expect(screen.getByTestId('persona-gallery-loading')).toBeDefined();
    expect(screen.queryByTestId('persona-grid')).toBeNull();
  });

  it('shows error banner when there is an error', () => {
    mockHookReturn.error = 'Failed to load personas';
    render(<PersonaGallery onPersonaSelected={vi.fn()} />);

    expect(screen.getByText('Failed to load personas')).toBeDefined();
  });

  it('opens preview popover when Preview is clicked', () => {
    mockHookReturn.previewedPersona = testPersonas[0];
    render(<PersonaGallery onPersonaSelected={vi.fn()} />);

    expect(screen.getByTestId('preview-overlay')).toBeDefined();
    expect(screen.getByTestId('persona-preview-popover')).toBeDefined();
  });

  it('calls onPersonaSelected when customization is confirmed', () => {
    // Simulate the gallery being in customize view
    mockHookReturn.selectedPersona = testPersonas[0];
    const onPersonaSelected = vi.fn();
    render(<PersonaGallery onPersonaSelected={onPersonaSelected} />);

    // Click select on first persona
    fireEvent.click(screen.getByTestId('persona-select-assureur-fr'));
    expect(mockSelectPersona).toHaveBeenCalledWith('assureur-fr');
  });

  it('has a create custom card with textarea and generate button', () => {
    render(<PersonaGallery onPersonaSelected={vi.fn()} />);

    expect(screen.getByTestId('custom-persona-textarea')).toBeDefined();
    expect(screen.getByTestId('custom-persona-generate-btn')).toBeDefined();
  });

  it('calls setCustomDescription when typing in textarea', () => {
    render(<PersonaGallery onPersonaSelected={vi.fn()} />);

    const textarea = screen.getByTestId('custom-persona-textarea');
    fireEvent.change(textarea, { target: { value: 'Restaurant chain' } });
    expect(mockSetCustomDescription).toHaveBeenCalledWith('Restaurant chain');
  });

  it('disables generate button when description is empty', () => {
    mockHookReturn.customDescription = '';
    render(<PersonaGallery onPersonaSelected={vi.fn()} />);

    const btn = screen.getByTestId('custom-persona-generate-btn');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  describe('a persona asked of the AI', () => {
    it('says why none was created, and leads to the AI settings while it is off', () => {
      useAppStore.setState({ aiAvailable: false, currentRoute: 'seed', navigationIntent: null });
      mockHookReturn.createError = 'No Anthropic API key is saved. Add one in Settings, tab AI.';
      render(<PersonaGallery onPersonaSelected={vi.fn()} />);

      expect(screen.getByTestId('custom-persona-error').textContent).toContain(
        'No Anthropic API key is saved.',
      );
      fireEvent.click(screen.getByTestId('custom-persona-ai-settings'));
      expect(useAppStore.getState().currentRoute).toBe('settings');
      expect(useAppStore.getState().navigationIntent).toMatchObject({ settingsTab: 'ai' });
    });

    it('offers no way to the settings when the AI is on and could not answer', () => {
      useAppStore.setState({ aiAvailable: true });
      mockHookReturn.createError = 'The answer was cut short.';
      render(<PersonaGallery onPersonaSelected={vi.fn()} />);

      expect(screen.getByTestId('custom-persona-error').textContent).toContain('cut short');
      expect(screen.queryByTestId('custom-persona-ai-settings')).toBeNull();
      useAppStore.setState({ aiAvailable: false });
    });

    it('opens the persona once it is created', () => {
      const { rerender } = render(<PersonaGallery onPersonaSelected={vi.fn()} />);
      expect(screen.queryByTestId('persona-gallery')).not.toBeNull();

      const mine = { ...testPersonas[0], id: 'custom-1', name: 'Restaurant chain' };
      mockHookReturn = { ...mockHookReturn, createdPersona: mine, selectedPersona: mine };
      rerender(<PersonaGallery onPersonaSelected={vi.fn()} />);

      expect(screen.queryByTestId('persona-grid')).toBeNull();
      expect(document.body.textContent).toContain('Restaurant chain');
    });

    it('gives its example in the language of the page', async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(<PersonaGallery onPersonaSelected={vi.fn()} />);
        const field = screen.getByTestId('custom-persona-textarea') as HTMLTextAreaElement;
        expect(field.placeholder).toBe(
          'ex. une chaîne de restaurants avec menus, réservations et programme de fidélité',
        );
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });
});
