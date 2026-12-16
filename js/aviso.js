// ─────────────────────────────────────────────────────────────
//  BARRA DE AVISOS Y OFERTAS (franja azul arriba del todo)
//
//  Encender:  activo: true  y escribe los mensajes.
//  Quitar:    activo: false  (los mensajes se quedan guardados).
// ─────────────────────────────────────────────────────────────
const aviso = {
  activo: false,

  // Cada línea es un mensaje. Van pasando uno detrás de otro.
  mensajes: [
    "-20 % en corte + barba",
    "Oferta válida hasta el 31 de diciembre",
    "Reserva tu cita online",
  ],

  // Opcional. Último día que se ve, en formato "AAAA-MM-DD" (ej. "2026-12-31").
  // Al día siguiente desaparece sola. Vacío ("") = no caduca.
  hasta: "",

  // Opcional. A dónde lleva al tocarla. "#reservas" = al calendario. "" = a ningún sitio.
  enlace: "#reservas",

  // Velocidad en píxeles por segundo (más alto = más rápido).
  velocidad: 55,
};

// ── A partir de aquí no hace falta tocar nada ──
(() => {
  const textos = aviso.mensajes.map((texto) => String(texto).trim()).filter(Boolean);
  if (!aviso.activo || !textos.length) return;
  if (aviso.hasta && new Date(aviso.hasta + "T23:59:59") < new Date()) return;

  const barra = document.createElement(aviso.enlace ? "a" : "div");
  barra.className = "aviso";
  if (aviso.enlace) barra.href = aviso.enlace;

  // Texto que leen los lectores de pantalla (y el que se ve sin animación).
  const lectura = document.createElement("span");
  lectura.className = "aviso-lectura";
  lectura.textContent = textos.join(" · ");

  // Cinta que se mueve: dos copias idénticas seguidas para que el bucle no tenga cortes.
  const cinta = document.createElement("span");
  cinta.className = "aviso-cinta";
  cinta.setAttribute("aria-hidden", "true");

  barra.append(lectura, cinta);
  document.currentScript.after(barra);

  function crearGrupo(veces) {
    const grupo = document.createElement("span");
    grupo.className = "aviso-grupo";
    for (let i = 0; i < veces; i += 1) {
      for (const texto of textos) {
        const item = document.createElement("span");
        item.className = "aviso-item";
        item.textContent = texto;
        grupo.append(item);
      }
    }
    return grupo;
  }

  let anchoMontado = 0;
  function montar() {
    const ancho = barra.clientWidth;
    if (!ancho || ancho === anchoMontado) return;
    anchoMontado = ancho;
    // Repite los mensajes hasta llenar la pantalla, para que nunca quede hueco.
    let veces = 1;
    let grupo = crearGrupo(veces);
    cinta.replaceChildren(grupo);
    const anchoUnaVez = grupo.getBoundingClientRect().width;
    if (anchoUnaVez < ancho) {
      veces = Math.ceil(ancho / anchoUnaVez);
      grupo = crearGrupo(veces);
      cinta.replaceChildren(grupo);
    }
    cinta.append(grupo.cloneNode(true));
    const segundos = grupo.getBoundingClientRect().width / Math.max(aviso.velocidad, 1);
    cinta.style.setProperty("--aviso-duracion", segundos + "s");
  }

  montar();
  new ResizeObserver(montar).observe(barra);
})();
