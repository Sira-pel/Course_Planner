import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ClassSession, Course, DayOfWeek, SchedulePlan } from '../types/schedule';
import { collectDaySessions } from './collectDaySessions';

function session(id: string, day: DayOfWeek, startTime: string, endTime: string): ClassSession {
  return { id, day, startTime, endTime };
}

function course(id: string, code: string, sessions: ClassSession[]): Course {
  return { id, code, name: `${code} name`, credits: 3, color: '#3B82F6', sessions };
}

function conflictMarks(plan: SchedulePlan, day: DayOfWeek, ghosts: SchedulePlan[] = []) {
  return collectDaySessions(day, plan, ghosts).map((item) => ({
    code: item.course.code,
    ghost: item.isGhost,
    hasConflict: item.hasConflict,
  }));
}

describe('collectDaySessions conflict marks', () => {
  // MATH 201 meets Mon and Wed; PHYS 150 overlaps it only on Monday.
  const math = course('math', 'MATH 201', [
    session('m1', 'monday', '10:00', '11:15'),
    session('m2', 'wednesday', '10:00', '11:15'),
  ]);
  const phys = course('phys', 'PHYS 150', [session('p1', 'monday', '10:30', '11:45')]);
  const plan: SchedulePlan = { id: 'a', name: 'Plan A', courses: [math, phys] };

  it('marks both blocks on the day they clash', () => {
    assert.deepEqual(conflictMarks(plan, 'monday'), [
      { code: 'MATH 201', ghost: false, hasConflict: true },
      { code: 'PHYS 150', ghost: false, hasConflict: true },
    ]);
  });

  it('does not mark the same course on a day with no clash', () => {
    assert.deepEqual(conflictMarks(plan, 'wednesday'), [
      { code: 'MATH 201', ghost: false, hasConflict: false },
    ]);
  });

  it('marks only the session that clashes when a course meets twice in a day', () => {
    const lab = course('lab', 'BIO 120', [
      session('b1', 'tuesday', '08:00', '09:00'),
      session('b2', 'tuesday', '14:00', '15:00'),
    ]);
    const other = course('chem', 'CHEM 101', [session('c1', 'tuesday', '14:30', '15:30')]);
    const items = collectDaySessions('tuesday', { id: 'b', name: 'B', courses: [lab, other] }, []);
    const marks = Object.fromEntries(items.map((item) => [item.session.id, item.hasConflict]));
    assert.deepEqual(marks, { b1: false, b2: true, c1: true });
  });

  it('marks a course whose own sessions overlap', () => {
    const doubled = course('d', 'ART 100', [
      session('d1', 'friday', '09:00', '10:00'),
      session('d2', 'friday', '09:30', '10:30'),
    ]);
    const items = collectDaySessions('friday', { id: 'c', name: 'C', courses: [doubled] }, []);
    assert.deepEqual(items.map((item) => item.hasConflict), [true, true]);
  });

  it('treats touching times as no clash', () => {
    const early = course('e', 'ENG 101', [session('e1', 'thursday', '09:00', '10:00')]);
    const late = course('l', 'HIST 101', [session('l1', 'thursday', '10:00', '11:00')]);
    const items = collectDaySessions('thursday', { id: 'd', name: 'D', courses: [early, late] }, []);
    assert.deepEqual(items.map((item) => item.hasConflict), [false, false]);
  });

  it('never marks ghost blocks and ignores ghosts when marking the active plan', () => {
    const ghostPlan: SchedulePlan = {
      id: 'g',
      name: 'Plan G',
      courses: [course('gm', 'GHOST 1', [session('g1', 'wednesday', '10:00', '11:15')])],
    };
    assert.deepEqual(conflictMarks(plan, 'wednesday', [ghostPlan]), [
      { code: 'MATH 201', ghost: false, hasConflict: false },
      { code: 'GHOST 1', ghost: true, hasConflict: false },
    ]);
  });
});
