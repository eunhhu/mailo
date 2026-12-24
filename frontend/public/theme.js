// Runs before first paint so a saved theme never flashes the other one.
const saved = localStorage.getItem("mailo-theme");
if (saved === "light" || saved === "dark") document.documentElement.dataset.theme = saved;
