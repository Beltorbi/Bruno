const byId = (id) => document.getElementById(id);
const login = byId("login");
const logout = byId("logout");
const statusMessage = byId("status");
const agenda = byId("agenda");
const monthDays = byId("month-days");
const selectedDay = byId("selected-day");
const dialog = byId("delete-dialog");
const previous = byId("previous-month");
const next = byId("next-month");
const madridDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short" });
const headings = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", dateStyle: "full" });
const monthFormat = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", month: "long", year: "numeric" });
const today = madridDate.format(new Date());
let month = new Date(today.slice(0, 7) + "-01T00:00:00Z");
let selection = "";
let monthRequest = 0;
let dayRequest = 0;
let monthSummary = [];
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
  monthRequest++;
  dayRequest++;
  monthDays.replaceChildren();
  selectedDay.replaceChildren();
  agenda.hidden = logout.hidden = true;
  login.hidden = false;
  statusMessage.textContent = message;
  byId("password").focus();
}

function renderSlot(day, slot) {
  const card = byId("slot-template").content.firstElementChild.cloneNode(true);
  const { appointment, time } = slot;
  card.querySelector(".slot-time").textContent = time;
  card.querySelector(".slot-state").textContent = "Reservada";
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
  const bookings = day.slots.filter(({ appointment }) => appointment);
  card.querySelector(".slots").append(...bookings.map((slot) => renderSlot(day, slot)));
  card.querySelector(".empty-bookings").hidden = bookings.length > 0;
  const openingHours = (day.openings ?? []).map(({ start, end }) => start + "–" + end);
  card.querySelector(".opening-hours").textContent = openingHours.length ? "Horario publicado: " + openingHours.join(", ") : "";
  const labels = { booked: "reservada", blocked: "bloqueada", overlap: "se solapa con una reserva", available: "disponible" };
  for (const { time, status } of day.slots) {
    const cell = document.createElement("span");
    cell.className = "start-time";
    cell.dataset.available = String(status === "available");
    cell.textContent = time;
    cell.title = labels[status];
    cell.setAttribute("aria-label", time + ", " + labels[status]);
    card.querySelector(".start-times").append(cell);
  }
  const blocks = day.blocks ?? [];
  card.querySelector(".empty-blocks").hidden = blocks.length > 0;
  for (const { id, start, end } of blocks) {
    const row = document.createElement("li");
    const range = document.createElement("span");
    range.textContent = start + "–" + end;
    const unblock = document.createElement("button");
    unblock.type = "button";
    unblock.className = "button secondary";
    unblock.textContent = "Desbloquear tramo";
    unblock.setAttribute("aria-label", "Desbloquear tramo de " + start + " a " + end);
    unblock.addEventListener("click", () => updateDay(day, { action: "unblock-range", blockId: id }, unblock));
    row.append(range, unblock);
    card.querySelector(".blocked-ranges").append(row);
  }
  for (const form of card.querySelectorAll(".range-form")) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const { start, end } = form.elements;
      updateDay(day, { action: form.dataset.action, start: start.value, end: end.value }, form.querySelector("button"));
    });
  }
  return card;
}

function renderCalendar() {
  const cells = [];
  for (let i = 0; i < (month.getUTCDay() + 6) % 7; i++) {
    const blank = document.createElement("span");
    blank.setAttribute("aria-hidden", "true");
    cells.push(blank);
  }
  for (const day of monthSummary) {
    const date = document.createElement("button");
    date.type = "button";
    date.className = "month-date";
    date.dataset.date = day.date;
    date.dataset.state = day.dayBlocked ? "blocked" : day.available ? "open" : "closed";
    date.setAttribute("aria-pressed", String(selection === day.date));
    if (day.date === today) date.setAttribute("aria-current", "date");
    const when = headings.format(new Date(day.date + "T00:00:00Z"));
    const state = day.dayBlocked ? "día bloqueado" : day.available ? "con horas disponibles" : "sin horas disponibles";
    date.setAttribute("aria-label", `${when}, ${day.bookings} reservas, ${state}`);
    const number = document.createElement("strong");
    number.textContent = String(Number(day.date.slice(-2)));
    date.append(number);
    if (day.bookings) {
      const count = document.createElement("span");
      count.className = "month-count";
      count.textContent = `${day.bookings} cita${day.bookings === 1 ? "" : "s"}`;
      date.append(count);
    }
    date.addEventListener("click", () => loadDay(day.date, true));
    cells.push(date);
  }
  monthDays.replaceChildren(...cells);
}

async function loadMonth() {
  const id = ++monthRequest;
  ++dayRequest;
  selection = "";
  monthSummary = [];
  byId("month-title").textContent = monthFormat.format(month);
  selectedDay.replaceChildren();
  monthDays.replaceChildren();
  statusMessage.textContent = "Consultando el calendario…";
  try {
    const result = await api("/api/reservas?admin=1&month=" + month.toISOString().slice(0, 7));
    if (id !== monthRequest) return;
    monthSummary = result.days;
    renderCalendar();
    statusMessage.textContent = "";
  } catch (error) {
    if (id !== monthRequest) return;
    if (error.status === 401) showLogin("Inicia sesión para consultar la agenda.");
    else statusMessage.textContent = error.message;
  }
}

async function loadDay(date, moveFocus = false, message = "") {
  if (saving && moveFocus) return;
  const id = ++dayRequest;
  selection = date;
  for (const button of monthDays.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.date === date));
  }
  selectedDay.replaceChildren();
  statusMessage.textContent = "Consultando las horas…";
  try {
    const day = await api("/api/reservas?admin=1&date=" + date);
    if (id !== dayRequest) return;
    const card = renderDay(day);
    selectedDay.replaceChildren(card);
    statusMessage.textContent = message;
    if (moveFocus) card.querySelector("h3").focus();
  } catch (error) {
    if (id !== dayRequest) return;
    if (error.status === 401) showLogin("Tu sesión ha caducado. Vuelve a entrar.");
    else statusMessage.textContent = error.message;
  }
}

function refreshDaySummary(day) {
  monthSummary = monthSummary.map((item) => item.date === day.date ? {
    date: day.date, dayBlocked: day.dayBlocked,
    bookings: day.slots.filter(({ status }) => status === "booked").length,
    available: day.dayBlocked ? 0 : day.slots.filter(({ status }) => status === "available").length
  } : item);
  renderCalendar();
}

async function updateDay(day, action, button) {
  if (saving || agenda.hidden) return;
  saving = true;
  previous.disabled = next.disabled = logout.disabled = true;
  if (button) button.disabled = true;
  try {
    const updated = await api("/api/reservas", "PUT", { ...action, date: day.date, version: day.version });
    const replacement = renderDay(updated);
    selectedDay.replaceChildren(replacement);
    refreshDaySummary(updated);
    replacement.querySelector("h3").focus({ preventScroll: true });
    statusMessage.textContent = action.action === "delete-booking" ? "Cita borrada." : "Agenda actualizada.";
  } catch (error) {
    if (error.status === 401) showLogin("Tu sesión ha caducado. Vuelve a entrar.");
    else if (error.status === 409) await loadDay(day.date, false, error.message);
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
    month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + direction, 1));
    loadMonth();
  });
}

function openAgenda() {
  login.hidden = true;
  agenda.hidden = logout.hidden = false;
  loadMonth();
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
