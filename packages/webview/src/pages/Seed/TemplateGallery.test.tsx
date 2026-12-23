import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../../i18n';
import { TemplateGallery } from './TemplateGallery';

import type { TemplateGalleryItem } from './useTemplateGallery';

/* ------------------------------------------------------------------ */
/* Mock useTemplateGallery                                             */
/* ------------------------------------------------------------------ */

const mockItems: TemplateGalleryItem[] = [
  {
    id: 'prebuilt-sales-cloud-starter',
    name: 'seed.templates.salesCloudStarter.name',
    description: 'seed.templates.salesCloudStarter.description',
    objectCount: 7,
    totalRecords: 7601,
    tags: ['prebuilt', 'sales'],
    isPrebuilt: true,
    recommended: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
    template: {
      id: 'prebuilt-sales-cloud-starter',
      name: 'seed.templates.salesCloudStarter.name',
      description: 'seed.templates.salesCloudStarter.description',
      version: 1,
      strategy: 'faker',
      objects: [
        {
          objectApiName: 'Account',
          recordCount: 500,
          fieldRules: [],
          excludedFields: [],
          insertOrder: 0,
          batchSize: 200,
        },
        {
          objectApiName: 'Contact',
          recordCount: 1000,
          fieldRules: [],
          excludedFields: [],
          insertOrder: 1,
          batchSize: 200,
        },
      ],
      tags: ['prebuilt', 'sales'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  },
  {
    id: 'prebuilt-minimal-demo',
    name: 'seed.templates.minimalDemo.name',
    description: 'seed.templates.minimalDemo.description',
    objectCount: 3,
    totalRecords: 350,
    tags: ['prebuilt', 'demo'],
    isPrebuilt: true,
    recommended: false,
    updatedAt: '2026-01-01T00:00:00.000Z',
    template: null,
  },
];

const mockLoadFullTemplate = vi.fn();
const mockRefresh = vi.fn();

let mockGalleryState = {
  items: mockItems,
  loading: false,
  listed: true,
  error: null as string | null,
  loadFullTemplate: mockLoadFullTemplate,
  refresh: mockRefresh,
};

vi.mock('./useTemplateGallery', () => ({
  useTemplateGallery: () => mockGalleryState,
}));

describe('TemplateGallery', () => {
  beforeEach(() => {
    mockLoadFullTemplate.mockClear();
    mockRefresh.mockClear();
    mockGalleryState = {
      items: mockItems,
      loading: false,
      listed: true,
      error: null,
      loadFullTemplate: mockLoadFullTemplate,
      refresh: mockRefresh,
    };
  });

  it('renders skeleton loading state', () => {
    mockGalleryState = { ...mockGalleryState, items: [], loading: true };

    render(<TemplateGallery onSelectTemplate={vi.fn()} />);

    expect(screen.getByTestId('gallery-skeleton')).toBeDefined();
  });

  it('keeps the built-in cards drawn while the saved templates load', () => {
    mockGalleryState = { ...mockGalleryState, loading: true };

    render(<TemplateGallery onSelectTemplate={vi.fn()} />);

    expect(screen.getByTestId('gallery-skeleton')).toBeDefined();
    expect(screen.getByTestId('template-card-prebuilt-minimal-demo')).toBeDefined();
  });

  it('renders template cards when loaded', () => {
    render(<TemplateGallery onSelectTemplate={vi.fn()} />);

    expect(screen.getByTestId('template-gallery')).toBeDefined();
    expect(screen.getByTestId('template-card-prebuilt-sales-cloud-starter')).toBeDefined();
    expect(screen.getByTestId('template-card-prebuilt-minimal-demo')).toBeDefined();
  });

  it('hands the template whose Use This was pressed straight to the run, with no dialog first', async () => {
    const salesTemplate = mockItems[0].template;
    mockLoadFullTemplate.mockResolvedValue(salesTemplate);
    const onSelectTemplate = vi.fn();

    render(<TemplateGallery onSelectTemplate={onSelectTemplate} />);

    const useThisButtons = screen.getAllByTestId('btn-use-template');
    fireEvent.click(useThisButtons[0]);

    await waitFor(() => {
      expect(onSelectTemplate).toHaveBeenCalledWith(salesTemplate);
    });
    expect(mockLoadFullTemplate).toHaveBeenCalledWith('prebuilt-sales-cloud-starter');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('hands nothing on when the saved template could not be loaded', async () => {
    mockLoadFullTemplate.mockResolvedValue(null);
    const onSelectTemplate = vi.fn();

    render(<TemplateGallery onSelectTemplate={onSelectTemplate} />);
    fireEvent.click(screen.getAllByTestId('btn-use-template')[1]);

    await waitFor(() => {
      expect(mockLoadFullTemplate).toHaveBeenCalledWith('prebuilt-minimal-demo');
    });
    expect(onSelectTemplate).not.toHaveBeenCalled();
  });

  describe('the template a link names', () => {
    // Back into service, and any page that knows the template, opens Seed on
    // it: the gallery opened, and the template was to be found by hand.

    it('opens its confirmation once the gallery lists it, and once only', async () => {
      const salesTemplate = mockItems[0].template;
      mockLoadFullTemplate.mockResolvedValue(salesTemplate);
      const onSelectTemplate = vi.fn();
      const onOpenSettled = vi.fn();
      const gallery = () => (
        <TemplateGallery
          onSelectTemplate={onSelectTemplate}
          openTemplateId="prebuilt-sales-cloud-starter"
          onOpenSettled={onOpenSettled}
        />
      );

      const { rerender } = render(gallery());
      await waitFor(() => {
        expect(onSelectTemplate).toHaveBeenCalledWith(salesTemplate);
      });
      rerender(gallery());

      expect(mockLoadFullTemplate).toHaveBeenCalledTimes(1);
      expect(onOpenSettled).toHaveBeenCalledTimes(1);
    });

    it('is settled once handed over, not while it loads: until then the start is not free', async () => {
      let loaded: (template: unknown) => void = () => undefined;
      mockLoadFullTemplate.mockReturnValue(new Promise((resolve) => (loaded = resolve)));
      const order: string[] = [];
      render(
        <TemplateGallery
          onSelectTemplate={() => order.push('handed')}
          openTemplateId="prebuilt-sales-cloud-starter"
          onOpenSettled={() => order.push('settled')}
        />,
      );
      expect(mockLoadFullTemplate).toHaveBeenCalledTimes(1);
      expect(order).toEqual([]);

      await act(async () => loaded(mockItems[0].template));

      expect(order).toEqual(['handed', 'settled']);
    });

    it('opens a second one asked on the same gallery, the first gone', async () => {
      mockGalleryState = { ...mockGalleryState, loading: false, listed: true };
      const onSelectTemplate = vi.fn();
      const gallery = (openTemplateId?: string) => (
        <TemplateGallery onSelectTemplate={onSelectTemplate} openTemplateId={openTemplateId} />
      );
      const { rerender } = render(gallery('saved-gone'));
      rerender(gallery());
      mockLoadFullTemplate.mockResolvedValue(mockItems[0].template);

      rerender(gallery('prebuilt-sales-cloud-starter'));

      await waitFor(() => expect(onSelectTemplate).toHaveBeenCalledTimes(1));
    });

    it('waits for the saved templates before it says the one named is gone', () => {
      const onSelectTemplate = vi.fn();
      const onOpenSettled = vi.fn();
      const gallery = () => (
        <TemplateGallery
          onSelectTemplate={onSelectTemplate}
          openTemplateId="saved-uat-refresh"
          onOpenSettled={onOpenSettled}
        />
      );
      mockGalleryState = { ...mockGalleryState, loading: true, listed: false };
      const { rerender } = render(gallery());
      expect(screen.queryByTestId('gallery-error')).toBeNull();
      expect(onOpenSettled).not.toHaveBeenCalled();

      mockGalleryState = { ...mockGalleryState, loading: false, listed: true };
      rerender(gallery());

      expect(screen.getByTestId('gallery-error').textContent).toContain(
        'This saved template no longer exists.',
      );
      expect(onOpenSettled).toHaveBeenCalledTimes(1);
      expect(onSelectTemplate).not.toHaveBeenCalled();
      expect(mockLoadFullTemplate).not.toHaveBeenCalled();
    });
  });

  it('renders gallery title and subtitle', () => {
    render(<TemplateGallery onSelectTemplate={vi.fn()} />);

    expect(screen.getByText('Quick Seed from Template')).toBeDefined();
    expect(screen.getByText('Pick a template and start seeding in seconds')).toBeDefined();
  });

  it('shows error banner when error occurs', () => {
    mockGalleryState = { ...mockGalleryState, error: 'Failed to load templates' };

    render(<TemplateGallery onSelectTemplate={vi.fn()} />);

    expect(screen.getByText('Failed to load templates')).toBeDefined();
  });
});
