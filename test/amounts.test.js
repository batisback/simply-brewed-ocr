import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, extractAmountAfterLabel, formatPeso } from '../src/lib/amounts.js';

const c = (s) => parseAmount(s);

test('reads common peso formats as centavos', () => {
  assert.equal(c('5,100.00').centavos, 510000);
  assert.equal(c('5.100.00').centavos, 510000); // BDO validation print / OCR punctuation
  assert.equal(c('PHP 5,100.00').centavos, 510000);
  assert.equal(c('₱5100').centavos, 510000);
  assert.equal(c('P85').centavos, 8500);
  assert.equal(c('9,088').centavos, 908800);
  assert.equal(c('5100.-').centavos, 510000);
  assert.equal(c('5,100/-').centavos, 510000);
  assert.equal(c('1,234,567.89').centavos, 123456789);
  assert.equal(c('5,100,00').centavos, 510000); // comma misread for decimal point
});

test('flags ambiguous or malformed amounts instead of guessing', () => {
  assert.equal(c('5.100').ambiguous, true);
  assert.equal(c('51,00.0').centavos, null);
  assert.equal(c('5,1000').centavos, null);
  assert.equal(c('5..100').centavos, null);
  assert.equal(c('5 100.00').ambiguous, true);
  assert.equal(c('12345678901').centavos, null);
  assert.equal(c('abc').centavos, null);
  assert.equal(c('---'), null);
});

test('corrects OCR letter/digit confusion but marks it', () => {
  const r = c('5,1OO.00');
  assert.equal(r.centavos, 510000);
  assert.equal(r.corrected, true);
  assert.equal(c('5,100.00').corrected, false);
});

test('extracts the first amount after a label', () => {
  assert.equal(extractAmountAfterLabel(': 5,100.00').centavos, 510000);
  assert.equal(extractAmountAfterLabel(' PHP 5.100.00').centavos, 510000);
  assert.equal(extractAmountAfterLabel(' (less change fund) 85').centavos, 8500);
  assert.equal(extractAmountAfterLabel(' Sales 5100 Php').centavos, 510000);
  assert.equal(extractAmountAfterLabel(' 5 100.00').ambiguous, true);
  assert.equal(extractAmountAfterLabel(' n/a'), null);
});

test('formats pesos', () => {
  assert.equal(formatPeso(510000), '₱5,100.00');
  assert.equal(formatPeso(-8500), '-₱85.00');
});
