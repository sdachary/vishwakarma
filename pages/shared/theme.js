// Called from HTML onclick — exported to window so eslint knows it's used.
function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  const btn = document.getElementById('themeBtn');
  if (btn) btn.textContent = isDark ? '☀' : '☾';
  try { localStorage.setItem('vishwakarma-theme', isDark ? 'dark' : 'light'); } catch { /* localStorage may be restricted */ }
}

function initTheme() {
  try {
    const saved = localStorage.getItem('vishwakarma-theme');
    if (saved === 'dark') {
      document.documentElement.classList.add('dark');
      const btn = document.getElementById('themeBtn');
      if (btn) btn.textContent = '☀';
    }
  } catch { /* localStorage may be restricted */ }
}

// Expose for inline onclick handlers (eslint no-unused-vars guard)
window.toggleTheme = toggleTheme;

document.addEventListener('DOMContentLoaded', initTheme);
