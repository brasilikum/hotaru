// Day and month boundaries in a user's time zone, for "today" and "this month" (SI-534).

/** The user's IANA time zone, or UTC when it is missing or unknown to this runtime. */
export function safeTimeZone(timeZone: string | null | undefined): string {
	if (!timeZone) return 'UTC';
	try {
		new Intl.DateTimeFormat('en', { timeZone });
		return timeZone;
	} catch {
		return 'UTC';
	}
}

/** The wall-clock date and time of `date` in `timeZone`. */
function wallClock(date: Date, timeZone: string) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric'
	}).formatToParts(date);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((p) => p.type === type)?.value ?? 0);
	return {
		year: part('year'),
		month: part('month'),
		day: part('day'),
		hour: part('hour'),
		minute: part('minute'),
		second: part('second')
	};
}

/** How far `timeZone` is ahead of UTC at `date`, in milliseconds. */
function offset(date: Date, timeZone: string): number {
	const w = wallClock(date, timeZone);
	const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
	return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant a local midnight (year, month 1–12, day) happens in `timeZone`. */
function localMidnight(year: number, month: number, day: number, timeZone: string): Date {
	const guess = Date.UTC(year, month - 1, day);
	// Twice, so a DST change between the guess and the answer is accounted for.
	const first = guess - offset(new Date(guess), timeZone);
	const instant = new Date(guess - offset(new Date(first), timeZone));
	// Where the clocks skip midnight (DST starting at 00:00), that instant is still on the day
	// before. The day then starts when the clocks jump: midnight at the old offset.
	if (wallClock(instant, timeZone).day !== day) return new Date(guess - offset(instant, timeZone));
	return instant;
}

export function startOfDay(now: Date, timeZone: string): Date {
	const w = wallClock(now, timeZone);
	return localMidnight(w.year, w.month, w.day, timeZone);
}

export function startOfMonth(now: Date, timeZone: string): Date {
	const w = wallClock(now, timeZone);
	return localMidnight(w.year, w.month, 1, timeZone);
}

export function startOfNextMonth(now: Date, timeZone: string): Date {
	const w = wallClock(now, timeZone);
	return w.month === 12
		? localMidnight(w.year + 1, 1, 1, timeZone)
		: localMidnight(w.year, w.month + 1, 1, timeZone);
}

/** The local date of `date`, as YYYY-MM-DD. */
export function localDate(date: Date, timeZone: string): string {
	const w = wallClock(date, timeZone);
	return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}
