// Service worker do Assessor da Casa: instalação como app e notificações push.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Sem cache offline de dados financeiros: tudo vem sempre do servidor.
self.addEventListener('fetch', () => {});

self.addEventListener('push', (event) => {
  let dados = { titulo: 'Assessor da Casa', corpo: '', url: '/' };
  try { dados = { ...dados, ...event.data.json() }; } catch { if (event.data) dados.corpo = event.data.text(); }
  event.waitUntil(
    self.registration.showNotification(dados.titulo, {
      body: dados.corpo,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: dados.url },
      tag: dados.tag || undefined,
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((lista) => {
      for (const c of lista) { if ('focus' in c) { c.navigate(url); return c.focus(); } }
      return self.clients.openWindow(url);
    })
  );
});
