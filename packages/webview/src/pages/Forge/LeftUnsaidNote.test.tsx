import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { LeftUnsaidNote } from './LeftUnsaidNote';

const node = (objectApiName: string, over: Partial<ForgeGraphNode>): ForgeGraphNode =>
  ({
    objectApiName,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    ...over,
  }) as ForgeGraphNode;

function show(nodes: ForgeGraphNode[], anonymizePII = true): void {
  useForgeStore.setState({
    config: { anonymizePII, anonymizationMode: 'everything' } as ForgeConfig,
    graph: { nodes, edges: [] } as unknown as ForgeGraph,
    leftUnsaid: { Account: ['Name', 'Site'], Lead: ['Company'] },
  });
}

describe('LeftUnsaidNote', () => {
  beforeEach(() => useForgeStore.getState().reset());

  it('names the fields the last run left without saying who left them, and what to do of one', () => {
    show([node('Account', { piiFields: ['Name', 'Site'], anonymizeFields: ['Name', 'Site'] })]);
    render(<LeftUnsaidNote />);

    expect(screen.getByTestId('forge-left-unsaid').textContent).toBe(
      'The last run copied these personal fields as the source holds them, and does not say ' +
        'whether someone had unticked them. This run anonymizes them: untick, on its object, one ' +
        'to copy as it is. Account.Name, Account.Site',
    );
  });

  it('lists them by object, folded, of a run that left many', () => {
    const fields = Array.from({ length: 12 }, (_, at) => `Phone_${at}__c`);
    show([node('Account', { piiFields: fields, anonymizeFields: fields }), node('Lead', {})]);
    useForgeStore.setState({ leftUnsaid: { Account: fields, Lead: ['Company'] } });
    render(<LeftUnsaidNote />);

    const items = screen.getByTestId('forge-left-unsaid-list').querySelectorAll('li');
    expect([...items].map((item) => item.textContent)).toEqual([
      `Account: ${fields.join(', ')}`,
      'Lead: Company',
    ]);
    expect(screen.getByText('The fields, by object')).toBeTruthy();
  });

  it('lets go of a field unticked since, and of an object left out', () => {
    show([
      node('Account', { piiFields: ['Name', 'Site'], anonymizeFields: ['Name'] }),
      node('Lead', { included: false }),
    ]);
    render(<LeftUnsaidNote />);

    expect(screen.getByTestId('forge-left-unsaid').textContent).toMatch(/ Account\.Name$/);
  });

  it('says nothing of a run that anonymizes nothing, nor of one whose last run said who left what', () => {
    show([node('Account', {})], false);
    const { container, rerender } = render(<LeftUnsaidNote />);
    expect(container.textContent).toBe('');

    show([node('Account', {})]);
    useForgeStore.setState({ leftUnsaid: {} });
    rerender(<LeftUnsaidNote />);
    expect(container.textContent).toBe('');
  });
});
