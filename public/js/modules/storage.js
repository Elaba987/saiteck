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
    onSnapshot(collectionName, callback, { metadata = false } = {}) {
        try {
            const collection = this.getUserCollection(collectionName).orderBy('updatedAt', 'desc');
            const alRecibir  = (snapshot) => {
                const docs = snapshot.docs.map(aObjeto);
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
                window.appInstance?.notificarErrorSincronizacion?.(collectionName, error);
            };
            return metadata
                ? collection.onSnapshot({ includeMetadataChanges: true }, alRecibir, alFallar)
                : collection.onSnapshot(alRecibir, alFallar);
        } catch (error) {
            console.error('Error al escuchar cambios:', error);
            return () => {};
        }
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
