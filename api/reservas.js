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
  if (!result) return { slots: temporarySlots(date), etag: null };
  const { slots } = await new Response(result.stream).json();
  return { slots, etag: result.blob.etag };
}

function writeDay(date, slots, etag) {
  return put(pathFor(date), JSON.stringify({ slots }), {
    access: "private", contentType: "application/json",
    allowOverwrite: Boolean(etag), ...(etag ? { ifMatch: etag } : {})
  });
}

async function dayChanged(error, date, etag) {
  // A concurrent first write may be reported as a duplicate instead of an ETag mismatch.
  return error instanceof BlobPreconditionFailedError ||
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
      const { slots, etag } = await readDay(date);
      const slot = slots.find((item) => item.time === time);
      if (slot?.reservation?.requestId === requestId) {
        return json({ date, time, service: slot.reservation.service });
      }
      if (slot?.status !== "available" || !isFuture(date, time)) {
        return json({ slots: publicSlots(date, slots) }, 409);
      }
      slot.status = "booked";
      slot.reservation = { id: randomUUID(), requestId, name, phone, service, createdAt: new Date().toISOString() };
      try {
        await writeDay(date, slots, etag);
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
      if (slot.status === "booked") updated.set(slot.time, slot);
    }
    const sorted = [...updated.values()].sort((a, b) => a.time.localeCompare(b.time));
    let result;
    try {
      result = await writeDay(date, sorted, current.etag);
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
