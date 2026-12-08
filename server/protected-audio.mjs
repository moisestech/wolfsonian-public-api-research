/**
 * Same-origin MP3 delivery for a protected preview.
 * This is not the public Cloudinary release schema. Unauthenticated requests
 * are rejected. Paths are pinned to a scene, edition, language, revision, and take.
 */
import { readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, sep } from 'node:path';
import { demoAccessDecision } from './archive-services.mjs';
import { assessRecording, PROTECTED_AUDIO_PATH } from '../src/audio-release.mjs';

const PREVIEW_SCENE_PATH = /^\/api\/archive-society\/audio\/manifest\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

async function readPrivateFile(base, path, readFileImpl, realpathImpl) {
  const file = await realpathImpl(resolve(base, path));
  if (!file.startsWith(base + sep)) throw new Error('outside audio root');
  return readFileImpl(file);
}

async function readScenePreview(base, sceneId, read) {
  const config = JSON.parse(await read(base, 'manifest.json'));
  const basisRevision = config.basisRevisions?.[sceneId];
  if (config.schemaVersion !== 1 || !/^[0-9a-f]{64}$/.test(basisRevision || '') || !Array.isArray(config.recordings)) return null;
  const candidates = config.recordings.filter(row => row?.sceneId === sceneId && row.edition === 'notebooklm' && row.language === 'en');
  if (candidates.length !== 1) return null;
  const { edition, language, takeId, media, discussionTranscript, sourceUrls, review } = candidates[0];
  const path = PROTECTED_AUDIO_PATH.exec(media?.url || '');
  if (!path || review !== 'release-approved' || candidates[0].basisRevision !== basisRevision) return null;
  const file = path.slice(1).join('/');
  const transcriptPath = file + '.txt';
  if (discussionTranscript?.path !== transcriptPath || !Array.isArray(sourceUrls)) return null;
  const bytes = await read(base, transcriptPath);
  if (!bytes.length || bytes.length > 256 * 1024 || !bytes.toString('utf8').trim()) return null;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const recording = {
    sceneId, edition, language, basisRevision, takeId, review,
    media: { url: media.url, durationMs: media.durationMs, mimeType: media.mimeType, sha256: media.sha256 },
    discussionTranscript: { path: transcriptPath, sha256: discussionTranscript.sha256 },
    sourceUrls,
  };
  if (!assessRecording(recording, {
    audience: 'protected-preview', sceneId, language, basisRevision, transcripts: { [transcriptPath]: sha256 },
  }).playable) return null;
  return {
    audience: 'protected-preview',
    manifest: { schemaVersion: 1, recordings: [recording] },
    basisRevisions: { [sceneId]: basisRevision },
    transcripts: { [transcriptPath]: bytes.toString('utf8') },
  };
}

function rangeOf(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { error: 416 };
  let start = match[1] === '' ? null : Number(match[1]);
  let end = match[2] === '' ? null : Number(match[2]);
  if (start === null && end === null) return { error: 416 };
  if (start === null) {
    if (!end) return { error: 416 };
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (end === null) end = size - 1;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) return { error: 416 };
  return { start, end: Math.min(end, size - 1) };
}

export async function handleProtectedAudio(req, res, { env = process.env, root = '', readFileImpl = readFile, realpathImpl = realpath } = {}) {
  const url = new URL(req.url, 'http://localhost');
  const manifestMatch = PREVIEW_SCENE_PATH.exec(url.pathname);
  const mediaMatch = PROTECTED_AUDIO_PATH.exec(url.pathname);
  if (!manifestMatch && !mediaMatch) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not found');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end('Method not allowed');
    return;
  }
  const access = demoAccessDecision(req, env);
  if (access) {
    res.writeHead(access.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify({ error: access.code, message: access.message }));
    return;
  }
  if (!root) {
    res.writeHead(404, { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not found');
    return;
  }
  try {
    const base = await realpathImpl(root);
    const read = (directory, file) => readPrivateFile(directory, file, readFileImpl, realpathImpl);
    if (manifestMatch) {
      const preview = await readScenePreview(base, manifestMatch[1], read);
      if (!preview) throw new Error('unavailable preview');
      res.writeHead(200, { ...PRIVATE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(preview));
      return;
    }
    const [, sceneId, edition, language, basisRevision, takeId] = mediaMatch;
    // A file under the private root is not itself a release decision.
    if (edition !== 'notebooklm') throw new Error('unsupported preview edition');
    const preview = await readScenePreview(base, sceneId, read);
    const reviewedMedia = preview?.manifest.recordings[0].media;
    if (reviewedMedia?.url !== url.pathname) throw new Error('unavailable preview');
    const bytes = await read(base, [sceneId, edition, language, basisRevision, takeId + '.mp3'].join('/'));
    if (createHash('sha256').update(bytes).digest('hex') !== reviewedMedia.sha256) {
      throw new Error('recording checksum mismatch');
    }
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      ETag: '"' + basisRevision + '-' + takeId + '"',
    };
    const range = rangeOf(req.headers.range, bytes.length);
    if (range?.error) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + bytes.length });
      res.end();
      return;
    }
    if (range) {
      const slice = bytes.subarray(range.start, range.end + 1);
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${bytes.length}`, 'Content-Length': slice.length });
      res.end(req.method === 'HEAD' ? undefined : slice);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch {
    res.writeHead(404, { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not found');
  }
}
