/**
 * Shared identity for a fixed performance and a research discussion.
 * The planner hashes the same canonical strings with SHA-256.
 * The visitor client uses Web Crypto so the comparison does not depend on Node.
 */

export function scriptCanonical(sceneId, lines, language = 'en') {
  return JSON.stringify(['archive-society/audio-script/v1', sceneId, language, lines]);
}

export function discussionCanonical({ sceneId, language = 'en', briefSha256, sourcePairs, focusPrompt, format }) {
  const pairs = [...sourcePairs].map(pair => [String(pair[0]), String(pair[1])]);
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return JSON.stringify(['archive-society/audio-brief/v1', sceneId, language, briefSha256, pairs, focusPrompt, format]);
}

export function performanceLines(turns) {
  return turns.map(turn => {
    const accession = turn.speakerAccession;
    let speaker = turn.speaker;
    if (accession) speaker = accession === 'archivist' ? 'perspective:archivist' : 'object:' + accession;
    else if (speaker !== 'perspective:archivist' && !String(speaker || '').startsWith('object:')) {
      throw new Error('Scripted turn has no accession');
    }
    if (typeof turn.text !== 'string' || !turn.text.trim()) throw new Error('Empty scripted turn');
    return [speaker, turn.text];
  });
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function scriptRevision(sceneId, lines, language = 'en') {
  return sha256Hex(scriptCanonical(sceneId, lines, language));
}

export async function basisRevision(input) {
  return sha256Hex(discussionCanonical(input));
}
