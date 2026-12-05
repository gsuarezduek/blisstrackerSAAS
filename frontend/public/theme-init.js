// Aplica el modo oscuro antes del primer render (sin parpadeo). Vive en un archivo y
// no inline en index.html para que la Content-Security-Policy no necesite
// 'unsafe-inline' en script-src (ver vercel.json).
(function() {
  try {
    // 1. Parámetro ?theme= en la URL (pasado al redirigir desde subdominio — tiene prioridad)
    var theme = new URLSearchParams(window.location.search).get('theme');
    // 2. localStorage (mismo origen)
    if (!theme) theme = localStorage.getItem('theme');
    // 3. Cookie compartida entre subdominios
    if (!theme) {
      var m = document.cookie.match(/(?:^|;\s*)theme=([^;]*)/);
      theme = m ? m[1] : null;
    }
    if (theme === 'dark') document.documentElement.classList.add('dark');
  } catch(e) {}
})();
