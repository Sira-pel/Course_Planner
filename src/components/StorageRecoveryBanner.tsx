import { AlertTriangle, Download, X } from 'lucide-react';
import React, { useSyncExternalStore } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  dismissStorageRecoveryNotice,
  getStorageRecoveryNotice,
  subscribeStorageRecoveryNotice,
  type StorageRecoveryNotice,
} from '../store/storageRecovery';
import { EASE_SMOOTH } from '../utils/motion';

function downloadDamagedCopy(notice: StorageRecoveryNotice): void {
  const blob = new Blob([notice.raw], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Uniplan_Unreadable_Save_${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Shown once after loading when the saved schedule couldn't be read. */
export const StorageRecoveryBanner: React.FC = () => {
  const notice = useSyncExternalStore(
    subscribeStorageRecoveryNotice,
    getStorageRecoveryNotice,
    () => null
  );

  return (
    <AnimatePresence>
      {notice !== null && (
        <motion.div
          role="alert"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.24, ease: EASE_SMOOTH }}
          className="shrink-0 overflow-hidden bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-100"
        >
          <div className="px-3 py-2 max-w-[1720px] mx-auto flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <p className="flex-1 text-xs font-medium leading-snug">
              {notice.backupKey
                ? 'Your saved schedule couldn’t be read, so Uniplan opened an empty plan. A copy of the old data is kept in this browser. Download it to keep it safe.'
                : 'Your saved schedule couldn’t be read, so Uniplan opened an empty plan. Download the old data now, because it will be replaced when you make a change.'}
            </p>
            <button
              type="button"
              onClick={() => downloadDamagedCopy(notice)}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/60 up-chrome-btn"
            >
              <Download className="w-3.5 h-3.5" />
              Download
            </button>
            <button
              type="button"
              onClick={dismissStorageRecoveryNotice}
              className="p-0.5 rounded text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 up-chrome-btn"
              aria-label="Dismiss unreadable save warning"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
