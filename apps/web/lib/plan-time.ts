export type PlanTime = { startsAt: string; timeZone: string; localDateTime: string; utcOffsetSeconds: number };

export function localPlanTimes(input: string, timeZone: string): PlanTime[] {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) return [];
  const nominal = Date.parse(input + ":00Z");
  if (!Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 16) !== input) return [];

  const render = new Intl.DateTimeFormat("en-CA", {
    timeZone, calendar: "iso8601", numberingSystem: "latn", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
    minute: "2-digit", second: "2-digit",
  });
  function wall(at: number) {
    const parts = Object.fromEntries(render.formatToParts(at).map(part => [part.type, part.value]));
    return parts.year?.padStart(4, "0") + "-" + parts.month + "-" + parts.day
      + "T" + parts.hour + ":" + parts.minute + ":" + parts.second;
  }

  // Offsets on both sides of a clock change can reproduce the same wall time.
  const candidates = new Set<string>();
  for (let hour = -36; hour <= 36; hour += 6) {
    const sample = nominal + hour * 3_600_000;
    const offset = Date.parse(wall(sample) + "Z") - sample;
    const at = nominal - offset;
    if (Number.isFinite(at) && wall(at) === input + ":00") candidates.add(new Date(at).toISOString());
  }
  return [...candidates].sort().map(startsAt => ({
    startsAt, timeZone, localDateTime: input, utcOffsetSeconds: (nominal - Date.parse(startsAt)) / 1_000,
  }));
}

export function formatReviewedTime(time: PlanTime) {
  const wall = new Intl.DateTimeFormat("en", {
    timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit",
  }).format(new Date(time.localDateTime + ":00Z"));
  const offset = Math.abs(time.utcOffsetSeconds);
  const hour = String(Math.floor(offset / 3_600)).padStart(2, "0");
  const minute = String(Math.floor((offset % 3_600) / 60)).padStart(2, "0");
  const seconds = offset % 60 ? ":" + String(offset % 60).padStart(2, "0") : "";
  return wall + " UTC" + (time.utcOffsetSeconds < 0 ? "−" : "+") + hour + ":" + minute + seconds;
}

export function formatPlanTime(instant: string, timeZone: string) {
  const precision: Intl.DateTimeFormatOptions = {};
  if (!instant.endsWith(":00.000Z")) precision.second = "2-digit";
  if (!instant.endsWith(".000Z")) precision.fractionalSecondDigits = 3;
  return new Intl.DateTimeFormat("en", {
    timeZone, weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short", ...precision,
  }).format(new Date(instant));
}
