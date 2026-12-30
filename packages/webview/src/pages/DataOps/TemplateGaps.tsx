import React, { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { COMPLIANCE_MAX_OBJECTS, orgClassificationLabel } from '@sandforge/shared';
import type { ListedAnonymizationTemplate, MaskingTemplateGaps } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { formatNumber } from '../../utils/formatters';
import { objectReasonWords } from './dataOpsRefusal';
import type { TemplateDraft } from './TemplateFromOrg';

/** TemplateGaps props. */
export interface TemplateGapsProps {
  /** The org the read looks in. */
  orgId: string;
  /** The template on screen. */
  template: ListedAnonymizationTemplate;
  /**
   * Raised by Preview: each new value reads what the template leaves, as
   * the button does. Zero reads nothing.
   */
  readWith?: number;
  /** Opens the editor on a copy of the template with a rule for each field it leaves. */
  onCopy: (draft: TemplateDraft) => void;
}

/** The fields one object leaves, said in a line: their names, those with no rule marked. */
function leftWords(
  object: Extract<MaskingTemplateGaps['objects'][number], { status: 'scanned' }>,
  noRule: string,
): string {
  return object.uncovered
    .map((field) =>
      field.suggestedRule ? field.fieldApiName : `${field.fieldApiName} (${noRule})`,
    )
    .join(', ');
}

/**
 * What the template on screen leaves in clear in the org: of the objects it
 * masks, the personal fields no rule of it masks, found by the personal data
 * inventory — their names and types, and the last records of each. A read,
 * asked here or with Preview, never with Apply: Apply masks what the rules
 * name, and this says what they do not. Add them to a copy of this template
 * opens the editor on the template's rules and one more for each field it
 * leaves that a run can write.
 */
export const TemplateGaps: React.FC<TemplateGapsProps> = ({
  orgId,
  template,
  readWith = 0,
  onCopy,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const gaps = useBridgeMutation<MaskingTemplateGaps>('dataops:anonymize:gaps', {
    responseType: 'dataops:anonymize:gaps:response',
    errorType: 'dataops:error',
    // A describe and a sample read per object the template masks.
    timeoutMs: 300_000,
  });
  const { mutate } = gaps;
  const read = (): void => mutate({ orgId, templateId: template.id });

  // Preview reads it too: once per click.
  const readFor = useRef(0);
  useEffect(() => {
    if (readWith === 0 || readFor.current === readWith) return;
    readFor.current = readWith;
    mutate({ orgId, templateId: template.id });
  }, [readWith, mutate, orgId, template.id]);

  // An answer for another template, or another org, is not this one's.
  const answer =
    gaps.data && gaps.data.templateId === template.id && gaps.data.orgId === orgId
      ? gaps.data
      : null;
  /** `Object.Field` of each classified field hidden from the user, which a copy gets no rule for. */
  const hidden = (answer?.objects ?? []).flatMap((o) =>
    o.status === 'scanned'
      ? (o.hiddenClassified ?? []).map((f) => `${o.objectApiName}.${f.fieldApiName}`)
      : [],
  );
  const scanned = answer?.objects.filter(
    (o): o is Extract<typeof o, { status: 'scanned' }> => o.status === 'scanned',
  );
  // A refused read of the org's classification is said, never covered by an
  // "every field has a rule" the detector alone gave.
  const leaves = answer
    ? answer.notRead.length > 0 ||
      answer.objects.some(
        (o) =>
          o.status === 'failed' ||
          o.uncovered.length > 0 ||
          o.classificationError !== undefined ||
          (o.hiddenClassified?.length ?? 0) > 0,
      )
    : false;

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1"
      data-testid="template-gaps"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="text-xs font-semibold text-text-primary">
          {t('dataops.templateLibrary.gaps.title')}
        </h4>
        <Button
          variant="secondary"
          size="sm"
          onClick={read}
          loading={gaps.loading}
          data-testid="template-gaps-btn"
        >
          {t('dataops.templateLibrary.gaps.read')}
        </Button>
      </div>
      {gaps.error && (
        <ErrorBanner message={gaps.error} code={gaps.errorCode} data-testid="template-gaps-error" />
      )}
      {answer && (
        <div
          className="flex flex-col gap-1 text-xs text-text-primary"
          data-testid="template-gaps-result"
        >
          <p className="text-text-secondary">
            {t('dataops.templateLibrary.gaps.method', {
              sample: formatNumber(answer.sampleSize),
              requests: formatNumber(answer.requests),
            })}
          </p>
          {!leaves && (
            <p data-testid="template-gaps-none">
              {t('dataops.templateLibrary.gaps.none', {
                objects: (scanned ?? []).map((o) => o.objectApiName).join(', '),
              })}
            </p>
          )}
          {leaves && (
            <ul className="flex flex-col gap-0.5">
              {answer.objects.map((object) => (
                <li
                  key={object.objectApiName}
                  data-testid={`template-gaps-${object.objectApiName}`}
                >
                  {object.status === 'failed'
                    ? t('dataops.templateLibrary.gaps.failed', {
                        object: object.objectApiName,
                        message: objectReasonWords(object.message, t),
                      })
                    : object.uncovered.length === 0
                      ? t('dataops.templateLibrary.gaps.objectCovered', {
                          object: object.objectApiName,
                        })
                      : t('dataops.templateLibrary.gaps.objectLeaves', {
                          object: object.objectApiName,
                          fields: leftWords(object, t('dataops.templateLibrary.gaps.noRule')),
                        })}
                </li>
              ))}
              {/* Classified by the org, hidden from the connected user: never
                  read, given no rule, which could not mask them. */}
              {answer.objects.map((object) =>
                object.status === 'scanned' && (object.hiddenClassified?.length ?? 0) > 0 ? (
                  <li
                    key={`${object.objectApiName}-hidden`}
                    data-testid={`template-gaps-hidden-${object.objectApiName}`}
                  >
                    {t('dataops.templateLibrary.gaps.hidden', {
                      object: object.objectApiName,
                      fields: (object.hiddenClassified ?? [])
                        .map(
                          (f) =>
                            `${f.fieldApiName} (${orgClassificationLabel(f.orgClassification)})`,
                        )
                        .join(', '),
                    })}
                  </li>
                ) : null,
              )}
              {answer.objects.map((object) =>
                object.status === 'scanned' && object.classificationError !== undefined ? (
                  <li
                    key={`${object.objectApiName}-classification`}
                    data-testid={`template-gaps-classification-${object.objectApiName}`}
                  >
                    {t('dataops.inventory.classificationRefused', {
                      objects: object.objectApiName,
                      message: objectReasonWords(object.classificationError, t),
                    })}
                  </li>
                ) : null,
              )}
              {answer.notRead.length > 0 && (
                <li data-testid="template-gaps-not-read">
                  {t('dataops.templateLibrary.gaps.notRead', {
                    max: COMPLIANCE_MAX_OBJECTS,
                    objects: answer.notRead.join(', '),
                  })}
                </li>
              )}
            </ul>
          )}
          {answer.proposed.length > 0 && (
            <div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  onCopy({
                    from: 'copy',
                    templateName: template.name,
                    rules: [
                      ...template.rules.map((rule) => ({
                        fieldPattern: rule.fieldPattern,
                        ruleType: rule.ruleType as TemplateDraft['rules'][number]['ruleType'],
                        ...(rule.config ? { config: rule.config } : {}),
                      })),
                      ...answer.proposed,
                    ],
                    objects: (scanned ?? []).map((o) => o.objectApiName),
                    unruled: (scanned ?? []).flatMap((o) =>
                      o.uncovered
                        .filter((f) => f.suggestedRule === undefined)
                        .map((f) => `${o.objectApiName}.${f.fieldApiName}`),
                    ),
                    unread: [
                      ...answer.objects.flatMap((o) =>
                        o.status === 'failed' ? [o.objectApiName] : [],
                      ),
                      ...answer.notRead,
                    ],
                    ...(hidden.length > 0 ? { hidden } : {}),
                  })
                }
                data-testid="template-gaps-copy"
              >
                {t('dataops.templateLibrary.gaps.copy')}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
