import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { COMPLIANCE_MAX_OBJECTS, neverMasked, rulesFromInventory } from '@sandforge/shared';
import type { MaskingTemplateFileRule, PiiInventoryResult } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { ListNotWhole, classificationRefusals, type ClassificationRefusal } from './ListNotWhole';
import { ObjectPicker } from './ObjectPicker';

/**
 * Rules the template editor opens on, drawn from the org: one per personal
 * field an inventory found, or a template's rules with one more per field it
 * leaves. Nothing of it is saved before the editor's Save.
 */
export interface TemplateDraft {
  /** What the rules came from: an inventory of the objects, or a copy of a template. */
  from: 'inventory' | 'copy';
  rules: MaskingTemplateFileRule[];
  /** The objects the inventory read. */
  objects: string[];
  /** `Object.Field` of each field found that no method a run writes fits. */
  unruled: string[];
  /** The objects the inventory could not read. */
  unread: string[];
  /**
   * `Object.Field` of each field the org classifies as personal that the
   * connected user cannot see: given no rule, which could not mask it.
   */
  hidden?: string[];
  /**
   * The objects the org did not say the classification of, by its answer: a
   * field it alone classifies as personal has no rule here.
   */
  notWhole?: ClassificationRefusal[];
  /** Of a copy, the template it copies. */
  templateName?: string;
}

/** Whether a template may hold no rule on an object: a run would be refused for it. */
const isNeverMasked = (apiName: string): boolean => neverMasked(apiName) !== undefined;

/** The draft an inventory gives: a rule per field it found, and what it gives none. */
export function draftFromInventory(result: PiiInventoryResult): TemplateDraft {
  const { rules, unruled, unread } = rulesFromInventory(result);
  const hidden = result.objects.flatMap((o) =>
    o.status === 'scanned'
      ? (o.hiddenClassified ?? []).map((f) => `${o.objectApiName}.${f.fieldApiName}`)
      : [],
  );
  const notWhole = classificationRefusals(result.objects);
  return {
    from: 'inventory',
    rules,
    objects: result.objects.flatMap((o) => (o.status === 'scanned' ? [o.objectApiName] : [])),
    unruled,
    unread,
    ...(hidden.length > 0 ? { hidden } : {}),
    ...(notWhole.length > 0 ? { notWhole } : {}),
  };
}

/**
 * What the editor says above a drafted template: where its rules come from,
 * that each method is a proposal to read, and the fields given no rule.
 */
export const DraftNotes: React.FC<{ draft: TemplateDraft }> = ({ draft }) => {
  const { t } = useTranslation();
  return (
    <span className="flex flex-col gap-1" data-testid="template-draft-notes">
      <ListNotWhole refusals={draft.notWhole ?? []} testId="template-draft-not-whole" />
      <span>
        {draft.from === 'copy'
          ? t('dataops.templateLibrary.draft.copyIntro', {
              name: draft.templateName ?? '',
              rules: draft.rules.length,
            })
          : t('dataops.templateLibrary.draft.inventoryIntro', {
              objects: draft.objects.join(', '),
            })}
      </span>
      {draft.unruled.length > 0 && (
        <span data-testid="template-draft-unruled">
          {t('dataops.templateLibrary.draft.unruled', { fields: draft.unruled.join(', ') })}
        </span>
      )}
      {draft.hidden && draft.hidden.length > 0 && (
        <span data-testid="template-draft-hidden">
          {t('dataops.templateLibrary.draft.hidden', { fields: draft.hidden.join(', ') })}
        </span>
      )}
      {draft.unread.length > 0 && (
        <span data-testid="template-draft-unread">
          {t('dataops.templateLibrary.draft.unread', { objects: draft.unread.join(', ') })}
        </span>
      )}
    </span>
  );
};

/** TemplateFromOrg props. */
export interface TemplateFromOrgProps {
  /** The org the inventory reads. */
  orgId: string;
  /** Hands over the draft the inventory gives, to open the editor on. */
  onDraft: (draft: TemplateDraft) => void;
  onCancel: () => void;
}

/**
 * From this org…: pick objects, the personal data inventory reads them —
 * their fields, and the last records of each — and the template editor opens
 * with a rule for each personal field it found, the method proposed for its
 * kind. A read only: nothing is written to the org, and nothing is saved
 * before the editor's Save.
 */
export const TemplateFromOrg: React.FC<TemplateFromOrgProps> = ({ orgId, onDraft, onCancel }) => {
  const { t } = useTranslation();
  const headingId = useId();
  const [selected, setSelected] = useState<string[]>([]);
  const inventory = useBridgeMutation<PiiInventoryResult>('dataops:pii-inventory', {
    responseType: 'dataops:pii-inventory:response',
    errorType: 'dataops:error',
    // A describe and a sample read per object, one object after the other.
    timeoutMs: 300_000,
  });

  // Each answer is handed over once: an inventory that found nothing stays
  // here, and says so.
  const handed = useRef<PiiInventoryResult | null>(null);
  const result = inventory.data;
  const draft = result ? draftFromInventory(result) : null;
  useEffect(() => {
    if (!result || handed.current === result) return;
    handed.current = result;
    const found = draftFromInventory(result);
    if (found.rules.length > 0) onDraft(found);
  }, [result, onDraft]);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-3"
      data-testid="template-from-org"
    >
      <h3 id={headingId} className="text-sm font-semibold text-text-primary">
        {t('dataops.templateLibrary.fromOrg.title')}
      </h3>
      <p className="text-xs text-text-secondary">{t('dataops.templateLibrary.fromOrg.intro')}</p>
      <ObjectPicker
        orgId={orgId}
        selected={selected}
        onChange={setSelected}
        max={COMPLIANCE_MAX_OBJECTS}
        legend={t('dataops.templateLibrary.fromOrg.legend', { max: COMPLIANCE_MAX_OBJECTS })}
        leftOut={isNeverMasked}
        testIdPrefix="template-from-org"
      />
      <p className="text-xs text-text-secondary" data-testid="template-from-org-not-listed">
        {t('dataops.templateLibrary.fromOrg.notListed')}
      </p>
      {inventory.error && (
        <ErrorBanner
          message={inventory.error}
          code={inventory.errorCode}
          data-testid="template-from-org-error"
        />
      )}
      {draft && draft.rules.length === 0 && (
        <ListNotWhole refusals={draft.notWhole ?? []} testId="template-from-org-not-whole" />
      )}
      {draft && draft.rules.length === 0 && (
        <p className="text-xs text-text-primary" role="status" data-testid="template-from-org-none">
          {t('dataops.templateLibrary.fromOrg.nothingFound', {
            objects: [...draft.objects, ...draft.unread].join(', '),
          })}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={() => inventory.mutate({ orgId, objects: selected })}
          loading={inventory.loading}
          disabled={selected.length === 0}
          data-testid="template-from-org-run"
        >
          {t('dataops.templateLibrary.fromOrg.run')}
        </Button>
      </div>
    </section>
  );
};
