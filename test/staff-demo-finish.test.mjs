import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { shorterStaffTake, uniqueStaffTakes } from '../demo/archive-society/listen-room.mjs';
import { ARCHIVIST_COLOR, PROPOSED_PAIRING_COLOR, namedCategoryColors, tagColor } from '../demo/archive-society/conversation-color.mjs';

const recordings = JSON.parse(await readFile(new URL('../demo/archive-society/audio/staff-recordings.json', import.meta.url), 'utf8'));

test('twelve staff recordings stay unique and room 05 has none', () => {
  assert.equal(recordings.audience, 'staff-demo');
  assert.equal(recordings.reviewStatus, 'pending');
  assert.equal(recordings.recordings.length, 12);
  assert.equal(uniqueStaffTakes(recordings.recordings).length, 12);
  const scenes = new Set(recordings.recordings.map(item => item.sceneId));
  assert.equal(scenes.size, 9);
  assert.equal(scenes.has('catalogue-and-globe'), false);
  const doubled = ['radio-and-television', 'poster-and-theme-center', 'who-narrates-tomorrow'];
  for (const sceneId of doubled) {
    const takes = recordings.recordings.filter(item => item.sceneId === sceneId);
    assert.equal(takes.length, 2);
    assert.equal(shorterStaffTake(takes).durationMs, Math.min(...takes.map(item => item.durationMs)));
  }
  const room03 = recordings.recordings.filter(item => item.sceneId === 'globe-and-theme-center');
  assert.equal(room03.length, 1);
  assert.equal(room03[0].researchOnly, true);
  assert.equal(recordings.recordings.some(item => item.alternateUploads?.length), true);
  assert.equal(recordings.recordings.some(item => item.mediaUrl && item.alternateUploads?.includes(item.mediaUrl)), false);
});

test('shorter take wins when the file order is reversed', () => {
  const chosen = shorterStaffTake([
    { takeId: 'long', durationMs: 2000, mediaUrl: 'https://example.test/long.m4a' },
    { takeId: 'short', durationMs: 1000, mediaUrl: 'https://example.test/short.m4a' },
    { takeId: 'short', durationMs: 1000, mediaUrl: 'https://example.test/short-copy.m4a' },
  ]);
  assert.equal(chosen.takeId, 'short');
});

test('color key uses the map palette and the proposed-pairing gold', () => {
  const categories = namedCategoryColors();
  assert.ok(categories.length >= 11);
  assert.equal(categories.find(item => item.label === 'Machines').color, tagColor('Machines'));
  assert.equal(PROPOSED_PAIRING_COLOR, '#e8d5a3');
  assert.notEqual(ARCHIVIST_COLOR, PROPOSED_PAIRING_COLOR);
});

test('help, color key, record images, and the rail are present', async () => {
  const html = await readFile(new URL('../demo/archive-society/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../demo/archive-society/society.css', import.meta.url), 'utf8');
  const js = await readFile(new URL('../demo/archive-society/society.mjs', import.meta.url), 'utf8');
  assert.match(html, /id="archive-help"[^>]*aria-label="Help"/);
  assert.match(html, /id="color-key"/);
  assert.match(html, /id="record-images"/);
  assert.match(html, /id="rail-resize"[^>]*aria-label="Resize the conversation rail"/);
  assert.match(html, /data-guide-example="radio-and-television"/);
  assert.match(html, /data-guide-example="program-and-booklet"/);
  assert.match(html, /data-help-action="colors"/);
  assert.match(html, /data-help-action="images"/);
  assert.match(html, /data-image-filter="none"/);
  assert.match(css, /\.browse-nav\{[^}]*gap:16px/);
  assert.match(css, /--rail-width/);
  assert.match(js, /shorterStaffTake\(uploads\)/);
  assert.match(js, /uniqueStaffTakes\(uploadedRecordings/);
  assert.doesNotMatch(js, /personaIdentityMark/);
  assert.match(js, /CURATORIAL_PATHS\) records.push\(path\.source, path\.target\)/);
  assert.match(js, /Image did not load/);
  assert.match(js, /Private research discussion/);
});
