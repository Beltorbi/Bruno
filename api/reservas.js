import { randomUUID } from "node:crypto";
import { BlobPreconditionFailedError, get, list, put } from "@vercel/blob";
import { hasSession, sameOrigin } from "../lib/admin-session.js";
import { bookingDuration, dayStarts, intersects, mergeOpenings, minutesOf, normalizeSchedule, startStatus, timeOf } from "../lib/availability.js";
import { publicServices, readConfig, serviceSnapshot } from "../lib/business-config.js";
import { adminAppointment, cancelledAppointment, readPayment } from "../lib/appointments.js";
import { erasePersonalData, personalDataExpired } from "../lib/privacy.js";
const localClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short"
});
const hourPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
// El teléfono es obligatorio en la web para poder avisar al cliente por WhatsApp si la cita cambia.
function validPhone(value) {
  const digits = value.replace(/[\s().-]/g, "");
  return /^(?:(?:\+|00)?34)?[6-9]\d{8}$/.test(digits) || /^(?:\+|00)[1-9]\d{7,14}$/.test(digits);
}
const pathFor = (date) => `agenda/${date}.json`;
const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function isDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) return false;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function isFuture(date, time) {
  return `${date} ${time}` > localClock.format(new Date());
}

async function readDay(date, config) {
  const result = await get(pathFor(date), { access: "private", useCache: false });
  if (!result) return { ...normalizeSchedule(date, {}, config), etag: null };
  const stored = await new Response(result.stream).json();
  // Blob's read endpoint may prefix the stored version with W/. Writes compare the strong tag.
  const etag = result.blob.etag?.replace(/^W\//, "");
  if (!etag) throw new Error("Missing agenda version");
  // Aunque la limpieza diaria aún no haya pasado, no se muestran datos personales caducados.
  if (personalDataExpired(date)) erasePersonalData(stored);
  return { ...normalizeSchedule(date, stored, config), etag };
}

function writeDay(date, { etag, ...day }) {
  return put(pathFor(date), JSON.stringify(day), {
    access: "private", contentType: "application/json",
    allowOverwrite: Boolean(etag), ...(etag ? { ifMatch: etag } : {})
  });
}

async function dayChanged(error, date, etag) {
  // A concurrent first write may be reported as a duplicate instead of an ETag mismatch.
  return error instanceof BlobPreconditionFailedError ||
    /^Vercel Blob: Precondition failed: ETag mismatch\.?$/i.test(error?.message ?? "") ||
    (etag === null && (await readDay(date)).etag !== null);
}

function publicSlots(date, day, duration) {
  return dayStarts(day, duration).filter(({ time }) => {
    const start = minutesOf(time);
    return isFuture(date, time) && start % day.interval === 0 &&
      day.openings.some((range) => range.start <= start && start + duration <= range.end);
  });
}

function displayDuration(config) {
  const services = publicServices(config);
  return services.length ? Math.min(...services.map(({ duration }) => duration)) : bookingDuration;
}

async function readBody(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return null;
  const body = await request.text();
  if (body.length > 20000) return null;
  try { return JSON.parse(body); } catch { return null; }
}

export async function GET(request) {
  const query = new URL(request.url).searchParams;
  if (query.get("admin") === "1") {
    if (!hasSession(request)) return json({ error: "Inicia sesión." }, 401);
    if (query.has("month")) return adminMonth(query.get("month"));
    if (query.has("week")) return adminWeek(query.get("week"));
    const date = query.get("date");
    if (!isDate(date)) return json({ error: "Fecha inválida." }, 400);
    try {
      const config = await readConfig();
      return json(adminDay(date, await readDay(date, config), config));
    }
    catch { return json({ error: "No se pudo consultar la agenda." }, 503); }
  }
  const date = query.get("date");
  if (!isDate(date)) return json({ error: "Fecha inválida." }, 400);
  try {
    const config = await readConfig();
    const visible = publicServices(config);
    const serviceId = query.get("service");
    const service = serviceId ? visible.find((item) => item.id === serviceId) : visible[0];
    if (!service) return json({ date, slots: [] });
    const day = await readDay(date, config);
    return json({ date, slots: publicSlots(date, day, service.duration) });
  } catch {
    return json({ error: "La agenda no está disponible en este momento." }, 503);
  }
}

export async function POST(request) {
  const body = await readBody(request);
  if (body?.action === "lookup" || body?.action === "cancel") return manageReservation(body);
  const { date, time, serviceId, requestId } = body ?? {};
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
  if (!name) return json({ error: "Introduce tu nombre para confirmar la reserva." }, 400);
  if (!validPhone(phone)) return json({ error: "Introduce un móvil válido para poder avisarte si la cita cambia." }, 400);
  if (!isDate(date) || typeof time !== "string" || !hourPattern.test(time) ||
      typeof requestId !== "string" || !uuidPattern.test(requestId) ||
      typeof serviceId !== "string" || name.length > 100 || phone.length > 40) {
    return json({ error: "Revisa los datos de la reserva." }, 400);
  }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const config = await readConfig();
      const service = publicServices(config).find((item) => item.id === serviceId);
      const day = await readDay(date, config);
      const { bookings, etag, cancellations } = day;
      const slot = bookings.find((item) => item.reservation.requestId === requestId);
      if (slot) {
        return json({ date, time: slot.time, service: slot.reservation.service });
      }
      if (!service) return json({ error: "Ese servicio ya no está disponible." }, 400);
      if (startStatus(day, time, service.duration) !== "available" || !isFuture(date, time) ||
          cancellations.some((item) => item.requestId === requestId)) {
        return json({ slots: publicSlots(date, day, service.duration) }, 409);
      }
      const snapshot = serviceSnapshot(service);
      bookings.push({ time, reservation: { id: randomUUID(), requestId, name, phone, service: snapshot, createdAt: new Date().toISOString() } });
      try {
        await writeDay(date, day);
        return json({ date, time, service: snapshot }, 201);
      } catch (error) {
        if (!(await dayChanged(error, date, etag))) throw error;
      }
    }
  } catch {
    return json({ error: "No pudimos comprobar la reserva. Vuelve a intentarlo." }, 503);
  }
  return json({ error: "La agenda se está actualizando. Vuelve a intentarlo." }, 503);
}

function appointmentDetails(date, { time, service }, status) {
  return { date, time, service, status };
}

function removeReservation(day, slot) {
  day.bookings = day.bookings.filter((item) => item !== slot);
  const { id, requestId, name, phone, service } = slot.reservation;
  day.cancellations.push({ time: slot.time, id, service, requestId, name, phone, cancelledAt: new Date().toISOString() });
}

async function manageReservation({ action, date, requestId }) {
  if (!isDate(date) || typeof requestId !== "string" || !uuidPattern.test(requestId)) {
    return json({ error: "El enlace de la cita no es válido." }, 400);
  }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const day = await readDay(date, await readConfig());
      const cancelled = day.cancellations.find((item) => item.requestId === requestId);
      if (cancelled) return json(appointmentDetails(date, cancelled, "cancelled"));
      const slot = day.bookings.find((item) => item.reservation?.requestId === requestId);
      if (!slot) return json({ error: "No encontramos esta cita." }, 404);
      const { time, reservation } = slot;
      const future = isFuture(date, time);
      const details = { time, service: reservation.service };
      if (action === "lookup") return json(appointmentDetails(date, details, future && !reservation.status ? "confirmed" : "past"));
      if (!future || reservation.status) return json({ error: "Esta cita ya no se puede cancelar." }, 409);

      removeReservation(day, slot);
      try {
        await writeDay(date, day);
        return json(appointmentDetails(date, details, "cancelled"));
      } catch (error) {
        if (!(await dayChanged(error, date, day.etag))) throw error;
      }
    }
  } catch {
    return json({ error: "No se pudo consultar o actualizar la cita. Vuelve a intentarlo." }, 503);
  }
  return json({ error: "La agenda se está actualizando. Vuelve a intentarlo." }, 503);
}

function adminDay(date, day, config) {
  const ranges = (items) => items.map(({ start, end, ...rest }) => ({ ...rest, start: timeOf(start), end: timeOf(end) }));
  const appointments = [...day.bookings.map((item) => adminAppointment(date, item)),
    ...day.cancellations.map((item) => cancelledAppointment(date, item))].sort((a, b) => a.time.localeCompare(b.time));
  const byTime = new Map(appointments.filter((item) => !["no-show", "cancelled"].includes(item.status)).map((item) => [item.time, item]));
  return {
    date, dayBlocked: day.dayBlocked, version: day.etag,
    openings: ranges(day.openings), blocks: ranges(day.blocks), appointments, usesRegular: day.usesRegular,
    interval: day.interval, duration: displayDuration(config),
    slots: dayStarts(day, displayDuration(config)).map(({ time, status }) => {
      const appointment = byTime.get(time);
      return { time, status, ...(appointment ? { appointment } : {}) };
    })
  };
}

function daySummary(date, day, config) {
  return {
    date, dayBlocked: day.dayBlocked,
    bookings: day.bookings.filter(({ reservation }) => (reservation.status ?? "confirmed") === "confirmed").length,
    available: dayStarts(day, displayDuration(config)).filter((slot) => slot.status === "available").length
  };
}

async function adminMonth(month) {
  const first = typeof month === "string" ? month + "-01" : "";
  if (!isDate(first)) return json({ error: "Mes inválido." }, 400);
  const last = new Date(first + "T00:00:00Z");
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const dates = Array.from({ length: last.getUTCDate() }, (_, offset) =>
    `${month}-${String(offset + 1).padStart(2, "0")}`);
  try {
    const config = await readConfig();
    const saved = new Set();
    let cursor;
    do {
      const page = await list({ prefix: `agenda/${month}-`, cursor });
      for (const { pathname } of page.blobs) saved.add(pathname);
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return json({ days: await Promise.all(dates.map(async (date) => daySummary(date,
      saved.has(pathFor(date)) ? await readDay(date, config) : normalizeSchedule(date, {}, config), config
    ))) });
  } catch {
    return json({ error: "No se pudo consultar el calendario." }, 503);
  }
}

async function adminWeek(week) {
  if (!isDate(week)) return json({ error: "Semana inválida." }, 400);
  const start = new Date(week + "T00:00:00Z");
  if (start.getUTCDay() !== 1) return json({ error: "La semana debe empezar en lunes." }, 400);
  const dates = Array.from({ length: 7 }, (_, offset) =>
    new Date(start.getTime() + offset * 86400000).toISOString().slice(0, 10));
  try {
    const config = await readConfig();
    return json({ days: await Promise.all(dates.map(async (date) => adminDay(date, await readDay(date, config), config))) });
  } catch {
    return json({ error: "No se pudo consultar la agenda." }, 503);
  }
}

function changeDay(day, change, config) {
  const { action, time, blocked, appointmentId, blockId, times } = change;
  if (action === "block-day" && typeof blocked === "boolean") {
    day.dayBlocked = blocked;
    return null;
  }
  if (action === "reset-hours") {
    day.openings = normalizeSchedule(change.date, {}, config).openings;
    day.usesRegular = true;
    return null;
  }
  if (["open-range", "set-hours", "block-range"].includes(action)) {
    if (![change.start, change.end].every((value) => typeof value === "string" && hourPattern.test(value))) {
      return "Introduce una hora de inicio y otra de fin.";
    }
    const start = minutesOf(change.start);
    const end = minutesOf(change.end);
    if (end <= start) return "La hora de fin debe ser posterior a la de inicio.";
    if (action === "block-range") {
      if (!day.blocks.some((range) => range.start === start && range.end === end)) {
        day.blocks.push({ id: randomUUID(), start, end });
      }
    } else {
      if (Math.ceil(start / day.interval) * day.interval + displayDuration(config) > end) {
        return "El tramo debe permitir al menos una cita completa.";
      }
      day.openings = action === "set-hours" ? [{ start, end }] : mergeOpenings([...day.openings, { start, end }]);
      day.usesRegular = false;
    }
    return null;
  }
  if (action === "unblock-range" && typeof blockId === "string") {
    day.blocks = day.blocks.filter((item) => item.id !== blockId);
    return null;
  }
  if (action === "publish" && Array.isArray(times) && times.length > 0 && times.length <= 96 &&
      times.every((value) => typeof value === "string" && hourPattern.test(value))) {
    const starts = times.map(minutesOf);
    if (starts.some((start) => start % 15 !== 0 || start + bookingDuration > 1440)) return "Revisa las horas de inicio.";
    day.openings = mergeOpenings([...day.openings, ...starts.map((start) => ({ start, end: start + bookingDuration }))]);
    day.usesRegular = false;
    return null;
  }
  const slot = typeof appointmentId === "string" ? day.bookings.find((item) => item.reservation.id === appointmentId) : null;
  if (action === "add-booking" || (action === "edit-booking" && slot && !slot.reservation.status)) {
    const name = typeof change.name === "string" ? change.name.trim() : "";
    const phone = typeof change.phone === "string" ? change.phone.trim() : "";
    const existing = slot?.reservation.service;
    const sameService = Boolean(slot && (!change.serviceId || change.serviceId === existing.id));
    const service = config.services.find((item) => item.id === change.serviceId && item.active);
    if (!name || name.length > 100 || phone.length > 40 || typeof time !== "string" || !hourPattern.test(time) ||
        (!sameService && !service)) return "Revisa el cliente, la hora y el servicio.";
    const snapshot = sameService ? existing : serviceSnapshot(service);
    if (time !== slot?.time || !sameService) {
      const others = day.bookings.filter((item) => item !== slot);
      if (startStatus({ ...day, bookings: others }, time, snapshot.duration ?? bookingDuration) !== "available") {
        return "La cita se solapa con una reserva, un bloqueo o el cierre.";
      }
    }
    if (slot) {
      slot.time = time;
      Object.assign(slot.reservation, { name, phone, service: snapshot });
    } else {
      day.bookings.push({ time, reservation: {
        id: randomUUID(), requestId: randomUUID(), name, phone, service: snapshot, createdAt: new Date().toISOString()
      } });
    }
    return null;
  }
  if (slot && !slot.reservation.status) {
    if (action === "delete-booking" || action === "cancel-booking") {
      removeReservation(day, slot);
      return null;
    }
    if (action === "no-show") {
      slot.reservation.status = "no-show";
      return null;
    }
  }
  if (slot && ((action === "complete-booking" && !slot.reservation.status) ||
      (action === "edit-payment" && slot.reservation.status === "completed"))) {
    const payment = readPayment(change, slot.reservation.payment);
    if (!payment) return "Revisa el importe y el método de pago.";
    slot.reservation.status = "completed";
    slot.reservation.payment = payment;
    return null;
  }
  return "La cita cambió o la acción no es válida.";
}

export async function PUT(request) {
  if (!hasSession(request)) return json({ error: "Inicia sesión." }, 401);
  if (!sameOrigin(request)) return json({ error: "Origen no permitido." }, 403);
  const change = await readBody(request);
  const { date, version } = change ?? {};
  if (!isDate(date) || (version !== null && typeof version !== "string")) {
    return json({ error: "Fecha o versión inválida." }, 400);
  }
  try {
    const config = await readConfig();
    const day = await readDay(date, config);
    if (version !== day.etag) return json({ error: "La agenda cambió. Se actualizará la vista." }, 409);
    const error = changeDay(day, change, config);
    if (error) return json({ error }, 400);
    if (change.action === "block-range" || (change.action === "block-day" && change.blocked)) {
      const range = change.action === "block-range"
        ? { start: minutesOf(change.start), end: minutesOf(change.end) }
        : { start: 0, end: 1440 };
      const affectedSlots = day.bookings.filter((item) => {
        const { time, end, status } = adminAppointment(date, item);
        return status === "confirmed" && isFuture(date, end) && intersects(minutesOf(time), minutesOf(end), range);
      });
      if (change.acknowledgeAffected !== true && affectedSlots.length) {
        const affected = affectedSlots.map((item) => adminAppointment(date, item))
          .map(({ id, time, end, name }) => ({ id, time, end, name })).sort((a, b) => a.time.localeCompare(b.time));
        return json({ affected, error: "El bloqueo coincide con citas confirmadas." }, 409);
      }
      // Bruno eligió cancelar las citas afectadas: se cancelan y el panel prepara los avisos.
      if (change.cancelAffected === true) for (const slot of affectedSlots) removeReservation(day, slot);
    }
    try {
      const result = await writeDay(date, day);
      return json(adminDay(date, { ...day, etag: result.etag?.replace(/^W\//, "") }, config));
    } catch (writeError) {
      if (await dayChanged(writeError, date, version)) {
        return json({ error: "La agenda cambió. Se actualizará la vista." }, 409);
      }
      throw writeError;
    }
  } catch {
    return json({ error: "No se pudo actualizar la agenda." }, 503);
  }
}
