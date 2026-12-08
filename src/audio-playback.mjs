/**
 * One visitor playback session. Device speech, a reviewed performance, and a
 * reviewed discussion never run together. Late callbacks are ignored after
 * Stop, a scene change, or an edition change.
 */

import { cueSpeaker } from './audio-release.mjs';

function idleState(extra = {}) {
  return {
    phase: 'idle',
    edition: null,
    sceneId: null,
    positionMs: 0,
    durationMs: 0,
    turnIndex: 0,
    turnCount: 0,
    highlight: null,
    message: '',
    resumeReady: false,
    ...extra,
  };
}

export function createPlaybackController({ createMedia, createSpeech } = {}) {
  let token = 0;
  let media = null;
  let speech = null;
  let scene = null;
  let recording = null;
  let state = idleState();
  const listeners = new Set();

  function snapshot() {
    return { ...state };
  }
  function publish(patch) {
    state = { ...state, ...patch, sceneId: scene?.sceneId || null };
    for (const listener of listeners) listener(snapshot());
    return snapshot();
  }
  function invalidate() {
    token += 1;
    const current = token;
    try { media?.stop(); } catch { /* the element may already be gone */ }
    try { speech?.cancel(); } catch { /* device speech may already be idle */ }
    media = null;
    return current;
  }
  function fail(message) {
    token += 1;
    try { media?.stop(); } catch { /* keep the transcript if the element throws */ }
    media = null;
    const text = /transcript/i.test(message || '') ? message : (message || 'Playback failed.') + ' The written transcript is still available.';
    return publish({ phase: 'error', highlight: null, message: text, resumeReady: false });
  }

  function bindScene(next) {
    const previous = scene;
    const sameScene = previous && previous.sceneId === next.sceneId;
    const sameScript = sameScene && previous.scriptRevision === next.scriptRevision;
    const sameBasis = sameScene && previous.basisRevision === next.basisRevision;
    const active = state.phase === 'playing' || state.phase === 'paused' || state.phase === 'loading';
    const preservePerformance = active && sameScript && (state.edition === 'device' || state.edition === 'elevenlabs');
    const preserveDiscussion = active && sameBasis && state.edition === 'notebooklm';
    if (!sameScene || (active && !preservePerformance && !preserveDiscussion)) {
      invalidate();
      scene = next;
      recording = null;
      return publish(idleState({ edition: null, turnCount: next.turns?.length || 0 }));
    }
    scene = next;
    return publish({ turnCount: next.turns?.length || state.turnCount });
  }

  function selectEdition(choice) {
    invalidate();
    recording = choice && choice.edition ? choice : null;
    return publish(idleState({
      edition: choice?.edition || choice?.id || null,
      turnCount: scene?.turns?.length || 0,
      durationMs: choice?.durationMs || 0,
    }));
  }

  async function playDevice(id, fromTurn) {
    if (!speech?.supported()) {
      return fail('No compatible installed voice. The written transcript remains available.');
    }
    const turns = scene.turns || [];
    for (let index = fromTurn; index < turns.length; index += 1) {
      if (id !== token) return snapshot();
      const turn = turns[index];
      const highlight = turn.speaker || null;
      publish({ phase: 'playing', turnIndex: index, turnCount: turns.length, highlight, message: '' });
      try {
        const result = await speech.speak(turn);
        if (id !== token || result?.cancelled) return snapshot();
      } catch (error) {
        if (id !== token) return snapshot();
        return fail(error.message || 'Device speech stopped. The written transcript remains available.');
      }
    }
    if (id !== token) return snapshot();
    return publish({ phase: 'ended', highlight: null, message: '', turnIndex: 0 });
  }

  async function playRecorded(id, fromMs) {
    const current = recording;
    if (!current?.mediaUrl || !createMedia) {
      return fail('This recording is not available. The written transcript remains available.');
    }
    publish({ phase: 'loading', highlight: null, message: 'Loading recording', durationMs: current.durationMs || 0 });
    const item = createMedia();
    media = item;
    item.subscribe({
      time(ms) {
        if (id !== token || state.phase === 'paused' || state.phase === 'error' || state.phase === 'ended') return;
        const cue = current.edition === 'notebooklm' ? null : (current.turnCues || []).find(item => ms >= item.startMs && ms < item.endMs);
        const turnIndex = cue && scene?.turns ? scene.turns.findIndex(turn => turn.turnId === cue.turnId) : -1;
        publish({ phase: 'playing', positionMs: ms, highlight: cue ? cue.speaker : null, turnIndex, message: '' });
      },
      ended() {
        if (id !== token) return;
        publish({ phase: 'ended', highlight: null, message: '', positionMs: state.durationMs });
      },
      error(info) {
        if (id !== token) return;
        const range = info === 'range' || /range/i.test(String(info || ''));
        fail(range
          ? 'The recording could not satisfy a Range request. The written transcript is still available.'
          : 'This recording failed to play. The written transcript is still available.');
      },
    });
    try {
      const meta = await item.load(current.mediaUrl);
      if (id !== token) return snapshot();
      const durationMs = meta?.durationMs || current.durationMs;
      if (current.durationMs && durationMs && Math.abs(durationMs - current.durationMs) > 750) {
        item.stop();
        return fail('This file does not match the reviewed duration. The written transcript is still available.');
      }
      if (fromMs > 0) item.seek(fromMs);
      await item.play();
      if (id !== token) {
        item.stop();
        return snapshot();
      }
      return publish({ phase: 'playing', durationMs, positionMs: fromMs, message: '' });
    } catch (error) {
      if (id !== token) return snapshot();
      return fail(error.message || 'This recording could not be loaded. The written transcript is still available.');
    }
  }

  async function play() {
    if (!scene || !state.edition || state.phase === 'playing' || state.phase === 'loading') return snapshot();
    const fromMs = state.phase === 'paused' ? state.positionMs : 0;
    const fromTurn = state.phase === 'paused' ? state.turnIndex : 0;
    const id = invalidate();
    if (state.edition === 'device') return playDevice(id, fromTurn);
    return playRecorded(id, fromMs);
  }

  function pause() {
    if (state.phase !== 'playing' && state.phase !== 'loading') return snapshot();
    if (state.edition === 'device') {
      try { speech?.cancel(); } catch { /* already quiet */ }
      token += 1;
      return publish({ phase: 'paused', resumeReady: true, highlight: null });
    }
    try { media?.pause(); } catch { /* the element reports pause through its own event */ }
    return publish({ phase: 'paused', resumeReady: true });
  }

  function stop() {
    invalidate();
    return publish(idleState({
      edition: state.edition,
      turnCount: scene?.turns?.length || 0,
      durationMs: recording?.durationMs || 0,
    }));
  }

  function seek(ms) {
    if (state.edition !== 'elevenlabs' && state.edition !== 'notebooklm') return snapshot();
    if (state.phase !== 'playing' && state.phase !== 'paused') return snapshot();
    const duration = state.durationMs || recording?.durationMs || 0;
    const next = Math.max(0, Math.min(duration, Math.round(ms)));
    try { media?.seek(next); } catch { /* keyboard seeking still reports the requested time */ }
    const highlight = state.edition === 'notebooklm' ? null : cueSpeaker(recording?.turnCues, next);
    return publish({ positionMs: next, highlight, phase: state.phase === 'ended' ? 'paused' : state.phase });
  }

  async function replay() {
    invalidate();
    publish(idleState({
      edition: state.edition,
      turnCount: scene?.turns?.length || 0,
      durationMs: recording?.durationMs || 0,
    }));
    return play();
  }

  function pauseForOverlay() {
    if (state.phase !== 'playing' && state.phase !== 'loading') return snapshot();
    return pause();
  }

  return {
    getState: snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    bindScene,
    selectEdition,
    play,
    pause,
    stop,
    seek,
    replay,
    pauseForOverlay,
    setSpeech(next) { speech = next; },
  };
}
