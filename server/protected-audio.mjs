/**
 * Same-origin MP3 delivery for a protected preview.
 * This is not the public Cloudinary release schema. Unauthenticated requests
 * are rejected. Paths are pinned to a scene, edition, language, revision, and take.
 */
import { readFile, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { demoAccessDecision } from './archive-services.mjs';
import { PROTECTED_AUDIO_PATH } from '../src/audio-release.mjs';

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
  if (!PROTECTED_AUDIO_PATH.test(url.pathname)) {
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
  const [, sceneId, edition, language, basisRevision, takeId] = PROTECTED_AUDIO_PATH.exec(url.pathname);
  if (!root) {
    res.writeHead(404, { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end('Not found');
    return;
  }
  try {
    const base = await realpathImpl(root);
    const file = await realpathImpl(resolve(base, sceneId, edition, language, basisRevision, takeId + '.mp3'));
    if (file !== base && !file.startsWith(base + sep)) throw new Error('outside audio root');
    const bytes = await readFileImpl(file);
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
