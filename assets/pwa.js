(() => {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const install = document.getElementById('installHub');
  const guide = document.getElementById('installGuide');
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!standalone && ios) guide.hidden = false;

  if (!standalone) window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    guide.hidden = true;
    install.hidden = false;
    install.onclick = () => {
      install.hidden = true;
      event.prompt();
    };
  });
  window.addEventListener('appinstalled', () => {
    install.hidden = guide.hidden = true;
  });

  const offline = document.createElement('div');
  offline.className = 'offline-status';
  offline.role = 'status';
  offline.textContent = 'Offline · Salvataggio non disponibile';
  document.body.append(offline);
  function updateConnection() {
    offline.hidden = navigator.onLine;
  }
  updateConnection();
  window.addEventListener('online', updateConnection);
  window.addEventListener('offline', updateConnection);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./index.php?worker', {scope:'./'})
      .catch(error => console.warn('Project Hub: servizio offline non disponibile', error));
  }
})();
