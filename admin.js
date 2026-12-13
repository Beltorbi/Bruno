const byId = (id) => document.getElementById(id);
const login = byId("login");
const logout = byId("logout");
const statusMessage = byId("status");
const agenda = byId("agenda");
const days = byId("week-days");
const dialog = byId("delete-dialog");
const previous = byId("previous-week");
const next = byId("next-week");
const dayMs = 86400000;
const madridDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short" });
const headings = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", dateStyle: "full" });
const shortDate = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const today = Date.parse(madridDate.format(new Date()) + "T00:00:00Z");
const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * dayMs;
const dayKey = (timestamp) => new Date(timestamp).toISOString().slice(0, 10);
let week = monday;
let refreshId = 0;
let pendingDelete;
let saving = false;

async function api(url, method = "GET", data) {
  const response = await fetch(url, {
    method, cache: "no-store",
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {})
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error ?? "No se pudo completar la solicitud.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function showLogin(message = "") {
  refreshId++;
  days.replaceChildren();
  agenda.hidden = logout.hidden = true;
  login.hidden = false;
  statusMessage.textContent = message;
  byId("password").focus();
}

function renderSlot(day, slot) {
  const card = byId("slot-template").content.firstElementChild.cloneNode(true);
  const { appointment, time, status } = slot;
  const blocked = status === "blocked" || slot.blockedWhenFreed;
  const toggle = card.querySelector(".slot-toggle");
  card.querySelector(".slot-time").textContent = time;
  card.querySelector(".slot-state").textContent = appointment
    ? (blocked ? "Reservada · bloqueada al liberar" : "Reservada")
    : (blocked || day.dayBlocked ? "Bloqueada" : "Disponible");
  if (appointment) {
    card.querySelector(".slot-service").textContent = appointment.service;
    card.querySelector(".slot-customer").textContent = [appointment.name, appointment.phone].filter(Boolean).join(" · ");
    const deleteButton = card.querySelector(".slot-delete");
    deleteButton.hidden = false;
    deleteButton.addEventListener("click", () => {
      pendingDelete = { day, time, appointmentId: appointment.id };
      byId("delete-description").textContent = appointment.name + " · " +
        headings.format(new Date(day.date + "T00:00:00Z")) + " · " + time;
      dialog.returnValue = "";
      dialog.showModal();
    });
  }
  toggle.textContent = blocked ? "Desbloquear hora" : "Bloquear hora";
  toggle.addEventListener("click", () => updateDay(day, { action: "block-time", time, blocked: !blocked }, toggle));
  return card;
}

function renderDay(day) {
  const card = byId("day-template").content.firstElementChild.cloneNode(true);
  card.dataset.date = day.date;
  const title = card.querySelector("h3");
  const date = headings.format(new Date(day.date + "T00:00:00Z"));
  title.textContent = date[0].toUpperCase() + date.slice(1);
  title.tabIndex = -1;
  card.querySelector(".day-note").textContent = day.dayBlocked ? "Día bloqueado" :
    day.slots.length ? "" : "Sin horas publicadas";
  const toggle = card.querySelector(".day-toggle");
  toggle.textContent = day.dayBlocked ? "Desbloquear día" : "Bloquear día";
  toggle.addEventListener("click", () => updateDay(day, { action: "block-day", blocked: !day.dayBlocked }, toggle));
  card.querySelector(".slots").append(...day.slots.map((slot) => renderSlot(day, slot)));
  const form = card.querySelector(".publish");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const times = form.elements.times.value.trim().split(/[\s,;]+/).filter(Boolean);
    updateDay(day, { action: "publish", times }, form.querySelector("button"));
  });
  return card;
}

async function loadWeek(message = "") {
  const id = ++refreshId;
  byId("week-title").textContent = shortDate.formatRange(new Date(week), new Date(week + 6 * dayMs));
  days.replaceChildren();
  statusMessage.textContent = "Consultando la agenda…";
  try {
    const result = await api("/api/reservas?admin=1&week=" + dayKey(week));
    if (id !== refreshId) return;
    days.replaceChildren(...result.days.map(renderDay));
    statusMessage.textContent = message;
  } catch (error) {
    if (id !== refreshId) return;
    if (error.status === 401) showLogin("Inicia sesión para consultar la agenda.");
    else statusMessage.textContent = error.message;
  }
}

async function updateDay(day, action, button) {
  if (saving || agenda.hidden) return;
  saving = true;
  previous.disabled = next.disabled = logout.disabled = true;
  if (button) button.disabled = true;
  try {
    const updated = await api("/api/reservas", "PUT", { ...action, date: day.date, version: day.version });
    const replacement = renderDay(updated);
    days.querySelector(`[data-date="${day.date}"]`)?.replaceWith(replacement);
    replacement.querySelector("h3").focus({ preventScroll: true });
    statusMessage.textContent = action.action === "delete-booking" ? "Cita borrada." : "Agenda actualizada.";
  } catch (error) {
    if (error.status === 401) showLogin("Tu sesión ha caducado. Vuelve a entrar.");
    else if (error.status === 409) await loadWeek(error.message);
    else statusMessage.textContent = error.message;
  } finally {
    saving = false;
    previous.disabled = next.disabled = logout.disabled = false;
    if (button) button.disabled = false;
  }
}

dialog.addEventListener("close", () => {
  const selected = pendingDelete;
  pendingDelete = null;
  if (dialog.returnValue === "delete" && selected) {
    updateDay(selected.day, { action: "delete-booking", time: selected.time, appointmentId: selected.appointmentId });
  }
});

for (const [button, direction] of [[previous, -1], [next, 1]]) {
  button.addEventListener("click", () => {
    week += direction * 7 * dayMs;
    loadWeek();
  });
}

function openAgenda() {
  login.hidden = true;
  agenda.hidden = logout.hidden = false;
  loadWeek();
}

login.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = login.querySelector("button");
  const password = byId("password");
  button.disabled = true;
  try {
    await api("/api/admin-session", "POST", { password: password.value });
    openAgenda();
  } catch (error) {
    statusMessage.textContent = error.message;
    password.focus();
  } finally {
    password.value = "";
    button.disabled = false;
  }
});

logout.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    await api("/api/admin-session", "DELETE");
    showLogin("Sesión cerrada.");
  } catch (error) {
    statusMessage.textContent = error.message;
  } finally {
    logout.disabled = false;
  }
});

api("/api/admin-session").then(openAgenda).catch((error) =>
  showLogin(error.status === 401 ? "" : error.message));
