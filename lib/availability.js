export const bookingDuration = 45;
const startInterval = 15;
const regularHours = { start: 600, end: 1260 };
export const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const timeOf = (minutes) =>
  String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");

export function standardOpenings(date) {
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  return date >= "2026-12-11" && [5, 6, 0].includes(weekday) ? [{ ...regularHours }] : [];
}

export function mergeOpenings(openings) {
  const sorted = [...openings].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const { start, end } of sorted) {
    const previous = merged.at(-1);
    if (previous && start <= previous.end) previous.end = Math.max(previous.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

export function normalizeSchedule(date, stored = {}) {
  const { dayBlocked = false, cancellations = [] } = stored;
  if (Array.isArray(stored.openings)) return { ...stored, dayBlocked, cancellations };
  if (!Array.isArray(stored.slots)) return { openings: standardOpenings(date), blocks: [], bookings: [], dayBlocked, cancellations };
  const openings = [];
  const blocks = [];
  const bookings = [];
  const publishedStarts = new Set();
  for (const slot of stored.slots) {
    const start = minutesOf(slot.time);
    const end = start + bookingDuration;
    const status = slot.status === "booked" && Object.hasOwn(slot, "afterCancellation")
      ? slot.afterCancellation : slot.status;
    if (status !== null) {
      openings.push({ start, end });
      publishedStarts.add(start);
    }
    if (status === "blocked") blocks.push({ id: "legacy-" + slot.time, start, end });
    if (slot.status === "booked") bookings.push({ time: slot.time, reservation: slot.reservation });
  }
  // Old default weekend days stored 45-minute starts and omitted the final partial interval.
  const [standard] = standardOpenings(date);
  if (standard) {
    let complete = true;
    for (let start = standard.start; start + bookingDuration <= standard.end; start += bookingDuration) {
      if (!publishedStarts.has(start)) complete = false;
    }
    if (complete) openings.push(standard);
  }
  return { openings: mergeOpenings(openings), blocks, bookings, dayBlocked, cancellations };
}

const intersects = (start, end, range) => start < range.end && range.start < end;

export function startStatus(day, time) {
  const start = minutesOf(time);
  const end = start + bookingDuration;
  if (day.bookings.some((booking) => booking.time === time)) return "booked";
  if (start % startInterval !== 0 || !day.openings.some((range) => range.start <= start && end <= range.end)) return null;
  if (day.dayBlocked || day.blocks.some((range) => intersects(start, end, range))) return "blocked";
  if (day.bookings.some((booking) => {
    const other = minutesOf(booking.time);
    return intersects(start, end, { start: other, end: other + bookingDuration });
  })) return "overlap";
  return "available";
}

export function dayStarts(day) {
  const starts = new Set(day.bookings.map((booking) => booking.time));
  for (const { start, end } of day.openings) {
    for (let minute = Math.ceil(start / startInterval) * startInterval; minute + bookingDuration <= end; minute += startInterval) {
      starts.add(timeOf(minute));
    }
  }
  return [...starts].sort().map((time) => ({ time, status: startStatus(day, time) }));
}
