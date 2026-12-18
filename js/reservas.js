const byId = (id) => document.getElementById(id);
const madridDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", dateStyle: "short" });
const today = new Date(madridDate.format(new Date()) + "T00:00:00");
const firstMonth = new Date(today.getFullYear(), today.getMonth(), 1);
const monthFormat = new Intl.DateTimeFormat("es-ES", { month: "long", year: "numeric" });
const dayFormat = new Intl.DateTimeFormat("es-ES", { dateStyle: "full" });
const dateKey = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map((part) => String(part).padStart(2, "0")).join("-");
const label = (date) => {
  const text = dayFormat.format(date);
  return text[0].toUpperCase() + text.slice(1);
};

const booking = byId("reservas");
const heading = byId("booking-title");
const calendarDays = byId("days");
const panelTitle = byId("booking-panel-title");
const status = byId("booking-status");
const name = byId("booking-name");
const phone = byId("booking-phone");
const service = byId("booking-service");
const conflictNotice = byId("booking-conflict");
const nameError = byId("booking-name-error");
const phoneError = byId("booking-phone-error");
const remember = byId("booking-remember");
const customerKey = "bs-barber-cliente";

// Móvil español (9 cifras, empieza por 6-9) o número internacional con prefijo: así se puede avisar por WhatsApp.
function validPhone(value) {
  const digits = value.trim().replace(/[\s().-]/g, "");
  return /^(?:(?:\+|00)?34)?[6-9]\d{8}$/.test(digits) || /^(?:\+|00)[1-9]\d{7,14}$/.test(digits);
}

// Si el cliente lo pidió, su nombre y teléfono se guardan solo en su navegador para la próxima reserva.
try {
  const saved = JSON.parse(localStorage.getItem(customerKey) ?? "null");
  if (saved && typeof saved.name === "string" && typeof saved.phone === "string") {
    byId("booking-name").value = saved.name;
    byId("booking-phone").value = saved.phone;
    remember.checked = true;
  }
} catch { /* almacenamiento no disponible */ }

function rememberCustomer(customer) {
  try {
    if (remember.checked) localStorage.setItem(customerKey, JSON.stringify(customer));
    else localStorage.removeItem(customerKey);
  } catch { /* almacenamiento no disponible */ }
}
const form = byId("booking-form");
const hours = byId("booking-hours");
const confirmButton = byId("booking-submit");
const narrowScreen = window.matchMedia("(max-width: 650px)");
const views = ["day", "hours", "review", "confirmed"];
const panelHeads = ["Elige un día para consultar las horas", "Elige una hora", "Confirma tu reserva", "Reserva confirmada"];
let visibleMonth = firstMonth;
let selectedDate = null;
let selectedTime = null;
let requestId = null;
let activeLoad;
let submitting = false;
let view = "day";
let catalog;

function showPublishedRows(listId, noteId, pairs) {
  const list = byId(listId);
  list.replaceChildren();
  for (const [label, value] of pairs) {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    row.className = "data-row";
    term.textContent = label;
    description.textContent = value;
    row.append(term, description);
    list.append(row);
  }
  list.hidden = pairs.length === 0;
  byId(noteId).hidden = pairs.length > 0;
}

function publishedHours(hours) {
  const names = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const asTime = (minutes) => String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
  const groups = [];
  for (const day of [1, 2, 3, 4, 5, 6, 0]) {
    const time = hours[day].map(({ start, end }) => asTime(start) + "–" + asTime(end)).join(", ");
    const last = groups.at(-1);
    if (last?.time === time) last.end = names[day];
    else groups.push({ start: names[day], end: names[day], time });
  }
  return groups.filter(({ time }) => time).map(({ start, end, time }) =>
    [start === end ? start : start + " a " + end.toLowerCase(), time + " h"]);
}

function loadCatalog() {
  catalog ??= fetch("/api/negocio").then(async (response) => {
    if (!response.ok) throw new Error();
    const { services, hours } = await response.json();
    service.replaceChildren();
    for (const item of services) {
      const option = new Option(item.name, item.id);
      option.dataset.price = item.price;
      option.dataset.duration = item.duration + " min";
      service.append(option);
    }
    service.disabled = services.length === 0;
    renderServiceMeta();
    showPublishedRows("prices-list", "prices-note", services.map(({ name, price }) => [name, price]));
    const pairs = publishedHours(hours);
    showPublishedRows("schedule-list", "schedule-note", pairs);
    showPublishedRows("footer-schedule-list", "footer-schedule-note", pairs);
  }).catch((error) => { catalog = null; throw error; });
  return catalog;
}

function showView(next, moveFocus = true) {
  view = next;
  booking.dataset.step = next;
  panelTitle.textContent = panelHeads[views.indexOf(next)];
  heading.textContent = narrowScreen.matches && next === "day" ? "Elige un día" : "Reserva tu cita";
  byId("booking-change-day").hidden = next !== "hours";
  byId("booking-change-hour").hidden = next !== "review";
  byId("booking-date-label").hidden = next !== "hours";
  byId("booking-service-choice").hidden = next !== "hours";
  conflictNotice.hidden = true;
  renderServiceMeta();
  hours.hidden = next !== "hours";
  form.hidden = next !== "review";
  byId("booking-confirmed").hidden = next !== "confirmed";
  status.textContent = next === "day" ? "Selecciona una fecha en el calendario para ver las horas disponibles." : "";
  if (moveFocus) {
    (next === "day" ? calendarDays.querySelector('[aria-pressed="true"]') ?? heading : panelTitle)
      .focus({ preventScroll: true });
    if (narrowScreen.matches) booking.scrollIntoView({ block: "start" });
  }
}

function renderCalendar() {
  const year = visibleMonth.getFullYear();
  const month = visibleMonth.getMonth();
  const monthLabel = monthFormat.format(visibleMonth);
  byId("month").textContent = monthLabel[0].toUpperCase() + monthLabel.slice(1);
  byId("previous").disabled = submitting || visibleMonth <= firstMonth;
  byId("next").disabled = submitting;
  calendarDays.replaceChildren();
  for (let index = 0; index < (visibleMonth.getDay() + 6) % 7; index++) {
    const blank = document.createElement("span");
    blank.setAttribute("aria-hidden", "true");
    calendarDays.append(blank);
  }
  for (let number = 1; number <= new Date(year, month + 1, 0).getDate(); number++) {
    const date = new Date(year, month, number);
    const button = document.createElement("button");
    button.className = "day";
    button.type = "button";
    button.textContent = number;
    button.setAttribute("aria-label", label(date));
    button.setAttribute("aria-pressed", String(+date === +selectedDate));
    if (+date === +today) button.setAttribute("aria-current", "date");
    button.disabled = submitting || date < today;
    button.addEventListener("click", () => selectDay(date));
    calendarDays.append(button);
  }
}

function selectDay(date) {
  if (view === "confirmed") form.reset();
  if (+date !== +selectedDate || view === "confirmed") {
    selectedTime = null;
    requestId = null;
  }
  selectedDate = date;
  renderCalendar();
  loadHours();
}

function renderHours(slots) {
  hours.replaceChildren();
  for (const { time, status: availability } of slots) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hour";
    button.textContent = time;
    button.disabled = availability !== "available";
    button.setAttribute("aria-pressed", String(time === selectedTime));
    if (button.disabled) {
      const state = { booked: "reservada", overlap: "se solapa con una reserva", blocked: "bloqueada" };
      button.setAttribute("aria-label", time + ", " + (state[availability] ?? "no disponible"));
    } else {
      button.addEventListener("click", () => {
        if (time !== selectedTime || !requestId) requestId = crypto.randomUUID();
        selectedTime = time;
        clearNameError();
        clearPhoneError();
        updateSummary();
        showView("review");
      });
    }
    hours.append(button);
  }
  const available = slots.some((slot) => slot.status === "available");
  status.textContent = available ? "" : "No hay horas disponibles para este día. Elige otro día.";
}

async function loadHours(moveFocus = true) {
  activeLoad?.abort();
  const load = new AbortController();
  activeLoad = load;
  showView("hours", moveFocus);
  hours.replaceChildren();
  status.textContent = "Consultando las horas…";
  byId("booking-date-label").textContent = label(selectedDate);
  try {
    await loadCatalog();
    if (load.signal.aborted) return;
    if (!service.value) {
      status.textContent = "Ahora mismo no hay servicios disponibles para reservar.";
      return;
    }
    const response = await fetch("/api/reservas?date=" + dateKey(selectedDate) + "&service=" + encodeURIComponent(service.value), { signal: load.signal });
    if (!response.ok) throw new Error();
    const { slots } = await response.json();
    if (!load.signal.aborted) renderHours(slots);
  } catch {
    if (!load.signal.aborted) {
      status.textContent = "No se pudieron consultar las horas.";
      const retry = document.createElement("button");
      retry.className = "button";
      retry.type = "button";
      retry.textContent = "Volver a intentar";
      retry.addEventListener("click", loadHours);
      hours.append(retry);
    }
  }
}

function renderServiceMeta() {
  const option = service.selectedOptions[0];
  byId("booking-service-meta").hidden = view !== "hours" || !option;
  byId("booking-service-duration").textContent = option?.dataset.duration ?? "";
  byId("booking-service-price").textContent = option?.dataset.price ?? "";
}

function updateSummary() {
  const option = service.selectedOptions[0];
  byId("booking-service-name").textContent = option.textContent;
  byId("booking-review-duration").textContent = option.dataset.duration;
  byId("booking-price").textContent = option.dataset.price;
  byId("booking-review-when").textContent = label(selectedDate) + " · " + selectedTime;
}

function clearNameError() {
  name.removeAttribute("aria-invalid");
  nameError.hidden = true;
}

function clearPhoneError() {
  phone.removeAttribute("aria-invalid");
  phoneError.hidden = true;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting) return;
  const missingName = !name.value.trim();
  const badPhone = !validPhone(phone.value);
  if (missingName) name.setAttribute("aria-invalid", "true");
  nameError.hidden = !missingName;
  if (badPhone) phone.setAttribute("aria-invalid", "true");
  phoneError.hidden = !badPhone;
  if (missingName || badPhone) {
    (missingName ? name : phone).focus();
    return;
  }
  const payload = {
    date: dateKey(selectedDate), time: selectedTime,
    serviceId: service.value, name: name.value.trim(), phone: phone.value.trim(), requestId
  };
  submitting = true;
  form.querySelector("fieldset").disabled = true;
  byId("booking-change-hour").disabled = true;
  confirmButton.textContent = "Guardando reserva…";
  renderCalendar();
  status.textContent = "";
  try {
    const response = await fetch("/api/reservas", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (response.status === 409 && Array.isArray(result.slots)) {
      selectedTime = null;
      requestId = null;
      showView("hours", false);
      renderHours(result.slots);
      conflictNotice.hidden = false;
      byId("booking-conflict-title").focus();
      conflictNotice.scrollIntoView({ block: "nearest" });
    } else if (response.ok && result.service && result.date === payload.date && result.time === payload.time) {
      byId("booking-confirmed-service").textContent = result.service.name;
      byId("booking-confirmed-price").textContent = result.service.price;
      byId("booking-confirmed-when").textContent = label(selectedDate) + " · " + result.time;
      rememberCustomer({ name: payload.name, phone: payload.phone });
      document.dispatchEvent(new CustomEvent("booking-confirmed", {
        detail: { date: payload.date, requestId: payload.requestId }
      }));
      showView("confirmed");
    } else {
      status.textContent = result.error || "No se pudo confirmar la reserva.";
    }
  } catch {
    status.textContent = "No se pudo comprobar la reserva. Vuelve a intentarlo.";
  } finally {
    submitting = false;
    form.querySelector("fieldset").disabled = false;
    byId("booking-change-hour").disabled = false;
    confirmButton.textContent = "Confirmar reserva";
    renderCalendar();
  }
});

for (const [id, offset] of [["previous", -1], ["next", 1]]) {
  byId(id).addEventListener("click", () => {
    visibleMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + offset, 1);
    renderCalendar();
    if (byId(id).disabled) byId("next").focus();
  });
}
byId("booking-change-day").addEventListener("click", () => {
  activeLoad?.abort();
  showView("day");
});
byId("booking-change-hour").addEventListener("click", loadHours);
byId("booking-refresh-hours").addEventListener("click", () => loadHours());
byId("booking-home").addEventListener("click", () => {
  form.reset();
  selectedDate = selectedTime = requestId = null;
  renderCalendar();
  showView("day", false);
});
document.addEventListener("booking-cancelled", ({ detail }) => {
  if (view === "confirmed" && detail.requestId === requestId) {
    form.reset();
    selectedDate = selectedTime = requestId = null;
    renderCalendar();
    showView("day", false);
  }
});
window.addEventListener("hashchange", () => {
  if (location.hash === "#reservas" && view === "hours") loadHours();
});
name.addEventListener("input", clearNameError);
phone.addEventListener("input", clearPhoneError);
service.addEventListener("change", () => {
  selectedTime = requestId = null;
  loadHours(false);
});
narrowScreen.addEventListener("change", () => {
  heading.textContent = narrowScreen.matches && view === "day" ? "Elige un día" : "Reserva tu cita";
});
renderCalendar();
showView("day", false);
loadCatalog().catch(() => {});
