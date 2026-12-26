/**
 * Safely merges a compact or full scoreboard update into the previous
 * scoreboard state without overwriting the full `innings` object map
 * (`{ 1: {...}, 2: {...} }`) with a numeric innings indicator (`1` or `2`).
 */
export function mergeScoreboardSnapshot(prev, snapshot, seq) {
  if (!snapshot || typeof snapshot !== 'object') {
    return prev;
  }

  const { innings: incomingInnings, currentInnings: incomingCurrentInnings, ...rest } = snapshot;

  const prevInningsMap =
    prev && prev.innings && typeof prev.innings === 'object' && !Array.isArray(prev.innings)
      ? prev.innings
      : null;

  const incomingInningsMap =
    incomingInnings && typeof incomingInnings === 'object' && !Array.isArray(incomingInnings)
      ? incomingInnings
      : null;

  const nextCurrentInnings =
    typeof incomingCurrentInnings === 'number'
      ? incomingCurrentInnings
      : typeof incomingInnings === 'number'
        ? incomingInnings
        : prev?.currentInnings ?? 1;

  const base = prev && typeof prev === 'object' ? prev : {};
  const merged = {
    ...base,
    ...rest,
    currentInnings: nextCurrentInnings,
    lastSeq: typeof seq === 'number' ? seq : snapshot.lastSeq ?? base.lastSeq ?? 0,
  };

  if (incomingInningsMap) {
    merged.innings = incomingInningsMap;
  } else if (prevInningsMap) {
    merged.innings = prevInningsMap;
  } else {
    delete merged.innings;
  }

  return merged;
}
