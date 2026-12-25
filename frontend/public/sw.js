/* Service worker do Robô Trader IA — só para o app poder ser instalado e abrir
 * a "casca" sem internet. NUNCA guarda dados: chamadas ao Worker (outro
 * domínio) e qualquer /api passam direto para a rede, então nada financeiro
 * fica velho no cache. */
const CACHE = "tradebinance-shell-v2";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/favicon.svg", "/icons/icon-192.png"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api")) return; // dados: sempre rede

  if (req.mode === "navigate") {
    // Página: rede primeiro (sempre a versão nova); sem internet, a última guardada.
    event.respondWith(
      fetch(req)
        .then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put("/", copy));
          return resp;
        })
        .catch(() => caches.match("/").then((r) => r || Response.error()))
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    // Arquivos com hash no nome nunca mudam: cache primeiro.
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((resp) => {
            if (resp.ok) {
              const copy = resp.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return resp;
          })
      )
    );
  }
});

/* ── Avisos (Web Push) ────────────────────────────────────────────────────
 * Sinal novo = ícone LARANJA. Alerta do robô em conta real / crítico = ícone
 * VERMELHO e fica na tela até alguém tocar. Também põe a marca no ícone do app. */
self.addEventListener("push", (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (e) {
    d = { body: event.data ? event.data.text() : "" };
  }
  const signal = d.level === "signal";
  const options = {
    body: d.body || "",
    icon: signal ? "/icons/icon-orange-192.png" : "/icons/icon-red-192.png",
    badge: "/icons/badge-72.png",
    requireInteraction: !signal,
    data: { url: d.url || "/" },
  };
  if (d.tag) {
    options.tag = d.tag;
    options.renotify = true;
  }
  const tasks = [self.registration.showNotification(d.title || "Robô Trader IA", options)];
  if (self.navigator && self.navigator.setAppBadge) tasks.push(self.navigator.setAppBadge().catch(() => undefined));
  event.waitUntil(Promise.all(tasks));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.focus();
      return self.clients.openWindow(url);
    })
  );
});
