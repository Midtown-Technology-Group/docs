/**
 * Last known sidebar numbers, per viewer and scope, so navigation renders at once
 * while fresh counts load. Browser storage can be missing or blocked; every access is
 * guarded and a miss just means the skeleton shows as before.
 */
const PREFIX = "bifrost-docs-nav:";

export function readNavSnapshot<T>(viewerId: string, scope: string): T | null {
  if (!viewerId) return null;
  try {
    const raw = window.localStorage.getItem(`${PREFIX}${viewerId}:${scope}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeNavSnapshot(viewerId: string, scope: string, value: unknown) {
  if (!viewerId) return;
  try {
    window.localStorage.setItem(`${PREFIX}${viewerId}:${scope}`, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the live counts still render.
  }
}
