import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Edge } from '@xyflow/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { useGraphWords } from './graphWords';

const EDGES: Edge[] = [
  { id: 'e-1', source: 'object:Account', target: 'Contact' },
  { id: 'e-2', source: 'Contact', target: 'Case', label: '4 records' },
];

afterEach(async () => {
  cleanup();
  await act(() => i18n.changeLanguage('en'));
});

describe('useGraphWords', () => {
  it('names each edge by what the graph draws at its ends', () => {
    const { result } = renderHook(() => useGraphWords());
    const named = result.current.namedEdges(EDGES, (id) => id.replace('object:', ''));
    expect(named.map((edge) => edge.ariaLabel)).toEqual([
      'From Account to Contact',
      'From Contact to Case',
    ]);
    expect(named[1]).toMatchObject(EDGES[1]);
    expect(result.current.namedEdges(EDGES)[0].ariaLabel).toBe('From object:Account to Contact');
  });

  it('says it all in the language of the page, and of no key the graph does not take', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(() => i18n.changeLanguage('fr'));
    const { result, rerender } = renderHook(({ keys }) => useGraphWords(keys), {
      initialProps: { keys: undefined as string | undefined },
    });
    expect(result.current.namedEdges(EDGES)[1].ariaLabel).toBe('De Contact vers Case');
    expect(result.current.ariaLabelConfig).toEqual({
      'node.a11yDescription.default': '',
      'node.a11yDescription.keyboardDisabled': '',
      'edge.a11yDescription.default': '',
      'controls.ariaLabel': 'Commandes du graphe',
      'controls.zoomIn.ariaLabel': 'Zoom avant',
      'controls.zoomOut.ariaLabel': 'Zoom arrière',
      'controls.fitView.ariaLabel': 'Ajuster à la vue',
      'controls.interactive.ariaLabel': "Activer ou désactiver l'interaction",
      'minimap.ariaLabel': 'Minimap',
      'handle.ariaLabel': 'Point de connexion',
    });
    rerender({ keys: 'Entrée ouvre le détail.' });
    expect(result.current.ariaLabelConfig['node.a11yDescription.default']).toBe(
      'Entrée ouvre le détail.',
    );
  });
});
