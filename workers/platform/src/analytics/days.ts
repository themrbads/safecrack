// UTC day helpers for the rollups. Days are `YYYY-MM-DD` strings, which sort like dates.
export const DAY_SECS = 86_400;

/** The day string `n` days after (or before, when negative) `day`. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_SECS * 1000).toISOString().slice(0, 10);
}

/** Unix seconds at 00:00 UTC of `day`. */
export const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 1000;

/** Monday (UTC) of the week that holds `day`. */
export function mondayOf(day: string): string {
  const back = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -back);
}
