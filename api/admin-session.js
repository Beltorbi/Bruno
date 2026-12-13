import { adminConfigured, allowLoginAttempt, endSession, hasSession, passwordMatches, sameOrigin, startSession } from "../lib/admin-session.js";

function reply(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export function GET(request) {
  return hasSession(request) ? reply({ authenticated: true }) : reply({ error: "Inicia sesión." }, 401);
}

export async function POST(request) {
  if (!sameOrigin(request)) return reply({ error: "Origen no permitido." }, 403);
  if (!adminConfigured()) return reply({ error: "El acceso de administración no está configurado." }, 503);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply({ error: "Solicitud inválida." }, 400);
  let body;
  try { body = await request.json(); } catch { return reply({ error: "Solicitud inválida." }, 400); }
  try {
    if (!await allowLoginAttempt(request)) {
      return reply({ error: "Demasiados intentos. Prueba de nuevo en unos minutos." }, 429, { "Retry-After": "900" });
    }
  } catch {
    return reply({ error: "El acceso no está disponible en este momento." }, 503);
  }
  if (!passwordMatches(body?.password)) return reply({ error: "Contraseña incorrecta." }, 401);
  return reply({ authenticated: true }, 200, { "Set-Cookie": startSession() });
}

export function DELETE(request) {
  if (!sameOrigin(request)) return reply({ error: "Origen no permitido." }, 403);
  return reply({ authenticated: false }, 200, { "Set-Cookie": endSession() });
}
