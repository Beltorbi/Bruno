import { get, list } from "@vercel/blob";
import { hasSession, sameOrigin } from "../lib/admin-session.js";
import { adminAppointment, madridDate } from "../lib/appointments.js";
import { normalizeSchedule } from "../lib/availability.js";
import { erasePersonalData, personalDataExpired } from "../lib/privacy.js";
import { publicServices, readConfig, serviceSnapshot, writeConfig } from "../lib/business-config.js";

const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = 86400000;

async function report(from, through, dashboard) {
  const paths = [];
  let cursor;
  do {
    const page = await list({ prefix: "agenda/", cursor });
    for (const { pathname } of page.blobs) {
      const date = pathname.slice(7, 17);
      if (pathname === `agenda/${date}.json` && datePattern.test(date)) paths.push({ pathname, date });
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  const today = madridDate.format(new Date());
  const appointments = [];
  const upcoming = [];
  const unpaid = [];
  for (let offset = 0; offset < paths.length; offset += 12) {
    await Promise.all(paths.slice(offset, offset + 12).map(async ({ pathname, date }) => {
      const blob = await get(pathname, { access: "private", useCache: false });
      if (!blob) return;
      const day = normalizeSchedule(date, await new Response(blob.stream).json());
      if (personalDataExpired(date)) erasePersonalData(day);
      for (const item of day.bookings) {
        const row = adminAppointment(date, item);
        const paidOn = row.payment?.paidOn;
        if ((date >= from && date <= through) || (paidOn >= from && paidOn <= through)) {
          const { name, phone, ...accounting } = row;
          appointments.push(accounting);
        }
        if (dashboard && date >= today && row.status === "confirmed") {
          upcoming.push({ date, time: row.time, end: row.end, name: row.name, service: row.service.name });
        }
        if (dashboard && row.status === "completed" && row.payment && !paidOn) {
          const { phone, ...balance } = row;
          unpaid.push(balance);
        }
      }
    }));
  }
  appointments.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  upcoming.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  unpaid.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { appointments, upcoming: upcoming.slice(0, 8), unpaid, today };
}

export async function GET(request) {
  const query = new URL(request.url).searchParams;
  const privateView = query.has("admin");
  if (privateView && !hasSession(request)) return reply({ error: "Inicia sesión." }, 401);
  try {
    if (query.get("admin") === "report") {
      const from = query.get("from") ?? "";
      const through = query.get("through") ?? "";
      const span = (Date.parse(through) - Date.parse(from)) / dayMs;
      if (!datePattern.test(from) || !datePattern.test(through) || !Number.isFinite(span) || span < 0 || span > 735) {
        return reply({ error: "Periodo inválido." }, 400);
      }
      return reply(await report(from, through, query.get("dashboard") === "1"));
    }
    const config = await readConfig();
    return reply(privateView ? config : {
      interval: config.interval, hours: config.hours,
      services: publicServices(config).map(serviceSnapshot)
    });
  } catch {
    return reply({ error: "No se pudo consultar la información del negocio." }, 503);
  }
}

function validConfig(body) {
  return body && [5, 10, 15, 20, 30, 45, 60].includes(body.interval) &&
    (body.version === null || typeof body.version === "string") &&
    Array.isArray(body.hours) && body.hours.length === 7 &&
    body.hours.every((ranges) => Array.isArray(ranges) && ranges.length <= 1 && ranges.every(({ start, end } = {}) =>
      Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= 1440 && end > start)) &&
    Array.isArray(body.services) && body.services.length <= 50 &&
    body.services.every((item) => item && typeof item.id === "string" && /^[a-z0-9-]{1,60}$/.test(item.id) &&
      typeof item.name === "string" && item.name.trim().length > 0 && item.name.trim().length <= 80 &&
      Number.isInteger(item.cents) && item.cents >= 0 && item.cents <= 10000000 &&
      Number.isInteger(item.duration) && item.duration >= 5 && item.duration <= 480 &&
      typeof item.active === "boolean" && typeof item.visible === "boolean") &&
    new Set(body.services.map(({ id }) => id)).size === body.services.length;
}

export async function PUT(request) {
  if (!hasSession(request)) return reply({ error: "Inicia sesión." }, 401);
  if (!sameOrigin(request)) return reply({ error: "Origen no permitido." }, 403);
  let body;
  try {
    const raw = await request.text();
    body = raw.length <= 20000 ? JSON.parse(raw) : null;
    if (!validConfig(body)) return reply({ error: "Revisa los horarios, precios y duraciones." }, 400);
  } catch { return reply({ error: "Configuración inválida." }, 400); }
  try {
    const current = await readConfig();
    if (body.version !== current.version) return reply({ error: "La configuración cambió. Vuelve a cargarla." }, 409);
    const { hours, interval, version } = body;
    const services = body.services.map(({ id, name, cents, duration, active, visible }) =>
      ({ id, name: name.trim(), cents, duration, active, visible }));
    try {
      const saved = await writeConfig({ hours, interval, services, version });
      return reply({ hours, interval, services, version: saved.etag?.replace(/^W\//, "") });
    } catch (error) {
      if ((await readConfig()).version !== version) return reply({ error: "La configuración cambió. Vuelve a cargarla." }, 409);
      throw error;
    }
  } catch {
    return reply({ error: "No se pudo guardar la configuración." }, 503);
  }
}
