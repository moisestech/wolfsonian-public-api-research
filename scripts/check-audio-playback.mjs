/**
 * Focused visitor playback check. Uses a localhost fixture and a fake audio
 * element. It does not request ElevenLabs, Drive, NotebookLM, or Cloudinary.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { scriptCanonical } from '../src/audio-revisions.mjs';
import { planConversationAudio } from './plan-conversation-audio.mjs';
import { CURATED_EDGE_SCENES } from '../src/curated-edge-scenes.mjs';
import { pathById } from '../src/curatorial-relationships.mjs';

const root = new URL('../', import.meta.url);
const port = Number(process.env.PORT || 8791);
const base = 'http://127.0.0.1:' + port;
const manifest = JSON.parse(await readFile(new URL('../demo/archive-society/audio/manifest.json', import.meta.url), 'utf8'));
const rows = await planConversationAudio();
assert.equal(manifest.schemaVersion, 1);
assert.equal(manifest.recordings.length, 0, 'Approved public recordings must stay empty');
assert.ok(rows.length >= 40, 'Expected the authored room set, got ' + rows.length);
for (const row of rows) {
  assert.ok(row.turns.length, row.sceneId);
  assert.equal(row.editions.elevenlabs.review, 'check-script-cast-processing-and-budget');
}
const scene = pathById('radio-and-television');
const lines = scene.turns.map(turn => [turn.speakerAccession === 'archivist' ? 'perspective:archivist' : 'object:' + turn.speakerAccession, turn.text]);
const revision = createHash('sha256').update(scriptCanonical(scene.id, lines), 'utf8').digest('hex');
const discussion = 'Host A: The packets do not establish a shared household.\nHost B: A visitor would need a different record.';
const discussionSha = createHash('sha256').update(discussion, 'utf8').digest('hex');
const basis = createHash('sha256').update('archive-society-test-basis:' + scene.id, 'utf8').digest('hex');
const media = 'https://res.cloudinary.com/dck5rzi4h/video/upload/v1/archive-dreams/audio/reviewed/radio-and-television/elevenlabs/en/' + revision + '/take-1.mp3';
const discussionMedia = 'https://res.cloudinary.com/dck5rzi4h/video/upload/v1/archive-dreams/audio/reviewed/radio-and-television/notebooklm/en/' + basis + '/take-1.mp3';
const fixture = {
  audience: 'public',
  basisRevisions: { 'radio-and-television': basis },
  transcripts: { 'memory:hosts.txt': discussion },
  manifest: {
    schemaVersion: 1,
    recordings: [
      {
        sceneId: 'radio-and-television', edition: 'elevenlabs', language: 'en', basisRevision: revision, takeId: 'take-1',
        media: { url: media, mimeType: 'audio/mpeg', sha256: revision, durationMs: 2000 },
        turnCues: [
          { turnId: 't001', speaker: 'object:2012.6.1', startMs: 0, endMs: 500 },
          { turnId: 't002', speaker: 'object:XX1990.1484', startMs: 1000, endMs: 1500 },
        ],
      },
      {
        sceneId: 'radio-and-television', edition: 'notebooklm', language: 'en', basisRevision: basis, takeId: 'take-1',
        media: { url: discussionMedia, mimeType: 'audio/mpeg', sha256: basis, durationMs: 2000 },
        sourceUrls: ['https://wolfsonian.org/'],
        discussionTranscript: { path: 'memory:hosts.txt', sha256: discussionSha },
      },
    ],
  },
};

let child = null;
async function serverReady() {
  try {
    const response = await fetch(base + '/demo/archive-society/audio/manifest.json');
    return response.ok;
  } catch { return false; }
}
if (!await serverReady()) {
  child = spawn(process.execPath, ['scripts/serve-archive-society.mjs'], {
    cwd: root, env: { ...process.env, PORT: String(port), ARCHIVE_DEMO_ACCESS_TOKEN: 'TEST_ONLY_PRIVATE_DEMO_TOKEN_12345', ARCHIVE_ENABLE_LAKEHOUSE: '0', ARCHIVE_ENABLE_ELEVENLABS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Local server startup timed out')), 10000);
    child.stdout.on('data', chunk => { if (chunk.toString().includes('Archive Society:')) { clearTimeout(timer); resolve(); } });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('Server exited before ready: ' + code)); });
  });
}

const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
});
const quotes = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const voiceRequests = [];
  const providerRequests = [];
  page.on('request', request => {
    const url = request.url();
    if (url.includes('/api/archive-society/voice')) voiceRequests.push(url);
    if (/\/api\/archive-society\/voice|api\.elevenlabs|notebooklm\.google|generativelanguage|drive\.google|docs\.google|\/video\/upload\//i.test(url)) providerRequests.push(url);
  });
  const openRoom = async () => {
    await page.goto(base + '/demo/archive-society/?screen=room&path=radio-and-television', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#room-question')?.textContent?.includes('?'));
  };
  await openRoom();
  const question = await page.locator('#room-question').innerText();
  const roles = await page.locator('#room-roles').innerText();
  const objects = await page.locator('#room-participants .object-role').allInnerTexts();
  const listeningName = await page.locator('#reading-toggle').getAttribute('aria-label');
  const emptyChoice = await page.locator('#listen-editions').innerText();
  quotes.push('desktop question: ' + JSON.stringify(question));
  quotes.push('desktop roles: ' + JSON.stringify(roles));
  quotes.push('desktop object labels: ' + JSON.stringify(objects));
  quotes.push('desktop listener: ' + JSON.stringify(listeningName));
  quotes.push('cast open flag: ' + JSON.stringify(await page.evaluate(() => sessionStorage.getItem('archive-dreams-cast-open'))));
  quotes.push('desktop chooser before a recording: ' + JSON.stringify(emptyChoice));
  assert.match(question, /When does a household become an audience\?/);
  assert.match(roles, /LISTENING/);
  assert.ok(objects.some(label => /object/i.test(label)));
  assert.doesNotMatch(emptyChoice, /audio available/i);
  assert.doesNotMatch(emptyChoice, /Hear the scene/);
  assert.doesNotMatch(await page.locator('body').innerText(), /audio available/i);
  assert.equal(await page.locator('#room-participants .speaking').count(), 0);

  let readable = 0;
  for (const row of rows) {
    const path = pathById(row.sceneId);
    const url = path
      ? base + '/demo/archive-society/?screen=room&path=' + encodeURIComponent(row.sceneId)
      : base + '/demo/archive-society/?screen=room&subject=' + encodeURIComponent(row.hosts[0].accession) + '&with=' + encodeURIComponent(row.hosts[1].accession);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const text = document.querySelector('#room-question')?.textContent || '';
      return text.length > 8;
    }, null, { timeout: 15000 });
    const source = pathById(row.sceneId) || CURATED_EDGE_SCENES.find(item => item.id === row.sceneId);
    const expected = source.openingQuestion || source.arc;
    const shown = await page.locator('#room-question').innerText();
    const roomText = await page.locator('#conversation-content').innerText();
    assert.ok(shown.includes('?'), row.sceneId + ' has no question');
    assert.doesNotMatch(await page.locator('#listen-editions').innerText(), /Hear the scene|Research discussion|audio available/i, row.sceneId);
    if (pathById(row.sceneId)) {
      assert.equal(shown, expected, row.sceneId);
      assert.ok(roomText.includes(source.turns[0].text.slice(0, 24)), row.sceneId + ' transcript is not the authored exchange');
    } else {
      assert.ok(roomText.trim().length > 20, row.sceneId + ' has no readable text');
    }
    readable += 1;
  }
  quotes.push('readable rooms without a released recording: ' + readable);

  await openRoom();
  await page.evaluate(payload => { window.__ARCHIVE_AUDIO_FIXTURE = payload; }, fixture);
  await page.evaluate(() => {
    window.Audio = class FakeAudio {
      constructor() { this.duration = 2; this.currentTime = 0; this.listeners = {}; window.__lastAudio = this; }
      set src(value) { this._src = value; queueMicrotask(() => this.dispatch('loadedmetadata')); }
      get src() { return this._src || ''; }
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
      removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(item => item !== fn); }
      dispatch(type) { for (const fn of this.listeners[type] || []) fn(); if (type === 'timeupdate') this.ontimeupdate?.(); if (type === 'ended') this.onended?.(); if (type === 'error') this.onerror?.(); }
      play() { this.dispatch('timeupdate'); return Promise.resolve(); }
      pause() {}
      removeAttribute() { this._src = ''; }
    };
  });
  await page.locator('#reading-toggle').click();
  await page.locator('#reading-popover [data-lens="worker"]').click();
  await page.waitForFunction(() => document.querySelector('#listen-editions')?.textContent?.includes('Hear the scene'));
  const named = await page.locator('#listen-editions').innerText();
  quotes.push('desktop editions: ' + JSON.stringify(named));
  assert.match(named, /Hear the scene · AI performance of an imagined exchange/);
  assert.match(named, /Research discussion · two AI hosts/);
  await page.locator('#listen-editions input[value="elevenlabs"]').check();
  assert.equal(await page.locator('#room-participants .speaking').count(), 0, 'Selecting a performance does not play it');
  await page.locator('#play').click();
  await page.waitForFunction(() => document.querySelector('#room-participants [data-point="2012.6.1"]')?.classList.contains('speaking'));
  quotes.push('performance highlight: ' + JSON.stringify(await page.locator('#room-participants .speaking').evaluateAll(nodes => nodes.map(node => node.dataset.point || node.dataset.speaker))));
  await page.locator('#listen-seek').focus();
  await page.locator('#listen-seek').evaluate(input => { input.value = '700'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#room-participants .speaking').count(), 0, 'A cue gap stays neutral');
  await page.locator('#listen-seek').evaluate(input => { input.value = '1100'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => document.querySelector('#room-participants [data-point="XX1990.1484"]')?.classList.contains('speaking'));
  await page.locator('#pause').click();
  assert.equal(await page.locator('#play').innerText(), 'Resume');
  await page.locator('#play').click();
  await page.locator('#listen-editions input[value="notebooklm"]').check();
  assert.equal(await page.locator('#room-participants .speaking').count(), 0, 'Switching editions stops the performance highlight');
  await page.locator('#play').click();
  await page.waitForFunction(() => (document.querySelector('#research-transcript')?.textContent || '').includes('Host A'));
  quotes.push('discussion transcript: ' + JSON.stringify(await page.locator('#research-transcript').innerText()));
  await page.waitForTimeout(120);
  assert.equal(await page.locator('#room-participants .speaking').count(), 0, 'Research hosts do not light an object portrait');
  assert.match(await page.locator('#research-hosts').innerText(), /https:\/\/wolfsonian\.org\//);
  await page.locator('#stop').click();

  await page.evaluate(() => {
    window.Audio = class FailingAudio {
      set src(value) { queueMicrotask(() => this.onerror?.()); }
      addEventListener(type, fn) { if (type === 'error') this.onerror = fn; }
      removeEventListener() {}
      play() { return Promise.reject(new Error('missing')); }
      pause() {}
      stop() {}
      seek() {}
      subscribe() {}
    };
  });
  await page.locator('#listen-editions input[value="elevenlabs"]').check();
  await page.locator('#play').click();
  await page.waitForFunction(() => /transcript/i.test(document.querySelector('#audio-speaker')?.textContent || document.querySelector('#voice-status')?.textContent || ''));
  quotes.push('failure status: ' + JSON.stringify(await page.locator('#audio-speaker').innerText()));
  assert.equal(voiceRequests.length, 0);
  assert.equal(providerRequests.length, 0);
  assert.ok((await page.locator('#conversation-content').innerText()).includes('audience'));

  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.locator('#appearance-toggle').evaluate(button => button.click());
  assert.equal(await page.locator('html').getAttribute('data-color-theme'), 'light');
  const motion = await page.locator('.audio-bar .bars i').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).animationName));
  assert.ok(motion.every(name => name === 'none' || name === ''));
  const lightSheet = await page.locator('.listen-persistent, .listen-sheet').first().evaluate(node => getComputedStyle(node).backgroundColor);
  quotes.push('light appearance listen surface: ' + lightSheet);
  await page.locator('#appearance-toggle').evaluate(button => button.click());
  assert.equal(await page.locator('html').getAttribute('data-color-theme'), 'dark');

  for (const [width, height] of [[390, 844], [320, 700], [700, 320], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await openRoom();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    assert.equal(overflow, true, 'horizontal overflow at ' + width + 'x' + height);
    if (width <= 800) {
      await page.locator('#space-play').click();
      await page.locator('#listen-sheet').waitFor({ state: 'visible' });
      const sheet = await page.locator('#listen-sheet').innerText();
      quotes.push(width + 'x' + height + ' sheet: ' + JSON.stringify(sheet.slice(0, 240)));
      assert.match(sheet, /does not start playback/);
      const playBox = await page.locator('#listen-sheet-play').boundingBox();
      assert.ok(playBox && playBox.height >= 44 && playBox.width >= 44, 'touch target at ' + width);
      assert.equal(await page.locator('#room-participants .speaking').count(), 0);
      await page.locator('#listen-sheet-close').click();
    } else {
      const rail = await page.locator('#listen-editions').innerText();
      quotes.push(width + 'x' + height + ' rail: ' + JSON.stringify(rail.slice(0, 180)));
      assert.doesNotMatch(rail, /audio available/i);
      const playBox = await page.locator('#play').boundingBox();
      assert.ok(playBox && playBox.height >= 44, 'desktop play target at ' + width);
    }
  }
  console.log('audio playback check passed (' + readable + ' readable rooms, 0 provider requests)');
} finally {
  if (quotes.length) console.log(quotes.map(line => 'QUOTE ' + line).join('\n'));
  await browser.close();
  if (child) child.kill('SIGTERM');
}
