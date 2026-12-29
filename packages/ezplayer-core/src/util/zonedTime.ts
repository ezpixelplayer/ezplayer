/**
 * Wall-clock arithmetic in a named time zone.
 *
 * A schedule is written in wall-clock terms (a calendar day plus "18:00") and means
 * the player's wall clock. The player reads it in its own zone; a browser elsewhere
 * has to read it in the player's zone, not its own. `timeZone` undefined means the
 * zone this code runs in, and uses Date directly.
 */

export interface WallTime {
    year: number;
    /** 1-12 */
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    /** 0 = Sunday */
    weekday: number;
}

/** A calendar day, in no particular zone. */
export interface CalendarDay {
    year: number;
    /** 1-12 */
    month: number;
    day: number;
}

/** "YYYY-MM-DD" as a calendar day; undefined unless it is a real one. */
export function parseDayString(s: unknown): CalendarDay | undefined {
    const m = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
    if (!m) return undefined;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const u = new Date(Date.UTC(year, month - 1, day));
    if (u.getUTCFullYear() !== year || u.getUTCMonth() !== month - 1 || u.getUTCDate() !== day) return undefined;
    return { year, month, day };
}

export function formatDayString(d: CalendarDay): string {
    const p = (n: number, w: number) => String(n).padStart(w, '0');
    return `${p(d.year, 4)}-${p(d.month, 2)}-${p(d.day, 2)}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
    let f = formatters.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: 'numeric',
            minute: 'numeric',
            second: 'numeric',
        });
        formatters.set(timeZone, f);
    }
    return f;
}

let ownZone: string | undefined;
/** The zone this code runs in. */
export function systemTimeZone(): string {
    return (ownZone ??= Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** For tests that change the process zone. */
export function forgetSystemTimeZone(): void {
    ownZone = undefined;
}

/** `timeZone` if it names a zone other than this runtime's own; else undefined. */
export function foreignTimeZone(timeZone: string | undefined): string | undefined {
    if (!timeZone || timeZone === systemTimeZone()) return undefined;
    try {
        formatterFor(timeZone);
        return timeZone;
    } catch {
        return undefined; // a zone this runtime does not know
    }
}

/** The wall-clock fields of `ms` as UTC ms, i.e. as if the zone had no offset. */
function wallAsUtc(ms: number, timeZone: string): number {
    const p: Record<string, number> = {};
    for (const part of formatterFor(timeZone).formatToParts(new Date(ms))) {
        if (part.type !== 'literal') p[part.type] = Number(part.value);
    }
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** Minutes the zone is ahead of UTC at `ms` (negative west of Greenwich). */
export function zoneOffsetMinutes(ms: number, timeZone?: string): number {
    const tz = foreignTimeZone(timeZone);
    if (!tz) return -new Date(ms).getTimezoneOffset();
    return Math.round((wallAsUtc(ms, tz) - Math.floor(ms / 1000) * 1000) / 60_000);
}

export function wallTimeAt(ms: number, timeZone?: string): WallTime {
    const tz = foreignTimeZone(timeZone);
    if (!tz) {
        const d = new Date(ms);
        return {
            year: d.getFullYear(),
            month: d.getMonth() + 1,
            day: d.getDate(),
            hour: d.getHours(),
            minute: d.getMinutes(),
            second: d.getSeconds(),
            weekday: d.getDay(),
        };
    }
    const u = new Date(wallAsUtc(ms, tz));
    return {
        year: u.getUTCFullYear(),
        month: u.getUTCMonth() + 1,
        day: u.getUTCDate(),
        hour: u.getUTCHours(),
        minute: u.getUTCMinutes(),
        second: u.getUTCSeconds(),
        weekday: u.getUTCDay(),
    };
}

/**
 * The instant a wall-clock time names in the zone. Fields may overflow (day 32,
 * hour 25) and carry, as with Date. A time skipped by a clock change moves forward
 * past it, and one that happens twice means the first, also as with Date.
 */
export function epochFromWallTime(
    w: { year: number; month: number; day: number; hour?: number; minute?: number; second?: number },
    timeZone?: string,
): number {
    const tz = foreignTimeZone(timeZone);
    const { year, month, day, hour = 0, minute = 0, second = 0 } = w;
    if (!tz) return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
    const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    const DAY = 86_400_000;
    const before = zoneOffsetMinutes(asUtc - DAY, tz) * 60_000;
    const after = zoneOffsetMinutes(asUtc + DAY, tz) * 60_000;
    if (before === after) return asUtc - before;
    // A clock change is near: each offset gives a candidate, good if the zone really has that offset then.
    const a = asUtc - before;
    const b = asUtc - after;
    const aGood = zoneOffsetMinutes(a, tz) * 60_000 === before;
    const bGood = zoneOffsetMinutes(b, tz) * 60_000 === after;
    if (aGood && bGood) return Math.min(a, b);
    if (aGood) return a;
    if (bGood) return b;
    return Math.max(a, b);
}

/** Midnight starting the zone's calendar day that holds `ms`, moved by `dayOffset` days. */
export function startOfDayIn(ms: number, timeZone?: string, dayOffset = 0): number {
    const w = wallTimeAt(ms, timeZone);
    return epochFromWallTime({ year: w.year, month: w.month, day: w.day + dayOffset }, timeZone);
}
