// If the site is served by the backend itself (Render), leave empty.
// If served from GitHub Pages, set this to your Render backend URL, e.g.:
// window.QAROO_API_BASE = "https://qaroo-ai-human.onrender.com";
window.QAROO_API_BASE = window.QAROO_API_BASE || "";
window.QAROO_API = (path) => (window.QAROO_API_BASE || "") + path;
