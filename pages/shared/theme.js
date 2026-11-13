// Theme toggle — light default, dark opt-in only (no auto-detection).
// User preference is stored and restored; no prefers-color-scheme sniffing.
function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  const btn = document.getElementById('themeBtn');
  if (btn) {
    // SVG swap instead of emoji — cleaner, accessible
    btn.innerHTML = isDark
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
  }
  try { localStorage.setItem('vishwakarma-theme', isDark ? 'dark' : 'light'); } catch { /* localStorage may be restricted */ }
}

function initTheme() {
  try {
    const saved = localStorage.getItem('vishwakarma-theme');
    if (saved === 'dark') {
      document.documentElement.classList.add('dark');
      const btn = document.getElementById('themeBtn');
      if (btn) btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>';
    }
  } catch { /* localStorage may be restricted */ }
}

// Expose for inline onclick handlers
window.toggleTheme = toggleTheme;

document.addEventListener('DOMContentLoaded', initTheme);
