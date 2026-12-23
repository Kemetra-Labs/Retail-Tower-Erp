import { atScale } from '../../src/purchasing/purchasing.money';

describe('atScale', () => {
  it.each([
    ['10', '10.00'],
    ['0.10', '0.10'],
    ['1000000.000000', '1000000.00'],
    ['9999999999999.990000', '9999999999999.99'],
    ['10.005000', null],
    ['0.001', null],
    ['1.0000001', null],
    ['-1.00', null],
  ])('%s at two decimals is %s', (value, expected) => {
    expect(atScale(value, 2)).toBe(expected);
  });
});
