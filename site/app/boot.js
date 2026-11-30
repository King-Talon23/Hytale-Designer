// Runs synchronously right after <main> parses so the app or connect shell paints on frame 1 (zero blank screen, CSP-safe).
try {
  const id = localStorage.getItem('hd_has_game') ? 'app' : 'connect';
  const el = document.getElementById(id);
  if (el) el.hidden = false;
} catch {
  /* storage blocked */
}
