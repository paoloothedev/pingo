// Pure parts of the app: the voice segmenter and the junk-line filter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Segmenter, RATE } from '../src/segmenter.js';
import { cleanText } from '../src/text.js';

const frame = (level, ms = 100) => { const f = new Float32Array((RATE * ms) / 1000); for (let i = 0; i < f.length; i++) f[i] = (i % 2 ? 1 : -1) * level; return f; };

test('speech between silences becomes one segment with its start time; noise alone does not', () => {
  const out = [];
  const s = new Segmenter({ onSegment: (x) => out.push(x) });
  let t = 0;
  const feed = (level, n) => { for (let i = 0; i < n; i++) { s.push(frame(level), t); t += 100; } };
  feed(0.002, 20);   // 2 s of room noise
  feed(0.08, 15);    // 1.5 s of speech
  feed(0.002, 10);   // 1 s of silence ends it
  feed(0.002, 10);
  assert.equal(out.length, 1);
  assert.ok(Math.abs(out[0].at - 2000) <= 300, `starts near 2 s (with pre-roll): ${out[0].at}`);
  assert.ok(out[0].audio.length >= RATE * 1.5);
  feed(0.08, 3);     // a click: too short to keep
  feed(0.002, 10);
  assert.equal(out.length, 1);
});

test('a long monologue is cut at the maximum length', () => {
  const out = [];
  const s = new Segmenter({ onSegment: (x) => out.push(x), maxMs: 5000 });
  for (let i = 0; i < 120; i++) s.push(frame(0.1), i * 100);
  assert.equal(out.length, 2);
  s.flush(12000);
  assert.equal(out.length, 3);
});

test('Whisper inventions on silence are dropped; real lines kept', () => {
  for (const junk of ['Thanks for watching!', 'ترجمة نانسي قنقر', 'you', '[Music]', '...', 'شكرا على المشاهدة', 'لا لا لا لا لا لا لا لا لا']) assert.equal(cleanText(junk), '', junk);
  assert.equal(cleanText('  تمام،  كام السعر؟ '), 'تمام، كام السعر؟');
  assert.equal(cleanText('Thank you, see you Sunday'), 'Thank you, see you Sunday');
});

test('recording errors are explained in plain words', async () => {
  const { explain } = await import('../src/errors.js');
  const err = (name, message = '') => Object.assign(new Error(message), { name });
  assert.match(explain(err('NotAllowedError', 'Permission denied')), /allow sharing the screen/);
  assert.match(explain(err('NotFoundError')), /No sound device/);
  assert.match(explain(err('NotReadableError')), /Another program/);
  assert.equal(explain(new Error('Pingo refused the token.')), 'Pingo refused the token.');
});
