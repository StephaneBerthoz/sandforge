import type React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SplitView } from './SplitView';

describe('SplitView', () => {
  it('should render left and right content', () => {
    render(<SplitView left={<div>Left content</div>} right={<div>Right content</div>} />);
    expect(screen.getByText('Left content')).toBeDefined();
    expect(screen.getByText('Right content')).toBeDefined();
  });

  it('should apply custom className', () => {
    render(
      <SplitView left={<div>Left</div>} right={<div>Right</div>} className="my-custom-class" />,
    );
    const root = screen.getByTestId('splitview');
    expect(root.className).toContain('my-custom-class');
  });

  it('should default to 60/40 ratio (left has basis-3/5)', () => {
    render(<SplitView left={<div>Left</div>} right={<div>Right</div>} />);
    const leftPanel = screen.getByTestId('splitview-left');
    expect(leftPanel.className).toContain('basis-3/5');
  });

  it('should apply 50/50 ratio classes', () => {
    render(<SplitView left={<div>Left</div>} right={<div>Right</div>} ratio="50/50" />);
    const leftPanel = screen.getByTestId('splitview-left');
    const rightPanel = screen.getByTestId('splitview-right');
    expect(leftPanel.className).toContain('basis-1/2');
    expect(rightPanel.className).toContain('basis-1/2');
  });

  it('should apply 70/30 ratio classes', () => {
    render(<SplitView left={<div>Left</div>} right={<div>Right</div>} ratio="70/30" />);
    const leftPanel = screen.getByTestId('splitview-left');
    const rightPanel = screen.getByTestId('splitview-right');
    expect(leftPanel.className).toContain('basis-7/12');
    expect(rightPanel.className).toContain('basis-5/12');
  });

  it('should call onToggleRight when toggle button is clicked', () => {
    const onToggleRight = vi.fn();
    render(
      <SplitView left={<div>Left</div>} right={<div>Right</div>} onToggleRight={onToggleRight} />,
    );
    fireEvent.click(screen.getByTestId('splitview-toggle'));
    expect(onToggleRight).toHaveBeenCalledOnce();
  });

  it('should show PanelRightClose icon when expanded', () => {
    render(<SplitView left={<div>Left</div>} right={<div>Right</div>} rightCollapsed={false} />);
    const toggle = screen.getByTestId('splitview-toggle');
    expect(toggle.getAttribute('aria-label')).toBe('Collapse right panel');
  });

  it('should show PanelRightOpen icon when collapsed', () => {
    render(<SplitView left={<div>Left</div>} right={<div>Right</div>} rightCollapsed />);
    const toggle = screen.getByTestId('splitview-toggle');
    expect(toggle.getAttribute('aria-label')).toBe('Expand right panel');
  });

  it('names its toggle in the interface language', async () => {
    // The name was English whatever the language: a French screen reader
    // announced "Collapse right panel".
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      render(<SplitView left={<div>Left</div>} right={<div>Right</div>} rightCollapsed={false} />);
      expect(screen.getByTestId('splitview-toggle').getAttribute('aria-label')).toBe(
        'Replier le panneau de droite',
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('should hide right panel when rightCollapsed is true', () => {
    render(<SplitView left={<div>Left</div>} right={<div>Right</div>} rightCollapsed />);
    expect(screen.getByTestId('splitview-right').hidden).toBe(true);
  });

  it('folds and unfolds the right panel by itself on a page that does not hold it, what was typed there kept', () => {
    // No page held it, and the button did nothing on any of them.
    render(<SplitView left={<div>Left</div>} right={<input aria-label="Merged value" />} />);
    const toggle = screen.getByTestId('splitview-toggle');
    fireEvent.change(screen.getByLabelText('Merged value'), { target: { value: 'Lyon' } });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Expand right panel');

    fireEvent.click(toggle);
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Lyon');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('unfolds the right panel once another item is chosen on the left, and for no other reason', () => {
    // Folded, the panel stayed so: the row clicked seemed to do nothing.
    const view = (selected: string | null): React.ReactElement => (
      <SplitView left={<div>Left</div>} right={<div>{selected}</div>} selected={selected} />
    );
    const { rerender } = render(view(null));
    const right = screen.getByTestId('splitview-right');
    const toggle = screen.getByTestId('splitview-toggle');

    fireEvent.click(toggle);
    expect(right.hidden).toBe(true);
    rerender(view('Account'));
    expect(right.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    // Folded over an item, it stays so while that item is drawn again, or left.
    fireEvent.click(toggle);
    rerender(view('Account'));
    expect(right.hidden).toBe(true);
    rerender(view(null));
    expect(right.hidden).toBe(true);
    rerender(view('Contact'));
    expect(right.hidden).toBe(false);
  });

  it('leaves the fold to a page that holds it', () => {
    const onToggleRight = vi.fn();
    render(
      <SplitView
        left={<div>Left</div>}
        right={<div>Right</div>}
        rightCollapsed={false}
        onToggleRight={onToggleRight}
      />,
    );
    fireEvent.click(screen.getByTestId('splitview-toggle'));
    expect(onToggleRight).toHaveBeenCalledOnce();
    expect(screen.getByTestId('splitview-right').hidden).toBe(false);
  });
});
