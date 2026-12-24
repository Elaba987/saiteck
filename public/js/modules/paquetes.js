// paquetes.js - Paquetes de productos con clave de un solo uso (V 1.1).
//
// SaiTeck vende listas de productos listas para usar (Clave, Nombre, Precio de
// compra, Precio de venta, Stock). El cliente escribe la clave que compró, el
// servidor la marca como usada y copia la lista a su cuenta:
//
//   users/{uid}/paquetesCanjeados/{id}  { nombre, productos[], estado: 'pendiente'|'importado', ... }
//
// Después el cliente revisa la lista en pantalla, corrige lo que quiera
// (nombre, precios, stock, clave) y la carga a su inventario. Lo que ya tiene
// (misma clave, o mismo nombre si el renglón no trae clave) se marca para que
// decida si lo omite o le actualiza nombre y precios.
//
// La administración de SaiTeck (cuentas en SAITECK_ADMIN_UIDS del servidor)
// crea los paquetes y genera las claves desde la misma app.

import { StorageManager } from './storage.js';
import { sinAcentos, sinDuplicar } from './util.js';
import { mensajeDeError, codigoCompleto } from './errores.js';

const URL_PAQUETES = 'https://us-central1-saiteck-pos-db907.cloudfunctions.net/paquetesProductos';
const COLECCION_CANJES = 'paquetesCanjeados';
const TIEMPO_SERVIDOR_MS = 30000;

/** Orden de columnas de la plantilla (el mismo que la tabla de productos) */
export const COLUMNAS_PLANTILLA = ['Clave', 'Nombre producto', 'Precio de compra', 'Precio de venta', 'Stock', 'Granel'];

/** Acciones de un renglón en la revisión */
export const ACCION = { CREAR: 'crear', ACTUALIZAR: 'actualizar', OMITIR: 'omitir' };

/**
 * Renglones editables a partir de la lista del paquete y del inventario actual.
 * Un renglón que ya existe empieza en "omitir": el cliente decide si lo actualiza.
 * Lo que se cargó de este mismo paquete se reconoce por su renglón (B-04),
 * aunque después le hayan cambiado el nombre o la clave. Si el paquete ya se
 * había cargado, lo que no se reconoce empieza sin marcar: pudo cargarse con
 * una versión anterior (sin renglón) y renombrarse.
 * @param {Array<object>} productosPaquete
 * @param {Array<object>} inventario
 * @param {{ origen?: string|null, yaCargado?: boolean }} [opciones]
 */
export function prepararRevision(productosPaquete, inventario, { origen = null, yaCargado = false } = {}) {
    const porRenglon = new Map(inventario
        .filter(p => origen && p.origen === origen && Number.isInteger(p.origenRenglon))
        .map(p => [p.origenRenglon, p]));
    const porClave = new Map(inventario.map(p => [Number(p.clave), p]));
    const porNombre = new Map(inventario.map(p => [sinAcentos(p.nombre), p]));
    return productosPaquete.map((p, i) => {
        const existente = porRenglon.get(i)
            || (p.clave !== undefined && p.clave !== null && porClave.get(Number(p.clave)))
            || porNombre.get(sinAcentos(p.nombre)) || null;
        return {
            idx: i,
            clave: p.clave ?? '',
            nombre: p.nombre,
            precioCompra: p.precioCompra ?? 0,
            precioVenta: p.precioVenta,
            stock: p.stock ?? 0,
            esGranel: p.esGranel === true,
            existente: existente ? {
                id: existente.id, clave: existente.clave, nombre: existente.nombre,
                precioCompra: existente.precioCompra, precioVenta: existente.precioVenta, stock: existente.stock
            } : null,
            accion: existente || yaCargado ? ACCION.OMITIR : ACCION.CREAR
        };
    });
}

/** Renglones de la revisión → filas para ProductosManager.importarLote */
export function filasParaImportar(renglones) {
    return renglones.filter(r => r.accion !== ACCION.OMITIR).map(r => r.accion === ACCION.ACTUALIZAR
        ? { accion: ACCION.ACTUALIZAR, productoId: r.existente.id, nombre: r.nombre,
            precioCompra: r.precioCompra, precioVenta: r.precioVenta }
        : { accion: ACCION.CREAR, clave: r.clave, nombre: r.nombre, precioCompra: r.precioCompra,
            precioVenta: r.precioVenta, stock: r.stock, esGranel: r.esGranel, renglon: r.idx });
}

/** Clave escrita por el cliente con el formato de pantalla: SAI-XXXX-XXXX-XXXX-XXXX */
export function formatearClaveEscrita(texto) {
    let s = String(texto ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (s.startsWith('SAI')) s = s.slice(3);
    s = s.slice(0, 16);
    return s ? ['SAI', ...s.match(/.{1,4}/g)].join('-') : '';
}

/** Marca que llevan los productos cargados desde un paquete canjeado */
const origenDe = canjeId => `paquete:${canjeId.slice(0, 8)}`;

export class PaquetesManager {
    constructor(productosManager, usuariosManager, auditoriaManager = null) {
        this.productos = productosManager;
        this.usuarios = usuariosManager;
        this.auditoria = auditoriaManager;
        this._enCurso = new Set();
        this._soyAdmin = null;
    }

    /** Llama a la Cloud Function. Devuelve siempre un objeto { ok, ... } */
    async _llamar(cuerpo) {
        if (!window.currentUser) return { ok: false, error: 'No hay sesión iniciada' };
        if (!StorageManager.hayRed()) return { ok: false, error: 'Necesitas conexión a internet' };
        const idToken = await window.currentUser.getIdToken();
        const controlador = new AbortController();
        const temporizador = setTimeout(() => controlador.abort(), TIEMPO_SERVIDOR_MS);
        try {
            const r = await fetch(URL_PAQUETES, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
                body: JSON.stringify(cuerpo),
                signal: controlador.signal
            });
            let datos = {};
            try { datos = await r.json(); } catch (_) { /* sin cuerpo */ }
            if (!r.ok && datos.ok === undefined) datos.ok = false;
            if (!datos.ok && !datos.error) {
                datos.error = mensajeDeError('PAQ-001', 'El servidor de paquetes no respondió bien. Intenta de nuevo en unos minutos.', { status: r.status });
            }
            return datos;
        } catch (error) {
            return { ok: false, error: mensajeDeError('PAQ-001', 'No se pudo contactar al servidor. Revisa tu conexión.', error?.name === 'AbortError' ? { sinConexion: true } : error) };
        } finally {
            clearTimeout(temporizador);
        }
    }

    // ─── Cliente: canjear y cargar ──────────────────────────────────────────

    /** Canjea una clave. Pide el NIP del administrador si su sesión no está vigente. */
    async canjear(clave) {
        const auth = await this.usuarios.asegurarAdministrador('canjear un paquete de productos');
        if (!auth.ok) return { success: false, message: auth.message };
        return sinDuplicar(this._enCurso, 'canjear', async () => {
            const r = await this._llamar({ accion: 'canjear', clave });
            if (!r.ok) return { success: false, message: r.error, codigo: r.codigo };
            if (!r.repetido) this.auditoria?.registrar('PAQUETE_CANJEAR', { clave: `…${String(clave).replace(/[^0-9A-Z]/gi, '').slice(-4).toUpperCase()}` });
            return { success: true, id: r.id, repetido: r.repetido };
        });
    }

    /** Paquetes que ya canjeó la cuenta (más recientes primero) */
    async obtenerCanjes() {
        const snap = await StorageManager.getUserCollection(COLECCION_CANJES).orderBy('canjeadoEn', 'desc').get();
        return snap.docs.map(d => ({ ...d.data(), id: d.id }));
    }

    async obtenerCanje(id) {
        const snap = await StorageManager.getDocRef(COLECCION_CANJES, id).get();
        return snap.exists ? { ...snap.data(), id: snap.id } : null;
    }

    revisar(canje) {
        return prepararRevision(canje.productos || [], this.productos.obtenerTodos(),
            { origen: origenDe(canje.id), yaCargado: canje.estado === 'importado' });
    }

    /**
     * Carga al inventario los renglones revisados y, si todo quedó, marca el
     * paquete como importado.
     */
    async importar(canjeId, renglones, alAvanzar = null) {
        const filas = filasParaImportar(renglones);
        const omitidos = renglones.length - filas.length;
        if (filas.length === 0) return { success: false, message: 'Selecciona al menos un producto para cargar' };
        // Las reglas exigen administrador para marcar el paquete como cargado
        const auth = await this.usuarios.asegurarAdministrador('cargar un paquete de productos');
        if (!auth.ok) return { success: false, message: auth.message };
        const r = await this.productos.importarLote(filas, { origen: origenDe(canjeId), alAvanzar });
        if (r.success) {
            try {
                await StorageManager.getDocRef(COLECCION_CANJES, canjeId).update({
                    estado: 'importado',
                    importadoEn: StorageManager.marcaServidor(),
                    resumen: { creados: r.creados, actualizados: r.actualizados, omitidos }
                });
            } catch (error) {
                console.warn(`[${codigoCompleto('PAQ-002', error)}] No se pudo marcar el paquete como cargado`, error);
            }
        }
        return r;
    }

    // ─── Administración de SaiTeck ──────────────────────────────────────────

    async soyAdmin() {
        if (this._soyAdmin !== null) return this._soyAdmin;
        const r = await this._llamar({ accion: 'soyAdmin' });
        if (r.ok) this._soyAdmin = r.admin === true;
        return r.admin === true;
    }

    olvidarSesion() { this._soyAdmin = null; }

    validarLista(lista)                        { return this._llamar({ accion: 'validarLista', lista }); }
    crearPaquete(nombre, descripcion, lista)   { return this._llamar({ accion: 'crearPaquete', nombre, descripcion, lista }); }
    listarPaquetes()                           { return this._llamar({ accion: 'listarPaquetes' }); }
    activarPaquete(paqueteId, activo)          { return this._llamar({ accion: 'activarPaquete', paqueteId, activo }); }
    generarClaves(paqueteId, cantidad, nota)   { return this._llamar({ accion: 'generarClaves', paqueteId, cantidad, nota }); }
    listarClaves(paqueteId)                    { return this._llamar({ accion: 'listarClaves', paqueteId }); }
    anularClave(id)                            { return this._llamar({ accion: 'anularClave', id }); }

    /** Plantilla CSV para preparar listas en Excel */
    static plantillaCSV() {
        return [
            COLUMNAS_PLANTILLA.join(','),
            '7501055363057,Refresco cola 600 ml,13.50,18,24,',
            '7501000111206,Galletas marías 170 g,11.20,16,12,',
            ',Frijol negro,28,36,10.5,si'
        ].join('\r\n') + '\r\n';
    }
}
