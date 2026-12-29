// auditoria.js - Módulo para registro de auditoría de operaciones CRUD

import { descargarArchivoTexto } from './descargas.js';
import { StorageManager } from './storage.js';
import { celdaCSV } from './util.js';
import { rangoDePeriodo } from './fechasUtil.js';

/** Máximo que se espera la confirmación del servidor antes de seguir (queda en cola) */
const ESPERA_REGISTRO_MS = 4000;

/** La consulta trae como máximo este número de registros (los más recientes) */
export const LIMITE_REGISTROS = 1000;

/** Máximo que se pide al consultar un periodo anterior a esos registros (D-07) */
export const LIMITE_HISTORIAL = 5000;

/** La hora que cuenta es la del servidor, no la del equipo que hizo la operación */
const conFechaDelServidor = r => ({ ...r, fecha: r.createdAt?.toDate?.()?.toISOString() || r.fecha });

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
    CONFIG_INVENTARIO:          { label: 'Cambió llevar inventario',       icono: '📦✏️', categoria: 'Configuración' },
    CONFIG_FIADO:               { label: 'Cambió la venta a fiado',        icono: '🧾✏️', categoria: 'Configuración' },
    CONFIG_EXIGIR_CAJA:         { label: 'Cambió exigir caja abierta',     icono: '🔓✏️', categoria: 'Configuración' },
};

// Lista de categorías únicas (para filtros en la UI)
export const CATEGORIAS_OPERACION = [
    'Productos', 'Ventas', 'Clientes', 'Caja', 'Proveedores', 'Pedidos', 'Terminales', 'Usuarios', 'Sesión', 'Configuración'
];

// ─────────────────────────────────────────────────────────────────────────────
// DETALLES LEGIBLES
// Los registros guardan los detalles con nombres internos y nunca se modifican,
// así que se traducen al mostrarlos: también quedan claros los ya guardados.
// Al agregar un detalle nuevo a un registro, agrega aquí su nombre.
// ─────────────────────────────────────────────────────────────────────────────
const ETIQUETAS_DETALLE = {
    // Productos
    nombre: 'Nombre', clave: 'Clave', producto: 'Producto', tipo: 'Tipo',
    precioCompra: 'Costo', precioVenta: 'Precio de venta', stock: 'Stock',
    nombreAntes: 'Nombre antes', nombreDespues: 'Nombre después',
    claveAntes: 'Clave antes', claveDespues: 'Clave después',
    precioCompraAntes: 'Costo antes', precioCompraDespues: 'Costo después',
    precioVentaAntes: 'Precio antes', precioVentaDespues: 'Precio después',
    stockAntes: 'Stock antes', stockDespues: 'Stock después',
    stockMinimoAntes: 'Mínimo antes', stockMinimoDespues: 'Mínimo después',
    esGranelAntes: 'A granel antes', esGranelDespues: 'A granel después',
    cantidad: 'Cantidad', primero: 'Primero', ultimo: 'Último', origen: 'Origen',
    detalle: 'Detalle', motivo: 'Motivo', nota: 'Nota', costoPerdido: 'Costo perdido',
    faltante: 'Faltante',
    // Ventas y cobros con tarjeta
    ticket: 'Ticket', ticketOriginal: 'Ticket original', total: 'Total', importe: 'Importe',
    metodoPago: 'Forma de pago', items: 'Productos', stockRepuesto: 'Regresó al inventario',
    sinConexion: 'Sin internet', incidencias: 'Avisos', terminal: 'Terminal',
    terminalId: 'Número de terminal', orderId: 'Folio de Mercado Pago', monto: 'Monto',
    simulado: 'Simulado', cuentaMP: 'Cuenta de Mercado Pago',
    // Caja, gastos y clientes
    fondo: 'Fondo inicial', turnoDe: 'Caja de', turnosRepetidos: 'Turnos repetidos',
    esperado: 'Debía haber', contado: 'Se contó', resultado: 'Resultado',
    fiado: 'Ventas a fiado', tarjeta: 'Ventas con tarjeta', concepto: 'Concepto',
    cliente: 'Cliente', medio: 'Forma de pago', saldoAntes: 'Saldo antes', saldoDespues: 'Saldo después',
    antes: 'Antes', despues: 'Después', telefono: 'Teléfono',
    // Proveedores y pedidos
    proveedor: 'Proveedor', fecha: 'Fecha de visita', fechaVisita: 'Fecha de visita',
    proximaVisita: 'Próxima visita', nuevaFecha: 'Próxima visita', camposEditados: 'Datos modificados',
    lista: 'Lista', productos: 'Productos', productosRecibidos: 'Productos recibidos',
    productosPedidos: 'Productos pedidos', recepcionParcial: 'Llegó incompleto o distinto',
    stockSumado: 'Se sumó al inventario', sinActualizarStock: 'No se sumó al inventario',
    costosActualizados: 'Costos actualizados', titulo: 'Reporte', formato: 'Formato',
    pedidos: 'Pedidos', tickets: 'Tickets',
    // Usuarios y configuración
    perfil: 'Perfil', rol: 'Rol', permisos: 'Permisos', usuarioNombre: 'Usuario',
    rolAntes: 'Rol antes', rolDespues: 'Rol después', accion: 'Cambio', meta: 'Meta diaria',
    colores: 'Colores', primario: 'Color principal', secundario: 'Color secundario',
    sidebar: 'Color del menú', paneles: 'Color de los paneles'
};

// Campos de un proveedor, como aparecen en `camposEditados`
const CAMPOS_PROVEEDOR = {
    nombre: 'nombre', telefono: 'teléfono', email: 'correo', tipoReparto: 'tipo de reparto',
    diasReparto: 'días de reparto', frecuenciaReparto: 'frecuencia',
    fechaVisita: 'fecha de visita', visitaRealizada: 'estado de la visita'
};

const TIPOS_REPARTO = { constante: 'Reparto constante', manual: 'Fecha fija' };

/** 'algunDatoNuevo' → 'Algun dato nuevo', para un detalle que no tenga etiqueta */
const separarPalabras = clave => {
    const texto = String(clave).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
    return texto.charAt(0).toUpperCase() + texto.slice(1);
};

const propio = (mapa, clave) => Object.hasOwn(mapa, clave) ? mapa[clave] : undefined;

function valorLegible(clave, valor) {
    if (valor === true  || valor === 'true')  return 'Sí';
    if (valor === false || valor === 'false') return 'No';
    if (typeof valor === 'object') return JSON.stringify(valor);
    const texto = String(valor);
    // Un dato que no existía se guardó como texto (ej. producto sin mínimo)
    if (/(Antes|Despues)$/.test(clave) && (texto === 'undefined' || texto === 'null')) return 'Sin definir';
    if (clave === 'camposEditados') return texto.split(', ').map(c => propio(CAMPOS_PROVEEDOR, c) || c).join(', ');
    if (clave === 'tipo') return propio(TIPOS_REPARTO, texto) || texto;
    if (clave === 'origen' && texto.startsWith('paquete:')) return 'Paquete de productos';
    return texto;
}

/** Detalles de un registro como los lee una persona: [{ etiqueta, valor }] */
export function detallesLegibles(detalles) {
    return Object.entries(detalles || {})
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([clave, v]) => ({
            etiqueta: propio(ETIQUETAS_DETALLE, clave) || separarPalabras(clave),
            valor:    valorLegible(clave, v)
        }));
}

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

    /**
     * Registros de un periodo, pedidos al servidor (D-07). Sirve para lo que ya no
     * cabe en la escucha: un año, una fecha antigua o todo el historial.
     * @returns {Promise<{registros: object[], truncado: boolean}>}
     */
    async consultarHistorial({ inicio = null, fin = null } = {}) {
        const docs = await StorageManager.leerRango('auditoria', 'createdAt', inicio, fin, {
            direccion: 'desc', limite: LIMITE_HISTORIAL + 1, origen: 'server'
        });
        return {
            registros: docs.slice(0, LIMITE_HISTORIAL).map(conFechaDelServidor),
            truncado:  docs.length > LIMITE_HISTORIAL
        };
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
                this.registros = docs.map(conFechaDelServidor);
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

    /** Fecha del registro más antiguo que trajo la escucha */
    fechaMasAntigua() {
        const ultimo = this.registros[this.registros.length - 1];
        return ultimo ? new Date(ultimo.fecha) : new Date();
    }

    // ─── FILTROS ──────────────────────────────────────────────────────────

    /** Periodo elegido como { inicio, fin } (fin no se incluye; null = sin límite) */
    rangoDeFiltros(filtros = {}, ahora = new Date()) {
        const dia = (texto, mas = 0) => {
            const [a, m, d] = texto.split('-').map(Number);
            return new Date(a, m - 1, d + mas);
        };
        const anio = ahora.getFullYear(), mes = ahora.getMonth();
        switch (filtros.periodo) {
            case 'dia':    return { inicio: new Date(anio, mes, ahora.getDate()), fin: new Date(anio, mes, ahora.getDate() + 1) };
            // Siete días completos, igual que "De la Semana" en Reportes
            case 'semana': return { inicio: rangoDePeriodo('semanal').inicio, fin: null };
            case 'mes':    return { inicio: new Date(anio, mes, 1), fin: new Date(anio, mes + 1, 1) };
            case 'año':    return { inicio: new Date(anio, 0, 1), fin: new Date(anio + 1, 0, 1) };
            case 'fecha':  return filtros.fechaEspecifica
                ? { inicio: dia(filtros.fechaEspecifica), fin: dia(filtros.fechaEspecifica, 1) } : { inicio: null, fin: null };
            case 'rango':  return {
                inicio: filtros.fechaInicio ? dia(filtros.fechaInicio) : null,
                fin:    filtros.fechaFin ? dia(filtros.fechaFin, 1) : null
            };
            default:       return { inicio: null, fin: null };
        }
    }

    filtrar(filtros = {}, registros = this.registros) {
        const { inicio, fin } = this.rangoDeFiltros(filtros);
        let resultado = registros.filter(r => {
            const f = new Date(r.fecha);
            return (!inicio || f >= inicio) && (!fin || f < fin);
        });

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
            const detStr = detallesLegibles(r.detalles)
                .map(d => `${d.etiqueta}: ${d.valor}`)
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