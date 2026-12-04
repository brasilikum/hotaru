/**
 * A short ID for this spec's test data (usernames, emails, feed URLs). Workers that start in the
 * same millisecond (`--repeat-each`, or a parallel run) would get the same `Date.now()`, so the
 * worker's process ID goes in too.
 */
export const run = `${Date.now().toString(36)}${process.pid.toString(36)}`;
