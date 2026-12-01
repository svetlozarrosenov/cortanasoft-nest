import { withNumber } from './employee-record-numbering.service';

describe('withNumber', () => {
  it('fills in the number wherever the field is written, spaces or not', () => {
    expect(
      withNumber(
        '<p>Order {{order.number}} / {{ order.number }}</p>',
        'order.number',
        'ZP-2026-00007',
      ),
    ).toBe('<p>Order ZP-2026-00007 / ZP-2026-00007</p>');
  });

  it('leaves other fields and a similar name alone', () => {
    expect(
      withNumber('{{contract.number}} {{orderXnumber}}', 'order.number', 'X'),
    ).toBe('{{contract.number}} {{orderXnumber}}');
  });

  it('a document without a text stays without one', () => {
    expect(withNumber(undefined, 'order.number', 'X')).toBeNull();
    expect(withNumber('', 'order.number', 'X')).toBeNull();
  });
});
