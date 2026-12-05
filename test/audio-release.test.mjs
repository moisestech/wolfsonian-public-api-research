import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { basisRevision, scriptCanonical, scriptRevision } from '../src/audio-revisions.mjs';
import { EMPTY_MANIFEST, assessRecording, auditPublicRelease, cueSpeaker, protectedMediaPath, resolvePlayableEditions, validatePublicManifest } from '../src/audio-release.mjs';
import { createPlaybackController } from '../src/audio-playback.mjs';
import { handleProtectedAudio } from '../server/protected-audio.mjs';

const TOKEN = 'TEST_ONLY_PRIVATE_DEMO_TOKEN_12345';
const BASIS = 'a'.repeat(64);
const SHA = 'b'.repeat(64);
const TEXT_SHA = 'c'.repeat(64);
const SCENE = 'program-and-booklet';
const LINES = [['object:86.19.57', 'My 1939 title addresses the reader directly.'], ['object:XB1992.1640', 'My 1940 cover says Futurama.']];
const TURNS = LINES.map(([speaker], index) => ({ turnId: 't' + String(index + 1).padStart(3, '0'), speaker }));
const HOSTS = ['86.19.57', 'XB1992.1640'];

function digest(sceneId, lines) {
  return createHash('sha256').update(scriptCanonical(sceneId, lines), 'utf8').digest('hex');
}

function performance(revision = digest(SCENE, LINES), cues) {
  return {
    sceneId: SCENE, edition: 'elevenlabs', language: 'en', basisRevision: revision, takeId: 'take-1',
    media: {
      url: `https://res.cloudinary.com/dck5rzi4h/video/upload/v3/archive-dreams/audio/reviewed/${SCENE}/elevenlabs/en/${revision}/take-1.mp3`,
      sha256: SHA, mimeType: 'audio/mpeg', durationMs: 2000,
    },
    turnCues: cues || [
      { turnId: 't001', speaker: 'object:86.19.57', startMs: 0, endMs: 800 },
      { turnId: 't002', speaker: 'object:XB1992.1640', startMs: 1200, endMs: 2000 },
    ],
  };
}

function discussion(revision = BASIS) {
  return {
    sceneId: SCENE, edition: 'notebooklm', language: 'en', basisRevision: revision, takeId: 'take-1',
    review: 'release-approved',
    media: {
      url: protectedMediaPath({ sceneId: SCENE, edition: 'notebooklm', language: 'en', basisRevision: revision, takeId: 'take-1' }),
      sha256: SHA, mimeType: 'audio/mpeg', durationMs: 1500,
    },
    sourceUrls: ['https://wolfsonian.org/_assets/docs/checklist_worlds-fairs.pdf'],
    discussionTranscript: {
      path: `/demo/archive-society/audio-text/${SCENE}/en/${revision}/take-1.txt`,
      sha256: TEXT_SHA,
    },
  };
}

function context(extra = {}) {
  return {
    audience: 'public',
    sceneId: SCENE,
    language: 'en',
    hosts: HOSTS,
    scriptRevision: digest(SCENE, LINES),
    basisRevision: BASIS,
    turns: TURNS,
    transcripts: { [discussion().discussionTranscript.path]: TEXT_SHA },
    ...extra,
  };
}

test('the browser digest matches the planner hash and keeps a comma accession whole', async () => {
  const lines = [['object:85.7.383a,b', 'A world can fit in your hands.']];
  assert.equal(await scriptRevision('globe-and-theme-center', lines), digest('globe-and-theme-center', lines));
  assert.equal(lines[0][0], 'object:85.7.383a,b');
  const pairs = [['https://wolfsonian.org/b', 'b'.repeat(64)], ['https://wolfsonian.org/a', 'a'.repeat(64)]];
  const first = await basisRevision({ sceneId: SCENE, briefSha256: SHA, sourcePairs: pairs, focusPrompt: 'Listen', format: 'debate' });
  const reversed = await basisRevision({ sceneId: SCENE, briefSha256: SHA, sourcePairs: [...pairs].reverse(), focusPrompt: 'Listen', format: 'debate' });
  assert.equal(first, reversed);
});

test('an empty manifest exposes no playable recording', async () => {
  assert.deepEqual(validatePublicManifest(EMPTY_MANIFEST), { ok: true, errors: [], recordings: [] });
  assert.deepEqual(resolvePlayableEditions({ ...context(), manifest: EMPTY_MANIFEST }), []);
  assert.equal(validatePublicManifest({ schemaVersion: 1, recordings: [], notebookUrl: 'https://notebook.google.com/x' }).ok, false);
  const cleared = await auditPublicRelease(EMPTY_MANIFEST, async () => null, { requireBytes: true });
  assert.equal(cleared.ok, true);
  const held = await auditPublicRelease({ schemaVersion: 1, recordings: [performance()] }, async () => ({ id: SCENE, hosts: HOSTS, scriptRevision: BASIS, turns: TURNS }), { requireBytes: true });
  assert.equal(held.ok, false);
  assert.ok(held.errors.some(error => error.includes('unverified-bytes')));
});

test('a performance stays bound to the accession when screen positions reverse', () => {
  const recording = performance();
  const forward = assessRecording(recording, context());
  const reversed = assessRecording(recording, context({ hosts: [...HOSTS].reverse() }));
  assert.equal(forward.playable, true);
  assert.equal(reversed.playable, true);
  assert.equal(cueSpeaker(recording.turnCues, 100), 'object:86.19.57');
  assert.equal(cueSpeaker(recording.turnCues, 1000), null);
  assert.equal(cueSpeaker([], 100), null);
  const swapped = performance();
  swapped.turnCues = [{ turnId: 't001', speaker: 'objectA', startMs: 0, endMs: 800 }];
  assert.equal(assessRecording(swapped, context()).playable, false);
});

test('a changed word or speaker order makes the performance ineligible', () => {
  const changed = performance(digest(SCENE, [[LINES[0][0], LINES[0][1] + '?'], LINES[1]]));
  assert.equal(assessRecording(changed, context()).reasons.includes('stale-script'), true);
  const reordered = performance(digest(SCENE, [LINES[1], LINES[0]]));
  assert.equal(assessRecording(reordered, context()).playable, false);
  const wrongSpeaker = performance();
  wrongSpeaker.turnCues = [{ turnId: 't001', speaker: 'object:XB1992.1640', startMs: 0, endMs: 800 }];
  assert.equal(assessRecording(wrongSpeaker, context()).reasons.includes('malformed-cues'), true);
});

test('a discussion plays only with its own transcript and never borrows object cues', () => {
  const entry = discussion();
  delete entry.review;
  entry.media.url = `https://res.cloudinary.com/dck5rzi4h/video/upload/v3/archive-dreams/audio/reviewed/${SCENE}/notebooklm/en/${BASIS}/take-1.mp3`;
  assert.equal(assessRecording(entry, context()).playable, true);
  const missing = discussion();
  delete missing.review;
  missing.media.url = entry.media.url;
  delete missing.discussionTranscript;
  assert.equal(assessRecording(missing, context()).reasons.includes('absent-transcript'), true);
  const cued = { ...entry, turnCues: [] };
  assert.equal(assessRecording(cued, context()).playable, false);
  const held = discussion();
  assert.equal(assessRecording({ ...held, review: 'in-review' }, context({ audience: 'protected-preview' })).reasons.includes('unreviewed'), true);
  assert.equal(assessRecording({ ...held, review: 'withdrawn' }, context({ audience: 'protected-preview' })).reasons.includes('withdrawn'), true);
  const released = assessRecording(held, context({ audience: 'protected-preview' }));
  assert.equal(released.playable, true);
});

test('public delivery rejects arbitrary and protected URLs', () => {
  const recording = performance();
  recording.media.url = 'https://example.com/take-1.mp3';
  assert.equal(validatePublicManifest({ schemaVersion: 1, recordings: [recording] }).ok, false);
  recording.media.url = protectedMediaPath({ sceneId: SCENE, edition: 'elevenlabs', language: 'en', basisRevision: recording.basisRevision, takeId: 'take-1' });
  assert.equal(assessRecording(recording, context()).playable, false);
  const manifest = { schemaVersion: 1, recordings: [performance(), discussion()] };
  manifest.recordings[1].review = undefined;
  delete manifest.recordings[1].review;
  manifest.recordings[1].media.url = `https://res.cloudinary.com/dck5rzi4h/video/upload/v3/archive-dreams/audio/reviewed/${SCENE}/notebooklm/en/${BASIS}/take-1.mp3`;
  const editions = resolvePlayableEditions({ ...context(), manifest });
  assert.deepEqual(editions.map(item => item.edition).sort(), ['elevenlabs', 'notebooklm']);
  const duplicate = { ...context(), manifest: { schemaVersion: 1, recordings: [performance(), performance()] } };
  assert.deepEqual(resolvePlayableEditions(duplicate), []);
});

test('playback switches, seeks, and drops late callbacks without calling another transport', async () => {
  const events = [];
  let handlers = {};
  const media = () => ({
    load: async () => ({ durationMs: 2000 }),
    play: async () => { events.push('media-play'); },
    pause: () => { events.push('media-pause'); },
    stop: () => { events.push('media-stop'); },
    seek: ms => { events.push(['seek', ms]); },
    subscribe(next) { handlers = next; },
  });
  const speechCalls = [];
  let releaseSpeech = () => {};
  const controller = createPlaybackController({ createMedia: media });
  controller.setSpeech({
    supported: () => true,
    speak: turn => {
      speechCalls.push(turn.text);
      return new Promise(resolve => { releaseSpeech = () => resolve({ cancelled: true }); });
    },
    cancel: () => { events.push('speech-cancel'); releaseSpeech(); },
  });
  const turns = LINES.map(([speaker, text]) => ({ speaker, text, role: 'objectA' }));
  controller.bindScene({ sceneId: SCENE, scriptRevision: digest(SCENE, LINES), basisRevision: BASIS, turns });
  const choice = resolvePlayableEditions({ ...context(), manifest: { schemaVersion: 1, recordings: [performance()] } })[0];
  controller.selectEdition(choice);
  await controller.play();
  assert.equal(controller.getState().phase, 'playing');
  handlers.time(100);
  assert.equal(controller.getState().highlight, 'object:86.19.57');
  handlers.time(1000);
  assert.equal(controller.getState().highlight, null);
  controller.seek(1200);
  assert.equal(controller.getState().positionMs, 1200);
  controller.pause();
  assert.equal(controller.getState().phase, 'paused');
  assert.equal(controller.getState().resumeReady, true);
  controller.selectEdition({ id: 'device', edition: 'device' });
  handlers.ended();
  assert.equal(controller.getState().phase, 'idle');
  assert.equal(speechCalls.length, 0);
  const pending = controller.play();
  assert.equal(speechCalls.length, 1);
  controller.stop();
  await pending;
  assert.equal(events.includes('speech-cancel'), true);
  assert.equal(controller.getState().phase, 'idle');
  const broken = createPlaybackController({
    createMedia: () => ({ load: async () => { throw new Error('missing'); }, play() {}, pause() {}, stop() {}, seek() {}, subscribe() {} }),
  });
  broken.setSpeech({ supported: () => true, speak: () => { speechCalls.push('fallback'); return Promise.resolve(); }, cancel() {} });
  broken.bindScene({ sceneId: SCENE, scriptRevision: digest(SCENE, LINES), basisRevision: BASIS, turns });
  broken.selectEdition(choice);
  await broken.play();
  assert.equal(broken.getState().phase, 'error');
  assert.match(broken.getState().message, /transcript/);
  assert.equal(speechCalls.includes('fallback'), false);
});

test('a research recording never lights an object and a scene change resets the session', async () => {
  let handlers = {};
  const controller = createPlaybackController({
    createMedia: () => ({
      load: async () => ({ durationMs: 1500 }),
      play: async () => {},
      pause() {}, stop() {}, seek() {},
      subscribe(next) { handlers = next; },
    }),
  });
  const entry = discussion();
  delete entry.review;
  entry.media.url = `https://res.cloudinary.com/dck5rzi4h/video/upload/v3/archive-dreams/audio/reviewed/${SCENE}/notebooklm/en/${BASIS}/take-1.mp3`;
  const choice = resolvePlayableEditions({ ...context(), manifest: { schemaVersion: 1, recordings: [entry] } })[0];
  controller.bindScene({ sceneId: SCENE, scriptRevision: digest(SCENE, LINES), basisRevision: BASIS, turns: [] });
  controller.selectEdition(choice);
  await controller.play();
  handlers.time(40);
  assert.equal(controller.getState().highlight, null);
  controller.bindScene({ sceneId: 'radio-and-television', scriptRevision: 'd'.repeat(64), basisRevision: BASIS, turns: [] });
  handlers.ended();
  assert.equal(controller.getState().phase, 'idle');
  assert.equal(controller.getState().sceneId, 'radio-and-television');
  controller.bindScene({ sceneId: 'radio-and-television', scriptRevision: 'd'.repeat(64), basisRevision: BASIS, turns: [] });
  assert.equal(controller.getState().phase, 'idle');
});

test('protected audio rejects anonymous requests and serves a pinned range', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archive-audio-'));
  const revision = 'e'.repeat(64);
  const directory = join(root, 'program-and-booklet', 'elevenlabs', 'en', revision);
  await mkdir(directory, { recursive: true });
  const bytes = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00]);
  await writeFile(join(directory, 'take-1.mp3'), bytes);
  const server = http.createServer((req, res) => handleProtectedAudio(req, res, { env: { ARCHIVE_DEMO_ACCESS_TOKEN: TOKEN }, root }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const path = `/api/archive-society/audio/program-and-booklet/elevenlabs/en/${revision}/take-1.mp3`;
  try {
    const anonymous = await fetch('http://127.0.0.1:' + port + path);
    assert.equal(anonymous.status, 401);
    const wrong = await fetch('http://127.0.0.1:' + port + path.replace(revision, 'f'.repeat(64)), { headers: { Authorization: 'Bearer ' + TOKEN } });
    assert.equal(wrong.status, 404);
    const ranged = await fetch('http://127.0.0.1:' + port + path, { headers: { Authorization: 'Bearer ' + TOKEN, Range: 'bytes=1-3' } });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-type'), 'audio/mpeg');
    assert.match(ranged.headers.get('cache-control'), /private/);
    assert.equal(ranged.headers.get('content-range'), 'bytes 1-3/8');
    assert.equal(Buffer.from(await ranged.arrayBuffer()).length, 3);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('protected room manifest returns only a reviewed take with its verified private transcript', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archive-audio-manifest-'));
  const transcript = 'Host A: Fixture for protected playback.\n';
  const relative = `${SCENE}/notebooklm/en/${BASIS}/take-1.txt`;
  const recording = discussion();
  const bytes = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
  recording.media.sha256 = createHash('sha256').update(bytes).digest('hex');
  recording.discussionTranscript = { path: relative, sha256: createHash('sha256').update(transcript).digest('hex') };
  const manifest = { schemaVersion: 1, basisRevisions: { [SCENE]: BASIS }, recordings: [recording] };
  const config = join(root, 'manifest.json');
  const server = http.createServer((req, res) => handleProtectedAudio(req, res, { env: { ARCHIVE_DEMO_ACCESS_TOKEN: TOKEN }, root }));
  try {
    await mkdir(join(root, SCENE, 'notebooklm', 'en', BASIS), { recursive: true });
    await writeFile(join(root, relative), transcript);
    const mediaFile = join(root, relative.replace(/\.txt$/, '.mp3'));
    await writeFile(mediaFile, bytes);
    await writeFile(config, JSON.stringify(manifest));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/api/archive-society/audio/';
    const endpoint = base + 'manifest/' + SCENE;
    const headers = { Authorization: 'Bearer ' + TOKEN };
    assert.equal((await fetch(endpoint)).status, 401);
    assert.equal((await fetch(base + relative, { headers })).status, 404);
    const response = await fetch(endpoint, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const preview = await response.json();
    assert.deepEqual(preview.manifest.recordings, [recording]);
    assert.deepEqual(preview.transcripts, { [relative]: transcript });
    assert.equal(validatePublicManifest(preview.manifest).ok, false);
    const mediaUrl = new URL(recording.media.url, base);
    const media = await fetch(mediaUrl, { headers: { ...headers, Range: 'bytes=0-1' } });
    assert.equal(media.status, 206);
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), bytes.subarray(0, 2));
    await writeFile(mediaFile, 'Changed after review');
    assert.equal((await fetch(mediaUrl, { headers })).status, 404);
    await writeFile(mediaFile, bytes);
    await writeFile(join(root, relative), 'Changed after review');
    assert.equal((await fetch(endpoint, { headers })).status, 404);
    await writeFile(join(root, relative), transcript);
    recording.review = 'withdrawn';
    await writeFile(config, JSON.stringify(manifest));
    assert.equal((await fetch(endpoint, { headers })).status, 404);
    assert.equal((await fetch(mediaUrl, { headers })).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});
