import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

/** Lookups of the clone's records under one sentence, how many records each, by object. */
export const LookupsByObject: FC<{
  title: string;
  objects: ReadonlyArray<{
    objectApiName: string;
    lookups: ReadonlyArray<{ field: string; records: number }>;
  }>;
  testId: string;
}> = ({ title, objects, testId }) => {
  const { t } = useTranslation();
  return (
    <div
      className="rounded-sm border border-(--sf-border) px-3 py-2 text-xs text-(--sf-text-secondary)"
      role="status"
      data-testid={testId}
    >
      <p>{title}</p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {objects.map(({ objectApiName, lookups }) => (
          <li key={objectApiName}>
            <span className="font-mono text-(--sf-text-primary)">{objectApiName}</span>
            {` — ${lookups
              .map(({ field, records }) =>
                t('seed.clone.results.lookupNotCarried', { field, count: records }),
              )
              .join(', ')}`}
          </li>
        ))}
      </ul>
    </div>
  );
};
