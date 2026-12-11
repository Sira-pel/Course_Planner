import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeTabularRows, extractTimeRange, parseExcelRowsToCourses } from './excelImport';
import { parseCourseLine, parseSingleTimeToken, parseTimeRange } from './textParser';

const clock = (parsed: { h: number; m: number } | null) =>
  parsed ? `${String(parsed.h).padStart(2, '0')}:${String(parsed.m).padStart(2, '0')}` : null;

const range = (parsed: { start: string; end: string } | null) => (parsed ? `${parsed.start}-${parsed.end}` : null);

describe('time tokens', () => {
  it('reads a zero-padded 07 hour as a morning time', () => {
    assert.equal(clock(parseSingleTimeToken('07:30')), '07:30');
    assert.equal(clock(parseSingleTimeToken('07.30')), '07:30');
    assert.equal(clock(parseSingleTimeToken('0730')), '07:30');
    assert.equal(clock(parseSingleTimeToken('07')), '07:00');
  });

  it('keeps the afternoon guess for unpadded hours from 1 to 7', () => {
    assert.equal(clock(parseSingleTimeToken('7:30')), '19:30');
    assert.equal(clock(parseSingleTimeToken('1:30')), '13:30');
    assert.equal(clock(parseSingleTimeToken('2')), '14:00');
  });

  it('keeps the afternoon guess for padded hours 01 to 06, where no class runs at night', () => {
    assert.equal(clock(parseSingleTimeToken('01:30')), '13:30');
    assert.equal(clock(parseSingleTimeToken('0145')), '13:45');
  });

  it('leaves 24-hour, morning and explicit AM/PM tokens alone', () => {
    assert.equal(clock(parseSingleTimeToken('13:00')), '13:00');
    assert.equal(clock(parseSingleTimeToken('1330')), '13:30');
    assert.equal(clock(parseSingleTimeToken('08:00')), '08:00');
    assert.equal(clock(parseSingleTimeToken('9:00')), '09:00');
    assert.equal(clock(parseSingleTimeToken('07:30 PM')), '19:30');
    assert.equal(clock(parseSingleTimeToken('0730pm')), '19:30');
    assert.equal(clock(parseSingleTimeToken('7:30 AM')), '07:30');
    assert.equal(clock(parseSingleTimeToken('12:00 AM')), '00:00');
    assert.equal(clock(parseSingleTimeToken('12:00')), '12:00');
  });
});

describe('time ranges', () => {
  it('reads zero-padded and 4-digit morning ranges as morning', () => {
    assert.equal(range(parseTimeRange('07:30-08:45')), '07:30-08:45');
    assert.equal(range(parseTimeRange('07:00 – 08:15')), '07:00-08:15');
    assert.equal(range(parseTimeRange('0730-0845')), '07:30-08:45');
    assert.equal(range(parseTimeRange('07:30-8:45')), '07:30-08:45');
  });

  it('keeps existing guesses for ranges without a leading zero', () => {
    assert.equal(range(parseTimeRange('1:30-2:45')), '13:30-14:45');
    assert.equal(range(parseTimeRange('7:00-8:30')), '19:00-20:30');
    assert.equal(range(parseTimeRange('8:30-10:00')), '08:30-10:00');
    assert.equal(range(parseTimeRange('12:00-1:30')), '12:00-13:30');
    assert.equal(range(parseTimeRange('10:15-12:45')), '10:15-12:45');
    assert.equal(range(parseTimeRange('01:45-03:15')), '13:45-15:15');
  });

  it('keeps 24-hour and explicit AM/PM ranges as written', () => {
    assert.equal(range(parseTimeRange('13:00-14:15')), '13:00-14:15');
    assert.equal(range(parseTimeRange('1330-1445')), '13:30-14:45');
    assert.equal(range(parseTimeRange('7:30 AM - 8:45 AM')), '07:30-08:45');
    assert.equal(range(parseTimeRange('07:30 PM - 08:45 PM')), '19:30-20:45');
    assert.equal(range(parseTimeRange('07:30 - 08:45 PM')), '19:30-20:45');
    assert.equal(range(parseTimeRange('01:45 PM - 03:15 PM')), '13:45-15:15');
  });
});

describe('text import of morning times', () => {
  it('imports a pasted 07:30-08:45 class in the morning', () => {
    const result = parseCourseLine('CS 101 MW 07:30-08:45');
    assert.ok(result.success && result.course, result.error);
    assert.deepEqual(
      [...new Set(result.course.sessions.map((s) => `${s.startTime}-${s.endTime}`))],
      ['07:30-08:45'],
    );
  });

  it('imports a pasted 0730-0845 class in the morning', () => {
    const result = parseCourseLine('CS 101 TR 0730-0845');
    assert.ok(result.success && result.course, result.error);
    assert.deepEqual(
      [...new Set(result.course.sessions.map((s) => `${s.startTime}-${s.endTime}`))],
      ['07:30-08:45'],
    );
  });
});

describe('Excel import of morning times', () => {
  it('reads a Time cell of 07:30-08:45 as morning', () => {
    assert.equal(range(extractTimeRange('07:30-08:45')), '07:30-08:45');
    assert.equal(range(extractTimeRange('MW 07:30 - 08:45')), '07:30-08:45');
    assert.equal(range(extractTimeRange('1:30-2:45')), '13:30-14:45');
  });

  it('reads separate Start and End cells of 07:30 and 08:45 as morning', () => {
    const analyzed = analyzeTabularRows([
      ['Course', 'Title', 'Days', 'Start', 'End', 'Room'],
      ['CS 101', 'Intro to CS', 'MW', '07:30', '08:45', 'B101'],
      ['MATH 210', 'Linear Algebra', 'TR', '1:30', '2:45', 'E1'],
    ]);
    const parsed = parseExcelRowsToCourses(analyzed.rawRows, analyzed.dataStartRow, analyzed.detectedMapping);
    const times = (code: string) => {
      const course = parsed.courses.find((item) => item.code === code);
      assert.ok(course, `missing ${code}`);
      return [...new Set(course.sessions.map((s) => `${s.startTime}-${s.endTime}`))];
    };
    assert.deepEqual(times('CS 101'), ['07:30-08:45']);
    assert.deepEqual(times('MATH 210'), ['13:30-14:45']);
  });
});

describe('ranges that mix padded and unpadded hours', () => {
  it('reads 7:30 - 08:45 as morning when one end has a leading zero', () => {
    assert.equal(range(parseTimeRange('7:30 - 08:45')), '07:30-08:45');
    assert.equal(range(parseTimeRange('7:30-0845')), '07:30-08:45');
    assert.equal(range(parseTimeRange('730-0845')), '07:30-08:45');
    assert.equal(range(parseTimeRange('7:30 - 09:15')), '07:30-09:15');
    assert.equal(range(parseTimeRange('07:30 - 8:45')), '07:30-08:45');
    assert.equal(range(extractTimeRange('MW 7:30 - 08:45')), '07:30-08:45');
  });

  it('keeps the afternoon guess when neither end has a leading zero or AM/PM decides it', () => {
    assert.equal(range(parseTimeRange('7:30-8:45')), '19:30-20:45');
    assert.equal(range(parseTimeRange('1:30-2:45')), '13:30-14:45');
    assert.equal(range(parseTimeRange('7:30 PM - 08:45 PM')), '19:30-20:45');
    assert.equal(range(parseTimeRange('7:30 AM - 08:45')), '07:30-08:45');
  });

  it('leaves padded 01 to 06 hours on their own rule', () => {
    assert.equal(range(parseTimeRange('06:30 - 08:00')), '18:30-20:00');
    assert.equal(clock(parseSingleTimeToken('06:30')), '18:30');
  });

  it('reads separate Start 7:30 and End 08:45 cells as morning', () => {
    const analyzed = analyzeTabularRows([
      ['Course', 'Title', 'Days', 'Start', 'End', 'Room'],
      ['CS 101', 'Intro to CS', 'MW', '7:30', '08:45', 'B101'],
      ['MATH 210', 'Linear Algebra', 'TR', '1:30', '2:45', 'E1'],
    ]);
    const parsed = parseExcelRowsToCourses(analyzed.rawRows, analyzed.dataStartRow, analyzed.detectedMapping);
    const times = (code: string) => {
      const course = parsed.courses.find((item) => item.code === code);
      assert.ok(course, `missing ${code}`);
      return [...new Set(course.sessions.map((s) => `${s.startTime}-${s.endTime}`))];
    };
    assert.deepEqual(times('CS 101'), ['07:30-08:45']);
    assert.deepEqual(times('MATH 210'), ['13:30-14:45']);
  });
});
