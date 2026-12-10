import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { BlobPreconditionFailedError, get, put } from "@vercel/blob";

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
  if (!result) return { slots: temporarySlots(date), cancellations: [], etag: null };
  const { slots, cancellations = [] } = await new Response(result.stream).json();
  // Blob's read endpoint may prefix the stored version with W/. Writes compare the strong tag.
  const etag = result.blob.etag?.replace(/^W\//, "");
  if (!etag) throw new Error("Missing agenda version");
  return { slots, cancellations, etag };
}

function writeDay(date, { slots, cancellations, etag }) {
  return put(pathFor(date), JSON.stringify({ slots, cancellations }), {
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

function publicSlots(date, slots) {
  return slots.filter(({ time }) => isFuture(date, time)).map(({ time, status }) => ({ time, status }));
}

function isAdmin(request) {
  const token = process.env.BOOKING_ADMIN_TOKEN;
  if (!token || token.length < 24) return false;
  const supplied = request.headers.get("authorization") ?? "";
  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(supplied), digest("Bearer " + token));
}

async function readBody(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return null;
  const body = await request.text();
  if (body.length > 20000) return null;
  try { return JSON.parse(body); } catch { return null; }
}

export async function GET(request) {
  const query = new URL(request.url).searchParams;
  const date = query.get("date");
  const admin = query.get("admin") === "1";
  if (!isDate(date)) return json({ error: "Fecha inválida." }, 400);
  if (admin && !isAdmin(request)) return json({ error: "Acceso restringido." }, 401);
  try {
    const { slots, etag } = await readDay(date);
    if (admin) return json({ date, slots, version: etag });
    return json({ date, slots: publicSlots(date, slots) });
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
      if (slot?.status !== "available" || !isFuture(date, time) ||
          cancellations.some((item) => item.requestId === requestId)) {
        return json({ slots: publicSlots(date, slots) }, 409);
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
    const { slots } = await readDay(date);
    const slot = slots.find((item) => item.time === time);
    if (slot?.reservation?.requestId === requestId) {
      return json({ date, time, service: slot.reservation.service });
    }
    if (slot?.status !== "available" || !isFuture(date, time)) {
      return json({ slots: publicSlots(date, slots) }, 409);
    }
  } catch {
    return json({ error: "No pudimos comprobar la reserva. Vuelve a intentarlo." }, 503);
  }
  return json({ error: "La agenda se está actualizando. Vuelve a intentarlo." }, 503);
}

function appointmentDetails(date, { time, service }, status) {
  return { date, time, service, status };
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

      const status = Object.hasOwn(slot, "afterCancellation") ? slot.afterCancellation : "available";
      if (status) day.slots[day.slots.indexOf(slot)] = { time, status };
      else day.slots = day.slots.filter((item) => item !== slot);
      day.cancellations.push({ ...details, requestId, cancelledAt: new Date().toISOString() });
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

// The future admin panel sends the version returned by the authenticated GET.
export async function PUT(request) {
  if (!isAdmin(request)) return json({ error: "Acceso restringido." }, 401);
  const { date, slots, version } = (await readBody(request)) ?? {};
  if (!isDate(date) || !Array.isArray(slots) || slots.length > 96 ||
      slots.some((slot) => !hourPattern.test(slot?.time ?? "") || !["available", "blocked"].includes(slot.status)) ||
      new Set(slots.map(({ time }) => time)).size !== slots.length) {
    return json({ error: "Revisa la fecha y las horas." }, 400);
  }
  try {
    const current = await readDay(date);
    if (version !== current.etag) return json({ error: "La agenda cambió. Vuelve a consultarla." }, 409);
    const updated = new Map(slots.map(({ time, status }) => [time, { time, status }]));
    for (const slot of current.slots) {
      if (slot.status === "booked") {
        updated.set(slot.time, { ...slot, afterCancellation: updated.get(slot.time)?.status ?? null });
      }
    }
    const sorted = [...updated.values()].sort((a, b) => a.time.localeCompare(b.time));
    let result;
    try {
      result = await writeDay(date, { ...current, slots: sorted });
    } catch (error) {
      if (await dayChanged(error, date, version)) {
        return json({ error: "La agenda cambió. Vuelve a consultarla." }, 409);
      }
      throw error;
    }
    return json({ date, slots: sorted, version: result.etag });
  } catch {
    return json({ error: "No se pudo actualizar la agenda." }, 503);
  }
}
