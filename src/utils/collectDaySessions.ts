import type { ClassSession, Course, DayOfWeek, SchedulePlan } from '../types/schedule';
import { checkSessionCollision } from './timeUtils';

export interface DaySessionItem {
  session: ClassSession;
  course: Course;
  planId: string;
  planName: string;
  isGhost: boolean;
  ghostIndex?: number;
  hasConflict: boolean;
}

export function collectDaySessions(
  day: DayOfWeek,
  activePlan: SchedulePlan | undefined,
  ghostPlans: SchedulePlan[],
  planIndexMap?: Map<string, number>
): DaySessionItem[] {
  const items: DaySessionItem[] = [];

  if (activePlan) {
    const daySessions: { session: ClassSession; course: Course }[] = [];
    for (const course of activePlan.courses) {
      for (const session of course.sessions) {
        if (session.day !== day) continue;
        daySessions.push({ session, course });
      }
    }

    // Mark a block only when it overlaps another active-plan block on this same day,
    // the same per-day rule detectPlanConflicts uses. Marking by course would also
    // flag the course's other days, where nothing clashes.
    for (const entry of daySessions) {
      const hasConflict = daySessions.some(
        (other) => other.session !== entry.session && checkSessionCollision(entry.session, other.session)
      );
      items.push({
        session: entry.session,
        course: entry.course,
        planId: activePlan.id,
        planName: activePlan.name,
        isGhost: false,
        hasConflict,
      });
    }
  }

  ghostPlans.forEach((ghostPlan, gIdx) => {
    if (activePlan && ghostPlan.id === activePlan.id) return;
    const ghostIndex = planIndexMap ? (planIndexMap.get(ghostPlan.id) ?? gIdx) : gIdx;
    for (const course of ghostPlan.courses) {
      for (const session of course.sessions) {
        if (session.day !== day) continue;
        items.push({
          session,
          course,
          planId: ghostPlan.id,
          planName: ghostPlan.name,
          isGhost: true,
          ghostIndex,
          hasConflict: false,
        });
      }
    }
  });

  return items;
}
