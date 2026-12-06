import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupShots } from '../scripts/pipeline.mjs';
import { mergeResults } from '../scripts/result.mjs';

const shotsFor = (points) => points.slice(0, -1).map((start, index) => ({ index: index + 1, start, end: points[index + 1] }));

test('a short original stays continuous while every candidate shot is retained', () => {
  const shots = shotsFor([0, 4.1, 4.6, 9.8, 14.2, 20.1, 25.7, 31.8, 40.6, 53.1, 59.467]);
  const batches = groupShots(shots, 59.467);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0], { index: 1, start: 0, end: 59.467, clipStart: 0, clipEnd: 59.467, shots, status: 'pending' });
});

test('five-minute grouping has complete contiguous main coverage and bounded context', () => {
  const shots = shotsFor([0, 0.2, 15, 42, 58, 63, 90, 117, 125, 158, 174, 180, 209, 235, 240, 269, 299.8, 300]);
  const batches = groupShots(shots, 300);
  assert.equal(batches.length, 6);
  assert.equal(batches[0].start, 0);
  assert.equal(batches.at(-1).end, 300);
  assert.deepEqual(batches.flatMap(batch => batch.shots.map(s => s.index)), shots.map(s => s.index));
  for (const [index, batch] of batches.entries()) {
    assert.equal(batch.start, index ? batches[index - 1].end : 0);
    assert.equal(batch.clipStart, Math.max(0, batch.start - 2));
    assert.equal(batch.clipEnd, Math.min(300, batch.end + 2));
    assert(batch.end - batch.start <= 60);
    assert(shots.some(shot => shot.end === batch.end));
  }
  // Callers can explicitly choose a different grouping target.
  assert.equal(groupShots(shots, 300, 300, 0).length, 1);
});

test('a continuous long shot is not cut to meet the preferred target', () => {
  const shots = shotsFor([0, 75, 130]);
  const batches = groupShots(shots, 130);
  assert.deepEqual(batches.map(b => [b.start, b.end]), [[0, 75], [75, 130]]);
});

test('cross-boundary context merges once and genuine repeated speech stays distinct', () => {
  const shots = shotsFor([0, 60, 120]), batches = groupShots(shots, 120);
  const utterance = (id, start, end, text) => ({ id, start, end, text, type: '对白', speaker: '人物' });
  for (const batch of batches) {
    batch.status = 'completed';
    batch.result = { uncertainties: [], shots: batch.shots.map(shot => ({ ...shot, action_and_expression: '完整动作' })), utterances: [] };
  }
  batches[0].result.utterances = [utterance('a', 59, 61, '这句话跨镜说完。')];
  batches[1].result.utterances = [
    utterance('a', 1, 3, '这句话跨镜说完。'),
    utterance('b', 12, 13, '知道了。'), utterance('c', 30, 31, '知道了。'),
    utterance('context', 0, 0.5, '仅在前组的上下文'),
  ];
  const merged = mergeResults({ duration: 120, shots }, batches);
  assert.equal(merged.complete, true);
  assert.deepEqual(merged.utterances.map(u => [u.start, u.end, u.text]), [
    [59, 61, '这句话跨镜说完。'], [70, 71, '知道了。'], [88, 89, '知道了。'],
  ]);
  assert.deepEqual(merged.shots.map(s => s.utteranceIds.includes('u001')), [true, true]);
});
