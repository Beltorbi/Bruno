export const byId = (id) => document.getElementById(id);
export const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
export const button = (text, handler, className = "button secondary") => {
  const node = el("button", text, className);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
};

const dayMs = 86400000;
const date = (key) => new Date(key + "T00:00:00Z");
const key = (value) => value.toISOString().slice(0, 10);
const offset = (value, days) => new Date(+value + days * dayMs);
const short = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const monthFormat = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", month: "long", year: "numeric" });
const weekday = new Intl.DateTimeFormat("es-ES", { timeZone: "UTC", weekday: "long" });
const weekLabel = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const cash = new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR", minimumFractionDigits: 0 });
export const money = (cents) => cash.format(cents / 100);
export const methods = { cash: "Efectivo", bizum: "Bizum", other: "Otro" };
export const states = { confirmed: "Confirmada", completed: "Completada", cancelled: "Cancelada", "no-show": "No presentado" };
const sum = (rows) => rows.reduce((total, row) => total + row.payment.cents, 0);

export function rangeFor(today, kind, shift = 0) {
  const anchor = date(today);
  const y = anchor.getUTCFullYear();
  const m = anchor.getUTCMonth();
  let start, end;
  switch (kind) {
    case "day":
      start = end = offset(anchor, shift);
      break;
    case "week":
      start = offset(anchor, shift * 7 - (anchor.getUTCDay() + 6) % 7);
      end = offset(start, 6);
      break;
    case "year":
      start = new Date(Date.UTC(y + shift, 0, 1));
      end = new Date(Date.UTC(y + shift, 11, 31));
      break;
    default:
      start = new Date(Date.UTC(y, m + shift, 1));
      end = new Date(Date.UTC(y, m + shift + 1, 0));
  }
  const label = kind === "year" ? String(start.getUTCFullYear()) : kind === "month" ? monthFormat.format(start) :
    kind === "day" ? short.format(start) : short.formatRange(start, end);
  return { start: key(start), end: key(end), label, kind };
}

export function summarize(rows, range) {
  const inside = (day) => day >= range.start && day <= range.end;
  const appointments = rows.filter((row) => inside(row.date));
  const completed = appointments.filter((row) => row.status === "completed");
  const pending = completed.filter((row) => row.payment && !row.payment.paidOn);
  const paid = rows.filter((row) => row.status === "completed" && inside(row.payment?.paidOn));
  const movements = [...paid, ...pending].sort((a, b) => (b.payment.paidOn ?? b.date).localeCompare(a.payment.paidOn ?? a.date));
  return { appointments, completed, pending, paid, movements, collected: sum(paid), outstanding: sum(pending) };
}

function metrics(container, items) {
  container.replaceChildren(...items.map(([label, amount]) => {
    const card = el("div", undefined, "card metric");
    card.append(el("span", label), el("strong", amount));
    return card;
  }));
}

function bars(container, paid, range) {
  if (!paid.length) {
    container.replaceChildren(el("p", "Todavía no hay cobros en este periodo.", "muted empty"));
    return;
  }
  const series = new Map();
  if (range.kind === "year") {
    for (let month = 1; month <= 12; month++) {
      const monthKey = range.start.slice(0, 4) + "-" + String(month).padStart(2, "0");
      series.set(monthKey, 0);
    }
  } else {
    for (let day = date(range.start); key(day) <= range.end; day = offset(day, 1)) series.set(key(day), 0);
  }
  for (const { payment } of paid) {
    const member = range.kind === "year" ? payment.paidOn.slice(0, 7) : payment.paidOn;
    series.set(member, series.get(member) + payment.cents);
  }
  const max = Math.max(1, ...series.values());
  const chart = el("div", undefined, "bar-chart");
  chart.setAttribute("role", "list");
  const points = [...series];
  for (const [index, [day, value]] of points.entries()) {
    const slot = el("div", undefined, "bar-point");
    slot.setAttribute("role", "listitem");
    const label = range.kind === "year" ? new Intl.DateTimeFormat("es-ES", { month: "short", timeZone: "UTC" }).format(date(day + "-01")) :
      range.kind === "week" ? weekLabel[index] : String(Number(day.slice(-2)));
    slot.setAttribute("aria-label", label + ", " + money(value));
    slot.title = label + " · " + money(value);
    const bar = el("meter", undefined, "income-bar");
    bar.min = 0;
    bar.max = max;
    bar.value = value;
    bar.setAttribute("aria-label", label);
    slot.append(bar, el("span", points.length < 10 || index % 5 === 0 || index === points.length - 1 ? label : ""));
    chart.append(slot);
  }
  container.replaceChildren(chart);
}

export function dataTable(container, headers, rows, empty) {
  if (!rows.length) {
    container.replaceChildren(el("p", empty, "muted empty"));
    return;
  }
  const table = el("table");
  const head = table.createTHead().insertRow();
  for (const title of headers) {
    const cell = el("th", title);
    cell.scope = "col";
    head.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    row.forEach((value, index) => {
      const cell = tr.insertCell();
      cell.dataset.label = headers[index];
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
    });
  }
  container.replaceChildren(table);
}

function breakdown(container, rows, label) {
  const totals = new Map();
  for (const row of rows) totals.set(label(row), (totals.get(label(row)) ?? 0) + row.payment.cents);
  if (!totals.size) {
    container.replaceChildren(el("p", "Sin cobros registrados.", "muted empty"));
    return;
  }
  const list = el("div", undefined, "breakdown");
  const total = sum(rows) || 1;
  for (const [name, amount] of [...totals].sort((a, b) => b[1] - a[1])) {
    const group = el("div");
    const values = el("p");
    values.append(el("span", name), el("strong", money(amount)));
    const meter = el("meter");
    meter.max = total;
    meter.value = amount;
    meter.setAttribute("aria-label", name);
    group.append(values, meter);
    list.append(group);
  }
  container.replaceChildren(list);
}

export function renderDashboard(report, today, editPayment) {
  const day = summarize(report.appointments, rangeFor(today, "day"));
  const weekRange = rangeFor(today, "week");
  const week = summarize(report.appointments, weekRange);
  const month = summarize(report.appointments, rangeFor(today, "month"));
  const pending = (rows) => rows.filter(({ status }) => status === "confirmed").length;
  metrics(byId("dashboard-metrics"), [
    ["Cobrado hoy", money(day.collected)], ["Citas por atender hoy", pending(day.appointments)],
    ["Citas completadas hoy", day.completed.length], ["Cobrado este mes", money(month.collected)]
  ]);
  const unpaid = report.unpaid ?? [];
  byId("dashboard-unpaid-total").textContent = unpaid.length ? money(sum(unpaid)) + " pendientes" : "";
  dataTable(byId("dashboard-unpaid"), ["Cliente", "Fecha y hora", "Servicio", "Importe", "Acción"],
    unpaid.map((row) => [row.name || "—", short.format(date(row.date)) + " · " + row.time,
      row.service.name, money(row.payment.cents), button("Registrar cobro", () => editPayment(row))]),
    "No hay cobros pendientes.");
  dataTable(byId("dashboard-upcoming"), ["Fecha y hora", "Cliente", "Servicio", "Estado"], report.upcoming.map((row) =>
    [short.format(date(row.date)) + " · " + row.time + "–" + row.end, row.name, row.service, "Confirmada"]),
  "No hay próximas citas confirmadas.");
  byId("dashboard-activity").replaceChildren(...[
    ["Servicios completados", week.completed.length], ["Cobrado", money(week.collected)], ["Citas por atender", pending(week.appointments)]
  ].map(([label, value]) => {
    const pair = el("div");
    pair.append(el("dt", label), el("dd", value));
    return pair;
  }));
  bars(byId("dashboard-chart"), week.paid, weekRange);
}

export function renderIncome(report, range, before, edit) {
  const current = summarize(report.appointments, range);
  const previous = summarize(report.appointments, before);
  metrics(byId("income-metrics"), [
    ["Cobrado", money(current.collected)], ["Servicios completados", current.completed.length],
    ["Media por servicio cobrado", money(Math.round(current.collected / (current.paid.length || 1)))],
    ["Pendiente de cobro", money(current.outstanding)]
  ]);
  const difference = current.collected - previous.collected;
  byId("income-comparison").textContent = "Frente al periodo anterior: " + (difference > 0 ? "+" : "") + money(difference);
  bars(byId("income-chart"), current.paid, range);
  breakdown(byId("income-methods"), current.paid, (row) => methods[row.payment.method] ?? "Otro");
  breakdown(byId("income-services"), current.paid, (row) => row.service.name);
  const counts = new Map();
  for (const row of current.completed) {
    const day = weekday.format(date(row.date));
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const highest = Math.max(0, ...counts.values());
  const busiest = [...counts].filter(([, count]) => count === highest).map(([name]) => name);
  byId("income-busiest").textContent = busiest.length ? busiest.join(", ") + " · " + highest + (highest === 1 ? " servicio" : " servicios") : "Sin servicios completados.";
  dataTable(byId("income-movements"), ["Fecha", "Servicio", "Importe", "Método", "Estado", "Acción"],
    current.movements.map((row) => [
      short.format(date(row.payment.paidOn ?? row.date)), row.service.name, money(row.payment.cents),
      methods[row.payment.method] ?? "—", row.payment.paidOn ? "Cobrado" : "Pendiente",
      button(row.payment.paidOn ? "Corregir cobro" : "Registrar cobro", () => edit(row))
    ]), "No hay movimientos en este periodo.");
  return current.movements;
}

export function movementsCsv(rows) {
  const safe = (value) => {
    const text = String(value ?? "");
    const escaped = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + escaped.replaceAll('"', '""') + '"';
  };
  return "\uFEFF" + [
    ["Fecha", "Servicio", "Importe (EUR)", "Método", "Estado"],
    ...rows.map((row) => [
      row.payment.paidOn ?? row.date, row.service.name, (row.payment.cents / 100).toFixed(2).replace(".", ","),
      methods[row.payment.method] ?? "", row.payment.paidOn ? "Cobrado" : "Pendiente"
    ])
  ].map((line) => line.map(safe).join(";")).join("\r\n");
}
