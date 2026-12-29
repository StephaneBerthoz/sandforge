import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeArticles } from '@sandforge/shared';

/** Props for {@link ForgeArticlesResult}. */
export interface ForgeArticlesResultProps {
  /** What became of the Knowledge articles the run wrote, per object; nothing is said without it. */
  entries: readonly ForgeArticles[] | undefined;
  /** Whether the run was a simulation, which published none: what a run would publish is said then. */
  simulation: boolean;
}

/**
 * The Knowledge articles of a clone, per object: the platform creates each as
 * a draft, and the clone publishes those the source holds published once
 * everything is written. Those the target did not publish are among the
 * errors, as records left drafts.
 */
export const ForgeArticlesResult: React.FC<ForgeArticlesResultProps> = ({
  entries,
  simulation,
}) => {
  const { t } = useTranslation();
  if (!entries || entries.length === 0) return null;
  return (
    <div
      className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
      role="status"
      data-testid="forge-results-articles"
    >
      <p className="font-medium text-text-primary">{t('runResults.articles.title')}</p>
      <ul className="mt-1 space-y-0.5">
        {entries.map(({ objectApiName, published, asInSource, untold }) => (
          <li key={objectApiName} data-testid={`forge-results-articles-${objectApiName}`}>
            <span className="font-mono text-text-primary">{objectApiName}</span>{' '}
            {[
              ...(published > 0
                ? [
                    t(
                      simulation
                        ? 'runResults.articles.toPublish'
                        : 'runResults.articles.published',
                      {
                        count: published,
                      },
                    ),
                  ]
                : []),
              ...(asInSource > 0
                ? [
                    t(
                      simulation
                        ? 'runResults.articles.wouldStay'
                        : 'runResults.articles.asInSource',
                      { count: asInSource },
                    ),
                  ]
                : []),
              ...(untold
                ? [
                    t('runResults.articles.untold', {
                      count: untold.count,
                      reason: untold.reason,
                    }),
                  ]
                : []),
            ].join(' ')}
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The same, as a section of the report the page copies: nothing of a run that wrote no article. */
export function articlesReportLines(
  entries: readonly ForgeArticles[] | undefined,
  simulation: boolean,
): string[] {
  if (!entries || entries.length === 0) return [];
  return [
    '',
    '## Knowledge Articles',
    '',
    `| Object | ${simulation ? 'To publish' : 'Published'} | Drafts, as in the source | Not said by the source |`,
    '|--------|-----------|--------------------------|------------------------|',
    ...entries.map(
      ({ objectApiName, published, asInSource, untold }) =>
        `| ${[objectApiName, published, asInSource, untold?.count ?? 0].map(String).join(' | ')} |`,
    ),
  ];
}
