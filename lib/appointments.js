import { historicalService } from "./business-config.js";
import { minutesOf, timeOf } from "./availability.js";

export const madridDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short" });
export const paymentMethods = ["cash", "bizum", "other"];

export function adminAppointment(date, { time, reservation }) {
  const { id, name, phone, status = "confirmed", payment = null } = reservation;
  const service = historicalService(reservation.service);
  return { date, time, end: timeOf(minutesOf(time) + service.duration), id, name, phone, status, payment, service };
}

export function cancelledAppointment(date, item) {
  return adminAppointment(date, { time: item.time, reservation: {
    id: item.id, name: item.name ?? "", phone: item.phone ?? "", service: item.service, status: "cancelled"
  } });
}

export function readPayment(change, previous) {
  const { cents, method, pending } = change;
  if (!Number.isInteger(cents) || cents < 0 || cents > 10000000 ||
      typeof pending !== "boolean" || (!pending && !paymentMethods.includes(method))) return null;
  return { cents, method: pending ? null : method, paidOn: pending ? null : previous?.paidOn ?? madridDate.format(new Date()) };
}
