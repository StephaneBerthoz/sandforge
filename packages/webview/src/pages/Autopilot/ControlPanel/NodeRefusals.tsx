import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotRefusal } from '@sandforge/shared';
import { translateError } from '@sandforge/shared';
import { ErrorExplanation } from '../../../components/ui/ErrorExplanation';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { useRunNoteText } from '../../../utils/useRunNotes';
import { RefusedByRule } from '../AutopilotWizard/ValidationRulesReview';

/**
 * What a refusal means and what to do about it, from the error catalogue: the
 * list said the code and the org's words, with no next step, where Forge
 * explained the same code in six languages.
 */
const RefusalHint: React.FC<{ refusal: AutopilotRefusal }> = ({ refusal }) => {
  const hint = useMemo(
    () => translateError(`${refusal.statusCode}: ${refusal.message}`),
    [refusal.statusCode, refusal.message],
  );
  return hint ? <ErrorExplanation hint={hint} /> : null;
};

/** Props for {@link NodeRefusals}. */
export interface NodeRefusalsProps {
  title: string;
  refusals: AutopilotRefusal[];
  testId: string;
  /** The object whose inserts were refused: under a validation rule's refusal, the rule Review listed. */
  objectApiName?: string;
}

/**
 * Why the target refused records: one line per status code and fields, with
 * how many records and the message as the target wrote it. The code comes
 * first because it is what names the problem in every language; the message
 * is in the language of the org's running user. Records held back for a
 * record type the running user cannot use take a line per record type, each
 * under the same code and field: the message tells them apart.
 */
export const NodeRefusals: React.FC<NodeRefusalsProps> = ({
  title,
  refusals,
  testId,
  objectApiName,
}) => {
  const { t } = useTranslation();
  const validationRules = useAutopilotStore((s) => s.validationRules);
  const noteText = useRunNoteText();
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <h5 className="text-xs text-text-secondary">{title}</h5>
      <ul className="flex flex-col gap-1.5">
        {refusals.map((refusal) => (
          <li
            key={`${refusal.statusCode}|${refusal.fields.join(',')}|${refusal.message}`}
            className="flex flex-col gap-0.5 text-xs"
          >
            <span className="flex flex-wrap items-baseline gap-x-1.5">
              <code className="font-mono font-semibold text-text-primary">
                {refusal.statusCode}
              </code>
              {refusal.fields.length > 0 && (
                <span className="text-text-primary">{refusal.fields.join(', ')}</span>
              )}
              <span className="text-text-secondary">
                {t('common.recordCount', { count: refusal.count })}
              </span>
            </span>
            <span className="wrap-break-word text-text-secondary">{noteText(refusal.message)}</span>
            {objectApiName !== undefined && (
              <RefusedByRule
                rules={validationRules}
                objectApiName={objectApiName}
                refusal={refusal}
              />
            )}
            <RefusalHint refusal={refusal} />
          </li>
        ))}
      </ul>
    </div>
  );
};
