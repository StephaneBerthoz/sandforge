/**
 * What the preview of a clone from an org says of the records the clone will
 * write in another currency, the target not holding theirs active: the run's
 * own rule (`cloneCurrencies.ts`, `clonePrices.ts`), on the counts of the
 * records per currency.
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  type ClonePreviewResult,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  CloneCurrencies,
  type CloneCurrencyReads,
  type CurrencyDescribed,
} from './cloneCurrencies.js';
import { ClonePrices, previewedPrices } from './clonePrices.js';
import { mapCloneRecordTypes, recordTypesRead, recordTypesWritten } from './cloneRecordTypes.js';

type PreviewedObject = ClonePreviewResult['objects'][number];

/** What the preview says of an object's currencies, beside its counts. */
export type CloneObjectCurrencies = Pick<
  PreviewedObject,
  'currenciesReplaced' | 'pricesSettled' | 'currenciesUnread'
>;

type Described = CurrencyDescribed & { readonly recordTypeInfos?: unknown };

/** What {@link currenciesPreviewed} reads. */
export interface CloneCurrencyPreviewInput {
  readonly orgs: { readonly source: CloneCurrencyReads; readonly target: CloneCurrencyReads };
  /** The objects counted, in the order the clone writes them. */
  readonly objects: ReadonlyArray<
    Pick<PreviewedObject, 'objectApiName' | 'recordCount' | 'heldBack'>
  >;
  readonly describes: {
    readonly source: ReadonlyMap<string, Described>;
    readonly target: ReadonlyMap<string, Described>;
  };
  /** Counts an object's records per currency, those of a type `heldBack` answers for left out. */
  readonly countByCurrency: (
    objectApiName: string,
    heldBack?: (recordTypeId: string) => boolean,
  ) => Promise<ReadonlyMap<string, number>>;
  /** Reads some columns of every record of an object the clone would send. */
  readonly columnsOf: (
    objectApiName: string,
    columns: string[],
  ) => Promise<Record<string, unknown>[]>;
  /** Told what could not be read, which the preview says too. */
  readonly log: (line: string) => void;
}

/** The columns that tell what a price stands for. */
const PRICE_COLUMNS = [
  PRICEBOOK_ENTRY_BOOK_FIELD,
  PRICEBOOK_ENTRY_PRODUCT_FIELD,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
];

/**
 * Per object, the records the clone will write in another currency. An org's
 * refusal of a count leaves the preview standing and is said on the object:
 * the run converts them all the same.
 */
export async function currenciesPreviewed(
  input: CloneCurrencyPreviewInput,
): Promise<Map<string, CloneObjectCurrencies>> {
  const { orgs, describes } = input;
  const said = new Map<string, CloneObjectCurrencies>();
  const currencies = new CloneCurrencies(orgs.source, orgs.target);
  const previewed = await currencies.previewed(
    input.objects
      .filter(({ recordCount }) => recordCount > 0)
      .map(({ objectApiName, heldBack }) => {
        const source = describes.source.get(objectApiName);
        const target = describes.target.get(objectApiName);
        /** Whether the run holds back the records of a type, as it maps the types it writes. */
        const holdsBack = (RecordTypeId: string): boolean =>
          mapCloneRecordTypes(
            objectApiName,
            [{ RecordTypeId }],
            recordTypesRead(source),
            recordTypesWritten(target),
          )[0] !== undefined;
        return {
          objectApiName,
          source,
          target,
          count: () => input.countByCurrency(objectApiName, heldBack ? holdsBack : undefined),
        };
      }),
  );
  for (const [objectApiName, { replaced, unread }] of previewed) {
    let what: CloneObjectCurrencies =
      unread !== undefined ? { currenciesUnread: unread } : { currenciesReplaced: replaced };
    if (replaced && objectApiName === PRICEBOOK_ENTRY_OBJECT) {
      const held = new Set(describes.source.get(objectApiName)?.fields.map(({ name }) => name));
      const prices = new ClonePrices(orgs.source.query, orgs.target.query, () => currencies.both());
      try {
        const rows = await input.columnsOf(objectApiName, [
          'Id',
          ...PRICE_COLUMNS.filter((column) => held.has(column)),
        ]);
        what = previewedPrices(
          replaced,
          await prices.settle(
            objectApiName,
            rows.map((row) => ({ ...row })),
            rows,
          ),
        );
      } catch (err: unknown) {
        what = { currenciesUnread: extractErrorMessage(err) };
      }
    }
    if (what.currenciesUnread !== undefined) {
      input.log(
        `${objectApiName}: its records could not be counted per currency: ${what.currenciesUnread}`,
      );
    }
    said.set(objectApiName, what);
  }
  return said;
}
