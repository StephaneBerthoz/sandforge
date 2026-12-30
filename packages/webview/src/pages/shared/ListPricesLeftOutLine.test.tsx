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

  it('counts the prices that go at the amount of the target’s standard price', () => {
    render(<ListPricesLeftOutLine lines={1} prices={2} testId="line" />);

    expect(screen.getByTestId('line').textContent).toContain('1 order product');
    expect(screen.getByTestId('line-standard').textContent).toContain(
      '2 prices that use the standard price',
    );
  });

  it('says nothing of none', () => {
    const { container } = render(<ListPricesLeftOutLine lines={undefined} testId="line" />);

    expect(container.innerHTML).toBe('');
  });
});
