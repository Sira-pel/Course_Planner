import { SchedulePlan, Course } from '../types/schedule';
import { clearAccessToken, getUsableAccessToken } from './authToken';
import { displayCourseTitle } from './courseIdentity';
import { displayCourseColor } from './courseColorDisplay';
import {
  formatFloatingDateTime,
  formatGoogleCalendarUntil,
  formatNormalizedTime,
  getFirstDayOccurrence,
  getIcsDayInfo,
  ICS_DAY_ORDER,
  parseLocalDate,
  sessionTimesAreValid,
  uniplanCalendarSummary,
} from './calendarDates';

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const EVENT_INSERT_CONCURRENCY = 4;
const MAX_RETRIES = 4;
const UNIPLAN_EVENT_FLAG = '1';

export type CalendarSyncErrorCode = 'needsAuth' | 'http' | 'aborted' | 'invalid';

export class CalendarSyncError extends Error {
  readonly status: number | undefined;
  readonly code: CalendarSyncErrorCode;

  constructor(
    message: string,
    options?: { status?: number; code?: CalendarSyncErrorCode; cause?: unknown }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'CalendarSyncError';
    this.status = options?.status;
    this.code = options?.code ?? 'http';
  }
}

export function isCalendarAuthError(error: unknown): boolean {
  if (error instanceof CalendarSyncError) {
    return error.code === 'needsAuth' || error.status === 401;
  }
  return false;
}

export function isCalendarAbortError(error: unknown): boolean {
  if (error instanceof CalendarSyncError && error.code === 'aborted') return true;
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return false;
}

// Maps arbitrary hex to nearest Google Calendar colorId
// 1: Lavender, 2: Sage, 3: Grape, 4: Flamingo, 5: Banana, 6: Tangerine
// 7: Peacock, 8: Graphite, 9: Blueberry, 10: Basil, 11: Tomato
const GOOGLE_CALENDAR_COLORS = [
  { id: '1', hex: '#7986cb', r: 121, g: 134, b: 203 },
  { id: '2', hex: '#33b679', r: 51, g: 182, b: 121 },
  { id: '3', hex: '#8e24aa', r: 142, g: 36, b: 170 },
  { id: '4', hex: '#e67c73', r: 230, g: 124, b: 115 },
  { id: '5', hex: '#f6c026', r: 246, g: 192, b: 38 },
  { id: '6', hex: '#f5511d', r: 245, g: 81, b: 29 },
  { id: '7', hex: '#039be5', r: 3, g: 155, b: 229 },
  { id: '8', hex: '#616161', r: 97, g: 97, b: 97 },
  { id: '9', hex: '#3f51b5', r: 63, g: 81, b: 181 },
  { id: '10', hex: '#0b8043', r: 11, g: 128, b: 67 },
  { id: '11', hex: '#d60000', r: 214, g: 0, b: 0 },
];

export function rankGoogleColorsForHex(hexColor?: string): { id: string; dist: number }[] {
  if (!hexColor) {
    return GOOGLE_CALENDAR_COLORS.map((gc) => ({ id: gc.id, dist: 0 }));
  }
  const cleanHex = hexColor.replace('#', '').trim();
  let r = 63, g = 81, b = 181;
  if (cleanHex.length === 6) {
    const pr = parseInt(cleanHex.substring(0, 2), 16);
    const pg = parseInt(cleanHex.substring(2, 4), 16);
    const pb = parseInt(cleanHex.substring(4, 6), 16);
    if (!Number.isNaN(pr) && !Number.isNaN(pg) && !Number.isNaN(pb)) {
      r = pr;
      g = pg;
      b = pb;
    }
  }

  return GOOGLE_CALENDAR_COLORS.map((gc) => {
    // Perceptually weighted Euclidean color distance (red 0.3, green 0.59, blue 0.11)
    const dr = r - gc.r;
    const dg = g - gc.g;
    const db = b - gc.b;
    const dist = 0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db;
    return { id: gc.id, dist };
  }).sort((a, b) => a.dist - b.dist);
}

export function getClosestGoogleColorId(hexColor?: string): string {
  const ranked = rankGoogleColorsForHex(hexColor);
  return ranked[0]?.id || '9';
}

/**
 * Assigns a unique Google Calendar colorId (1-11) to each course in the schedule plan.
 * Guarantees that no two courses in the same plan share the same Google Calendar color,
 * while picking the visually closest available Google color for each course.
 */
export function assignUniqueGoogleColorIds(courses: Course[]): Map<string, string> {
  const courseColorMap = new Map<string, string>();
  if (!courses || courses.length === 0) return courseColorMap;

  // Track usage count of each of the 11 Google Calendar colors
  const usageCount: Record<string, number> = {};
  for (const gc of GOOGLE_CALENDAR_COLORS) {
    usageCount[gc.id] = 0;
  }

  // Id order keeps the same plan mapping across re-syncs. Each course takes the
  // nearest Google color still unused; a color repeats only after all 11 are used.
  const courseRankings = [...courses]
    .sort((a, b) => (a.id || '').localeCompare(b.id || ''))
    .map((course) => ({
      course,
      rankings: rankGoogleColorsForHex(displayCourseColor(course.color || '').bg),
    }));

  for (const item of courseRankings) {
    // Find highest ranked Google color with 0 usage so far
    let candidate = item.rankings.find((r) => usageCount[r.id] === 0);
    // If all 11 Google colors are already assigned (e.g. >11 courses in a single plan),
    // assign the least-used color with lowest distance
    if (!candidate) {
      const minUsage = Math.min(...item.rankings.map((r) => usageCount[r.id]));
      candidate = item.rankings.find((r) => usageCount[r.id] === minUsage) || item.rankings[0];
    }

    usageCount[candidate.id] = (usageCount[candidate.id] || 0) + 1;
    courseColorMap.set(item.course.id, candidate.id);
  }

  return courseColorMap;
}

export type PreparedCalendarEvent = {
  summary: string;
  location: string;
  description: string;
  colorId: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  recurrence: string[];
  extendedProperties: { private: { uniplan: string } };
};

export type PrepareCalendarEventsResult = {
  events: PreparedCalendarEvent[];
  skippedCount: number;
  untilStr: string;
};

export function prepareCalendarEvents(
  plan: SchedulePlan,
  semesterStart: string,
  semesterEnd: string,
  timeZone: string
): PrepareCalendarEventsResult {
  const startDate = parseLocalDate(semesterStart);
  const endDate = parseLocalDate(semesterEnd);
  if (!startDate || !endDate) {
    throw new CalendarSyncError('Semester start and end dates must be valid YYYY-MM-DD values.', {
      code: 'invalid',
    });
  }
  if (endDate.getTime() < startDate.getTime()) {
    throw new CalendarSyncError('Semester end date must be on or after the start date.', {
      code: 'invalid',
    });
  }

  const untilStr = formatGoogleCalendarUntil(endDate);
  const events: PreparedCalendarEvent[] = [];
  let skippedCount = 0;
  const uniqueColorMap = assignUniqueGoogleColorIds(plan.courses || []);

  for (const course of plan.courses || []) {
    interface DayOccurrence {
      dayCode: string;
      jsDay: number;
      firstDate: Date;
    }

    interface SessionBundle {
      startTime: string;
      endTime: string;
      room: string;
      days: Map<string, DayOccurrence>;
    }

    const bundles = new Map<string, SessionBundle>();

    for (const session of course.sessions || []) {
      const dayInfo = getIcsDayInfo(session.day);
      if (!dayInfo || !sessionTimesAreValid(session.startTime, session.endTime)) {
        skippedCount += 1;
        continue;
      }

      const normStart = formatNormalizedTime(session.startTime);
      const normEnd = formatNormalizedTime(session.endTime);
      if (!normStart || !normEnd) {
        skippedCount += 1;
        continue;
      }

      const firstSessionDate = getFirstDayOccurrence(startDate, dayInfo.jsDay);
      if (firstSessionDate.getTime() > endDate.getTime()) {
        skippedCount += 1;
        continue;
      }

      const room = (session.room || '').trim();
      // Multi-day recurrence grouping: bundle sessions in the same course
      // that share the exact same start time, end time, and room.
      const bundleKey = `${normStart}|${normEnd}|${room.toLowerCase()}`;

      let bundle = bundles.get(bundleKey);
      if (!bundle) {
        bundle = {
          startTime: normStart,
          endTime: normEnd,
          room,
          days: new Map(),
        };
        bundles.set(bundleKey, bundle);
      }

      if (!bundle.days.has(dayInfo.code)) {
        bundle.days.set(dayInfo.code, {
          dayCode: dayInfo.code,
          jsDay: dayInfo.jsDay,
          firstDate: firstSessionDate,
        });
      }
    }

    for (const bundle of bundles.values()) {
      if (bundle.days.size === 0) continue;

      // Sort days in standard week order: MO, TU, WE, TH, FR, SA, SU
      const sortedDays = Array.from(bundle.days.values()).sort(
        (a, b) => (ICS_DAY_ORDER[a.dayCode] ?? 99) - (ICS_DAY_ORDER[b.dayCode] ?? 99)
      );

      // In RFC 5545 and Google Calendar API, DTSTART must be the earliest occurrence
      // among all the bundled days on or after startDate.
      let earliestFirstDate = sortedDays[0].firstDate;
      for (const d of sortedDays) {
        if (d.firstDate.getTime() < earliestFirstDate.getTime()) {
          earliestFirstDate = d.firstDate;
        }
      }

      const startDateTime = formatFloatingDateTime(earliestFirstDate, bundle.startTime);
      const endDateTime = formatFloatingDateTime(earliestFirstDate, bundle.endTime);
      if (!startDateTime || !endDateTime) {
        skippedCount += bundle.days.size;
        continue;
      }

      const codeSec = course.section ? `${course.code}-${course.section}` : course.code;
      const visibleTitle = displayCourseTitle(course);
      const descParts: string[] = [];
      if (course.instructor) descParts.push(`Instructor: ${course.instructor}`);
      if (course.credits) descParts.push(`Credits: ${course.credits}`);

      const byDayStr = sortedDays.map((d) => d.dayCode).join(',');

      events.push({
        summary: `${codeSec}${visibleTitle ? ` ${visibleTitle}` : ''}`.trim(),
        location: bundle.room,
        description: descParts.join('\n'),
        colorId: uniqueColorMap.get(course.id) || getClosestGoogleColorId(course.color),
        start: { dateTime: startDateTime, timeZone },
        end: { dateTime: endDateTime, timeZone },
        recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${untilStr};BYDAY=${byDayStr}`],
        extendedProperties: { private: { uniplan: UNIPLAN_EVENT_FLAG } },
      });
    }
  }

  return { events, skippedCount, untilStr };
}

export type CalendarSyncResult = {
  calendarId: string;
  reused: boolean;
  eventCount: number;
  skippedCount: number;
};

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CalendarSyncError('Sync cancelled.', { code: 'aborted' });
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CalendarSyncError('Sync cancelled.', { code: 'aborted' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new CalendarSyncError('Sync cancelled.', { code: 'aborted' }));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const asSeconds = Number(header);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(asSeconds * 1000, 30_000);
  }
  const asDate = Date.parse(header);
  if (!Number.isNaN(asDate)) {
    return Math.min(Math.max(asDate - Date.now(), 0), 30_000);
  }
  return null;
}

function googleErrorMessage(status: number, body: unknown): string {
  if (body && typeof body === 'object' && 'error' in body) {
    const err = (body as { error: unknown }).error;
    if (err && typeof err === 'object' && 'message' in err) {
      const message = (err as { message: unknown }).message;
      if (typeof message === 'string' && message.trim()) return message;
    }
  }
  return `Google Calendar request failed (${status}).`;
}

async function readResponseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function calendarFetch(
  url: string,
  init: RequestInit,
  token: string,
  signal?: AbortSignal,
  abortInFlight: boolean = true
): Promise<{ res: Response; body: unknown }> {
  let lastError: CalendarSyncError | null = null;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    throwIfAborted(signal);
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        // With abortInFlight off, a cancel stops retries and waits but lets a request
        // that was already sent finish, so the caller learns what it created.
        signal: abortInFlight ? signal : undefined,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.headers || {}),
        },
      });
    } catch (error: unknown) {
      if (isCalendarAbortError(error)) {
        throw new CalendarSyncError('Sync cancelled.', { code: 'aborted', cause: error });
      }
      throw error;
    }

    if (res.status === 401) {
      clearAccessToken();
      await readResponseBody(res);
      throw new CalendarSyncError('Google Calendar access expired. Please sign in again.', {
        status: 401,
        code: 'needsAuth',
      });
    }

    if (res.status === 429 || res.status === 503) {
      const retryAfter = parseRetryAfterMs(res.headers.get('Retry-After'));
      const delay = retryAfter ?? Math.min(500 * 2 ** attempt, 8_000);
      await readResponseBody(res);
      lastError = new CalendarSyncError(
        'Google Calendar is rate-limiting requests. Try again in a moment.',
        { status: res.status, code: 'http' }
      );
      if (attempt === MAX_RETRIES - 1) break;
      await sleep(delay, signal);
      continue;
    }

    const body = await readResponseBody(res);
    return { res, body };
  }

  throw lastError ?? new CalendarSyncError('Google Calendar request failed.', { code: 'http' });
}

async function calendarFetchOk(
  url: string,
  init: RequestInit,
  token: string,
  signal?: AbortSignal,
  abortInFlight: boolean = true
): Promise<unknown> {
  const { res, body } = await calendarFetch(url, init, token, signal, abortInFlight);
  if (!res.ok) {
    throw new CalendarSyncError(googleErrorMessage(res.status, body), {
      status: res.status,
      code: 'http',
    });
  }
  return body;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  return null;
}

async function mapPool<T>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  let firstError: unknown = null;

  // Workers never reject, so Promise.all waits for every call already running to
  // finish. On a cancel or an error the caller then cleans up with the full picture
  // instead of while other calls are still adding things.
  async function worker(): Promise<void> {
    while (true) {
      if (firstError) return;
      try {
        throwIfAborted(signal);
      } catch (error: unknown) {
        firstError = error;
        return;
      }
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        await fn(items[index], index);
      } catch (error: unknown) {
        if (!firstError) firstError = error;
        return;
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (firstError) throw firstError;
}

async function listCalendarSummaries(
  token: string,
  signal?: AbortSignal
): Promise<Array<{ id: string; summary: string }>> {
  const found: Array<{ id: string; summary: string }> = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(`${CALENDAR_API}/users/me/calendarList`);
    url.searchParams.set('maxResults', '250');
    url.searchParams.set('minAccessRole', 'owner');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const body = await calendarFetchOk(url.toString(), { method: 'GET' }, token, signal);
    const record = asRecord(body);
    const items = record && Array.isArray(record.items) ? record.items : [];
    for (const item of items) {
      const row = asRecord(item);
      if (!row) continue;
      const id = typeof row.id === 'string' ? row.id : '';
      const summary = typeof row.summary === 'string' ? row.summary : '';
      const summaryOverride = typeof row.summaryOverride === 'string' ? row.summaryOverride : '';
      if (id) found.push({ id, summary: summaryOverride || summary });
    }
    pageToken = typeof record?.nextPageToken === 'string' ? record.nextPageToken : undefined;
  } while (pageToken);

  return found;
}

async function findExistingUniplanCalendar(
  token: string,
  summary: string,
  signal?: AbortSignal
): Promise<string | null> {
  try {
    const calendars = await listCalendarSummaries(token, signal);
    const match = calendars.find((cal) => cal.summary === summary);
    return match?.id ?? null;
  } catch (error: unknown) {
    // calendar.calendarlist.readonly may be missing; fall back to create.
    if (error instanceof CalendarSyncError && (error.status === 403 || error.status === 404)) {
      return null;
    }
    throw error;
  }
}

async function createUniplanCalendar(
  token: string,
  summary: string,
  timeZone: string,
  signal?: AbortSignal
): Promise<string> {
  const body = await calendarFetchOk(
    `${CALENDAR_API}/calendars`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary,
        description: 'Course schedule generated by Uniplan',
        timeZone,
      }),
    },
    token,
    signal
  );
  const record = asRecord(body);
  const id = record && typeof record.id === 'string' ? record.id : '';
  if (!id) {
    throw new CalendarSyncError('Google Calendar created a calendar without an id.', { code: 'http' });
  }
  return id;
}

async function listEventIds(
  token: string,
  calendarId: string,
  signal?: AbortSignal
): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  const encoded = encodeURIComponent(calendarId);

  do {
    const url = new URL(`${CALENDAR_API}/calendars/${encoded}/events`);
    url.searchParams.set('maxResults', '2500');
    url.searchParams.set('showDeleted', 'false');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const body = await calendarFetchOk(url.toString(), { method: 'GET' }, token, signal);
    const record = asRecord(body);
    const items = record && Array.isArray(record.items) ? record.items : [];
    for (const item of items) {
      const row = asRecord(item);
      if (!row) continue;
      if (typeof row.id === 'string' && row.id) ids.push(row.id);
    }
    pageToken = typeof record?.nextPageToken === 'string' ? record.nextPageToken : undefined;
  } while (pageToken);

  return ids;
}

async function deleteEvent(
  token: string,
  calendarId: string,
  eventId: string,
  signal?: AbortSignal
): Promise<void> {
  try {
    await calendarFetchOk(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: 'DELETE' },
      token,
      signal
    );
  } catch (error: unknown) {
    // Already gone (deleted by hand or by an earlier run) is the outcome we want.
    if (error instanceof CalendarSyncError && (error.status === 404 || error.status === 410)) return;
    throw error;
  }
}

/** Deletes every id it can and returns the ids that could not be deleted. */
async function deleteEventsBestEffort(
  token: string,
  calendarId: string,
  eventIds: string[]
): Promise<string[]> {
  const failed: string[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < eventIds.length) {
      const eventId = eventIds[next];
      next += 1;
      try {
        await deleteEvent(token, calendarId, eventId);
      } catch {
        failed.push(eventId);
      }
    }
  }
  const workerCount = Math.min(EVENT_INSERT_CONCURRENCY, eventIds.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return failed;
}

async function deleteCalendarBestEffort(token: string, calendarId: string): Promise<void> {
  try {
    await calendarFetchOk(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}`,
      { method: 'DELETE' },
      token
    );
  } catch {
    // Best-effort orphan cleanup; the original sync error is what we surface.
  }
}

async function insertEvent(
  token: string,
  calendarId: string,
  event: PreparedCalendarEvent,
  signal?: AbortSignal
): Promise<string | null> {
  const body = await calendarFetchOk(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    },
    token,
    signal,
    // An insert that was already sent may create the event even if we stop waiting
    // for the answer, and then its id would be lost. Let it finish so a cancel can
    // remove it with the rest of the partial copy.
    false
  );
  const record = asRecord(body);
  return record && typeof record.id === 'string' && record.id ? record.id : null;
}

export async function syncScheduleToGoogleCalendar(
  plan: SchedulePlan,
  semesterStart: string,
  semesterEnd: string,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
): Promise<CalendarSyncResult> {
  throwIfAborted(signal);

  const token = getUsableAccessToken();
  if (!token) {
    throw new CalendarSyncError('Not authenticated with Google Calendar. Please sign in again.', {
      code: 'needsAuth',
    });
  }

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const prepared = prepareCalendarEvents(plan, semesterStart, semesterEnd, timeZone);
  if (prepared.events.length === 0) {
    throw new CalendarSyncError(
      'No valid class sessions to sync. Check that each session has a day and start/end times.',
      { code: 'invalid' }
    );
  }

  const summary = uniplanCalendarSummary(plan.name);
  let calendarId: string | null = null;
  let createdThisSession = false;
  // Events that were in a reused calendar before this sync. They are removed only
  // after every new event is in, so a failed sync never leaves the calendar empty.
  let previousEventIds: string[] = [];
  const insertedEventIds: string[] = [];

  try {
    throwIfAborted(signal);
    if (onProgress) onProgress('Looking for an existing Uniplan calendar...');
    calendarId = await findExistingUniplanCalendar(token, summary, signal);

    if (calendarId) {
      // Dedicated "{plan} - Uniplan" calendars are treated as ours, including events
      // from older clients that did not set extendedProperties.private.uniplan.
      if (onProgress) onProgress('Updating existing calendar...');
      previousEventIds = await listEventIds(token, calendarId, signal);
    } else {
      if (onProgress) onProgress('Creating calendar...');
      calendarId = await createUniplanCalendar(token, summary, timeZone, signal);
      createdThisSession = true;
    }

    let done = 0;
    const total = prepared.events.length;
    if (onProgress) onProgress(`Adding events (0/${total})...`);

    await mapPool(
      prepared.events,
      EVENT_INSERT_CONCURRENCY,
      async (event) => {
        const eventId = await insertEvent(token, calendarId as string, event, signal);
        if (eventId) insertedEventIds.push(eventId);
        done += 1;
        if (onProgress) onProgress(`Adding events (${done}/${total})...`);
      },
      signal
    );
  } catch (error: unknown) {
    if (calendarId) {
      const cleanupToken = getUsableAccessToken() ?? token;
      if (createdThisSession) {
        await deleteCalendarBestEffort(cleanupToken, calendarId);
      } else if (insertedEventIds.length > 0) {
        // Take back the partial new copy so the calendar is left as it was.
        await deleteEventsBestEffort(cleanupToken, calendarId, insertedEventIds);
      }
    }
    throw error;
  }

  // Every new event is in. Removing the old ones can't be cancelled, so the
  // calendar doesn't end up holding both copies.
  if (previousEventIds.length > 0) {
    if (onProgress) onProgress('Removing old events...');
    const cleanupToken = getUsableAccessToken() ?? token;
    const failed = await deleteEventsBestEffort(cleanupToken, calendarId, previousEventIds);
    if (failed.length > 0) {
      const count = failed.length;
      throw new CalendarSyncError(
        `Your new schedule was added, but ${count} old event${count === 1 ? '' : 's'} couldn't be removed. Sync again to clean ${count === 1 ? 'it' : 'them'} up.`,
        { code: 'http' }
      );
    }
  }

  if (onProgress) onProgress('Sync complete!');
  return {
    calendarId,
    reused: !createdThisSession,
    eventCount: prepared.events.length,
    skippedCount: prepared.skippedCount,
  };
}
