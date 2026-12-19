const byId = (id) => document.getElementById(id);
const storageKey = "bs-barber-citas";
const route = "#mis-citas";
const linkPattern = /^#mis-citas\?date=(\d{4}-\d{2}-\d{2})&key=([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;
const dateFormat = new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeZone: "UTC" });
const appointments = byId("mis-citas");
const statusMessage = byId("appointments-status");
const list = byId("appointment-list");
const dialog = byId("cancel-dialog");
const cancelButton = byId("cancel-submit");
const menuButton = byId("menu-button");
const navigation = byId("main-nav");
let pendingCancellation;
let refreshId = 0;
const references = new Map();

function readReferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    for (const { date, requestId } of saved) {
      if (linkPattern.test(route + "?date=" + date + "&key=" + requestId)) {
        references.set(requestId, { date, requestId });
      }
    }
  } catch {
    // The private link still works when browser storage is unavailable.
  }
}

function remember(reference) {
  references.set(reference.requestId, reference);
  try {
    localStorage.setItem(storageKey, JSON.stringify([...references.values()]));
  } catch {
    // Keep the access in memory for the current page.
  }
}

function forget(reference) {
  references.delete(reference.requestId);
  try {
    localStorage.setItem(storageKey, JSON.stringify([...references.values()]));
  } catch {
    // Nothing else to clean.
  }
}

function privateLink({ date, requestId }) {
  const link = new URL(location.href);
  link.hash = route.slice(1) + "?date=" + date + "&key=" + requestId;
  return link.href;
}

function dateLabel({ date, time }) {
  const text = dateFormat.format(new Date(date + "T12:00:00Z"));
  return text[0].toUpperCase() + text.slice(1) + " · " + time;
}

async function manage(action, reference) {
  const response = await fetch("/api/reservas", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...reference })
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "No se pudo consultar la cita.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function makeCard({ appointment, reference }) {
  const card = byId("appointment-card").content.firstElementChild.cloneNode(true);
  card.querySelector("h3").textContent = appointment.service.name;
  card.querySelector(".appointment-when").textContent = dateLabel(appointment);
  card.querySelector(".booking-price").textContent = appointment.service.price;
  const badge = card.querySelector(".appointment-badge");
  badge.dataset.status = appointment.status;
  badge.textContent = { confirmed: "Confirmada", cancelled: "Cancelada", past: "Pasada" }[appointment.status];
  const button = card.querySelector("button");
  button.hidden = appointment.status !== "confirmed";
  button.addEventListener("click", () => {
    pendingCancellation = reference;
    byId("cancel-when").textContent = dateLabel(appointment);
    byId("cancel-error").textContent = "";
    dialog.showModal();
  });
  const deviceAccess = card.querySelector(".booking-device-access");
  deviceAccess.hidden = appointment.status !== "confirmed";
  const input = deviceAccess.querySelector("input");
  const feedback = deviceAccess.querySelector(".booking-copy-status");
  deviceAccess.addEventListener("toggle", () => {
    if (deviceAccess.open) input.value = privateLink(reference);
    else feedback.textContent = "";
  });
  deviceAccess.querySelector("button").addEventListener("click", async () => {
    input.value = privateLink(reference);
    try {
      await navigator.clipboard.writeText(input.value);
      feedback.textContent = "Enlace copiado.";
    } catch {
      input.focus();
      input.select();
      feedback.textContent = "El enlace está seleccionado para copiarlo.";
    }
  });
  return card;
}

function appendGroup(title, entries) {
  if (!entries.length) return;
  const heading = document.createElement("h2");
  heading.className = "appointments-group";
  heading.textContent = title;
  list.append(heading, ...entries.map(makeCard));
}

async function refreshAppointments(message = "") {
  const refresh = ++refreshId;
  list.replaceChildren();
  byId("appointments-empty").hidden = references.size > 0;
  statusMessage.textContent = references.size ? "Consultando tus citas…" : "";
  const checked = [...references.values()];
  const entries = await Promise.allSettled(checked.map(async (reference) => ({
    reference, appointment: await manage("lookup", reference)
  })));
  if (refresh !== refreshId) return;
  // Una cita que ya no existe en la agenda (por ejemplo, datos de prueba borrados) se olvida en este navegador.
  entries.forEach((entry, index) => {
    if (entry.status === "rejected" && entry.reason.status === 404) forget(checked[index]);
  });
  byId("appointments-empty").hidden = references.size > 0;
  const results = entries.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : []);
  const timestamp = ({ appointment }) => appointment.date + "T" + appointment.time;
  results.sort((a, b) => timestamp(a).localeCompare(timestamp(b)));
  const upcoming = results.filter(({ appointment }) => appointment.status === "confirmed");
  const history = results.filter(({ appointment }) => appointment.status !== "confirmed").reverse();
  appendGroup(upcoming.length === 1 ? "Próxima cita" : "Próximas citas", upcoming);
  appendGroup("Historial", history);
  const failed = entries.filter((entry) => entry.status === "rejected" && entry.reason.status !== 404);
  const fetchMessage = failed.length ? failed[0].reason.message : "";
  statusMessage.textContent = [message, fetchMessage].filter(Boolean).join(" ");
  byId("appointments-retry").hidden = failed.length === 0;
}

function closeMenu() {
  menuButton.setAttribute("aria-expanded", "false");
}

function openRoute() {
  const match = location.hash.match(linkPattern);
  if (match) {
    remember({ date: match[1], requestId: match[2] });
    history.replaceState(null, "", route);
  }
  const active = location.hash === route;
  document.body.classList.toggle("show-appointments", active);
  appointments.hidden = !active;
  const navLink = byId("nav-appointments");
  if (active) {
    navLink.setAttribute("aria-current", "page");
    byId("appointments-title").focus({ preventScroll: true });
    window.scrollTo(0, 0);
    refreshAppointments();
  } else {
    navLink.removeAttribute("aria-current");
    refreshId++;
    const anchor = byId(location.hash.slice(1));
    if (anchor) anchor.scrollIntoView();
  }
  closeMenu();
}

menuButton.addEventListener("click", () => {
  const expanded = menuButton.getAttribute("aria-expanded") === "true";
  menuButton.setAttribute("aria-expanded", String(!expanded));
});
navigation.addEventListener("click", (event) => {
  if (event.target.closest("a")) closeMenu();
});
navigation.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeMenu();
    menuButton.focus();
  }
});
window.addEventListener("hashchange", openRoute);
window.addEventListener("storage", (event) => {
  if (event.key === storageKey && !appointments.hidden) {
    readReferences();
    refreshAppointments();
  }
});
document.addEventListener("booking-confirmed", ({ detail }) => {
  remember(detail);
});
byId("appointments-retry").addEventListener("click", () => refreshAppointments());
byId("cancel-keep").addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", (event) => {
  if (cancelButton.disabled) event.preventDefault();
});
cancelButton.addEventListener("click", async () => {
  const reference = pendingCancellation;
  if (!reference || cancelButton.disabled) return;
  cancelButton.disabled = true;
  byId("cancel-keep").disabled = true;
  byId("cancel-error").textContent = "";
  try {
    await manage("cancel", reference);
    dialog.close();
    document.dispatchEvent(new CustomEvent("booking-cancelled", { detail: reference }));
    await refreshAppointments("✓ Cita cancelada");
    byId("appointments-title").focus({ preventScroll: true });
  } catch (error) {
    byId("cancel-error").textContent = error.message;
  } finally {
    cancelButton.disabled = false;
    byId("cancel-keep").disabled = false;
  }
});

readReferences();
if (location.hash.startsWith(route)) openRoute();
