import { describe, it, expect } from 'vitest';
import type {
  ForgeConfig,
  ForgeGap,
  ForgeGraph,
  ForgeGraphNode,
  ForgeTargetGaps,
} from '@sandforge/shared';
import { adminChangesOf, forgeGapId } from '@sandforge/shared';
import {
  ACTIVE_DUPLICATE_RULES_SOQL,
  FORMULAS_BOUND,
  FORMULAS_IN_COMPOSITES_BOUND,
  FORMULA_REQUESTS_BOUND,
  TargetGapReader,
  bypassesOf,
  callsEstimateOf,
  gapAnsweredBy,
  gapFieldOf,
  gapLines,
  gapsWithAnswers,
  fieldLabelsSoql,
  readActiveValidationRules,
  toolingQueriesOver,
  toolingValidationRules,
  validationFormulaSoql,
  validationRulesSoql,
  type GapField,
  type GapRunScope,
  type TargetGapDeps,
} from './TargetGapReader.js';
import { MODIFY_ALL_DATA_SOQL } from './targetCreators.js';
import {
  TOOLING_RETRIEVES_PER_REQUEST,
  USER_PERMISSIONS_SOQL,
  type QueryAnswer,
  type ToolingAnswer,
  type ToolingRetrieve,
} from './TargetAutomationReader.js';

const SOURCE = 'src-org';
const TARGET = 'tgt-org';

/** A node of a discovered graph, included unless told. */
function node(objectApiName: string, overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 5,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
    ...overrides,
  };
}

function graphOf(nodes: ForgeGraphNode[]): ForgeGraph {
  return {
    nodes,
    edges: [],
    totalRecords: nodes.reduce((sum, n) => sum + n.recordCount, 0),
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

/** A field as both orgs describe it unless told: optional, createable text. */
function field(name: string, overrides: Partial<GapField> = {}): GapField {
  return {
    name,
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    referenceTo: [],
    picklistValues: [],
    lookupFilter: null,
    ...overrides,
  };
}

/** A validation rule of the target, as the Tooling API lists it. */
function rule(
  id: string,
  name: string,
  objectApiName: string,
  displayField: string | null = null,
): Record<string, unknown> {
  return {
    Id: id,
    ValidationName: name,
    NamespacePrefix: null,
    ErrorDisplayField: displayField,
    ErrorMessage: `${name} message`,
    EntityDefinition: { QualifiedApiName: objectApiName },
  };
}

/** An 18-character id of a validation rule, numbered. */
const ruleId = (n: number): string => `03d00000000${String(n).padStart(4, '0')}AAA`;

/** An active duplicate rule of the target, as SOQL lists it. */
function duplicateRule(developerName: string, objectApiName: string): Record<string, unknown> {
  return {
    DeveloperName: developerName,
    MasterLabel: developerName.replace(/_/g, ' '),
    NamespacePrefix: null,
    SobjectType: objectApiName,
  };
}

/** What the fake orgs hold, and what they refuse. */
interface FakeOrgs {
  rules?: Array<Record<string, unknown>>;
  formulas?: Record<string, string>;
  /** Per rule id, the field its definition shows its error on, by API name. */
  displayFields?: Record<string, string>;
  duplicates?: Array<Record<string, unknown>>;
  definitions?: Record<string, Record<string, unknown>>;
  targetFields?: Record<string, GapField[]>;
  sourceFields?: Record<string, GapField[]>;
  /** The target's objects whose records its user may not create. */
  closedInTarget?: ReadonlySet<string>;
  /**
   * Per object, what the target's `EntityDefinition` says of whether any user
   * can ever create its records (`IsEverCreatable`); an object left out is
   * not answered for.
   */
  everCreatable?: Record<string, unknown>;
  /**
   * The objects a permission set can give Create on in the target, as the
   * `SobjectType` picklist of its `ObjectPermissions` describe lists them; a
   * describe without that picklist when left out.
   */
  coverable?: readonly string[];
  /**
   * Whether the user the read runs as holds Modify All Data, as the target's
   * `UserPermissionAccess` answers it; no row when left out.
   */
  modifyAllData?: boolean;
  limits?: unknown;
  /** The ids of the source's person accounts, as `IsPersonAccount` tells them. */
  personAccounts?: readonly string[];
  held?: Array<Record<string, unknown>>;
  /** The custom permissions of the target, as `CustomPermission` lists them. */
  customPermissions?: Array<Record<string, unknown>>;
  /** The permission sets that include them, as `SetupEntityAccess` lists them. */
  holdings?: Array<Record<string, unknown>>;
  /** Per permission set, its setup entities and its objects. */
  sizes?: Record<string, [number, number]>;
  /** Describes already held, by `<org>::<object>`: they cost the read nothing. */
  held_describes?: ReadonlySet<string>;
  /**
   * Whether the target answers Tooling composites: `retrieve` retrieves the
   * rules by id, as well as querying; `query` queries only, refusing every
   * retrieve as an org that will not take the route.
   */
  composites?: 'retrieve' | 'query';
  refuse?: Partial<
    Record<
      | 'rules'
      | 'formulas'
      | 'duplicates'
      | 'definitions'
      | 'limits'
      | 'held'
      | 'permissionSets'
      | 'entities'
      | 'modifyAllData'
      | 'personAccounts',
      Error
    >
  > & { describe?: ReadonlySet<string> };
}

/** The reader's deps over fake orgs, with what each was asked and the most asked at once. */
function fakeDeps(orgs: FakeOrgs = {}) {
  const asked: string[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const call = async <T>(label: string, answer: () => T): Promise<T> => {
    asked.push(label);
    inFlight++;
    mostInFlight = Math.max(mostInFlight, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return answer();
    } finally {
      inFlight--;
    }
  };
  const page = (records: Array<Record<string, unknown>>): QueryAnswer => ({ records, requests: 1 });
  const refuse = orgs.refuse ?? {};
  const deps: TargetGapDeps = {
    query: (orgId, soql) =>
      call(`query ${orgId} ${soql}`, () => {
        if (soql === ACTIVE_DUPLICATE_RULES_SOQL) {
          if (refuse.duplicates) throw refuse.duplicates;
          return page(orgs.duplicates ?? []);
        }
        if (soql === USER_PERMISSIONS_SOQL) {
          if (refuse.held) throw refuse.held;
          return page(orgs.held ?? []);
        }
        if (soql === MODIFY_ALL_DATA_SOQL) {
          if (refuse.modifyAllData) throw refuse.modifyAllData;
          return page(
            orgs.modifyAllData === undefined
              ? []
              : [{ PermissionsModifyAllData: orgs.modifyAllData }],
          );
        }
        if (soql.includes(' FROM Account WHERE IsPersonAccount = true')) {
          if (refuse.personAccounts) throw refuse.personAccounts;
          const root = /AND Id = '(\w+)'/.exec(soql)?.[1];
          const ids = (orgs.personAccounts ?? []).filter((id) => root === undefined || id === root);
          return page(ids.slice(0, 1).map((Id) => ({ Id })));
        }
        if (/FROM (CustomPermission|SetupEntityAccess|ObjectPermissions) /.test(soql)) {
          if (refuse.permissionSets) throw refuse.permissionSets;
          if (soql.includes('FROM CustomPermission ')) return page(orgs.customPermissions ?? []);
          if (soql.includes("SetupEntityType = 'CustomPermission'")) {
            return page(orgs.holdings ?? []);
          }
          const column = soql.includes('FROM ObjectPermissions ') ? 1 : 0;
          return page(
            Object.entries(orgs.sizes ?? {}).map(([id, counts]) => ({
              ParentId: id,
              n: counts[column],
            })),
          );
        }
        throw new Error(`unexpected query ${soql}`);
      }),
    toolingQuery: (orgId, soql) =>
      call(`tooling ${orgId} ${soql}`, () => {
        if (soql.includes(' FROM ValidationRule WHERE Active = true')) {
          if (refuse.rules) throw refuse.rules;
          return page(orgs.rules ?? []);
        }
        const entities =
          /^SELECT QualifiedApiName, IsEverCreatable FROM EntityDefinition WHERE QualifiedApiName IN \((.+)\)$/.exec(
            soql,
          );
        if (entities) {
          if (refuse.entities) throw refuse.entities;
          const names = entities[1].split(', ').map((literal) => literal.slice(1, -1));
          return page(
            names
              .filter((name) => orgs.everCreatable !== undefined && name in orgs.everCreatable)
              .map((name) => ({
                QualifiedApiName: name,
                IsEverCreatable: orgs.everCreatable?.[name],
              })),
          );
        }
        const id = /WHERE Id = '(\w+)'/.exec(soql)?.[1] ?? '';
        if (refuse.formulas) throw refuse.formulas;
        const formula = orgs.formulas?.[id];
        const errorDisplayField = orgs.displayFields?.[id];
        return page(
          formula === undefined
            ? []
            : [
                {
                  Metadata: {
                    errorConditionFormula: formula,
                    ...(errorDisplayField ? { errorDisplayField } : {}),
                  },
                },
              ],
        );
      }),
    describeFields: (orgId, objectApiName) => {
      const key = `${orgId}::${objectApiName}`;
      const sent = !(orgs.held_describes ?? new Set()).has(key);
      const run = () => {
        if (refuse.describe?.has(key)) throw new Error(`INVALID_TYPE: ${objectApiName}`);
        if (orgId === TARGET && objectApiName === 'ObjectPermissions' && orgs.coverable) {
          return {
            fields: [
              field('ParentId', { type: 'reference', referenceTo: ['PermissionSet'] }),
              field('SobjectType', { type: 'picklist', picklistValues: [...orgs.coverable] }),
            ],
            sent,
          };
        }
        const fields = (orgId === TARGET ? orgs.targetFields : orgs.sourceFields)?.[objectApiName];
        const closed = orgId === TARGET && orgs.closedInTarget?.has(objectApiName) === true;
        return {
          fields: fields ?? [field('Name')],
          sent,
          ...(closed ? { createable: false } : {}),
        };
      };
      return sent ? call(`describe ${key}`, run) : Promise.resolve().then(run);
    },
    readDuplicateRules: (orgId, fullNames) =>
      call(`metadata ${orgId} ${fullNames.join(',')}`, () => {
        if (refuse.definitions) throw refuse.definitions;
        return fullNames.flatMap((name) => {
          const definition = orgs.definitions?.[name];
          return definition ? [{ fullName: name, ...definition }] : [];
        });
      }),
    readLimits: (orgId) =>
      call(`limits ${orgId}`, () => {
        if (refuse.limits) throw refuse.limits;
        return orgs.limits ?? { DailyApiRequests: { Max: 100_000, Remaining: 100_000 } };
      }),
  };
  /** A rule's metadata as the org gives it, or nothing for a rule it has no formula of. */
  const metadataOf = (id: string): Array<Record<string, unknown>> => {
    const formula = orgs.formulas?.[id];
    const errorDisplayField = orgs.displayFields?.[id];
    return formula === undefined
      ? []
      : [
          {
            Metadata: {
              errorConditionFormula: formula,
              ...(errorDisplayField ? { errorDisplayField } : {}),
            },
          },
        ];
  };
  if (orgs.composites) {
    deps.toolingQueries = (orgId, soqls) =>
      call(`composite queries ${orgId} ${soqls.length}`, (): ToolingAnswer[] => {
        if (soqls.length > 5) throw new Error('A Tooling composite holds 5 queries');
        return soqls.map((soql) => ({
          records: metadataOf(/WHERE Id = '(\w+)'/.exec(soql)?.[1] ?? ''),
        }));
      });
    deps.toolingRetrieves = (orgId, reads: readonly ToolingRetrieve[]) =>
      call(`composite retrieves ${orgId} ${reads.length}`, (): ToolingAnswer[] => {
        if (reads.length > TOOLING_RETRIEVES_PER_REQUEST) throw new Error('LIMIT_EXCEEDED');
        return reads.map(({ sobject, id }) =>
          orgs.composites === 'query' || sobject !== 'ValidationRule'
            ? { refused: 'NOT_FOUND: The requested resource does not exist' }
            : { records: metadataOf(id).map((row) => ({ Id: id, ...row })) },
        );
      });
  }
  return { deps, asked, mostInFlight: () => mostInFlight };
}

/** Read the gaps of a run of `nodes`, over fake orgs. */
async function readGaps(
  nodes: ForgeGraphNode[],
  orgs: FakeOrgs = {},
  scope: GapRunScope = {},
): Promise<ForgeTargetGaps & { asked: string[]; mostInFlight: number }> {
  const fake = fakeDeps(orgs);
  const read = await new TargetGapReader(fake.deps).read(SOURCE, TARGET, graphOf(nodes), scope);
  return { ...read, asked: fake.asked, mostInFlight: fake.mostInFlight() };
}

/** The gaps of one kind. */
function ofKind(read: ForgeTargetGaps, kind: ForgeGap['kind']): ForgeGap[] {
  return read.gaps.filter((gap) => gap.kind === kind);
}

describe('readActiveValidationRules', () => {
  it('lists the active rules of the objects named, in their order, with what each says', async () => {
    const asked: string[] = [];
    const rules = await readActiveValidationRules(
      async (soql) => {
        asked.push(soql);
        return [
          rule(ruleId(1), 'Siret_Format', 'Account', 'Siret__c'),
          rule(ruleId(2), 'Phone_Format', 'contact', 'Contact.Phone'),
          {
            ...rule(ruleId(3), 'Type_By_Profile', 'Account', 'Haut de la page'),
            NamespacePrefix: 'pkg',
          },
          rule(ruleId(4), 'Elsewhere', 'Lead'),
        ];
      },
      ['Contact', 'Account', 'Contact'],
    );

    expect(asked).toEqual([validationRulesSoql(['Contact', 'Account'])]);
    expect(rules).toEqual([
      {
        objectApiName: 'Contact',
        name: 'Phone_Format',
        message: 'Phone_Format message',
        field: 'Phone',
      },
      {
        objectApiName: 'Account',
        name: 'pkg__Type_By_Profile',
        message: 'Type_By_Profile message',
      },
      {
        objectApiName: 'Account',
        name: 'Siret_Format',
        message: 'Siret_Format message',
        field: 'Siret__c',
      },
    ]);
  });

  it("reads the field a rule shows its error on back from its label, in the org's language", async () => {
    // Read on a French Developer Edition: the Tooling API answers the label.
    const described: string[] = [];
    const rules = await readActiveValidationRules(
      async () => [
        rule(ruleId(1), 'Email_Required', 'Contact', 'Adresse e-mail'),
        rule(ruleId(2), 'Phone_Format', 'Contact', 'Phone'),
        rule(ruleId(3), 'Top', 'Contact', 'Haut de la page'),
        rule(ruleId(4), 'Siret_Format', 'Account', 'Numéro SIRET'),
      ],
      ['Contact', 'Account'],
      async (objectApiName) => {
        described.push(objectApiName);
        if (objectApiName === 'Account') throw new Error('describe refused');
        return [
          { name: 'Email', label: 'Adresse e-mail' },
          { name: 'Phone', label: 'Téléphone' },
        ];
      },
    );

    expect(rules.map((r) => [r.name, r.field])).toEqual([
      ['Email_Required', 'Email'],
      ['Phone_Format', 'Phone'],
      ['Top', undefined],
      // An object it cannot describe keeps what is an API name alone.
      ['Siret_Format', undefined],
    ]);
    // Each object described once, however many of its rules name a field.
    expect(described.sort()).toEqual(['Account', 'Contact']);
  });

  it("asks the org's field definitions for the labels, and holds no name a query cannot", () => {
    expect(fieldLabelsSoql('Contact')).toBe(
      "SELECT QualifiedApiName, Label FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Contact'",
    );
    expect(fieldLabelsSoql("Contact' OR Id != '")).toBe(
      "SELECT QualifiedApiName, Label FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ''",
    );
  });

  it('asks nothing for no object, nor for a name a query cannot hold', async () => {
    const asked: string[] = [];
    const query = async (soql: string) => {
      asked.push(soql);
      return [];
    };

    expect(await readActiveValidationRules(query, [])).toEqual([]);
    expect(await readActiveValidationRules(query, ["Account' OR Id != '"])).toEqual([]);
    expect(asked).toEqual([]);
  });

  /**
   * Tooling composites over formulas by rule id: each query answered with the
   * rule's metadata, a refusal for an id in `refused`, the composites sent
   * kept in `sent`.
   */
  function compositesOver(formulas: Record<string, string>, refused: string[] = []) {
    const sent: string[][] = [];
    const toolingQueries = async (soqls: readonly string[]): Promise<ToolingAnswer[]> => {
      sent.push([...soqls]);
      return soqls.map((soql) => {
        const id = /Id = '([^']+)'/.exec(soql)?.[1] ?? '';
        if (refused.includes(id)) return { refused: 'INSUFFICIENT_ACCESS: no metadata' };
        const formula = formulas[id];
        return formula === undefined
          ? { records: [] }
          : { records: [{ Metadata: { errorConditionFormula: formula } }] };
      });
    };
    return { sent, toolingQueries };
  }

  it('marks the rules whose formula holds only on a change, reading five formulas a request', async () => {
    // Run on a large client sandbox, a Frozen preview listed fourteen rules of
    // the invoices as what might refuse their inserts, most of them guards no
    // insert meets.
    const rows = [
      rule(ruleId(1), 'NoChangeFromStatusApproved', 'Invoice__c'),
      rule(ruleId(2), 'Amount_Required', 'Invoice__c'),
      rule(ruleId(3), 'Locked_After_Send', 'Invoice__c'),
      rule(ruleId(4), 'Unreadable', 'Invoice__c'),
      rule(ruleId(5), 'Refused', 'Invoice__c'),
      rule(ruleId(6), 'Prior_Amount_Lower', 'Invoice__c'),
      rule('not-an-id', 'No_Id', 'Invoice__c'),
    ];
    const { sent, toolingQueries } = compositesOver(
      {
        [ruleId(1)]: 'AND(ISCHANGED(Status__c), ISPICKVAL(PRIORVALUE(Status__c), "Approved"))',
        [ruleId(2)]: 'ISBLANK(Amount__c)',
        [ruleId(3)]: 'AND(NOT(ISNEW()), ISPICKVAL(Status__c, "Sent"))',
        [ruleId(4)]: 'AND(ISCHANGED(Status__c)',
        [ruleId(5)]: 'ISCHANGED(Status__c)',
        [ruleId(6)]: 'PRIORVALUE(Amount__c) > Amount__c',
      },
      [ruleId(5)],
    );

    const rules = await readActiveValidationRules(
      async () => rows,
      ['Invoice__c'],
      undefined,
      toolingQueries,
    );

    expect(Object.fromEntries(rules.map((r) => [r.name, r.onChangeOnly ?? false]))).toEqual({
      Amount_Required: false,
      Locked_After_Send: true,
      NoChangeFromStatusApproved: true,
      No_Id: false,
      Prior_Amount_Lower: true,
      // Kept as what may refuse an insert: a formula it cannot read, one the
      // org refused, one with no id a query can hold.
      Refused: false,
      Unreadable: false,
    });
    expect(sent.map((soqls) => soqls.length)).toEqual([5, 1]);
    expect(sent.flat()).toContain(validationFormulaSoql(ruleId(1)));
  });

  it(`reads the formulas of ${FORMULA_REQUESTS_BOUND * 5} rules at most, and keeps the others`, async () => {
    const count = FORMULA_REQUESTS_BOUND * 5 + 3;
    const rows = Array.from({ length: count }, (_, i) =>
      rule(ruleId(i + 1), `Rule_${String(i + 1).padStart(3, '0')}`, 'Invoice__c'),
    );
    const { sent, toolingQueries } = compositesOver(
      Object.fromEntries(rows.map((row) => [String(row.Id), 'ISCHANGED(Status__c)'])),
    );

    const rules = await readActiveValidationRules(
      async () => rows,
      ['Invoice__c'],
      undefined,
      toolingQueries,
    );

    expect(sent).toHaveLength(FORMULA_REQUESTS_BOUND);
    expect(rules.filter((r) => r.onChangeOnly)).toHaveLength(FORMULA_REQUESTS_BOUND * 5);
    expect(rules.filter((r) => !r.onChangeOnly)).toHaveLength(3);
  });

  it('retrieves the formulas by id, 25 a request, given a way to retrieve them', async () => {
    const rows = Array.from({ length: 26 }, (_, i) =>
      rule(ruleId(i + 1), `Rule_${String(i + 1).padStart(2, '0')}`, 'Invoice__c'),
    );
    const { sent, toolingQueries } = compositesOver({});
    const retrieved: number[] = [];
    const toolingRetrieves = async (
      reads: readonly ToolingRetrieve[],
    ): Promise<ToolingAnswer[]> => {
      retrieved.push(reads.length);
      return reads.map(({ id }) => ({
        records: [{ Id: id, Metadata: { errorConditionFormula: 'ISCHANGED(Status__c)' } }],
      }));
    };

    const rules = await readActiveValidationRules(
      async () => rows,
      ['Invoice__c'],
      undefined,
      toolingQueries,
      toolingRetrieves,
    );

    expect(retrieved).toEqual([25, 1]);
    expect(sent).toEqual([]);
    expect(rules.every((r) => r.onChangeOnly)).toBe(true);
  });

  it('keeps, asked for them, the custom permissions whose holder a formula keeps out of the rule', async () => {
    // Run for real, an Autopilot plan said six records without a word of the
    // rule that refused its three accounts: it named a record type, a
    // permission the user held, and the bypass the user did not.
    const rows = [
      rule(ruleId(1), 'Partner_Only', 'Account'),
      rule(ruleId(2), 'Name_Required', 'Account'),
      rule(ruleId(3), 'Locked_Once_Sent', 'Account'),
      rule(ruleId(4), 'Not_Read', 'Account'),
    ];
    const { toolingQueries } = compositesOver(
      {
        [ruleId(1)]:
          "AND(RecordType.DeveloperName = 'Partner', $Permission.Edit_Partners_Only, " +
          'NOT($Permission.Account_Bypass_Rules))',
        [ruleId(2)]: 'ISBLANK(Name)',
        [ruleId(3)]: 'AND(ISCHANGED(Status__c), NOT($Permission.Account_Bypass_Rules))',
      },
      [ruleId(4)],
    );

    const asked = await readActiveValidationRules(
      async () => rows,
      ['Account'],
      undefined,
      toolingQueries,
      undefined,
      { liftedBy: true },
    );
    const unasked = await readActiveValidationRules(
      async () => rows,
      ['Account'],
      undefined,
      toolingQueries,
    );

    expect(Object.fromEntries(asked.map((r) => [r.name, r.liftedBy]))).toEqual({
      Locked_Once_Sent: ['Account_Bypass_Rules'],
      Name_Required: [],
      // The permission the rule requires held keeps nothing quiet: only the
      // one it requires not held does.
      Partner_Only: ['Account_Bypass_Rules'],
      // Its formula unread, what lifts it is not known: no key at all.
      Not_Read: undefined,
    });
    expect(asked.find((r) => r.name === 'Not_Read')).not.toHaveProperty('liftedBy');
    expect(asked.find((r) => r.name === 'Locked_Once_Sent')?.onChangeOnly).toBe(true);
    // Sync's simulation and Frozen's preview, which do not ask, list what they listed.
    expect(unasked.some((r) => 'liftedBy' in r)).toBe(false);
  });

  it('reads no formula without a way to send composites, and marks no rule', async () => {
    const asked: string[] = [];
    const rules = await readActiveValidationRules(
      async (soql) => {
        asked.push(soql);
        return [rule(ruleId(1), 'Locked', 'Invoice__c')];
      },
      ['Invoice__c'],
    );

    expect(asked).toEqual([validationRulesSoql(['Invoice__c'])]);
    expect(rules[0]).not.toHaveProperty('onChangeOnly');
  });

  it('sends the formulas of a Tooling read in composites over a connection', async () => {
    const requests: Array<{ url: string; body: string }> = [];
    const queries = toolingQueriesOver({
      version: '66.0',
      request: async (request) => {
        requests.push(request);
        return {
          compositeResponse: [
            {
              referenceId: 'q0',
              httpStatusCode: 200,
              body: { records: [{ Metadata: { errorConditionFormula: 'ISCHANGED(Status__c)' } }] },
            },
          ],
        };
      },
    });
    const read = toolingValidationRules(
      async (soql) =>
        soql.includes('FROM FieldDefinition') ? [] : [rule(ruleId(1), 'Locked', 'Invoice__c')],
      queries,
      undefined,
      { reads: true },
    );

    const rules = await read(['Invoice__c']);

    // With the fields its formula reads, asked for: what tells a rule that
    // reads an email or a phone a run writes unreachable.
    expect(rules).toEqual([
      {
        objectApiName: 'Invoice__c',
        name: 'Locked',
        message: 'Locked message',
        onChangeOnly: true,
        reads: ['Status__c'],
      },
    ]);
    expect(requests.map((r) => r.url)).toEqual(['/tooling/composite']);
    expect(JSON.parse(requests[0].body).compositeRequest[0].url).toBe(
      `/services/data/v66.0/tooling/query?q=${encodeURIComponent(validationFormulaSoql(ruleId(1)))}`,
    );
  });

  it("reads over one Tooling API the rules and the fields' labels a French org names their fields by", async () => {
    const asked: string[] = [];
    const read = toolingValidationRules(async (soql) => {
      asked.push(soql);
      if (soql.includes('FROM FieldDefinition')) {
        return [
          { QualifiedApiName: 'Email', Label: 'Adresse e-mail' },
          { QualifiedApiName: 'Phone', Label: 'Téléphone' },
          { Label: 'no name' },
        ];
      }
      return [
        rule(ruleId(1), 'Email_Required', 'Contact', 'Adresse e-mail'),
        rule(ruleId(2), 'Top', 'Contact', 'Haut de la page'),
      ];
    });

    const rules = await read(['Contact']);

    expect(rules.map((r) => [r.name, r.field])).toEqual([
      ['Email_Required', 'Email'],
      ['Top', undefined],
    ]);
    expect(asked).toEqual([validationRulesSoql(['Contact']), fieldLabelsSoql('Contact')]);
  });
});

describe('TargetGapReader — validation rules', () => {
  it('reads the active rules of the objects the run writes, one gap each, from the target', async () => {
    const read = await readGaps([node('Account'), node('Contact')], {
      rules: [
        rule(ruleId(1), 'Phone_Format', 'Contact', 'Phone'),
        rule(ruleId(2), 'Other', 'Lead'),
      ],
      formulas: { [ruleId(1)]: 'AND(NOT(ISBLANK(Phone)), NOT(REGEX(Phone, "[0-9]+")))' },
      targetFields: { Contact: [field('LastName'), field('Phone')] },
    });

    expect(ofKind(read, 'validation_rule')).toEqual([
      {
        id: forgeGapId('validation_rule', 'Contact', 'Phone', undefined, 'Phone_Format'),
        kind: 'validation_rule',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Phone',
        rows: 0,
        detail: {
          rule: 'Phone_Format',
          message: 'Phone_Format message',
          formula: 'read',
          readsUnreachable: ['Phone'],
        },
        decisions: ['leave_empty', 'ignore'],
        defaultDecision: 'ignore',
      },
    ]);
    expect(read.asked).toContain(
      `tooling ${TARGET} ${validationRulesSoql(['Account', 'Contact'])}`,
    );
    expect(read.asked).toContain(`tooling ${TARGET} ${validationFormulaSoql(ruleId(1))}`);
    expect(read.asked.some((call) => call.includes(` ${SOURCE} `) && call.includes('Rule'))).toBe(
      false,
    );
  });

  it('names the email and phone fields a rule reads, which the run writes unreachable, and what it does if the rule refuses them', async () => {
    // Run into a client sandbox, a rule of `\.[A-Z]{2,4}$` refused the address
    // under .invalid and a phone rule the fictional number, and nothing had
    // said so before the write.
    const nodes = [node('Contact')];
    const orgs: FakeOrgs = {
      rules: [
        rule(ruleId(1), 'Email_Format', 'Contact', 'Email'),
        rule(ruleId(2), 'Phone_Format', 'Contact', 'Phone'),
        rule(ruleId(3), 'Name_Required', 'Contact'),
      ],
      formulas: {
        [ruleId(1)]: 'AND(NOT(ISBLANK(Email)), NOT(REGEX(Email, "[^@]+@[^@]+\\\\.[A-Za-z]{2,4}")))',
        [ruleId(2)]: 'NOT(AND(BEGINS(Phone, "+"), CONTAINS(Phone, "("), CONTAINS(Phone, ")")))',
        [ruleId(3)]: 'ISBLANK(LastName)',
      },
      targetFields: {
        Contact: [
          field('LastName'),
          field('Email', { type: 'email' }),
          field('Phone', { type: 'phone' }),
        ],
      },
    };

    const read = await readGaps(nodes, orgs);
    const kept = await readGaps(nodes, orgs, { keepContactPoints: true });

    expect(
      Object.fromEntries(
        ofKind(read, 'validation_rule').map((gap) => [
          gap.detail?.rule,
          gap.detail?.readsUnreachable,
        ]),
      ),
    ).toEqual({
      Email_Format: ['Email'],
      Name_Required: undefined,
      Phone_Format: ['Phone'],
    });
    expect(gapLines(read, 'TGT').join('\n')).toContain(
      'validation rule "Email_Format" on Email: "Email_Format message" (reads Email, which the ' +
        'run writes unreachable: refused, a row goes again with another unreachable form — an ' +
        'address once under .test, a phone number in up to 3 other layouts of the same ' +
        'fictional number — then without the field, unless the target requires it)',
    );
    // A run that keeps them as read writes them as the source holds them.
    expect(
      ofKind(kept, 'validation_rule').some((gap) => gap.detail?.readsUnreachable !== undefined),
    ).toBe(false);
  });

  it('offers only to ignore a rule that shows its error at the top of the page', async () => {
    const read = await readGaps([node('Account')], {
      rules: [rule(ruleId(1), 'Needs_Region', 'Account')],
      formulas: { [ruleId(1)]: 'ISBLANK(Region__c)' },
    });
    const [gap] = ofKind(read, 'validation_rule');
    expect(gap.field).toBeUndefined();
    expect(gap.decisions).toEqual(['ignore']);
    expect(gap.defaultDecision).toBeUndefined();
  });

  it('takes the label the API gives a rule shown at the top of the page for no field, in any language', async () => {
    const read = await readGaps([node('Account')], {
      rules: [
        rule(ruleId(1), 'Top_French', 'Account', 'Haut de la page'),
        rule(ruleId(2), 'Top_German', 'Account', 'Seitenanfang'),
        rule(ruleId(3), 'On_Phone', 'Account', 'Account.phone'),
      ],
      targetFields: { Account: [field('Name'), field('Phone')] },
    });
    const fieldOf = new Map(ofKind(read, 'validation_rule').map((g) => [g.detail?.rule, g.field]));
    expect(Object.fromEntries(fieldOf)).toEqual({
      On_Phone: 'Phone',
      Top_French: undefined,
      Top_German: undefined,
    });
  });

  it("takes a rule's field from its definition, where the row gives the field's label in the org's language", async () => {
    // Live, on a French org: ErrorDisplayField read "Adresse e-mail" for
    // Email and "Téléphone" for Phone, and neither rule had a field.
    const read = await readGaps([node('Contact')], {
      rules: [
        rule(ruleId(1), 'Email_Required', 'Contact', 'Adresse e-mail'),
        rule(ruleId(2), 'Phone_Format', 'Contact', 'Téléphone'),
        rule(ruleId(3), 'Title_Format', 'Contact', 'Fonction'),
      ],
      formulas: {
        [ruleId(1)]: 'ISBLANK(Email)',
        [ruleId(2)]: 'NOT(REGEX(Phone, "[0-9]+"))',
        [ruleId(3)]: 'LEN(Title) > 40',
      },
      displayFields: { [ruleId(1)]: 'Email', [ruleId(2)]: 'Phone', [ruleId(3)]: 'Title' },
      targetFields: {
        Contact: [field('LastName'), field('Email'), field('Phone'), field('Title')],
      },
    });

    const rules = ofKind(read, 'validation_rule').map((g) => [
      g.detail?.rule,
      [g.field, g.defaultDecision],
    ]);
    // Refused on an address or a number the run made unreachable, a record
    // goes again in another form before it goes without the field.
    expect(Object.fromEntries(rules)).toEqual({
      Email_Required: ['Email', 'ignore'],
      Phone_Format: ['Phone', 'ignore'],
      Title_Format: ['Title', 'leave_empty'],
    });
  });

  it('names what in a formula keeps the rule quiet, and says a permission the user holds keeps it quiet for the run', async () => {
    const read = await readGaps([node('Account')], {
      rules: [
        rule(ruleId(1), 'Held', 'Account', 'Phone'),
        rule(ruleId(2), 'Not_Held', 'Account', 'Phone'),
      ],
      formulas: {
        [ruleId(1)]: 'AND(NOT($Permission.Bypass_VR), ISBLANK(Phone))',
        [ruleId(2)]:
          "AND($Setup.Switches__c.Off__c = FALSE, $Profile.Name <> 'Integration', NOT($Permission.Other))",
      },
      held: [{ DeveloperName: 'Bypass_VR', NamespacePrefix: null }],
    });

    const byRule = new Map(ofKind(read, 'validation_rule').map((g) => [g.detail?.rule, g]));
    expect(byRule.get('Held')).toMatchObject({
      severity: 'info',
      detail: { bypasses: ['$Permission.Bypass_VR'], heldBypasses: ['Bypass_VR'] },
    });
    expect(byRule.get('Not_Held')).toMatchObject({
      severity: 'warning',
      detail: {
        bypasses: [
          '$Permission.Other',
          '$Setup.Switches__c.Off__c',
          "$Profile.Name = 'Integration'",
        ],
      },
    });
    expect(byRule.get('Not_Held')?.detail).not.toHaveProperty('heldBypasses');
    expect(read.asked.filter((call) => call.includes('UserSetupEntityAccess'))).toHaveLength(1);
  });

  it('asks nothing of the user when no formula names a permission that keeps a rule quiet', async () => {
    const read = await readGaps([node('Account')], {
      rules: [rule(ruleId(1), 'Region', 'Account')],
      formulas: { [ruleId(1)]: 'AND($Permission.Admin, ISBLANK(Region__c))' },
    });
    expect(read.asked.some((call) => call.includes('UserSetupEntityAccess'))).toBe(false);
    expect(ofKind(read, 'validation_rule')[0].detail).not.toHaveProperty('bypasses');
  });

  it('names the smallest permission set that holds a bypass the user does not, under the rule', async () => {
    const read = await readGaps([node('Contact')], {
      rules: [
        rule(ruleId(1), 'Email_Required', 'Contact', 'Email'),
        rule(ruleId(2), 'Phone_Format', 'Contact', 'Phone'),
      ],
      formulas: {
        [ruleId(1)]: 'AND(NOT($Permission.Bypass_VR), ISBLANK(Email))',
        [ruleId(2)]: 'AND(NOT($Permission.Bypass_VR), NOT(ISBLANK(Phone)))',
      },
      targetFields: { Contact: [field('Email'), field('Phone')] },
      customPermissions: [
        { Id: '0CP000000000001AAA', DeveloperName: 'Bypass_VR', NamespacePrefix: null },
      ],
      holdings: [
        {
          SetupEntityId: '0CP000000000001AAA',
          ParentId: '0PS000000000001AAA',
          Parent: { Name: 'Admin_Tools', Label: 'Admin tools', NamespacePrefix: null },
        },
        {
          SetupEntityId: '0CP000000000001AAA',
          ParentId: '0PS000000000002AAA',
          Parent: { Name: 'Bypass', Label: 'Bypass', NamespacePrefix: null },
        },
      ],
      sizes: { '0PS000000000001AAA': [30, 12], '0PS000000000002AAA': [2, 0] },
    });

    for (const gap of ofKind(read, 'validation_rule')) {
      expect(gap).toMatchObject({
        severity: 'warning',
        detail: { assign: ['Bypass_VR=Bypass,Admin_Tools'] },
      });
    }
    // Asked once for both rules: the permission, what holds it, what each grants.
    expect(read.asked.filter((call) => call.includes('FROM CustomPermission '))).toHaveLength(1);
    expect(
      read.asked.filter((call) => /FROM (SetupEntityAccess|ObjectPermissions) /.test(call)),
    ).toHaveLength(3);
    expect(read.unread).toEqual([]);
  });

  it('looks up no permission set when the user holds a bypass of the rule', async () => {
    const read = await readGaps([node('Contact')], {
      rules: [rule(ruleId(1), 'Email_Required', 'Contact', 'Email')],
      formulas: { [ruleId(1)]: 'AND(NOT($Permission.Bypass_VR), ISBLANK(Email))' },
      held: [{ DeveloperName: 'Bypass_VR', NamespacePrefix: null }],
    });

    expect(ofKind(read, 'validation_rule')[0].detail).not.toHaveProperty('assign');
    expect(read.asked.some((call) => call.includes('CustomPermission'))).toBe(false);
  });

  it('says the permission sets could not be read, and names none', async () => {
    const read = await readGaps([node('Contact')], {
      rules: [rule(ruleId(1), 'Email_Required', 'Contact', 'Email')],
      formulas: { [ruleId(1)]: 'AND(NOT($Permission.Bypass_VR), ISBLANK(Email))' },
      refuse: { permissionSets: new Error('INVALID_TYPE: sObject type is not supported') },
    });

    expect(ofKind(read, 'validation_rule')[0].detail).not.toHaveProperty('assign');
    expect(read.unread).toEqual([
      { part: 'permissionSets', reason: 'INVALID_TYPE: sObject type is not supported' },
    ]);
  });

  it('says no permission set holds a bypass when none does', async () => {
    const read = await readGaps([node('Contact')], {
      rules: [rule(ruleId(1), 'Email_Required', 'Contact', 'Email')],
      formulas: { [ruleId(1)]: 'AND(NOT($Permission.Bypass_VR), ISBLANK(Email))' },
      customPermissions: [
        { Id: '0CP000000000001AAA', DeveloperName: 'Bypass_VR', NamespacePrefix: null },
      ],
    });

    expect(ofKind(read, 'validation_rule')[0].detail).toMatchObject({ assign: ['Bypass_VR='] });
  });

  it(`reads ${FORMULAS_BOUND} formulas at most, one request each, and says the others were not read`, async () => {
    const rules = Array.from({ length: FORMULAS_BOUND + 5 }, (_, i) =>
      rule(ruleId(i), `Rule_${String(i).padStart(2, '0')}`, 'Account'),
    );
    const read = await readGaps([node('Account')], {
      rules,
      formulas: Object.fromEntries(rules.map((r) => [r.Id as string, 'ISBLANK(Name)'])),
    });

    const formulaReads = read.asked.filter((call) => call.includes(" WHERE Id = '"));
    expect(formulaReads).toHaveLength(FORMULAS_BOUND);
    const notRead = ofKind(read, 'validation_rule').filter((g) => g.detail?.formula === 'notRead');
    expect(notRead.map((g) => g.detail?.rule)).toEqual([
      'Rule_25',
      'Rule_26',
      'Rule_27',
      'Rule_28',
      'Rule_29',
    ]);
  });

  it('retrieves the formulas by id, 25 a composite, where it read them one request each', async () => {
    // Read one request each, the formulas of a clone's three rules on a
    // Developer Edition took three requests, and a read stopped at 25.
    const rules = Array.from({ length: 30 }, (_, i) =>
      rule(ruleId(i), `Rule_${String(i).padStart(2, '0')}`, 'Account'),
    );
    const read = await readGaps([node('Account')], {
      rules,
      formulas: Object.fromEntries(rules.map((r) => [r.Id as string, 'ISCHANGED(Name)'])),
      composites: 'retrieve',
    });

    expect(read.asked.filter((call) => call.includes(" WHERE Id = '"))).toEqual([]);
    expect(read.asked.filter((call) => call.startsWith('composite'))).toEqual([
      `composite retrieves ${TARGET} 25`,
      `composite retrieves ${TARGET} 5`,
    ]);
    const gaps = ofKind(read, 'validation_rule');
    expect(gaps).toHaveLength(30);
    expect(gaps.every((gap) => gap.detail?.formula === 'read')).toBe(true);
    // Each composite is one request of the read.
    const alone = await readGaps([node('Account')], { composites: 'retrieve' });
    expect(read.requests - alone.requests).toBe(2);
  });

  it('reads the formulas by query, five a composite, from an org that will not retrieve them', async () => {
    const rules = Array.from({ length: 7 }, (_, i) => rule(ruleId(i), `Rule_${i}`, 'Account'));
    const read = await readGaps([node('Account')], {
      rules,
      formulas: Object.fromEntries(rules.map((r) => [r.Id as string, 'ISBLANK(Name)'])),
      composites: 'query',
    });

    expect(read.asked.filter((call) => call.startsWith('composite'))).toEqual([
      `composite retrieves ${TARGET} 7`,
      `composite queries ${TARGET} 5`,
      `composite queries ${TARGET} 2`,
    ]);
    expect(ofKind(read, 'validation_rule').every((g) => g.detail?.formula === 'read')).toBe(true);
  });

  it(`reads ${FORMULAS_IN_COMPOSITES_BOUND} formulas at most in composites, and says the others were not read`, async () => {
    const rules = Array.from({ length: FORMULAS_IN_COMPOSITES_BOUND + 2 }, (_, i) =>
      rule(ruleId(i), `Rule_${String(i).padStart(3, '0')}`, 'Account'),
    );
    const read = await readGaps([node('Account')], {
      rules,
      formulas: Object.fromEntries(rules.map((r) => [r.Id as string, 'ISBLANK(Name)'])),
      composites: 'retrieve',
    });

    expect(read.asked.filter((call) => call.startsWith('composite'))).toHaveLength(
      FORMULA_REQUESTS_BOUND,
    );
    const notRead = ofKind(read, 'validation_rule').filter((g) => g.detail?.formula === 'notRead');
    expect(notRead).toHaveLength(2);
    expect(gapLines(read, 'TGT')).toContain(
      `  2 validation rule formula(s) not read: the read takes ${FORMULAS_IN_COMPOSITES_BOUND} at most`,
    );
  });

  it('says the formulas it could not read, and keeps the rules', async () => {
    const read = await readGaps([node('Account')], {
      rules: [rule(ruleId(1), 'Region', 'Account')],
      refuse: { formulas: new Error('INSUFFICIENT_ACCESS') },
    });
    expect(ofKind(read, 'validation_rule')[0].detail?.formula).toBe('unreadable');
    expect(read.unread).toContainEqual({
      part: 'validationRuleFormulas',
      reason: 'INSUFFICIENT_ACCESS',
    });
  });

  it('says the rules it could not read, and reads the rest all the same', async () => {
    const read = await readGaps([node('Account')], {
      refuse: { rules: new Error('sObject type ValidationRule is not supported') },
      duplicates: [duplicateRule('Account_Rule', 'Account')],
      definitions: { 'Account.Account_Rule': { actionOnInsert: 'Block' } },
    });
    expect(read.unread).toContainEqual({
      part: 'validationRules',
      reason: 'sObject type ValidationRule is not supported',
    });
    expect(ofKind(read, 'duplicate_rule')).toHaveLength(1);
  });
});

describe('TargetGapReader — the rules a dry run judges its second pass by', () => {
  const CONDITION = 'AND(NOT($Permission.Data_Load), ISCHANGED(ReportsToId))';
  const orgs: FakeOrgs = {
    rules: [
      rule(ruleId(1), 'Boss_Fixed', 'Contact', 'ReportsToId'),
      rule(ruleId(2), 'Other', 'Lead'),
    ],
    formulas: { [ruleId(1)]: CONDITION, [ruleId(2)]: 'ISBLANK(Email)' },
    held: [{ DeveloperName: 'Data_Load', NamespacePrefix: null }],
    targetFields: { Contact: [field('LastName'), field('ReportsToId')], Lead: [field('Email')] },
    composites: 'retrieve',
  };
  const bossFixed = {
    rules: [
      {
        name: 'Boss_Fixed',
        message: 'Boss_Fixed message',
        field: 'ReportsToId',
        formula: CONDITION,
      },
    ],
    permissions: new Set(['data_load']),
  };

  it('gives those the read of the gaps found, with their formulas, asking the target nothing more', async () => {
    const fake = fakeDeps(orgs);
    const reader = new TargetGapReader(fake.deps);
    await reader.read(SOURCE, TARGET, graphOf([node('Contact')]));
    const asked = fake.asked.length;

    expect(await reader.secondPassRules(TARGET, 'Contact')).toEqual(bossFixed);
    expect(fake.asked).toHaveLength(asked);
  });

  it('reads them of an object no read of the gaps covered', async () => {
    const reader = new TargetGapReader(fakeDeps(orgs).deps);

    expect(await reader.secondPassRules(TARGET, 'Contact')).toEqual(bossFixed);
    // No formula of it names a permission: none is asked.
    expect(await reader.secondPassRules(TARGET, 'Lead')).toEqual({
      rules: [{ name: 'Other', message: 'Other message', formula: 'ISBLANK(Email)' }],
    });
  });
});

describe('TargetGapReader — duplicate rules', () => {
  it('reads what each active rule does on insert: one that blocks refuses rows, one that allows saves them', async () => {
    const read = await readGaps([node('Account'), node('Contact')], {
      duplicates: [
        duplicateRule('Account_Block', 'Account'),
        duplicateRule('Contact_Alert', 'Contact'),
        duplicateRule('Lead_Rule', 'Lead'),
      ],
      definitions: {
        'Account.Account_Block': { actionOnInsert: 'Block' },
        'Contact.Contact_Alert': {
          actionOnInsert: 'Allow',
          operationsOnInsert: ['Alert', 'Report'],
        },
      },
    });

    expect(ofKind(read, 'duplicate_rule')).toEqual([
      {
        id: forgeGapId('duplicate_rule', 'Account', undefined, undefined, 'Account_Block'),
        kind: 'duplicate_rule',
        // Only the rows it matches: which the metadata does not say.
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Account',
        rows: 0,
        detail: { rule: 'Account Block', developerName: 'Account_Block', action: 'block' },
        decisions: ['ignore', 'exclude_object'],
      },
      {
        id: forgeGapId('duplicate_rule', 'Contact', undefined, undefined, 'Contact_Alert'),
        kind: 'duplicate_rule',
        severity: 'info',
        source: 'metadata',
        objectApiName: 'Contact',
        rows: 0,
        detail: {
          rule: 'Contact Alert',
          developerName: 'Contact_Alert',
          action: 'allow',
          alert: true,
          report: true,
        },
        decisions: ['ignore'],
        defaultDecision: 'ignore',
      },
    ]);
    expect(read.asked).toContain(`metadata ${TARGET} Account.Account_Block,Contact.Contact_Alert`);
  });

  it('reads ten definitions a call', async () => {
    const duplicates = Array.from({ length: 11 }, (_, i) => duplicateRule(`Rule_${i}`, 'Account'));
    const read = await readGaps([node('Account')], { duplicates });
    expect(read.asked.filter((call) => call.startsWith('metadata '))).toHaveLength(2);
  });

  it('takes a rule whose definition could not be read for one that may block, and says why', async () => {
    const read = await readGaps([node('Account')], {
      duplicates: [duplicateRule('Account_Rule', 'Account')],
      refuse: { definitions: new Error('INSUFFICIENT_ACCESS: readMetadata') },
    });
    expect(ofKind(read, 'duplicate_rule')[0]).toMatchObject({
      severity: 'warning',
      detail: { action: 'unknown' },
      decisions: ['ignore', 'exclude_object'],
    });
    expect(read.unread).toContainEqual({
      part: 'duplicateRuleActions',
      reason: 'INSUFFICIENT_ACCESS: readMetadata',
    });
  });

  it('says afterwards the objects a rule may refuse a record of, of a target it read', async () => {
    const reader = new TargetGapReader(
      fakeDeps({
        duplicates: [
          duplicateRule('Account_Block', 'Account'),
          duplicateRule('Contact_Alert', 'Contact'),
          duplicateRule('Lead_Unread', 'Lead'),
        ],
        definitions: {
          'Account.Account_Block': { actionOnInsert: 'Block' },
          'Contact.Contact_Alert': { actionOnInsert: 'Allow', operationsOnInsert: ['Alert'] },
        },
      }).deps,
    );
    expect(reader.mayBlock(TARGET)).toBeUndefined();

    await reader.read(
      SOURCE,
      TARGET,
      graphOf([node('Account'), node('Contact'), node('Lead')]),
      {},
    );

    // The one that only alerts lets the record in; the one not read may block.
    expect([...(reader.mayBlock(TARGET) ?? [])].sort()).toEqual(['Account', 'Lead']);
    expect(reader.mayBlock(SOURCE)).toBeUndefined();
  });

  it('says the duplicate rules it could not read', async () => {
    const read = await readGaps([node('Account')], {
      refuse: { duplicates: new Error('INSUFFICIENT_ACCESS: View Setup') },
    });
    expect(ofKind(read, 'duplicate_rule')).toEqual([]);
    expect(read.unread).toContainEqual({
      part: 'duplicateRules',
      reason: 'INSUFFICIENT_ACCESS: View Setup',
    });
  });
});

describe('TargetGapReader — an object the target user may not create', () => {
  it('says it once, blocking until the user leaves it out, in place of its fields', async () => {
    // Nothing said it before the run: Execute wrote the objects before it,
    // then skipped it with "Object is not createable on target org".
    const read = await readGaps([node('Account'), node('Case')], {
      targetFields: { Case: [field('Subject', { nillable: false })] },
      sourceFields: { Case: [field('Name')] },
      closedInTarget: new Set(['Case']),
    });

    expect(read.gaps.filter((gap) => gap.objectApiName === 'Case')).toEqual([
      {
        id: forgeGapId('object_not_createable', 'Case'),
        kind: 'object_not_createable',
        severity: 'blocking',
        source: 'metadata',
        objectApiName: 'Case',
        rows: 0,
        decisions: ['exclude_object'],
      },
    ]);
    expect(gapLines(read, 'TGT').join('\n')).toContain(
      'the user the run writes as may not create its records in the target: every row is ' +
        'skipped, after the objects written before it, unless the object is left out',
    );
  });

  it('says none of an object discovery counted no record of, and still one of an object nobody counted', async () => {
    // A clone of one account asked to settle an object whose table was empty.
    const read = await readGaps(
      [
        node('Account'),
        node('FinanceBalanceSnapshot', { recordCount: 0 }),
        node('Asset', { recordCount: 0, leftOutByUser: true, included: false }),
        node('Case', { recordCount: 0, recordCountUnknown: true }),
        node('Contract', { recordCount: 0, status: 'error', errors: ['not counted'] }),
      ],
      {
        targetFields: { FinanceBalanceSnapshot: [field('Amount', { nillable: false })] },
        closedInTarget: new Set(['FinanceBalanceSnapshot', 'Asset', 'Case', 'Contract']),
      },
    );

    expect(
      read.gaps
        .filter((gap) => gap.kind === 'object_not_createable')
        .map((gap) => gap.objectApiName)
        .sort(),
    ).toEqual(['Case', 'Contract']);
  });

  it('says one no user can create the platform’s, not blocking, and keeps blocking one another user could', async () => {
    // A deep clone of an account reached the records its flows keep, which
    // the platform writes alone: the target's EntityDefinition answers
    // IsEverCreatable false for FlowRecord, and true for a case.
    const read = await readGaps([node('Account'), node('FlowRecord'), node('Case')], {
      closedInTarget: new Set(['FlowRecord', 'Case']),
      everCreatable: { FlowRecord: false, Case: true },
    });

    expect(read.gaps.filter((gap) => gap.objectApiName !== 'Account')).toEqual([
      {
        id: forgeGapId('object_not_createable', 'Case'),
        kind: 'object_not_createable',
        severity: 'blocking',
        source: 'metadata',
        objectApiName: 'Case',
        rows: 0,
        decisions: ['exclude_object'],
      },
      {
        id: forgeGapId('object_platform_only', 'FlowRecord'),
        kind: 'object_platform_only',
        severity: 'info',
        source: 'metadata',
        objectApiName: 'FlowRecord',
        rows: 0,
        decisions: ['exclude_object'],
      },
    ]);
    expect(
      read.asked.filter((asked) => asked.includes(' FROM EntityDefinition ')).map((a) => a.trim()),
    ).toEqual([
      `tooling ${TARGET} SELECT QualifiedApiName, IsEverCreatable FROM EntityDefinition ` +
        "WHERE QualifiedApiName IN ('FlowRecord', 'Case')",
    ]);
    const lines = gapLines(read, 'TGT').join('\n');
    expect(lines).toContain(
      'info: no user can create its records in the target, the platform writes them itself: ' +
        'the run skips every row of it',
    );
    expect(lines).not.toMatch(/FlowRecord\n\s+BLOCKING/);
  });

  it('keeps blocking an object the user may not create when the target does not say whether anyone can', async () => {
    const closed = new Set(['FlowRecord']);
    const refused = await readGaps([node('FlowRecord')], {
      closedInTarget: closed,
      everCreatable: { FlowRecord: false },
      refuse: { entities: new Error('INSUFFICIENT_ACCESS: View Setup') },
    });
    const unanswered = await readGaps([node('FlowRecord')], {
      closedInTarget: closed,
      everCreatable: { FlowRecord: 'false' },
    });

    for (const read of [refused, unanswered]) {
      expect(read.gaps.find((gap) => gap.objectApiName === 'FlowRecord')).toMatchObject({
        kind: 'object_not_createable',
        severity: 'blocking',
      });
    }
  });

  it('asks the target nothing of who creates its objects when the user may create every one', async () => {
    const read = await readGaps([node('Account'), node('Case')], {
      everCreatable: { Account: true, Case: true },
    });

    expect(read.asked.some((asked) => asked.includes(' FROM EntityDefinition '))).toBe(false);
    expect(read.asked.some((asked) => asked.includes('::ObjectPermissions'))).toBe(false);
    expect(read.asked.some((asked) => asked.includes(MODIFY_ALL_DATA_SOQL))).toBe(false);
  });
});

describe('TargetGapReader — who may create an object the target user may not', () => {
  /**
   * Some of the 3 210 objects a scratch org's `ObjectPermissions` describe
   * lists in its `SobjectType` picklist: what a permission set can give Create
   * on. Neither a report, a dashboard nor a tab is among them, nor an
   * opportunity's products, its contact roles or a task, whose access comes
   * from elsewhere.
   */
  const COVERABLE = [
    'Account',
    'ApprovalWorkItem',
    'Campaign',
    'Case',
    'Contact',
    'CreditMemo',
    'FinanceBalanceSnapshot',
    'Invoice',
    'Opportunity',
    'Order',
    'Pricebook2',
    'Product2',
    'Quote',
    'Thing__c',
  ];

  it('says a report no user can create, not even with Modify All Data, left out without holding Execute, and asks no grant', async () => {
    // The clone of an opportunity reached the source's six reports through
    // its feed item. Its dry run said Report BLOCKING and asked the target's
    // administrator, who holds Modify All Data, to tick Create on it, while
    // the target's EntityDefinition answers IsEverCreatable true for it.
    const read = await readGaps([node('Account'), node('Report', { recordCount: 6 })], {
      closedInTarget: new Set(['Report']),
      everCreatable: { Report: true },
      coverable: COVERABLE,
      modifyAllData: true,
    });

    expect(read.gaps.filter((gap) => gap.objectApiName === 'Report')).toEqual([
      {
        id: forgeGapId('object_setup_only', 'Report'),
        kind: 'object_setup_only',
        severity: 'info',
        source: 'metadata',
        objectApiName: 'Report',
        rows: 0,
        decisions: ['exclude_object'],
      },
    ]);
    expect(adminChangesOf(read.gaps)).toEqual([]);
    const lines = gapLines(read, 'TGT').join('\n');
    expect(lines).toContain(
      'info: no user can create its records in the target, not even one with Modify All Data, ' +
        'and no permission set gives Create on it: setup the org keeps as records, or the ' +
        "platform's own; the run skips every row of it",
    );
    expect(lines).not.toMatch(/BLOCKING/);
  });

  it('keeps blocking a custom object a user without Modify All Data may not create, with the grant that opens it', async () => {
    const read = await readGaps([node('Thing__c')], {
      closedInTarget: new Set(['Thing__c']),
      everCreatable: { Thing__c: true },
      coverable: COVERABLE,
      modifyAllData: false,
    });

    expect(read.gaps.find((gap) => gap.objectApiName === 'Thing__c')).toMatchObject({
      kind: 'object_not_createable',
      severity: 'blocking',
    });
    expect(adminChangesOf(read.gaps)).toEqual([
      {
        objectApiName: 'Thing__c',
        changes: [
          expect.objectContaining({
            change: 'grant_create',
            setup:
              'Setup > Users > the profile or a permission set of the user SandForge writes as > ' +
              'Object Settings > Thing__c > Edit: tick Create',
          }),
        ],
      },
    ]);
  });

  it('keeps blocking the products of an opportunity a user without Modify All Data may not create, and asks Edit on the opportunity, never a Create no permission set gives', async () => {
    // No permission set lists an opportunity's products: a user adds them to
    // an opportunity they may edit. The dry run asked to tick Create on
    // OpportunityLineItem, which no Object Settings page shows.
    const read = await readGaps([node('Opportunity'), node('OpportunityLineItem')], {
      closedInTarget: new Set(['OpportunityLineItem']),
      everCreatable: { OpportunityLineItem: true },
      coverable: COVERABLE,
      modifyAllData: false,
      targetFields: {
        OpportunityLineItem: [
          field('OpportunityId', {
            type: 'reference',
            nillable: false,
            referenceTo: ['Opportunity'],
          }),
          field('PricebookEntryId', {
            type: 'reference',
            nillable: false,
            referenceTo: ['PricebookEntry'],
          }),
          field('Product2Id', { type: 'reference', referenceTo: ['Product2'] }),
          field('Quantity', { type: 'double', nillable: false }),
        ],
      },
    });

    expect(read.gaps.filter((gap) => gap.objectApiName === 'OpportunityLineItem')).toEqual([
      {
        id: forgeGapId('object_through_parent', 'OpportunityLineItem'),
        kind: 'object_through_parent',
        severity: 'blocking',
        source: 'metadata',
        objectApiName: 'OpportunityLineItem',
        rows: 0,
        detail: { editOn: ['Opportunity'] },
        decisions: ['exclude_object'],
      },
    ]);
    const changes = adminChangesOf(read.gaps).flatMap((group) => group.changes);
    expect(
      changes.map(({ change, objectApiName, value }) => ({ change, objectApiName, value })),
    ).toEqual([
      { change: 'grant_edit', objectApiName: 'OpportunityLineItem', value: 'Opportunity' },
    ]);
    expect(changes[0].setup).toBe(
      'Setup > Users > the profile or a permission set of the user SandForge writes as > ' +
        'Object Settings > Opportunity > Edit: tick Read and Edit',
    );
    const lines = gapLines(read, 'TGT').join('\n');
    expect(lines).toContain(
      'BLOCKING: no permission set gives Create on it: the user the run writes as creates its ' +
        'records with Edit on Opportunity, which they hang from, or no user can; every row is ' +
        'skipped, after the objects written before it, unless the object is left out',
    );
    expect(lines).not.toContain('OpportunityLineItem > Edit: tick Create');
  });

  it('says blocking an object of a feature the target has not turned on, with what to turn on, and never calls it setup', async () => {
    // An administrator holding Modify All Data may not create a balance
    // snapshot, though a permission set can give Create on it: of the objects
    // such an administrator queries and may not create, 17 are so.
    const read = await readGaps([node('Account'), node('FinanceBalanceSnapshot')], {
      closedInTarget: new Set(['FinanceBalanceSnapshot']),
      everCreatable: { FinanceBalanceSnapshot: true },
      coverable: COVERABLE,
      modifyAllData: true,
    });

    expect(read.gaps.find((gap) => gap.objectApiName === 'FinanceBalanceSnapshot')).toEqual({
      id: forgeGapId('object_feature_off', 'FinanceBalanceSnapshot'),
      kind: 'object_feature_off',
      severity: 'blocking',
      source: 'metadata',
      objectApiName: 'FinanceBalanceSnapshot',
      rows: 0,
      decisions: ['exclude_object'],
    });
    expect(adminChangesOf(read.gaps).flatMap((group) => group.changes)).toEqual([
      expect.objectContaining({
        change: 'enable_feature',
        objectApiName: 'FinanceBalanceSnapshot',
        setup:
          'Turn on in the target the feature FinanceBalanceSnapshot comes with, or assign the ' +
          'user SandForge writes as the permission set licence that includes it; then Setup > ' +
          'Users > the profile or a permission set of the user SandForge writes as > Object ' +
          'Settings > FinanceBalanceSnapshot > Edit: tick Create',
      }),
    ]);
    const lines = gapLines(read, 'TGT').join('\n');
    expect(lines).toContain(
      'BLOCKING: even a user with Modify All Data may not create its records in the target, ' +
        'though a permission set can give Create on it: a feature or licence the target has ' +
        'not turned on for that user keeps it closed; turn it on, or every row is skipped, after ' +
        'the objects written before it, unless the object is left out',
    );
    expect(lines).not.toMatch(/setup/i);
  });

  it('reads who may create once a read, whatever the number of objects the user may not create', async () => {
    const closed = ['Report', 'Dashboard', 'TabDefinition', 'AppDefinition', 'DeleteEvent'];
    const read = await readGaps([node('Account'), ...closed.map((name) => node(name))], {
      closedInTarget: new Set(closed),
      everCreatable: Object.fromEntries(closed.map((name) => [name, true])),
      coverable: COVERABLE,
      modifyAllData: true,
    });

    expect(ofKind(read, 'object_setup_only').map((gap) => gap.objectApiName)).toEqual(
      [...closed].sort(),
    );
    expect(read.asked.filter((asked) => asked.includes('::ObjectPermissions'))).toEqual([
      `describe ${TARGET}::ObjectPermissions`,
    ]);
    expect(read.asked.filter((asked) => asked.includes(MODIFY_ALL_DATA_SOQL))).toEqual([
      `query ${TARGET} ${MODIFY_ALL_DATA_SOQL}`,
    ]);
    expect(read.asked.filter((asked) => asked.includes(' FROM EntityDefinition '))).toHaveLength(1);
  });

  it('keeps an object blocking with its grant when the target says neither what a permission set covers nor whether the user holds Modify All Data', async () => {
    const read = await readGaps([node('Report')], {
      closedInTarget: new Set(['Report']),
      everCreatable: { Report: true },
      refuse: {
        describe: new Set([`${TARGET}::ObjectPermissions`]),
        modifyAllData: new Error('INVALID_FIELD: PermissionsModifyAllData'),
      },
    });

    expect(read.gaps.find((gap) => gap.objectApiName === 'Report')).toMatchObject({
      kind: 'object_not_createable',
      severity: 'blocking',
    });
  });
});

describe('TargetGapReader — fields only the target requires', () => {
  it('says a field the target requires and the run does not write, under the id the simulation gives it', async () => {
    const read = await readGaps([node('Account')], {
      targetFields: {
        Account: [
          field('Name', { nillable: false }),
          field('Region__c', { nillable: false, type: 'picklist', picklistValues: ['EU', 'US'] }),
          field('Owner_Code__c', { nillable: false, defaultedOnCreate: true }),
          field('Formula__c', { nillable: false, createable: false }),
          field('Optional__c'),
        ],
      },
      sourceFields: { Account: [field('Name')] },
    });

    expect(ofKind(read, 'required_field_missing')).toEqual([
      {
        id: forgeGapId('required_field_missing', 'Account', 'Region__c'),
        kind: 'required_field_missing',
        severity: 'blocking',
        source: 'metadata',
        objectApiName: 'Account',
        field: 'Region__c',
        rows: 0,
        detail: { type: 'picklist', reason: 'notInSource', values: ['EU', 'US'] },
        decisions: ['set_default', 'exclude_object'],
      },
    ]);
  });

  it('counts a field the run leaves out, or writes under another name, as not written', async () => {
    const read = await readGaps(
      [node('Account')],
      {
        targetFields: {
          Account: [
            field('Code__c', { nillable: false }),
            field('Region__c', { nillable: false }),
            field('Region2__c', { nillable: false }),
            field('Formula__c', { nillable: false }),
          ],
        },
        sourceFields: {
          Account: [
            field('Code__c'),
            field('Region__c'),
            field('Formula__c', { createable: false }),
          ],
        },
      },
      {
        fieldExclusions: { Account: ['Code__c'] },
        fieldMappings: { Account: { Region__c: 'Region2__c' } },
      },
    );

    expect(ofKind(read, 'required_field_missing').map((g) => [g.field, g.detail?.reason])).toEqual([
      ['Code__c', 'excluded'],
      ['Formula__c', 'notCreateableInSource'],
      ['Region__c', 'excluded'],
    ]);
  });

  describe('two objects the target requires a lookup between both ways', () => {
    const at = (name: string, parent: string, more: Partial<GapField> = {}): GapField =>
      field(name, { type: 'reference', referenceTo: [parent], nillable: false, ...more });
    const orgs = (ofTheContact: Partial<GapField> = {}): FakeOrgs => ({
      targetFields: {
        Account: [at('Main_Contact__c', 'Contact')],
        Contact: [at('AccountId', 'Account', ofTheContact)],
      },
      sourceFields: {
        Account: [at('Main_Contact__c', 'Contact', { nillable: true })],
        Contact: [at('AccountId', 'Account', { nillable: true })],
      },
    });

    it('is a blocking gap that names each lookup, as no order writes both', async () => {
      const read = await readGaps([node('Account'), node('Contact')], orgs());

      expect(
        ofKind(read, 'required_field_missing').map((g) => [
          g.objectApiName,
          g.field,
          g.severity,
          g.detail?.reason,
          g.decisions,
        ]),
      ).toEqual([
        [
          'Account',
          'Main_Contact__c',
          'blocking',
          'requiredCycle',
          ['set_default', 'exclude_object', 'ignore'],
        ],
        [
          'Contact',
          'AccountId',
          'blocking',
          'requiredCycle',
          ['set_default', 'exclude_object', 'ignore'],
        ],
      ]);
      expect(gapLines(read, 'the target').join('\n')).toContain(
        'BLOCKING: required field Main_Contact__c (reference): the target requires it, and the ' +
          'Contact it names cannot be written before the Account: the target requires a lookup ' +
          'the other way too, and no order writes both: every row is refused unless it is given ' +
          'a value',
      );
    });

    it('is no gap where one of the two may be left empty: the run writes that object first', async () => {
      const read = await readGaps([node('Account'), node('Contact')], orgs({ nillable: true }));

      expect(ofKind(read, 'required_field_missing')).toEqual([]);
    });

    it('is no gap of a run that leaves one of the two out, whose field is then said not written', async () => {
      const read = await readGaps([node('Account'), node('Contact')], orgs(), {
        fieldExclusions: { Account: ['Main_Contact__c'] },
      });

      expect(
        ofKind(read, 'required_field_missing').map((g) => [g.field, g.detail?.reason]),
      ).toContainEqual(['Main_Contact__c', 'excluded']);
      expect(
        ofKind(read, 'required_field_missing').filter((g) => g.field === 'Main_Contact__c'),
      ).toHaveLength(1);
    });
  });

  describe('a field a person account alone holds', () => {
    const PERSON = '001000000000001AAA';
    const COMPANY = '001000000000002AAA';
    /** A target that requires a birth date of a contact, which it shows on an account too. */
    const orgs = (more: Partial<FakeOrgs> = {}): FakeOrgs => ({
      targetFields: {
        Account: [
          field('Name'),
          field('Region__c', { nillable: false }),
          field('Birth_Date__pc', { nillable: false, type: 'date' }),
        ],
      },
      sourceFields: { Account: [field('Name'), field('IsPersonAccount', { createable: false })] },
      personAccounts: [PERSON],
      ...more,
    });
    const required = (read: ForgeTargetGaps) =>
      ofKind(read, 'required_field_missing').map((gap) => [
        gap.field,
        gap.severity,
        gap.detail?.personAccountsOnly,
      ]);

    it('is said to block no account of a source without person accounts, and asks it nothing', async () => {
      const read = await readGaps(
        [node('Account')],
        orgs({ sourceFields: { Account: [field('Name')] } }),
      );

      expect(required(read)).toEqual([['Region__c', 'blocking', undefined]]);
      expect(read.asked.some((label) => label.includes('IsPersonAccount'))).toBe(false);
    });

    it('is said of the person accounts alone where the run copies the whole table', async () => {
      const read = await readGaps([node('Account')], orgs());

      expect(required(read)).toEqual([
        ['Birth_Date__pc', 'blocking', true],
        ['Region__c', 'blocking', undefined],
      ]);
      expect(read.asked.filter((label) => label.includes('IsPersonAccount'))).toEqual([
        `query ${SOURCE} SELECT Id FROM Account WHERE IsPersonAccount = true LIMIT 1`,
      ]);
      expect(gapLines(read, 'the target').join('\n')).toContain(
        "BLOCKING: required field Birth_Date__pc (date): only the target requires it, and the run does not write it (the source has no such field): every person account is refused unless it is given a value, and a company's account goes in without it",
      );
    });

    it('is not said of a source that holds none yet', async () => {
      const read = await readGaps([node('Account')], orgs({ personAccounts: [] }));
      expect(required(read)).toEqual([['Region__c', 'blocking', undefined]]);
    });

    it('holds a clone of one person account, and only warns a clone of a company, whose other accounts may be persons', async () => {
      const record = (recordId: string): GapRunScope => ({ inputMode: 'record', recordId });

      expect(required(await readGaps([node('Account')], orgs(), record(PERSON)))[0]).toEqual([
        'Birth_Date__pc',
        'blocking',
        true,
      ]);
      expect(required(await readGaps([node('Account')], orgs(), record(COMPANY)))).toContainEqual([
        'Birth_Date__pc',
        'warning',
        true,
      ]);
    });

    it('only warns a clone of records of another object, which may write no account at all', async () => {
      const read = await readGaps([node('Contact'), node('Account')], orgs(), {
        inputMode: 'record',
        recordId: '003000000000001AAA',
      });
      expect(required(read)).toContainEqual(['Birth_Date__pc', 'warning', true]);
    });

    it('says the name of an account the run leaves out, which the target asks though its describe says not', async () => {
      const named = orgs({
        targetFields: { Account: [field('Name'), field('LastName')] },
        sourceFields: {
          Account: [
            field('Name'),
            field('LastName'),
            field('IsPersonAccount', { createable: false }),
          ],
        },
      });
      const without = (scope: GapRunScope = {}): GapRunScope => ({
        ...scope,
        fieldExclusions: { Account: ['Name'] },
      });

      expect(required(await readGaps([node('Account')], named))).toEqual([]);
      const read = await readGaps([node('Account')], named, without());
      expect(required(read)).toEqual([['Name', 'blocking', undefined]]);
      expect(gapLines(read, 'the target').join('\n')).toContain(
        'BLOCKING: required field Name (string): only the target requires it, and the run does not write it (the run leaves it out): every business account is refused unless it is given a value',
      );
      // Its last name left out, a person account is refused.
      expect(
        required(
          await readGaps([node('Account')], named, { fieldExclusions: { Account: ['LastName'] } }),
        ),
      ).toEqual([['LastName', 'blocking', true]]);
      // Of a source without person accounts, no account has a last name to give.
      expect(
        required(
          await readGaps([node('Account')], {
            ...named,
            sourceFields: { Account: [field('Name')] },
          }),
        ),
      ).toEqual([]);
      // A person account goes in without its name; the accounts it leads to may be companies'.
      expect(
        required(
          await readGaps(
            [node('Account')],
            named,
            without({ inputMode: 'record', recordId: PERSON }),
          ),
        ),
      ).toEqual([['Name', 'warning', undefined]]);
      expect(
        required(
          await readGaps(
            [node('Account')],
            named,
            without({ inputMode: 'record', recordId: COMPANY }),
          ),
        ),
      ).toEqual([['Name', 'blocking', undefined]]);
    });

    it('is kept as a warning where the source could not be asked', async () => {
      const read = await readGaps(
        [node('Account')],
        orgs({ refuse: { personAccounts: new Error('INSUFFICIENT_ACCESS') } }),
      );
      expect(required(read)).toContainEqual(['Birth_Date__pc', 'warning', true]);
    });
  });

  it('matches the fields of both orgs whatever their case', async () => {
    const read = await readGaps([node('Account')], {
      targetFields: { Account: [field('region__c', { nillable: false })] },
      sourceFields: { Account: [field('Region__c')] },
    });
    expect(ofKind(read, 'required_field_missing')).toEqual([]);
  });

  it('names what a required lookup only the target has points at', async () => {
    const read = await readGaps([node('Contact')], {
      targetFields: {
        Contact: [
          field('Branch__c', { nillable: false, type: 'reference', referenceTo: ['Branch__c'] }),
        ],
      },
      sourceFields: { Contact: [] },
    });
    expect(ofKind(read, 'required_field_missing')[0].detail).toEqual({
      type: 'reference',
      reason: 'notInSource',
      referenceTo: ['Branch__c'],
    });
  });

  it('says what it could not read in one order whatever order the orgs answer in: what is of no object first, then by object in the order of the run, each by its part', async () => {
    /** The read, the orgs answering the requests asked first first, or last. */
    const readIn = async (firstAskedAnswers: 'first' | 'last') => {
      const fake = fakeDeps({
        refuse: {
          rules: new Error('INSUFFICIENT_ACCESS: rules'),
          duplicates: new Error('INSUFFICIENT_ACCESS: duplicates'),
          describe: new Set(
            ['Contact', 'Account'].flatMap((object) => [
              `${TARGET}::${object}`,
              `${SOURCE}::${object}`,
            ]),
          ),
        },
      });
      let asked = 0;
      const answeredIn =
        <A extends unknown[], R>(ask: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
          const at = asked++;
          const wait = firstAskedAnswers === 'first' ? at * 5 : 60 - at * 5;
          await new Promise((resolve) => setTimeout(resolve, wait));
          return ask(...args);
        };
      const deps = {
        ...fake.deps,
        query: answeredIn(fake.deps.query),
        toolingQuery: answeredIn(fake.deps.toolingQuery),
        describeFields: answeredIn(fake.deps.describeFields),
        readLimits: answeredIn(fake.deps.readLimits),
      };
      return (
        await new TargetGapReader(deps).read(
          SOURCE,
          TARGET,
          graphOf([node('Contact'), node('Account')]),
        )
      ).unread;
    };

    const first = await readIn('first');
    const last = await readIn('last');

    expect(first).toEqual([
      { part: 'validationRules', reason: 'INSUFFICIENT_ACCESS: rules' },
      { part: 'duplicateRules', reason: 'INSUFFICIENT_ACCESS: duplicates' },
      { part: 'targetFields', reason: 'Contact: INVALID_TYPE: Contact' },
      { part: 'sourceFields', reason: 'Contact: INVALID_TYPE: Contact' },
      { part: 'targetFields', reason: 'Account: INVALID_TYPE: Account' },
      { part: 'sourceFields', reason: 'Account: INVALID_TYPE: Account' },
    ]);
    expect(last).toEqual(first);
  });

  it('says an object it could not describe, and reads the others', async () => {
    const read = await readGaps([node('Account'), node('Contact')], {
      targetFields: {
        Account: [field('Region__c', { nillable: false })],
        Contact: [field('Code__c', { nillable: false })],
      },
      sourceFields: { Account: [], Contact: [] },
      refuse: { describe: new Set([`${TARGET}::Account`]) },
    });
    expect(read.unread).toContainEqual({
      part: 'targetFields',
      reason: 'Account: INVALID_TYPE: Account',
    });
    expect(ofKind(read, 'required_field_missing').map((g) => g.objectApiName)).toEqual(['Contact']);
  });
});

describe('TargetGapReader — lookup filters', () => {
  it('warns of the filter of a lookup the run writes, and says whether the lookup may be left empty', async () => {
    const lookup = (name: string, nillable: boolean): GapField =>
      field(name, {
        type: 'reference',
        referenceTo: ['Account'],
        nillable,
        lookupFilter: { optional: false },
      });
    const read = await readGaps([node('Contact')], {
      targetFields: {
        Contact: [
          lookup('Partner__c', true),
          lookup('Branch__c', false),
          lookup('Target_Only__c', true),
        ],
      },
      sourceFields: { Contact: [field('Partner__c'), field('Branch__c')] },
    });

    expect(ofKind(read, 'lookup_filter')).toEqual([
      {
        id: forgeGapId('lookup_filter', 'Contact', 'Branch__c'),
        kind: 'lookup_filter',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Branch__c',
        rows: 0,
        detail: { referenceTo: ['Account'], optional: false, filterOptional: false },
        decisions: ['ignore', 'exclude_object'],
      },
      {
        id: forgeGapId('lookup_filter', 'Contact', 'Partner__c'),
        kind: 'lookup_filter',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Partner__c',
        rows: 0,
        detail: { referenceTo: ['Account'], optional: true, filterOptional: false },
        decisions: ['leave_empty', 'ignore'],
        defaultDecision: 'leave_empty',
      },
    ]);
  });
});

describe('TargetGapReader — API budget', () => {
  /** The budget gap of a run of `nodes` against `limits`. */
  async function budgetOf(
    nodes: ForgeGraphNode[],
    limits: unknown,
    scope: GapRunScope = {},
  ): Promise<ForgeGap> {
    const [gap] = ofKind(await readGaps(nodes, { limits }, scope), 'api_budget');
    return gap;
  }
  const limits = (max: number, remaining: number) => ({
    DailyApiRequests: { Max: max, Remaining: remaining },
  });

  it('counts the writes 200 rows a call, and refuses a run past what the target has left', async () => {
    // 450 rows: 3 writes, 1 read.
    const gap = await budgetOf([node('Account', { recordCount: 450 })], limits(15_000, 3));
    expect(gap).toEqual({
      id: forgeGapId('api_budget', 'Account'),
      kind: 'api_budget',
      severity: 'blocking',
      source: 'metadata',
      objectApiName: 'Account',
      rows: 0,
      detail: { calls: 4, writes: 3, reads: 1, estimate: 'exact', max: 15_000, remaining: 3 },
      decisions: ['ignore'],
    });
  });

  it('warns when the run would bring the org past 80 % of its daily limit', async () => {
    const gap = await budgetOf([node('Account', { recordCount: 450 })], limits(100, 22));
    expect(gap.severity).toBe('warning');
  });

  it('says the budget holds the run otherwise', async () => {
    const gap = await budgetOf([node('Account', { recordCount: 450 })], limits(100, 30));
    expect(gap.severity).toBe('info');
  });

  it('never refuses a clone of one record for it: discovery counted whole tables', async () => {
    const gap = await budgetOf([node('Account', { recordCount: 450 })], limits(15_000, 3), {
      inputMode: 'record',
      recordId: '001000000000001AAA',
    });
    expect(gap.severity).toBe('warning');
    expect(gap.detail?.estimate).toBe('atMost');
  });

  it('holds each table to the cap on each object', async () => {
    const gap = await budgetOf([node('Account', { recordCount: 450 })], limits(15_000, 15_000), {
      maxRecordsPerObject: 50,
    });
    expect(gap.detail).toMatchObject({ calls: 2, writes: 1, reads: 1 });
  });

  it('takes a run of objects never counted, or a budget the target would not say, for no more than a warning', async () => {
    const unknown = await budgetOf(
      [node('Account', { recordCount: 0, recordCountUnknown: true })],
      limits(15_000, 15_000),
    );
    expect(unknown).toMatchObject({ severity: 'warning', detail: { estimate: 'unknown' } });

    const read = await readGaps([node('Account')], {
      refuse: { limits: new Error('INSUFFICIENT_ACCESS: Manage Users') },
    });
    expect(ofKind(read, 'api_budget')[0]).toMatchObject({
      severity: 'warning',
      detail: { budgetRead: false },
    });
    expect(read.unread).toContainEqual({
      part: 'apiBudget',
      reason: 'INSUFFICIENT_ACCESS: Manage Users',
    });
  });
});

describe('TargetGapReader — limits that say nothing of the budget', () => {
  it('takes limits that hold no daily requests for a budget not read', async () => {
    const read = await readGaps([node('Account')], {
      limits: { DataStorageMB: { Max: 200, Remaining: 150 } },
    });
    expect(read.unread).toContainEqual({
      part: 'apiBudget',
      reason: 'the limits the org answered hold no DailyApiRequests',
    });
    expect(ofKind(read, 'api_budget')[0]).toMatchObject({
      severity: 'warning',
      detail: { budgetRead: false },
    });
  });
});

describe('TargetGapReader — budget and robustness', () => {
  it('keeps four requests in flight at most, and counts every request it sent', async () => {
    const nodes = ['Account', 'Contact', 'Case', 'Opportunity', 'Lead'].map((name) => node(name));
    const read = await readGaps(nodes, {
      rules: [rule(ruleId(1), 'Region', 'Account')],
      formulas: { [ruleId(1)]: 'NOT($Permission.Bypass)' },
      duplicates: [duplicateRule('Account_Rule', 'Account')],
    });
    expect(read.mostInFlight).toBe(4);
    // Rules, duplicate rules, limits, 10 describes, 1 formula, 1 definition,
    // the user's permissions, and the custom permission the user does not hold.
    expect(read.requests).toBe(17);
    expect(read.asked).toHaveLength(17);
  });

  it('counts no request for a describe already held', async () => {
    const read = await readGaps([node('Account')], {
      held_describes: new Set([`${SOURCE}::Account`, `${TARGET}::Account`]),
    });
    // Rules, duplicate rules, limits.
    expect(read.requests).toBe(3);
  });

  it('reads an object the user left out, and none the run leaves out by name', async () => {
    const read = await readGaps(
      [
        node('Account'),
        node('Contact', { included: false, leftOutByUser: true }),
        node('Case'),
        node('Note', { included: false }),
      ],
      {},
      { excludedObjects: ['Case'] },
    );
    const described = read.asked.filter((call) => call.startsWith(`describe ${TARGET}`));
    expect(described).toEqual([`describe ${TARGET}::Account`, `describe ${TARGET}::Contact`]);
  });

  it('sends nothing when the run writes nothing', async () => {
    const read = await readGaps([node('Account', { included: false })]);
    expect(read).toMatchObject({ gaps: [], unread: [], requests: 0, asked: [] });
  });

  it('gives every gap from metadata, no row counted, under the id forgeGapId builds', async () => {
    const read = await readGaps([node('Account')], {
      rules: [rule(ruleId(1), 'Region', 'Account', 'Region__c')],
      duplicates: [duplicateRule('Account_Rule', 'Account')],
      targetFields: { Account: [field('Code__c', { nillable: false })] },
      sourceFields: { Account: [] },
    });
    expect(read.gaps.length).toBeGreaterThan(3);
    for (const gap of read.gaps) {
      expect(gap.source).toBe('metadata');
      expect(gap.rows).toBe(0);
      expect(gap.id.startsWith(`${gap.kind}|${gap.objectApiName}|`)).toBe(true);
    }
    // The gravest first.
    expect(read.gaps[0].severity).toBe('blocking');
  });
});

describe('bypassesOf', () => {
  it('names a term the formula requires together with the rest that, holding, keeps it quiet', () => {
    expect(bypassesOf('AND(NOT($Permission.Skip), ISBLANK(Phone))')).toEqual({
      bypasses: ['$Permission.Skip'],
      permissions: ['Skip'],
    });
    expect(bypassesOf('NOT($User.Bypass__c) && ISBLANK(Phone)').bypasses).toEqual([
      '$User.Bypass__c',
    ]);
    expect(
      bypassesOf('AND($CustomMetadata.Switch__mdt.VR.Off__c = FALSE, ISBLANK(Phone))').bypasses,
    ).toEqual(['$CustomMetadata.Switch__mdt.VR.Off__c']);
  });

  it('names nothing for a global that does not keep the rule quiet', () => {
    expect(bypassesOf('AND($Permission.Admin, ISBLANK(Phone))')).toEqual({
      bypasses: [],
      permissions: [],
    });
    expect(bypassesOf('OwnerId <> $User.Id').bypasses).toEqual([]);
  });
});

describe('callsEstimateOf', () => {
  it('counts the objects the run takes only', () => {
    expect(
      callsEstimateOf(
        graphOf([node('Account', { recordCount: 4_001 }), node('Note', { included: false })]),
      ),
    ).toEqual({ writes: 21, reads: 3, bound: 'exact' });
  });

  it('bounds a run whose uncounted objects the cap holds', () => {
    expect(
      callsEstimateOf(graphOf([node('Account', { recordCount: 0, recordCountUnknown: true })]), {
        maxRecordsPerObject: 400,
      }),
    ).toEqual({ writes: 2, reads: 1, bound: 'atMost' });
  });

  it('says at most of a clone from the records a query chooses, as of one record, and not of whole tables', () => {
    // Both read only what their records reach, where discovery counted the
    // whole tables: their estimate is a bound, never what they make.
    const graph = graphOf([node('Account', { recordCount: 4_001 })]);
    const query = { inputMode: 'soql' as const, soqlQuery: 'SELECT Id FROM Account LIMIT 50' };
    expect(callsEstimateOf(graph, { ...query, queryScope: 'records' }).bound).toBe('atMost');
    expect(
      callsEstimateOf(graph, { inputMode: 'record', recordId: '001000000000001AAA' }).bound,
    ).toBe('atMost');
    expect(callsEstimateOf(graph, query).bound).toBe('exact');
    expect(callsEstimateOf(graph, { ...query, queryScope: 'tables' }).bound).toBe('exact');
  });
});

describe('gapFieldOf', () => {
  it('reads a describe field, its lookup filter and active picklist values', () => {
    expect(
      gapFieldOf({
        name: 'Partner__c',
        type: 'reference',
        createable: true,
        nillable: false,
        defaultedOnCreate: false,
        referenceTo: ['Account'],
        picklistValues: [{ value: 'A', active: true }, { value: 'B', active: false }, null],
        filteredLookupInfo: { controllingFields: [], dependent: false, optionalFilter: true },
      }),
    ).toEqual({
      name: 'Partner__c',
      type: 'reference',
      createable: true,
      nillable: false,
      defaultedOnCreate: false,
      referenceTo: ['Account'],
      picklistValues: ['A'],
      lookupFilter: { optional: true },
    });
    expect(gapFieldOf({ name: 'Name', type: 'string', filteredLookupInfo: null })).toMatchObject({
      createable: false,
      nillable: true,
      lookupFilter: null,
    });
  });
});

describe('gapLines', () => {
  it('says of a rule that blocks that no row upserted by a key is linked, on the objects the run upserts alone', async () => {
    const read = await readGaps([node('Account'), node('Contact')], {
      duplicates: [duplicateRule('Rule', 'Account'), duplicateRule('Rule', 'Contact')],
      definitions: {
        'Account.Rule': { actionOnInsert: 'Block' },
        'Contact.Rule': { actionOnInsert: 'Block' },
      },
    });
    const upsertKeys = new Map([['Account', ['Legacy_Id__c', 'Tax_No__c']]]);

    const lines = gapLines(read, 'TGT', { upsertKeys });

    const linked =
      '200 rows of the object at most are linked to the record it matched, each only if it ' +
      'matched on values written as read, and the others are refused';
    expect(lines.filter((line) => line.includes('duplicate rule'))).toEqual([
      '    warning: duplicate rule "Rule": blocks an insert it matches, whatever allowSave says: ' +
        'a row upserted by Legacy_Id__c or Tax_No__c is refused, never linked; of those that go ' +
        `in without a key, inserted, ${linked}`,
      `    warning: duplicate rule "Rule": blocks an insert it matches, whatever allowSave says: ${linked}`,
    ]);
  });

  it('says in one sentence, in the order the run goes by, what a rule shown on another field than the number it reads has it try', async () => {
    const read = await readGaps([node('Account')], {
      rules: [rule(ruleId(1), 'Region_Phone', 'Account', 'Region__c')],
      formulas: { [ruleId(1)]: 'AND(ISBLANK(Region__c), ISBLANK(Phone))' },
      targetFields: { Account: [field('Phone'), field('Region__c')] },
    });

    expect(gapLines(read, 'TGT').join('\n')).toContain(
      '(reads Phone, which the run writes unreachable: refused, a row goes again with another ' +
        'unreachable form — an address once under .test, a phone number in up to 3 other ' +
        'layouts of the same fictional number — then without Region__c, then without Phone, ' +
        'unless the target requires it)',
    );
  });

  it('says each gap per object with its severity, the budget, what was not read and what it cost', async () => {
    const read = await readGaps([node('Account', { recordCount: 450 })], {
      rules: [
        rule(ruleId(1), 'Phone_Format', 'Account', 'Phone'),
        ...Array.from({ length: FORMULAS_BOUND }, (_, i) =>
          rule(ruleId(i + 2), `Z_${i}`, 'Account'),
        ),
      ],
      formulas: { [ruleId(1)]: 'AND(NOT($Permission.Bypass_VR), ISBLANK(Phone))' },
      duplicates: [duplicateRule('Account_Block', 'Account')],
      definitions: { 'Account.Account_Block': { actionOnInsert: 'Block' } },
      targetFields: {
        Account: [
          field('Phone'),
          field('Region__c', { nillable: false, type: 'picklist' }),
          field('ParentId', {
            type: 'reference',
            referenceTo: ['Account'],
            lookupFilter: { optional: true },
          }),
        ],
      },
      sourceFields: { Account: [field('ParentId')] },
      limits: { DailyApiRequests: { Max: 15_000, Remaining: 14_000 } },
      refuse: { held: new Error('INSUFFICIENT_ACCESS') },
    });
    const lines = gapLines(read, 'TGT', { formulasBound: FORMULAS_BOUND });

    expect(lines[0]).toBe('target gaps: what TGT holds against the rows, read from its metadata');
    expect(lines[1]).toBe('  Account');
    expect(lines).toContain(
      '    BLOCKING: required field Region__c (picklist): only the target requires it, and the run ' +
        'does not write it (the source has no such field): every row is refused unless it is given a value',
    );
    expect(lines).toContain(
      '    warning: duplicate rule "Account Block": blocks an insert it matches, whatever ' +
        'allowSave says: 200 rows of the object at most are linked to the record it matched, each ' +
        'only if it matched on values written as read, and the others are refused',
    );
    expect(lines).toContain(
      '    warning: validation rule "Phone_Format" on Phone: "Phone_Format message" (not when ' +
        '$Permission.Bypass_VR; reads Phone, which the run writes unreachable: refused, a row ' +
        'goes again with another unreachable form — an address once under .test, a phone ' +
        'number in up to 3 other layouts of the same fictional number — then without the field, unless the target requires it)',
    );
    expect(lines).toContain(
      '    warning: lookup filter on ParentId: not checked before the run; a lookup it refuses is left empty',
    );
    expect(lines).toContain(
      '  info: API budget: the run takes about 4 call(s) (3 write(s) of 200 rows, 1 read(s)); ' +
        '14000 of 15000 daily requests left',
    );
    expect(lines).toContain('  1 validation rule formula(s) not read: the read takes 25 at most');
    expect(lines).toContain(
      '  the custom permissions of the user the run writes as could not be read: INSUFFICIENT_ACCESS',
    );
    expect(lines[lines.length - 1]).toBe(`  read in ${read.requests} request(s) to TGT`);
  });

  it('says under a rule the permission set that would keep it quiet, and the command that assigns it', () => {
    const gap = (assign: string[]): ForgeGap => ({
      id: forgeGapId('validation_rule', 'Contact', 'Email', undefined, 'Email_Required'),
      kind: 'validation_rule',
      severity: 'warning',
      source: 'metadata',
      objectApiName: 'Contact',
      field: 'Email',
      rows: 0,
      detail: {
        rule: 'Email_Required',
        message: '',
        formula: 'read',
        bypasses: ['$Permission.Bypass_VR'],
        assign,
      },
      decisions: ['leave_empty', 'ignore'],
    });
    const read = (assign: string[]): ForgeTargetGaps => ({
      gaps: [gap(assign)],
      unread: [],
      requests: 1,
    });

    const lines = gapLines(read(['Bypass_VR=Bypass,Admin_Tools']), 'TGT', {
      username: 'user@example.com',
    });
    expect(lines.slice(1, 4)).toEqual([
      '  Contact',
      '    warning: validation rule "Email_Required" on Email (not when $Permission.Bypass_VR; ' +
        'a row it refuses goes again without Email)',
      '      Bypass_VR: held by permission set Bypass, the smallest; also held by Admin_Tools: ' +
        'sf org assign permset --name Bypass --target-org TGT --on-behalf-of user@example.com',
    ]);
    expect(gapLines(read(['Bypass_VR=Bypass']), 'TGT')[3]).toBe(
      '      Bypass_VR: held by permission set Bypass, the smallest',
    );
    expect(gapLines(read(['Bypass_VR=']), 'TGT')[3]).toBe(
      '      Bypass_VR: no permission set of TGT holds it: an admin creates one that includes it',
    );

    // A run whose mute lifts the rule: its rows are not refused, and go again without nothing.
    const lifted = gapLines(read(['Bypass_VR=Bypass']), 'TGT', {
      username: 'user@example.com',
      lifted: [
        {
          objectApiName: 'Contact',
          kind: 'validationRule',
          name: 'Email_Required',
          permission: 'Bypass_VR',
          permissionSet: 'Bypass',
        },
      ],
    });
    expect(lifted.slice(1, 4)).toEqual([
      '  Contact',
      '    the mute lifts it (Bypass_VR, in Bypass): validation rule "Email_Required" on Email ' +
        '(not when $Permission.Bypass_VR)',
      // No command under it: the mute assigns the set for the run.
      '  read in 1 request(s) to TGT',
    ]);
  });

  it('says when nothing was found, and when nothing could be read to find it', () => {
    const nothing = { gaps: [], unread: [], requests: 3 };
    expect(gapLines(nothing, 'TGT')[1]).toBe(
      '  no validation rule, duplicate rule, field only the target requires or lookup filter',
    );
    expect(
      gapLines({ ...nothing, unread: [{ part: 'validationRules', reason: 'refused' }] }, 'TGT'),
    ).toEqual([
      'target gaps: what TGT holds against the rows, read from its metadata',
      '  nothing found in what could be read',
      '  the validation rules could not be read: refused',
      '  read in 3 request(s) to TGT',
    ]);
  });

  describe('a gap a decision of the run answers', () => {
    /*
     * Run for real with a --config giving a field only the target requires a
     * default, the command said the field BLOCKING — "the run does not write
     * it" — and applied the default to every row on the lines that followed.
     */
    const twoRequired = () =>
      readGaps([node('Account')], {
        targetFields: {
          Account: [
            field('Name'),
            field('Trap_Target_Only__c', { nillable: false }),
            field('Region__c', { nillable: false }),
          ],
        },
        sourceFields: { Account: [field('Name')] },
      });
    const decisions = {
      defaultValues: [{ object: 'Account', field: 'Trap_Target_Only__c', value: 'cloned' }],
    };

    it('says the one a default answers answered by it, no longer blocking, and the other still blocking', async () => {
      const read = await twoRequired();

      const lines = gapLines(read, 'TGT', { decisions });

      expect(lines.slice(1, 4)).toEqual([
        '  Account',
        '    BLOCKING: required field Region__c (string): only the target requires it, and the ' +
          'run does not write it (the source has no such field): every row is refused unless it ' +
          'is given a value',
        '    answered by the run\'s decision: default "cloned" — required field ' +
          'Trap_Target_Only__c (string): only the target requires it, and the run does not ' +
          'write it (the source has no such field): every row is refused unless it is given a value',
      ]);
    });

    it('reads both as the target holds them, for Review to decide from the config it keeps', async () => {
      // Review answers each gap from its own config as the user decides and
      // undoes: handed the gap marked answered, an undone default would have
      // left it unsaid among the gaps that refuse rows. It sends the read its
      // whole config, decisions with it.
      const panelConfig: Pick<ForgeConfig, 'inputMode' | 'defaultValues'> = {
        inputMode: 'soql',
        ...decisions,
      };
      const read = await readGaps(
        [node('Account')],
        {
          targetFields: {
            Account: [field('Name'), field('Trap_Target_Only__c', { nillable: false })],
          },
          sourceFields: { Account: [field('Name')] },
        },
        panelConfig,
      );

      expect(
        ofKind(read, 'required_field_missing').map((g) => [g.field, g.severity, g.decisions]),
      ).toEqual([['Trap_Target_Only__c', 'blocking', ['set_default', 'exclude_object']]]);
      expect(ofKind(read, 'required_field_missing')[0]).not.toHaveProperty('answeredBy');
    });

    it('gives the decision a gap is answered by, for the command to put in its --json', async () => {
      const read = await twoRequired();

      expect(
        gapsWithAnswers(read, decisions)
          .gaps.filter((gap) => gap.kind === 'required_field_missing')
          .map((gap) => [gap.field, gap.answeredBy]),
      ).toEqual([
        ['Region__c', undefined],
        ['Trap_Target_Only__c', 'default "cloned"'],
      ]);
    });
  });
});

describe('gapAnsweredBy', () => {
  /** A gap of `kind`, offering `decisions`, on the account's `field`. */
  const gapOf = (
    kind: ForgeGap['kind'],
    decisions: ForgeGap['decisions'],
    more: Partial<ForgeGap> = {},
  ): ForgeGap => ({
    id: forgeGapId(kind, 'Account', more.field, more.recordType, more.value),
    kind,
    severity: 'blocking',
    source: 'simulation',
    objectApiName: 'Account',
    rows: 2,
    decisions,
    ...more,
  });
  const required = gapOf('required_field_missing', ['set_default', 'exclude_object'], {
    field: 'Region__c',
  });
  const refused = gapOf('picklist_value_refused', ['map_value', 'leave_empty', 'skip_rows'], {
    field: 'Rating',
    value: 'Hot',
    recordType: 'Retail',
  });

  it('answers a gap the user ignored, or of an object the run leaves out, whatever it is', () => {
    expect(gapAnsweredBy(required, { ignoredGaps: [required.id] })).toBe('left as it is');
    // A template keeps the id a gap of a package's record type had before its namespace.
    expect(
      gapAnsweredBy(
        { ...required, id: forgeGapId('record_type_unavailable', 'Case', 'Status', 'ns__Support') },
        { ignoredGaps: [forgeGapId('record_type_unavailable', 'Case', 'Status', 'Support')] },
      ),
    ).toBe('left as it is');
    expect(gapAnsweredBy(required, { excludedObjects: ['Account'] })).toBe(
      'Account left out of the run',
    );
  });

  it('answers a gap of a package’s record type by a decision kept before its namespace', () => {
    const packaged = {
      ...refused,
      id: forgeGapId('picklist_value_refused', 'Account', 'Rating', 'ns__Retail', 'Hot'),
      recordType: 'ns__Retail',
    };

    expect(
      gapAnsweredBy(packaged, {
        skippedRows: [
          {
            object: 'Account',
            gapId: forgeGapId('picklist_value_refused', 'Account', 'Rating', 'Retail', 'Hot'),
          },
        ],
      }),
    ).toBe('these rows held back');
    expect(
      gapAnsweredBy(packaged, {
        picklistValueMappings: [
          { object: 'Account', field: 'Rating', recordType: 'Retail', from: 'Hot', to: 'Warm' },
        ],
      }),
    ).toBe('written as "Warm"');
  });

  it('answers not a package’s gap by the decision of the org’s own gap the same read found', () => {
    // The target holds the org's own Retail and a package's ns__Retail: the
    // entry the user wrote on the first is the id the second had before its
    // namespace, and answered both.
    const own = refused;
    const packaged = {
      ...refused,
      id: forgeGapId('picklist_value_refused', 'Account', 'Rating', 'ns__Retail', 'Hot'),
      recordType: 'ns__Retail',
    };
    const read = { gaps: [own, packaged], unread: [], requests: 1 };
    const decisions = {
      ignoredGaps: [own.id],
      skippedRows: [{ object: 'Account', gapId: own.id }],
    };

    expect(gapAnsweredBy(packaged, decisions, [own.id, packaged.id])).toBeUndefined();
    expect(gapAnsweredBy(own, decisions, [own.id, packaged.id])).toBe('left as it is');
    expect(gapsWithAnswers(read, decisions).gaps.map((gap) => gap.answeredBy)).toEqual([
      'left as it is',
      undefined,
    ]);
    expect(
      gapAnsweredBy(packaged, { skippedRows: decisions.skippedRows }, [own.id, packaged.id]),
    ).toBeUndefined();
  });

  it('answers not a package’s gap by a mapping of the org’s own record type whose gap the same read found', () => {
    // The run writes the mapping of the org's own Retail to its rows alone;
    // the command said the package's gap answered, and its rows went as read.
    const own = refused;
    const packaged = {
      ...refused,
      id: forgeGapId('picklist_value_refused', 'Account', 'Rating', 'ns__Retail', 'Hot'),
      recordType: 'ns__Retail',
    };
    const ownAbsent = gapOf('picklist_value_absent', ['map_value', 'leave_empty'], {
      field: 'Rating',
      value: 'Hot',
      recordType: 'Retail',
    });
    const mapped = (recordType?: string) => ({
      picklistValueMappings: [
        {
          object: 'Account',
          field: 'Rating',
          ...(recordType ? { recordType } : {}),
          from: 'Hot',
          to: 'Warm',
        },
      ],
    });

    expect(gapAnsweredBy(packaged, mapped('Retail'), [own.id, packaged.id])).toBeUndefined();
    expect(gapAnsweredBy(packaged, mapped('Retail'), [ownAbsent.id, packaged.id])).toBeUndefined();
    expect(gapAnsweredBy(own, mapped('Retail'), [own.id, packaged.id])).toBe('written as "Warm"');
    expect(gapAnsweredBy(packaged, mapped(), [own.id, packaged.id])).toBe('written as "Warm"');
    expect(gapAnsweredBy(packaged, mapped('ns__Retail'), [own.id, packaged.id])).toBe(
      'written as "Warm"',
    );
  });

  it('answers an unmapped record type of a package by an ignore kept before its namespace', () => {
    const unmapped = gapOf(
      'record_type_unmapped',
      ['map_record_type', 'exclude_object', 'ignore'],
      {
        field: 'RecordTypeId',
        value: 'ns__Retail',
      },
    );
    const old = forgeGapId('record_type_unmapped', 'Account', 'RecordTypeId', undefined, 'Retail');

    expect(gapAnsweredBy(unmapped, { ignoredGaps: [old] }, [unmapped.id])).toBe('left as it is');
    expect(gapAnsweredBy(unmapped, { ignoredGaps: [old] }, [old, unmapped.id])).toBeUndefined();
  });

  it('answers not an unmapped record type of a package by a mapping of its bare name', () => {
    // A simulation applies such a mapping by the source's record types: to
    // the package's when it alone carries the name, and its gap is not
    // found; to the org's own when both do, and the package's gap left is
    // one the mapping does not answer.
    const unmapped = gapOf(
      'record_type_unmapped',
      ['map_record_type', 'exclude_object', 'ignore'],
      {
        field: 'RecordTypeId',
        value: 'ns__Retail',
      },
    );

    expect(
      gapAnsweredBy(unmapped, {
        recordTypeMappings: [{ object: 'Account', from: 'Retail', to: 'Trade' }],
      }),
    ).toBeUndefined();
  });

  it('answers only with a kind of decision the read offered on the gap', () => {
    // A default given to a field does not answer a value of it the target refuses.
    const byDefault = { defaultValues: [{ object: 'Account', field: 'Rating', value: 'Cold' }] };
    expect(gapAnsweredBy(refused, byDefault)).toBeUndefined();
    expect(
      gapAnsweredBy(required, { fieldExclusions: { Account: ['Region__c'] } }),
    ).toBeUndefined();
    expect(
      gapAnsweredBy(required, { truncateFields: [{ object: 'Account', field: 'Region__c' }] }),
    ).toBeUndefined();
    expect(
      gapAnsweredBy(required, {
        defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
      }),
    ).toBe('default "EMEA"');
  });

  it("maps a value by its record type's mapping before the one for every record type", () => {
    const mapping = (recordType: string | undefined, to: string | null) => ({
      object: 'Account',
      field: 'Rating',
      from: 'Hot',
      to,
      ...(recordType ? { recordType } : {}),
    });

    expect(
      gapAnsweredBy(refused, {
        picklistValueMappings: [mapping(undefined, 'Cold'), mapping('Retail', 'Warm')],
      }),
    ).toBe('written as "Warm"');
    expect(gapAnsweredBy(refused, { picklistValueMappings: [mapping(undefined, null)] })).toBe(
      'the field left empty in these rows',
    );
    expect(
      gapAnsweredBy(refused, { picklistValueMappings: [mapping('Trade', 'Warm')] }),
    ).toBeUndefined();
    expect(
      gapAnsweredBy(refused, { skippedRows: [{ object: 'Account', gapId: refused.id }] }),
    ).toBe('these rows held back');
  });

  it('maps a record type, and cuts or leaves out a field, where the gap offers it', () => {
    const recordType = gapOf('record_type_unmapped', ['map_record_type'], { value: 'Retail' });
    const tooLong = gapOf('value_too_long', ['truncate', 'leave_empty'], { field: 'Notes__c' });

    expect(
      gapAnsweredBy(recordType, {
        recordTypeMappings: [{ object: 'Account', from: 'Retail', to: 'Trade' }],
      }),
    ).toBe('written as record type Trade');
    expect(
      gapAnsweredBy(recordType, {
        recordTypeMappings: [{ object: 'Account', from: 'Retail', to: null }],
      }),
    ).toBe("written with the object's default record type");
    expect(
      gapAnsweredBy(tooLong, { truncateFields: [{ object: 'Account', field: 'Notes__c' }] }),
    ).toBe("cut to the field's length");
    expect(gapAnsweredBy(tooLong, { fieldExclusions: { Account: ['Notes__c'] } })).toBe(
      'the field left out of the rows',
    );
    expect(gapAnsweredBy(tooLong, {})).toBeUndefined();
  });
});
