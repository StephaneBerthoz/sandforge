import type { PIIScanResponse } from '@sandforge/shared';
import { sanitizeSoqlObjectName } from '@sandforge/shared';

import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse } from './HandlerTypes.js';
import { piiScanPayloadSchema, validatePayload } from '../validatePayload.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import type { ClassifiedField } from '../../core/precheck/fieldClassification.js';
import type { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { readOrgClassification, toolingReadOf } from '../../core/precheck/readOrgClassification.js';

/** The personal fields of one object, as the scan answers them. */
type ScannedObject = NonNullable<PIIScanResponse['payload']['results']>[number];

/** A field as a describe names it, as far as the detector reads one. */
interface ScannedField {
  name: string;
  label: string;
  type: string;
  length?: number;
}

/**
 * The personal fields of an object: those the detector names, then those the
 * org alone classifies as personal in Setup, each field the org classifies
 * with how it does. A field with a neutral name an admin put in GDPR was
 * named nowhere on the review of a sync.
 *
 * @param classified - The fields the org classifies as personal, by API name in lower case.
 */
export function scannedFieldsOf(
  detector: Pick<PIIDetector, 'detectPII'>,
  objectName: string,
  fields: readonly ScannedField[],
  classified: ReadonlyMap<string, ClassifiedField>,
): ScannedObject['piiFields'] {
  // A lookup holds the Id of a record, whatever its name says: a sync ties it to the target's.
  const read = fields.filter(({ type }) => type !== 'reference');
  const found = new Map(
    detector
      .detectPII(
        objectName,
        read.map(({ name, label, type, length }) => ({ apiName: name, label, type, length })),
      )
      .piiFields.map((field) => [field.fieldApiName, field]),
  );
  const byOrg = (name: string) => classified.get(name.toLowerCase())?.classification;
  return [
    ...[...found.values()].map((field) => {
      const classification = byOrg(field.fieldApiName);
      return {
        fieldName: field.fieldApiName,
        piiType: field.classification,
        confidence: field.confidence,
        ...(classification ? { classification } : {}),
      };
    }),
    ...fields.flatMap(({ name }) => {
      const classification = found.has(name) ? undefined : byOrg(name);
      return classification
        ? [
            {
              fieldName: name,
              piiType: classification.classification,
              confidence: 1,
              classification,
            },
          ]
        : [];
    }),
  ];
}

/**
 * Answer `precheck:pii-scan`: the personal fields of the objects a sync reads
 * from its source, for its review to name before it runs. A describe of each
 * object and one Tooling request for up to ten; no record is read. An org
 * that refuses the read of its classification is said, object by object.
 */
export async function answerPiiScan(deps: HandlerDeps, msg: InboundRequest): Promise<void> {
  deps.log(`[RX] ${msg.type} id=${msg.id}`);
  const parsed = validatePayload(piiScanPayloadSchema, msg, 'dataops:error', deps);
  if (!parsed) return;
  try {
    const detector = deps.infraServices?.piiDetector;
    if (!detector) throw new Error('PII Detector not available.');
    const conn = await getJsforceConnection(parsed.orgId, deps.orgRegistry, deps.orgManager);
    const objectNames = parsed.objectNames.map((name) => sanitizeSoqlObjectName(name));
    const [described, classification] = await Promise.all([
      Promise.all(objectNames.map((name) => conn.describe(name))),
      readOrgClassification(toolingReadOf(conn), objectNames),
    ]);
    checkApiLimits(conn.limitInfo, `precheck:pii-scan ${objectNames.join(', ')}`);
    const results = objectNames.map((objectName, at): ScannedObject => {
      const read = classification.objects.get(objectName);
      return {
        objectName,
        piiFields: scannedFieldsOf(
          detector,
          objectName,
          described[at].fields as readonly ScannedField[],
          read?.fields ?? new Map(),
        ),
        ...(read?.refused !== undefined ? { classificationUnread: true as const } : {}),
      };
    });
    deps.broker.postToWebview(
      buildResponse(deps, msg, 'precheck:pii-scan:response', { success: true, results }),
    );
  } catch (err: unknown) {
    deps.log(`[ERR] precheck:pii-scan: ${extractErrorMessage(err)}`);
    deps.broker.postToWebview(
      buildResponse(deps, msg, 'precheck:pii-scan:response', {
        success: false,
        error: extractErrorMessage(err),
      }),
    );
  }
}
