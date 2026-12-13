import { get, put } from "@vercel/blob";

const configPath = "business/settings.json";
export const defaultHours = Array.from({ length: 7 }, (_, day) =>
  [0, 5, 6].includes(day) ? [{ start: 600, end: 1260 }] : []);
const defaults = {
  interval: 15,
  hours: defaultHours,
  services: [
    { id: "corte", name: "Corte de pelo", cents: 1000, duration: 45, active: true, visible: true },
    { id: "cejas", name: "Corte de pelo + cejas", cents: 1000, duration: 45, active: true, visible: true },
    { id: "barba", name: "Corte de pelo + barba", cents: 1100, duration: 45, active: true, visible: true }
  ]
};

export async function readConfig() {
  const blob = await get(configPath, { access: "private", useCache: false });
  if (!blob) return { ...structuredClone(defaults), version: null };
  const version = blob.blob.etag?.replace(/^W\//, "");
  if (!version) throw new Error("Missing configuration version");
  return { ...await new Response(blob.stream).json(), version };
}

export function writeConfig({ version, ...config }) {
  return put(configPath, JSON.stringify(config), {
    access: "private", contentType: "application/json",
    allowOverwrite: version !== null, ...(version !== null ? { ifMatch: version } : {})
  });
}

export const publicServices = (config) => config.services.filter((service) => service.active && service.visible);
export const priceLabel = (cents) => (cents / 100).toLocaleString("es-ES", {
  minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2
}) + " €";

export function serviceSnapshot(service) {
  return {
    id: service.id, name: service.name, duration: service.duration,
    cents: service.cents, price: priceLabel(service.cents)
  };
}

export function historicalService(service) {
  const oldPrice = Number.parseFloat(String(service.price ?? "").replace(",", "."));
  const cents = service.cents ?? (Number.isFinite(oldPrice) ? Math.round(oldPrice * 100) : 0);
  return { ...service, cents, duration: service.duration ?? 45, price: service.price ?? priceLabel(cents) };
}
