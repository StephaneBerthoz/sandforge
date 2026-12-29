import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { buildSyntheticForgeGraph } from '@sandforge/shared';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { LeftOutByYou } from './LeftOutByYou';

describe('LeftOutByYou', () => {
  beforeEach(() => {
    const store = useForgeStore.getState();
    store.reset();
    store.setConfig({
      inputMode: 'record',
      recordId: '500AB00000AAAAAAAA',
      depth: 'direct',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
    });
    store.setGraph(buildSyntheticForgeGraph(['Case', 'Contact', 'Task']));
  });

  it('names the objects left out, and says nothing while none is', () => {
    const { container, rerender } = render(<LeftOutByYou />);
    expect(container.textContent).toBe('');

    useForgeStore.getState().toggleNodeIncluded('Contact');
    rerender(<LeftOutByYou />);
    expect(screen.getByTestId('forge-left-out-by-you').textContent).toBe('Left out by you Contact');
  });

  it('puts one back in the run from Review', () => {
    useForgeStore.getState().setNodesIncluded(['Contact', 'Task'], false);
    render(<LeftOutByYou undo />);
    const undo = screen.getByTestId('forge-left-out-undo-Contact');
    expect(undo.getAttribute('aria-label')).toBe('Undo the decision: Contact: left out of the run');

    fireEvent.click(undo);

    expect(screen.queryByTestId('forge-left-out-undo-Contact')).toBeNull();
    expect(screen.getByTestId('forge-left-out-undo-Task')).toBeDefined();
    const { config, graph } = useForgeStore.getState();
    expect(config?.excludedObjects).toEqual(['Task']);
    expect(graph?.nodes.find((n) => n.objectApiName === 'Contact')?.included).toBe(true);
  });
});
