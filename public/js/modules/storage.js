// storage.js - Módulo para manejo de datos en Firestore

const aObjeto = doc => ({ ...doc.data(), id: doc.id }); // el id real siempre prevalece

// ── Sincronización incremental (costos) ──
// Un listener normal vuelve a cobrar TODOS sus documentos cada vez que la app
// abre o regresa tras más de 30 minutos sin conexión. Para las colecciones
// que solo crecen (no se borran documentos; ver firestore.rules), la app puede
// leer lo que ya tiene en el caché del dispositivo y pedir al servidor solo lo
// que cambió desde la última vez (`updatedAt` mayor a la marca guardada).
const SYNC_VERSION = 1;
/** Cada cuántos días se vuelve a leer todo, por si el caché del dispositivo perdió algo */
export const DIAS_SINCRONIZACION_COMPLETA = 7;
const MS_DIA = 24 * 60 * 60 * 1000;
/** Tras la lectura completa se deja pasar el arranque antes de cambiar de escucha */
const ESPERA_RELEVO_MS = 3000;
const claveSync = (clave) => `saiteck:sync:v${SYNC_VERSION}:${window.currentUser?.uid || ''}:${clave}`;

function leerSync(clave) {
    try {
        const r = JSON.parse(localStorage.getItem(claveSync(clave)) || 'null');
        return r && r.v === SYNC_VERSION ? r : null;
    } catch (_) { return null; }
}

function guardarSync(clave, datos) {
    try { localStorage.setItem(claveSync(clave), JSON.stringify({ v: SYNC_VERSION, ...datos })); } catch (_) { /* sin almacenamiento local: la próxima vez se lee completo */ }
}

/** El documento con `updatedAt` más reciente (ya confirmado por el servidor), o null */
function masReciente(docs, campo = 'updatedAt') {
    let mejor = null;
    for (const d of docs) {
        const t = d.get(campo);
        if (!t || typeof t.toMillis !== 'function') continue; // pendiente de llegar al servidor
        if (!mejor || t.seconds > mejor.t.seconds || (t.seconds === mejor.t.seconds && t.nanoseconds > mejor.t.nanoseconds)) {
            mejor = { t, id: d.id };
        }
    }
    return mejor;
}

/**
 * Marcas de borrado: en las colecciones donde sí se borran documentos
 * (productos, clientes, proveedores, pedidos), cada borrado deja además
 * `eliminados/{coleccion}__{id}` con la hora del servidor. Así otro dispositivo
 * que sincroniza de forma incremental se entera del borrado y lo quita de su caché.
 */
export const COLECCION_ELIMINADOS = 'eliminados';
const idEliminado = (coleccion, docId) => `${coleccion}__${docId}`;
const clavePorQuitar = (clave) => `saiteck:sync:v${SYNC_VERSION}:${window.currentUser?.uid || ''}:${clave}:porQuitar`;

function leerPorQuitar(clave) {
    try { return JSON.parse(localStorage.getItem(clavePorQuitar(clave)) || '[]'); } catch (_) { return []; }
}
function guardarPorQuitar(clave, ids) {
    try {
        if (ids.length) localStorage.setItem(clavePorQuitar(clave), JSON.stringify(ids));
        else localStorage.removeItem(clavePorQuitar(clave));
    } catch (_) { /* sin almacenamiento local */ }
}

/**
 * B-06: escuchas de la misma colección con marcas distintas pedían los mismos
 * cambios por separado (cada venta nueva se cobraba dos veces: ventana y fiado;
 * cada marca de borrado, hasta cinco). Las de un mismo grupo piden desde la
 * marca MÁS ANTIGUA de todas: al ser la misma consulta, el SDK la comparte y se
 * cobra una vez. El valor se conserva un minuto para que coincidan las que
 * arrancan juntas al abrir la app.
 */
const VIGENCIA_GRUPO_MS = 60 * 1000;
const gruposSync = new Map();   // uid:grupo → { desde: {s, n}, en }
function desdeCompartido(grupo, claves, propia) {
    const llave = `${window.currentUser?.uid || ''}:${grupo}`;
    const antes = (a, b) => a.s < b.s || (a.s === b.s && a.n <= b.n);
    const guardado = gruposSync.get(llave);
    if (guardado && Date.now() - guardado.en < VIGENCIA_GRUPO_MS && antes(guardado.desde, propia)) return guardado.desde;
    let desde = { s: propia.s, n: propia.n };
    for (const clave of claves) {
        const r = leerSync(clave);
        if (r && decidirSincronizacion(r) === 'incremental' && antes(r, desde)) desde = { s: r.s, n: r.n };
    }
    gruposSync.set(llave, { desde, en: Date.now() });
    return desde;
}

/** Claves de sincronización de una cuenta que comparten la escucha de borrados */
const borrablesVistos = () => {
    try { return JSON.parse(localStorage.getItem(claveSync('borrables')) || '[]'); } catch (_) { return []; }
};
function anotarBorrable(clave) {
    const vistos = borrablesVistos();
    if (vistos.includes(clave)) return;
    try { localStorage.setItem(claveSync('borrables'), JSON.stringify([...vistos, clave])); } catch (_) { /* sin almacenamiento local */ }
}

/** Decide cómo arrancar: 'completa' (leer todo) o 'incremental' (caché + cambios) */
export function decidirSincronizacion(registro, { persistencia = true, ahora = Date.now() } = {}) {
    if (!persistencia || !registro || !registro.testigo || typeof registro.s !== 'number') return 'completa';
    if (!(ahora - (registro.completa || 0) < DIAS_SINCRONIZACION_COMPLETA * MS_DIA)) return 'completa';
    return 'incremental';
}

export const StorageManager = {
    /** Cómo arrancó cada sincronización incremental: 'completa' o 'incremental' (diagnóstico y pruebas) */
    modoSync: {},

    /** Pasar de la lectura completa al modo incremental dentro de la misma sesión (D-08) */
    relevarLecturaCompleta: true,

    // Obtener la colección del usuario actual
    getUserCollection(collectionName) {
        if (!window.currentUser) {
            throw new Error('Usuario no autenticado');
        }
        return window.db.collection('users')
            .doc(window.currentUser.uid)
            .collection(collectionName);
    },

    /** Referencia a un documento. Sin docId genera un id nuevo (sin escribir nada). */
    getDocRef(collectionName, docId = null) {
        const collection = this.getUserCollection(collectionName);
        return docId ? collection.doc(String(docId)) : collection.doc();
    },

    marcaServidor() {
        return firebase.firestore.FieldValue.serverTimestamp();
    },

    /**
     * Ejecuta `fn(transaction)` de forma atómica: o se aplican todas las
     * escrituras o ninguna. Si otro dispositivo cambia un documento leído,
     * Firestore repite la función con los datos nuevos. Requiere conexión.
     * Los errores se propagan al llamador.
     */
    runTransaction(fn) {
        return window.db.runTransaction(fn);
    },

    /**
     * ¿La tienda lleva inventario? Leído dentro de la transacción: si otro equipo
     * cambia el ajuste en ese momento, Firestore la repite y el stock congelado no
     * se mueve. Va antes de la primera escritura, como toda lectura.
     */
    async llevaInventarioEn(tx) {
        const ajustes = await tx.get(this.getDocRef('configuracion', 'ventas'));
        return ajustes.data()?.llevarInventario !== false;
    },

    /**
     * Lote de escrituras atómico. A diferencia de runTransaction, funciona SIN
     * conexión: Firestore lo guarda en el dispositivo (persistencia) y lo envía
     * solo cuando vuelve el internet. No puede leer, por eso el stock se
     * descuenta con incremento().
     */
    lote() {
        return window.db.batch();
    },

    /**
     * Confirma un lote sin quedarse colgado sin conexión: con red espera al
     * servidor; sin red (o si tarda más de `esperaMs`) lo da por guardado en el
     * dispositivo, y Firestore lo envía solo al volver el internet.
     * @returns {Promise<{pendiente: boolean}>}
     */
    async confirmarLote(lote, esperaMs = 15000) {
        const envio = lote.commit();
        envio.catch(error => console.error('Un lote guardado en el dispositivo fue rechazado al sincronizar:', error));
        if (!this.hayRed()) return { pendiente: true };
        let temporizador;
        const resultado = await Promise.race([
            envio.then(() => 'ok'),
            new Promise(resolver => { temporizador = setTimeout(() => resolver('lento'), esperaMs); })
        ]).finally(() => clearTimeout(temporizador));
        return { pendiente: resultado === 'lento' };
    },

    /** Suma (o resta) en el servidor, sin necesidad de leer el valor actual */
    incremento(n) {
        return firebase.firestore.FieldValue.increment(n);
    },

    /** El navegador cree que hay red (no garantiza que Firebase responda) */
    hayRed() {
        return navigator.onLine !== false;
    },

    /** Avisa cuando el dispositivo gana o pierde la conexión. Devuelve un cancelador. */
    alCambiarConexion(callback) {
        const enLinea   = () => callback(true);
        const sinLinea  = () => callback(false);
        window.addEventListener('online',  enLinea);
        window.addEventListener('offline', sinLinea);
        return () => {
            window.removeEventListener('online',  enLinea);
            window.removeEventListener('offline', sinLinea);
        };
    },

    /**
     * ¿La persistencia en el dispositivo quedó activa? Sin ella no hay ventas
     * sin conexión. Se resuelve cuando firebase-config.js termina de activarla.
     */
    async persistenciaActiva() {
        try { await window.persistenciaLista; } catch (_) { /* ya registrado en consola */ }
        return window.persistenciaOffline === 'activa';
    },

    // Cargar todos los documentos.
    // Los errores SE PROPAGAN: devolver [] hacía que un fallo de lectura se
    // viera igual que un inventario vacío y se operara sobre datos falsos.
    async loadAll(collectionName) {
        const collection = this.getUserCollection(collectionName);
        const snapshot = await collection.orderBy('updatedAt', 'desc').get();
        return snapshot.docs.map(aObjeto);
    },

    /** Consulta por igualdad (usada para validar dependencias). Propaga errores. */
    async queryWhere(collectionName, campo, valor) {
        const snapshot = await this.getUserCollection(collectionName).where(campo, '==', valor).get();
        return snapshot.docs.map(aObjeto);
    },

    // Agregar un documento
    async add(collectionName, data) {
        try {
            const collection = this.getUserCollection(collectionName);
            const docRef = await collection.add({
                ...data,
                createdAt: this.marcaServidor(),
                updatedAt: this.marcaServidor()
            });

            return { success: true, id: docRef.id };
        } catch (error) {
            console.error('Error al agregar documento:', error);
            return { success: false, error: error.message, original: error };
        }
    },

    // Actualizar un documento
    async update(collectionName, docId, data) {
        try {
            const collection = this.getUserCollection(collectionName);
            await collection.doc(docId).update({
                ...data,
                updatedAt: this.marcaServidor()
            });

            return { success: true };
        } catch (error) {
            console.error('Error al actualizar documento:', error);
            return { success: false, error: error.message, original: error };
        }
    },

    /**
     * Deja la marca de borrado de `coleccion/docId` en la misma transacción o
     * lote que borra el documento (ver COLECCION_ELIMINADOS).
     */
    marcarEliminado(escritor, coleccion, docId) {
        const ref = this.getUserCollection(COLECCION_ELIMINADOS).doc(idEliminado(coleccion, docId));
        escritor.set(ref, { coleccion, docId: String(docId), updatedAt: this.marcaServidor() });
    },

    // Eliminar un documento
    async delete(collectionName, docId) {
        try {
            const lote = window.db.batch();
            lote.delete(this.getUserCollection(collectionName).doc(docId));
            this.marcarEliminado(lote, collectionName, docId);
            await lote.commit();

            return { success: true };
        } catch (error) {
            console.error('Error al eliminar documento:', error);
            return { success: false, error: error.message, original: error };
        }
    },

    // Escuchar cambios en tiempo real.
    // Con { metadata: true } el callback recibe un segundo argumento
    // { pendientes, idsPendientes, desdeCache }: documentos que aún no llegan al servidor.
    //
    // Opciones para NO descargar toda la colección (T-01):
    //   donde: [[campo, operador, valor], ...]   filtros de Firestore
    //   orden: [campo, 'asc'|'desc'] | null      por omisión updatedAt desc; null = sin orden
    //   limite: número máximo de documentos
    //   incremental: clave de sincronización incremental (ver _escucharIncremental)
    //   campoMarca: campo con la hora del servidor de la última escritura
    // Cuidado: filtrar por un campo y ordenar por OTRO exige un índice compuesto;
    // filtrar y ordenar por el mismo campo (o filtrar solo por igualdad sin
    // orden) no.
    //
    // Devuelve la función para dejar de escuchar. Para esperar la primera carga
    // (una sola lectura inicial) usa escuchar().
    onSnapshot(collectionName, callback, opciones = {}) {
        return this.escuchar(collectionName, callback, opciones).detener;
    },

    /**
     * Escucha UN documento de la cuenta (users/{uid}/{coleccion}/{docId}).
     * `callback(datos|null)`: null si el documento no existe.
     * @returns {Function} para dejar de escuchar
     */
    escucharDocumento(collectionName, docId, callback, alFallar = null) {
        return this._escucharRef(this.getDocRef(collectionName, docId), callback, alFallar);
    },

    /**
     * Escucha un documento de una colección RAÍZ que escribe el servidor
     * (por ejemplo mpOrdenes/{orderId}); las reglas solo dejan leer los propios.
     */
    escucharDocumentoRaiz(collectionName, docId, callback, alFallar = null) {
        return this._escucharRef(window.db.collection(collectionName).doc(String(docId)), callback, alFallar);
    },

    _escucharRef(ref, callback, alFallar) {
        try {
            return ref.onSnapshot(
                snap => callback(snap.exists ? { ...snap.data(), id: snap.id } : null),
                error => {
                    console.warn(`Error al escuchar ${ref.path}:`, error);
                    alFallar?.(error);
                }
            );
        } catch (error) {
            console.warn('Error al escuchar documento:', error);
            alFallar?.(error);
            return () => {};
        }
    },

    /**
     * Igual que onSnapshot, pero además devuelve `primera`: una promesa que se
     * cumple con la primera carga (la del dispositivo si no hay red) y se
     * rechaza si esa primera carga falla. Así la app arranca con UNA lectura
     * por colección en lugar de leer y luego volver a escuchar.
     * @returns {{detener: Function, primera: Promise<object[]>}}
     */
    escuchar(collectionName, callback, { metadata = false, donde = [], orden, limite = null, esperaMs = 25000, incremental = null, campoMarca = 'updatedAt', borrables = false, grupo = null } = {}) {
        if (incremental) {
            return this._escucharIncremental(collectionName, callback, { metadata, donde, orden, limite, esperaMs, clave: incremental, campoMarca, borrables, grupo });
        }
        let resolverPrimera, rechazarPrimera, primeraListo = false;
        const primera = new Promise((res, rej) => { resolverPrimera = res; rechazarPrimera = rej; });
        primera.catch(() => { /* quien no espera la primera carga no necesita el error */ });
        const temporizador = setTimeout(() => {
            if (primeraListo) return;
            primeraListo = true;
            rechazarPrimera(new Error(`Tiempo de espera al leer ${collectionName}`));
        }, esperaMs);
        const terminarPrimera = (fn, valor) => {
            if (primeraListo) return;
            primeraListo = true;
            clearTimeout(temporizador);
            fn(valor);
        };
        let detener = () => { clearTimeout(temporizador); };

        try {
            let consulta = this.getUserCollection(collectionName);
            for (const [campo, operador, valor] of donde) consulta = consulta.where(campo, operador, valor);
            const [campoOrden, direccion] = orden === undefined ? ['updatedAt', 'desc'] : (orden || [null]);
            if (campoOrden) consulta = consulta.orderBy(campoOrden, direccion || 'asc');
            if (limite) consulta = consulta.limit(limite);

            const alRecibir = (snapshot) => {
                const docs = snapshot.docs.map(aObjeto);
                terminarPrimera(resolverPrimera, docs);
                if (!metadata) { callback(docs); return; }
                const idsPendientes = snapshot.docs.filter(d => d.metadata.hasPendingWrites).map(d => d.id);
                callback(docs, {
                    pendientes: idsPendientes.length,
                    idsPendientes,
                    desdeCache: snapshot.metadata.fromCache
                });
            };
            const alFallar = (error) => {
                // Se CONSERVAN los últimos datos conocidos (antes se
                // reemplazaban por una lista vacía) y se avisa a la app.
                console.error(`Error en snapshot de ${collectionName}:`, error);
                terminarPrimera(rechazarPrimera, error);
                window.appInstance?.notificarErrorSincronizacion?.(collectionName, error);
            };
            const cancelar = metadata
                ? consulta.onSnapshot({ includeMetadataChanges: true }, alRecibir, alFallar)
                : consulta.onSnapshot(alRecibir, alFallar);
            detener = () => { clearTimeout(temporizador); cancelar(); };
        } catch (error) {
            console.error('Error al escuchar cambios:', error);
            terminarPrimera(rechazarPrimera, error);
        }
        return { detener: () => detener(), primera };
    },

    /**
     * Al dividir una escucha incremental en varias, las nuevas parten de la marca
     * de la anterior: lo ya descargado sigue en el dispositivo y no se vuelve a cobrar.
     */
    heredarMarca(anterior, nuevas) {
        const registro = leerSync(anterior);
        if (!registro) return;
        for (const clave of nuevas) {
            if (leerSync(clave)) continue;
            const { v: _version, ...datos } = registro;
            guardarSync(clave, datos);
        }
    },

    /** Arma la consulta de escuchar() (filtros, orden y límite) */
    _consulta(collectionName, { donde = [], orden, limite = null } = {}) {
        let consulta = this.getUserCollection(collectionName);
        for (const [campo, operador, valor] of donde) consulta = consulta.where(campo, operador, valor);
        const [campoOrden, direccion] = orden === undefined ? ['updatedAt', 'desc'] : (orden || [null]);
        if (campoOrden) consulta = consulta.orderBy(campoOrden, direccion || 'asc');
        if (limite) consulta = consulta.limit(limite);
        return consulta;
    },

    /**
     * escuchar() con sincronización incremental. Para colecciones donde no se
     * borran documentos (ventas, gastos, abonos, retiros, bajas, turnos) o, con
     * `borrables: true`, donde cada borrado deja su marca en COLECCION_ELIMINADOS
     * (productos, clientes, proveedores, pedidos),
     * y toda escritura pone `campoMarca` (por omisión `updatedAt`) con la hora
     * del servidor. La auditoría usa `createdAt` porque nunca se modifica.
     *
     *  · Arranque completo (primera vez, sin persistencia, o cada
     *    DIAS_SINCRONIZACION_COMPLETA días): igual que un listener normal; al
     *    recibir datos del servidor guarda la marca `updatedAt` más reciente y,
     *    unos segundos después, sigue en modo incremental.
     *  · Arranque incremental: la consulta se escucha SOLO del caché local
     *    (gratis, incluye lo guardado sin conexión) y un segundo listener pide
     *    al servidor únicamente los documentos con `updatedAt` posterior a la
     *    marca. Lo que trae ese listener entra al caché y la consulta local se
     *    actualiza sola.
     *
     * Antes de confiar en el caché se comprueba que siga ahí el documento
     * «testigo» (el de la marca): si el navegador borró los datos, se lee todo.
     * @returns {{detener: Function, primera: Promise<object[]>}}
     */
    _escucharIncremental(collectionName, callback, { metadata, donde, orden, limite, esperaMs, clave, campoMarca = 'updatedAt', borrables = false, grupo = null }) {
        if (borrables) anotarBorrable(clave);
        let resolverPrimera, rechazarPrimera, primeraListo = false, detenido = false, relevo = null;
        const primera = new Promise((res, rej) => { resolverPrimera = res; rechazarPrimera = rej; });
        primera.catch(() => { /* quien no espera la primera carga no necesita el error */ });
        const terminarPrimera = (fn, valor) => {
            if (primeraListo) return;
            primeraListo = true;
            clearTimeout(temporizador);
            fn(valor);
        };
        const temporizador = setTimeout(() => terminarPrimera(rechazarPrimera, new Error(`Tiempo de espera al leer ${collectionName}`)), esperaMs);
        let cancelar = [];
        const detener = () => { detenido = true; clearTimeout(temporizador); clearTimeout(relevo); cancelar.forEach(c => { try { c(); } catch (_) { /* ya detenido */ } }); cancelar = []; };

        const quitados = new Map();   // borrados avisados que aún siguen en el caché → hora de la marca (ms)
        // Un documento escrito DESPUÉS de su marca volvió a existir: se muestra
        const sigueQuitado = (d) => {
            if (!quitados.has(d.id) || d.metadata.hasPendingWrites) return false;
            const t = d.get(campoMarca);
            return typeof t?.toMillis !== 'function' || t.toMillis() <= quitados.get(d.id);
        };
        const marcasFalsas = new Map();   // marcas de documentos que el servidor confirmó vivos
        const entregar = (snapshot, desdeCache) => {
            const vivos = quitados.size ? snapshot.docs.filter(d => !sigueQuitado(d)) : snapshot.docs;
            const docs = vivos.map(aObjeto);
            terminarPrimera(resolverPrimera, docs);
            if (!metadata) { callback(docs); return; }
            const idsPendientes = vivos.filter(d => d.metadata.hasPendingWrites).map(d => d.id);
            callback(docs, { pendientes: idsPendientes.length, idsPendientes, desdeCache });
        };
        const alFallar = (error) => {
            console.error(`Error en snapshot de ${collectionName}:`, error);
            terminarPrimera(rechazarPrimera, error);
            window.appInstance?.notificarErrorSincronizacion?.(collectionName, error);
        };
        // Guarda la marca más reciente que confirmó el servidor (nunca retrocede)
        const anotar = (docs, completa) => {
            const nuevo = masReciente(docs, campoMarca);
            const previo = leerSync(clave);
            const base = completa ? { completa: Date.now() } : { completa: previo?.completa || 0 };
            if (!nuevo) { if (completa && previo) guardarSync(clave, { ...previo, ...base }); return; }
            const masNuevo = !previo || nuevo.t.seconds > previo.s || (nuevo.t.seconds === previo.s && nuevo.t.nanoseconds > previo.n);
            if (masNuevo) guardarSync(clave, { s: nuevo.t.seconds, n: nuevo.t.nanoseconds, testigo: nuevo.id, ...base });
            else if (completa) guardarSync(clave, { ...previo, ...base });
        };

        let consulta, coleccion;
        try {
            consulta = this._consulta(collectionName, { donde, orden, limite });
            coleccion = this.getUserCollection(collectionName);
        } catch (error) {
            alFallar(error);
            return { detener, primera };
        }

        // D-08: mientras una consulta completa sigue conectada, el SDK repasa TODOS sus
        // documentos con cada venta. En cuanto se leyó completa, le toca al modo
        // incremental, que además no se vuelve a cobrar al reconectar.
        const programarRelevo = (persistencia) => {
            if (relevo || !persistencia || !this.relevarLecturaCompleta || !leerSync(clave)) return;
            relevo = setTimeout(() => {
                if (detenido) return;
                cancelar.forEach(c => c());
                cancelar = [];
                arranqueIncremental(leerSync(clave), { enLinea: this.hayRed() });
            }, ESPERA_RELEVO_MS);
        };

        const arranqueCompleto = (persistencia) => {
            if (detenido) return;
            this.modoSync[clave] = 'completa';
            const opciones = { includeMetadataChanges: !!metadata };
            cancelar.push(consulta.onSnapshot(opciones, (snapshot) => {
                if (!snapshot.metadata.fromCache) { anotar(snapshot.docs, true); programarRelevo(persistencia); }
                entregar(snapshot, snapshot.metadata.fromCache);
            }, alFallar));
        };

        const arranqueIncremental = (registro, { enLinea = false } = {}) => {
            if (detenido) return;
            let ultimoLocal = null, cambiosListos = false;
            const emitir = () => { if (ultimoLocal && (cambiosListos || primeraListo)) entregar(ultimoLocal, !enLinea); };
            // 1) La consulta, solo desde el caché del dispositivo (no se cobra)
            cancelar.push(consulta.onSnapshot({ includeMetadataChanges: true, source: 'cache' }, (snapshot) => {
                ultimoLocal = snapshot;
                emitir();
            }, alFallar));
            // 2) Solo lo que cambió en el servidor desde la marca
            const marca = (m) => new firebase.firestore.Timestamp(m.s, m.n);
            const desde = marca(grupo ? desdeCompartido(grupo.nombre, grupo.claves, registro) : registro);
            cancelar.push(coleccion.where(campoMarca, '>', desde).onSnapshot({ includeMetadataChanges: true }, (snapshot) => {
                const ahoraEnLinea = !snapshot.metadata.fromCache;
                if (ahoraEnLinea) anotar(snapshot.docs, false);
                const cambio = ahoraEnLinea !== enLinea || !cambiosListos;
                enLinea = ahoraEnLinea;
                cambiosListos = true;
                if (cambio) emitir();
            }, alFallar));
            // 3) Borrados hechos en otros dispositivos desde la marca
            if (borrables) {
                const quitar = async (docId, enMs = Date.now()) => {
                    if (quitados.get(docId) >= enMs || marcasFalsas.get(docId) >= enMs) return;
                    quitados.set(docId, enMs);
                    emitir();
                    // Leer del servidor un documento que ya no existe lo borra del caché
                    const ref = coleccion.doc(docId);
                    try {
                        const enCache = await ref.get({ source: 'cache' }).then(s => s.exists, () => false);
                        if (enCache) {
                            const real = await ref.get({ source: 'server' });
                            // B-01: la marca no corresponde a un borrado real: sigue visible
                            if (real.exists) { marcasFalsas.set(docId, enMs); quitados.delete(docId); emitir(); }
                        }
                        guardarPorQuitar(clave, leerPorQuitar(clave).filter(id => id !== docId));
                    } catch (_) {
                        // Sin conexión: se reintenta en la próxima apertura
                        guardarPorQuitar(clave, [...new Set([...leerPorQuitar(clave), docId])]);
                    }
                };
                leerPorQuitar(clave).forEach(id => quitar(id));
                const desdeBorrados = marca(desdeCompartido(COLECCION_ELIMINADOS, borrablesVistos(), registro));
                cancelar.push(this.getUserCollection(COLECCION_ELIMINADOS).where('updatedAt', '>', desdeBorrados).onSnapshot((snapshot) => {
                    snapshot.docs.forEach(d => { if (d.get('coleccion') === collectionName && d.get('docId')) quitar(String(d.get('docId')), d.get('updatedAt')?.toMillis?.()); });
                }, alFallar));
            }
        };

        (async () => {
            const persistencia = await this.persistenciaActiva();
            const registro = leerSync(clave);
            if (decidirSincronizacion(registro, { persistencia }) === 'completa') { arranqueCompleto(persistencia); return; }
            try {
                const testigo = await coleccion.doc(String(registro.testigo)).get({ source: 'cache' });
                if (!testigo.exists) throw new Error('sin testigo');
            } catch (_) {
                arranqueCompleto(persistencia);   // el caché no tiene lo que creíamos: se lee todo
                return;
            }
            this.modoSync[clave] = 'incremental';
            arranqueIncremental(registro);
        })().catch(alFallar);

        return { detener, primera };
    },

    /**
     * Lectura única por rango de un campo (por ejemplo, fechas). Propaga errores.
     * `desde` se incluye y `hasta` no. Ordena por ese mismo campo. Con `origen: 'server'`
     * falla sin internet en lugar de responder solo con lo que hay en el dispositivo.
     */
    async leerRango(collectionName, campo, desde, hasta, { direccion = 'asc', limite = null, origen = 'default' } = {}) {
        let consulta = this.getUserCollection(collectionName);
        if (desde !== null && desde !== undefined) consulta = consulta.where(campo, '>=', desde);
        if (hasta !== null && hasta !== undefined) consulta = consulta.where(campo, '<', hasta);
        consulta = consulta.orderBy(campo, direccion);
        if (limite) consulta = consulta.limit(limite);
        const snapshot = await consulta.get({ source: origen });
        return snapshot.docs.map(aObjeto);
    }
};

// Claves para las colecciones
export const STORAGE_KEYS = {
    PRODUCTOS: 'productos',
    PROVEEDORES: 'proveedores',
    VENTAS: 'ventas',
    PEDIDOS: 'pedidos',
    VISITAS: 'visitasProveedor',
    CLIENTES: 'clientes',
    ABONOS: 'abonosCliente',
    TURNOS: 'turnosCaja',
    RETIROS: 'retirosCaja',
    GASTOS: 'gastos',
    BAJAS: 'bajasInventario'
};
