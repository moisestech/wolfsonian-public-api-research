/**
 * Public recordings follow docs/design/conversation-audio/release.schema.json.
 * A protected preview uses a separate same-origin policy and is not a public URL.
 * An edition is playable only when identity, revision, media, review, and transcript agree.
 */

export const EMPTY_MANIFEST = Object.freeze({ schemaVersion: 1, recordings: [] });

export const VISITOR_EDITIONS = Object.freeze({
  device: 'Read aloud · device',
  elevenlabs: 'Hear the scene · AI performance of an imagined exchange',
  notebooklm: 'Research discussion · two AI hosts',
});

const HEX = /^[0-9a-f]{64}$/;
const SCENE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TAKE = /^take-[0-9]+$/;
const LANG = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const TURN = /^t[0-9]{3,}$/;
const SPEAKER = /^(?:object:.+|perspective:archivist)$/;
const PUBLIC_MEDIA = /^https:\/\/res\.cloudinary\.com\/dck5rzi4h\/video\/upload\/v[1-9][0-9]*\/archive-dreams\/audio\/reviewed\/([a-z0-9-]+)\/(elevenlabs|notebooklm)\/([a-zA-Z0-9-]+)\/([0-9a-f]{64})\/(take-[0-9]+)\.mp3$/;
export const PROTECTED_AUDIO_PATH = /^\/api\/archive-society\/audio\/([a-z0-9-]+)\/(elevenlabs|notebooklm)\/([a-zA-Z0-9-]+)\/([0-9a-f]{64})\/(take-[0-9]+)\.mp3$/;

const PRIVATE_TEXT = /notebook\.google\.com|drive\.google\.com|docs\.google\.com|DEMO_GATE_PASSWORD|ELEVENLABS_API|xi-api-key/i;

export function protectedMediaPath({ sceneId, edition, language, basisRevision, takeId }) {
  return `/api/archive-society/audio/${sceneId}/${edition}/${language}/${basisRevision}/${takeId}.mp3`;
}

function fail(reasons, reason) {
  reasons.push(reason);
  return false;
}

function mediaParts(recording, audience) {
  const url = recording?.media?.url;
  const pattern = audience === 'protected-preview' ? PROTECTED_AUDIO_PATH : PUBLIC_MEDIA;
  const match = typeof url === 'string' ? pattern.exec(url) : null;
  if (!match) return null;
  return { sceneId: match[1], edition: match[2], language: match[3], basisRevision: match[4], takeId: match[5] };
}

function cuesValid(recording, turns, durationMs, reasons) {
  const cues = recording.turnCues;
  if (!Array.isArray(cues)) return fail(reasons, 'malformed-cues');
  const byId = new Map(turns.map(turn => [turn.turnId, turn.speaker]));
  let previousEnd = 0;
  for (const cue of cues) {
    if (!cue || !TURN.test(cue.turnId || '') || !SPEAKER.test(cue.speaker || '')) return fail(reasons, 'malformed-cues');
    if (byId.get(cue.turnId) !== cue.speaker) return fail(reasons, 'malformed-cues');
    if (!Number.isInteger(cue.startMs) || !Number.isInteger(cue.endMs)) return fail(reasons, 'malformed-cues');
    if (cue.startMs < 0 || cue.startMs >= cue.endMs || cue.endMs > durationMs) return fail(reasons, 'malformed-cues');
    if (cue.startMs < previousEnd) return fail(reasons, 'malformed-cues');
    previousEnd = cue.endMs;
  }
  return true;
}

export function assessRecording(recording, context) {
  const reasons = [];
  const audience = context.audience === 'protected-preview' ? 'protected-preview' : 'public';
  if (!recording || typeof recording !== 'object') return { playable: false, reasons: ['malformed'] };
  if (audience === 'public') {
    const extra = Object.keys(recording).filter(key => !['sceneId', 'edition', 'language', 'basisRevision', 'takeId', 'media', 'turnCues', 'sourceUrls', 'discussionTranscript', 'chapters'].includes(key));
    if (extra.length) reasons.push('unreviewed');
  } else if (recording.review === 'withdrawn') {
    reasons.push('withdrawn');
  } else if (recording.review !== 'release-approved') {
    reasons.push('unreviewed');
  }
  if (recording.sceneId !== context.sceneId || !SCENE.test(recording.sceneId || '')) reasons.push('identity');
  if (recording.language !== (context.language || 'en') || !LANG.test(recording.language || '')) reasons.push('identity');
  if (!TAKE.test(recording.takeId || '') || !HEX.test(recording.basisRevision || '')) reasons.push('identity');
  const parts = mediaParts(recording, audience);
  if (!parts
    || parts.sceneId !== recording.sceneId
    || parts.edition !== recording.edition
    || parts.language !== recording.language
    || parts.basisRevision !== recording.basisRevision
    || parts.takeId !== recording.takeId) reasons.push('identity');
  const media = recording.media;
  if (!media || media.mimeType !== 'audio/mpeg' || !HEX.test(media.sha256 || '') || !Number.isInteger(media.durationMs) || media.durationMs < 1) {
    reasons.push('media');
  }
  if (context.mediaSha256 && media?.sha256 !== context.mediaSha256) reasons.push('checksum');
  const hosts = new Set(context.hosts || []);
  if (recording.edition === 'elevenlabs') {
    if (recording.basisRevision !== context.scriptRevision) reasons.push('stale-script');
    if (recording.discussionTranscript || recording.chapters || recording.sourceUrls) reasons.push('malformed');
    if (!cuesValid(recording, context.turns || [], media?.durationMs || 0, reasons)) {
      /* reason already recorded */
    }
    if (Array.isArray(recording.turnCues)) for (const cue of recording.turnCues) {
      if (typeof cue?.speaker === 'string' && cue.speaker.startsWith('object:')) {
        const accession = cue.speaker.slice('object:'.length);
        if (!hosts.has(accession)) reasons.push('malformed-cues');
      }
    }
  } else if (recording.edition === 'notebooklm') {
    if (!context.basisRevision || recording.basisRevision !== context.basisRevision) reasons.push('mismatched-basis');
    if (recording.turnCues) reasons.push('malformed-cues');
    const transcript = recording.discussionTranscript;
    const sources = recording.sourceUrls;
    if (!transcript || !sources?.length) reasons.push('absent-transcript');
    else {
      const known = context.transcripts?.[transcript.path];
      if (!known || known !== transcript.sha256 || !HEX.test(transcript.sha256 || '')) reasons.push('absent-transcript');
      if (!sources.every(url => typeof url === 'string' && url.startsWith('https://') && !PRIVATE_TEXT.test(url))) reasons.push('private-source');
    }
  } else reasons.push('edition');
  const text = JSON.stringify(recording);
  if (PRIVATE_TEXT.test(text)) reasons.push('private-source');
  const unique = [...new Set(reasons)];
  return { playable: unique.length === 0, reasons: unique };
}

export function validatePublicManifest(manifest) {
  const errors = [];
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.recordings) || Object.keys(manifest).some(key => key !== 'schemaVersion' && key !== 'recordings')) {
    return { ok: false, errors: ['manifest'], recordings: [] };
  }
  manifest.recordings.forEach((recording, index) => {
    const decision = assessRecording(recording, {
      audience: 'public',
      sceneId: recording?.sceneId,
      language: recording?.language,
      scriptRevision: recording?.edition === 'elevenlabs' ? recording?.basisRevision : 'not-a-performance',
      basisRevision: recording?.edition === 'notebooklm' ? recording?.basisRevision : null,
      hosts: (recording?.turnCues || []).filter(cue => cue?.speaker?.startsWith('object:')).map(cue => cue.speaker.slice('object:'.length)),
      turns: (recording?.turnCues || []).map(cue => ({ turnId: cue.turnId, speaker: cue.speaker })),
      transcripts: recording?.discussionTranscript ? { [recording.discussionTranscript.path]: recording.discussionTranscript.sha256 } : {},
    });
    if (!decision.playable) errors.push(index + ':' + decision.reasons.join(','));
  });
  return { ok: errors.length === 0, errors, recordings: errors.length ? [] : manifest.recordings };
}

export async function auditPublicRelease(manifest, lookup, { requireBytes = false } = {}) {
  const structural = validatePublicManifest(manifest);
  if (!structural.ok) return structural;
  const errors = [];
  for (const recording of manifest.recordings) {
    const scene = await lookup(recording.sceneId);
    if (!scene) {
      errors.push(recording.sceneId + ':unknown-scene');
      continue;
    }
    if (requireBytes && !HEX.test(scene.mediaSha256 || '')) errors.push(recording.sceneId + ':unverified-bytes');
    const decision = assessRecording(recording, {
      audience: 'public',
      sceneId: scene.id || recording.sceneId,
      language: scene.language || 'en',
      hosts: scene.hosts,
      scriptRevision: scene.scriptRevision,
      basisRevision: scene.basisRevision,
      turns: scene.turns,
      transcripts: scene.transcripts || {},
      mediaSha256: scene.mediaSha256,
    });
    if (!decision.playable) errors.push(recording.sceneId + ':' + decision.reasons.join(','));
  }
  return { ok: errors.length === 0, errors, recordings: errors.length ? [] : manifest.recordings };
}

export function resolvePlayableEditions(context) {
  const manifest = context.manifest;
  const structural = context.audience === 'protected-preview'
    ? { ok: Boolean(manifest && manifest.schemaVersion === 1 && Array.isArray(manifest.recordings)), recordings: manifest?.recordings || [] }
    : validatePublicManifest(manifest);
  if (!structural.ok) return [];
  const grouped = new Map();
  for (const recording of structural.recordings) {
    if (recording.sceneId !== context.sceneId) continue;
    const key = recording.edition + '\n' + recording.language;
    const list = grouped.get(key) || [];
    list.push(recording);
    grouped.set(key, list);
  }
  const playable = [];
  for (const list of grouped.values()) {
    if (list.length !== 1) continue;
    const decision = assessRecording(list[0], context);
    if (!decision.playable) continue;
    const recording = list[0];
    playable.push({
      edition: recording.edition,
      label: VISITOR_EDITIONS[recording.edition],
      sceneId: recording.sceneId,
      language: recording.language,
      basisRevision: recording.basisRevision,
      takeId: recording.takeId,
      mediaUrl: recording.media.url,
      durationMs: recording.media.durationMs,
      sha256: recording.media.sha256,
      turnCues: recording.edition === 'elevenlabs' ? recording.turnCues : [],
      transcript: recording.discussionTranscript || null,
      sourceUrls: recording.edition === 'notebooklm' ? recording.sourceUrls : [],
    });
  }
  return playable;
}

export function cueSpeaker(cues, timeMs) {
  if (!Array.isArray(cues) || !cues.length || !Number.isFinite(timeMs)) return null;
  for (const cue of cues) {
    if (timeMs >= cue.startMs && timeMs < cue.endMs) return cue.speaker;
  }
  return null;
}
