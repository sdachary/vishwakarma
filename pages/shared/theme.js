function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  const btn = document.getElementById('themeBtn');
  if (btn) btn.textContent = isDark ? '☀' : '☾';
  try { localStorage.setItem('vishwakarma-theme', isDark ? 'dark' : 'light'); } catch (_) { /* localStorage may be restricted */ }
}

function initTheme() {
  try {
    const saved = localStorage.getItem('vishwakarma-theme');
    if (saved === 'dark') {
      document.documentElement.classList.add('dark');
      const btn = document.getElementById('themeBtn');
      if (btn) btn.textContent = '☀';
    }
  } catch (_) { /* localStorage may be restricted */ }
}

document.addEventListener('DOMContentLoaded', initTheme);
