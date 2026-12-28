// sw.js - Service worker de SaikiTeck (K-01: la app abre y vende sin internet)
//
// Qué hace:
//  · Guarda al instalarse el "cascarón" de la app (HTML, CSS, JS, íconos) y las
//    librerías externas (Firebase SDK, lector de códigos), para que abra sin red.
//  · Archivos propios: primero la red (siempre la versión más nueva) y, si no
//    hay red o tarda más de 3 s, la copia guardada. La copia es siempre de una
//    sola versión: se guarda completa al instalarse y no se cambia por partes.
//  · Librerías externas y fuentes: copia guardada primero (sus URLs llevan versión).
//  · NO toca los datos: Firestore, Auth, Cloud Functions y Mercado Pago pasan
//    directo. Los datos sin conexión los resuelve Firestore en el dispositivo.
//
// Al publicar una versión nueva basta con cambiar VERSION para que todos los
// dispositivos descarguen de nuevo el cascarón completo.

const VERSION = 'saikiteck-v35';
const CACHE_APP = `${VERSION}-app`;
const CACHE_EXT = `${VERSION}-ext`;
const ESPERA_RED_MS = 3000;        // para abrir la página
const ESPERA_ARCHIVO_MS = 15000;    // para los archivos de una página que ya vino de la red

const ARCHIVOS_APP = [
    './',
    'index.html',
    'manifest.webmanifest',
    'css/styles.css',
    'css/glass.css',
    'img/logo_saikiteck.png',
    'img/logo_saikiteck_claro.png',
    'img/icon-192.png',
    'img/icon-512.png',
    'js/app.js',
    'js/firebase-config.js',
    'js/modules/acceso.js',
    'js/modules/accesibilidad.js',
    'js/modules/bienvenida.js',
    'js/modules/adminPanel.js',
    'js/modules/auditoria.js',
    'js/modules/avisos.js',
    'js/modules/configuracion.js',
    'js/modules/dashboard.js',
    'js/modules/gastos.js',
    'js/modules/descargas.js',
    'js/modules/dialogos.js',
    'js/modules/escaner.js',
    'js/modules/fechasUtil.js',
    'js/modules/mercadopago.js',
    'js/modules/mpConexion.js',
    'js/modules/errores.js',
    'js/modules/paquetes.js',
    'js/modules/panelSaikiTeck.js',
    'js/modules/pedidos.js',
    'js/modules/planes.js',
    'js/modules/caja.js',
    'js/modules/cierre.js',
    'js/modules/historial.js',
    'js/modules/limites.js',
    'js/modules/version.js',
    'js/modules/reloj.js',
    'js/modules/totales.js',
    'js/modules/cajaUI.js',
    'js/modules/clientes.js',
    'js/modules/codigos.js',
    'js/modules/productos.js',
    'js/modules/proveedores.js',
    'js/modules/reportes.js',
    'js/modules/reposicion.js',
    'js/modules/servidor.js',
    'js/modules/storage.js',
    'js/modules/tema.js',
    'js/modules/terminales.js',
    'js/modules/ui.js',
    'js/modules/usuarios.js',
    'js/modules/util.js',
    'js/modules/ventas.js',
    // V-10: librerías servidas desde el propio hosting (antes desde CDN)
    'vendor/zxing-library-0.20.0.min.js',
    'vendor/firebase-app-compat.js',
    'vendor/firebase-auth-compat.js',
    'vendor/firebase-firestore-compat.js'
];

const LIBRERIAS_EXTERNAS = [];

// Dominios externos cuyas respuestas se guardan al usarse (solo las fuentes)
const HOSTS_EXTERNOS_CACHEABLES = [
    'fonts.googleapis.com', 'fonts.gstatic.com'
];

self.addEventListener('install', (evento) => {
    evento.waitUntil((async () => {
        const app = await caches.open(CACHE_APP);
        const ext = await caches.open(CACHE_EXT);
        // El código se guarda completo o no se instala: una copia a la que le falte un
        // módulo no abre sin internet. Si falla, sigue la versión anterior y se reintenta.
        const esImagen = url => url.startsWith('img/');
        await Promise.all([
            ...ARCHIVOS_APP.filter(url => !esImagen(url)).map(async url => {
                const respuesta = await fetch(new Request(url, { cache: 'reload' }));
                if (!esLoQueSePidio(respuesta, url === './' || url === 'index.html')) throw new Error(`No se pudo guardar ${url}`);
                await app.put(url, respuesta);
            }),
            ...ARCHIVOS_APP.filter(esImagen).map(url =>
                app.add(new Request(url, { cache: 'reload' })).catch(e => console.warn('[SW] No se guardó', url, e))),
            ...LIBRERIAS_EXTERNAS.map(url =>
                ext.add(new Request(url, { mode: 'no-cors' })).catch(e => console.warn('[SW] No se guardó', url, e)))
        ]);
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (evento) => {
    evento.waitUntil((async () => {
        const vigentes = [CACHE_APP, CACHE_EXT];
        for (const nombre of await caches.keys()) {
            // saiteck- era el nombre de las copias hasta la V 1.8.1
            if (/^sai(ki)?teck-/.test(nombre) && !vigentes.includes(nombre)) await caches.delete(nombre);
        }
        await self.clients.claim();
    })());
});

function conLimite(promesa, ms) {
    return new Promise((resolver, rechazar) => {
        const t = setTimeout(() => rechazar(new Error('tiempo agotado')), ms);
        promesa.then(r => { clearTimeout(t); resolver(r); }, e => { clearTimeout(t); rechazar(e); });
    });
}

/**
 * Páginas abiertas con la copia guardada (red lenta o sin red). Sus archivos salen de
 * la misma copia: mezclar módulos de dos versiones podía dejar la app a medias (I-03).
 */
const paginasDeCopia = new Set();

/**
 * D-17: un archivo que ya no existe podía llegar como la página principal con
 * respuesta correcta. Un .js, un .css o una imagen nunca son HTML.
 */
const esLoQueSePidio = (respuesta, esNavegacion) =>
    respuesta.ok && (esNavegacion || !(respuesta.headers.get('content-type') || '').includes('text/html'));

async function archivoPropio(solicitud, { esNavegacion, pagina }) {
    const cache = await caches.open(CACHE_APP);
    const copia = async () => await cache.match(solicitud, { ignoreSearch: true })
        || (esNavegacion ? await cache.match('index.html') || await cache.match('./') : null);

    if (!esNavegacion && paginasDeCopia.has(pagina)) {
        const guardada = await copia();
        if (guardada) return guardada;
    }

    let respuesta = null;
    const red = fetch(solicitud);
    try {
        respuesta = await conLimite(red, esNavegacion ? ESPERA_RED_MS : ESPERA_ARCHIVO_MS);
        if (esLoQueSePidio(respuesta, esNavegacion)) return respuesta;
    } catch (_) { /* sin red o demasiado lenta */ }

    const guardada = await copia();
    if (guardada) {
        if (esNavegacion && pagina) paginasDeCopia.add(pagina);
        return guardada;
    }
    if (respuesta) return respuesta.ok ? new Response('No existe', { status: 404 }) : respuesta;
    return red;   // tardó, pero quizá aún llegue
}

async function copiaPrimero(solicitud) {
    const cache = await caches.open(CACHE_EXT);
    const guardada = await cache.match(solicitud);
    if (guardada) return guardada;
    const respuesta = await fetch(solicitud);
    // ok = 200; opaque = recurso de otro dominio cargado sin CORS (scripts)
    if (respuesta.ok || respuesta.type === 'opaque') cache.put(solicitud, respuesta.clone());
    return respuesta;
}

self.addEventListener('fetch', (evento) => {
    const solicitud = evento.request;
    if (solicitud.method !== 'GET') return;

    const url = new URL(solicitud.url);

    // El regreso de OAuth lo atiende una Cloud Function: nunca desde la copia guardada
    if (url.origin === self.location.origin && url.pathname.startsWith('/mp/')) return;

    // La página de ventas (/home) es pública y aparte de la app: nunca desde la copia guardada
    if (url.origin === self.location.origin && (url.pathname === '/home' || url.pathname.startsWith('/home/'))) return;

    if (url.origin === self.location.origin) {
        const esNavegacion = solicitud.mode === 'navigate';
        evento.respondWith(archivoPropio(solicitud, {
            esNavegacion, pagina: esNavegacion ? evento.resultingClientId : evento.clientId
        }));
        return;
    }

    if (HOSTS_EXTERNOS_CACHEABLES.includes(url.hostname)) {
        evento.respondWith(copiaPrimero(solicitud));
    }
    // Todo lo demás (Firestore, Auth, Functions, Mercado Pago) pasa sin tocarse
});

// ─── Notificaciones (V 1.10) ───
// El servidor (functions/avisos.js) manda { titulo, cuerpo, tipo }.
self.addEventListener('push', (evento) => {
    let aviso = {};
    try { aviso = evento.data.json(); } catch (_) { /* sin contenido */ }
    evento.waitUntil(self.registration.showNotification(aviso.titulo || 'SaikiTeck', {
        body: aviso.cuerpo || '', icon: 'img/icon-192.png', lang: 'es-MX', tag: aviso.tipo, renotify: Boolean(aviso.tipo)
    }));
});

self.addEventListener('notificationclick', (evento) => {
    evento.notification.close();
    evento.waitUntil((async () => {
        const paginas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const app = paginas.find(p => !new URL(p.url).pathname.startsWith('/home'));
        await (app ? app.focus() : self.clients.openWindow('./'));
    })());
});
