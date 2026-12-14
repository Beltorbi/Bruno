const storageKey = "bs-barber-map-consent";
const lifetime = 180 * 24 * 60 * 60 * 1000;
const map = document.getElementById("map-frame");
const placeholder = document.getElementById("map-placeholder");
const title = document.getElementById("map-consent-title");
const status = document.getElementById("map-consent-status");

function readChoice() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && typeof saved.accepted === "boolean" && saved.expires > Date.now()) {
      return saved.accepted;
    }
  } catch {
    // Visitors can still choose when browser storage is unavailable.
  }
  return null;
}

function render(accepted, showPreferences = false) {
  const showMap = accepted === true && !showPreferences;
  map.hidden = !showMap;
  placeholder.hidden = showMap;
  if (showMap) {
    if (!map.hasAttribute("src")) map.src = map.dataset.src;
  } else {
    map.removeAttribute("src");
  }
  status.hidden = accepted !== false;
}

function saveChoice(accepted) {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ accepted, expires: Date.now() + lifetime }));
  } catch {
    // Apply the choice for the current page.
  }
  render(accepted);
  if (accepted) map.focus();
  else title.focus();
}

function openPreferences() {
  render(readChoice(), true);
  title.focus({ preventScroll: true });
  title.scrollIntoView({ block: "center" });
}

document.getElementById("map-accept").addEventListener("click", () => saveChoice(true));
document.getElementById("map-reject").addEventListener("click", () => saveChoice(false));
document.getElementById("map-preferences").addEventListener("click", (event) => {
  event.preventDefault();
  openPreferences();
});
window.addEventListener("storage", (event) => {
  if (event.key === storageKey || event.key === null) render(readChoice());
});

if (location.hash === "#preferencias-cookies") openPreferences();
else render(readChoice());
