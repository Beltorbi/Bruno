export const bookingDuration = 45;
const regularHours = { start: 600, end: 1260 };
export const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const timeOf = (minutes) =>
  String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");

export function standardOpenings(date, config) {
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  if (date < "2026-12-11") return [];
  return config ? config.hours[weekday].map((range) => ({ ...range })) :
    [5, 6, 0].includes(weekday) ? [{ ...regularHours }] : [];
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

export function normalizeSchedule(date, stored = {}, config) {
  const { dayBlocked = false, cancellations = [] } = stored;
  const interval = config?.interval ?? 15;
  const standard = standardOpenings(date, config);
  if (Array.isArray(stored.openings)) {
    const usesRegular = stored.usesRegular ?? JSON.stringify(stored.openings) === JSON.stringify(standardOpenings(date));
    return { ...stored, openings: usesRegular ? standard : stored.openings, usesRegular, dayBlocked, cancellations, interval };
  }
  if (!Array.isArray(stored.slots)) {
    return { openings: standard, usesRegular: true, blocks: [], bookings: [], dayBlocked, cancellations, interval };
  }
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
  const [legacy] = standardOpenings(date);
  let usesRegular = false;
  if (legacy && publishedStarts.size === Math.floor((legacy.end - legacy.start) / bookingDuration)) {
    usesRegular = true;
    for (let start = legacy.start; start + bookingDuration <= legacy.end; start += bookingDuration) {
      if (!publishedStarts.has(start)) usesRegular = false;
    }
  }
  return { openings: usesRegular ? standard : mergeOpenings(openings), usesRegular, blocks, bookings, dayBlocked, cancellations, interval };
}

export const intersects = (start, end, range) => start < range.end && range.start < end;
export const occupies = ({ reservation }) => !["no-show", "cancelled"].includes(reservation.status);

export function startStatus(day, time, duration = bookingDuration) {
  const start = minutesOf(time);
  const end = start + duration;
  if (day.bookings.some((booking) => booking.time === time && occupies(booking))) return "booked";
  if (start % (day.interval ?? 15) !== 0 || !day.openings.some((range) => range.start <= start && end <= range.end)) return null;
  if (day.dayBlocked || day.blocks.some((range) => intersects(start, end, range))) return "blocked";
  if (day.bookings.some((booking) => {
    const other = minutesOf(booking.time);
    return occupies(booking) && intersects(start, end, { start: other, end: other + (booking.reservation.service.duration ?? bookingDuration) });
  })) return "overlap";
  return "available";
}

export function dayStarts(day, duration = bookingDuration) {
  const interval = day.interval ?? 15;
  const starts = new Set(day.bookings.filter(occupies).map((booking) => booking.time));
  for (const { start, end } of day.openings) {
    for (let minute = Math.ceil(start / interval) * interval; minute + duration <= end; minute += interval) {
      starts.add(timeOf(minute));
    }
  }
  return [...starts].sort().map((time) => ({ time, status: startStatus(day, time, duration) }));
}
