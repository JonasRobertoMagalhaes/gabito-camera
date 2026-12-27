'use strict';
// A página abre sem internet depois da primeira vez, mas com internet vem sempre a versão nova: ao abrir, baixa TODOS os
// arquivos e só então troca os guardados (nunca fica meio velha, meio nova). Sem internet, usa os guardados.
const CAIXA = 'gabito-camera';
const ARQUIVOS = ['index.html', 'estilo.css', 'ligacao.js', 'app.js'];

async function baixa() {
  const limite = AbortSignal.timeout(4000);
  const respostas = await Promise.all(ARQUIVOS.map(async a => {
    const r = await fetch(a, { cache: 'no-cache', signal: limite });
    if (!r.ok) throw new Error(a + ': ' + r.status);
    return new Response(await r.blob(), { status: 200, headers: r.headers });
  }));
  const caixa = await caches.open(CAIXA);
  await Promise.all(respostas.map((r, i) => caixa.put(ARQUIVOS[i], r)));
}

self.addEventListener('install', e => e.waitUntil(baixa().then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const abre = e.request.mode === 'navigate';
  e.respondWith((async () => {
    if (abre) await baixa().catch(() => {});
    const caixa = await caches.open(CAIXA);
    const guardado = await caixa.match(abre ? 'index.html' : e.request, { ignoreSearch: true });
    return guardado || fetch(e.request);
  })());
});
