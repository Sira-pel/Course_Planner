import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { SchedulePlan } from '../types/schedule';
import { rememberAccessToken } from './authToken';
import { syncScheduleToGoogleCalendar } from './googleCalendarSync';

const CAL_ID = 'cal_existing';

const plan: SchedulePlan = {
  id: 'p1',
  name: 'Fall',
  courses: [
    {
      id: 'c1',
      code: 'CS 101',
      name: 'Intro',
      credits: 3,
      color: '#3B82F6',
      sessions: [{ id: 's1', day: 'monday', startTime: '09:00', endTime: '10:15' }],
    },
    {
      id: 'c2',
      code: 'MATH 201',
      name: 'Calculus',
      credits: 3,
      color: '#10B981',
      sessions: [{ id: 's2', day: 'tuesday', startTime: '11:00', endTime: '12:15' }],
    },
    {
      id: 'c3',
      code: 'PHYS 150',
      name: 'Physics',
      credits: 3,
      color: '#F97316',
      sessions: [{ id: 's3', day: 'wednesday', startTime: '13:00', endTime: '14:15' }],
    },
  ],
};

interface FakeCalendarOptions {
  /** 1-based insert number that fails with a 500, if any. */
  failInsertAt?: number;
  /** Event ids whose delete fails with a 500. */
  failDeleteIds?: Set<string>;
  /** Event ids whose delete answers 410 Gone. */
  goneIds?: Set<string>;
}

/** A minimal stand-in for the Calendar API with one reusable "Fall - Uniplan" calendar. */
function fakeCalendar(initialEvents: string[], options: FakeCalendarOptions = {}) {
  const events = new Set(initialEvents);
  const log: string[] = [];
  let inserts = 0;
  let nextId = 1;

  const json = (status: number, body: unknown) =>
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method || 'GET').toUpperCase();
    const path = decodeURIComponent(url.pathname);

    if (path.endsWith('/users/me/calendarList')) {
      return json(200, { items: [{ id: CAL_ID, summary: 'Fall - Uniplan' }] });
    }
    if (path.endsWith(`/calendars/${CAL_ID}/events`) && method === 'GET') {
      log.push('list');
      return json(200, { items: [...events].map((id) => ({ id })) });
    }
    if (path.endsWith(`/calendars/${CAL_ID}/events`) && method === 'POST') {
      inserts += 1;
      if (options.failInsertAt === inserts) {
        log.push('insert-fail');
        return json(500, { error: { message: 'Backend Error' } });
      }
      const id = `new_${nextId++}`;
      events.add(id);
      log.push(`insert:${id}`);
      return json(200, { id });
    }
    const eventMatch = path.match(new RegExp(`/calendars/${CAL_ID}/events/(.+)$`));
    if (eventMatch && method === 'DELETE') {
      const id = eventMatch[1];
      if (options.failDeleteIds?.has(id)) {
        log.push(`delete-fail:${id}`);
        return json(500, { error: { message: 'Backend Error' } });
      }
      if (options.goneIds?.has(id)) {
        log.push(`delete-gone:${id}`);
        events.delete(id);
        return json(410, { error: { message: 'Resource has been deleted' } });
      }
      events.delete(id);
      log.push(`delete:${id}`);
      return new Response(null, { status: 204 });
    }
    return json(404, { error: { message: `Unexpected ${method} ${path}` } });
  };

  return { events, log, fetchImpl };
}

describe('Google Calendar re-sync order', () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    rememberAccessToken('test-token');
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('adds every new event before deleting the old ones', async () => {
    const cal = fakeCalendar(['old_1', 'old_2']);
    globalThis.fetch = cal.fetchImpl as typeof fetch;

    const result = await syncScheduleToGoogleCalendar(plan, '2026-09-01', '2026-12-18');

    assert.equal(result.reused, true);
    assert.equal(result.eventCount, 3);
    assert.deepEqual([...cal.events].sort(), ['new_1', 'new_2', 'new_3']);
    const firstDelete = cal.log.findIndex((entry) => entry.startsWith('delete'));
    const lastInsert = cal.log.map((entry) => entry.startsWith('insert')).lastIndexOf(true);
    assert.ok(lastInsert < firstDelete, cal.log.join(', '));
  });

  it('keeps the old events and removes the partial copy when an insert fails', async () => {
    const cal = fakeCalendar(['old_1', 'old_2'], { failInsertAt: 3 });
    globalThis.fetch = cal.fetchImpl as typeof fetch;

    await assert.rejects(
      syncScheduleToGoogleCalendar(plan, '2026-09-01', '2026-12-18'),
      /Backend Error/
    );

    assert.deepEqual([...cal.events].sort(), ['old_1', 'old_2']);
    assert.ok(!cal.log.includes('delete:old_1'), cal.log.join(', '));
    assert.ok(!cal.log.includes('delete:old_2'), cal.log.join(', '));
  });

  it('keeps the old events when the sync is cancelled while adding', async () => {
    const cal = fakeCalendar(['old_1']);
    const controller = new AbortController();
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await cal.fetchImpl(input, init);
      if ((init?.method || 'GET').toUpperCase() === 'POST') controller.abort();
      return res;
    }) as typeof fetch;

    await assert.rejects(
      syncScheduleToGoogleCalendar(plan, '2026-09-01', '2026-12-18', undefined, controller.signal),
      /cancelled/i
    );

    assert.deepEqual([...cal.events], ['old_1']);
  });

  it('treats an old event that is already gone as removed', async () => {
    const cal = fakeCalendar(['old_1', 'old_2'], { goneIds: new Set(['old_2']) });
    globalThis.fetch = cal.fetchImpl as typeof fetch;

    const result = await syncScheduleToGoogleCalendar(plan, '2026-09-01', '2026-12-18');
    assert.equal(result.eventCount, 3);
    assert.deepEqual([...cal.events].sort(), ['new_1', 'new_2', 'new_3']);
  });

  it('says so when old events could not be removed, with the new ones kept', async () => {
    const cal = fakeCalendar(['old_1', 'old_2'], { failDeleteIds: new Set(['old_2']) });
    globalThis.fetch = cal.fetchImpl as typeof fetch;

    await assert.rejects(
      syncScheduleToGoogleCalendar(plan, '2026-09-01', '2026-12-18'),
      /new schedule was added, but 1 old event couldn't be removed/
    );
    assert.deepEqual([...cal.events].sort(), ['new_1', 'new_2', 'new_3', 'old_2']);
  });

  it('removes events that were still being added when the sync was cancelled', async () => {
    const cal = fakeCalendar(['old_1']);
    const controller = new AbortController();
    let posts = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if ((init?.method || 'GET').toUpperCase() !== 'POST') return cal.fetchImpl(input, init);
      // Google creates the event when the request arrives; the answer comes later.
      posts += 1;
      const res = await cal.fetchImpl(input, init);
      const delay = posts * 15;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, delay);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          },
          { once: true }
        );
      });
      // Cancel as soon as the first insert answers; the other two are still in flight.
      controller.abort();
      return res;
    }) as typeof fetch;

    await assert.rejects(
      syncScheduleToGoogleCalendar(plan, '2026-09-01', '2026-12-18', undefined, controller.signal),
      /cancelled/i
    );

    assert.equal(posts, 3);
    assert.deepEqual([...cal.events], ['old_1']);
  });
});
