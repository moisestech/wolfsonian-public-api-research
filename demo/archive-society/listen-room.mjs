export function uniqueStaffTakes(recordings = []) {
  const seen = new Set();
  const takes = [];
  for (const item of recordings) {
    const key = item?.takeId || item?.mediaUrl;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    takes.push(item);
  }
  return takes;
}

export function shorterStaffTake(recordings = []) {
  return uniqueStaffTakes(recordings).slice().sort((a, b) =>
    (Number(a.durationMs) || 0) - (Number(b.durationMs) || 0)
    || String(a.takeId).localeCompare(String(b.takeId))
  )[0] || null;
}

export function formatClock(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

export function deviceVoiceAvailable(voices = []) {
  return voices.some(voice => voice.localService);
}

export function performanceTurns(episode) {
  return (episode?.turns || []).map((turn, index) => {
    const participant = episode.participants?.find(item => item.role === turn.role);
    const accession = turn.speakerAccession || participant?.accession || "";
    const speaker = turn.role === "archivist" || accession === "archivist" ? "perspective:archivist" : "object:" + accession;
    return { ...turn, turnId: "t" + String(index + 1).padStart(3, "0"), speaker, text: turn.text };
  });
}

export function paintEditionChoices(container, { choices, selected, group, onSelect }) {
  const doc = container.ownerDocument;
  container.replaceChildren();
  if (!choices.length) {
    const empty = doc.createElement("p");
    empty.className = "listen-empty";
    empty.textContent = "The written transcript is available in this room.";
    container.append(empty);
    return;
  }
  for (const choice of choices) {
    const label = doc.createElement("label");
    label.className = "listen-choice";
    const input = doc.createElement("input");
    input.type = "radio";
    input.name = group;
    input.value = choice.edition;
    input.checked = choice.edition === selected;
    input.setAttribute("aria-label", choice.label);
    input.addEventListener("change", () => onSelect(choice));
    const text = doc.createElement("span");
    text.textContent = choice.label;
    label.append(input, text);
    container.append(label);
  }
}
