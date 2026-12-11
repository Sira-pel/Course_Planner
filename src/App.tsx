/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useRef, Suspense, lazy } from 'react';
import { flushSync } from 'react-dom';
import { useReducedMotion } from 'motion/react';
import { useScheduleStore } from './store/useScheduleStore';
import { Header } from './components/header/Header';
import { CalendarGrid } from './components/CalendarGrid';
import type { ExportTabType } from './components/export/ExportModal';
import type { ImportTabType } from './components/import/ImportModal';
import { CoursePoolSidebar } from './components/course-pool/CoursePoolSidebar';
import type { HelpTabType } from './components/HelpModal';
import { StorageRecoveryBanner } from './components/StorageRecoveryBanner';
import { StorageWriteBanner } from './components/StorageWriteBanner';
import { DeferredDialog, DialogReplaceAppearContext, SuppressFocusRestoreContext } from './components/app/DeferredDialog';
import { AppToast, type ToastMessage } from './components/app/AppToast';
import { MobileDock } from './components/app/MobileDock';
import { useAppShortcuts, type ShortcutSurface } from './components/app/useAppShortcuts';
import { OfflineIndicator } from './components/OfflineIndicator';
import { DayOfWeek, SchedulePlan } from './types/schedule';
import { applyDomTheme, persistTheme, resolveTheme } from './utils/theme';
import { revealingTheme, runThemeReveal } from './utils/themeTransition';
import { extractSharePayloadFromUrl, decodePlanFromSharePayload, clearShareHash, INVALID_SHARE_LINK_MESSAGE } from './utils/shareLink';
import { shouldConfirmLoadDemo } from './utils/loadDemo';
import { LoadDemoDialog } from './components/header/LoadDemoDialog';
import {
  loadCourseModal,
  loadExportModal,
  loadGenerateModal,
  loadHelpModal,
  loadImportModal,
  loadShareImportModal,
  lazyWithRetry,
  prefetchAllDialogs,
  prefetchDialogsFromPointer,
  scheduleIdle,
} from './components/app/dialogLoaders';

const CourseModal = lazyWithRetry(loadCourseModal);
const ExportModal = lazyWithRetry(loadExportModal);
const ImportModal = lazyWithRetry(loadImportModal);
const HelpModal = lazyWithRetry(loadHelpModal);
const ShareImportModal = lazyWithRetry(loadShareImportModal);
const GeneratePlansModal = lazyWithRetry(loadGenerateModal);
const PWAReloadPrompt = lazy(() => import('./components/pwa/PWAReloadPrompt').then((m) => ({ default: m.PWAReloadPrompt })));

function shortcutSurfaceForCourseMode(mode: 'form' | 'quick', editing: boolean): ShortcutSurface | null {
  switch (mode) {
    case 'quick':
      return 'course-quick';
    case 'form':
      return editing ? null : 'course-form';
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

function shortcutSurfaceForExportTab(tab: ExportTabType): ShortcutSurface | null {
  switch (tab) {
    case 'text':
      return 'export';
    case 'share':
      return 'share';
    case 'ics':
    case 'image':
    case 'backup':
      return null;
    default: {
      const exhaustive: never = tab;
      return exhaustive;
    }
  }
}

function shortcutSurfaceForHelpTab(tab: HelpTabType): ShortcutSurface | null {
  switch (tab) {
    case 'workflow':
      return 'help';
    case 'shortcuts':
      return 'shortcuts';
    case 'transfer':
      return null;
    default: {
      const exhaustive: never = tab;
      return exhaustive;
    }
  }
}

function isOpenShortcutSurface(
  surface: ShortcutSurface,
  state: {
    shortcutSurface: ShortcutSurface | null;
    isCourseModalOpen: boolean;
    editingCourseId: string | null;
    isExportOpen: boolean;
    isImportOpen: boolean;
    isHelpOpen: boolean;
    isPoolCollapsed: boolean;
    isAnyModalOpen: boolean;
  },
): boolean {
  switch (surface) {
    case 'course-form':
      return state.isCourseModalOpen && !state.editingCourseId && state.shortcutSurface === 'course-form';
    case 'course-quick':
      return state.isCourseModalOpen && state.shortcutSurface === 'course-quick';
    case 'export':
      return state.isExportOpen && state.shortcutSurface === 'export';
    case 'share':
      return state.isExportOpen && state.shortcutSurface === 'share';
    case 'import':
      return state.isImportOpen;
    case 'help':
      return state.isHelpOpen && state.shortcutSurface === 'help';
    case 'shortcuts':
      return state.isHelpOpen && state.shortcutSurface === 'shortcuts';
    case 'pool':
      return !state.isPoolCollapsed && !state.isAnyModalOpen;
    default: {
      const exhaustive: never = surface;
      return exhaustive;
    }
  }
}

export default function App() {
  const activePlanId = useScheduleStore((state) => state.activePlanId);
  const catalogCount = useScheduleStore((state) => state.catalogCourses.length);
  const setActivePlan = useScheduleStore((state) => state.setActivePlan);
  const duplicatePlan = useScheduleStore((state) => state.duplicatePlan);
  const importPlan = useScheduleStore((state) => state.importPlan);
  const setThemePreference = useScheduleStore((state) => state.setThemePreference);
  const undo = useScheduleStore((state) => state.undo);
  const redo = useScheduleStore((state) => state.redo);
  const resetToBlank = useScheduleStore((state) => state.resetToBlank);
  const resetToSample = useScheduleStore((state) => state.resetToSample);

  // Modals & Sidebar state
  const [isCourseModalOpen, setIsCourseModalOpen] = useState(false);
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);
  const [editingCoursePlanId, setEditingCoursePlanId] = useState<string | null>(null);
  const [modalInitialDay, setModalInitialDay] = useState<DayOfWeek>('monday');
  const [modalInitialStartTime, setModalInitialStartTime] = useState<string>('09:00');
  const [modalInitialMode, setModalInitialMode] = useState<'form' | 'quick'>('form');

  const [isExportOpen, setIsExportOpen] = useState(false);
  const [exportInitialTab, setExportInitialTab] = useState<ExportTabType>('share');
  const [exportInitialFocus, setExportInitialFocus] = useState<'google' | undefined>(undefined);

  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importInitialTab, setImportInitialTab] = useState<ImportTabType>('excel');
  const [isGenerateOpen, setIsGenerateOpen] = useState(false);

  const [isPoolCollapsed, setIsPoolCollapsed] = useState(true);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [helpInitialTab, setHelpInitialTab] = useState<HelpTabType>('workflow');

  const [isShareImportOpen, setIsShareImportOpen] = useState(false);
  const [sharedPlan, setSharedPlan] = useState<SchedulePlan | null>(null);
  const [shareImportError, setShareImportError] = useState<string | null>(null);
  const [confirmDemo, setConfirmDemo] = useState(false);
  const [initialManualPaste, setInitialManualPaste] = useState(false);

  const [isConfirmingClear, setIsConfirmingClear] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [importExportOpen, setImportExportOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [instantDismiss, setInstantDismiss] = useState(false);
  const [replaceAppear, setReplaceAppear] = useState(false);
  const [shortcutSurface, setShortcutSurface] = useState<ShortcutSurface | null>(null);
  const [courseSession, setCourseSession] = useState(0);
  const [exportSession, setExportSession] = useState(0);
  const [helpSession, setHelpSession] = useState(0);
  const suppressFocusRestoreRef = useRef(false);
  const reduceMotion = useReducedMotion();
  const [toastMessage, setToastMessage] = useState<ToastMessage | null>(null);
  const toastIdRef = useRef(0);
  const showToast = useCallback((text: string, type: ToastMessage['type'] = 'info', action?: ToastMessage['action']) => {
    const id = ++toastIdRef.current;
    setToastMessage({ text, type, action });
    window.setTimeout(() => {
      if (toastIdRef.current === id) setToastMessage(null);
    }, action ? 6000 : 4000);
  }, []);

  const closeMoreMenu = useCallback(() => {
    setIsMoreOpen(false);
    setIsConfirmingClear(false);
  }, []);

  const handleCloseCourseModal = useCallback(() => setIsCourseModalOpen(false), []);
  const handleCloseExport = useCallback(() => setIsExportOpen(false), []);
  const handleCloseImport = useCallback(() => setIsImportOpen(false), []);
  const handleCloseHelp = useCallback(() => setIsHelpOpen(false), []);
  const handleCollapsePool = useCallback(() => setIsPoolCollapsed(true), []);

  useEffect(() => {
    // Seamless native-style splash dismiss once the first frame has painted on GPU
    const dismissSplash = () => {
      const revealApp = () => {
        document.documentElement.classList.remove('up-preload');
        document.documentElement.classList.add('up-ready');
      };
      const splash = document.getElementById('app-launch-splash');
      if (!splash) {
        revealApp();
        return;
      }
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      splash.classList.add('is-hidden');
      window.setTimeout(() => {
        splash.remove();
        revealApp();
      }, reduce ? 0 : 320);
    };

    // Double requestAnimationFrame ensures React has committed DOM and browser has completed first composite.
    // Dialog chunks start on the idle callback after that paint, not while the shell evaluates.
    let cancelIdle = () => {};
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        dismissSplash();
        cancelIdle = scheduleIdle(prefetchAllDialogs);
      });
    });

    applyDomTheme(useScheduleStore.getState().theme);
    const unsub = useScheduleStore.subscribe((state, previous) => {
      if (state.theme !== previous.theme) applyDomTheme(state.theme);
    });

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const syncSystemTheme = () => {
      const state = useScheduleStore.getState();
      if (state.themePreference !== 'system') return;
      const resolved = resolveTheme('system');
      applyDomTheme(resolved);
      state.commitTheme(resolved);
    };
    media.addEventListener('change', syncSystemTheme);
    syncSystemTheme();

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      cancelIdle();
      unsub();
      media.removeEventListener('change', syncSystemTheme);
    };
  }, []);

  useEffect(() => {
    document.addEventListener('pointerdown', prefetchDialogsFromPointer, true);
    return () => document.removeEventListener('pointerdown', prefetchDialogsFromPointer, true);
  }, []);

  // Handlers for Shared Plan import
  const handleCompareWithSharedPlan = useCallback(
    (plan: SchedulePlan) => {
      importPlan(plan, true);
      setIsShareImportOpen(false);
      setSharedPlan(null);
      setShareImportError(null);
      clearShareHash();
    },
    [importPlan]
  );

  const handleOpenSharedPlanAsActive = useCallback(
    (plan: SchedulePlan) => {
      importPlan(plan, false);
      setIsShareImportOpen(false);
      setSharedPlan(null);
      setShareImportError(null);
      clearShareHash();
    },
    [importPlan]
  );

  const handleCloseShareImport = useCallback(() => {
    setIsShareImportOpen(false);
    setSharedPlan(null);
    setShareImportError(null);
    clearShareHash();
  }, []);

  const handleOpenImportShare = useCallback(() => {
    loadShareImportModal();
    setSharedPlan(null);
    setInitialManualPaste(true);
    setIsShareImportOpen(true);
  }, []);

  // Handler for opening new course modal
  const handleOpenNewCourse = useCallback(
    (day: DayOfWeek = 'monday', startTime: string = '09:00', mode: 'form' | 'quick' = 'form', targetPlanId?: string) => {
      loadCourseModal();
      setIsPoolCollapsed(true);
      setEditingCourseId(null);
      setEditingCoursePlanId(targetPlanId || null);
      setModalInitialDay(day);
      setModalInitialStartTime(startTime);
      setModalInitialMode(mode);
      setShortcutSurface(shortcutSurfaceForCourseMode(mode, false));
      setIsCourseModalOpen(true);
    },
    []
  );

  const handleAddCourseAtTime = useCallback((day: DayOfWeek, time: string) => {
    handleOpenNewCourse(day, time, 'form');
  }, [handleOpenNewCourse]);

  const handleOpenCalendarCourse = useCallback((mode?: 'form' | 'quick') => {
    handleOpenNewCourse('monday', '09:00', mode ?? 'form');
  }, [handleOpenNewCourse]);

  // Handler for editing an existing course
  const handleEditCourse = useCallback((courseId: string, planId?: string) => {
    loadCourseModal();
    setIsPoolCollapsed(true);
    setEditingCourseId(courseId);
    setEditingCoursePlanId(planId || null);
    setModalInitialMode('form');
    setShortcutSurface(null);
    setIsCourseModalOpen(true);
  }, []);

  const handleOpenExport = useCallback((tab: ExportTabType = 'text', focus?: 'google') => {
    loadExportModal();
    setIsPoolCollapsed(true);
    setExportInitialTab(tab);
    setExportInitialFocus(focus);
    setShortcutSurface(shortcutSurfaceForExportTab(tab));
    setIsExportOpen(true);
  }, []);

  // Listen for #share=<payload> and native quick shortcut hashes in URL on mount and on hash change
  useEffect(() => {
    const checkHash = () => {
      const hash = window.location.hash;
      if (!hash) return;
      if (hash.includes('share=')) {
        loadShareImportModal();
        const payload = extractSharePayloadFromUrl(hash);
        const res = payload
          ? decodePlanFromSharePayload(payload)
          : { success: false as const, error: INVALID_SHARE_LINK_MESSAGE };
        if (res.success && res.plan) {
          setShareImportError(null);
          setSharedPlan(res.plan);
          setInitialManualPaste(false);
          setIsShareImportOpen(true);
        } else {
          setSharedPlan(null);
          setShareImportError(res.error || INVALID_SHARE_LINK_MESSAGE);
          setInitialManualPaste(false);
          setIsShareImportOpen(true);
          clearShareHash();
        }
      } else if (hash === '#add') {
        handleOpenNewCourse('monday', '09:00', 'form');
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } else if (hash === '#pool') {
        setIsPoolCollapsed(false);
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } else if (hash === '#export') {
        handleOpenExport('share');
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    };

    checkHash();
    window.addEventListener('hashchange', checkHash);
    return () => window.removeEventListener('hashchange', checkHash);
  }, [handleOpenNewCourse, handleOpenExport]);

  const handleOpenShareModal = useCallback((plan?: SchedulePlan) => {
    if (plan && plan.id !== activePlanId) {
      setActivePlan(plan.id);
    }
    handleOpenExport('share');
  }, [activePlanId, handleOpenExport, setActivePlan]);

  const handleOpenImport = useCallback((tab: ImportTabType = 'excel') => {
    loadImportModal();
    setIsPoolCollapsed(true);
    setImportInitialTab(tab);
    setShortcutSurface('import');
    setIsImportOpen(true);
  }, []);

  const handleOpenHelp = useCallback((tab: HelpTabType = 'workflow') => {
    loadHelpModal();
    setIsPoolCollapsed(true);
    setHelpInitialTab(tab);
    setShortcutSurface(shortcutSurfaceForHelpTab(tab));
    setIsHelpOpen(true);
  }, []);

  const handleCourseModeChange = useCallback((mode: 'form' | 'quick', editing: boolean) => {
    setShortcutSurface(shortcutSurfaceForCourseMode(mode, editing));
  }, []);

  const handleExportTabChange = useCallback((tab: ExportTabType) => {
    setShortcutSurface(shortcutSurfaceForExportTab(tab));
  }, []);

  const handleHelpTabChange = useCallback((tab: HelpTabType) => {
    setShortcutSurface(shortcutSurfaceForHelpTab(tab));
  }, []);

  const handleToggleMore = useCallback(() => {
    setIsConfirmingClear(false);
    setIsMoreOpen((open) => !open);
  }, []);

  const handleRequestClear = useCallback(() => {
    setIsConfirmingClear(true);
  }, []);

  const handleCancelClear = useCallback(() => {
    setIsConfirmingClear(false);
  }, []);

  const handleConfirmClearDock = useCallback(() => {
    resetToBlank();
    closeMoreMenu();
  }, [resetToBlank, closeMoreMenu]);

  const loadingDemoRef = useRef(false);
  const applyLoadDemo = useCallback(() => {
    // The demo loads on demand, so a second click before it arrives must not load it twice.
    if (loadingDemoRef.current) return;
    loadingDemoRef.current = true;
    resetToSample()
      .then(
        () => showToast('Loaded the demo semester.', 'success'),
        () => showToast("Couldn't load the demo. Check your connection and try again.", 'error')
      )
      .finally(() => {
        loadingDemoRef.current = false;
      });
  }, [resetToSample, showToast]);

  const requestLoadDemo = useCallback(() => {
    const state = useScheduleStore.getState();
    if (shouldConfirmLoadDemo(state.plans, state.catalogCourses.length)) {
      setConfirmDemo(true);
      return;
    }
    applyLoadDemo();
  }, [applyLoadDemo]);

  const handleHeaderOpenNewCourse = useCallback((mode?: 'form' | 'quick') => {
    handleOpenNewCourse('monday', '09:00', mode || 'form');
  }, [handleOpenNewCourse]);

  const handleOpenHelpWorkflow = useCallback(() => {
    handleOpenHelp('workflow');
  }, [handleOpenHelp]);

  const handleOpenCatalog = useCallback(() => {
    setIsPoolCollapsed(false);
  }, []);

  const handleCalendarOpenImport = useCallback(() => {
    handleOpenImport('excel');
  }, [handleOpenImport]);

  const handleTogglePool = useCallback(() => {
    setIsPoolCollapsed((prev) => !prev);
  }, []);

  const handleOpenGenerate = useCallback(() => {
    loadGenerateModal();
    setIsGenerateOpen(true);
  }, []);

  const handleDockAddCourse = useCallback(() => {
    handleOpenNewCourse('monday', '09:00', 'form');
  }, [handleOpenNewCourse]);

  const handleDockOpenExport = useCallback(() => {
    setImportExportOpen(true);
  }, []);

  const confirmLoadDemo = useCallback(() => {
    setConfirmDemo(false);
    applyLoadDemo();
  }, [applyLoadDemo]);

  const isAnyModalOpen =
    isCourseModalOpen || isExportOpen || isImportOpen || isHelpOpen || isShareImportOpen || isGenerateOpen;

  useEffect(() => {
    if (!instantDismiss) return;
    const id = requestAnimationFrame(() => setInstantDismiss(false));
    return () => cancelAnimationFrame(id);
  }, [instantDismiss]);

  useEffect(() => {
    if (!replaceAppear) return;
    const id = requestAnimationFrame(() => setReplaceAppear(false));
    return () => cancelAnimationFrame(id);
  }, [replaceAppear]);

  // Passive cleanups run before this, so a course dialog removed in the same commit still sees the flag.
  useEffect(() => {
    suppressFocusRestoreRef.current = false;
  });

  const handleModalShortcut = useCallback((surface: ShortcutSurface) => {
    const closeDialogs = () => {
      setIsCourseModalOpen(false);
      setIsExportOpen(false);
      setIsImportOpen(false);
      setIsHelpOpen(false);
      setIsShareImportOpen(false);
      setIsGenerateOpen(false);
    };

    const current = {
      shortcutSurface,
      isCourseModalOpen,
      editingCourseId,
      isExportOpen,
      isImportOpen,
      isHelpOpen,
      isPoolCollapsed,
      isAnyModalOpen,
    };

    if (isOpenShortcutSurface(surface, current)) {
      setReplaceAppear(false);
      setShortcutSurface(null);
      if (surface === 'pool') setIsPoolCollapsed(true);
      else closeDialogs();
      return;
    }

    const replacingDialog = isAnyModalOpen && surface !== 'pool';
    if (isCourseModalOpen) suppressFocusRestoreRef.current = true;
    setInstantDismiss(isAnyModalOpen);
    setReplaceAppear(replacingDialog);
    closeDialogs();
    if (surface !== 'pool') setIsPoolCollapsed(true);

    const remountIfOpen = (open: boolean, bump: () => void) => {
      if (open) bump();
    };

    switch (surface) {
      case 'course-form':
        remountIfOpen(isCourseModalOpen, () => setCourseSession((session) => session + 1));
        handleOpenNewCourse('monday', '09:00', 'form');
        break;
      case 'course-quick':
        remountIfOpen(isCourseModalOpen, () => setCourseSession((session) => session + 1));
        handleOpenNewCourse('monday', '09:00', 'quick');
        break;
      case 'export':
        remountIfOpen(isExportOpen, () => setExportSession((session) => session + 1));
        handleOpenExport('text');
        break;
      case 'share':
        remountIfOpen(isExportOpen, () => setExportSession((session) => session + 1));
        handleOpenExport('share');
        break;
      case 'import':
        handleOpenImport('excel');
        break;
      case 'help':
        remountIfOpen(isHelpOpen, () => setHelpSession((session) => session + 1));
        handleOpenHelp('workflow');
        break;
      case 'shortcuts':
        remountIfOpen(isHelpOpen, () => setHelpSession((session) => session + 1));
        handleOpenHelp('shortcuts');
        break;
      case 'pool':
        setReplaceAppear(false);
        setShortcutSurface(null);
        setIsPoolCollapsed(false);
        break;
      default: {
        const exhaustive: never = surface;
        return exhaustive;
      }
    }
  }, [
    editingCourseId,
    handleOpenExport,
    handleOpenHelp,
    handleOpenImport,
    handleOpenNewCourse,
    isAnyModalOpen,
    isCourseModalOpen,
    isExportOpen,
    isHelpOpen,
    isImportOpen,
    isPoolCollapsed,
    shortcutSurface,
  ]);

  const handleShortcutToggleTheme = useCallback(() => {
    const currentTheme = revealingTheme() ?? useScheduleStore.getState().theme;
    const goingToDark = currentTheme !== 'dark';
    const next = goingToDark ? 'dark' : 'light';

    const event = {
      clientX: window.innerWidth / 2,
      clientY: window.innerHeight / 2,
      currentTarget: null,
    };

    runThemeReveal({
      event,
      goingToDark,
      apply: () => {
        applyDomTheme(next);
        persistTheme(next);
        flushSync(() => {
          setThemePreference(next);
        });
      },
      commit: () => {},
    });
  }, [setThemePreference]);

  useAppShortcuts({
    activePlanId,
    isMoreOpen,
    isConfirmingClear,
    isAnyModalOpen,
    onModalShortcut: handleModalShortcut,
    onToggleTheme: handleShortcutToggleTheme,
    onToggleCompare: () => setCompareOpen((open) => !open),
    onDuplicatePlan: (planId) => {
      const newId = duplicatePlan(planId);
      const created = useScheduleStore.getState().plans.find((plan) => plan.id === newId);
      if (created && created.id !== planId) showToast(`Switched to "${created.name}"`, 'info');
    },
    onUndo: undo,
    onRedo: redo,
    onSetActivePlan: setActivePlan,
    onSetMoreOpen: setIsMoreOpen,
    onSetConfirmingClear: setIsConfirmingClear,
    onCloseCourseModal: handleCloseCourseModal,
    onCloseExport: handleCloseExport,
    onCloseImport: handleCloseImport,
    onCloseHelp: handleCloseHelp,
    onCloseShareImport: handleCloseShareImport,
    onCollapsePool: handleCollapsePool,
  });

  return (
    <div className="up-app bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col w-full max-w-full min-w-0">
      <StorageRecoveryBanner />
      <StorageWriteBanner />
      <main className="up-workspace flex-1 max-w-[1720px] w-full min-w-0 mx-auto p-2.5 sm:p-4 md:p-5 flex flex-col gap-2.5 sm:gap-3 min-h-0 overflow-x-clip">
        {/* Header: brand, enrolled readout, plans, compare, settings */}
        <Header
          onOpenNewCourse={handleHeaderOpenNewCourse}
          onOpenExport={handleOpenExport}
          onOpenImport={handleOpenImport}
          onOpenHelp={handleOpenHelpWorkflow}
          onOpenCatalog={handleOpenCatalog}
          onOpenShare={handleOpenShareModal}
          onOpenImportShare={handleOpenImportShare}
          onLoadDemo={requestLoadDemo}
          showToast={showToast}
          importExportOpen={importExportOpen}
          onImportExportOpenChange={setImportExportOpen}
          compareOpen={compareOpen}
          onCompareOpenChange={setCompareOpen}
        />

        {/* Workspace: Calendar Grid and Course Pool Sidebar */}
        <div className="up-workspace-body flex-1 flex flex-col gap-3 min-h-0 min-w-0 items-stretch">
          {/* Main Weekly Calendar Grid */}
          <div className="up-calendar-slot flex-1 min-w-0 max-w-full flex flex-col min-h-0 relative overflow-hidden">
            <CalendarGrid
              onEditCourse={handleEditCourse}
              onAddCourseAtTime={handleAddCourseAtTime}
              onOpenNewCourse={handleOpenCalendarCourse}
              onOpenImport={handleCalendarOpenImport}
              onLoadDemo={requestLoadDemo}
            />
          </div>

          {/* Course Pool Sidebar on the right (bottom on mobile, drawer on tablet) */}
          <CoursePoolSidebar
            isCollapsed={isPoolCollapsed}
            onToggleCollapse={handleTogglePool}
            onOpenNewCourse={handleHeaderOpenNewCourse}
            onOpenImport={handleCalendarOpenImport}
            onOpenGenerate={handleOpenGenerate}
            onEditCourse={handleEditCourse}
            onRemoved={(label, count) => {
              // Undo only while the removal is still the latest change; otherwise it would revert something else.
              const removal = useScheduleStore.getState().past[0];
              showToast(
                count > 1 ? `Removed ${label} (${count} sections)` : `Removed ${label}`,
                'info',
                {
                  label: 'Undo',
                  onClick: () => {
                    const store = useScheduleStore.getState();
                    if (store.past[0] === removal) store.undo();
                    setToastMessage(null);
                  },
                }
              );
            }}
          />
        </div>
      </main>

      <MobileDock
        isMoreOpen={isMoreOpen}
        isConfirmingClear={isConfirmingClear}
        catalogCount={catalogCount}
        reduceMotion={reduceMotion}
        onToggleMore={handleToggleMore}
        onTogglePool={handleTogglePool}
        onAddCourse={handleDockAddCourse}
        onLoadDemo={requestLoadDemo}
        onOpenHelp={handleOpenHelpWorkflow}
        onOpenExport={handleDockOpenExport}
        onRequestClear={handleRequestClear}
        onConfirmClear={handleConfirmClearDock}
        onCancelClear={handleCancelClear}
        onCloseMoreMenu={closeMoreMenu}
      />

      <SuppressFocusRestoreContext.Provider value={suppressFocusRestoreRef}>
      <DialogReplaceAppearContext.Provider value={replaceAppear}>
      <DeferredDialog key={`course-${courseSession}`} open={isCourseModalOpen} onClose={handleCloseCourseModal} onReset={CourseModal.reset} instantDismiss={instantDismiss}>
        <CourseModal
          isOpen={isCourseModalOpen}
          onClose={handleCloseCourseModal}
          editingCourseId={editingCourseId}
          targetPlanId={editingCoursePlanId}
          initialDay={modalInitialDay}
          initialStartTime={modalInitialStartTime}
          initialMode={modalInitialMode}
          onModeChange={handleCourseModeChange}
          onQuickAdded={(added) => showToast(
            added === 0 ? 'Already in this plan' : `Added ${added} ${added === 1 ? 'course' : 'courses'}`,
            added === 0 ? 'info' : 'success',
          )}
        />
      </DeferredDialog>

      <DeferredDialog key={`export-${exportSession}`} open={isExportOpen} onClose={handleCloseExport} onReset={ExportModal.reset} instantDismiss={instantDismiss}>
        <ExportModal
          isOpen={isExportOpen}
          initialTab={exportInitialTab}
          initialFocus={exportInitialFocus}
          onClose={handleCloseExport}
          onTabChange={handleExportTabChange}
        />
      </DeferredDialog>

      <DeferredDialog open={isImportOpen} onClose={handleCloseImport} onReset={ImportModal.reset} instantDismiss={instantDismiss}>
        <ImportModal
          isOpen={isImportOpen}
          initialTab={importInitialTab}
          onClose={handleCloseImport}
        />
      </DeferredDialog>

      <DeferredDialog key={`help-${helpSession}`} open={isHelpOpen} onClose={handleCloseHelp} onReset={HelpModal.reset} instantDismiss={instantDismiss}>
        <HelpModal
          isOpen={isHelpOpen}
          initialTab={helpInitialTab}
          onClose={handleCloseHelp}
          onOpenImport={handleOpenImport}
          onOpenExport={() => handleOpenExport('text')}
          onOpenCatalog={() => setIsPoolCollapsed(false)}
          onTabChange={handleHelpTabChange}
        />
      </DeferredDialog>

      <DeferredDialog open={isGenerateOpen} onClose={() => setIsGenerateOpen(false)} onReset={GeneratePlansModal.reset} instantDismiss={instantDismiss}>
        <GeneratePlansModal
          isOpen={isGenerateOpen}
          onClose={() => setIsGenerateOpen(false)}
          onSaved={(name) => showToast(`Saved as "${name}"`, 'success', {
            label: 'Undo',
            onClick: () => {
              const state = useScheduleStore.getState();
              const plan = state.plans.find((item) => item.name === name);
              const previous = state.past[0];
              if (plan && previous && !previous.plans.some((item) => item.id === plan.id)) {
                state.undo();
              }
              setToastMessage(null);
            },
          })}
        />
      </DeferredDialog>

      <DeferredDialog open={isShareImportOpen} onClose={handleCloseShareImport} onReset={ShareImportModal.reset} instantDismiss={instantDismiss}>
        <ShareImportModal
          isOpen={isShareImportOpen}
          onClose={handleCloseShareImport}
          sharedPlan={sharedPlan}
          externalError={shareImportError}
          onCompareWithSchedule={handleCompareWithSharedPlan}
          onOpenAsActivePlan={handleOpenSharedPlanAsActive}
          initialManualPaste={initialManualPaste}
        />
      </DeferredDialog>
      <LoadDemoDialog
        open={confirmDemo}
        onCancel={() => setConfirmDemo(false)}
        onConfirm={confirmLoadDemo}
      />
      </DialogReplaceAppearContext.Provider>
      </SuppressFocusRestoreContext.Provider>

      <Suspense fallback={null}>
        <PWAReloadPrompt />
      </Suspense>

      <OfflineIndicator />
      <AppToast message={toastMessage} onDismiss={() => setToastMessage(null)} />
    </div>
  );
}
