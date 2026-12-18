import { get, list, put } from "@vercel/blob";
import { erasePersonalData, personalDataExpired, retentionDays } from "../lib/privacy.js";

// Vercel llama a esta ruta una vez al día (ver "crons" en vercel.json).
// Borra el nombre y el teléfono de las citas que pasaron hace más de `retentionDays` días.
// Solo borra datos que ya tocaba borrar, así que no pasa nada si alguien la abre a mano.
const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") !== `Bearer ${secret}`) {
    return reply({ error: "No autorizado." }, 401);
  }
  try {
    const expired = [];
    let cursor;
    do {
      const page = await list({ prefix: "agenda/", cursor });
      for (const { pathname } of page.blobs) {
        const date = pathname.slice(7, 17);
        if (pathname === `agenda/${date}.json` && personalDataExpired(date)) expired.push(pathname);
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);

    let cleaned = 0;
    for (const pathname of expired) {
      const blob = await get(pathname, { access: "private", useCache: false });
      if (!blob) continue;
      const day = await new Response(blob.stream).json();
      if (!erasePersonalData(day)) continue;
      const etag = blob.blob.etag?.replace(/^W\//, "");
      try {
        await put(pathname, JSON.stringify(day), {
          access: "private", contentType: "application/json", allowOverwrite: true, ...(etag ? { ifMatch: etag } : {})
        });
        cleaned += 1;
      } catch {
        // El día cambió mientras tanto: se limpiará en la próxima pasada.
      }
    }
    return reply({ retentionDays, checked: expired.length, cleaned });
  } catch {
    return reply({ error: "No se pudo completar la limpieza." }, 503);
  }
}
