// Service worker do Assessor da Casa: instalação como app e notificações push.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Sem cache offline de dados financeiros: tudo vem sempre do servidor.
// Única exceção: "Compartilhar > Assessor" de outro app. O arquivo fica guardado só até o app abrir e pegá-lo.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || url.pathname !== '/compartilhar') return;
  event.respondWith((async () => {
    try {
      const form = await event.request.formData();
      const cache = await caches.open('compartilhado');
      for (const k of await cache.keys()) await cache.delete(k);
      const arq = form.getAll('arquivo').find((f) => f && typeof f !== 'string' && f.size > 0);
      if (arq) await cache.put('/compartilhado/arquivo', new Response(arq, { headers: { 'Content-Type': arq.type || 'application/octet-stream', 'X-Nome': encodeURIComponent(arq.name || 'arquivo') } }));
      const texto = [form.get('titulo'), form.get('texto'), form.get('link')].filter((x) => typeof x === 'string' && x.trim()).join(' ');
      if (texto) await cache.put('/compartilhado/texto', new Response(texto));
    } catch (e) { /* segue para o app mesmo assim */ }
    return Response.redirect('/?aba=lancar&compartilhado=1', 303);
  })());
});

self.addEventListener('push', (event) => {
  let dados = { titulo: 'Assessor da Casa', corpo: '', url: '/' };
  try { dados = { ...dados, ...event.data.json() }; } catch { if (event.data) dados.corpo = event.data.text(); }
  event.waitUntil(
    self.registration.showNotification(dados.titulo, {
      body: dados.corpo,
      icon: '/icon-192.png',
      badge: '/badge-96.png',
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
