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
  return (
    yearStart(year) -
    epoch +
    BigInt(offset + day - 1 + Number(leap && index > 1))
  );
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

const temporalTypes = new Map([
  ['date', { parse: date, step: 1, scale: 1 }],
  [
    'month',
    {
      parse(value: string) {
        const parsed = month(value);
        if (parsed) return (parsed.year - 1970n) * 12n + BigInt(parsed.index);
        return undefined;
      },
      step: 1,
      scale: 1,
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
        if (monday < firstWeek(year + 1n))
          return (monday - firstWeek(1970n)) / 7n;
        return undefined;
      },
      step: 1,
      scale: 1,
    },
  ],
  ['time', { parse: time, step: 60, scale: 1000 }],
  [
    'datetime-local',
    {
      parse(value: string) {
        const [day, clock, extra] = value.split(/[T ]/);
        if (!clock || extra !== undefined) return;
        const days = date(day!);
        const milliseconds = time(clock);
        if (days !== undefined && milliseconds !== undefined)
          return days * dayMilliseconds + milliseconds;
        return undefined;
      },
      step: 60,
      scale: 1000,
    },
  ],
]);

export function temporalInput(type: string) {
  return temporalTypes.get(type);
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
