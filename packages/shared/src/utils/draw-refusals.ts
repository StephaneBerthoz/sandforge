/**
 * What refuses the draw of a sample's roots before it reads one: an object, a
 * field or a filter its roots cannot be chosen by, what the source would not
 * count, a window no root is in. Each refusal is several of these sentences,
 * one after another: what is wrong, then the ways out. A way out is written
 * for the command line in its flags and for the page where it sets them, and
 * either is read.
 */
import { wording, type Wording, type WordingLists } from './wordings.js';

/** What an option of the draw asks of an object it cannot choose the roots of. */
const ASKED = '[filter on its roots|strata]';

export const NOT_DRAWN: readonly Wording[] = [
  wording(
    'refusals.draw.nothingCounted',
    'Nothing was written, and no root was counted or read: the requests sent before the draw were discovery’s and the target’s.',
  ),
  wording(
    'refusals.draw.requests',
    'Nothing was written, and the counts sent {{number}} request(s) of the source.',
  ),
  wording(
    'refusals.draw.boundOdd',
    "The window's bound {{text}} is no instant: write it in UTC, as 2025-07-01T00:00:00Z.",
  ),
  wording(
    'refusals.draw.windowEnds',
    'The window starts at {{windowFrom}} and ends before it, at {{windowTo}}: its start is before its end.',
  ),
  wording(
    'refusals.draw.fewValuesOf',
    'Its roots are stratified by a field of few values — a picklist, a checkbox, the record type (RecordTypeId) or the owner (OwnerId): of {{apiName}}, {{apiNames}}.',
  ),
  wording(
    'refusals.draw.fewValues',
    'Its roots are stratified by a field of few values — a picklist, a checkbox, the record type (RecordTypeId) or the owner (OwnerId).',
  ),
  wording('refusals.draw.noField', '{{apiName}} has no field {{field}}.'),
  // The type is the describe's own word for it, which says nothing the
  // sentence does not.
  wording(
    'refusals.draw.manyValues',
    '{{lookup}} is a {{_}} field, of too many values to stratify by.',
  ),
  wording(
    'refusals.draw.typeUnsaid',
    'The describe does not say what type {{lookup}} is, and a stratum is of a known few.',
  ),
  wording(
    'refusals.draw.carries',
    '{{lookup}} names the {{parent}} a record of {{apiName}} comes under, and a root of {{_}} never fills it: it stratifies nothing.',
  ),
  wording(
    'refusals.draw.notGrouped',
    'The source does not group {{apiName}} by {{field}}, which its strata are counted by.',
  ),
  wording(
    'refusals.draw.notCounted',
    'The source does not count the records of {{apiName}} by a field (COUNT(Id)), which its strata are counted by: its roots cannot be stratified.',
  ),
  wording(
    'refusals.draw.notCountedBy',
    "The source's describe says the records of {{apiName}} are not counted by {{field}}.",
  ),
  wording(
    'refusals.draw.leftOut',
    '{{apiName}} is left out of the run{{_?}}, and has no root to draw: take it out of one option or the other.',
  ),
  wording('refusals.draw.notOfRun', `{{apiName}} is no object of the run, and takes no ${ASKED}.`),
  wording('refusals.draw.drawnNone', 'The objects whose roots are drawn are none.'),
  wording(
    'refusals.draw.drawnMore',
    'The objects whose roots are drawn are {{apiNames}} and {{number}} more.',
  ),
  wording('refusals.draw.drawn', 'The objects whose roots are drawn are {{apiNames}}.'),
  wording(
    'refusals.draw.whole',
    `Every record of {{apiName}} comes, as the sample copies it whole: it has no root drawn, and takes no ${ASKED}.`,
  ),
  wording(
    'refusals.draw.filterLeaves',
    '[--filter|Its filter, in Review → Controls,] leaves records of it out of the copy.',
  ),
  wording(
    'refusals.draw.rootless',
    `{{apiName}} has no root of its own: its records come as the records the sample keeps name them, and it takes no ${ASKED}.`,
  ),
  wording(
    'refusals.draw.under',
    `Every record of {{apiName}} comes under the {{parent}} it cannot be written without ({{field}}): it has no root, and takes no ${ASKED}.`,
  ),
  wording(
    'refusals.draw.filterParent',
    'Filter the roots of {{apiName}} instead, under Which roots: {{filter}}.',
  ),
  wording(
    'refusals.draw.filterParent',
    'Filter the roots of {{apiName}} instead: --fit-where "{{_}}={{filter}}".',
  ),
  wording('refusals.draw.stratifyParent', 'Stratify the roots of {{apiName}} instead.'),
  wording('refusals.draw.twoFilters', 'The roots of {{apiName}} are given two filters: give one.'),
  wording(
    'refusals.draw.semiJoins',
    'A statement of {{apiName}} takes {{max}} semi-joins at most (IN (SELECT …)), and its filter and the filter on its roots hold {{number}}: write one of them without, or fold them into fewer.',
  ),
  wording(
    'refusals.draw.oneField',
    'The roots of {{apiName}} are stratified by one field at most: give one.',
  ),
  wording('refusals.draw.nameEach', 'Or name each object {{field}} stratifies, as Object.{{_}}.'),
  wording(
    'refusals.draw.drawnNone',
    'No object whose roots are drawn — none — has a field {{_}} it groups by. Name the object and its field, as {{_}}.',
  ),
  wording(
    'refusals.draw.fieldNowhere',
    'No object whose roots are drawn — {{names}} — has a field {{field}} it groups by. Name the object and its field, as {{_}}.',
  ),
  wording(
    'refusals.draw.pastOneAnswer',
    '{{lookup}} has too many values among the roots of the draw to stratify them: the source counts them in one answer of fewer than {{max}}, and this one had more after it.',
  ),
  wording(
    'refusals.draw.pastOneAnswer',
    '{{lookup}} has too many values among the roots of the draw to stratify them: the source counts them in one answer of fewer than {{max}}, and this one held {{_}}.',
  ),
  // The org's own words may be of several lines: read as far as what is said after them.
  wording(
    ['refusals.draw.countRefused', 'refusals.draw.requests'],
    'The source refused to count the roots of {{apiName}} in the draw: {{why}} Nothing was written, and the counts sent {{number}} request(s) of the source.',
  ),
  wording(
    'refusals.draw.wayWhere',
    'The source reads the condition of its roots{{_?}} as it is written: its fields are those of the object, and with the filter it holds two semi-joins at most, none in parentheses an OR is part of.',
  ),
  wording(
    'refusals.draw.wayStrata',
    'Stratify {{apiName}} by a field of few values the source groups by — a picklist, a checkbox, a record type or an owner{{_?}} —, or narrow its roots first{{_?}}.',
  ),
  wording('refusals.draw.empty', 'No object has a root in the draw: {{chosen:chosenBy}}.'),
  wording(
    'refusals.draw.notDated',
    'The window does not date {{apiNames}}, which have no root in it.',
  ),
  wording(
    'refusals.draw.outside',
    'The source holds roots outside them: {{outside:rootsOutside}}.',
  ),
  wording(
    'refusals.draw.widenOrLoosen',
    'Widen the window{{_?}}, or loosen the filters on the roots{{_?}}, or draw without them.',
  ),
  wording('refusals.draw.widen', 'Widen the window{{_?}}, or draw without them.'),
  wording('refusals.draw.loosen', 'Loosen the filters on the roots{{_?}}, or draw without them.'),
];

/** The lists those refusals hold. */
export const DRAW_LISTS: WordingLists = {
  /** What chose the roots: the window, then the filter of each object. */
  chosenBy: [
    wording('refusals.draw.madeBetween', 'roots made from {{windowFrom}} to before {{windowTo}}'),
    wording(
      'refusals.draw.modifiedBetween',
      'roots last modified from {{windowFrom}} to before {{windowTo}}',
    ),
    wording(
      'refusals.draw.madeLastDays',
      'roots made in the last {{count}} days, from {{windowFrom}}',
    ),
    wording(
      'refusals.draw.modifiedLastDays',
      'roots last modified in the last {{count}} days, from {{windowFrom}}',
    ),
    wording('refusals.draw.madeFrom', 'roots made from {{windowFrom}}'),
    wording('refusals.draw.modifiedFrom', 'roots last modified from {{windowFrom}}'),
    wording('refusals.draw.madeTo', 'roots made to before {{windowTo}}'),
    wording('refusals.draw.modifiedTo', 'roots last modified to before {{windowTo}}'),
    wording('refusals.draw.filtered', '{{apiName}} where {{filter}}'),
  ],
  /** The roots the source holds outside them, an object after another. */
  rootsOutside: [
    wording('refusals.draw.outsideMost', '{{apiName}} at most {{number}}'),
    wording('refusals.draw.outsideOf', '{{apiName}} {{number}}'),
  ],
};
