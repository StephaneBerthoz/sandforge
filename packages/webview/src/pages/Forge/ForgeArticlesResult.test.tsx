import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { articlesReportLines, ForgeArticlesResult } from './ForgeArticlesResult';

const KNOWLEDGE = { objectApiName: 'Knowledge__kav', published: 1200, asInSource: 1 };

describe('<ForgeArticlesResult>', () => {
  it('says the articles published, and those left drafts as the source holds them', () => {
    render(<ForgeArticlesResult entries={[KNOWLEDGE]} simulation={false} />);

    expect(screen.getByTestId('forge-results-articles').textContent).toBe(
      'Knowledge articlesKnowledge__kav 1,200 articles published, as the source org holds them. ' +
        '1 left a draft: the source org holds it as a draft or archived.',
    );
  });

  it('says of a simulation what a run would publish, and what the source would not tell', () => {
    render(
      <ForgeArticlesResult
        entries={[{ ...KNOWLEDGE, asInSource: 3, untold: { count: 2, reason: 'busy' } }]}
        simulation
      />,
    );

    const said = screen.getByTestId('forge-results-articles-Knowledge__kav').textContent;
    expect(said).toContain('1,200 articles the source org holds published: the run would publish');
    // Nothing was written: no draft was left there.
    expect(said).toContain('3 would stay drafts: the source org holds them as drafts or archived.');
    expect(said).toContain(
      'The source org did not say whether 2 articles are published (busy): the run asks again.',
    );
  });

  it('says nothing of a run that wrote none, or recorded before it was kept', () => {
    const { container, rerender } = render(
      <ForgeArticlesResult entries={undefined} simulation={false} />,
    );
    expect(container.childElementCount).toBe(0);
    rerender(<ForgeArticlesResult entries={[]} simulation={false} />);
    expect(container.childElementCount).toBe(0);
    expect(articlesReportLines(undefined, false)).toEqual([]);
  });

  it('goes in the report the page copies, a row per object', () => {
    expect(articlesReportLines([KNOWLEDGE], false)).toEqual([
      '',
      '## Knowledge Articles',
      '',
      '| Object | Published | Drafts, as in the source | Not said by the source |',
      '|--------|-----------|--------------------------|------------------------|',
      '| Knowledge__kav | 1200 | 1 | 0 |',
    ]);
    expect(articlesReportLines([KNOWLEDGE], true)[3]).toContain('| To publish |');
  });
});
