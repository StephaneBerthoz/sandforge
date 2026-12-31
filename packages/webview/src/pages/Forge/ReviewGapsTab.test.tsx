import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within, renderHook, act } from '@testing-library/react';
import type { ForgeConfig, ForgeGap, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { forgeGapId } from '@sandforge/shared';
import '../../i18n';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { useForgeStore } from '../../stores/useForgeStore';
import { ReviewGapsTab, useUndecidedBlockingGaps } from './ReviewGapsTab';

vi.mock('../../bridge/sendBridgeMessage', () => ({ sendBridgeMessage: vi.fn(() => 'req-1') }));
// The button itself, watched: what it is handed is what the tab copies.
vi.mock('../../components/ui/AdminCopy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/ui/AdminCopy')>();
  return { ...actual, AdminCopy: vi.fn(actual.AdminCopy) };
});

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

function node(objectApiName: string, overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 10,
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
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
    ...overrides,
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account'), node('Case'), node('Contact')],
  edges: [],
  totalRecords: 30,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const REFUSED: ForgeGap = {
  id: forgeGapId('picklist_value_refused', 'Case', 'Reason__c', 'Claim', 'Other'),
  kind: 'picklist_value_refused',
  severity: 'blocking',
  source: 'simulation',
  objectApiName: 'Case',
  field: 'Reason__c',
  recordType: 'Claim',
  value: 'Other',
  rows: 12,
  detail: { allowedValues: ['General', 'Billing'], replacement: 'General' },
  decisions: ['map_value', 'leave_empty', 'exclude_object', 'ignore'],
  defaultDecision: 'map_value',
};

const REQUIRED: ForgeGap = {
  id: forgeGapId('required_field_missing', 'Account', 'Region__c'),
  kind: 'required_field_missing',
  severity: 'blocking',
  source: 'metadata',
  objectApiName: 'Account',
  field: 'Region__c',
  rows: 0,
  decisions: ['set_default', 'exclude_object'],
};

const TOO_LONG: ForgeGap = {
  id: forgeGapId('value_too_long', 'Contact', 'Description'),
  kind: 'value_too_long',
  severity: 'warning',
  source: 'simulation',
  objectApiName: 'Contact',
  field: 'Description',
  rows: 3,
  decisions: ['truncate', 'ignore'],
};

const UNMAPPED: ForgeGap = {
  id: forgeGapId('record_type_unmapped', 'Case', undefined, undefined, 'Old_RT'),
  kind: 'record_type_unmapped',
  severity: 'blocking',
  source: 'simulation',
  objectApiName: 'Case',
  value: 'Old_RT',
  rows: 5,
  detail: { targetRecordTypes: ['Claim', 'Support'] },
  decisions: ['map_record_type', 'ignore'],
};

/**
 * What the extension's simulation finds of two unique fields of a contact
 * whose values the target holds, the first one written by the run, the other
 * as read: its own code, as this package imports none of it (a path given to
 * `importActual` is followed as it runs, not by the types).
 */
async function simulatedCollisions(): Promise<ForgeGap[]> {
  type Found = Omit<ForgeGap, 'id' | 'source'>;
  const forge = '../../../../extension/src/modules/forge';
  const { collisionGapOf } = await vi.importActual<{
    collisionGapOf: (
      objectApiName: string,
      field: string,
      found: { rows: number; colliding: number },
      written: ReadonlySet<string>,
    ) => Found;
  }>(`${forge}/uniquePersonalFields.ts`);
  const { SimulationGaps } = await vi.importActual<{
    SimulationGaps: new () => { add(found: Found): void; list(ignored: Set<string>): ForgeGap[] };
  }>(`${forge}/stages/SimulationGaps.ts`);
  const gaps = new SimulationGaps();
  const written = new Set(['Customer_SSN__c']);
  gaps.add(collisionGapOf('Contact', 'Badge__c', { rows: 2, colliding: 2 }, written));
  gaps.add(collisionGapOf('Contact', 'Customer_SSN__c', { rows: 3, colliding: 3 }, written));
  return gaps.list(new Set());
}

/** The gap's item on the tab. */
function item(gap: ForgeGap): HTMLElement {
  return screen.getByTestId(`gap-${gap.id}`);
}

describe('ReviewGapsTab', () => {
  beforeEach(() => {
    useForgeStore.getState().reset();
    useForgeStore.getState().setConfig(CONFIG);
    useForgeStore.getState().setGraph(GRAPH);
  });

  describe('before and after a read', () => {
    it('says nothing was read yet, pointing at the simulation and the rehearsal', () => {
      render(<ReviewGapsTab />);
      expect(screen.getByTestId('gaps-not-read').textContent).toBe(
        'Nothing has been read yet. Simulate the run, or rehearse it, to find what the target would refuse or change in its rows.',
      );
      expect(screen.queryByTestId('gaps-none')).toBeNull();
    });

    it('tells a read that found nothing from one not made, naming the read', () => {
      act(() => useForgeStore.getState().setGaps('metadata', []));
      render(<ReviewGapsTab />);

      expect(screen.queryByTestId('gaps-not-read')).toBeNull();
      expect(screen.getByTestId('gaps-read').textContent).toBe("Read: the target's metadata.");
      expect(screen.getByTestId('gaps-none').textContent).toBe(
        'What was read holds nothing against these rows.',
      );
    });

    it('says what a read could not read, with its reason', () => {
      act(() =>
        useForgeStore
          .getState()
          .setGaps('metadata', [], [{ part: 'apiBudget', reason: 'INSUFFICIENT_ACCESS' }]),
      );
      render(<ReviewGapsTab />);

      expect(screen.getByTestId('gaps-unread').textContent).toContain(
        "Not read by the target's metadata: the daily API requests left — INSUFFICIENT_ACCESS",
      );
      expect(screen.getByTestId('gaps-unread').textContent).toContain('INSUFFICIENT_ACCESS');
    });
  });

  describe('the gaps', () => {
    beforeEach(() => {
      useForgeStore.getState().setGaps('metadata', [REQUIRED]);
      useForgeStore.getState().setGaps('simulation', [REFUSED, TOO_LONG, UNMAPPED]);
    });

    it('groups them by severity, then by object, the gravest first', () => {
      render(<ReviewGapsTab />);
      const blocking = screen.getByTestId('gaps-severity-blocking');

      expect(within(blocking).getByRole('heading', { level: 3 }).textContent).toBe(
        'Will refuse rows (3)',
      );
      expect(
        within(blocking)
          .getAllByRole('heading', { level: 4 })
          .map((h) => h.textContent),
      ).toEqual(['Account', 'Case']);
      expect(within(screen.getByTestId('gaps-severity-warning')).getByText('Contact')).toBeTruthy();
    });

    it('says beside how many will refuse rows how many of them are decided', () => {
      useForgeStore.getState().decideGap(REFUSED, { kind: 'ignore' });
      render(<ReviewGapsTab />);
      const { result } = renderHook(() => useUndecidedBlockingGaps());

      expect(result.current).toBe(2);
      expect(
        within(screen.getByTestId('gaps-severity-blocking')).getByRole('heading', { level: 3 })
          .textContent,
      ).toBe('Will refuse rows (3, 1 decided)');
    });

    it('says what a gap is, where it was found, its rows, its detail and what the run does left undecided', () => {
      render(<ReviewGapsTab />);
      const refused = item(REFUSED);

      expect(within(refused).getByText('Picklist value the record type refuses')).toBeTruthy();
      expect(within(refused).getByTestId('gap-subject').textContent).toBe(
        'Case.Reason__c · record type Claim · value “Other”',
      );
      expect(within(refused).getByTestId('gap-rows').textContent).toBe('12 rows');
      expect(within(refused).getByTestId('gap-detail').textContent).toBe(
        'Allowed valuesGeneral, BillingReplaced byGeneral',
      );
      expect(within(refused).getByTestId('gap-source').textContent).toBe('Found by the simulation');
      expect(within(refused).getByTestId('gap-default').textContent).toBe(
        'If nothing is decided: another value is written.',
      );
      // Read from metadata alone, a gap counts no row.
      expect(within(item(REQUIRED)).queryByTestId('gap-rows')).toBeNull();
    });

    it('names under a rule the permission set that keeps it quiet, with the command that assigns it', () => {
      const rule: ForgeGap = {
        id: forgeGapId('validation_rule', 'Contact', 'Email', undefined, 'Email_Required'),
        kind: 'validation_rule',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Email',
        value: 'Email_Required',
        rows: 0,
        detail: {
          rule: 'Email_Required',
          bypasses: ['$Permission.Bypass_VR'],
          assign: ['Bypass_VR=Bypass,Admin_Tools'],
        },
        decisions: ['leave_empty', 'ignore'],
      };
      act(() => useForgeStore.getState().setGaps('metadata', [REQUIRED, rule]));
      const { rerender } = render(
        <ReviewGapsTab target={{ alias: 'TGT', username: 'loader@example.com' }} />,
      );
      const gap = item(rule);

      expect(within(gap).getByTestId('bypass-assistant-Bypass_VR').textContent).toContain(
        'Bypass is the smallest permission set of the target org that holds Bypass_VR.',
      );
      expect(within(gap).getByTestId('bypass-assistant-command').textContent).toBe(
        'sf org assign permset --name Bypass --target-org TGT --on-behalf-of loader@example.com',
      );
      // Said once, in its own words: the entry is not repeated as a raw detail.
      expect(within(gap).getByTestId('gap-detail').textContent).not.toContain('assign');
      expect(within(item(REQUIRED)).queryByTestId('bypass-assistant')).toBeNull();

      // Without the org's alias and user, the permission set is named and no command shown.
      rerender(<ReviewGapsTab />);
      expect(within(item(rule)).getByTestId('bypass-assistant-Bypass_VR')).toBeTruthy();
      expect(within(item(rule)).queryByTestId('bypass-assistant-command')).toBeNull();
    });

    describe('a rule the mute lifts', () => {
      // On the trap org's shape, the set the mute assigns for a flow grants
      // the permission Email_Required tests as well: the contacts it refuses
      // go in whole. The clone's lines said the mute lifts it; the tab said
      // the rule may refuse them, the field left empty, and the command that
      // assigns the set.
      const RULE: ForgeGap = {
        id: forgeGapId('validation_rule', 'Contact', 'Email', undefined, 'Email_Required'),
        kind: 'validation_rule',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Email',
        value: 'Email_Required',
        rows: 0,
        detail: {
          rule: 'Email_Required',
          bypasses: ['$Permission.Skip_Rules'],
          assign: ['Skip_Rules=Data_Load'],
        },
        decisions: ['leave_empty', 'ignore'],
        defaultDecision: 'leave_empty',
      };
      const LIFTS = {
        objectApiName: 'Contact',
        kind: 'validationRule' as const,
        name: 'Email_Required',
        permission: 'Skip_Rules',
        permissionSet: 'Data_Load',
      };
      const TARGET = { alias: 'TGT', username: 'loader@example.com' };

      it('says the mute lifts it in the words of the command line, among the gaps that refuse nothing', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [RULE]));
        render(<ReviewGapsTab target={TARGET} lifted={[LIFTS]} />);
        const gap = item(RULE);

        expect(within(gap).getByTestId('gap-lifted').textContent).toBe(
          'The mute lifts it (Skip_Rules, in Data_Load).',
        );
        // Its rows go in whole, and the mute assigns the set for the run.
        expect(within(gap).queryByTestId('gap-default')).toBeNull();
        expect(within(gap).queryByTestId('bypass-assistant')).toBeNull();
        expect(
          within(screen.getByTestId('gaps-severity-info')).getByTestId(`gap-${RULE.id}`),
        ).toBeTruthy();
        expect(
          within(screen.getByTestId('gaps-severity-warning')).queryByTestId(`gap-${RULE.id}`),
        ).toBeNull();
      });

      it('says nothing of the mute for a rule it does not lift, nor once it is not ticked', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [RULE]));
        const { rerender } = render(
          <ReviewGapsTab target={TARGET} lifted={[{ ...LIFTS, name: 'Phone_Format' }]} />,
        );
        const said = (): void => {
          const gap = item(RULE);
          expect(within(gap).queryByTestId('gap-lifted')).toBeNull();
          expect(within(gap).getByTestId('gap-default').textContent).toBe(
            'If nothing is decided: the field is left empty.',
          );
          expect(within(gap).getByTestId('bypass-assistant-command').textContent).toBe(
            'sf org assign permset --name Data_Load --target-org TGT --on-behalf-of loader@example.com',
          );
          expect(
            within(screen.getByTestId('gaps-severity-warning')).getByTestId(`gap-${RULE.id}`),
          ).toBeTruthy();
        };
        said();

        rerender(<ReviewGapsTab target={TARGET} />);
        said();
      });
    });

    describe('reading the target again', () => {
      // The tab showed what Review read as it opened: a bypass assigned with
      // the command it copied showed as not held until Review opened again.
      const RULE: ForgeGap = {
        id: forgeGapId('validation_rule', 'Contact', 'Email', undefined, 'Email_Required'),
        kind: 'validation_rule',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Email',
        value: 'Email_Required',
        rows: 0,
        detail: {
          rule: 'Email_Required',
          bypasses: ['$Permission.Bypass_VR'],
          assign: ['Bypass_VR=Bypass'],
        },
        decisions: ['leave_empty', 'ignore'],
      };
      const TARGET = { alias: 'TGT', username: 'loader@example.com' };

      it('offers it under the command that assigns the bypass, and asks for it', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [RULE]));
        const onReadAgain = vi.fn();
        render(<ReviewGapsTab target={TARGET} onReadAgain={onReadAgain} />);

        const assistant = within(item(RULE)).getByTestId('bypass-assistant');
        expect(assistant.textContent).toContain(
          'Once the command has run, read the target org again: the bypass then shows as held.',
        );
        const readAgain = within(assistant).getByTestId('bypass-assistant-read-again');
        expect(readAgain.textContent).toBe('Read the target org again');
        fireEvent.click(readAgain);

        expect(onReadAgain).toHaveBeenCalledTimes(1);
      });

      it('says it is reading while the read is on its way, keeps the gap shown, and asks nothing more meanwhile', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [RULE]));
        const onReadAgain = vi.fn();
        render(<ReviewGapsTab target={TARGET} onReadAgain={onReadAgain} readingAgain />);

        const readAgain = within(item(RULE)).getByTestId('bypass-assistant-read-again');
        expect(readAgain.textContent).toBe('Reading again…');
        expect(readAgain.getAttribute('aria-busy')).toBe('true');
        fireEvent.click(readAgain);
        expect(onReadAgain).not.toHaveBeenCalled();
        expect(within(item(RULE)).getByTestId('bypass-assistant-command')).toBeTruthy();
      });

      it('shows the rule kept quiet once the read finds the bypass held', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [RULE]));
        render(<ReviewGapsTab target={TARGET} onReadAgain={vi.fn()} />);

        // What the read answers once the permission set is assigned.
        act(() =>
          useForgeStore.getState().setGaps('metadata', [
            {
              ...RULE,
              severity: 'info',
              detail: {
                rule: 'Email_Required',
                bypasses: ['$Permission.Bypass_VR'],
                heldBypasses: ['Bypass_VR'],
              },
            },
          ]),
        );

        expect(within(item(RULE)).queryByTestId('bypass-assistant')).toBeNull();
        expect(
          within(screen.getByTestId('gaps-severity-info')).getByTestId(`gap-${RULE.id}`),
        ).toBeTruthy();
        expect(
          within(screen.getByTestId('gaps-severity-warning')).queryByTestId(`gap-${RULE.id}`),
        ).toBeNull();
      });

      it('offers nothing when nobody can ask for the read', () => {
        act(() => useForgeStore.getState().setGaps('metadata', [RULE]));
        render(<ReviewGapsTab target={TARGET} />);

        expect(screen.queryByTestId('bypass-assistant-read-again')).toBeNull();
      });
    });

    it('names an object the target user may not create, and leaves it out in one click', () => {
      // Nothing said it before Execute, which wrote the objects before it,
      // then skipped it.
      const closed: ForgeGap = {
        id: forgeGapId('object_not_createable', 'Case'),
        kind: 'object_not_createable',
        severity: 'blocking',
        source: 'metadata',
        objectApiName: 'Case',
        rows: 0,
        decisions: ['exclude_object'],
      };
      act(() => useForgeStore.getState().setGaps('metadata', [closed]));
      render(<ReviewGapsTab />);

      expect(
        within(item(closed)).getByText(
          'Object the user the clone writes as may not create in the target',
        ),
      ).toBeTruthy();
      fireEvent.click(within(item(closed)).getByTestId('gap-exclude-object'));
      expect(useForgeStore.getState().config?.excludedObjects).toEqual(['Case']);
    });

    it('asks again of a package’s record type a decision kept under the bare name of the org’s own, which has no gap', () => {
      // The simulation says the source's own Retail carries the package's
      // name too: the run takes an ignore kept before namespaces under the
      // bare name for the org's own. The tab said the package's gap "left as
      // it is" and Execute no longer asked.
      const unmapped: ForgeGap = {
        id: forgeGapId('record_type_unmapped', 'Case', 'RecordTypeId', undefined, 'ns__Retail'),
        kind: 'record_type_unmapped',
        severity: 'blocking',
        source: 'simulation',
        objectApiName: 'Case',
        field: 'RecordTypeId',
        value: 'ns__Retail',
        rows: 1,
        detail: { mapTo: ['Claim', 'Retail'], sameDeveloperName: ['Retail'] },
        decisions: ['map_record_type', 'exclude_object', 'ignore'],
      };
      const old = forgeGapId('record_type_unmapped', 'Case', 'RecordTypeId', undefined, 'Retail');
      act(() => {
        useForgeStore.getState().setConfig({ ...CONFIG, ignoredGaps: [old] });
        useForgeStore.getState().setGaps('metadata', []);
        useForgeStore.getState().setGaps('simulation', [unmapped]);
      });
      render(<ReviewGapsTab />);
      const gap = item(unmapped);

      expect(within(gap).queryByTestId('gap-decided')).toBeNull();
      expect(within(gap).getByTestId('gap-decisions')).toBeTruthy();
      expect(renderHook(() => useUndecidedBlockingGaps()).result.current).toBe(1);
      // What the run read of the source's record types decides; it is no
      // detail of the gap the reader is given under a name of the code.
      expect(within(gap).getByTestId('gap-detail').textContent).toBe(
        'Target record typesClaim, Retail',
      );
    });

    it('says an object no user can create the platform’s, asked of nobody before Execute', () => {
      // A calendar the clone reached was said blocking, the admin asked to
      // grant a Create no user can be granted.
      const platform: ForgeGap = {
        id: forgeGapId('object_platform_only', 'Calendar'),
        kind: 'object_platform_only',
        severity: 'info',
        source: 'metadata',
        objectApiName: 'Calendar',
        rows: 0,
        decisions: ['exclude_object'],
      };
      act(() => {
        useForgeStore.getState().setGaps('metadata', [platform]);
        useForgeStore.getState().setGaps('simulation', []);
      });
      render(<ReviewGapsTab />);

      expect(
        within(item(platform)).getByText(
          'Object no user can create in the target: the platform writes its records, Execute skips it',
        ),
      ).toBeTruthy();
      expect(renderHook(() => useUndecidedBlockingGaps()).result.current).toBe(0);
    });

    it('says a report no user can create left out without asking anything, and asks Edit on the opportunity for its products', () => {
      // The dry run of a clone said Report BLOCKING and asked to tick Create
      // on it, and on an opportunity's products, which no Object Settings
      // page holds.
      const setup: ForgeGap = {
        id: forgeGapId('object_setup_only', 'Report'),
        kind: 'object_setup_only',
        severity: 'info',
        source: 'metadata',
        objectApiName: 'Report',
        rows: 0,
        decisions: ['exclude_object'],
      };
      const products: ForgeGap = {
        id: forgeGapId('object_through_parent', 'OpportunityLineItem'),
        kind: 'object_through_parent',
        severity: 'blocking',
        source: 'metadata',
        objectApiName: 'OpportunityLineItem',
        rows: 0,
        detail: { editOn: ['Opportunity'] },
        decisions: ['exclude_object'],
      };
      act(() => {
        useForgeStore.getState().setGaps('metadata', [setup, products]);
        useForgeStore.getState().setGaps('simulation', []);
      });
      render(<ReviewGapsTab />);

      expect(
        within(item(setup)).getByText(
          "Object no user can create in the target, not even with Modify All Data: setup or the platform's own, Execute skips it",
        ),
      ).toBeTruthy();
      expect(within(item(products)).getByTestId('gap-detail').textContent).toBe(
        'Edit needed onOpportunity',
      );
      const admin = screen.getByTestId('gaps-admin-text').textContent ?? '';
      expect(admin).toContain(
        'Give the user SandForge writes as Read and Edit on Opportunity, which ' +
          'OpportunityLineItem hangs from (Setup > their profile or a permission set > Object ' +
          'Settings > Opportunity).',
      );
      expect(admin).not.toContain('Create on');
      expect(admin).not.toContain('Report');
      expect(renderHook(() => useUndecidedBlockingGaps()).result.current).toBe(1);
    });

    it('names in its own words the email and phone fields a rule reads, which the run writes unreachable', () => {
      const format: ForgeGap = {
        id: forgeGapId('validation_rule', 'Contact', 'Email', undefined, 'Email_Format'),
        kind: 'validation_rule',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        field: 'Email',
        rows: 0,
        detail: { rule: 'Email_Format', readsUnreachable: ['Email'] },
        decisions: ['leave_empty', 'ignore'],
      };
      act(() => {
        useForgeStore.getState().setGaps('metadata', [format]);
        useForgeStore.getState().setGaps('simulation', []);
      });
      render(<ReviewGapsTab />);

      const detail = within(item(format)).getByTestId('gap-detail').textContent ?? '';
      expect(detail).toContain(
        'Reads what the run writes unreachable (refused, a record goes again with an address ' +
          'under .test or the phone in another layout of the same fictional number, then ' +
          'without the field, unless the target org requires it)Email',
      );
      expect(detail).not.toContain('readsUnreachable');
    });

    it('says the other forms the run writes first, and the field left out last, in one sentence', () => {
      const refusal = (detail: ForgeGap['detail']): ForgeGap => ({
        id: forgeGapId('rehearsal_refusal', 'Contact', 'Email', undefined, 'RULE'),
        kind: 'rehearsal_refusal',
        severity: 'warning',
        source: 'rehearsal',
        objectApiName: 'Contact',
        field: 'Email',
        value: 'RULE',
        rows: 1,
        detail,
        decisions: ['leave_empty', 'ignore'],
      });
      const sentencesOf = (gap: ForgeGap): Array<string | null> => {
        act(() => {
          useForgeStore.getState().setGaps('metadata', [gap]);
          useForgeStore.getState().setGaps('simulation', []);
        });
        const { unmount } = render(<ReviewGapsTab />);
        const said = within(item(gap))
          .getAllByTestId('gap-detail-sentence')
          .map((sentence) => sentence.textContent);
        unmount();
        return said;
      };

      expect(sentencesOf(refusal({ otherFormsFirst: true, writtenWithoutTheField: true }))).toEqual(
        [
          'The run first writes the row again with the address under .test, or the phone in ' +
            'another layout of the same fictional number, then without the field if each is refused',
        ],
      );
      expect(sentencesOf(refusal({ writtenWithoutTheField: true }))).toEqual([
        'The run writes the row again without the field',
      ]);
    });

    it('maps a refused value in one pick, shows it chosen, and takes it back', () => {
      render(<ReviewGapsTab />);
      fireEvent.change(within(item(REFUSED)).getByTestId('gap-map-value'), {
        target: { value: 'Billing' },
      });

      expect(useForgeStore.getState().config?.picklistValueMappings).toEqual([
        { object: 'Case', field: 'Reason__c', recordType: 'Claim', from: 'Other', to: 'Billing' },
      ]);
      expect(within(item(REFUSED)).getByTestId('gap-decided').textContent).toBe(
        'Decided: written as “Billing”',
      );
      const undo = within(item(REFUSED)).getByTestId('gap-undo');
      expect(document.activeElement).toBe(undo);

      fireEvent.click(undo);
      expect(useForgeStore.getState().config).not.toHaveProperty('picklistValueMappings');
      expect(within(item(REFUSED)).getByTestId('gap-decisions')).toBe(document.activeElement);
    });

    it('leaves a refused value empty in its rows', () => {
      render(<ReviewGapsTab />);
      fireEvent.click(within(item(REFUSED)).getByTestId('gap-leave-empty'));

      expect(useForgeStore.getState().config?.picklistValueMappings?.[0].to).toBeNull();
      expect(within(item(REFUSED)).getByTestId('gap-decided').textContent).toBe(
        'Decided: the field left empty in these rows',
      );
    });

    it('holds back the rows of a value where the read offers it, and lists it kept once its gap goes', () => {
      const skippable: ForgeGap = { ...REFUSED, decisions: [...REFUSED.decisions, 'skip_rows'] };
      act(() => useForgeStore.getState().setGaps('simulation', [skippable]));
      render(<ReviewGapsTab />);
      // Not offered on a gap whose read does not offer it.
      expect(within(item(REQUIRED)).queryByTestId('gap-skip-rows')).toBeNull();

      fireEvent.click(within(item(skippable)).getByTestId('gap-skip-rows'));

      expect(useForgeStore.getState().config?.skippedRows).toEqual([
        { object: 'Case', gapId: REFUSED.id },
      ]);
      expect(within(item(skippable)).getByTestId('gap-decided').textContent).toBe(
        'Decided: these rows held back',
      );

      act(() => useForgeStore.getState().setGaps('simulation', []));
      expect(screen.getByTestId('gaps-kept-decisions').textContent).toContain(
        'Picklist value the record type refuses · Case · Reason__c · Claim · Other: rows held back',
      );
    });

    it('gives a required field the default value typed', () => {
      render(<ReviewGapsTab />);
      const required = item(REQUIRED);
      expect((within(required).getByTestId('gap-set-default') as HTMLButtonElement).disabled).toBe(
        true,
      );
      fireEvent.change(within(required).getByTestId('gap-default-value'), {
        target: { value: 'EMEA' },
      });
      fireEvent.click(within(required).getByTestId('gap-set-default'));

      expect(useForgeStore.getState().config?.defaultValues).toEqual([
        { object: 'Account', field: 'Region__c', value: 'EMEA' },
      ]);
    });

    it('cuts a text to its field, and ignores a gap', () => {
      render(<ReviewGapsTab />);
      fireEvent.click(within(item(TOO_LONG)).getByTestId('gap-truncate'));
      fireEvent.click(within(item(UNMAPPED)).getByTestId('gap-ignore'));

      expect(useForgeStore.getState().config?.truncateFields).toEqual([
        { object: 'Contact', field: 'Description' },
      ]);
      expect(useForgeStore.getState().config?.ignoredGaps).toEqual([UNMAPPED.id]);
    });

    it('maps a record type to one of the target’s, or to the object’s default', () => {
      render(<ReviewGapsTab />);
      fireEvent.change(within(item(UNMAPPED)).getByTestId('gap-map-record-type'), {
        target: { value: 'Support' },
      });
      expect(useForgeStore.getState().config?.recordTypeMappings).toEqual([
        { object: 'Case', from: 'Old_RT', to: 'Support' },
      ]);

      fireEvent.click(within(item(UNMAPPED)).getByTestId('gap-undo'));
      fireEvent.change(within(item(UNMAPPED)).getByTestId('gap-map-record-type'), {
        target: { value: '*' },
      });
      expect(useForgeStore.getState().config?.recordTypeMappings).toEqual([
        { object: 'Case', from: 'Old_RT', to: null },
      ]);
    });

    it('leaves the object out with its box, hides its gaps and lists the exclusion to take back', () => {
      render(<ReviewGapsTab />);
      fireEvent.click(within(item(REQUIRED)).getByTestId('gap-exclude-object'));

      const state = useForgeStore.getState();
      expect(state.config?.excludedObjects).toEqual(['Account']);
      expect(state.graph?.nodes[0]).toMatchObject({ included: false, leftOutByUser: true });
      expect(screen.queryByTestId(`gap-${REQUIRED.id}`)).toBeNull();
      const kept = screen.getByTestId('gaps-kept-decisions');
      expect(kept.textContent).toContain('Account: left out of the run');
      expect(document.activeElement).toBe(within(kept).getByRole('heading'));

      fireEvent.click(within(kept).getByTestId('gaps-kept-undo'));
      expect(useForgeStore.getState().graph?.nodes[0].included).toBe(true);
      expect(item(REQUIRED)).toBeTruthy();
    });

    it('hides the gaps of an object the user unticked on the graph', () => {
      act(() => useForgeStore.getState().toggleNodeIncluded('Contact'));
      render(<ReviewGapsTab />);

      expect(screen.queryByTestId(`gap-${TOO_LONG.id}`)).toBeNull();
    });

    it('shows a template’s decisions as taken on the gaps they answer, and lists the others', () => {
      act(() =>
        useForgeStore.getState().setConfig({
          ...CONFIG,
          picklistValueMappings: [
            {
              object: 'Case',
              field: 'Reason__c',
              recordType: 'Claim',
              from: 'Other',
              to: 'General',
            },
            { object: 'Lead', field: 'Source__c', from: 'Fair', to: null },
          ],
        }),
      );
      act(() => useForgeStore.getState().setGaps('simulation', [REFUSED]));
      render(<ReviewGapsTab />);

      expect(within(item(REFUSED)).getByTestId('gap-decided').textContent).toBe(
        'Decided: written as “General”',
      );
      expect(screen.getByTestId('gaps-kept-decisions').textContent).toContain(
        'Lead.Source__c: “Fair” left empty',
      );
    });
  });

  describe('the badge', () => {
    it('counts the blocking gaps no decision answers yet, of the objects the run writes', () => {
      useForgeStore.getState().setGaps('simulation', [REFUSED, UNMAPPED, TOO_LONG]);
      const { result } = renderHook(() => useUndecidedBlockingGaps());
      expect(result.current).toBe(2);

      act(() => useForgeStore.getState().decideGap(REFUSED, { kind: 'ignore' }));
      expect(result.current).toBe(1);

      act(() => useForgeStore.getState().toggleNodeIncluded('Case'));
      expect(result.current).toBe(0);
    });

    it('asks about the unique values a run anonymizes that the target holds, whose rows it refuses', async () => {
      // The gap the extension's own dry run finds, not one written here: the
      // rows are refused, never linked to the record holding the value, and
      // the run takes no decision of its own. A warning the run went on
      // through by default said nothing of the rows it lost.
      const [anonymized, linked] = await simulatedCollisions();
      expect(anonymized).toMatchObject({
        id: forgeGapId('unique_value_collision', 'Contact', 'Customer_SSN__c'),
        rows: 3,
      });
      useForgeStore.getState().setGaps('simulation', [anonymized, linked]);
      const { result } = renderHook(() => useUndecidedBlockingGaps());
      render(<ReviewGapsTab />);

      expect(result.current).toBe(1);
      const blocking = screen.getByTestId('gaps-severity-blocking');
      expect(within(blocking).getByRole('heading', { level: 3 }).textContent).toBe(
        'Will refuse rows (1)',
      );
      expect(
        within(item(anonymized)).getByText('Unique value the target already holds'),
      ).toBeTruthy();
      expect(within(item(anonymized)).queryByTestId('gap-default')).toBeNull();
      // Beside it, the one whose rows the run links: a warning, not asked about.
      expect(within(blocking).queryByTestId(`gap-${linked.id}`)).toBeNull();
      expect(
        within(screen.getByTestId('gaps-severity-warning')).getByTestId(`gap-${linked.id}`),
      ).toBeTruthy();
    });
  });

  describe("the list for the target's admin", () => {
    /** A picklist value the target's field does not hold, for the record type its rows go in with. */
    const NOT_IN_TARGET: ForgeGap = {
      id: forgeGapId('picklist_value_refused', 'Case', 'Origin', 'Claim', 'Fax'),
      kind: 'picklist_value_refused',
      severity: 'warning',
      source: 'simulation',
      objectApiName: 'Case',
      field: 'Origin',
      recordType: 'Claim',
      value: 'Fax',
      rows: 2,
      detail: { reason: 'not-in-target' },
      decisions: ['map_value', 'ignore'],
    };

    it('lists, by object and record type, what the target would need changed, and copies it', async () => {
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      useForgeStore.getState().setGaps('metadata', [REQUIRED]);
      useForgeStore.getState().setGaps('simulation', [NOT_IN_TARGET, TOO_LONG, UNMAPPED]);
      render(<ReviewGapsTab />);

      const admin = screen.getByTestId('gaps-admin');
      expect(within(admin).getByRole('heading', { level: 3 }).textContent).toBe(
        "For the target's admin",
      );
      expect(within(admin).getByTestId('gaps-admin-list').textContent).toContain(
        'Show the 4 changes',
      );
      const expected = [
        'Changes to make in the Setup of the target org for the records SandForge clones to go in as they are:',
        '',
        'Account',
        '- Region__c: make it optional, or give it a default value (Setup > Object Manager > Account > Fields & Relationships > Region__c).',
        '',
        'Case',
        '- Create record type Old_RT (Setup > Object Manager > Case > Record Types > New). (5 rows)',
        '',
        'Case, record type Claim',
        '- Origin: add or activate the value “Fax”, then select it for record type Claim (Setup > Object Manager > Case > Fields & Relationships > Origin > Values, then Record Types > Claim). (2 rows)',
        '',
        'Contact',
        // No longest value measured: the field is said to be lengthened, to no number.
        '- Description: make it longer, to hold the longest value the rows carry (Setup > Object Manager > Contact > Fields & Relationships > Description). (3 rows)',
      ].join('\n');
      expect(within(admin).getByTestId('gaps-admin-text').textContent).toBe(expected);

      await act(async () => {
        fireEvent.click(within(admin).getByTestId('gaps-admin-copy'));
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith(expected);
      expect(within(admin).getByTestId('gaps-admin-copied').textContent).toBe('Copied');
    });

    it("copies the list with the button every copy for an admin is made with, in the tab's own ids", () => {
      // The tab kept a copy button of its own, the one Seed, Autopilot, Frozen
      // and the Plan and Metadata tabs share written out again beside it.
      vi.mocked(AdminCopy).mockClear();
      useForgeStore.getState().setGaps('metadata', [REQUIRED]);
      render(<ReviewGapsTab />);

      const text = screen.getByTestId('gaps-admin-text').textContent;
      const drawn = vi.mocked(AdminCopy).mock.calls.map(([props]) => props);
      expect(drawn.at(-1)).toEqual({
        text,
        testId: 'gaps-admin-copy',
        statusTestId: 'gaps-admin-copied',
      });
      expect(screen.getByTestId('gaps-admin-copy').textContent).toBe("Copy for the target's admin");
    });

    it('asks for the package of a record type only its package can bring', () => {
      useForgeStore.getState().setGaps('simulation', [
        {
          ...UNMAPPED,
          id: forgeGapId('record_type_unmapped', 'Case', undefined, undefined, 'ns__Retail'),
          value: 'ns__Retail',
        },
      ]);
      render(<ReviewGapsTab />);

      const list = screen.getByTestId('gaps-admin').textContent;
      expect(list).toContain(
        'Install or upgrade the package with namespace ns in the target: record type ns__Retail comes with it, and Setup cannot create it.',
      );
      expect(list).not.toContain('Create record type');
    });

    it('is absent when no gap asks a change of the target, or its object is left out', () => {
      useForgeStore.getState().setGaps('simulation', [TOO_LONG]);
      const { unmount } = render(<ReviewGapsTab />);
      // A text longer than its field asks the field be lengthened.
      expect(screen.getByTestId('gaps-admin')).toBeTruthy();
      unmount();

      act(() => useForgeStore.getState().toggleNodeIncluded('Contact'));
      render(<ReviewGapsTab />);
      expect(screen.queryByTestId('gaps-admin')).toBeNull();
    });
  });

  it('offers to save the run as a template from Review', () => {
    render(<ReviewGapsTab />);
    expect(screen.getByTestId('review-save-template-open')).toBeTruthy();
  });

  describe('held to what it must show first', () => {
    // Opened on a single gap, the row was 420 pixels high: Plan to
    // Automation went under the fold of a 1280 by 800 panel.
    const follows = (a: Element, b: Element): boolean =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    it('shows the gap and its decision before the list for the admin and the template', () => {
      useForgeStore.getState().setGaps('metadata', [REQUIRED]);
      render(<ReviewGapsTab />);

      const gap = item(REQUIRED);
      const decision = within(gap).getByTestId('gap-decisions');
      const tools = screen.getByTestId('gaps-tools');
      expect(follows(decision, tools)).toBe(true);
      expect(tools.contains(screen.getByTestId('gaps-admin'))).toBe(true);
      expect(tools.contains(screen.getByTestId('review-save-template-open'))).toBe(true);
      // Which read found it is said on the gap's line, not over the list too.
      expect(within(gap).getByTestId('gap-source').textContent).toBe(
        "Read from the target's metadata",
      );
      expect(screen.queryByTestId('gaps-read')).toBeNull();
    });

    it('folds the list for the admin and what it is for, its copy at hand', () => {
      useForgeStore.getState().setGaps('metadata', [REQUIRED]);
      render(<ReviewGapsTab />);

      const list = screen.getByTestId('gaps-admin-list') as HTMLDetailsElement;
      expect(list.tagName).toBe('DETAILS');
      expect(list.open).toBe(false);
      expect(list.querySelector('summary')?.textContent).toBe(
        "For the target's admin Show the change",
      );
      expect(list.contains(screen.getByTestId('gaps-admin-text'))).toBe(true);
      expect(list.textContent).toContain('SandForge changes none of it');
      expect(list.contains(screen.getByTestId('gaps-admin-copy'))).toBe(false);
    });

    it('keeps the gravest group open and folds the others under their heading, counted', () => {
      useForgeStore.getState().setGaps('metadata', [REQUIRED]);
      useForgeStore.getState().setGaps('simulation', [TOO_LONG]);
      render(<ReviewGapsTab />);

      expect(screen.queryByTestId('gaps-severity-blocking-more')).toBeNull();
      const warnings = screen.getByTestId('gaps-severity-warning-more') as HTMLDetailsElement;
      expect(warnings.open).toBe(false);
      expect(warnings.querySelector('summary')?.textContent).toBe('May refuse or change rows (1)');
      expect(warnings.contains(item(TOO_LONG))).toBe(true);
      expect(follows(item(REQUIRED), warnings)).toBe(true);
    });

    it('opens a lesser group when nothing graver is left', () => {
      useForgeStore.getState().setGaps('simulation', [TOO_LONG]);
      render(<ReviewGapsTab />);

      expect(screen.queryByTestId('gaps-severity-warning-more')).toBeNull();
      expect(screen.getByTestId('gaps-severity-warning').contains(item(TOO_LONG))).toBe(true);
    });
  });
});
