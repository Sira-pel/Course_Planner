import { Course, ClassSession, DayOfWeek, COURSE_COLORS } from '../types/schedule';
import { prefixedId } from './id';

export interface ParseResult {
  success: boolean;
  rawText: string;
  course?: Course;
  error?: string;
  warnings?: string[];
}

// Words that must NEVER be treated as course subject prefixes (they indicate section, type, room, etc.)
const RESERVED_PREFIXES = new Set([
  'SEC',
  'SECT',
  'SECTION',
  'LEC',
  'LECT',
  'LECTURE',
  'LAB',
  'LABORATORY',
  'REC',
  'RECITATION',
  'DISC',
  'DISCUSSION',
  'SEM',
  'SEMINAR',
  'TUT',
  'TUTORIAL',
  'ACT',
  'ACTIVITY',
  'STU',
  'STUDIO',
  'RM',
  'ROOM',
  'BLDG',
  'BUILDING',
  'HALL',
  'AUD',
  'AUDITORIUM',
  'CR',
  'CRS',
  'CRSE',
  'UNIT',
  'UNITS',
  'CREDIT',
  'CREDITS',
  'PROF',
  'DR',
  'PERIOD',
  'TIME',
  'DAY',
  'DAYS',
  'TOTAL',
  'COURSE',
  'COURSES',
  'CLASS',
  'CLASSES',
]);

// Fast HTML entity decoder to clean copied text from web portals and syllabus pages
export function decodeHtmlEntities(str: string): string {
  if (!str || !str.includes('&')) return str;
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&ndash;/gi, '-')
    .replace(/&mdash;/gi, '-')
    .replace(/&minus;/gi, '-')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

// Hoisted static regexes for optimal parsing speed (compiled once at module load)
const COURSE_CODE_WITH_SECTION_REGEX =
  /\b([A-Za-z]{2,6})\s*[-_.]?\s*([0-9]{2,4}[A-Za-z]?)\s*[-_.:]\s*([0-9A-Za-z]{1,4})\b/i;

const COURSE_CODE_REGEX =
  /\b([A-Za-z]{2,6})\s*[-_.:]?\s*([0-9]{2,4}[A-Za-z]?)\b/i;

const DAY_NAME_PATTERN =
  '(?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY|MON|TUE|WED|THURS|THUR|THU|FRI|SAT|SUN|MO|TU|WE|TH|FR|SA|SU|[MTWRFSU])';

// Regex to detect days including compound single-letter and multi-letter combinations e.g. MF, MT, MW, MWF, TR, TTH, TF, WF, MR, TW, WR, MTW, MTWR, MTWRF, M-F, M/F, M & W, Mon/Fri, etc.
const DAYS_COMPOUND_REGEX = new RegExp(
  '\\b(?:MTWTHF|MTWRF|MTWTH|MTWR|MTWF|MTTH|MWRF|MWTHF|TWTHF|TWRF|M-F|M-TH|MON-FRI|MON-THU|MWF|MOWEFR|MONWEDFRI|MTW|MTR|MTF|MWR|MWTH|TWF|TWR|TWTH|TRF|TTHF|WRF|WFR|TTH|TUTH|TUETHU|TR|TUR|TF|TUFR|TUEFRI|TW|TUWE|TUWED|WF|WEFR|WEDFRI|WR|WTH|WETH|WEDTHU|RF|THF|THFR|THUFRI|MW|MOWE|MONWED|MTH|MOTH|MONTHU|MR|MF|MOFR|MONFRI|MT|MOTU|MONTUE|FS|FRSA|FRISAT|DAILY|(?:(?:' +
    DAY_NAME_PATTERN +
    ')\\s*(?:&|and|[/,-])\\s*){1,6}(?:' +
    DAY_NAME_PATTERN +
    '))\\b',
  'gi'
);

const DAYS_SINGLE_TOKEN_REGEX =
  /\b(MON(?:DAY)?|TUE(?:SDAY)?|WED(?:NESDAY)?|THU(?:RSDAY)?|THURS|THUR|FRI(?:DAY)?|SAT(?:URDAY)?|SUN(?:DAY)?|MO|TU|WE|TH|FR|SA|SU|M|T|W|R|F|S|U)\b/gi;

// 4-digit military times only. A 3-digit alternative also matches course numbers
// such as "101-001" and would be consumed as a time range before the code is read.
const MILITARY_TIME_PATTERN = '(?:[01]\\d|2[0-3])[0-5]\\d';
const CLOCK_TIME_PATTERN = `\\d{1,2}(?:[:.]\\d{2})?\\s*(?:a\\.?m\\.?|p\\.?m\\.?|am|pm|a|p)?|${MILITARY_TIME_PATTERN}`;
const TIME_RANGE_REGEX = new RegExp(
  `\\b(${CLOCK_TIME_PATTERN})\\s*(?:-|\\b(?:to|until|till)\\b)\\s*(${CLOCK_TIME_PATTERN})\\b`,
  'i'
);

const TIME_RANGE_GLOBAL_REGEX = new RegExp(TIME_RANGE_REGEX.source, 'gi');

const BRACKET_ROOM_REGEX = /\[\s*([A-Za-z0-9\s-]+)\s*\]/;
const EXPLICIT_SECTION_REGEX = /\b(?:sec(?:tion)?)\b\.?\s*[-_:#]?\s*([0-9A-Za-z]{1,5})\b/i;
const LECTURE_SECTION_REGEX = /\b(?:lec(?:ture)?|lab(?:oratory)?|rec(?:itation)?|disc(?:ussion)?)\b\.?\s*[-_:#]?\s*([0-9A-Za-z]{1,5})\b/i;
const CREDITS_REGEX = /\b(\d+(?:\.\d+)?)\s*(?:credits?|cr\.?|units?|hrs?\.?)\b/i;

/** Realistic course credits. Values outside this range are kept and flagged. */
export const REALISTIC_CREDIT_MAX = 12;

export function interpretCredits(raw: string): { credits: number; detected: boolean; unrealistic: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { credits: 3, detected: false, unrealistic: false };
  const match = trimmed.match(/(\d+(?:\.\d+)?)/);
  if (!match) return { credits: 3, detected: false, unrealistic: false };
  const credits = Number(match[1]);
  if (!Number.isFinite(credits)) return { credits: 3, detected: false, unrealistic: false };
  return {
    credits,
    detected: true,
    unrealistic: credits < 0 || credits > REALISTIC_CREDIT_MAX,
  };
}
const ROOM_REGEX = /\b(?:room|rm|hall|auditorium|aud|bldg|center|ctr)\b\.?\s*([A-Za-z0-9#-]+)\b/i;
const TITLE_START_WORDS = new Set([
  'INTRO', 'INTRODUCTION', 'PRINCIPLES', 'FUNDAMENTALS', 'FOUNDATIONS',
  'BASIC', 'BASICS', 'ADVANCED', 'APPLIED', 'GENERAL', 'TOPICS',
  'SPECIAL', 'SEMINAR', 'CONCEPTS', 'THEORY', 'SURVEY', 'ELEMENTARY',
  'INTERMEDIATE', 'STUDIES', 'COMPUTER', 'PROGRAMMING', 'DATA', 'SOFTWARE',
  'ALGORITHMS', 'CALCULUS', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ECONOMICS',
  'HISTORY', 'ENGLISH', 'PSYCHOLOGY', 'NETWORKS', 'SECURITY', 'SYSTEMS',
]);

const PREPOSITIONS = new Set(['TO', 'OF', 'IN', 'FOR', 'AND', 'THE', 'WITH', 'ON', 'BY', 'VIA', 'A', 'AN']);

const INVALID_SECTION_TOKENS = new Set([
  'IN', 'ON', 'OF', 'TO', 'FOR', 'AT', 'BY', 'WITH', 'AND', 'THE', 'AN', 'IS', 'AS', 'OR',
  'SERIES', 'WORK', 'STUDY', 'EXAM', 'TEST', 'FINAL', 'MID', 'MEET', 'HOUR', 'HOURS', 'DAY', 'DAYS',
]);

const PROF_PREFIX_REGEX = /\b(?:prof(?:essor)?|dr)\b\.?/i;

/**
 * Extracts instructor when prefixed by Prof/Dr, stopping before course title keywords.
 */
function extractInstructorWithTitle(str: string): { instructor: string; rawMatch: string } | null {
  const prefixMatch = str.match(PROF_PREFIX_REGEX);
  if (!prefixMatch) return null;
  const startIndex = prefixMatch.index ?? 0;
  const afterSlice = str.slice(startIndex + prefixMatch[0].length);
  const leadingSpaceMatch = afterSlice.match(/^\s+/);
  if (!leadingSpaceMatch) return null;

  const afterPrefix = afterSlice.slice(leadingSpaceMatch[0].length);
  const words = afterPrefix.split(/\s+/);
  const nameParts: string[] = [];
  let consumedLength = 0;

  for (let i = 0; i < words.length && nameParts.length < 3; i++) {
    const rawWord = words[i];
    const strippedWord = rawWord.replace(/[^a-zA-Z.'-]/g, '');
    const cleanWord = strippedWord.replace(/[.'-]/g, '');
    const upper = cleanWord.toUpperCase();

    if (!cleanWord || !/^[A-Z]/.test(strippedWord)) break;
    if (TITLE_START_WORDS.has(upper)) break;

    const nextWord = words[i + 1]?.replace(/[^a-zA-Z]/g, '').toUpperCase();
    if (nextWord && PREPOSITIONS.has(nextWord)) {
      break;
    }

    nameParts.push(strippedWord);
    consumedLength = afterPrefix.indexOf(rawWord) + rawWord.length;

    if (/[,;:]$/.test(rawWord)) {
      break;
    }
  }

  if (nameParts.length === 0) return null;

  const matchedRaw = str.slice(
    startIndex,
    startIndex + prefixMatch[0].length + leadingSpaceMatch[0].length + consumedLength
  );

  return {
    instructor: `${prefixMatch[0]} ${nameParts.join(' ')}`,
    rawMatch: matchedRaw,
  };
}

const TRAILING_NAME_REGEX = /,\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\s*$/;
const CODE_WITH_PAREN_TITLE_REGEX = /\b([A-Za-z]{2,6})\s*[-_.]?\s*([0-9]{2,4}[A-Za-z]?)\s*\(\s*([^)]+)\s*\)/i;

const DAYS_MULTI_TOKEN_REGEX =
  /\b(MON(?:DAY)?|TUE(?:SDAY)?|WED(?:NESDAY)?|THU(?:RSDAY)?|THURS|THUR|FRI(?:DAY)?|SAT(?:URDAY)?|SUN(?:DAY)?|MO|TU|WE|TH|FR|SA|SU)\b/gi;

/**
 * Normalizes raw day tokens into standard DayOfWeek array.
 */
export function normalizeDays(tokens: string[]): DayOfWeek[] {
  const days = new Set<DayOfWeek>();

  for (const rawToken of tokens) {
    if (!rawToken) continue;

    // Split on slashes, commas, dashes, semicolons, ampersands, or spaces
    const parts = rawToken
      .replace(/\band\b/gi, ' ')
      .split(/[/\\,;&\s]+/)
      .filter(Boolean);

    for (const part of parts) {
      const upper = part.trim().toUpperCase();
      if (!upper) continue;

      // Full week ranges
      if (
        upper === 'M-F' ||
        upper === 'MON-FRI' ||
        upper === 'MONDAY-FRIDAY' ||
        upper === 'DAILY' ||
        upper === 'MTWTHF' ||
        upper === 'MTWRF'
      ) {
        days.add('monday');
        days.add('tuesday');
        days.add('wednesday');
        days.add('thursday');
        days.add('friday');
        continue;
      }
      if (
        upper === 'M-TH' ||
        upper === 'MON-THU' ||
        upper === 'MONDAY-THURSDAY' ||
        upper === 'MTWTH' ||
        upper === 'MTWR'
      ) {
        days.add('monday');
        days.add('tuesday');
        days.add('wednesday');
        days.add('thursday');
        continue;
      }

      // Check specific common multi-day compounds
      if (upper === 'MWF' || upper === 'MOWEFR' || upper === 'MONWEDFRI') {
        days.add('monday');
        days.add('wednesday');
        days.add('friday');
        continue;
      }
      if (upper === 'MF' || upper === 'MOFR' || upper === 'MONFRI') {
        days.add('monday');
        days.add('friday');
        continue;
      }
      if (upper === 'MT' || upper === 'MOTU' || upper === 'MONTUE') {
        days.add('monday');
        days.add('tuesday');
        continue;
      }
      if (upper === 'MW' || upper === 'MOWE' || upper === 'MONWED') {
        days.add('monday');
        days.add('wednesday');
        continue;
      }
      if (upper === 'MTH' || upper === 'MOTH' || upper === 'MONTHU' || upper === 'MR') {
        days.add('monday');
        days.add('thursday');
        continue;
      }
      if (upper === 'TR' || upper === 'TUR' || upper === 'TTH' || upper === 'TUTH' || upper === 'TUETHU') {
        days.add('tuesday');
        days.add('thursday');
        continue;
      }
      if (upper === 'TF' || upper === 'TUFR' || upper === 'TUEFRI') {
        days.add('tuesday');
        days.add('friday');
        continue;
      }
      if (upper === 'TW' || upper === 'TUWE' || upper === 'TUWED') {
        days.add('tuesday');
        days.add('wednesday');
        continue;
      }
      if (upper === 'WF' || upper === 'WEFR' || upper === 'WEDFRI') {
        days.add('wednesday');
        days.add('friday');
        continue;
      }
      if (upper === 'WR' || upper === 'WTH' || upper === 'WETH' || upper === 'WEDTHU') {
        days.add('wednesday');
        days.add('thursday');
        continue;
      }
      if (upper === 'RF' || upper === 'THF' || upper === 'THFR' || upper === 'THUFRI') {
        days.add('thursday');
        days.add('friday');
        continue;
      }
      if (upper === 'MTW') {
        days.add('monday');
        days.add('tuesday');
        days.add('wednesday');
        continue;
      }
      if (upper === 'MTR' || upper === 'MTTH') {
        days.add('monday');
        days.add('tuesday');
        days.add('thursday');
        continue;
      }
      if (upper === 'MTF') {
        days.add('monday');
        days.add('tuesday');
        days.add('friday');
        continue;
      }
      if (upper === 'MWR' || upper === 'MWTH') {
        days.add('monday');
        days.add('wednesday');
        days.add('thursday');
        continue;
      }
      if (upper === 'TWF') {
        days.add('tuesday');
        days.add('wednesday');
        days.add('friday');
        continue;
      }
      if (upper === 'TWR' || upper === 'TWTH') {
        days.add('tuesday');
        days.add('wednesday');
        days.add('thursday');
        continue;
      }
      if (upper === 'TRF' || upper === 'TTHF') {
        days.add('tuesday');
        days.add('thursday');
        days.add('friday');
        continue;
      }
      if (upper === 'FS' || upper === 'FRSA' || upper === 'FRISAT') {
        days.add('friday');
        days.add('saturday');
        continue;
      }

      // Check single full words / abbreviations
      if (upper.startsWith('MON') || upper === 'MO' || upper === 'M') {
        days.add('monday');
      } else if (upper.startsWith('TUE') || upper === 'TU' || upper === 'T') {
        days.add('tuesday');
      } else if (upper.startsWith('WED') || upper === 'WE' || upper === 'W') {
        days.add('wednesday');
      } else if (upper.startsWith('THU') || upper === 'THURS' || upper === 'THUR' || upper === 'TH' || upper === 'R') {
        days.add('thursday');
      } else if (upper.startsWith('FRI') || upper === 'FR' || upper === 'F') {
        days.add('friday');
      } else if (upper.startsWith('SAT') || upper === 'SA' || upper === 'S') {
        days.add('saturday');
      } else if (upper.startsWith('SUN') || upper === 'SU' || upper === 'U') {
        days.add('sunday');
      } else if (/^[MTWRFSUH]{2,7}$/i.test(upper) || /^(?:MO|TU|WE|TH|FR|SA|SU){1,4}$/i.test(upper)) {
        // Fallback: character-by-character decomposition for any university day code sequence
        let idx = 0;
        while (idx < upper.length) {
          const slice = upper.slice(idx);
          if (slice.startsWith('TH')) {
            days.add('thursday');
            idx += 2;
          } else if (slice.startsWith('TU')) {
            days.add('tuesday');
            idx += 2;
          } else if (slice.startsWith('MO')) {
            days.add('monday');
            idx += 2;
          } else if (slice.startsWith('WE')) {
            days.add('wednesday');
            idx += 2;
          } else if (slice.startsWith('FR')) {
            days.add('friday');
            idx += 2;
          } else if (slice.startsWith('SA')) {
            days.add('saturday');
            idx += 2;
          } else if (slice.startsWith('SU')) {
            days.add('sunday');
            idx += 2;
          } else if (slice[0] === 'M') {
            days.add('monday');
            idx += 1;
          } else if (slice[0] === 'T') {
            days.add('tuesday');
            idx += 1;
          } else if (slice[0] === 'W') {
            days.add('wednesday');
            idx += 1;
          } else if (slice[0] === 'R') {
            days.add('thursday');
            idx += 1;
          } else if (slice[0] === 'F') {
            days.add('friday');
            idx += 1;
          } else if (slice[0] === 'S') {
            days.add('saturday');
            idx += 1;
          } else if (slice[0] === 'U') {
            days.add('sunday');
            idx += 1;
          } else {
            break;
          }
        }
      }
    }
  }

  return Array.from(days);
}

/**
 * Parses single time token like "8:30", "10:00", "1:45", "3:15", "9:00am", "1:30 PM", "12:00", "0900", "9", "2pm".
 */
/** 'am' or 'pm' only when the token itself says so. A stray letter p does not count. */
export function explicitMeridian(raw: string): 'am' | 'pm' | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (/(?:a\.?m\.?)\b/.test(clean) || /(?:^|\d)\s*a$/.test(clean)) return 'am';
  if (/(?:p\.?m\.?)\b/.test(clean) || /(?:^|\d)\s*p$/.test(clean)) return 'pm';
  return null;
}

/**
 * True for a zero-padded 07, 08 or 09 hour ("07:30", "08.45", "0900"). Those are written in
 * 24-hour time, so a range that has one is read as 24-hour time on both ends.
 */
export function isPadded24hMorning(raw: string): boolean {
  return /^0[7-9]/.test(raw.trim().toLowerCase().replace(/[ap]\.?m\.?/g, '').trim());
}

export function parseSingleTimeToken(
  rawToken: string,
  defaultPM: boolean = false,
  partnerHour?: number,
  partnerIs24h: boolean = false
): { h: number; m: number } | null {
  const clean = rawToken.trim().toLowerCase().replace(/([ap])\.?m\.?/g, '$1m');
  const isExplicitAM = /am/.test(clean) || clean.endsWith('a');
  const isExplicitPM = /pm/.test(clean) || clean.endsWith('p');

  // Strip AM/PM/A/P and normalize periods/dashes
  const stripped = clean.replace(/[ap]m?/g, '').trim().replace(/\./g, ':');

  // A zero-padded hour such as "07:30" or "0730" is written in 24-hour time, so it
  // stays a morning time. Hours 01 to 06 keep the afternoon guess, because no class
  // runs between 1 and 6 AM and "01:30" without AM/PM is a padded 12-hour time.
  // When the other end of the range is written in 24-hour time ("7:30 - 08:45"),
  // an unpadded hour here is 24-hour time too, so it gets no afternoon guess either.
  const padded = /^0\d/.test(stripped);
  const guessAfternoon = (h: number): boolean =>
    h >= 1 && h <= 7 && !(h === 7 && padded) && !(partnerIs24h && !padded);

  if (stripped.includes(':')) {
    const parts = stripped.split(':');
    let h = parseInt(parts[0], 10);
    const m = parts[1] ? parseInt(parts[1], 10) : 0;
    if (isNaN(h) || isNaN(m) || m > 59 || h > 23) return null;

    if (isExplicitPM) {
      if (h < 12) h += 12;
    } else if (isExplicitAM) {
      if (h === 12) h = 0;
    } else {
      // University Schedule Heuristics:
      // - 1:00 to 7:00 is almost universally PM (13:00 to 19:00)
      // - 8:00 to 11:59 is almost universally AM
      // - 12:00 is Noon (PM)
      // - 07:30 with a leading zero is 24-hour time (AM)
      if (guessAfternoon(h)) {
        h += 12;
      } else if (h === 12) {
        // 12 is 12:00 PM (noon)
      } else if (defaultPM && h < 12) {
        if (partnerHour && partnerHour >= 12 && h <= partnerHour - 12) {
          h += 12;
        }
      }
    }
    return { h, m };
  }

  // 4-digit military time e.g. "0830", "1330", "1415", "0900"
  if (/^\d{4}$/.test(stripped)) {
    const num = parseInt(stripped, 10);
    let h = Math.floor(num / 100);
    const m = num % 100;
    if (h > 23 || m > 59) return null;
    if (isExplicitPM && h < 12) h += 12;
    else if (!isExplicitAM && !isExplicitPM && guessAfternoon(h)) h += 12;
    return { h, m };
  }

  // 3-digit military time e.g. "830", "915" (8:30, 9:15)
  if (/^[1-9]\d{2}$/.test(stripped)) {
    const num = parseInt(stripped, 10);
    let h = Math.floor(num / 100);
    const m = num % 100;
    if (m > 59) return null;
    if (isExplicitPM && h < 12) h += 12;
    else if (!isExplicitAM && !isExplicitPM && guessAfternoon(h)) h += 12;
    return { h, m };
  }

  // Single integer hour e.g. "8", "10", "1", "2"
  const digitsOnly = stripped.replace(/\D/g, '');
  if (digitsOnly.length >= 1 && digitsOnly.length <= 2) {
    let h = parseInt(digitsOnly, 10);
    if (isNaN(h) || h > 24) return null;
    if (isExplicitPM) {
      if (h < 12) h += 12;
    } else if (isExplicitAM) {
      if (h === 12) h = 0;
    } else {
      if (guessAfternoon(h)) {
        h += 12;
      } else if (defaultPM && h < 12) {
        if (partnerHour && partnerHour >= 12 && h <= partnerHour - 12) {
          h += 12;
        }
      }
    }
    return { h, m: 0 };
  }

  return null;
}

/**
 * Parses time string like "8:30–10:00", "12:00–1:30", "1:45-3:15", "10:15–12:45", "9:00 AM - 10:15 AM".
 * Returns [startTime24h, endTime24h] e.g. ["08:30", "10:00"]
 */
export function parseTimeRange(timeStr: string): { start: string; end: string } | null {
  const clean = timeStr
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212~]/g, '-')
    .replace(/\b(?:to|until|till)\b/gi, '-')
    .trim();

  const parts = clean.split('-');
  if (parts.length !== 2) return null;

  const rawStart = parts[0].trim();
  const rawEnd = parts[1].trim();

  const endMeridian = explicitMeridian(rawEnd);
  const startMeridian = explicitMeridian(rawStart);
  const writtenHour = (raw: string): number | null => {
    const stripped = raw.trim().toLowerCase().replace(/[ap]\.?m\.?/g, '').trim();
    const head = stripped.match(/^(\d{1,2})/);
    if (!head) return null;
    const hour = parseInt(head[1], 10);
    return Number.isFinite(hour) ? hour : null;
  };
  // 15:00-09:00 is an impossible range. 7:00-8:30 is still an afternoon class.
  const startIs24h = (writtenHour(rawStart) ?? 0) >= 13;
  const endHasPM = endMeridian === 'pm';
  const startHasPM = startMeridian === 'pm';
  const endHasAM = endMeridian === 'am';
  const startHasAM = startMeridian === 'am';

  // A zero-padded 07, 08 or 09 hour ("08:45", "0845") is 24-hour morning time. When one
  // end is written that way and neither end says AM or PM, the other end is read the same
  // way, so "7:30 - 08:45" stays in the morning instead of becoming 7:30 to 8:45 PM.
  const noMeridian = !startMeridian && !endMeridian;
  const startPadded24h = noMeridian && isPadded24hMorning(rawStart);
  const endPadded24h = noMeridian && isPadded24hMorning(rawEnd);

  const endParsed = parseSingleTimeToken(rawEnd, endHasPM, undefined, startPadded24h);
  if (!endParsed) return null;

  const startParsed = parseSingleTimeToken(
    rawStart,
    startHasPM || (endHasPM && endParsed.h >= 12),
    endParsed.h,
    endPadded24h
  );
  if (!startParsed) return null;

  let startMinutes = startParsed.h * 60 + startParsed.m;
  let endMinutes = endParsed.h * 60 + endParsed.m;

  // 7:00-8:30 has no meridian: 7 becomes 19:00 and 8 stays 08:00.
  // Move the end into the same afternoon before pulling the start back to morning.
  if (startMinutes >= endMinutes && endParsed.h < 12 && !endHasAM && !endHasPM && !startIs24h) {
    endParsed.h += 12;
    endMinutes = endParsed.h * 60 + endParsed.m;
  }

  if (startMinutes >= endMinutes && startParsed.h >= 12 && !startHasPM && !startHasAM && !startIs24h) {
    startParsed.h -= 12;
    startMinutes = startParsed.h * 60 + startParsed.m;
  }

  if (startMinutes >= endMinutes && endParsed.h < 12 && !endHasAM && !endHasPM && !startIs24h) {
    endParsed.h += 12;
    endMinutes = endParsed.h * 60 + endParsed.m;
  }

  if (startMinutes >= endMinutes) {
    return null;
  }

  const pad = (n: number) => n.toString().padStart(2, '0');
  return {
    start: `${pad(startParsed.h)}:${pad(startParsed.m)}`,
    end: `${pad(endParsed.h)}:${pad(endParsed.m)}`,
  };
}

/**
 * Derives a clean, recognizable course code from a course title when no formal course code is provided.
 */
export function generateCodeFromTitle(title: string): string {
  const cleanTitle = title.trim();
  if (!cleanTitle) return 'COURSE 101';

  const lower = cleanTitle.toLowerCase();

  // Determine course level / sequence suffix
  let levelSuffix = '101';
  if (/\b(?:iii|3|c)\b/i.test(lower)) levelSuffix = '201';
  else if (/\b(?:ii|2|b)\b/i.test(lower)) levelSuffix = '102';
  else if (/\b(?:iv|4|d)\b/i.test(lower)) levelSuffix = '301';
  else if (/\b(?:advanced|adv|grad)\b/i.test(lower)) levelSuffix = '401';
  else if (/\b(?:intermediate|inter)\b/i.test(lower)) levelSuffix = '201';

  // Specific domain shortcuts
  if (/\boperating\s*systems?\b/i.test(lower) || /\bos\b/i.test(lower)) {
    return `OS ${levelSuffix === '101' ? '301' : levelSuffix}`;
  }
  if (/\bnetwork(?:ing)?\b/i.test(lower)) return `NET ${levelSuffix}`;
  if (/\bcyber(?:security)?\b/i.test(lower) || /\binformation\s*sec(?:urity)?\b/i.test(lower)) return `CYBR ${levelSuffix}`;
  if (/\bcalculus\b/i.test(lower)) return `CALC ${levelSuffix}`;
  if (/\bcomputer\s*sci(?:ence)?\b/i.test(lower)) {
    if (/\bb\b/i.test(lower)) return 'CS 102';
    if (/\ba\b/i.test(lower)) return 'CS 101';
    return `CS ${levelSuffix}`;
  }
  if (/\bdata\s*struct(?:ures)?\b/i.test(lower)) return 'CS 201';
  if (/\balgorithm(?:s)?\b/i.test(lower)) return 'CS 301';
  if (/\bsoftware\s*eng(?:ineering)?\b/i.test(lower)) return 'SE 101';
  if (/\bdatabase\b/i.test(lower)) return 'DB 101';
  if (/\bweb\s*dev(?:elopment)?\b/i.test(lower)) return 'WEB 101';
  if (/\bartificial\s*intel(?:ligence)?\b/i.test(lower) || /\bai\b/i.test(lower)) return 'AI 101';
  if (/\bmachine\s*learn(?:ing)?\b/i.test(lower) || /\bml\b/i.test(lower)) return 'ML 101';
  if (/\bphysics\b/i.test(lower)) return `PHYS ${levelSuffix}`;
  if (/\bchem(?:istry)?\b/i.test(lower)) return `CHEM ${levelSuffix}`;
  if (/\bbio(?:logy)?\b/i.test(lower)) return `BIO ${levelSuffix}`;
  if (/\bmath(?:ematics)?\b/i.test(lower)) return `MATH ${levelSuffix}`;
  if (/\bstat(?:istics)?\b/i.test(lower)) return `STAT ${levelSuffix}`;
  if (/\becon(?:omics)?\b/i.test(lower)) return `ECON ${levelSuffix}`;
  if (/\bpsyc(?:hology)?\b/i.test(lower)) return `PSYC ${levelSuffix}`;
  if (/\bsoc(?:iology)?\b/i.test(lower)) return `SOC ${levelSuffix}`;
  if (/\bhist(?:ory)?\b/i.test(lower)) return `HIST ${levelSuffix}`;
  if (/\beng(?:lish)?\b/i.test(lower) || /\blit(?:erature)?\b/i.test(lower)) return `ENG ${levelSuffix}`;
  if (/\bphil(?:osophy)?\b/i.test(lower)) return `PHIL ${levelSuffix}`;
  if (/\bfin(?:ance)?\b/i.test(lower)) return `FIN ${levelSuffix}`;
  if (/\bacct|accounting\b/i.test(lower)) return `ACCT ${levelSuffix}`;
  if (/\bmktg|marketing\b/i.test(lower)) return `MKTG ${levelSuffix}`;
  if (/\bmgmt|management\b/i.test(lower)) return `MGMT ${levelSuffix}`;

  // Filter stop words
  const stopWords = new Set([
    'intro',
    'introduction',
    'fundamentals',
    'principles',
    'to',
    'of',
    'and',
    'the',
    'in',
    'for',
    'a',
    'an',
    'basic',
    'basics',
    'foundations',
    'with',
    'on',
  ]);

  const words = cleanTitle
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const significantWords = words.filter((w) => !stopWords.has(w.toLowerCase()));
  const candidateWords = significantWords.length > 0 ? significantWords : words;

  if (candidateWords.length === 0) return 'COURSE 101';

  if (candidateWords.length === 1) {
    const w = candidateWords[0].toUpperCase();
    const prefix = w.length <= 4 ? w : w.substring(0, 4);
    return `${prefix} ${levelSuffix}`;
  }

  // Generate acronym from first letter of each significant word (up to 4 chars)
  const acronym = candidateWords.map((w) => w[0]).join('').substring(0, 4).toUpperCase();
  return `${acronym} ${levelSuffix}`;
}

/**
 * Pulls a trailing building and room number out of a title, e.g. "Calculus II Newton 204".
 * Leaves a title that is itself a subject and number, such as "English 101".
 */
function peelTrailingRoom(name: string): { name: string; room: string } | null {
  const match = name.match(/^(.*\S)\s+([A-Z][A-Za-z]{2,}(?:\s+[A-Z][A-Za-z]{2,})?\s+\d{2,4}[A-Za-z]?)$/);
  if (!match) return null;
  const title = match[1].trim();
  const room = match[2].trim();
  const roomWord = room.split(/\s+/)[0];
  if (title.length < 3) return null;
  if (/^(?:CS|MATH|PHYS|ENG|BIO|CHEM|HIST|ART|MUS|PSYC|ACCT|ITM|BUS|BUSN|STAT|ECON)$/i.test(roomWord)) return null;
  return { name: title, room };
}

/**
 * Checks if a line is a plan label, schedule title, horizontal divider, or summary line that should be ignored.
 */
export function isPlanHeaderLine(line: string): boolean {
  const trimmed = line.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
  if (!trimmed) return true;

  // Horizontal Dividers (e.g. "----------------------------------------", "========", "####")
  if (/^[-=_*~#]{3,}$/.test(trimmed)) return true;

  // Schedule headers (e.g. "MY SCHEDULE (Plan A)", "WEEKLY SCHEDULE BY DAY (Plan A)", "SCHEDULE (Plan 1)")
  if (/^(?:my\s+)?(?:weekly\s+)?schedule(?:\s+by\s+day)?(?:\s*\([^)]*\))?:?$/i.test(trimmed)) return true;
  if (/^(?:plan\s*[a-z0-9]+|alternate\s+plan\s*[a-z0-9]+|option\s*[a-z0-9]+|schedule\s*[a-z0-9]+):?$/i.test(trimmed)) return true;

  // Summary and statistics lines (e.g. "Total Courses: 5 | Total Credits: 15", "Total Credits: 12", "Enrolled: 5 courses")
  if (/^total\s+(?:courses?|classes?|credits?|units?|hours?)\b/i.test(trimmed)) return true;
  if (/^enrolled:\s*\d+/i.test(trimmed)) return true;
  if (/^no\s+courses\s+enrolled/i.test(trimmed)) return true;

  // Day headers in by-day export format (e.g. "[MONDAY]", "[TUESDAY]")
  if (/^\[?\s*(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\s*\]?:?$/i.test(trimmed)) return true;

  return false;
}

/**
 * Helper to parse time and days from a schedule segment string like "Mon, Wed 8:30 AM - 10:00 AM".
 */
function parseScheduleSegment(
  segmentStr: string,
  timeRangeRegex: RegExp
): { days: DayOfWeek[]; startTime: string; endTime: string } | null {
  const tMatch = segmentStr.match(timeRangeRegex);
  if (!tMatch) return null;

  const parsedTime = parseTimeRange(tMatch[0]);
  if (!parsedTime) return null;

  const remainder = segmentStr.replace(tMatch[0], ' ');
  const dCompound = remainder.match(DAYS_COMPOUND_REGEX);
  let days: DayOfWeek[] = [];

  if (dCompound && dCompound.length > 0) {
    days = normalizeDays(dCompound);
  } else {
    const dSingle = remainder.match(DAYS_SINGLE_TOKEN_REGEX);
    if (dSingle && dSingle.length > 0) {
      days = normalizeDays(dSingle);
    }
  }

  if (days.length === 0) {
    days = ['monday', 'wednesday', 'friday'];
  }

  return {
    days,
    startTime: parsedTime.start,
    endTime: parsedTime.end,
  };
}

/**
 * Fast-path parser for tab-delimited lines (copied from university portal tables / spreadsheets).
 */
function parseTabDelimitedLine(line: string, colorIndex: number): ParseResult | null {
  const cols = line
    .split('\t')
    .map((c) => decodeHtmlEntities(c).replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-').trim())
    .filter(Boolean);
  if (cols.length < 2) return null;

  let code = '';
  let section: string | undefined = undefined;
  let name = '';
  let instructor: string | undefined = undefined;
  let room: string | undefined = undefined;
  let credits = 3;
  let creditWarning: string | undefined;
  let scheduleCol = '';

  const unusedCols: string[] = [];

  for (const col of cols) {
    if (!code) {
      const codeSecMatch = col.match(COURSE_CODE_WITH_SECTION_REGEX);
      if (codeSecMatch && !RESERVED_PREFIXES.has(codeSecMatch[1].toUpperCase())) {
        code = `${codeSecMatch[1].toUpperCase()} ${codeSecMatch[2].toUpperCase()}`;
        section = codeSecMatch[3];
        continue;
      }
      const codeMatch = col.match(COURSE_CODE_REGEX);
      if (codeMatch && !RESERVED_PREFIXES.has(codeMatch[1].toUpperCase())) {
        code = `${codeMatch[1].toUpperCase()} ${codeMatch[2].toUpperCase()}`;
        continue;
      }
    }

    if (TIME_RANGE_REGEX.test(col)) {
      if (!section) {
        const leadingSection = col.match(/^sec(?:tion)?\.?\s*[-_:#]?\s*([0-9A-Za-z]+)\b/i);
        if (leadingSection) section = leadingSection[1];
      }
      scheduleCol = scheduleCol ? `${scheduleCol}; ${col}` : col;
      continue;
    }

    if (!section && /^sec(?:tion)?\.?\s*[-_:#]?\s*([0-9A-Za-z]+)$/i.test(col)) {
      const m = col.match(/^sec(?:tion)?\.?\s*[-_:#]?\s*([0-9A-Za-z]+)$/i);
      if (m) {
        section = m[1];
        continue;
      }
    }

    // "4 cr" / "99 credits" is a credit value. A bare 1–6 (and .0/.5) is too,
    // checked before the generic numeric section rule so "3" is not a section.
    // Leading zeros ("001", "02") stay sections. Unrealistic values are kept.
    const creditWithUnit = col.match(/^(\d+(?:\.\d+)?)\s*(?:credits?|cr\.?|units?|hrs?\.?)$/i);
    if (creditWithUnit) {
      const read = interpretCredits(creditWithUnit[0]);
      credits = read.credits;
      if (read.unrealistic) creditWarning = `Unusual credit value ${read.credits}`;
      continue;
    }
    if (/^(?:[1-6](?:\.[05])?)$/i.test(col)) {
      credits = parseFloat(col);
      continue;
    }
    if (!section && /^[0-9]{1,4}[A-Za-z]?$/.test(col) && col.length <= 4) {
      section = col;
      continue;
    }

    if (!instructor && (PROF_PREFIX_REGEX.test(col) || extractInstructorWithTitle(col))) {
      const parsedInst = extractInstructorWithTitle(col);
      instructor = parsedInst ? parsedInst.instructor : col;
      continue;
    }

    if (!room && ROOM_REGEX.test(col)) {
      room = col;
      continue;
    }

    if (normalizeDays([col]).length > 0 && !/\d/.test(col)) {
      scheduleCol = scheduleCol ? `${col} ${scheduleCol}` : col;
      continue;
    }

    unusedCols.push(col);
  }

  if (!name && unusedCols.length > 0) {
    name = unusedCols.reduce((longest, curr) => (curr.length > longest.length ? curr : longest), '');
  }

  if (code || scheduleCol || name) {
    const finalCode = code || (scheduleCol ? generateCodeFromTitle(name || 'Course') : '');
    const finalName = name || '';
    const courseId = prefixedId('c');
    const warnings: string[] = [];

    const parsedSessionsList: { days: DayOfWeek[]; startTime: string; endTime: string }[] = [];
    if (scheduleCol) {
      const sessionSegments = scheduleCol.split(';').map((s) => s.trim()).filter(Boolean);
      for (const seg of sessionSegments) {
        const parsedSeg = parseScheduleSegment(seg, TIME_RANGE_REGEX);
        if (parsedSeg) parsedSessionsList.push(parsedSeg);
      }
    }

    if (parsedSessionsList.length === 0) {
      warnings.push('No schedule detected, defaulted to Mon, Wed, Fri 09:00-10:15 AM');
      parsedSessionsList.push({
        days: ['monday', 'wednesday', 'friday'],
        startTime: '09:00',
        endTime: '10:15',
      });
    }

    const sessions: ClassSession[] = parsedSessionsList.flatMap((seg, segIdx) =>
      seg.days.map((day, dIdx) => ({
        id: `s_${courseId}_${segIdx}_${dIdx}`,
        day,
        startTime: seg.startTime,
        endTime: seg.endTime,
        room,
      }))
    );

    const course: Course = {
      id: courseId,
      code: finalCode,
      name: finalName,
      section,
      instructor,
      credits,
      color: COURSE_COLORS[Math.abs(colorIndex) % COURSE_COLORS.length],
      sessions,
    };

    if (creditWarning) warnings.push(creditWarning);

    return {
      success: true,
      rawText: line,
      course,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  return null;
}

/**
 * Universal Course Line Parser
 * Handles:
 * - Compact export format: "ITM 380-001: Cloud Computing | Mon, Wed 8:30 AM - 10:00 AM"
 * - Tabbed format: "Operating Systems\tSec001 (12:00–1:30 MW)"
 * - Single-line format: "Intro to cyber (1:45-3:15 MW)"
 * - Standard syllabus lines: "CS 101-001 Intro to CS MWF 09:00-10:00 Rm 204"
 * - Multi-session lines separated by semicolons or commas
 */
export function parseCourseLine(line: string, colorIndex: number = 0): ParseResult {
  try {
    if (typeof line !== 'string') {
      return { success: false, rawText: String(line || ''), error: 'Empty line' };
    }
    // Defensively cap input line length to prevent ReDoS / long-line DoS
    const cappedLine = line.length > 2000 ? line.slice(0, 2000) : line;
    let raw = cappedLine.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim();
    if (!raw) {
      return { success: false, rawText: cappedLine, error: 'Empty line' };
    }

    if (isPlanHeaderLine(raw)) {
      return { success: false, rawText: cappedLine, error: 'Header or summary line ignored' };
    }

    // Decode HTML entities (e.g. &amp;, &ndash;, &nbsp;)
    raw = decodeHtmlEntities(raw);

    // Fast-path for tab-delimited portal tables
    if (raw.includes('\t')) {
      const tabParsed = parseTabDelimitedLine(raw, colorIndex);
      if (tabParsed) return tabParsed;
    }

    // Strip leading list numbering or bullet markers: "1.", "1)", "[1]", "•", "-", "*", "–"
    raw = raw.replace(/^[\s•*+\-–—#\d.)\]\[>]+(?=[A-Za-z])/i, '').trim();

    // Strip markdown formatting tags like **Optional**, [Elective], etc.
    raw = raw.replace(/\*\*[^*]+\*\*/g, ' ');

    // Check for Online or Asynchronous courses
    const isOnlineOrAsync = /\b(?:online|async(?:hronous)?|distance(?:\s*ed)?|virtual|tba)\b/i.test(raw);

    // Normalize unicode dashes throughout the entire line
    let lineWorking = raw.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-');

    const warnings: string[] = [];
    let section: string | undefined = undefined;
    let code = '';
    let name = '';
    let room: string | undefined = isOnlineOrAsync ? 'Online / Flexible' : undefined;
    let instructor: string | undefined = undefined;
    let credits = 3;

    const parsedSessionsList: { days: DayOfWeek[]; startTime: string; endTime: string }[] = [];

    // -------------------------------------------------------------
    // STEP 0: Extract Room in square brackets [Room 204] or [Rm 101]
    // -------------------------------------------------------------
    const bracketRoomMatch = lineWorking.match(BRACKET_ROOM_REGEX);
    if (bracketRoomMatch) {
      room = bracketRoomMatch[1].trim();
      lineWorking = lineWorking.replace(bracketRoomMatch[0], ' ');
    }

    // -------------------------------------------------------------
    // STEP 1: Handle Pipe-Separated Compact Format
    // e.g. "ITM 380-001: Cloud Computing | Mon, Wed 8:30 AM - 10:00 AM"
    // e.g. "CYBR 351-001: Intro to Cybersecurity | Mon, Wed 1:45 PM - 3:15 PM"
    // -------------------------------------------------------------
    if (lineWorking.includes('|')) {
      const pipeParts = lineWorking.split('|');
      const leftPart = pipeParts[0].trim();
      const rightPart = pipeParts.slice(1).join('|').trim();

      // Check if right part contains schedule times
      if (TIME_RANGE_REGEX.test(rightPart)) {
        // Multi-session semicolon support: "Mon, Wed 8:30-10:00; Fri 9:00-10:00"
        const sessionSegments = rightPart.split(';').map((s) => s.trim()).filter(Boolean);
        for (const seg of sessionSegments) {
          const parsedSeg = parseScheduleSegment(seg, TIME_RANGE_REGEX);
          if (parsedSeg) {
            parsedSessionsList.push(parsedSeg);
          }
        }

        // Parse course code, section, title from leftPart
        let leftWorking = leftPart;

        // Code with hyphenated section: "ITM 380-001" or "COSC 340-002"
        const codeSecMatch = leftWorking.match(COURSE_CODE_WITH_SECTION_REGEX);
        if (codeSecMatch && !RESERVED_PREFIXES.has(codeSecMatch[1].toUpperCase())) {
          code = `${codeSecMatch[1].toUpperCase()} ${codeSecMatch[2].toUpperCase()}`;
          section = codeSecMatch[3];
          leftWorking = leftWorking.replace(codeSecMatch[0], ' ');
        } else {
          // Standard course code: "CS 101"
          const codeMatch = leftWorking.match(COURSE_CODE_REGEX);
          if (codeMatch && !RESERVED_PREFIXES.has(codeMatch[1].toUpperCase())) {
            code = `${codeMatch[1].toUpperCase()} ${codeMatch[2].toUpperCase()}`;
            leftWorking = leftWorking.replace(codeMatch[0], ' ');
          }
        }

        // Section keyword: "Sec 001", "Section 1"
        if (!section) {
          const secMatch = leftWorking.match(EXPLICIT_SECTION_REGEX);
          if (secMatch) {
            section = secMatch[1];
            leftWorking = leftWorking.replace(secMatch[0], ' ');
          }
        }

        // Title from remainder of leftWorking. Parentheses come off first so
        // "CS 101 (Section 001) - Title" does not keep the separating dash.
        const cleanTitle = leftWorking
          .replace(/[()[\]{}]+/g, ' ')
          .replace(/\s+/g, ' ')
          .replace(/^[:;,\-–—\s]+|[:;,\-–—\s]+$/g, '')
          .trim();

        if (cleanTitle) {
          name = cleanTitle;
        }

        // Set lineWorking to empty since everything was extracted
        lineWorking = '';
      }
    }

    // -------------------------------------------------------------
    // STEP 2: Process parenthesized / bracketed segments: ( ... )
    // Checks if the bracket contains a schedule (e.g. "(12:00–1:30 MW)", "(1:45-3:15 TF)"),
    // a course code (e.g. "(CS 101)"), or a title.
    // -------------------------------------------------------------
    if (parsedSessionsList.length === 0 && lineWorking) {
      const parenMatches = Array.from(lineWorking.matchAll(/\(([^)]+)\)/g));
      for (const match of parenMatches) {
        const inside = match[1].trim();

        // Check if bracket contains time range
        const tMatch = inside.match(TIME_RANGE_REGEX);
        // Check if bracket contains days
        const dCompound = inside.match(DAYS_COMPOUND_REGEX);
        const dSingle = inside.match(DAYS_SINGLE_TOKEN_REGEX);
        const dTokens = dCompound || dSingle;

        if (tMatch || dTokens) {
          // This parenthesized block is a schedule!
          const parsedSeg = parseScheduleSegment(inside, TIME_RANGE_REGEX);
          if (parsedSeg) {
            parsedSessionsList.push(parsedSeg);
          }

          // Check if room is inside schedule parentheses e.g. "(12:00-1:30 MW, Rm 301)"
          const rMatch = inside.match(ROOM_REGEX);
          if (rMatch && !room) {
            room = rMatch[0].trim();
          }

          // Remove the schedule parenthesis from lineWorking
          lineWorking = lineWorking.replace(match[0], ' ');
        } else {
          // Check if parenthesis contains a course code e.g. "Operating Systems (CS 301)"
          const codeMatch = inside.match(COURSE_CODE_REGEX);
          if (codeMatch && !RESERVED_PREFIXES.has(codeMatch[1].toUpperCase())) {
            code = `${codeMatch[1].toUpperCase()} ${codeMatch[2].toUpperCase()}`;
            lineWorking = lineWorking.replace(match[0], ' ');
          }
        }
      }
    }

    // -------------------------------------------------------------
    // STEP 3: Extract Section (Sec001, Sec 001, Section 02, -001)
    // -------------------------------------------------------------
    if (!section && lineWorking) {
      const explicitSectionMatch = lineWorking.match(EXPLICIT_SECTION_REGEX);
      if (explicitSectionMatch && !INVALID_SECTION_TOKENS.has(explicitSectionMatch[1].toUpperCase())) {
        section = explicitSectionMatch[1];
        lineWorking = lineWorking.replace(explicitSectionMatch[0], ' ');
      } else {
        const lectureSectionMatch = lineWorking.match(LECTURE_SECTION_REGEX);
        if (lectureSectionMatch) {
          const candidateSection = lectureSectionMatch[1];
          // Do not treat a day code (e.g. "Lab T" where T is Tuesday) or preposition (e.g. "Laboratory in") as section!
          const isDayToken = normalizeDays([candidateSection]).length > 0;
          const isInvalidToken = INVALID_SECTION_TOKENS.has(candidateSection.toUpperCase());
          if (!isDayToken && !isInvalidToken) {
            section = candidateSection;
            lineWorking = lineWorking.replace(lectureSectionMatch[0], ' ');
          }
        }
      }
    }

    // -------------------------------------------------------------
    // STEP 4: Extract Time Range & Days from remaining text if not yet detected
    // -------------------------------------------------------------
    if (parsedSessionsList.length === 0 && lineWorking) {
      const allTimeMatches = Array.from(lineWorking.matchAll(TIME_RANGE_GLOBAL_REGEX));
      if (allTimeMatches.length > 1) {
        // Multi-session line: "MW 09:00-10:00, F 10:00-11:00"
        for (let i = 0; i < allTimeMatches.length; i++) {
          const match = allTimeMatches[i];
          const timeText = match[0];
          const matchIdx = match.index ?? 0;
          const prevEnd = i === 0 ? 0 : (allTimeMatches[i - 1].index ?? 0) + allTimeMatches[i - 1][0].length;
          const segmentPrefix = lineWorking.slice(prevEnd, matchIdx);
          const segDaysMatch = segmentPrefix.match(DAYS_COMPOUND_REGEX) || segmentPrefix.match(DAYS_SINGLE_TOKEN_REGEX);
          const segDays: DayOfWeek[] = segDaysMatch ? normalizeDays(segDaysMatch) : ['monday', 'wednesday', 'friday'];
          const parsedTime = parseTimeRange(timeText);
          if (parsedTime) {
            parsedSessionsList.push({
              days: segDays,
              startTime: parsedTime.start,
              endTime: parsedTime.end,
            });
          }
        }
        // Strip day letters that sit against a time before deleting the times.
        // Doing it afterwards leaves "F" from "F 10:00-11:00" in the title.
        lineWorking = lineWorking
          .replace(/\b([MTWRFSU])\s*(?=\d{1,2}[:.]\d{2}|\d{3,4}\b)/gi, ' ')
          .replace(/(?<=(?:am|pm|\d{2}))\s*([MTWRFSU])\b/gi, ' ')
          .replace(TIME_RANGE_GLOBAL_REGEX, ' ')
          .replace(DAYS_COMPOUND_REGEX, ' ')
          .replace(DAYS_MULTI_TOKEN_REGEX, ' ');
      } else {
        const parsedSeg = parseScheduleSegment(lineWorking, TIME_RANGE_REGEX);
        if (parsedSeg) {
          parsedSessionsList.push(parsedSeg);
        } else {
          // If line has days but no time range specified (e.g. "CS 101 Computer science MF")
          const dCompound = lineWorking.match(DAYS_COMPOUND_REGEX);
          const dMulti = lineWorking.match(DAYS_MULTI_TOKEN_REGEX);
          const dTokens = dCompound || dMulti;
          if (dTokens && dTokens.length > 0) {
            const detectedDays = normalizeDays(dTokens);
            if (detectedDays.length > 0) {
              parsedSessionsList.push({
                days: detectedDays,
                startTime: '09:00',
                endTime: '10:15',
              });
              warnings.push(`No class times detected, defaulted to 09:00-10:15 AM`);
            }
          }
        }

        // Remove time range & day tokens from lineWorking
        lineWorking = lineWorking
          .replace(/\b([MTWRFSU])\s*(?=\d{1,2}[:.]\d{2}|\d{3,4}\b)/gi, ' ')
          .replace(/(?<=(?:am|pm|\d{2}))\s*([MTWRFSU])\b/gi, ' ')
          .replace(DAYS_COMPOUND_REGEX, ' ')
          .replace(DAYS_MULTI_TOKEN_REGEX, ' ');

        const tMatch = lineWorking.match(TIME_RANGE_REGEX);
        if (tMatch) {
          lineWorking = lineWorking.replace(tMatch[0], ' ');
        }
      }
    }

    // -------------------------------------------------------------
    // STEP 5: Extract Credits, Room, Instructor
    // -------------------------------------------------------------
    if (lineWorking) {
      // Single/Double-letter cohort codes in parentheses like (A), (B), (DD), (L)
      lineWorking = lineWorking.replace(/\(\s*[A-Z]{1,3}\s*\)/g, ' ');

      // Extract Credits if present (e.g. 3 credits, 4.0 cr, 99 credits).
      // The number in the text is kept; unusual values are flagged, not rewritten.
      const creditsMatch = lineWorking.match(CREDITS_REGEX);
      if (creditsMatch) {
        const read = interpretCredits(creditsMatch[0]);
        if (read.detected) {
          credits = read.credits;
          if (read.unrealistic) warnings.push(`Unusual credit value ${read.credits}`);
        }
        lineWorking = lineWorking.replace(creditsMatch[0], ' ');
      }

      // Extract Room if present (e.g. "Room 302", "Rm 101", "Hall 101", "Gates G01")
      if (!room) {
        const roomMatch = lineWorking.match(ROOM_REGEX);
        if (roomMatch) {
          room = roomMatch[0].trim();
          lineWorking = lineWorking.replace(roomMatch[0], ' ');
        }
      }

      // Extract Instructor
      const profResult = extractInstructorWithTitle(lineWorking);
      if (profResult) {
        instructor = profResult.instructor;
        lineWorking = lineWorking.replace(profResult.rawMatch, ' ');
      } else {
        const trailingNameMatch = lineWorking.match(TRAILING_NAME_REGEX);
        if (trailingNameMatch) {
          instructor = trailingNameMatch[1].trim();
          lineWorking = lineWorking.replace(trailingNameMatch[0], ' ');
        }
      }
    }

    // -------------------------------------------------------------
    // STEP 6: Extract Course Code (with optional hyphenated section)
    // -------------------------------------------------------------
    if (!code && lineWorking) {
      // Pattern 1: Code followed by parenthesized title e.g. "ITM 380 (Cloud Computing)"
      const codeWithParenTitleMatch = lineWorking.match(CODE_WITH_PAREN_TITLE_REGEX);
      if (codeWithParenTitleMatch && !RESERVED_PREFIXES.has(codeWithParenTitleMatch[1].toUpperCase())) {
        code = `${codeWithParenTitleMatch[1].toUpperCase()} ${codeWithParenTitleMatch[2].toUpperCase()}`;
        name = codeWithParenTitleMatch[3].trim();
        lineWorking = lineWorking.replace(codeWithParenTitleMatch[0], ' ');
      } else {
        // Pattern 2: Course Code with Hyphenated Section e.g. "CS 101-001", "CS101-001", "COSC 340-02"
        const codeWithSectionMatch = lineWorking.match(COURSE_CODE_WITH_SECTION_REGEX);
        if (codeWithSectionMatch && !RESERVED_PREFIXES.has(codeWithSectionMatch[1].toUpperCase())) {
          code = `${codeWithSectionMatch[1].toUpperCase()} ${codeWithSectionMatch[2].toUpperCase()}`;
          if (!section) section = codeWithSectionMatch[3];
          lineWorking = lineWorking.replace(codeWithSectionMatch[0], ' ');
        } else {
          // Pattern 3: Standard Course Code e.g. "CS 101", "CS101", "ITM 380"
          const codeMatch = lineWorking.match(COURSE_CODE_REGEX);
          if (codeMatch && !RESERVED_PREFIXES.has(codeMatch[1].toUpperCase())) {
            code = `${codeMatch[1].toUpperCase()} ${codeMatch[2].toUpperCase()}`;
            lineWorking = lineWorking.replace(codeMatch[0], ' ');
          }
        }
      }
    }

    // If section still not found, check for trailing standalone section number e.g. "- 001" or "- 02"
    if (!section && lineWorking) {
      const hyphenSectionMatch = lineWorking.match(/(?:^|\s)[-_]\s*([0-9A-Za-z]{1,4})\b/i);
      if (hyphenSectionMatch) {
        section = hyphenSectionMatch[1];
        lineWorking = lineWorking.replace(hyphenSectionMatch[0], ' ');
      }
    }

    // -------------------------------------------------------------
    // STEP 7: Course Title Extraction & Code Derivation
    // -------------------------------------------------------------
    if (!name && lineWorking) {
      const parenTitleMatch = lineWorking.match(/\(\s*([^)]+)\s*\)/);
      if (parenTitleMatch) {
        const potentialName = parenTitleMatch[1].trim();
        if (potentialName) {
          name = potentialName;
          lineWorking = lineWorking.replace(parenTitleMatch[0], ' ');
        }
      }
    }

    if (!name && lineWorking) {
      let cleanedRemaining = lineWorking
        .replace(/[()[\]{}]+/g, ' ')
        .replace(/[|,\\/\-_–—\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      cleanedRemaining = cleanedRemaining.replace(/^[:;,\-–—\s&]+|[:;,\-–—\s&]+$/g, '').trim();

      if (cleanedRemaining.length > 0) {
        name = cleanedRemaining;
      }
    }

    if (!code) {
      // generateCodeFromTitle needs some input when the line has neither a code nor a title.
      code = generateCodeFromTitle(name || 'Course');
    }

    if (isOnlineOrAsync && name) {
      const stripped = name
        .replace(/\b(?:online|async(?:hronous)?|distance(?:\s*ed)?|virtual|tba)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (stripped) name = stripped;
    }

    if (name && (!room || room === 'Online / Flexible')) {
      const peeled = peelTrailingRoom(name);
      if (peeled) {
        name = peeled.name;
        room = peeled.room;
      }
    }

    // Default sessions if none detected. Online classes stay off the grid
    // instead of occupying a fake Monday/Wednesday/Friday meeting.
    if (parsedSessionsList.length === 0 && !isOnlineOrAsync) {
      parsedSessionsList.push({
        days: ['monday', 'wednesday', 'friday'],
        startTime: '09:00',
        endTime: '10:15',
      });
      warnings.push('No schedule detected, defaulted to Mon, Wed, Fri 09:00-10:15 AM');
    } else if (parsedSessionsList.length === 0) {
      warnings.push('Online / Asynchronous course (no calendar meetings assigned)');
    }

    // Format final Course object
    const color = COURSE_COLORS[Math.abs(colorIndex) % COURSE_COLORS.length];
    const courseId = prefixedId('c');

    const sessions: ClassSession[] = parsedSessionsList.flatMap((seg, segIdx) =>
      seg.days.map((day, dIdx) => ({
        id: `s_${courseId}_${segIdx}_${dIdx}`,
        day,
        startTime: seg.startTime,
        endTime: seg.endTime,
        room,
      }))
    );

    const course: Course = {
      id: courseId,
      code,
      name,
      section,
      instructor,
      credits,
      color,
      sessions,
    };

    return {
      success: true,
      rawText: line,
      course,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  } catch (err) {
    return {
      success: false,
      rawText: line,
      error: err instanceof Error ? err.message : 'Unexpected parsing error',
    };
  }
}

/**
 * Parses multiple lines of course text (bulk input).
 * Handles compact exports, standard multi-line exports, by-day schedules, and direct spreadsheet pastes.
 */
export function parseBulkCourses(text: string, existingCourseCount: number = 0): ParseResult[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  const cappedText = text.length > 200000 ? text.slice(0, 200000) : text;

  // Check if text is a multi-line "Standard" export format (blocks starting with "Course:")
  if (/^\s*Course:\s*/im.test(cappedText)) {
    const rawBlocks = cappedText.split(/\n\s*\n/);
    const results: ParseResult[] = [];

    for (const block of rawBlocks) {
      const trimmedBlock = block.trim();
      if (!trimmedBlock || isPlanHeaderLine(trimmedBlock)) continue;

      const lines = trimmedBlock.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let courseLine = '';
      let timeLine = '';
      let instructorLine = '';
      let roomLine = '';
      let creditsLine = '';

      for (const l of lines) {
        if (/^Course:\s*/i.test(l)) courseLine = l.replace(/^Course:\s*/i, '').trim();
        else if (/^Time:\s*/i.test(l)) timeLine = l.replace(/^Time:\s*/i, '').trim();
        else if (/^Instructor:\s*/i.test(l)) instructorLine = l.replace(/^Instructor:\s*/i, '').trim();
        else if (/^Room:\s*/i.test(l)) roomLine = l.replace(/^Room:\s*/i, '').trim();
        else if (/^Credits:\s*/i.test(l)) creditsLine = l.replace(/^Credits:\s*/i, '').trim();
      }

      if (courseLine || timeLine) {
        const combined = `${courseLine}${timeLine ? ` | ${timeLine}` : ''}`;
        const parsed = parseCourseLine(combined, existingCourseCount + results.length);
        if (parsed.success && parsed.course) {
          if (instructorLine) parsed.course.instructor = instructorLine;
          if (roomLine) {
            parsed.course.sessions = parsed.course.sessions.map((session) => ({
              ...session,
              room: roomLine,
            }));
          }
          if (creditsLine) {
            const read = interpretCredits(creditsLine);
            if (read.detected) {
              parsed.course.credits = read.credits;
              if (read.unrealistic) {
                parsed.warnings = [...(parsed.warnings || []), `Unusual credit value ${read.credits}`];
              }
            }
          }
          results.push({
            ...parsed,
            rawText: trimmedBlock,
          });
        } else if (!parsed.success) {
          results.push({ ...parsed, rawText: trimmedBlock });
        }
      }
    }

    if (results.length > 0) return results;
  }

  // Standard line-by-line parsing
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[`'"]+|[`'"]+$/g, '').trim())
    .filter(Boolean)
    .filter((l) => !isPlanHeaderLine(l))
    .slice(0, 5000);

  return lines.map((line, index) => parseCourseLine(line, existingCourseCount + index));
}
