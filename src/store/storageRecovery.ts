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

export interface ReadPersistedOptions<S> {
  /**
   * Backup copies already in storage, as `[key, text]` pairs. When one holds the same
   * text, it is reused instead of writing another copy on every reload.
   */
  existingBackups?: () => Array<[string, string]>;
  /** Removes a backup copy. Used only for extra copies that hold the same text. */
  removeBackup?: (key: string) => void;
  /**
   * False when the save parses but loading it would still drop the user's data, for
   * example plans the app can't use. The data then loads as usual, but the raw text
   * is backed up first and the notice is raised.
   */
  isUsable?: (state: S) => boolean;
}

function backupPrefix(name: string): string {
  return `${name}_corrupt_`;
}

/**
 * Keeps one backup copy of `raw`. If copies with the same text already exist (older
 * versions wrote one on every reload), the oldest is kept and the others are removed.
 * Returns the key that holds the copy, or null if it could not be saved.
 */
function backUpOnce<S>(
  name: string,
  raw: string,
  saveBackup: (key: string, value: string) => boolean,
  now: number,
  options: ReadPersistedOptions<S>
): string | null {
  let same: string[] = [];
  try {
    const prefix = backupPrefix(name);
    same = (options.existingBackups?.() ?? [])
      .filter(([key, value]) => key.startsWith(prefix) && value === raw)
      .map(([key]) => key)
      .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)));
  } catch {
    same = [];
  }

  if (same.length > 0) {
    for (const extra of same.slice(1)) {
      try {
        options.removeBackup?.(extra);
      } catch {
        // An extra copy that can't be removed does no harm.
      }
    }
    return same[0];
  }

  const key = corruptBackupKey(name, now);
  try {
    return saveBackup(key, raw) ? key : null;
  } catch {
    return null;
  }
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
  now: number = Date.now(),
  options: ReadPersistedOptions<S> = {}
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
    const envelope = parsed as unknown as PersistedEnvelope<S>;
    let usable = true;
    try {
      usable = options.isUsable ? options.isUsable(envelope.state) : true;
    } catch {
      usable = false;
    }
    if (usable) return envelope;

    // It loads, but the app would replace the data with an empty plan and the next
    // edit would save over it. Keep a copy first, then load what can be loaded.
    current = { backupKey: backUpOnce(name, raw, saveBackup, now, options), raw };
    emit();
    return envelope;
  }

  current = { backupKey: backUpOnce(name, raw, saveBackup, now, options), raw };
  emit();
  return null;
}
