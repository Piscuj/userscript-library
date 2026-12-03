// Behaviour checks for Pomelo Dish Scores, run against the published script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const code = fs.readFileSync(path.join(root, 'scripts/pomelo-dish-scores/script.user.js'), 'utf8');
const helpers = code.slice(code.indexOf('// pure:start'), code.indexOf('// pure:end'));
const context = vm.createContext({});
vm.runInContext(helpers + '\nthis.api = { dishKey, nameFromSelectLabel, rateFromFiber, recordScore, lastScore, formatDay };', context);
const { dishKey, nameFromSelectLabel, rateFromFiber, recordScore, lastScore, formatDay } = context.api;
const plain = value => JSON.parse(JSON.stringify(value));

// The fiber chain Pomelo renders above the stars: div, styled div, star
// component {name:'rate', value}, then the Formik context.
const chain = (rate, { starProps = true } = {}) => {
  const formik = { memoizedProps: { value: { values: { rate, comment: '', dish: '19716047' } } }, return: null };
  const stars = { memoizedProps: starProps ? { starSize: 'lg', name: 'rate', value: rate } : { starSize: 'lg' }, return: formik };
  const styled = { memoizedProps: { 'data-cy': 'RatingStars_div' }, return: stars };
  return { memoizedProps: { 'data-cy': 'RatingStars_div', className: 'css-zjik7' }, return: styled };
};

test('a saved score is read from the star component', () => {
  assert.equal(rateFromFiber(chain(4)), 4);
  assert.equal(rateFromFiber(chain(5)), 5);
});

test('an unrated dish (0) has no score, even though its stars look full', () => {
  assert.equal(rateFromFiber(chain(0)), null);
});

test('falls back to the form values when the star props change shape', () => {
  assert.equal(rateFromFiber(chain(3, { starProps: false })), 3);
});

test('no fiber or an out-of-range value gives no score', () => {
  assert.equal(rateFromFiber(null), null);
  assert.equal(rateFromFiber(chain(7)), null);
  assert.equal(rateFromFiber(chain(2.5)), null);
});

test('dish names match regardless of stray spaces and case', () => {
  assert.equal(dishKey('Proteinowy koktajl bananowo- karmelowy '), dishKey('proteinowy  koktajl bananowo- karmelowy'));
  assert.notEqual(dishKey('Proteinowy koktajl bananowo- karmelowy'), dishKey('Proteinowy koktajl bananowo-karmelowy'));
});

test('the dish name comes from the select button label', () => {
  assert.equal(nameFromSelectLabel('Wybierz Proteinowa owsianka czekoladowa z migdałami i musem mango'), 'Proteinowa owsianka czekoladowa z migdałami i musem mango');
  assert.equal(nameFromSelectLabel('Wybrane danie'), null);
  assert.equal(nameFromSelectLabel(null), null);
});

test('recording keeps one score per day and reports changes', () => {
  const store = {};
  assert.equal(recordScore(store, 'Kluseczki leniwe z cynamonem i śmietaną', '2026-12-01', 5), true);
  assert.equal(recordScore(store, 'kluseczki leniwe z cynamonem i śmietaną ', '2026-12-01', 5), false);
  assert.equal(recordScore(store, 'Kluseczki leniwe z cynamonem i śmietaną', '2026-12-01', 3), true);
  assert.equal(recordScore(store, 'Kluseczki leniwe z cynamonem i śmietaną', '2026-12-01', 0), false);
  assert.equal(recordScore(store, '', '2026-12-01', 4), false);
  assert.equal(recordScore(store, 'X', '1 Dec', 4), false);
  assert.deepEqual(plain(store), { 'kluseczki leniwe z cynamonem i śmietaną': { name: 'Kluseczki leniwe z cynamonem i śmietaną', days: { '2026-12-01': 3 } } });
});

test('the last score is from the most recent day the dish was eaten', () => {
  const store = {};
  recordScore(store, 'Owsianka', '2026-12-01', 5);
  recordScore(store, 'Owsianka', '2026-11-17', 2); // scored later, but eaten earlier
  assert.deepEqual(plain(lastScore(store[dishKey('Owsianka')])), { date: '2026-12-01', score: 5 });
  assert.equal(lastScore(undefined), null);
  assert.equal(lastScore({ name: 'x', days: {} }), null);
});

test('the hover date is readable', () => {
  assert.equal(formatDay('2026-12-01'), '1 Dec 2026');
  assert.equal(formatDay('2026-11-17'), '17 Nov 2026');
});
