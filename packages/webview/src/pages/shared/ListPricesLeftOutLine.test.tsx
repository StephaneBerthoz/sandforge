import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { ListPricesLeftOutLine } from './ListPricesLeftOutLine';

describe('ListPricesLeftOutLine', () => {
  it('counts the order products that take the list price of their price', () => {
    render(<ListPricesLeftOutLine lines={3} testId="line" as="li" />);

    const line = screen.getByTestId('line');
    expect(line.tagName).toBe('LI');
    expect(line.textContent).toContain('3 order products');
    expect(line.textContent).toContain('list price');
  });

  it('says nothing of none', () => {
    const { container } = render(<ListPricesLeftOutLine lines={undefined} testId="line" />);

    expect(container.innerHTML).toBe('');
  });
});
