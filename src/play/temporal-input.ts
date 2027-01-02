const monthPattern = /^(\d{4,})-(\d{2})$/;
const datePattern = /^(\d{4,}-\d{2})-(\d{2})$/;
const timePattern = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const weekPattern = /^(\d{4,})-W(\d{2})$/;
const dayMilliseconds = 86_400_000n;

function month(value: string) {
  const [, yearText, monthText] = monthPattern.exec(value) ?? [];
  if (!yearText) return;
  const index = Number(monthText) - 1;
  const year = BigInt(yearText);
  if (year > 0n && index >= 0 && index < 12) return { year, index };
  return undefined;
}

function leapYear(year: bigint): boolean {
  return year % 4n === 0n && (year % 100n !== 0n || year % 400n === 0n);
}

/** Days before January 1 of a year in the proleptic Gregorian calendar. */
function yearStart(year: bigint): bigint {
  const elapsed = year - 1n;
  return 365n * elapsed + elapsed / 4n - elapsed / 100n + elapsed / 400n;
}

const epoch = yearStart(1970n);
const monthOffsets = [
  0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365,
];

function date(value: string): bigint | undefined {
  const match = datePattern.exec(value);
  if (!match) return;
  const parsed = month(match[1]!);
  if (!parsed) return;
  const { year, index } = parsed;
  const day = Number(match[2]);
  const leap = leapYear(year);
  const offset = monthOffsets[index]!;
  const days = monthOffsets[index + 1]! - offset + Number(leap && index === 1);
  if (day < 1 || day > days) return;
  const daysSinceEpoch =
    yearStart(year) -
    epoch +
    BigInt(offset + day - 1 + Number(leap && index > 1));
  if (daysSinceEpoch <= lastDate) return daysSinceEpoch;
  return undefined;
}

function time(value: string): bigint | undefined {
  const [, hourText, minuteText, secondText = '0', fractionText = ''] =
    timePattern.exec(value) ?? [];
  if (hourText === undefined) return;
  const hours = Number(hourText);
  const minutes = Number(minuteText);
  const seconds = Number(secondText);
  if (hours >= 24 || minutes >= 60 || seconds >= 60) return;
  const fraction = Number(fractionText.padEnd(3, '0'));
  return BigInt(((hours * 60 + minutes) * 60 + seconds) * 1000 + fraction);
}

/** The Monday of ISO week 1, which always contains January 4. */
function firstWeek(year: bigint): bigint {
  const fourth = yearStart(year) + 3n;
  return fourth - (fourth % 7n);
}

const epochWeek = firstWeek(1970n);
const firstDate = -epoch;
const lastDate = 100_000_000n;
const lastDateTime = lastDate * dayMilliseconds;
const lastYear = 275760n;
const lastMonth = (lastYear - 1970n) * 12n + 8n;
const lastWeek = (epoch + lastDate - epochWeek) / 7n;
// The numeric stepping origin is January 1, three days into ISO week 1.
export const emptyWeekValue = Number(epoch - epochWeek) / 7;

const temporalTypes = new Map([
  ['date', { parse: date, step: 1, scale: 1, min: firstDate, max: lastDate }],
  [
    'month',
    {
      parse(value: string) {
        const parsed = month(value);
        if (!parsed) return;
        const offset = (parsed.year - 1970n) * 12n + BigInt(parsed.index);
        if (offset <= lastMonth) return offset;
        return undefined;
      },
      step: 1,
      scale: 1,
      min: (1n - 1970n) * 12n,
      max: lastMonth,
    },
  ],
  [
    'week',
    {
      parse(value: string) {
        const match = weekPattern.exec(value);
        if (!match) return;
        const year = BigInt(match[1]!);
        const week = BigInt(match[2]!);
        if (year === 0n || week === 0n) return;
        const monday = firstWeek(year) + (week - 1n) * 7n;
        const offset = (monday - epochWeek) / 7n;
        if (offset <= lastWeek && monday < firstWeek(year + 1n)) return offset;
        return undefined;
      },
      step: 1,
      scale: 1,
      min: -epochWeek / 7n,
      max: lastWeek,
    },
  ],
  [
    'time',
    { parse: time, step: 60, scale: 1000, min: 0n, max: dayMilliseconds - 1n },
  ],
  [
    'datetime-local',
    {
      parse(value: string) {
        const [day, clock, extra] = value.split(/[T ]/);
        if (!clock || extra !== undefined) return;
        const days = date(day!);
        const milliseconds = time(clock);
        if (days === undefined || milliseconds === undefined) return;
        const timestamp = days * dayMilliseconds + milliseconds;
        if (timestamp <= lastDateTime) return timestamp;
        return undefined;
      },
      step: 60,
      scale: 1000,
      min: firstDate * dayMilliseconds,
      max: lastDateTime,
    },
  ],
]);

export function temporalInput(type: string) {
  return temporalTypes.get(type);
}

export function temporalTimestamp(type: string, value: string): number {
  if (type === 'date' || type === 'month') {
    const days = date(type === 'month' ? `${value}-01` : value);
    return days === undefined ? NaN : Number(days * dayMilliseconds);
  }
  const parsed = temporalTypes.get(type)!.parse(value);
  if (parsed === undefined) return NaN;
  if (type === 'week')
    return Number((epochWeek + parsed * 7n - epoch) * dayMilliseconds);
  return Number(parsed);
}

export function formatInputTime(milliseconds: number): string {
  const withinDay = BigInt(milliseconds) % dayMilliseconds;
  return formatTemporalStep(
    'time',
    (withinDay + dayMilliseconds) % dayMilliseconds,
    0,
    0n,
  )!;
}

export function formatTemporalStep(
  type: string,
  value: bigint,
  step: number,
  base: bigint,
): string | undefined {
  if (type === 'month') {
    const months = 1970n * 12n + value;
    const year = months / 12n;
    if (year < 1n) return;
    const month = (months % 12n) + 1n;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  }
  if (type === 'week') {
    const monday = epochWeek + value * 7n;
    const thursday = new Date(Number((monday + 3n - epoch) * dayMilliseconds));
    const year = thursday.getUTCFullYear();
    if (!Number.isFinite(year) || year < 1) return;
    const week = (monday - firstWeek(BigInt(year))) / 7n + 1n;
    return `${String(year).padStart(4, '0')}-W${String(week).padStart(2, '0')}`;
  }
  const milliseconds = type === 'date' ? value * dayMilliseconds : value;
  const date = new Date(Number(milliseconds));
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1) return;
  const iso = date.toISOString().replace(/^\+0*/, '');
  if (type === 'datetime-local') return iso.slice(0, -1);
  if (type === 'date') return iso.split('T')[0];
  const time = iso.slice(11, -1);
  if (step % 1000 || base % 1000n || value % 1000n) return time;
  if (step % 60_000 || base % 60_000n || value % 60_000n)
    return time.slice(0, 8);
  return time.slice(0, 5);
}

export function sanitizeTemporalValue(
  type: string,
  value: string,
  parse: (value: string) => bigint | undefined,
): string {
  if (parse(value) === undefined) return '';
  if (type !== 'datetime-local') return value;
  return value
    .replace(' ', 'T')
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
    .replace(/(T\d{2}:\d{2}):00$/, '$1');
}
