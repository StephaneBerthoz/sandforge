import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeGraph } from '@sandforge/shared';
import { orgClassificationLabel, orgClassifiedFieldsOf, personObjectsOf } from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { formatNumber } from '../../utils/formatters';
import { useSayRefusal } from '../../hooks/useRefusalText';
import { PersonObjectsLine } from '../shared/PersonObjectsLine';

/** What is said of the classified fields the run copies as they are, by why it does. */
const COPIED_TEXTS = [
  {
    kind: 'checkbox',
    text: 'forgeRun.review.classification.copiedCheckbox',
    testId: 'anonymization-classification-copied-checkbox',
  },
  {
    kind: 'time',
    text: 'forgeRun.review.classification.copied',
    testId: 'anonymization-classification-copied',
  },
] as const;

/**
 * The objects whose classification the org refused to read, grouped by what
 * it answered: one line for each answer.
 */
function refusalsOf(
  read: NonNullable<ForgeGraph['classification']>,
): Array<{ objects: string[]; message: string }> {
  const byMessage = new Map<string, string[]>();
  for (const refused of read.refused) {
    byMessage.set(refused.message, [
      ...(byMessage.get(refused.message) ?? []),
      refused.objectApiName,
    ]);
  }
  return [...byMessage].map(([message, objects]) => ({ objects, message }));
}

/**
 * What the read of the source org's classification put on the graph of a run:
 * the fields it classifies as personal in Setup, each said "classified by the
 * org" with its groups and level, the read's requests, what the run copies as
 * it is, and what the org refused to say: a field an admin put in GDPR is
 * anonymized as the fields discovery found are, whatever its name.
 *
 * On Review, on the execution screen of a run Clone directly started, which
 * had no Review to say it on, and on the results, with `leftAlone`: what was
 * not anonymized, or could not be told. Nothing for a graph it was not read
 * for.
 */
export const OrgClassificationNotes: React.FC<{
  graph: ForgeGraph | null;
  /** Only the fields copied as they are or not read, and the objects refused. */
  leftAlone?: boolean;
}> = ({ graph, leftAlone = false }) => {
  const { t } = useTranslation();
  const leftOut = useForgeStore((s) => s.config?.fieldExclusions);
  const read = graph?.classification;
  const refusalSaid = useSayRefusal((read?.refused.length ?? 0) > 0);
  if (!graph || !read) return null;
  const classified = orgClassifiedFieldsOf(graph);
  // What the person chose is named apart, with what no classification names (`OptOutsLeft`).
  const copied = (read.copied ?? []).filter(
    (c) => c.kind !== 'optOut' && !leftOut?.[c.objectApiName]?.includes(c.fieldApiName),
  );
  // Refused for every object, the read says nothing of what the org classifies.
  const answered = read.refused.length < graph.nodes.filter((node) => node.included).length;
  const nothingLeft =
    copied.length === 0 && (read.hidden ?? []).length === 0 && read.refused.length === 0;
  if (leftAlone && nothingLeft) return null;
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="anonymization-classification">
      {!leftAlone && (answered || classified.length > 0) && (
        <p className="text-text-secondary">
          {classified.length > 0
            ? t('forgeRun.review.classification.found', {
                count: classified.length,
                formatted: formatNumber(classified.length),
              })
            : t('forgeRun.review.classification.none')}{' '}
          {t('forgeRun.review.classification.requests', {
            count: read.requests,
            formatted: formatNumber(read.requests),
          })}
        </p>
      )}
      {!leftAlone && classified.length > 0 && (
        <ul className="flex flex-col gap-0.5" data-testid="anonymization-classified">
          {classified.map((field) => (
            <li
              key={`${field.objectApiName}.${field.fieldApiName}`}
              className="text-text-primary"
              data-testid={`anonymization-classified-${field.objectApiName}.${field.fieldApiName}`}
            >
              <span className="font-mono">
                {field.objectApiName}.{field.fieldApiName}
              </span>{' '}
              <span className="text-text-secondary">
                {t('forgeRun.review.classification.field', {
                  classes: orgClassificationLabel(field.classification),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {read.hidden && read.hidden.length > 0 && (
        <p className="text-status-warning" data-testid="anonymization-classification-hidden">
          {t('forgeRun.review.classification.hidden', {
            fields: read.hidden
              .map(
                (h) =>
                  `${h.objectApiName}.${h.fieldApiName} (${orgClassificationLabel(h.classification)})`,
              )
              .join(', '),
          })}
        </p>
      )}
      {COPIED_TEXTS.map(({ kind, text, testId }) => {
        const fields = copied.filter((c) => c.kind === kind);
        return fields.length > 0 ? (
          <p key={kind} className="text-status-warning" data-testid={testId}>
            {t(text, {
              fields: fields
                .map(
                  (c) =>
                    `${c.objectApiName}.${c.fieldApiName} (${orgClassificationLabel(c.classification)})`,
                )
                .join(', '),
            })}
          </p>
        ) : null;
      })}
      {refusalsOf(read).map((refusal) => (
        <p
          key={refusal.message}
          className="text-status-warning"
          data-testid="anonymization-classification-refused"
        >
          {t('forgeRun.review.classification.refused', {
            objects: refusal.objects.join(', '),
            message: refusalSaid(refusal.message),
          })}
        </p>
      ))}
    </div>
  );
};

/**
 * The checkboxes that say what a person chose, an opt-out, a refusal or a
 * consent, which a run that anonymizes copies as the source holds them in
 * either mode: those discovery names by name or label, and those the org
 * classifies, each with its groups and level. Named wherever the run says
 * what it copies as it is: left with nothing said, a copy read as unticked
 * throughout. Nothing for a run that copies none.
 */
export const OptOutsLeft: React.FC<{ graph: ForgeGraph | null }> = ({ graph }) => {
  const { t } = useTranslation();
  const leftOut = useForgeStore((s) => s.config?.fieldExclusions);
  const classified = new Map(
    (graph?.classification?.copied ?? [])
      .filter((c) => c.kind === 'optOut')
      .map((c) => [`${c.objectApiName}.${c.fieldApiName}`, c]),
  );
  const fields = (graph?.nodes ?? [])
    .filter((node) => node.included)
    .flatMap(({ objectApiName, optOuts = [] }) => {
      const named = [
        ...optOuts,
        ...[...classified.values()]
          .filter((c) => c.objectApiName === objectApiName)
          .map((c) => c.fieldApiName),
      ];
      return [...new Set(named)]
        .filter((name) => !leftOut?.[objectApiName]?.includes(name))
        .map((name) => {
          const org = classified.get(`${objectApiName}.${name}`);
          const label = org ? ` (${orgClassificationLabel(org.classification)})` : '';
          return `${objectApiName}.${name}${label}`;
        });
    });
  if (fields.length === 0) return null;
  return (
    <p
      className="text-xs text-status-warning"
      data-testid="anonymization-classification-copied-opt-out"
    >
      {t('forgeRun.review.classification.copiedOptOut', { fields: fields.join(', ') })}
    </p>
  );
};

/**
 * The objects whose `Name` a run that anonymizes everything replaces as a
 * person's, since their own fields say that their records are people: named
 * beside what it copies as it is. Nothing for a run that takes none so.
 */
export const PersonObjectsTaken: React.FC<{ graph: ForgeGraph | null }> = ({ graph }) => {
  const leftOut = useForgeStore((s) => s.config?.fieldExclusions);
  return (
    <PersonObjectsLine
      objects={personObjectsOf(graph?.nodes ?? [], leftOut)}
      testId="anonymization-person-objects"
    />
  );
};
