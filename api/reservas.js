import { randomUUID } from "node:crypto";
import { BlobPreconditionFailedError, get, put } from "@vercel/blob";
import { hasSession, sameOrigin } from "../lib/admin-session.js";

const services = new Map([
  ["corte", { name: "Corte de pelo", price: "10 €" }],
  ["cejas", { name: "Corte de pelo + cejas", price: "10 €" }],
  ["barba", { name: "Corte de pelo + barba", price: "11 €" }]
]);
const localClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Madrid", dateStyle: "short", timeStyle: "short"
});
const hourPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const temporarySchedule = { from: "2026-12-10", through: "2026-12-13", opens: 600, closes: 1260, duration: 45 };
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

function temporarySlots(date) {
  const { from, through, opens, closes, duration } = temporarySchedule;
  if (date < from || date > through) return [];
  const slots = [];
  for (let start = opens; start + duration <= closes; start += duration) {
    const hour = String(Math.floor(start / 60)).padStart(2, "0");
    const minute = String(start % 60).padStart(2, "0");
    slots.push({ time: `${hour}:${minute}`, status: "available" });
  }
  return slots;
}

async function readDay(date) {
  const result = await get(pathFor(date), { access: "private", useCache: false });
  if (!result) return { slots: temporarySlots(date), cancellations: [], dayBlocked: false, etag: null };
  const { slots, cancellations = [], dayBlocked = false } = await new Response(result.stream).json();
  // Blob's read endpoint may prefix the stored version with W/. Writes compare the strong tag.
  const etag = result.blob.etag?.replace(/^W\//, "");
  if (!etag) throw new Error("Missing agenda version");
  return { slots, cancellations, dayBlocked, etag };
}

function writeDay(date, { slots, cancellations, dayBlocked, etag }) {
  return put(pathFor(date), JSON.stringify({ slots, cancellations, dayBlocked }), {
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

function publicSlots(date, { slots, dayBlocked }) {
  return slots.filter(({ time }) => isFuture(date, time)).map(({ time, status }) => ({
    time, status: dayBlocked && status === "available" ? "blocked" : status
  }));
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
    return adminWeek(query.get("week"));
  }
  const date = query.get("date");
  if (!isDate(date)) return json({ error: "Fecha inválida." }, 400);
  try {
    const day = await readDay(date);
    return json({ date, slots: publicSlots(date, day) });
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
  const service = services.get(serviceId);
  if (!name) return json({ error: "Introduce tu nombre para confirmar la reserva." }, 400);
  if (!isDate(date) || !hourPattern.test(time ?? "") || !uuidPattern.test(requestId ?? "") ||
      !service || name.length > 100 || phone.length > 40) {
    return json({ error: "Revisa los datos de la reserva." }, 400);
  }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const day = await readDay(date);
      const { slots, etag, cancellations } = day;
      const slot = slots.find((item) => item.time === time);
      if (slot?.reservation?.requestId === requestId) {
        return json({ date, time, service: slot.reservation.service });
      }
      if (day.dayBlocked || slot?.status !== "available" || !isFuture(date, time) ||
          cancellations.some((item) => item.requestId === requestId)) {
        return json({ slots: publicSlots(date, day) }, 409);
      }
      slot.status = "booked";
      slot.reservation = { id: randomUUID(), requestId, name, phone, service, createdAt: new Date().toISOString() };
      try {
        await writeDay(date, day);
        return json({ date, time, service }, 201);
      } catch (error) {
        if (!(await dayChanged(error, date, etag))) throw error;
      }
    }
    const day = await readDay(date);
    const slot = day.slots.find((item) => item.time === time);
    if (slot?.reservation?.requestId === requestId) {
      return json({ date, time, service: slot.reservation.service });
    }
    if (day.dayBlocked || slot?.status !== "available" || !isFuture(date, time) ||
        day.cancellations.some((item) => item.requestId === requestId)) {
      return json({ slots: publicSlots(date, day) }, 409);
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
  const status = Object.hasOwn(slot, "afterCancellation") ? slot.afterCancellation : "available";
  if (status) day.slots[day.slots.indexOf(slot)] = { time: slot.time, status };
  else day.slots = day.slots.filter((item) => item !== slot);
  const { requestId, service } = slot.reservation;
  day.cancellations.push({ time: slot.time, service, requestId, cancelledAt: new Date().toISOString() });
}

async function manageReservation({ action, date, requestId }) {
  if (!isDate(date) || typeof requestId !== "string" || !uuidPattern.test(requestId)) {
    return json({ error: "El enlace de la cita no es válido." }, 400);
  }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const day = await readDay(date);
      const cancelled = day.cancellations.find((item) => item.requestId === requestId);
      if (cancelled) return json(appointmentDetails(date, cancelled, "cancelled"));
      const slot = day.slots.find((item) => item.reservation?.requestId === requestId);
      if (!slot) return json({ error: "No encontramos esta cita." }, 404);
      const { time, reservation } = slot;
      const future = isFuture(date, time);
      const details = { time, service: reservation.service };
      if (action === "lookup") return json(appointmentDetails(date, details, future ? "confirmed" : "past"));
      if (!future) return json({ error: "Ya ha pasado la hora de esta cita." }, 409);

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

function adminDay(date, { slots, dayBlocked, etag }) {
  return { date, dayBlocked, version: etag, slots: slots.map(({ time, status, reservation, afterCancellation }) => ({
    time, status,
    ...(reservation ? { appointment: {
      id: reservation.id, name: reservation.name, phone: reservation.phone, service: reservation.service.name
    }, blockedWhenFreed: afterCancellation === "blocked" } : {})
  })) };
}

async function adminWeek(week) {
  if (!isDate(week)) return json({ error: "Semana inválida." }, 400);
  const start = new Date(week + "T00:00:00Z");
  if (start.getUTCDay() !== 1) return json({ error: "La semana debe empezar en lunes." }, 400);
  const dates = Array.from({ length: 7 }, (_, offset) =>
    new Date(start.getTime() + offset * 86400000).toISOString().slice(0, 10));
  try {
    return json({ days: await Promise.all(dates.map(async (date) => adminDay(date, await readDay(date)))) });
  } catch {
    return json({ error: "No se pudo consultar la agenda." }, 503);
  }
}

const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

function changeDay(day, change) {
  const { action, time, blocked, appointmentId, times } = change;
  if (action === "block-day" && typeof blocked === "boolean") {
    day.dayBlocked = blocked;
    return null;
  }
  if (action === "publish" && Array.isArray(times) && times.length > 0 && times.length <= 32 &&
      times.every((value) => typeof value === "string" && hourPattern.test(value))) {
    const merged = [...new Set([...day.slots.map((slot) => slot.time), ...times])].sort();
    if (merged.some((value, i) => i > 0 && minutesOf(value) - minutesOf(merged[i - 1]) < 45) ||
        minutesOf(merged.at(-1)) + 45 > 1440) {
      return "Deja al menos 45 minutos entre citas y antes de medianoche.";
    }
    const byTime = new Map(day.slots.map((slot) => [slot.time, slot]));
    day.slots = merged.map((value) => byTime.get(value) ?? { time: value, status: "available" });
    return null;
  }
  if (typeof time !== "string" || !hourPattern.test(time)) return "Hora inválida.";
  const slot = day.slots.find((item) => item.time === time);
  if (!slot) return "Este hueco ya no existe.";
  if (action === "block-time" && typeof blocked === "boolean") {
    const status = blocked ? "blocked" : "available";
    if (slot.status === "booked") slot.afterCancellation = status;
    else slot.status = status;
    return null;
  }
  if (action === "delete-booking" && typeof appointmentId === "string" && appointmentId === slot.reservation?.id) {
    removeReservation(day, slot);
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
    const day = await readDay(date);
    if (version !== day.etag) return json({ error: "La agenda cambió. Se actualizará la vista." }, 409);
    const error = changeDay(day, change);
    if (error) return json({ error }, 400);
    try {
      const result = await writeDay(date, day);
      return json(adminDay(date, { ...day, etag: result.etag?.replace(/^W\//, "") }));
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
