import { byId, el, button, money, states, methods, rangeFor, renderDashboard, renderIncome, dataTable, movementsCsv } from "./admin-reports.js";

const views = new Map([
  ["resumen", ["Resumen", "dashboard"]], ["citas", ["Citas", "agenda"]],
  ["disponibilidad", ["Disponibilidad", "agenda"]], ["ingresos", ["Ingresos", "income"]],
  ["servicios", ["Servicios", "services"]]
]);
const statusMessage = byId("status");
const login = byId("login");
const logout = byId("logout");
const editor = byId("editor");
const monthDays = byId("month-days");
const selectedDay = byId("selected-day");
const local = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short" });
const headings = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", dateStyle: "full" });
const months = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", month: "long", year: "numeric" });
const today = local.format(new Date());
const asDate = (key) => new Date(key + "T00:00:00Z");
const minute = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (value) => String(Math.floor(value / 60)).padStart(2, "0") + ":" + String(value % 60).padStart(2, "0");
const labels = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const weekOrder = [1, 2, 3, 4, 5, 6, 0];
let view = "resumen";
let session = false;
let revision = 0;
let dayRevision = 0;
let selection = today;
let month = asDate(today.slice(0, 7) + "-01");
let monthSummary = [];
let currentDay;
let config;
let saving = false;
let appointmentFilter = "all";
let editorSubmit;
let quickAction;
let period = "month";
let periodShift = 0;
let exportedRows = [];

async function api(url, method = "GET", data) {
  const response = await fetch(url, {
    method, cache: "no-store",
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {})
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error ?? "No se pudo completar la solicitud.");
    error.status = response.status;
    if (Array.isArray(result.affected)) error.affected = result.affected;
    throw error;
  }
  return result;
}

function showLogin(message = "") {
  session = false;
  revision++;
  dayRevision++;
  currentDay = config = null;
  clearContactNotice();
  if (editor.open) editor.close();
  for (const [, id] of views.values()) byId(id).hidden = true;
  for (const id of ["month-days", "selected-day", "dashboard-upcoming", "dashboard-unpaid", "dashboard-unpaid-total", "income-movements", "regular-days", "service-list", "editor-fields"]) {
    byId(id).replaceChildren();
  }
  byId("editor-context").textContent = "";
  byId("admin-nav").hidden = logout.hidden = byId("dashboard-date").hidden = true;
  byId("page-title").textContent = "Administración";
  login.hidden = false;
  statusMessage.textContent = message;
  byId("password").focus();
}

function showError(error) {
  if (error.status === 401) showLogin("Tu sesión no está activa. Vuelve a entrar.");
  else statusMessage.textContent = error.message;
}

async function getConfig() {
  return api("/api/negocio?admin=1");
}

async function saveConfig(next) {
  try {
    config = await api("/api/negocio", "PUT", next);
    statusMessage.textContent = "Configuración guardada.";
  } catch (error) {
    if (error.status === 409) config = await getConfig();
    throw error;
  }
}

async function fetchReport(from, through, dashboard = false) {
  return api(`/api/negocio?admin=report&from=${from}&through=${through}&dashboard=${dashboard ? 1 : 0}`);
}

async function loadDashboard(id) {
  const week = rangeFor(today, "week");
  const monthRange = rangeFor(today, "month");
  const report = await fetchReport([week.start, monthRange.start].sort()[0],
    [week.end, monthRange.end].sort().at(-1), true);
  if (id !== revision) return;
  renderDashboard(report, today, (row) => openPayment(row, null));
}

async function loadIncome(id) {
  const range = rangeFor(today, period, periodShift);
  const before = rangeFor(today, period, periodShift - 1);
  byId("period-title").textContent = range.label;
  byId("period-next").disabled = periodShift === 0;
  byId("export-income").disabled = true;
  for (const control of document.querySelectorAll("[data-period]")) {
    control.setAttribute("aria-pressed", String(control.dataset.period === period));
  }
  const report = await fetchReport(before.start, range.end);
  if (id !== revision) return;
  exportedRows = renderIncome(report, range, before, (row) => openPayment(row, null));
  byId("export-income").disabled = !exportedRows.length;
}

function renderCalendar() {
  const cells = [];
  for (let i = 0; i < (month.getUTCDay() + 6) % 7; i++) cells.push(el("span"));
  for (const day of monthSummary) {
    const date = button(undefined, () => loadDay(day.date, true), "month-date");
    date.dataset.state = day.dayBlocked ? "blocked" : day.available ? "open" : "closed";
    date.setAttribute("aria-pressed", String(selection === day.date));
    if (day.date === today) date.setAttribute("aria-current", "date");
    const state = day.dayBlocked ? "bloqueado" : day.available ? "con horas disponibles" : "sin horas disponibles";
    date.setAttribute("aria-label", `${headings.format(asDate(day.date))}, ${day.bookings} citas por atender, ${state}`);
    date.append(el("strong", Number(day.date.slice(-2))));
    if (day.bookings) date.append(el("span", day.bookings + (day.bookings === 1 ? " cita" : " citas"), "month-count"));
    cells.push(date);
  }
  monthDays.replaceChildren(...cells);
}

async function loadMonth(id) {
  byId("month-title").textContent = months.format(month);
  monthDays.replaceChildren();
  selectedDay.replaceChildren();
  const result = await api("/api/reservas?admin=1&month=" + month.toISOString().slice(0, 7));
  if (id !== revision) return;
  monthSummary = result.days;
  renderCalendar();
  if (monthSummary.some((item) => item.date === selection)) await loadDay(selection);
}

async function loadDay(date, focus = false) {
  if (saving && focus) return;
  const id = ++dayRevision;
  const page = revision;
  selection = date;
  currentDay = null;
  renderCalendar();
  selectedDay.replaceChildren();
  try {
    const day = await api("/api/reservas?admin=1&date=" + date);
    if (id !== dayRevision || page !== revision) return;
    currentDay = day;
    renderDay(day, focus);
    if (quickAction === "add" && view === "citas") {
      quickAction = null;
      openBooking(day);
    } else if (quickAction === "block" && view === "disponibilidad") {
      quickAction = null;
      selectedDay.querySelector('[data-action="block-range"] input').focus();
    }
  } catch (error) {
    if (page === revision && id === dayRevision) showError(error);
  }
}

function refreshSummary(day) {
  monthSummary = monthSummary.map((item) => item.date !== day.date ? item : {
    date: day.date, dayBlocked: day.dayBlocked,
    bookings: day.appointments.filter(({ status }) => status === "confirmed").length,
    available: day.slots.filter(({ status }) => status === "available").length
  });
  renderCalendar();
}

async function mutateDay(day, action) {
    const updated = await api("/api/reservas", "PUT", { ...action, date: day.date, version: day.version });
  clearContactNotice();
  if (["citas", "disponibilidad"].includes(view) && selection === day.date) {
    currentDay = updated;
    renderDay(updated);
    refreshSummary(updated);
  }
  statusMessage.textContent = action.action === "complete-booking" ? "Cita completada." :
    action.action === "edit-payment" ? "Cobro actualizado." : "Agenda actualizada.";
  return updated;
}

async function runAction(day, action, control) {
  if (saving) return;
  saving = true;
  control.disabled = true;
  try { await mutateDay(day, action); }
  catch (error) {
    if (error.affected?.length) confirmAffectedBlock(day, action, error.affected);
    else {
      if (error.status === 409) await loadDay(day.date);
      showError(error);
    }
  } finally { saving = false; control.disabled = false; }
}

function confirmAffectedBlock(day, action, affected) {
  const list = el("ul", undefined, "affected-list");
  for (const { time, end, name } of affected) list.append(el("li", `${time}–${end} · ${name || "Cliente"}`));
  const choice = field("affected", "¿Qué hacemos con estas citas?", { value: "cancel", items: [
    ["cancel", affected.length === 1 ? "Cancelarla y avisar al cliente por WhatsApp" : "Cancelarlas y avisar a los clientes por WhatsApp"],
    ["keep", affected.length === 1 ? "Mantenerla (la gestiono yo)" : "Mantenerlas (las gestiono yo)"]
  ] });
  openEditor({
    title: affected.length === 1 ? "Hay 1 cita en lo que vas a bloquear" : `Hay ${affected.length} citas en lo que vas a bloquear`,
    context: "Si las cancelas, en esta misma ventana te saldrá el mensaje de WhatsApp para cada cliente.",
    fields: [list, choice], action: "Bloquear",
    submit: async (values) => {
      const cancel = values.affected !== "keep";
      let updated;
      try { updated = await mutateDay(day, { ...action, acknowledgeAffected: true, cancelAffected: cancel }); }
      catch (error) {
        if (error.status === 409) {
          await loadDay(day.date);
          throw new Error("La agenda cambió. Vuelve a abrir el bloqueo para revisar las citas.");
        }
        throw error;
      }
      if (!cancel) return;
      const ids = new Set(affected.map(({ id }) => id));
      const rows = updated.appointments.filter((item) => ids.has(item.id) && item.status === "cancelled");
      if (rows.length) return { contact: rows.map((row) => ({ row })) };
    }
  });
}

function whatsappNumber(phone) {
  const value = (phone ?? "").trim().replace(/[\s().-]/g, "");
  if (/^[6-9]\d{8}$/.test(value)) return "34" + value;
  if (/^34[6-9]\d{8}$/.test(value)) return value;
  if (/^(?:\+|00)[1-9]\d{7,14}$/.test(value)) return value.replace(/^(?:\+|00)/, "");
  return "";
}

function clearContactNotice() {
  byId("contact-notice").hidden = true;
  byId("contact-notice-text").textContent = "";
  byId("contact-whatsapp").hidden = true;
  byId("contact-whatsapp").removeAttribute("href");
}

function contactMessage({ row, newTime }) {
  const number = whatsappNumber(row.phone);
  if (!number) {
    return { problem: row.phone
      ? "El teléfono guardado no permite preparar el mensaje. Revisa el número o avisa al cliente por otra vía."
      : "Esta cita no tiene teléfono. Si tienes otra forma de contactar con el cliente, avísale por esa vía." };
  }
  const when = headings.format(asDate(row.date));
  const hello = row.name ? `Hola ${row.name}` : "Hola";
  const booking = location.origin + "/#reservas";
  const message = newTime
    ? `${hello}, te escribimos desde BS BARBER. Hemos cambiado tu cita del ${when} de las ${row.time} a las ${newTime}. Si la nueva hora no te va bien, escríbenos por aquí.`
    : `${hello}, te escribimos desde BS BARBER. Tu cita del ${when} a las ${row.time} (${row.service.name}) ha sido cancelada. Sentimos las molestias. Si quieres elegir otra hora, puedes reservar de nuevo en la web: ${booking}`;
  return { message, href: "https://wa.me/" + number + "?text=" + encodeURIComponent(message) };
}

// Justo después de cancelar o mover citas, la misma ventana pasa a "Avisa al cliente",
// con el mensaje a la vista y un botón de WhatsApp por cliente, para que no se pase por alto.
function contactButton(contact, label, onOpen) {
  const { href } = contactMessage(contact);
  const link = el("a", label, "button contact-open");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.addEventListener("click", () => onOpen(link));
  return link;
}

function showContactInEditor(contactOrList) {
  const contacts = Array.isArray(contactOrList) ? contactOrList : [contactOrList];
  const pending = new Set(contacts.filter((contact) => contactMessage(contact).href));
  const close = byId("editor-close");
  const done = (contact, link) => {
    pending.delete(contact);
    link.classList.add("contact-done");
    link.textContent = "✓ WhatsApp abierto · " + (contact.row.name || "Cliente");
    if (!pending.size) close.textContent = "Hecho";
  };
  editorSubmit = null;
  const single = contacts.length === 1 ? contacts[0] : null;
  byId("editor-title").textContent = single ? "Avisa al cliente" : `Avisa a los ${contacts.length} clientes`;
  const description = byId("editor-context");
  description.textContent = single
    ? (single.newTime ? "Cita cambiada" : "Cita cancelada") + ` · ${single.row.name || "Cliente"}` + (single.row.phone ? ` · ${single.row.phone}` : "")
    : "Citas canceladas. Pulsa cada botón para abrir WhatsApp con el mensaje de ese cliente y envíalo.";
  description.hidden = false;
  const fields = [];
  if (single) {
    const { message, href, problem } = contactMessage(single);
    if (href) {
      fields.push(el("p", "Este es el mensaje que le llegará. Puedes cambiarlo en WhatsApp antes de enviarlo:", "muted"));
      fields.push(el("blockquote", message, "contact-preview"));
      fields.push(contactButton(single, "Abrir WhatsApp y avisar ↗", (link) => done(single, link)));
    } else fields.push(el("p", problem, "contact-problem"));
  } else {
    const example = contacts.map(contactMessage).find(({ message }) => message);
    if (example) {
      fields.push(el("p", "Ejemplo del mensaje (cada uno lleva el nombre, el día y la hora de su cita):", "muted"));
      fields.push(el("blockquote", example.message, "contact-preview"));
    }
    for (const contact of contacts) {
      const { row } = contact;
      const card = el("div", undefined, "contact-card");
      card.append(el("strong", `${row.time} · ${row.name || "Cliente"}`), el("span", row.phone || "Sin teléfono", "muted"));
      const { href, problem } = contactMessage(contact);
      card.append(href ? contactButton(contact, "Avisar por WhatsApp ↗", (link) => done(contact, link)) : el("p", problem, "contact-problem"));
      fields.push(card);
    }
  }
  byId("editor-fields").replaceChildren(...fields);
  byId("editor-error").textContent = "";
  byId("editor-save").hidden = true;
  close.textContent = pending.size ? "Cerrar sin avisar" : "Entendido";
  editor.addEventListener("close", () => {
    // Si se cerró sin avisar a alguien, el recordatorio se queda arriba en el panel.
    if (pending.size) showContactNotice([...pending]);
  }, { once: true });
  (editor.querySelector(".contact-open") ?? close).focus();
}

function showContactNotice(contactOrList) {
  clearContactNotice();
  const contacts = Array.isArray(contactOrList) ? contactOrList : [contactOrList];
  const link = byId("contact-whatsapp");
  const text = byId("contact-notice-text");
  if (contacts.length === 1) {
    const { href, problem } = contactMessage(contacts[0]);
    if (href) {
      link.href = href;
      link.hidden = false;
      text.textContent = "Todavía no has avisado al cliente. Abre WhatsApp para revisar y enviar el mensaje.";
    } else {
      text.textContent = problem;
    }
  } else {
    text.append(`Todavía no has avisado a ${contacts.length} clientes:`);
    const links = el("span", undefined, "contact-links");
    for (const contact of contacts) {
      const { href } = contactMessage(contact);
      if (!href) continue;
      const item = el("a", `${contact.row.time} · ${contact.row.name || "Cliente"} ↗`);
      item.href = href;
      item.target = "_blank";
      item.rel = "noopener noreferrer";
      links.append(item);
    }
    text.append(links);
  }
  byId("contact-notice").hidden = false;
  byId("contact-notice-title").focus();
}

function timeline(day) {
  const intervals = (items) => items.map(({ start, end }) => ({ start: minute(start), end: minute(end) }));
  const openings = intervals(day.openings);
  const blocks = intervals(day.blocks);
  const bookings = day.appointments.filter(({ status }) => status === "confirmed" || status === "completed")
    .map(({ time, end, id }) => ({ start: minute(time), end: minute(end), id }));
  const boundaries = [...new Set([...openings, ...blocks, ...bookings].flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
  const result = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i], end = boundaries[i + 1];
    const covers = (range) => range.start <= start && end <= range.end;
    const occupied = bookings.find(covers);
    const open = openings.some(covers);
    const state = occupied ? "Reservado" : blocks.some(covers) || (open && day.dayBlocked) ? "Bloqueado" : open ? "Disponible" : "";
    if (!state) continue;
    const previous = result.at(-1);
    if (previous?.state === state && previous.end === start && previous.id === occupied?.id) previous.end = end;
    else result.push({ start, end, state, id: occupied?.id });
  }
  return result;
}

function renderAvailability(day, card) {
  const opening = day.openings.map(({ start, end }) => start + "–" + end).join(", ");
  card.querySelector(".opening-hours").textContent = opening ? "Horario del día: " + opening : "Sin horario publicado";
  const [first] = day.openings;
  if (first) {
    const form = card.querySelector('[data-action="set-hours"]');
    form.elements.start.value = first.start;
    form.elements.end.value = first.end;
  }
  const segments = timeline(day);
  const lines = segments.map(({ start, end, state }) => {
    const line = el("li");
    line.append(el("strong", clock(start) + "–" + clock(end)), el("span", state, state === "Reservado" ? "reserved" : undefined));
    return line;
  });
  if (!segments.length) lines.push(el("li", "No hay horas publicadas para este día.", "muted"));
  card.querySelector(".timeline").append(...lines);
  card.querySelector(".empty-blocks").hidden = day.blocks.length > 0;
  for (const { id, start, end } of day.blocks) {
    const row = el("li");
    row.append(el("span", start + "–" + end), button("Desbloquear", (event) =>
      runAction(day, { action: "unblock-range", blockId: id }, event.currentTarget)));
    card.querySelector(".blocked-ranges:not(.timeline)").append(row);
  }
  for (const form of card.querySelectorAll(".range-form")) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const { start, end } = form.elements;
      runAction(day, { action: form.dataset.action, start: start.value, end: end.value }, form.querySelector("button"));
    });
  }
  const reset = card.querySelector(".reset-hours");
  reset.hidden = day.usesRegular;
  reset.addEventListener("click", () => runAction(day, { action: "reset-hours" }, reset));
}

function renderAppointments(day, card) {
  const filter = card.querySelector(".appointment-filter");
  filter.value = appointmentFilter;
  const render = () => {
    const rows = day.appointments.filter((item) => filter.value === "all" || item.status === filter.value);
    dataTable(card.querySelector(".appointment-list"), ["Horario", "Cliente", "Servicio", "Estado", "Importe", "Acciones"], rows.map((row) => {
      const customer = el("div", row.name || "—");
      if (row.phone) customer.append(el("p", row.phone, "muted"));
      const state = el("span", states[row.status], "badge");
      state.dataset.state = row.status;
      if (row.status === "completed") state.append(el("p", row.payment?.paidOn ? "Cobrada" : "Pendiente", "muted"));
      const actions = el("div", undefined, "section-actions");
      if (row.status === "confirmed") {
        actions.append(button("Finalizar cita", () => openPayment(row, day), "button"),
          button("Editar", () => openBooking(day, row)),
          button("Cancelar", () => confirmStatus(day, row, "cancel-booking")),
          button("No presentado", () => confirmStatus(day, row, "no-show")));
      } else if (row.status === "completed") {
        actions.append(button(row.payment?.paidOn ? "Corregir cobro" : "Registrar cobro", () => openPayment(row, day)));
      }
      return [row.time + "–" + row.end, customer, row.service.name, state, money(row.payment?.cents ?? row.service.cents), actions];
    }), "No hay citas con este estado para este día.");
  };
  filter.addEventListener("change", () => { appointmentFilter = filter.value; render(); });
  render();
}

function renderDay(day, focus = false) {
  if (!day) return;
  const card = byId("day-template").content.firstElementChild.cloneNode(true);
  const title = card.querySelector("h3");
  const heading = headings.format(asDate(day.date));
  title.textContent = heading[0].toUpperCase() + heading.slice(1);
  title.tabIndex = -1;
  const availability = view === "disponibilidad";
  const add = card.querySelector(".day-add");
  const toggle = card.querySelector(".day-toggle");
  add.hidden = availability;
  toggle.hidden = !availability;
  card.querySelector(".day-appointments").hidden = availability;
  card.querySelector(".day-availability").hidden = !availability;
  if (availability) {
    card.querySelector(".day-note").textContent = day.dayBlocked ? "Día bloqueado" : "";
    toggle.textContent = day.dayBlocked ? "Desbloquear día" : "Bloquear día";
    toggle.addEventListener("click", () => runAction(day, { action: "block-day", blocked: !day.dayBlocked }, toggle));
    renderAvailability(day, card);
  } else {
    add.addEventListener("click", () => openBooking(day));
    renderAppointments(day, card);
  }
  selectedDay.replaceChildren(card);
  if (focus) title.focus();
}

function field(name, label, options = {}) {
  const wrapper = el("label", label);
  const input = el(options.items ? "select" : "input");
  input.name = name;
  if (options.items) {
    for (const [value, text] of options.items) input.append(new Option(text, value));
  } else {
    input.type = options.type ?? "text";
    if (options.min !== undefined) input.min = options.min;
    if (options.step !== undefined) input.step = options.step;
    if (options.max !== undefined) input.max = options.max;
    if (options.maxlength) input.maxLength = options.maxlength;
  }
  if (options.type === "checkbox") input.checked = Boolean(options.value);
  else input.value = options.value ?? "";
  input.required = Boolean(options.required);
  wrapper.append(input);
  return wrapper;
}

function openEditor({ title, context = "", fields = [], action = "Guardar", submit }) {
  byId("editor-save").hidden = false;
  byId("editor-close").textContent = "Volver";
  byId("editor-title").textContent = title;
  const description = byId("editor-context");
  description.textContent = context;
  description.hidden = !context;
  byId("editor-fields").replaceChildren(...fields);
  byId("editor-error").textContent = "";
  byId("editor-save").textContent = action;
  editorSubmit = submit;
  if (!editor.open) editor.showModal();
}

function openBooking(day, row) {
  const services = config.services.filter(({ active }) => active).map((service) => [service.id,
    service.name + " · " + money(service.cents) + " · " + service.duration + " min"]);
  const serviceOptions = row ? [["", "Conservar " + row.service.name + " · " + money(row.service.cents) + " · " + row.service.duration + " min"],
    ...services.filter(([id]) => id !== row.service.id)] : services;
  openEditor({
    title: row ? "Editar cita" : "Añadir cita", context: headings.format(asDate(day.date)),
    fields: [
      field("time", "Hora de inicio", { type: "time", required: true,
        value: row?.time ?? day.slots.find(({ status }) => status === "available")?.time }),
      field("serviceId", "Servicio", { items: serviceOptions, required: !row, value: row ? "" : serviceOptions[0]?.[0] }),
      field("name", "Nombre del cliente", { required: true, maxlength: 100, value: row?.name }),
      field("phone", "Teléfono", { type: "tel", maxlength: 40, value: row?.phone })
    ],
    submit: async (values) => {
      const updated = await mutateDay(day, { action: row ? "edit-booking" : "add-booking", appointmentId: row?.id, ...values });
      if (!row || row.time === values.time) return;
      const changed = updated.appointments.find((item) => item.id === row.id);
      if (changed) return { contact: { row: { ...row, phone: changed.phone }, newTime: changed.time } };
    }
  });
}

function confirmStatus(day, row, action) {
  const cancel = action === "cancel-booking";
  openEditor({
    title: cancel ? "Cancelar cita" : "Marcar como no presentado",
    context: `${row.name} · ${row.time}–${row.end}` +
      (cancel ? ". Al confirmar, en esta misma ventana te saldrá el mensaje para avisarle por WhatsApp." : ""),
    action: cancel ? "Confirmar cancelación" : "Confirmar",
    submit: async () => {
      await mutateDay(day, { action, appointmentId: row.id });
      if (cancel) return { contact: { row } };
    }
  });
}

function openPayment(row, day) {
  const completed = row.status === "completed";
  const pending = completed && !row.payment?.paidOn;
  const method = field("method", "Método de pago", { items: Object.entries(methods), value: row.payment?.method ?? "cash" });
  const toggle = field("pending", "Pago pendiente", { type: "checkbox", value: pending });
  method.hidden = pending;
  toggle.querySelector("input").addEventListener("change", (event) => { method.hidden = event.target.checked; });
  openEditor({
    title: completed ? (pending ? "Registrar cobro" : "Corregir cobro") : "Finalizar cita",
    context: row.service.name + " · " + row.date + " · " + row.time,
    action: completed ? "Guardar cobro" : "Guardar y finalizar",
    fields: [field("amount", "Importe (€)", { type: "number", min: 0, max: 100000, step: ".01", required: true,
      value: (row.payment?.cents ?? row.service.cents) / 100 }), method, toggle],
    submit: async (values) => {
      const latest = day ?? await api("/api/reservas?admin=1&date=" + row.date);
      await mutateDay(latest, { action: completed ? "edit-payment" : "complete-booking", appointmentId: row.id,
        cents: Math.round(Number(values.amount) * 100), method: values.method, pending: values.pending === "on" });
      if (view === "ingresos") await loadIncome(revision);
      if (view === "resumen") await loadDashboard(revision);
    }
  });
}

function renderRegular() {
  const rows = weekOrder.map((day) => {
    const [range] = config.hours[day];
    const active = field(`day-${day}`, labels[day], { type: "checkbox", value: Boolean(range) });
    const start = field(`start-${day}`, "Apertura", { type: "time", required: true, value: range ? clock(range.start) : "10:00" });
    const end = field(`end-${day}`, "Cierre", { type: "time", required: true, value: range ? clock(range.end) : "21:00" });
    const toggle = () => {
      const disabled = !active.querySelector("input").checked;
      start.querySelector("input").disabled = end.querySelector("input").disabled = disabled;
    };
    active.querySelector("input").addEventListener("change", toggle);
    toggle();
    const row = el("div", undefined, "regular-row");
    row.append(active, start, end);
    return row;
  });
  byId("regular-days").replaceChildren(...rows);
}

function renderServices() {
  dataTable(byId("service-list"), ["Servicio", "Precio", "Duración", "Estado", "Acción"], config.services.map((service) =>
    [service.name, money(service.cents), service.duration + " min", service.active ? (service.visible ? "Activo · Visible" : "Activo · Oculto") : "Inactivo",
      button("Editar", () => openService(service))]), "Todavía no hay servicios.");
  const input = byId("interval-form").elements.interval;
  input.replaceChildren(...[5, 10, 15, 20, 30, 45, 60].map((value) => new Option(value + " min", value)));
  input.value = config.interval;
}

function openService(service) {
  openEditor({
    title: service ? "Editar servicio" : "Añadir servicio",
    fields: [
      field("name", "Nombre", { required: true, maxlength: 80, value: service?.name }),
      field("amount", "Precio (€)", { type: "number", min: 0, max: 100000, step: ".01", required: true, value: (service?.cents ?? 1000) / 100 }),
      field("duration", "Duración (min)", { type: "number", min: 5, max: 480, required: true, value: service?.duration ?? 45 }),
      field("active", "Servicio activo", { type: "checkbox", value: service?.active ?? true }),
      field("visible", "Visible en la web", { type: "checkbox", value: service?.visible ?? true })
    ],
    submit: async (values) => {
      const item = { id: service?.id ?? crypto.randomUUID(), name: values.name,
        cents: Math.round(Number(values.amount) * 100), duration: Number(values.duration),
        active: values.active === "on", visible: values.visible === "on" };
      const services = service ? config.services.map((entry) => entry.id === item.id ? item : entry) : [...config.services, item];
      await saveConfig({ ...config, services });
      renderServices();
    }
  });
}

async function openView(moveFocus = false) {
  if (!session) return;
  clearContactNotice();
  const requested = location.hash.slice(1);
  view = views.has(requested) ? requested : "resumen";
  const id = ++revision;
  const [title, pane] = views.get(view);
  byId("page-title").textContent = title;
  byId("dashboard-date").hidden = view !== "resumen";
  byId("dashboard-date").textContent = headings.format(asDate(today));
  for (const [, section] of views.values()) byId(section).hidden = section !== pane;
  for (const link of document.querySelectorAll("[data-view]")) {
    if (link.dataset.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  byId("regular-settings").hidden = view !== "disponibilidad";
  if (moveFocus) byId("page-title").focus();
  statusMessage.textContent = "Cargando…";
  try {
    if (view === "resumen") await loadDashboard(id);
    else if (view === "ingresos") await loadIncome(id);
    else {
      const data = await getConfig();
      if (id !== revision) return;
      config = data;
      if (view === "servicios") renderServices();
      else {
        byId("month-hint").textContent = view === "disponibilidad"
          ? `Inicio de citas cada ${config.interval} min · La duración depende del servicio.`
          : "Selecciona un día para consultar sus citas.";
        if (view === "disponibilidad") renderRegular();
        await loadMonth(id);
      }
    }
    if (id === revision && statusMessage.textContent === "Cargando…") statusMessage.textContent = "";
  } catch (error) {
    if (id === revision) showError(error);
  }
}

function openAgenda() {
  session = true;
  login.hidden = true;
  byId("admin-nav").hidden = logout.hidden = false;
  openView();
}

byId("editor-close").addEventListener("click", () => editor.close());
editor.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
editor.addEventListener("close", () => {
  editorSubmit = null;
  byId("editor-context").textContent = "";
  byId("editor-fields").replaceChildren();
});
byId("editor-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!editorSubmit || saving) return;
  saving = true;
  byId("editor-save").disabled = byId("editor-close").disabled = true;
  byId("editor-error").textContent = "";
  try {
    const result = await editorSubmit(Object.fromEntries(new FormData(event.currentTarget)));
    if (result?.contact && editor.open) showContactInEditor(result.contact);
    else if (editor.open) editor.close();
  } catch (error) {
    if (error.status === 401) showError(error);
    else byId("editor-error").textContent = error.message;
  } finally {
    saving = false;
    byId("editor-save").disabled = byId("editor-close").disabled = false;
  }
});

for (const [id, direction] of [["previous-month", -1], ["next-month", 1]]) {
  byId(id).addEventListener("click", () => {
    if (saving) return;
    month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + direction, 1));
    selection = month.toISOString().slice(0, 10);
    openView();
  });
}
for (const control of document.querySelectorAll("[data-period]")) {
  control.addEventListener("click", () => { period = control.dataset.period; periodShift = 0; openView(); });
}
byId("period-prev").addEventListener("click", () => { periodShift--; openView(); });
byId("period-next").addEventListener("click", () => { if (periodShift < 0) { periodShift++; openView(); } });
byId("export-income").addEventListener("click", () => {
  const range = rangeFor(today, period, periodShift);
  const url = URL.createObjectURL(new Blob([movementsCsv(exportedRows)], { type: "text/csv;charset=utf-8" }));
  const link = el("a");
  link.href = url;
  link.download = `ingresos-${range.start}-${range.end}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
for (const control of document.querySelectorAll("[data-quick]")) {
  control.addEventListener("click", () => {
    quickAction = control.dataset.quick;
    selection = today;
    month = asDate(today.slice(0, 7) + "-01");
    location.hash = quickAction === "add" ? "citas" : "disponibilidad";
  });
}
byId("add-service").addEventListener("click", () => { if (config) openService(); });
byId("interval-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const control = event.currentTarget.querySelector("button");
  control.disabled = true;
  try { await saveConfig({ ...config, interval: Number(event.currentTarget.elements.interval.value) }); }
  catch (error) { showError(error); }
  finally { control.disabled = false; }
});
byId("regular-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const control = form.querySelector("button");
  control.disabled = true;
  try {
    const hours = labels.map((_, day) => form.elements[`day-${day}`].checked ? [{
      start: minute(form.elements[`start-${day}`].value), end: minute(form.elements[`end-${day}`].value)
    }] : []);
    await saveConfig({ ...config, hours });
    await loadMonth(revision);
  } catch (error) { showError(error); }
  finally { control.disabled = false; }
});
window.addEventListener("hashchange", () => openView(true));
window.setInterval(() => {
  if (session && view === "resumen" && !document.hidden) {
    const id = revision;
    loadDashboard(id).catch((error) => { if (id === revision) showError(error); });
  }
}, 60000);

login.addEventListener("submit", async (event) => {
  event.preventDefault();
  const control = login.querySelector("button");
  const password = byId("password");
  control.disabled = true;
  try { await api("/api/admin-session", "POST", { password: password.value }); openAgenda(); }
  catch (error) { statusMessage.textContent = error.message; password.focus(); }
  finally { password.value = ""; control.disabled = false; }
});
logout.addEventListener("click", async () => {
  logout.disabled = true;
  try { await api("/api/admin-session", "DELETE"); showLogin("Sesión cerrada."); }
  catch (error) { showError(error); }
  finally { logout.disabled = false; }
});

api("/api/admin-session").then(openAgenda).catch((error) =>
  showLogin(error.status === 401 ? "" : error.message));
