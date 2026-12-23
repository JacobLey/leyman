const durationPattern = /^(?<count>\d+)(?<unit>[dh])$/v;
const hoursPerDay = 24;
/**
 * A century. Adding much more to a release date would pass the last instant there is.
 */
const maxDays = 36_525;
const maxHours = maxDays * hoursPerDay;

/**
 * Parses a minimum age: whole days (`7d`) or hours (`12h`). A day is 24 hours, as release dates are instants.
 *
 * @param text - as given on the command line
 * @returns the duration, or `null` when it isn't one, or is longer than a century
 */
export const parseMinAge = (text: string): Temporal.Duration | null => {
    const groups = durationPattern.exec(text)?.groups;
    if (!groups) {
        return null;
    }
    const count = Number(groups.count);
    const hours = groups.unit === 'd' ? count * hoursPerDay : count;
    return hours <= maxHours ? Temporal.Duration.from({ hours }) : null;
};
