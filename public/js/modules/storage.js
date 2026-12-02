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

    // Escuchar cambios en tiempo real
    onSnapshot(collectionName, callback) {
        try {
            const collection = this.getUserCollection(collectionName);
            return collection.orderBy('updatedAt', 'desc').onSnapshot(
                (snapshot) => callback(snapshot.docs.map(aObjeto)),
                (error) => {
                    // Se CONSERVAN los últimos datos conocidos (antes se
                    // reemplazaban por una lista vacía) y se avisa a la app.
                    console.error(`Error en snapshot de ${collectionName}:`, error);
                    window.appInstance?.notificarErrorSincronizacion?.(collectionName, error);
                }
            );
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
    VISITAS: 'visitasProveedor'
};
