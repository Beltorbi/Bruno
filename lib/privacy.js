const madridDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short" });

// Días que se guardan el nombre y el teléfono después de la cita.
// Pasado ese plazo se borran; el servicio, el importe y el cobro se quedan para las estadísticas.
export const retentionDays = 7;

export function personalDataExpired(date, now = new Date()) {
  const today = new Date(madridDate.format(now) + "T00:00:00Z");
  today.setUTCDate(today.getUTCDate() - retentionDays);
  return date <= today.toISOString().slice(0, 10);
}

// Quita nombre y teléfono de las citas y cancelaciones del día. Devuelve true si ha cambiado algo.
export function erasePersonalData(day) {
  let changed = false;
  const clean = (item) => {
    if (!item) return;
    if (item.name || item.phone) changed = true;
    if ("name" in item || "phone" in item) {
      item.name = "";
      item.phone = "";
    }
  };
  for (const booking of day.bookings ?? []) clean(booking.reservation);
  for (const cancellation of day.cancellations ?? []) clean(cancellation);
  return changed;
}
