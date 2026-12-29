import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import type { CarriedLine } from './useCarriedChoices';

/** What each kind of choice does, as the note of a clone of the whole org says it. */
const KIND_KEYS: Record<CarriedLine['kind'], string> = {
  excluded: 'forge.allCarriedExcluded',
  filtered: 'forge.allCarriedFiltered',
  heldBack: 'forge.allCarriedHeldBack',
  fields: 'forge.allCarriedFields',
  writing: 'forge.carried.writing',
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
          return (
            <li key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span id={`${id}-${key}`} data-testid={`forge-carried-${key}`}>
                {t(KIND_KEYS[line.kind], { objects: line.objects.join(', ') })}{' '}
                <span className="text-text-secondary">
                  ({t(`forge.carried.by.${line.by}`, { name: line.name })})
                </span>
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
