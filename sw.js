// Faz o painel funcionar como aplicativo instalável.
// Guarda só a "casca" do app; os números sempre vêm da internet.
const CACHE = 'painel-v5';
const CASCA = ['./', './index.html', './manifest.webmanifest', './icones/icone-192.png', './icones/icone-512.png', './icones/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CASCA.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase e afins: sempre direto da internet
  // Primeiro tenta a internet (para pegar sempre a versão nova); sem internet, usa a cópia guardada
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }) // sempre confere com o servidor se há versão nova
      .then((r) => { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); return r; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
  );
});

// Avisos do sino no celular: chegam da função "push" do Supabase, mesmo com o Painel fechado.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { titulo: 'Painel', texto: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titulo || 'Painel Alphaville', {
    body: d.texto || '', tag: d.tag || undefined, renotify: !!d.tag,
    icon: './icones/icone-192.png', badge: './icones/icone-192.png',
    data: { url: new URL(d.url || './', self.registration.scope).href },
  }));
});

// Tocou na notificação: abre o Painel na guia certa (ou usa a janela que já estava aberta)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (lista) => {
    for (const c of lista) {
      if (c.url.startsWith(self.registration.scope)) {
        try { await c.focus(); if ('navigate' in c) await c.navigate(url); return; } catch {}
      }
    }
    return self.clients.openWindow(url);
  }));
});
