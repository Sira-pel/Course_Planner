import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  corruptBackupKey,
  dismissStorageRecoveryNotice,
  getStorageRecoveryNotice,
  readPersistedValue,
  subscribeStorageRecoveryNotice,
} from '../store/storageRecovery';

const NAME = 'uniplan_schedule_storage_v2';
const NOW = 1_765_000_000_000;

function memoryBackup() {
  const saved = new Map<string, string>();
  return {
    saved,
    write: (key: string, value: string) => {
      saved.set(key, value);
      return true;
    },
  };
}

describe('readPersistedValue', () => {
  beforeEach(() => dismissStorageRecoveryNotice());

  it('returns the stored envelope when it parses', () => {
    const backup = memoryBackup();
    const raw = JSON.stringify({ state: { plans: [{ id: 'p', name: 'A', courses: [] }] }, version: 2 });
    const value = readPersistedValue<{ plans: unknown[] }>(NAME, raw, backup.write, NOW);
    assert.deepEqual(value, JSON.parse(raw));
    assert.equal(backup.saved.size, 0);
    assert.equal(getStorageRecoveryNotice(), null);
  });

  it('returns null without a notice when nothing is saved', () => {
    const backup = memoryBackup();
    assert.equal(readPersistedValue(NAME, null, backup.write, NOW), null);
    assert.equal(readPersistedValue(NAME, '  ', backup.write, NOW), null);
    assert.equal(backup.saved.size, 0);
    assert.equal(getStorageRecoveryNotice(), null);
  });

  it('backs up unreadable JSON under another key and raises a notice', () => {
    const backup = memoryBackup();
    const raw = '{"state":{"plans":[{"id":"p","name":"A","courses":[';
    let calls = 0;
    const unsubscribe = subscribeStorageRecoveryNotice(() => {
      calls += 1;
    });
    const value = readPersistedValue(NAME, raw, backup.write, NOW);
    unsubscribe();

    assert.equal(value, null);
    const key = corruptBackupKey(NAME, NOW);
    assert.notEqual(key, NAME);
    assert.equal(backup.saved.get(key), raw);
    assert.deepEqual(getStorageRecoveryNotice(), { backupKey: key, raw });
    assert.equal(calls, 1);
  });

  it('treats valid JSON that is not a saved schedule as unreadable', () => {
    for (const raw of ['null', '42', '"text"', '[]', '{"version":2}', '{"state":[]}']) {
      dismissStorageRecoveryNotice();
      const backup = memoryBackup();
      assert.equal(readPersistedValue(NAME, raw, backup.write, NOW), null, raw);
      assert.equal(backup.saved.get(corruptBackupKey(NAME, NOW)), raw, raw);
      assert.equal(getStorageRecoveryNotice()?.raw, raw, raw);
    }
  });

  it('still keeps the text in the notice when the backup copy cannot be written', () => {
    const raw = '{broken';
    assert.equal(readPersistedValue(NAME, raw, () => false, NOW), null);
    assert.deepEqual(getStorageRecoveryNotice(), { backupKey: null, raw });

    dismissStorageRecoveryNotice();
    const throwing = () => {
      throw new Error('QuotaExceededError');
    };
    assert.equal(readPersistedValue(NAME, raw, throwing, NOW), null);
    assert.deepEqual(getStorageRecoveryNotice(), { backupKey: null, raw });
  });

  it('clears the notice on dismiss', () => {
    readPersistedValue(NAME, '{broken', () => true, NOW);
    assert.notEqual(getStorageRecoveryNotice(), null);
    dismissStorageRecoveryNotice();
    assert.equal(getStorageRecoveryNotice(), null);
  });
});

describe('persist storage with an unreadable save', () => {
  beforeEach(() => dismissStorageRecoveryNotice());

  it('keeps a copy before the app saves over the old key', async () => {
    const { STORAGE_NAME, persistOptions } = await import('../store/persist');
    const data = new Map<string, string>();
    const stub = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
    const g = globalThis as { localStorage?: unknown };
    const previous = g.localStorage;
    g.localStorage = stub;
    try {
      const broken = '{"state":{"plans":[{"id":"p1","name":"Fall","courses":[{"id":"c1"';
      data.set(STORAGE_NAME, broken);

      const storage = persistOptions.storage!;
      assert.equal(await storage.getItem(STORAGE_NAME), null);

      const backupKeys = [...data.keys()].filter((key) => key.startsWith(`${STORAGE_NAME}_corrupt_`));
      assert.equal(backupKeys.length, 1);
      assert.equal(data.get(backupKeys[0]), broken);
      assert.equal(getStorageRecoveryNotice()?.backupKey, backupKeys[0]);

      // The first edit after the failed load replaces the main key; the copy stays.
      await storage.setItem(STORAGE_NAME, { state: { plans: [] } as never, version: 2 });
      assert.equal(data.get(backupKeys[0]), broken);
      assert.notEqual(data.get(STORAGE_NAME), broken);
    } finally {
      g.localStorage = previous;
    }
  });

  it('still loads a good save and fills in a missing version', async () => {
    const { STORAGE_NAME, persistOptions } = await import('../store/persist');
    const data = new Map<string, string>([[STORAGE_NAME, JSON.stringify({ state: { plans: [] } })]]);
    const g = globalThis as { localStorage?: unknown };
    const previous = g.localStorage;
    g.localStorage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
    try {
      const value = await persistOptions.storage!.getItem(STORAGE_NAME);
      assert.deepEqual(value, { state: { plans: [] }, version: 1 });
      assert.equal(getStorageRecoveryNotice(), null);
    } finally {
      g.localStorage = previous;
    }
  });
});

function memoryLocalStorage(data: Map<string, string>) {
  return {
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe('backup copies of a damaged save', () => {
  beforeEach(() => dismissStorageRecoveryNotice());

  it('reuses the existing copy instead of saving another one on each reload', () => {
    const backup = memoryBackup();
    const raw = '{broken';
    const options = {
      existingBackups: () => [...backup.saved.entries()],
      removeBackup: (key: string) => void backup.saved.delete(key),
    };
    readPersistedValue(NAME, raw, backup.write, NOW, options);
    readPersistedValue(NAME, raw, backup.write, NOW + 1000, options);
    readPersistedValue(NAME, raw, backup.write, NOW + 2000, options);
    assert.deepEqual([...backup.saved.keys()], [corruptBackupKey(NAME, NOW)]);
    assert.equal(getStorageRecoveryNotice()?.backupKey, corruptBackupKey(NAME, NOW));
  });

  it('removes extra copies of the same text and keeps the oldest', () => {
    const backup = memoryBackup();
    const raw = '{broken';
    backup.saved.set(corruptBackupKey(NAME, NOW + 2000), raw);
    backup.saved.set(corruptBackupKey(NAME, NOW), raw);
    backup.saved.set(corruptBackupKey(NAME, NOW + 1000), raw);
    backup.saved.set(corruptBackupKey(NAME, NOW - 5000), '{different damage');
    readPersistedValue(NAME, raw, backup.write, NOW + 9000, {
      existingBackups: () => [...backup.saved.entries()],
      removeBackup: (key: string) => void backup.saved.delete(key),
    });
    assert.deepEqual([...backup.saved.keys()].sort(), [
      corruptBackupKey(NAME, NOW - 5000),
      corruptBackupKey(NAME, NOW),
    ].sort());
    assert.equal(getStorageRecoveryNotice()?.backupKey, corruptBackupKey(NAME, NOW));
  });

  it('keeps one copy across reloads through the app storage', async () => {
    const { STORAGE_NAME, persistOptions } = await import('../store/persist');
    const data = new Map<string, string>();
    const g = globalThis as { localStorage?: unknown };
    const previous = g.localStorage;
    g.localStorage = memoryLocalStorage(data);
    try {
      const broken = '{"state":{"plans":[{"id":"p1"';
      data.set(STORAGE_NAME, broken);
      for (let reload = 0; reload < 3; reload += 1) {
        dismissStorageRecoveryNotice();
        assert.equal(await persistOptions.storage!.getItem(STORAGE_NAME), null);
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      const copies = [...data.keys()].filter((key) => key.startsWith(`${STORAGE_NAME}_corrupt_`));
      assert.equal(copies.length, 1);
      assert.equal(data.get(copies[0]), broken);
    } finally {
      g.localStorage = previous;
    }
  });
});

describe('a save that loads but has broken plans', () => {
  beforeEach(() => dismissStorageRecoveryNotice());

  it('backs up the text and raises the notice before the empty plan is shown', async () => {
    const { STORAGE_NAME, persistOptions } = await import('../store/persist');
    for (const plans of ['"not a list"', '{"id":"p1"}', '[null, 3, "x"]']) {
      dismissStorageRecoveryNotice();
      const data = new Map<string, string>();
      const g = globalThis as { localStorage?: unknown };
      const previous = g.localStorage;
      g.localStorage = memoryLocalStorage(data);
      try {
        const raw = `{"state":{"plans":${plans},"showWeekends":true},"version":2}`;
        data.set(STORAGE_NAME, raw);
        const value = await persistOptions.storage!.getItem(STORAGE_NAME);
        // The rest of the save still loads.
        assert.deepEqual(value, JSON.parse(raw), plans);
        const copies = [...data.keys()].filter((key) => key.startsWith(`${STORAGE_NAME}_corrupt_`));
        assert.equal(copies.length, 1, plans);
        assert.equal(data.get(copies[0]), raw, plans);
        assert.equal(getStorageRecoveryNotice()?.backupKey, copies[0], plans);
        assert.equal(getStorageRecoveryNotice()?.raw, raw, plans);
      } finally {
        g.localStorage = previous;
      }
    }
  });

  it('raises nothing for good plans or an empty list', async () => {
    const { hasUsablePlans } = await import('../store/persist');
    assert.equal(hasUsablePlans({ plans: [{ id: 'p1', name: 'Fall', courses: [] }] }), true);
    assert.equal(hasUsablePlans({ plans: [] }), true);
    assert.equal(hasUsablePlans({}), true);
    assert.equal(hasUsablePlans({ plans: 'x' }), false);
    assert.equal(hasUsablePlans({ plans: [null] }), false);

    const backup = memoryBackup();
    const raw = JSON.stringify({ state: { plans: [{ id: 'p', name: 'A', courses: [] }] }, version: 2 });
    readPersistedValue(NAME, raw, backup.write, NOW, { isUsable: hasUsablePlans });
    assert.equal(backup.saved.size, 0);
    assert.equal(getStorageRecoveryNotice(), null);
  });
});
