import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { useForgeStore } from '../../stores/useForgeStore';
import { TemplateSetAsideNote } from './TemplateSetAsideNote';

describe('TemplateSetAsideNote', () => {
  beforeEach(() => useForgeStore.getState().reset());

  it('names the template whose preset and fields the run sets aside, and what it anonymizes instead', () => {
    useForgeStore.setState({ templateSetAside: 'Open cases' });
    render(<TemplateSetAsideNote />);

    expect(screen.getByTestId('forge-template-set-aside').textContent).toBe(
      'This run anonymizes everything, and “Open cases” was saved from one that did not, ' +
        'or by a version before 1.96.0: its preset and its list of personal fields are set aside, and the run anonymizes what ' +
        'SandForge recognizes on each object.',
    );
  });

  it('names the template that lists no field recognized as personal, and what the run goes by instead', () => {
    useForgeStore.setState({ templateNamedNone: 'Open cases' });
    render(<TemplateSetAsideNote />);

    expect(screen.getByTestId('forge-template-set-aside').textContent).toBe(
      '“Open cases” lists no field SandForge recognizes as personal on these objects: its preset ' +
        'and its lists are set aside, and this run goes by the personal fields it read on each object.',
    );
  });

  it('names the preset picked on Review of a run that did not anonymize everything', () => {
    useForgeStore.setState({ presetSetAside: 'preset:gdpr-default' });
    render(<TemplateSetAsideNote />);

    expect(screen.getByTestId('forge-template-set-aside').textContent).toBe(
      'This run anonymizes everything, and the preset “GDPR — default” was picked for one that ' +
        'did not: it is set aside, and the run anonymizes what SandForge recognizes on each object.',
    );
  });

  it('says nothing of a run that sets none aside', () => {
    const { container } = render(<TemplateSetAsideNote />);

    expect(container.textContent).toBe('');
  });
});
