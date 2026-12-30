import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { RunCheckpointEstimate } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { useOrgStore } from '../../stores/useOrgStore';
import { developerOrg, productionOrg } from '../../pages/Checkpoint/testing/checkpointFixtures';
import { CheckpointFirstEstimate, CheckpointFirstOption } from './CheckpointFirstOption';

const ESTIMATE: RunCheckpointEstimate = {
  state: 'planned',
  estimate: {
    records: 7_588,
    apiRequests: 43,
    apiRequestsLeft: 14_000,
    seconds: 22,
    bytes: 2_306_867,
  },
  objects: ['Account', 'Contact', 'Task', 'ContentDocument', 'Attachment'],
  added: [
    {
      objectApiName: 'Task',
      reason: "The target's flow 'Welcome task' creates Task records as Contact records go in.",
    },
  ],
  notHeld: [{ objectApiName: 'FeedItem', reason: 'Chatter posts: a rewind leaves its records.' }],
  keepDays: 7,
};

describe('CheckpointFirstOption', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [developerOrg(), productionOrg()], selectedOrgId: 'org-dev' });
  });
  afterEach(() => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('is off unless ticked, and says it holds, leaves out and keeps on this machine', () => {
    const onChange = vi.fn();
    render(
      <CheckpointFirstOption
        checked={false}
        onChange={onChange}
        orgId="org-dev"
        costSaid="question"
        testId="option"
      />,
    );
    const toggle = screen.getByRole('checkbox', { name: 'Checkpoint first' });
    expect(toggle).not.toBeChecked();
    expect(screen.getByTestId('option-holds')).toHaveTextContent(
      "takes a checkpoint of DEV-SB: each object it writes, held whole, and those the target's flows that still run create",
    );
    // The line the scope cannot name: no object note holds what Apex creates.
    expect(screen.getByTestId('option-leaves-out')).toHaveTextContent(
      'An Apex trigger, or a flow SandForge could not read, may create records outside it',
    );
    expect(screen.getByTestId('option-on-machine')).toHaveTextContent(
      'on this machine, unencrypted and readable by you alone',
    );
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('says where the cost is said, by how the module says it, before anything is read', () => {
    const { rerender } = render(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="question"
        testId="option"
      />,
    );
    expect(screen.getByTestId('option-cost-said')).toHaveTextContent(
      'is said in the question before the first write, where you can still cancel',
    );
    rerender(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="simulation"
        testId="option"
      />,
    );
    expect(screen.getByTestId('option-cost-said')).toHaveTextContent('Simulate says what it would');
    rerender(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="preview"
        testId="option"
      />,
    );
    expect(screen.getByTestId('option-cost-said')).toHaveTextContent(
      'The load takes it with no question of its own',
    );
  });

  it('says the cost from the estimate once read, with what it adds and leaves out', () => {
    render(
      <CheckpointFirstOption
        checked
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="simulation"
        estimate={{ of: ESTIMATE, lead: 'At the last simulation:' }}
        testId="option"
      />,
    );
    expect(screen.queryByTestId('option-cost-said')).toBeNull();
    expect(screen.getByTestId('option-estimate-cost')).toHaveTextContent(
      'At the last simulation: records of Account, Contact, Task, ContentDocument and Attachment, about 7,588, 43 API requests, 22s, 2.2 MB on this machine, kept 7 days.',
    );
    expect(screen.getByTestId('option-estimate-added-Task')).toHaveTextContent(
      "Task · The target's flow 'Welcome task' creates Task records",
    );
    expect(screen.getByTestId('option-estimate-not-held-FeedItem')).toHaveTextContent(
      'FeedItem · Chatter posts',
    );
  });

  it('says what it adds and leaves out in the interface’s language, by each note’s code', async () => {
    // Forge's and Sync's panels said both lists in the extension's English.
    const coded: RunCheckpointEstimate = {
      ...ESTIMATE,
      added: [
        {
          ...ESTIMATE.added[0],
          code: 'createdByAutomation',
          creators: [
            { kind: 'flow', name: 'Welcome task', objectApiName: 'Contact', write: 'insert' },
          ],
        },
        {
          objectApiName: 'ContentDocument',
          code: 'files',
          reason: 'Files, which every checkpoint of picked objects holds.',
        },
      ],
      notHeld: [
        {
          objectApiName: 'FeedItem',
          code: 'chatter',
          reason: 'Chatter posts: a rewind leaves its records.',
        },
        // The Documents tab's, left out with the code that names Salesforce
        // Files among the objects added.
        {
          objectApiName: 'Document',
          code: 'files',
          reason:
            'Documents of the Documents tab are left out. A rewind leaves its records as they are.',
        },
      ],
    };
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(() => i18n.changeLanguage('fr'));
    try {
      render(<CheckpointFirstEstimate estimate={coded} lead="" testId="estimate" />);

      expect(screen.getByTestId('estimate-added-Task')).toHaveTextContent(
        'Task · Des enregistrements Task sont créés par le Flow « Welcome task » de la cible ' +
          'quand des enregistrements Contact sont insérés.',
      );
      expect(screen.getByTestId('estimate-added-ContentDocument')).toHaveTextContent(
        `ContentDocument · ${fr.checkpointNotes.added.files}`,
      );
      expect(screen.getByTestId('estimate-not-held-FeedItem')).toHaveTextContent(
        `FeedItem · ${fr.checkpointNotes.leftOut.chatter}`,
      );
      // Under Not held, said left out: it read "Files, which every
      // checkpoint of picked objects holds", the opposite of the reason.
      expect(screen.getByTestId('estimate-not-held-Document')).toHaveTextContent(
        `Document · ${fr.checkpointNotes.leftOut.files}`,
      );
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('recommends itself where the run has no other way back, until it is ticked', () => {
    const { rerender } = render(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="question"
        recommendation="tick it"
        testId="option"
      />,
    );
    expect(screen.getByTestId('option-recommended')).toHaveTextContent('tick it');
    rerender(
      <CheckpointFirstOption
        checked
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="question"
        recommendation="tick it"
        testId="option"
      />,
    );
    expect(screen.queryByTestId('option-recommended')).toBeNull();
  });

  it('offers nothing on a target it would be refused on, says why, and unticks itself', () => {
    const onChange = vi.fn();
    render(
      <CheckpointFirstOption
        checked
        onChange={onChange}
        orgId="org-prod"
        costSaid="question"
        testId="option"
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'Checkpoint first' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Checkpoint first' })).not.toBeChecked();
    expect(screen.getByTestId('option-not-offered')).toHaveTextContent(
      'SandForge takes no checkpoint of PROD',
    );
    expect(screen.queryByTestId('option-holds')).toBeNull();
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('shows nothing before a target is picked', () => {
    const { container } = render(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId=""
        costSaid="preview"
        testId="option"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps what it holds, its estimate and its recommendation in view, and folds the rest, on every page', () => {
    // Unfolded, its five paragraphs put Seed's Start under the fold of a first fill.
    render(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="question"
        estimate={{ of: ESTIMATE, lead: 'At the last simulation:' }}
        recommendation="Tick it: this run has no removal."
        testId="option"
      />,
    );
    const more = screen.getByTestId('option-more') as HTMLDetailsElement;
    expect(more.open).toBe(false);
    for (const part of ['option-leaves-out', 'option-on-machine']) {
      expect(more.contains(screen.getByTestId(part)), part).toBe(true);
    }
    for (const part of ['option-holds', 'option-estimate', 'option-recommended']) {
      expect(more.contains(screen.getByTestId(part)), part).toBe(false);
    }
  });

  it('reads its details as the description of its box', () => {
    render(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="question"
        testId="option"
      />,
    );
    const toggle = screen.getByTestId('option-toggle');
    expect(toggle).toHaveAccessibleDescription(
      expect.stringContaining('Never in it: Chatter posts'),
    );
  });

  it('folded, is described by a hidden copy of its fold beside what is in view', () => {
    // Chromium leaves a closed disclosure out of a description: folded in
    // Forge's column, the box was described by what it holds alone.
    render(
      <CheckpointFirstOption
        checked={false}
        onChange={vi.fn()}
        orgId="org-dev"
        costSaid="simulation"
        testId="option"
      />,
    );
    const toggle = screen.getByTestId('option-toggle');
    const [inView, fold] = (toggle.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id));
    expect(inView?.contains(screen.getByTestId('option-holds'))).toBe(true);
    const more = screen.getByTestId('option-more');
    expect(fold?.hidden).toBe(true);
    expect(more.contains(fold ?? null)).toBe(false);
    for (const said of [
      'Never in it: Chatter posts',
      'unencrypted and readable by you alone',
      'Simulate says what it would hold and cost',
      'A checkpoint refused, or that could not be taken, refuses the run',
    ]) {
      expect(fold?.textContent, said).toContain(said);
    }
    expect(fold?.querySelector('[data-testid]')).toBeNull();
    expect(screen.getAllByTestId('option-leaves-out')).toHaveLength(1);
  });
});

describe('CheckpointFirstEstimate', () => {
  it('says the refusal a real run would meet, by the take’s own code', () => {
    render(
      <CheckpointFirstEstimate
        estimate={{
          ...ESTIMATE,
          refusal: { code: 'DISK', message: 'The disk has 1.0 MB free.' },
        }}
        lead="A real run would take a checkpoint first:"
        testId="estimate"
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A real run would be refused for its checkpoint. This machine's disk has too little room for it.",
    );
  });

  it('says a checkpoint kept until deleted, and a day alone', () => {
    const { rerender } = render(
      <CheckpointFirstEstimate estimate={{ ...ESTIMATE, keepDays: 0 }} lead="" testId="estimate" />,
    );
    expect(screen.getByTestId('estimate-cost')).toHaveTextContent('kept until deleted.');
    rerender(
      <CheckpointFirstEstimate estimate={{ ...ESTIMATE, keepDays: 1 }} lead="" testId="estimate" />,
    );
    expect(screen.getByTestId('estimate-cost')).toHaveTextContent('kept 1 day.');
  });
});
