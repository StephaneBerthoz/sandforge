import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { PageTabs } from './PageTabs';
import type { PageTab } from './PageTabs';

const tabs: PageTab[] = [
  { id: 'overview', label: 'Overview', icon: 'pulse' },
  { id: 'details', label: 'Details' },
  { id: 'alerts', label: 'Alerts', badge: 5 },
];

describe('PageTabs', () => {
  it('should render with data-testid on root', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    expect(screen.getByTestId('page-tabs')).toBeDefined();
  });

  it('should render all tabs with role="tab"', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  it('should render tab labels', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    expect(screen.getByText('Overview')).toBeDefined();
    expect(screen.getByText('Details')).toBeDefined();
    expect(screen.getByText('Alerts')).toBeDefined();
  });

  it('should mark active tab with aria-selected=true', () => {
    render(<PageTabs tabs={tabs} activeTab="details" onTabChange={vi.fn()} />);
    const detailsTab = screen.getByTestId('page-tab-details');
    expect(detailsTab.getAttribute('aria-selected')).toBe('true');
  });

  it('should mark inactive tabs with aria-selected=false', () => {
    render(<PageTabs tabs={tabs} activeTab="details" onTabChange={vi.fn()} />);
    const overviewTab = screen.getByTestId('page-tab-overview');
    expect(overviewTab.getAttribute('aria-selected')).toBe('false');
  });

  it('should apply accent border on active tab', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    const activeTab = screen.getByTestId('page-tab-overview');
    expect(activeTab.className).toContain('border-(--sf-accent)');
  });

  it('should apply transparent border on inactive tab', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    const inactiveTab = screen.getByTestId('page-tab-details');
    expect(inactiveTab.className).toContain('border-transparent');
  });

  it('should call onTabChange when a tab is clicked', () => {
    const handler = vi.fn();
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={handler} />);
    fireEvent.click(screen.getByTestId('page-tab-details'));
    expect(handler).toHaveBeenCalledWith('details');
  });

  it('should call onTabChange with correct tab id', () => {
    const handler = vi.fn();
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={handler} />);
    fireEvent.click(screen.getByTestId('page-tab-alerts'));
    expect(handler).toHaveBeenCalledWith('alerts');
  });

  /* --- icon rendering --- */
  it('draws the icon of a tab that has one, an SVG the tab’s name leaves out', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);

    const icon = screen.getByTestId('icon-pulse');
    expect(icon.tagName.toLowerCase()).toBe('svg');
    expect(screen.getByTestId('page-tab-overview').contains(icon)).toBe(true);
    expect(screen.getByRole('tab', { name: 'Overview' })).toBeDefined();
  });

  it('should not render icon when tab has no icon prop', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    const detailsTab = screen.getByTestId('page-tab-details');
    expect(detailsTab.querySelectorAll('svg')).toHaveLength(0);
  });

  /* --- badge rendering --- */
  it('should render badge count when badge prop is provided', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    const badge = screen.getByTestId('page-tab-badge-alerts');
    expect(badge.textContent).toBe('5');
  });

  it('should not render badge when badge is 0', () => {
    const tabsWithZero: PageTab[] = [{ id: 'test', label: 'Test', badge: 0 }];
    render(<PageTabs tabs={tabsWithZero} activeTab="test" onTabChange={vi.fn()} />);
    expect(screen.queryByTestId('page-tab-badge-test')).toBeNull();
  });

  it('should not render badge when badge is undefined', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    expect(screen.queryByTestId('page-tab-badge-overview')).toBeNull();
  });

  /* --- tablist role --- */
  it('should have role="tablist" on the container', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    expect(screen.getByRole('tablist')).toBeDefined();
  });

  /* --- className merging --- */
  it('should merge custom className on root element', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} className="mt-6" />);
    expect(screen.getByTestId('page-tabs').className).toContain('mt-6');
  });

  /* --- full-width --- */
  it('should have w-full for full-width layout', () => {
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    expect(screen.getByTestId('page-tabs').className).toContain('w-full');
  });

  it('wraps its tabs onto a second line rather than run past a narrow panel', () => {
    // Unwrapped, DataOps' fifth tab sat at 591 to 689 pixels in a 560-pixel
    // panel in German, reached only by scrolling the page sideways.
    render(<PageTabs tabs={tabs} activeTab="overview" onTabChange={vi.fn()} />);
    expect(screen.getByTestId('page-tabs').className.split(/\s+/)).toContain('flex-wrap');
  });
});

describe('PageTabs — keyboard', () => {
  const keyTabs = [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' },
    { id: 'c', label: 'C' },
  ];

  it('moves on ArrowRight and wraps at the end', () => {
    const onTabChange = vi.fn();
    const { rerender } = render(
      <PageTabs tabs={keyTabs} activeTab="a" onTabChange={onTabChange} />,
    );
    fireEvent.keyDown(screen.getAllByRole('tab')[0], { key: 'ArrowRight' });
    expect(onTabChange).toHaveBeenLastCalledWith('b');

    // The key is pressed on the tab that holds the keyboard, the selected one.
    rerender(<PageTabs tabs={keyTabs} activeTab="c" onTabChange={onTabChange} />);
    fireEvent.keyDown(screen.getByTestId('page-tab-c'), { key: 'ArrowRight' });
    expect(onTabChange).toHaveBeenLastCalledWith('a');
  });

  it('moves on ArrowLeft', () => {
    const onTabChange = vi.fn();
    render(<PageTabs tabs={keyTabs} activeTab="b" onTabChange={onTabChange} />);
    fireEvent.keyDown(screen.getByTestId('page-tab-b'), { key: 'ArrowLeft' });
    expect(onTabChange).toHaveBeenLastCalledWith('a');
  });

  it('Home and End jump to the ends', () => {
    const onTabChange = vi.fn();
    render(<PageTabs tabs={keyTabs} activeTab="b" onTabChange={onTabChange} />);
    fireEvent.keyDown(screen.getAllByRole('tab')[0], { key: 'Home' });
    expect(onTabChange).toHaveBeenLastCalledWith('a');
    fireEvent.keyDown(screen.getAllByRole('tab')[0], { key: 'End' });
    expect(onTabChange).toHaveBeenLastCalledWith('c');
  });

  it('keeps one tab in the tab order and names no panel it does not render', () => {
    render(<PageTabs tabs={keyTabs} activeTab="b" onTabChange={vi.fn()} />);
    const active = screen.getByTestId('page-tab-b');
    // An aria-controls pointing at an element that does not exist is a
    // critical axe violation; this bar does not render the panel.
    expect(active.getAttribute('aria-controls')).toBeNull();
    expect(active.getAttribute('tabindex')).toBe('0');
    expect(screen.getByTestId('page-tab-a').getAttribute('tabindex')).toBe('-1');
  });

  it('puts its first tab in the tab order while no tab is selected', () => {
    // Frozen selects no tab until it has read its status: with every tab at
    // -1, Tab went past the bar and the keyboard could not reach it.
    render(<PageTabs tabs={keyTabs} activeTab="" onTabChange={vi.fn()} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('tabindex'))).toEqual([
      '0',
      '-1',
      '-1',
    ]);
  });

  it('moves from the first tab, which the keyboard holds while none is selected', () => {
    const onTabChange = vi.fn();
    render(<PageTabs tabs={keyTabs} activeTab="" onTabChange={onTabChange} />);
    const first = screen.getByTestId('page-tab-a');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(onTabChange).toHaveBeenLastCalledWith('b');
    expect(document.activeElement).toBe(screen.getByTestId('page-tab-b'));
  });

  it('moves from the tab that holds the keyboard, after the page selects another under it', () => {
    // Frozen selects no tab until it has read its status, and the keyboard
    // holds the first meanwhile. Once read, the page selects Load: the tab
    // stop passed to it, the focus stayed on Extract, and ArrowRight went
    // from Load, the selected tab, back to Extract, taking away the tab the
    // page had just chosen.
    const onTabChange = vi.fn();
    const { rerender } = render(<PageTabs tabs={keyTabs} activeTab="" onTabChange={onTabChange} />);
    const stops = () => screen.getAllByRole('tab').map((tab) => tab.getAttribute('tabindex'));
    expect(stops()).toEqual(['0', '-1', '-1']);
    const held = screen.getByTestId('page-tab-a');
    held.focus();

    rerender(<PageTabs tabs={keyTabs} activeTab="b" onTabChange={onTabChange} />);
    expect(stops()).toEqual(['-1', '0', '-1']);
    expect(document.activeElement).toBe(held);

    fireEvent.keyDown(held, { key: 'ArrowRight' });
    expect(onTabChange).toHaveBeenLastCalledWith('b');
    expect(document.activeElement).toBe(screen.getByTestId('page-tab-b'));

    fireEvent.keyDown(held, { key: 'ArrowLeft' });
    expect(onTabChange).toHaveBeenLastCalledWith('c');
    expect(document.activeElement).toBe(screen.getByTestId('page-tab-c'));
  });

  it('ignores keys outside the pattern', () => {
    const onTabChange = vi.fn();
    render(<PageTabs tabs={keyTabs} activeTab="a" onTabChange={onTabChange} />);
    fireEvent.keyDown(screen.getAllByRole('tab')[0], { key: 'x' });
    expect(onTabChange).not.toHaveBeenCalled();
  });
});
