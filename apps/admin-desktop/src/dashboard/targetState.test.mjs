import test from 'node:test';
import assert from 'node:assert/strict';
import { targetFill, targetState, targetWords } from './targetState.ts';

const done = (now) => ({ now, goodWhen: 'up' });
const wait = (now) => ({ now, goodWhen: 'down' });

test('nobody has visited: nothing is met or missed', () => {
  assert.equal(targetState(done(null), 85), 'unjudged');
  assert.equal(targetState(wait(null), 20), 'unjudged');
  assert.equal(targetWords(done(null), 85, '%', 'Over'), 'No Visits Yet');
  assert.equal(targetFill(done(null), 85), 0);
});

test('a real zero is still judged', () => {
  assert.equal(targetState(done(0), 85), 'missed');
  assert.equal(targetState(wait(0), 20), 'met');
});

test('too few completed is under the target, too long a wait is over it', () => {
  assert.equal(targetWords(done(70), 85, '%', 'Over'), '15% Under');
  assert.equal(targetWords(wait(26), 20, 'min', 'Over'), '6 min Over');
  assert.equal(targetWords(wait(20), 20, 'min', 'Over'), 'Meeting Target');
});
