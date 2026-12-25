// auditoria.js - Módulo para registro de auditoría de operaciones CRUD

import { descargarArchivoTexto } from './descargas.js';
import { StorageManager } from './storage.js';
import { celdaCSV } from './util.js';

/** Máximo que se espera la confirmación del servidor antes de seguir (queda en cola) */
const ESPERA_REGISTRO_MS = 4000;

/** La consulta trae como máximo este número de registros (los más recientes) */
export const LIMITE_REGISTROS = 1000;

// Firestore rechaza `undefined`: un solo campo así hacía perder el registro entero
const sinIndefinidos = valor => JSON.parse(JSON.stringify(valor ?? {}));

// ─────────────────────────────────────────────────────────────────────────────
// CATÁLOGO DE TIPOS DE OPERACIÓN
// ─────────────────────────────────────────────────────────────────────────────
export const TIPOS_OPERACION = {
    // ── Productos ──
    PRODUCTO_CREAR:             { label: 'Creó producto',                  icono: '📦➕', categoria: 'Productos' },
    PRODUCTO_EDITAR:            { label: 'Editó producto',                 icono: '📦✏️', categoria: 'Productos' },
    PRODUCTO_EDITAR_PRECIO:     { label: 'Modificó precio de producto',    icono: '💲✏️', categoria: 'Productos' },
    PRODUCTO_EDITAR_STOCK:      { label: 'Modificó stock de producto',     icono: '📊✏️', categoria: 'Productos' },
    PRODUCTOS_IMPORTAR:         { label: 'Cargó productos de un paquete',  icono: '📦📥', categoria: 'Productos' },
    PRODUCTOS_ACTUALIZAR_PAQUETE: { label: 'Actualizó precios con un paquete', icono: '📦💲', categoria: 'Productos' },
    PAQUETE_CANJEAR:            { label: 'Canjeó clave de paquete',        icono: '🔑📦', categoria: 'Productos' },
    LICENCIA_ACTIVAR:           { label: 'Activó la licencia permanente',  icono: '🔑⭐', categoria: 'Configuración' },
    PRODUCTO_ELIMINAR:          { label: 'Eliminó producto',               icono: '📦🗑️', categoria: 'Productos' },
    PRODUCTO_STOCK_REDUCIDO:    { label: 'Stock reducido por venta',       icono: '📉',   categoria: 'Productos' },
    PRODUCTO_STOCK_REPUESTO:    { label: 'Stock repuesto por devolución',  icono: '📈',   categoria: 'Productos' },
    PRODUCTO_STOCK_POR_CONCILIAR:{ label: 'Venta sin existencias registradas', icono: '⚖️⚠️', categoria: 'Productos' },
    PEDIDO_STOCK_SUMADO:        { label: 'Stock sumado por pedido recibido', icono: '📦📈', categoria: 'Productos' },
    INVENTARIO_EXPORTADO:       { label: 'Exportó el inventario',            icono: '📊📥', categoria: 'Productos' },
    MERCANCIA_ENTRADA:          { label: 'Llegó mercancía',                  icono: '📦',   categoria: 'Productos' },
    CODIGOS_GENERADOS:          { label: 'Códigos de barras creados',        icono: '🏷️',   categoria: 'Productos' },

    // ── Ventas ──
    VENTA_CREAR:                { label: 'Realizó venta',                  icono: '💰✅', categoria: 'Ventas' },
    VENTA_TICKET_DESCARGADO:    { label: 'Descargó ticket de venta',       icono: '🎫📥', categoria: 'Ventas' },
    VENTA_DEVOLUCION:           { label: 'Registró devolución de venta',   icono: '↩️💰', categoria: 'Ventas' },

    // ── Pagos con tarjeta (Mercado Pago Orders API) ──
    PAGO_TARJETA_INICIADO:      { label: 'Inició cobro con tarjeta',       icono: '💳📡', categoria: 'Ventas' },
    PAGO_TARJETA_CONFIRMADO:    { label: 'Confirmó pago con tarjeta',      icono: '💳✅', categoria: 'Ventas' },
    PAGO_TARJETA_CANCELADO:     { label: 'Canceló cobro con tarjeta',      icono: '💳❌', categoria: 'Ventas' },
    PAGO_TARJETA_EXPIRADO:      { label: 'Order de pago expirada',         icono: '💳⏱️', categoria: 'Ventas' },
    PAGO_TARJETA_FALLIDO:       { label: 'Pago con tarjeta fallido',       icono: '💳⚠️', categoria: 'Ventas' },
    PAGO_TARJETA_ACCION:        { label: 'Terminal pidió una acción',      icono: '💳👆', categoria: 'Ventas' },
    PAGO_TARJETA_REEMBOLSADO:   { label: 'Pago con tarjeta reembolsado',   icono: '💳↩️', categoria: 'Ventas' },

    // ── Proveedores ──
    PROVEEDOR_CREAR:            { label: 'Creó proveedor',                 icono: '🚚➕', categoria: 'Proveedores' },
    PROVEEDOR_EDITAR:           { label: 'Editó proveedor',                icono: '🚚✏️', categoria: 'Proveedores' },
    PROVEEDOR_ELIMINAR:         { label: 'Eliminó proveedor',              icono: '🚚🗑️', categoria: 'Proveedores' },
    PROVEEDOR_VISITA_MARCADA:   { label: 'Marcó proveedor como visitado',  icono: '✅🚚', categoria: 'Proveedores' },
    PROVEEDOR_VISITA_PROGRAMADA:{ label: 'Programó visita de proveedor',   icono: '📅🚚', categoria: 'Proveedores' },

    // ── Catálogo de productos por proveedor (solo referencia, sin precio propio) ──
    PROVEEDOR_PRODUCTO_ASOCIAR:  { label: 'Vinculó producto a proveedor',   icono: '🔗➕', categoria: 'Proveedores' },
    PROVEEDOR_PRODUCTO_QUITAR:   { label: 'Desvinculó producto de proveedor', icono: '🔗🗑️', categoria: 'Proveedores' },

    // ── Lista Frecuente (plantilla persistente de pedido) ──
    PROVEEDOR_LISTA_FRECUENTE_GUARDAR:  { label: 'Guardó lista frecuente de pedido',  icono: '⭐💾', categoria: 'Proveedores' },
    PROVEEDOR_LISTA_FRECUENTE_ELIMINAR: { label: 'Eliminó lista frecuente de pedido', icono: '⭐🗑️', categoria: 'Proveedores' },

    // ── Pedidos ──
    PEDIDO_CREAR:               { label: 'Creó pedido',                    icono: '🛒➕', categoria: 'Pedidos' },
    PEDIDO_EDITAR:               { label: 'Editó pedido pendiente',        icono: '🛒✏️', categoria: 'Pedidos' },
    PEDIDO_COMPLETAR:           { label: 'Recibió pedido',                 icono: '🛒✅', categoria: 'Pedidos' },
    PEDIDO_ELIMINAR:            { label: 'Eliminó pedido',                 icono: '🛒🗑️', categoria: 'Pedidos' },
    PEDIDO_DESDE_CATALOGO:      { label: 'Creó pedido desde catálogo del proveedor', icono: '🛒🔗', categoria: 'Pedidos' },
    REPORTE_VENTAS_EXPORTADO:   { label: 'Exportó reporte de ventas',      icono: '📊📥', categoria: 'Ventas' },
    PEDIDO_REPORTE_EXPORTADO:   { label: 'Exportó reporte de compras',     icono: '📊📥', categoria: 'Pedidos' },

    BAJA_INVENTARIO:            { label: 'Dio de baja producto (merma)',   icono: '📉🗑️', categoria: 'Productos' },

    // ── Fiado y clientes ──
    CLIENTE_CREAR:              { label: 'Registró cliente',               icono: '🧑➕', categoria: 'Clientes' },
    CLIENTE_EDITAR:             { label: 'Modificó cliente',               icono: '🧑✏️', categoria: 'Clientes' },
    CLIENTE_ELIMINAR:           { label: 'Eliminó cliente',                icono: '🧑🗑️', categoria: 'Clientes' },
    ABONO_REGISTRAR:            { label: 'Registró abono de cliente',      icono: '💵➕', categoria: 'Clientes' },
    ABONO_ANULAR:               { label: 'Anuló abono de cliente',         icono: '💵🚫', categoria: 'Clientes' },

    // ── Caja y gastos ──
    CAJA_ABRIR:                 { label: 'Abrió caja',                     icono: '🏧🔓', categoria: 'Caja' },
    CAJA_CERRAR:                { label: 'Cerró caja (corte)',             icono: '🏧🔒', categoria: 'Caja' },
    CAJA_RETIRO:                { label: 'Retiró efectivo de caja',        icono: '🏧💸', categoria: 'Caja' },
    CAJA_RETIRO_ANULAR:         { label: 'Anuló retiro de caja',           icono: '🏧🚫', categoria: 'Caja' },
    GASTO_REGISTRAR:            { label: 'Registró gasto',                 icono: '🧾➕', categoria: 'Caja' },
    GASTO_ANULAR:               { label: 'Anuló gasto',                    icono: '🧾🚫', categoria: 'Caja' },

    // ── Terminales Mercado Pago ──
    TERMINAL_CREAR:             { label: 'Registró terminal MP',           icono: '🖥️➕', categoria: 'Terminales' },
    TERMINAL_EDITAR:            { label: 'Editó terminal MP',              icono: '🖥️✏️', categoria: 'Terminales' },
    TERMINAL_ELIMINAR:          { label: 'Eliminó terminal MP',            icono: '🖥️🗑️', categoria: 'Terminales' },
    TERMINAL_PDV_ACTIVADO:      { label: 'Activó modo PDV en terminal',    icono: '🖥️✅', categoria: 'Terminales' },
    MP_CUENTA_CONECTADA:        { label: 'Conectó cuenta de Mercado Pago',  icono: '🔗✅', categoria: 'Terminales' },
    MP_CUENTA_DESCONECTADA:     { label: 'Desconectó cuenta de Mercado Pago', icono: '🔗❌', categoria: 'Terminales' },
    MP_CUENTA_REVOCADA:         { label: 'Mercado Pago revocó la conexión', icono: '🔗⚠️', categoria: 'Terminales' },

    // ── Usuarios / Perfiles ──
    USUARIO_CREAR:              { label: 'Creó usuario',                   icono: '👤➕', categoria: 'Usuarios' },
    USUARIO_EDITAR:             { label: 'Editó usuario',                  icono: '👤✏️', categoria: 'Usuarios' },
    USUARIO_ELIMINAR:           { label: 'Eliminó usuario',                icono: '👤🗑️', categoria: 'Usuarios' },
    USUARIO_NIP_CAMBIO:         { label: 'Cambió NIP de usuario',          icono: '🔒✏️', categoria: 'Usuarios' },
    SESION_INICIO:              { label: 'Inició sesión de perfil',        icono: '🔑✅', categoria: 'Sesión' },
    SESION_CIERRE:              { label: 'Cerró sesión de perfil',         icono: '🔑🚪', categoria: 'Sesión' },

    // ── Configuración ──
    CONFIG_COLORES:             { label: 'Cambió colores de la interfaz',  icono: '🎨✏️', categoria: 'Configuración' },
    CONFIG_COLORES_RESET:       { label: 'Restableció colores predeterminados', icono: '🎨↩️', categoria: 'Configuración' },
    CONFIG_MODO_OSCURO:         { label: 'Cambió el modo oscuro',          icono: '🌙✏️', categoria: 'Configuración' },
    CONFIG_META_VENTAS:         { label: 'Cambió meta de ventas diaria',   icono: '🎯✏️', categoria: 'Configuración' },
    CONFIG_VENTA_SIN_EXISTENCIAS:{ label: 'Cambió la venta sin existencias', icono: '⚖️✏️', categoria: 'Configuración' },
    CONFIG_FIADO:               { label: 'Cambió la venta a fiado',        icono: '🧾✏️', categoria: 'Configuración' },
    CONFIG_EXIGIR_CAJA:         { label: 'Cambió exigir caja abierta',     icono: '🔓✏️', categoria: 'Configuración' },
};

// Lista de categorías únicas (para filtros en la UI)
export const CATEGORIAS_OPERACION = [
    'Productos', 'Ventas', 'Clientes', 'Caja', 'Proveedores', 'Pedidos', 'Terminales', 'Usuarios', 'Sesión', 'Configuración'
];

// ─────────────────────────────────────────────────────────────────────────────
export class AuditoriaManager {
    constructor() {
        this.registros   = [];
        this.unsubscribe = null;
        this._habilitado = true;
    }

    // ─── NÚCLEO: REGISTRAR UNA OPERACIÓN ──────────────────────────────────

    _usuarioDelRegistro(usuario) {
        const u = usuario
            || window.appInstance?.usuariosManager?.obtenerUsuarioActual?.()
            || null;
        return u
            ? sinIndefinidos({ id: u.id, nombre: u.nombre, rol: u.rol })
            : { id: 'system', nombre: 'Sistema', rol: 'sistema' };
    }

    /** Arma el documento de auditoría. Lanza error si el tipo no existe. */
    prepararRegistro(tipo, detalles = {}, usuario = null) {
        const tipoInfo = TIPOS_OPERACION[tipo];
        if (!tipoInfo) throw new Error(`[Auditoría] Tipo desconocido: ${tipo}`);
        return {
            tipo,
            label:     tipoInfo.label,
            icono:     tipoInfo.icono,
            categoria: tipoInfo.categoria,
            detalles:  sinIndefinidos(detalles),
            usuario:   this._usuarioDelRegistro(usuario),
            fecha:     new Date().toISOString()
        };
    }

    _coleccion() {
        return window.db.collection('users').doc(window.currentUser.uid).collection('auditoria');
    }

    /**
     * Escribe el registro DENTRO de una transacción o un lote (`escritor` es la
     * transacción o el lote). Se aplica o falla junto con la operación que
     * describe: ya no puede existir una venta o un ajuste de stock sin su
     * registro, ni al revés. Lanza error si no se puede preparar.
     */
    registrarEn(escritor, tipo, detalles = {}, usuario = null) {
        if (!window.currentUser) throw new Error('[Auditoría] No hay sesión para registrar la operación');
        const registro = this.prepararRegistro(tipo, detalles, usuario);
        const ref = this._coleccion().doc();
        escritor.set(ref, { ...registro, createdAt: firebase.firestore.FieldValue.serverTimestamp() });
        return ref.id;
    }

    /**
     * Registro independiente (operaciones sin transacción: sesiones, usuarios,
     * configuración…). Devuelve true/false y, si falla, AVISA en pantalla: un
     * fallo ya no pasa inadvertido.
     */
    async registrar(tipo, detalles = {}, usuario = null) {
        if (!this._habilitado) return false;
        if (!window.currentUser) return false;

        let registro;
        try {
            registro = this.prepararRegistro(tipo, detalles, usuario);
        } catch (err) {
            console.warn(err.message);
            return false;
        }

        const avisarFallo = (err) => {
            console.error('[Auditoría] Error al registrar:', err);
            window.appInstance?.notificarFalloAuditoria?.(registro, err);
        };

        try {
            const escritura = this._coleccion().add({
                ...registro,
                createdAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            // Sin conexión Firestore guarda el registro en el dispositivo y lo
            // envía después, pero la promesa no se resuelve hasta entonces:
            // no se espera para no congelar la pantalla.
            if (navigator.onLine === false) {
                escritura.catch(avisarFallo);
                return true;
            }
            const aviso = await Promise.race([
                escritura.then(() => 'listo'),
                new Promise(resolver => setTimeout(() => resolver('pendiente'), ESPERA_REGISTRO_MS))
            ]);
            if (aviso === 'pendiente') escritura.catch(avisarFallo);
            return true;
        } catch (err) {
            avisarFallo(err);
            return false;
        }
    }

    // ─── CARGA Y ESCUCHA ──────────────────────────────────────────────────

    async cargarRegistros(opciones = {}) {
        if (!window.currentUser) return [];

        try {
            let query = window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('auditoria')
                .orderBy('createdAt', 'desc')
                .limit(opciones.limite || LIMITE_REGISTROS);

            const snapshot = await query.get();
            this.registros = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data(),
                fecha: doc.data().createdAt?.toDate?.()?.toISOString() || doc.data().fecha
            }));

            return this.registros;
        } catch (err) {
            console.error('[Auditoría] Error al cargar registros:', err);
            return [];
        }
    }

    /**
     * Escucha los registros más recientes. La auditoría nunca se modifica ni se
     * borra, así que se sincroniza de forma incremental: al abrir el panel solo
     * se cobran los registros nuevos desde la última vez (antes, hasta 2,000
     * lecturas cada vez). `this.primeraCarga` se cumple con la primera carga.
     */
    iniciarEscucha(callback) {
        if (!window.currentUser) return () => {};

        try {
            const escucha = StorageManager.escuchar('auditoria', (docs) => {
                this.registros = docs.map(d => ({
                    ...d,
                    fecha: d.createdAt?.toDate?.()?.toISOString() || d.fecha
                }));
                if (callback) callback(this.registros);
            }, {
                orden: ['createdAt', 'desc'],
                limite: LIMITE_REGISTROS,
                incremental: 'auditoria',
                campoMarca: 'createdAt'
            });
            this.primeraCarga = escucha.primera.catch(err => {
                console.error('[Auditoría] Error en snapshot:', err);
                return this.registros || [];
            });
            this.unsubscribe = escucha.detener;
            return this.unsubscribe;
        } catch (err) {
            console.error('[Auditoría] Error al iniciar escucha:', err);
            return () => {};
        }
    }

    detenerEscucha() {
        if (this.unsubscribe) {
            this.unsubscribe();
            this.unsubscribe = null;
        }
    }

    obtenerTodos() { return this.registros; }

    /** true si puede haber registros más antiguos que no se cargaron */
    estaTruncado() { return this.registros.length >= LIMITE_REGISTROS; }

    // ─── FILTROS ──────────────────────────────────────────────────────────

    filtrar(filtros = {}) {
        let resultado = [...this.registros];
        const ahora   = new Date();

        if (filtros.periodo === 'dia') {
            resultado = resultado.filter(r =>
                new Date(r.fecha).toDateString() === ahora.toDateString()
            );
        } else if (filtros.periodo === 'semana') {
            const hace7 = new Date(ahora);
            hace7.setDate(ahora.getDate() - 7);
            resultado = resultado.filter(r => new Date(r.fecha) >= hace7);
        } else if (filtros.periodo === 'mes') {
            resultado = resultado.filter(r => {
                const f = new Date(r.fecha);
                return f.getMonth() === ahora.getMonth() && f.getFullYear() === ahora.getFullYear();
            });
        } else if (filtros.periodo === 'año') {
            resultado = resultado.filter(r =>
                new Date(r.fecha).getFullYear() === ahora.getFullYear()
            );
        } else if (filtros.periodo === 'fecha' && filtros.fechaEspecifica) {
            const objetivo = new Date(filtros.fechaEspecifica + 'T00:00:00');
            resultado = resultado.filter(r =>
                new Date(r.fecha).toDateString() === objetivo.toDateString()
            );
        } else if (filtros.periodo === 'rango' && filtros.fechaInicio && filtros.fechaFin) {
            const ini = new Date(filtros.fechaInicio + 'T00:00:00');
            const fin = new Date(filtros.fechaFin   + 'T23:59:59');
            resultado = resultado.filter(r => {
                const f = new Date(r.fecha);
                return f >= ini && f <= fin;
            });
        }

        if (filtros.categorias?.length > 0) {
            resultado = resultado.filter(r => filtros.categorias.includes(r.categoria));
        }

        if (filtros.tipos?.length > 0) {
            resultado = resultado.filter(r => filtros.tipos.includes(r.tipo));
        }

        if (filtros.usuarioId) {
            resultado = resultado.filter(r => r.usuario?.id === filtros.usuarioId);
        }

        return resultado;
    }

    // ─── ESTADÍSTICAS ─────────────────────────────────────────────────────

    generarEstadisticas(registros) {
        const stats = {
            total: registros.length,
            porCategoria:   {},
            porUsuario:     {},
            porDia:         {},
            topOperaciones: []
        };

        const contadorTipos = {};

        registros.forEach(r => {
            stats.porCategoria[r.categoria] = (stats.porCategoria[r.categoria] || 0) + 1;
            const uNombre = r.usuario?.nombre || 'Sistema';
            stats.porUsuario[uNombre] = (stats.porUsuario[uNombre] || 0) + 1;
            const dia = new Date(r.fecha).toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit' });
            stats.porDia[dia] = (stats.porDia[dia] || 0) + 1;
            contadorTipos[r.tipo] = (contadorTipos[r.tipo] || 0) + 1;
        });

        stats.topOperaciones = Object.entries(contadorTipos)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .map(([tipo, count]) => ({
                tipo,
                label: TIPOS_OPERACION[tipo]?.label || tipo,
                icono: TIPOS_OPERACION[tipo]?.icono || '⚙️',
                count
            }));

        return stats;
    }

    // ─── EXPORTAR CSV ─────────────────────────────────────────────────────

    exportarCSV(registros) {
        const encabezado = ['Fecha', 'Hora', 'Usuario', 'Rol', 'Categoria', 'Operacion', 'Detalles'];
        const filas = registros.map(r => {
            const fecha  = new Date(r.fecha);
            const detStr = Object.entries(r.detalles || {})
                .map(([k, v]) => `${k}: ${v}`)
                .join(' | ');
            return [
                fecha.toLocaleDateString('es-MX'),
                fecha.toLocaleTimeString('es-MX'),
                r.usuario?.nombre || 'Sistema',
                r.usuario?.rol    || '-',
                r.categoria,
                r.label,
                detStr
            ];
        });

        const contenido     = [encabezado, ...filas].map(f => f.map(celdaCSV).join(',')).join('\n');
        const hoy           = new Date();
        const nombreArchivo = `AUDITORIA_${hoy.getDate()}-${hoy.getMonth()+1}-${hoy.getFullYear()}.csv`;

        // Prefijo BOM (\uFEFF) para que Excel detecte UTF-8 correctamente
        descargarArchivoTexto('\uFEFF' + contenido, nombreArchivo, 'text/csv;charset=utf-8;');
    }
}