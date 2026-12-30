import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import type { CarriedLine, WritingKey } from './useCarriedChoices';

/** What each kind of choice does, as the note of a clone of the whole org says it. */
const KIND_KEYS: Record<CarriedLine['kind'], string> = {
  excluded: 'forge.allCarriedExcluded',
  filtered: 'forge.allCarriedFiltered',
  heldBack: 'forge.allCarriedHeldBack',
  fields: 'forge.allCarriedFields',
  writing: 'forge.carried.writing',
};

/** The words of each choice on how rows are written; the two on owners share theirs. */
const WRITING_WORDS: Record<WritingKey, string> = {
  ignoredGaps: 'forge.carried.what.gaps',
  applyAssignmentRules: 'forge.carried.what.rules',
  picklistValueMappings: 'forge.carried.what.values',
  recordTypeMappings: 'forge.carried.what.recordTypes',
  fieldMappings: 'forge.carried.what.fields',
  defaultValues: 'forge.carried.what.defaults',
  truncateFields: 'forge.carried.what.cut',
  owners: 'forge.carried.what.owners',
  ownerMappings: 'forge.carried.what.owners',
};

/** Props of {@link CarriedChoicesNote}. */
export interface CarriedChoicesNoteProps {
  /** What the next run takes of the choices made before it. */
  lines: readonly CarriedLine[];
  takeBack: (line: CarriedLine) => void;
}

/**
 * Says on the form, above every way to start, what the next run takes of the
 * choices made before it, who made each, and lets it go. The form has no
 * control for them: a clone came back without its contact for a choice made on
 * another record, and Clone directly never shows Review, which lists it.
 */
export const CarriedChoicesNote: React.FC<CarriedChoicesNoteProps> = ({ lines, takeBack }) => {
  const { t } = useTranslation();
  const id = useId();
  if (lines.length === 0) return null;
  return (
    <div
      role="note"
      data-testid="forge-carried"
      className="flex flex-col gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
    >
      <p>{t('forge.carried.title')}</p>
      <ul className="flex flex-col gap-1.5">
        {lines.map((line) => {
          const key = `${line.kind}-${line.by}`;
          const what = [...new Set(line.keys?.map((choice) => t(WRITING_WORDS[choice])))];
          return (
            <li key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span id={`${id}-${key}`} data-testid={`forge-carried-${key}`}>
                {t(KIND_KEYS[line.kind], {
                  objects: line.objects.join(', '),
                  what: what.join(', '),
                })}{' '}
                ({t(`forge.carried.by.${line.by}`, { name: line.name })})
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => takeBack(line)}
                aria-describedby={`${id}-${key}`}
                data-testid={`forge-carried-drop-${key}`}
              >
                {t('forge.templateChoice.drop')}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
