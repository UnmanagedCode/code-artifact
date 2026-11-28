import { INITIAL_OVERVIEW, parseOverviewState, serializeOverviewState, type OverviewState } from '@/lib/artifacts';

// Namespaced: the UI document shares cc's origin, so its web storage is shared with cc and every other plugin.
export const OVERVIEW_STORAGE_KEY = 'code-artifact:overview';

// Warnings, not errors: an unreadable or unwritable store only costs the remembered layout.
export function readOverviewState(): OverviewState {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(OVERVIEW_STORAGE_KEY);
  } catch (e) {
    console.warn('code-artifact: overview state ignored: sessionStorage unreadable:', e);
    return INITIAL_OVERVIEW;
  }
  const state = parseOverviewState(raw);
  if (state === null) {
    console.warn('code-artifact: overview state ignored: malformed value under', OVERVIEW_STORAGE_KEY);
    return INITIAL_OVERVIEW;
  }
  return state;
}

let writeWarned = false;

export function writeOverviewState(s: OverviewState): void {
  try {
    sessionStorage.setItem(OVERVIEW_STORAGE_KEY, serializeOverviewState(s));
  } catch (e) {
    if (!writeWarned) console.warn('code-artifact: overview state not saved: sessionStorage unwritable:', e);
    writeWarned = true;
  }
}
