// storage.js - Módulo para manejo de datos en Firestore

const aObjeto = doc => ({ ...doc.data(), id: doc.id }); // el id real siempre prevalece

export const StorageManager = {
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
            return { success: false, error: error.message };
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
            return { success: false, error: error.message };
        }
    },

    // Eliminar un documento
    async delete(collectionName, docId) {
        try {
            const collection = this.getUserCollection(collectionName);
            await collection.doc(docId).delete();

            return { success: true };
        } catch (error) {
            console.error('Error al eliminar documento:', error);
            return { success: false, error: error.message };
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
    escuchar(collectionName, callback, { metadata = false, donde = [], orden, limite = null, esperaMs = 25000 } = {}) {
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
     * Lectura única por rango de un campo (por ejemplo, fechas). Propaga errores.
     * `desde` se incluye y `hasta` no. Ordena por ese mismo campo.
     */
    async leerRango(collectionName, campo, desde, hasta, { direccion = 'asc', limite = null } = {}) {
        let consulta = this.getUserCollection(collectionName);
        if (desde !== null && desde !== undefined) consulta = consulta.where(campo, '>=', desde);
        if (hasta !== null && hasta !== undefined) consulta = consulta.where(campo, '<', hasta);
        consulta = consulta.orderBy(campo, direccion);
        if (limite) consulta = consulta.limit(limite);
        const snapshot = await consulta.get();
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
