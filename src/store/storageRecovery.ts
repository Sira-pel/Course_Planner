/**
 * Guards hydration against a saved schedule that can no longer be read.
 *
 * Without this, a JSON.parse error makes Zustand start from an empty plan and the
 * user's next edit silently overwrites the old (still recoverable) data. Here the
 * unreadable text is copied to a backup key, kept in memory for download, and a
 * notice is raised so the app can tell the user.
 */

export interface PersistedEnvelope<S> {
  state: S;
  version?: number;
}

export interface StorageRecoveryNotice {
  /** localStorage key holding the copy, or null if the copy could not be saved. */
  backupKey: string | null;
  /** The unreadable text exactly as it was stored. */
  raw: string;
}

let current: StorageRecoveryNotice | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function getStorageRecoveryNotice(): StorageRecoveryNotice | null {
  return current;
}

export function subscribeStorageRecoveryNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissStorageRecoveryNotice(): void {
  if (current === null) return;
  current = null;
  emit();
}

export function corruptBackupKey(name: string, now: number): string {
  return `${name}_corrupt_${now}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses the stored text. Returns null for "nothing saved" and for unreadable data;
 * in the second case the raw text is backed up via `saveBackup` first and a notice
 * is raised. `saveBackup` returns false when the copy could not be written.
 */
export function readPersistedValue<S>(
  name: string,
  raw: string | null,
  saveBackup: (key: string, value: string) => boolean,
  now: number = Date.now()
): PersistedEnvelope<S> | null {
  if (raw === null || raw.trim() === '') return null;

  let parsed: unknown;
  let readable = true;
  try {
    parsed = JSON.parse(raw);
  } catch {
    readable = false;
  }

  // Zustand always writes { state, version }; anything else is not ours to load.
  if (readable && isPlainObject(parsed) && isPlainObject(parsed.state)) {
    return parsed as unknown as PersistedEnvelope<S>;
  }

  const key = corruptBackupKey(name, now);
  let backupKey: string | null = null;
  try {
    backupKey = saveBackup(key, raw) ? key : null;
  } catch {
    backupKey = null;
  }
  current = { backupKey, raw };
  emit();
  return null;
}
