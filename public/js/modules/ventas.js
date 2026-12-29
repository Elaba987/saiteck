// ventas.js - Módulo para gestión de ventas con Firestore
//
// Qué resuelve este módulo (primera fase de cambios):
//   K-01  El carrito sobrevive a una recarga y la venta puede cobrarse SIN
//         conexión: se guarda en el dispositivo y Firestore la envía sola al
//         volver el internet. El stock se descuenta con incrementos y el ticket
//         lleva una serie provisional por dispositivo (ej. K7F-0012).
//   K-02  Opción «Permitir vender sin existencias» (activa por defecto): la
//         venta se cobra y el producto queda con stock negativo = «por
//         conciliar», visible en el tablero.
//   K-03  Devoluciones: una venta de tipo «devolucion» ligada al ticket
//         original. Repone stock y resta de reportes y de caja sin modificar
//         el registro original (la colección ventas es solo de agregar).
//   UX-01 El lector de códigos agrega solo: «3*código» fija la cantidad.
//   UX-02 Un solo cuadro de búsqueda (código o nombre) con sugerencias.
//   UX-03 Código desconocido → «No registrado» (la pantalla ofrece darlo de alta).
//   UX-04 Billetes de $50/$100/$200/$500 y pago exacto.
//   UX-05 Hasta tres ventas en espera, guardadas en el dispositivo.
//   N-01  Venta «a fiado»: método de pago 'fiado' con el cliente anotado. No es
//         efectivo ni tarjeta: no entra a la caja, y sube el saldo del cliente.
//   K-06  La auditoría se escribe DENTRO de la misma transacción (o lote) que
//         la venta, la devolución y el ajuste de stock.
//   A-01  (auditoría) Un cobro con tarjeta en curso se guarda junto con el
//         carrito: si el navegador se cierra o se recarga, al volver se
//         consulta a Mercado Pago y se registra la venta o se libera el carrito.
//   A-02  (auditoría) Una venta hecha sin conexión que el servidor rechaza ya
//         no se pierde: su detalle queda en el dispositivo y puede volver al
//         carrito para registrarla de nuevo.

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { descargarArchivoTexto } from './descargas.js';
import { Reloj } from './reloj.js';
import { mensajeDeError, codigoCompleto } from './errores.js';
import { VENTANA_VENTAS_DIAS, primerDiaDeVentana, inicioDeVentanaISO } from './historial.js';
import {
    leerNumero, redondearMoneda, redondearCantidad, cantidadValida, errorNegocio,
    esDevolucion, esErrorDeRed, stockVisible, fechaDeVenta, llevaInventario
} from './util.js';

const METODOS_PAGO = ['efectivo', 'tarjeta', 'fiado'];

const MENSAJE_BLOQUEADO = 'No se puede modificar el carrito mientras hay un cobro en proceso';

/** Colección donde se lleva cuánto se ha devuelto de cada venta */
const COLECCION_DEVOLUCIONES = 'devolucionesVenta';

/** Segundos que se espera antes de dar por rechazada una venta sin conexión */
const GRACIA_SINCRONIZACION_MS = 15000;

// ─────────────────────────────────────────────────────────────────────────────
// ALMACENAMIENTO LOCAL (carrito, serie del dispositivo, ventas por sincronizar)
// ─────────────────────────────────────────────────────────────────────────────
const CLAVE_CARRITO      = uid => `saiteck.carrito.${uid}`;
const CLAVE_PENDIENTES   = uid => `saiteck.ventasPendientes.${uid}`;
const CLAVE_CONTADOR_TKT = uid => `saiteck.ticketProvisional.${uid}`;
const CLAVE_DISPOSITIVO  = 'saiteck.dispositivo';
const CLAVE_ESPERA       = uid => `saiteck.ventasEspera.${uid}`;
const CLAVE_RECHAZADAS   = uid => `saiteck.ventasRechazadas.${uid}`;

/** Ventas rechazadas que se conservan en el dispositivo (las más recientes) */
const MAXIMO_RECHAZADAS = 20;

/** Ventas que pueden quedar en espera a la vez (UX-05) */
export const MAXIMO_EN_ESPERA = 3;

/** Billetes del mostrador (UX-04) */
export const BILLETES = [50, 100, 200, 500];

const MAXIMO_MULTIPLICADOR = 999;

/**
 * Entrada del cuadro de venta. «3*7501055300000» o «3×leche» → cantidad 3.
 * Solo * y × cuentan como multiplicador: una «x» suelta puede ser parte de un
 * nombre («2x1», «Maxi x6»).
 * @returns {{cantidad: number, termino: string, explicita: boolean}}
 */
export function interpretarEntrada(texto) {
    const crudo = String(texto ?? '').trim();
    const m = crudo.match(/^(\d{1,3})\s*[*×]\s*(.+)$/);
    if (m) {
        const cantidad = Number(m[1]);
        if (cantidad >= 1 && cantidad <= MAXIMO_MULTIPLICADOR) {
            return { cantidad, termino: m[2].trim(), explicita: true };
        }
    }
    return { cantidad: 1, termino: crudo, explicita: false };
}

// Sin 0/O ni 1/I/L: la serie se lee y se dicta en el mostrador
const ALFABETO_SERIE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function leerLocal(clave, porDefecto = null) {
    try {
        const texto = localStorage.getItem(clave);
        return texto === null ? porDefecto : JSON.parse(texto);
    } catch (_) {
        return porDefecto;
    }
}

function escribirLocal(clave, valor) {
    try {
        if (valor === null || valor === undefined) localStorage.removeItem(clave);
        else localStorage.setItem(clave, JSON.stringify(valor));
        return true;
    } catch (_) {
        return false; // almacenamiento lleno o bloqueado: nunca debe romper una venta
    }
}

/** Tres caracteres fijos por dispositivo; evita que dos cajas repitan ticket */
export function serieDelDispositivo() {
    let serie = leerLocal(CLAVE_DISPOSITIVO);
    if (typeof serie !== 'string' || !/^[A-Z2-9]{3}$/.test(serie)) {
        const bytes = crypto.getRandomValues(new Uint8Array(3));
        serie = Array.from(bytes, b => ALFABETO_SERIE[b % ALFABETO_SERIE.length]).join('');
        escribirLocal(CLAVE_DISPOSITIVO, serie);
    }
    return serie;
}

/** Renglón del carrito guardado: descarta datos dañados en lugar de romper la app */
function renglonValido(item) {
    if (!item || typeof item !== 'object' || !item.producto) return false;
    if (item.producto.clave === undefined || !Number.isFinite(item.subtotal)) return false;
    return item.esGranel
        ? Number.isFinite(item.gramos) && item.gramos > 0
        : Number.isInteger(item.cantidad) && item.cantidad > 0;
}

/** Huella del contenido de una venta: detecta reintentos del MISMO cobro */
function firmaVenta(items, total, metodoPago, clienteId = null) {
    return JSON.stringify([
        items.map(i => [i.producto.id || i.producto.clave, i.esGranel ? i.gramos : i.cantidad, i.subtotal]),
        total, metodoPago, clienteId
    ]);
}

const unidadDe = pedido => (pedido.esGranel ? 'kg' : 'unidades');

export class VentasManager {
    constructor() {
        this.ventas      = [];   // ventas recientes (ventana de T-01)
        this.ventasFiado = [];   // TODAS las ventas a fiado (de ahí sale el saldo de cada cliente)
        this.ventaActual = [];
        this.unsubscribe = null;
        this._auditoria  = null;
        this._productosManager = null;

        this._procesando       = false; // hay una venta guardándose
        this._devolviendo      = false; // hay una devolución guardándose
        this._cobroEnTerminal  = false; // hay una orden de tarjeta en curso
        this._ventaPendienteId = null;  // id reservado al intentar cobrar
        this._idCarrito        = null;  // C-05: id del carrito, fijado al primer producto
        this._carritoRehecho   = false; // se vació con un id aún sin confirmar
        this._cobroTarjeta     = null;  // A-01: { orderId, terminal, total, iniciadoEn }
        this._referenciaCobro  = null;  // A-13: identifica a este carrito ante Mercado Pago

        // Estado de sincronización de la escucha en tiempo real
        this.estadoSync = { pendientes: 0, desdeCache: false };

        // Ventas en espera (UX-05): [{ id, creadaEn, items }]
        this.ventasEnEspera = [];
    }

    setAuditoriaManager(mgr)  { this._auditoria = mgr; }
    setProductosManager(mgr)  { this._productosManager = mgr; }

    /**
     * Escucha las ventas de los últimos VENTANA_VENTAS_DIAS días (T-01): ya no
     * se baja todo el historial. Lo anterior se consulta en los totales
     * diarios (totales.js). Aparte se escuchan las ventas a fiado de siempre,
     * porque el saldo de un cliente depende de todas ellas.
     *
     * La primera carga ES la lectura inicial: la promesa se cumple cuando llegó.
     * @param {(ventas, estado) => void} callback  estado = { pendientes, idsPendientes, desdeCache }
     */
    iniciarEscucha(callback) {
        // D-08: Firestore reordena la consulta completa con cada venta. Las de hoy y ayer
        // van en su propia escucha, para que cobrar no recorra 45 días de historial.
        const claveRecientes = 'ventas:recientes', claveAnteriores = `ventas:anteriores${VENTANA_VENTAS_DIAS}`;
        const claveFiado = 'ventas:fiado';
        StorageManager.heredarMarca(`ventas:ventana${VENTANA_VENTAS_DIAS}`, [claveRecientes, claveAnteriores]);
        // B-06: las escuchas piden los mismos cambios; en grupo se cobran una sola vez
        const grupo = { nombre: 'ventas', claves: [claveRecientes, claveAnteriores, claveFiado] };
        const ahora = Reloj.ahora();
        const corte = inicioDeVentanaISO(ahora, 1);
        this.primerDia = primerDiaDeVentana(ahora);

        const partes = { recientes: null, anteriores: null };
        const alRecibir = (parte) => (ventas, estado) => {
            partes[parte] = { ventas, estado };
            const { recientes, anteriores } = partes;
            if (!recientes || !anteriores) return;   // nunca se muestra media lista
            this.ventas = recientes.ventas.concat(anteriores.ventas);
            const idsPendientes = recientes.estado.idsPendientes.concat(anteriores.estado.idsPendientes);
            this.estadoSync = {
                pendientes: idsPendientes.length,
                idsPendientes,
                desdeCache: recientes.estado.desdeCache || anteriores.estado.desdeCache
            };
            if (callback) callback(this.ventas, this.estadoSync);
        };
        // Solo se cobra lo nuevo (las ventas no se modifican ni se borran)
        const opciones = { metadata: true, orden: ['fecha', 'desc'], grupo };
        const recientes = StorageManager.escuchar(STORAGE_KEYS.VENTAS, alRecibir('recientes'), {
            ...opciones, donde: [['fecha', '>=', corte]], incremental: claveRecientes
        });
        const anteriores = StorageManager.escuchar(STORAGE_KEYS.VENTAS, alRecibir('anteriores'), {
            ...opciones, donde: [['fecha', '>=', inicioDeVentanaISO(ahora)], ['fecha', '<', corte]], incremental: claveAnteriores
        });
        const fiado = StorageManager.escuchar(STORAGE_KEYS.VENTAS, (ventas) => {
            this.ventasFiado = ventas;
            if (callback) callback(this.ventas, this.estadoSync);
        }, { donde: [['metodoPago', '==', 'fiado']], orden: null, incremental: claveFiado, grupo });

        this.unsubscribe = () => { recientes.detener(); anteriores.detener(); fiado.detener(); };
        return Promise.all([recientes.primera, anteriores.primera, fiado.primera]).then(() => this.ventas);
    }

    detenerEscucha() {
        if (this.unsubscribe) this.unsubscribe();
    }

    obtenerTodas()       { return this.ventas; }

    /** Ventas a fiado (y sus devoluciones) de TODO el historial, para los saldos */
    obtenerFiado() {
        const porId = new Map(this.ventasFiado.map(v => [v.id, v]));
        for (const v of this.ventas) if (v.metodoPago === 'fiado') porId.set(v.id, v);
        return [...porId.values()];
    }

    /** Primer día ('YYYY-MM-DD') cubierto con detalle de tickets; antes solo hay totales diarios */
    primerDiaConDetalle() { return this.primerDia || primerDiaDeVentana(Reloj.ahora(), VENTANA_VENTAS_DIAS); }
    obtenerVentaActual() { return this.ventaActual; }

    // ─── AJUSTE: VENDER SIN EXISTENCIAS (K-02) ───────────────────────────

    /** Activo por defecto: el cajero nunca detiene la fila por un dato desactualizado */
    permiteSinExistencias() {
        return !llevaInventario() || window.configuracionManager?.permitirVentaSinExistencias?.() !== false;
    }

    // ─── FILTROS POR FECHA ────────────────────────────────────────────────

    // Se filtra por el día de la venta (T-02), no por el reloj del equipo
    obtenerVentasPorFecha(fecha) {
        return this.ventas.filter(v =>
            new Date(fechaDeVenta(v)).toDateString() === fecha.toDateString()
        );
    }

    obtenerVentasPorRango(fechaInicio, fechaFin) {
        return this.ventas.filter(v => {
            const fv = new Date(fechaDeVenta(v));
            return fv >= fechaInicio && fv <= fechaFin;
        });
    }

    // ─── CARRITO ──────────────────────────────────────────────────────────

    carritoBloqueado() { return this._procesando || this._cobroEnTerminal; }

    /** Se activa mientras la terminal puede estar cobrando el total del carrito */
    bloquearPorCobro(bloquear) { this._cobroEnTerminal = bloquear; }

    vaciarCarrito() {
        this.ventaActual       = [];
        this._ventaPendienteId = null;
        this._idCarrito        = null;
        this._carritoRehecho   = false;
        this._cobroEnTerminal  = false;
        this._cobroTarjeta     = null;
        this._persistirCarrito();
    }

    // ── Cobro con tarjeta en curso (A-01) ──

    /**
     * Anota la order que la terminal puede estar cobrando. Se guarda con el
     * carrito: sobrevive a una recarga o a que se cierre el navegador.
     */
    registrarCobroTarjeta({ orderId, terminal, total }) {
        if (!orderId) return;
        this._cobroTarjeta = {
            orderId: String(orderId),
            terminal: {
                id:         terminal?.id ?? null,
                terminalId: terminal?.terminalId ?? null,
                nombre:     terminal?.nombre ?? ''
            },
            total:      redondearMoneda(Number(total) || 0),
            iniciadoEn: new Date().toISOString()
        };
        this._cobroEnTerminal = true;
        this._persistirCarrito();
    }

    /** Cobro con tarjeta que quedó sin resolver (o null) */
    cobroTarjetaPendiente() { return this._cobroTarjeta; }

    /** La order ya no puede cobrar (cancelada, expirada…) o la venta se guardó */
    olvidarCobroTarjeta() {
        if (!this._cobroTarjeta) return;
        this._cobroTarjeta = null;
        this._persistirCarrito();
    }

    // ── Persistencia del carrito en el dispositivo (K-01, fase 1) ──

    /**
     * Identificador de la venta en curso para reintentar un cobro con tarjeta
     * sin crear dos (A-13). Es el mismo mientras el carrito sea del mismo
     * cliente; vaciarlo, apartarlo o cambiarlo por otro lo renueva.
     */
    referenciaCobro() {
        if (!this._referenciaCobro) this._referenciaCobro = StorageManager.getDocRef(STORAGE_KEYS.VENTAS).id;
        return this._referenciaCobro;
    }

    _persistirCarrito() {
        if (this.ventaActual.length === 0) this._referenciaCobro = null;
        const uid = window.currentUser?.uid;
        if (!uid) return;
        if (this.ventaActual.length === 0 && !this._ventaPendienteId && !this._cobroTarjeta) {
            escribirLocal(CLAVE_CARRITO(uid), null);
            return;
        }
        // C-05: reservar el id del carrito en cuanto hay productos, para que una
        // segunda pestaña que lo recupere comparta el mismo id y, al cobrar, caiga
        // en la misma venta (idempotente) en lugar de crear otra.
        if (!this._idCarrito && this.ventaActual.length > 0) {
            this._idCarrito = StorageManager.getDocRef(STORAGE_KEYS.VENTAS).id;
        }
        escribirLocal(CLAVE_CARRITO(uid), {
            version:          1,
            items:            this.ventaActual,
            ventaPendienteId: this._ventaPendienteId,
            idCarrito:        this._idCarrito,
            carritoRehecho:   this._carritoRehecho,
            cobroTarjeta:     this._cobroTarjeta,
            // C-07: la referencia de cobro (llave de idempotencia ante MP) debe
            // sobrevivir a una recarga para no crear una segunda order.
            referencia:       this._referenciaCobro,
            guardadoEn:       new Date().toISOString()
        });
    }

    /**
     * Recupera la venta en curso de este dispositivo (se perdió al recargar o
     * al cerrarse el navegador). Devuelve cuántos renglones se recuperaron.
     */
    restaurarCarrito() {
        const uid = window.currentUser?.uid;
        if (!uid) return 0;
        this._cargarEspera();
        if (this.ventaActual.length > 0) return 0;

        const guardado = leerLocal(CLAVE_CARRITO(uid));
        if (!guardado || guardado.version !== 1 || !Array.isArray(guardado.items)) return 0;

        const items = guardado.items.filter(renglonValido);
        const cobro = guardado.cobroTarjeta;
        const cobroValido = cobro && typeof cobro === 'object' && typeof cobro.orderId === 'string' && cobro.orderId
            ? cobro : null;
        if (items.length === 0 && !guardado.ventaPendienteId && !cobroValido) {
            escribirLocal(CLAVE_CARRITO(uid), null);
            return 0;
        }

        this.ventaActual       = items;
        this._ventaPendienteId = typeof guardado.ventaPendienteId === 'string' ? guardado.ventaPendienteId : null;
        // C-05: recuperar el id del carrito compartido entre pestañas y recargas
        this._idCarrito        = typeof guardado.idCarrito === 'string' ? guardado.idCarrito : null;
        this._carritoRehecho   = guardado.carritoRehecho === true;
        // C-07: recuperar la referencia de cobro para reutilizar la misma order
        this._referenciaCobro  = typeof guardado.referencia === 'string' ? guardado.referencia : null;
        // A-01: la terminal pudo haber cobrado este carrito; no se modifica
        // hasta saber qué pasó con la order (app.js la consulta al abrir)
        this._cobroTarjeta     = cobroValido;
        this._cobroEnTerminal  = !!cobroValido;
        return items.length;
    }

    /** Busca el producto vigente de un renglón del carrito, por id o por clave */
    _productoVigenteDe(item) {
        const pm = this._productosManager;
        if (!pm) return null;
        return (item.producto.id && pm.obtenerPorId(item.producto.id))
            || pm.obtenerPorClave(item.producto.clave) || null;
    }

    /**
     * Compara los precios del carrito (que pudo quedar guardado o en espera con
     * precios de antes) contra el catálogo vigente, sin modificar nada (C-08).
     * Los renglones a granel usan un precio escrito en el momento, así que no se
     * concilian aquí.
     * @returns {Array<{nombre, anterior, actual}>} renglones cuyo precio cambió
     */
    conciliarPreciosConCatalogo() {
        const cambios = [];
        for (const item of this.ventaActual) {
            if (item.esGranel) continue;
            const vigente = this._productoVigenteDe(item);
            if (!vigente) continue;
            const anterior = Number(item.producto.precioVenta);
            const actual   = Number(vigente.precioVenta);
            if (Number.isFinite(actual) && actual >= 0 && redondearMoneda(actual) !== redondearMoneda(anterior)) {
                cambios.push({ nombre: item.producto.nombre, anterior, actual });
            }
        }
        return cambios;
    }

    /** Aplica al carrito los precios vigentes del catálogo y recalcula (C-08) */
    actualizarPreciosDesdeCatalogo() {
        let cambiado = false;
        for (const item of this.ventaActual) {
            if (item.esGranel) continue;
            const vigente = this._productoVigenteDe(item);
            if (!vigente) continue;
            const actual = Number(vigente.precioVenta);
            if (!Number.isFinite(actual) || actual < 0) continue;
            if (redondearMoneda(actual) !== redondearMoneda(Number(item.producto.precioVenta))) {
                item.producto.precioVenta  = actual;
                if (Number.isFinite(Number(vigente.precioCompra))) item.producto.precioCompra = Number(vigente.precioCompra);
                item.subtotal = redondearMoneda(actual * item.cantidad);
                cambiado = true;
            }
        }
        if (cambiado) this._persistirCarrito();
        return cambiado;
    }

    /**
     * Adopta el carrito que otra pestaña dejó en el almacenamiento (evento
     * storage), para que no queden dos carritos activos que se cobren por
     * separado (C-05). Solo lee: refleja en memoria lo guardado y no vuelve a
     * escribir, así no provoca un ciclo entre pestañas. No interrumpe un cobro
     * con tarjeta en curso en esta pestaña.
     * @returns {boolean} si valía la pena refrescar la vista
     */
    adoptarCarritoDeAlmacen() {
        if (this._procesando || this._cobroEnTerminal) return false;
        const uid = window.currentUser?.uid;
        if (!uid) return false;
        const guardado = leerLocal(CLAVE_CARRITO(uid));
        const items = (guardado && Array.isArray(guardado.items)) ? guardado.items.filter(renglonValido) : [];
        const cobro = guardado?.cobroTarjeta;

        this.ventaActual       = items;
        this._ventaPendienteId = typeof guardado?.ventaPendienteId === 'string' ? guardado.ventaPendienteId : null;
        this._idCarrito        = typeof guardado?.idCarrito === 'string' ? guardado.idCarrito : null;
        this._carritoRehecho   = guardado?.carritoRehecho === true;
        this._referenciaCobro  = typeof guardado?.referencia === 'string' ? guardado.referencia : null;
        this._cobroTarjeta     = (cobro && typeof cobro === 'object' && typeof cobro.orderId === 'string' && cobro.orderId)
            ? cobro : null;
        this._cobroEnTerminal  = !!this._cobroTarjeta;
        return true;
    }

    // ── Entrada de venta: un solo cuadro para código o nombre (UX-01/02/03) ──

    /**
     * Interpreta lo escrito o escaneado SIN modificar el carrito.
     * @returns {{tipo: 'vacio'}
     *   | {tipo: 'agregar'|'granel', producto, cantidad}
     *   | {tipo: 'sugerencias', sugerencias: object[], cantidad}
     *   | {tipo: 'no-registrado', codigo: string, cantidad}
     *   | {tipo: 'sin-resultados', termino: string}}
     */
    resolverEntrada(texto) {
        const { cantidad, termino } = interpretarEntrada(texto);
        const productos = this._productosManager;
        if (!termino || !productos) return { tipo: 'vacio' };

        const soloDigitos = /^\d+$/.test(termino);
        const alAgregar = (producto) => ({ tipo: producto.esGranel ? 'granel' : 'agregar', producto, cantidad });

        // Código exacto: lo que dispara el lector. Se agrega sin preguntar.
        if (soloDigitos) {
            const exacto = productos.obtenerPorClave(termino);
            if (exacto) return alAgregar(exacto);
        }

        const sugerencias = productos.buscarSugerencias(termino);
        // Un nombre que solo coincide con un producto también se agrega directo
        if (!soloDigitos && sugerencias.length === 1) return alAgregar(sugerencias[0]);
        if (sugerencias.length > 0) return { tipo: 'sugerencias', sugerencias, cantidad };
        return soloDigitos
            ? { tipo: 'no-registrado', codigo: termino, cantidad }
            : { tipo: 'sin-resultados', termino };
    }

    /**
     * Agrega al carrito comprobando existencias (que no se pasen del stock salvo
     * que «vender sin existencias» esté activo). Para granel se da `gramos` o
     * `precio`, y el otro se calcula con el precio por kilo.
     */
    agregarConValidacion(producto, { cantidad = 1, gramos = 0, precio = 0 } = {}) {
        if (!producto) return { success: false, message: 'Seleccione un producto' };
        // Un precio dañado se lee como 0: no se debe regalar el producto (D-03)
        if (producto.datosDanados?.includes('precio de venta')) {
            return { success: false, message: `"${producto.nombre}" no tiene un precio válido. Corrígelo en Productos antes de venderlo.` };
        }
        const permiteSin = this.permiteSinExistencias();

        if (producto.esGranel) {
            const g = leerNumero(gramos) || 0;
            const p = leerNumero(precio) || 0;
            if (g < 0 || p < 0 || (g === 0 && p === 0)) {
                return { success: false, message: 'Ingrese los gramos o el precio a cobrar (mayores a 0)' };
            }
            const precioKilo   = producto.precioVenta;
            const gramosFinal  = g > 0 ? g : (p / precioKilo) * 1000;
            const precioFinal  = p > 0 ? p : (gramosFinal / 1000) * precioKilo;
            const kgEnCarrito  = this.obtenerStockEnCarrito(producto.clave) / 1000;
            const kgDisponible = stockVisible(producto) - kgEnCarrito;
            if (!permiteSin && gramosFinal / 1000 > kgDisponible + 1e-9) {
                return { success: false, message: `Stock insuficiente. Solo quedan ${(Math.max(0, kgDisponible) * 1000).toFixed(0)} g disponibles.` };
            }
            return this.agregarItemGranel(producto, gramosFinal, precioFinal);
        }

        const unidades = leerNumero(cantidad);
        if (!Number.isInteger(unidades) || unidades <= 0) {
            return { success: false, message: 'La cantidad debe ser un número entero mayor a 0' };
        }
        const disponible = stockVisible(producto) - this.obtenerStockEnCarrito(producto.clave);
        if (!permiteSin && unidades > disponible) {
            return { success: false, message: `Stock insuficiente. Solo quedan ${Math.max(0, disponible)} unidades disponibles.` };
        }
        return this.agregarItemVenta(producto, unidades);
    }

    // ── Ventas en espera (UX-05): hasta tres, guardadas en el dispositivo ──

    _persistirEspera() {
        const uid = window.currentUser?.uid;
        if (!uid) return;
        escribirLocal(CLAVE_ESPERA(uid), this.ventasEnEspera.length === 0
            ? null
            : { version: 1, ventas: this.ventasEnEspera });
    }

    _cargarEspera() {
        const uid = window.currentUser?.uid;
        if (!uid) return;
        const guardado = leerLocal(CLAVE_ESPERA(uid));
        this.ventasEnEspera = (guardado?.version === 1 && Array.isArray(guardado.ventas) ? guardado.ventas : [])
            .map(v => ({ ...v, items: Array.isArray(v?.items) ? v.items.filter(renglonValido) : [] }))
            .filter(v => typeof v.id === 'string' && v.items.length > 0)
            .slice(0, MAXIMO_EN_ESPERA);
    }

    _totalDe(items) {
        return redondearMoneda(items.reduce((sum, item) => sum + item.subtotal, 0));
    }

    /** Lista para mostrar: id, hora, renglones, total y un resumen corto */
    obtenerEnEspera() {
        return this.ventasEnEspera.map(v => ({
            id:       v.id,
            creadaEn: v.creadaEn,
            renglones: v.items.length,
            total:    this._totalDe(v.items),
            resumen:  v.items.slice(0, 2).map(i => i.producto.nombre).join(', ') +
                      (v.items.length > 2 ? '…' : '')
        }));
    }

    /** ¿Se puede apartar la venta actual? (hay productos, hay lugar y no hay un cobro a medias) */
    puedePonerEnEspera() {
        return this.ventaActual.length > 0 &&
            this.ventasEnEspera.length < MAXIMO_EN_ESPERA &&
            !this.carritoBloqueado() && !this._ventaPendienteId;
    }

    /** Aparta la venta actual para atender a otro cliente */
    ponerEnEspera() {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (this._ventaPendienteId) {
            return { success: false, message: 'Esta venta ya tiene un cobro iniciado. Termínalo o cancélalo primero.' };
        }
        if (this.ventaActual.length === 0) return { success: false, message: 'No hay productos que poner en espera' };
        if (this.ventasEnEspera.length >= MAXIMO_EN_ESPERA) {
            return { success: false, message: `Ya hay ${MAXIMO_EN_ESPERA} ventas en espera. Cobra o descarta una.` };
        }
        const id = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
        this.ventasEnEspera.push({ id, creadaEn: new Date().toISOString(), items: this.ventaActual });
        this.ventaActual = [];
        this._idCarrito  = null;   // el carrito que se aparta deja de ser el actual
        this._persistirEspera();
        this._persistirCarrito();
        return { success: true, id };
    }

    /** Recupera una venta en espera; si hay una en curso, las intercambia de lugar */
    recuperarDeEspera(id) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (this._ventaPendienteId) {
            return { success: false, message: 'Esta venta ya tiene un cobro iniciado. Termínalo o cancélalo primero.' };
        }
        const indice = this.ventasEnEspera.findIndex(v => v.id === id);
        if (indice === -1) return { success: false, message: 'Esa venta ya no está en espera' };

        const elegida = this.ventasEnEspera[indice];
        if (this.ventaActual.length > 0) {
            this.ventasEnEspera[indice] = { id: elegida.id, creadaEn: new Date().toISOString(), items: this.ventaActual };
        } else {
            this.ventasEnEspera.splice(indice, 1);
        }
        this.ventaActual = elegida.items;
        this._referenciaCobro = null;
        this._idCarrito       = null;   // carrito distinto: recibe un id nuevo al persistir
        this._persistirEspera();
        this._persistirCarrito();
        return { success: true };
    }

    descartarEspera(id) {
        const antes = this.ventasEnEspera.length;
        this.ventasEnEspera = this.ventasEnEspera.filter(v => v.id !== id);
        if (this.ventasEnEspera.length === antes) return { success: false, message: 'Esa venta ya no está en espera' };
        this._persistirEspera();
        return { success: true };
    }

    _copiaProducto(producto, esGranel) {
        return {
            id:           producto.id || null,
            clave:        producto.clave,
            nombre:       producto.nombre,
            precioCompra: producto.precioCompra,
            precioVenta:  producto.precioVenta,
            stock:        producto.stock,
            esGranel
        };
    }

    agregarItemVenta(producto, cantidad) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (producto.esGranel) {
            return { success: false, message: 'Este producto se vende a granel: indica los gramos o el precio' };
        }

        const unidades = leerNumero(cantidad);
        if (!cantidadValida(unidades, false)) {
            return { success: false, message: 'La cantidad debe ser un número entero mayor a 0' };
        }
        if (!(producto.precioVenta >= 0)) {
            return { success: false, message: 'El producto no tiene un precio de venta válido' };
        }

        const itemExistente = this.ventaActual.find(item =>
            !item.esGranel &&
            item.producto.clave === producto.clave &&
            item.producto.id === (producto.id || null)
        );

        if (itemExistente) {
            itemExistente.cantidad += unidades;
            itemExistente.subtotal  = redondearMoneda(itemExistente.producto.precioVenta * itemExistente.cantidad);
            this._persistirCarrito();
            return { success: true, item: itemExistente, agrupado: true };
        }

        const item = {
            producto: this._copiaProducto(producto, false),
            cantidad: unidades,
            subtotal: redondearMoneda(producto.precioVenta * unidades),
            esGranel: false
        };

        this.ventaActual.push(item);
        this._persistirCarrito();
        return { success: true, item, agrupado: false };
    }

    /**
     * Agrega un producto a granel. Si ya está en la venta con el mismo precio
     * por kilo, se suma a ese renglón (gramos, importe y costo) en lugar de
     * repetirlo, igual que los productos por pieza.
     * costoGranel = costo proporcional a los gramos vendidos.
     */
    agregarItemGranel(producto, gramos, precio) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };

        const gramosNum = leerNumero(gramos);
        const subtotal  = redondearMoneda(leerNumero(precio));
        if (!(gramosNum > 0) || !(subtotal > 0)) {
            return { success: false, message: 'Los gramos y el precio deben ser mayores a 0' };
        }

        const costoKilo         = producto.precioCompra || 0;
        const costoProporcional = costoKilo * (gramosNum / 1000);

        const existente = this.ventaActual.find(i =>
            i.esGranel &&
            i.producto.clave === producto.clave &&
            i.producto.id === (producto.id || null) &&
            i.producto.precioVenta === producto.precioVenta
        );
        if (existente) {
            existente.gramos      = redondearCantidad(existente.gramos + gramosNum);
            existente.subtotal    = redondearMoneda(existente.subtotal + subtotal);
            existente.costoGranel = parseFloat(((Number(existente.costoGranel) || 0) + costoProporcional).toFixed(4));
            this._persistirCarrito();
            return { success: true, item: existente, agrupado: true };
        }

        const item = {
            producto:    this._copiaProducto(producto, true),
            cantidad:    1,
            gramos:      redondearCantidad(gramosNum),
            subtotal,
            costoGranel: parseFloat(costoProporcional.toFixed(4)),
            esGranel:    true
        };

        this.ventaActual.push(item);
        this._persistirCarrito();
        return { success: true, item, agrupado: false };
    }

    /**
     * Cambia los gramos o el precio de un renglón a granel que ya está en la
     * venta, sin quitarlo y volverlo a agregar. Igual que al agregar: si solo
     * llega uno de los dos, el otro se calcula con el precio por kilo.
     */
    editarItemGranel(index, { gramos = 0, precio = 0 } = {}) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        const item = this.ventaActual[index];
        if (!item || !item.esGranel) return { success: false, message: 'Ese producto ya no está en la venta' };

        const g = leerNumero(gramos) || 0;
        const p = leerNumero(precio) || 0;
        if (g < 0 || p < 0 || (g === 0 && p === 0)) {
            return { success: false, message: 'Ingrese los gramos o el precio a cobrar (mayores a 0)' };
        }
        const vigente     = (item.producto.id && this._productosManager?.obtenerPorId?.(item.producto.id)) || item.producto;
        const precioKilo  = Number(vigente.precioVenta) || Number(item.producto.precioVenta) || 0;
        const gramosFinal = g > 0 ? g : (precioKilo > 0 ? (p / precioKilo) * 1000 : 0);
        const precioFinal = redondearMoneda(p > 0 ? p : (gramosFinal / 1000) * precioKilo);
        if (!(gramosFinal > 0) || !(precioFinal > 0)) {
            return { success: false, message: 'Los gramos y el precio deben ser mayores a 0' };
        }

        // Existencias: lo demás del carrito más los gramos nuevos de este renglón
        if (!this.permiteSinExistencias()) {
            const otrosKg      = (this.obtenerStockEnCarrito(item.producto.clave) - item.gramos) / 1000;
            const kgDisponible = stockVisible(vigente) - otrosKg;
            if (gramosFinal / 1000 > kgDisponible + 1e-9) {
                return { success: false, message: `Stock insuficiente. Solo quedan ${(Math.max(0, kgDisponible) * 1000).toFixed(0)} g disponibles.` };
            }
        }

        const costoKilo  = Number(item.producto.precioCompra) || 0;
        item.gramos      = redondearCantidad(gramosFinal);
        item.subtotal    = precioFinal;
        item.costoGranel = parseFloat((costoKilo * (gramosFinal / 1000)).toFixed(4));
        this._persistirCarrito();
        return { success: true, item };
    }

    modificarCantidadItem(index, cambio) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (index < 0 || index >= this.ventaActual.length) {
            return { success: false, message: 'Ese producto ya no está en la venta' };
        }

        const item = this.ventaActual[index];
        if (item.esGranel) {
            return { success: false, message: 'Usa la interfaz de granel para modificar' };
        }

        const nuevaCantidad = item.cantidad + cambio;
        if (!Number.isInteger(nuevaCantidad)) return { success: false, message: 'Cantidad inválida' };
        if (nuevaCantidad <= 0) return this.quitarItemVenta(index);

        item.cantidad = nuevaCantidad;
        item.subtotal = redondearMoneda(item.producto.precioVenta * item.cantidad);
        this._persistirCarrito();
        return { success: true, item };
    }

    quitarItemVenta(index) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (index < 0 || index >= this.ventaActual.length) {
            return { success: false, message: 'Ese producto ya no está en la venta' };
        }
        this.ventaActual.splice(index, 1);
        // Un carrito rehecho puede ser de otro cliente: ya no se asume que es
        // el mismo cobro, aunque su contenido coincida
        if (this.ventaActual.length === 0 && this._ventaPendienteId) this._carritoRehecho = true;
        this._persistirCarrito();
        return { success: true };
    }

    calcularTotal() {
        return redondearMoneda(this.ventaActual.reduce((sum, item) => sum + item.subtotal, 0));
    }

    /** Cantidad ya reservada en el carrito: gramos (granel) o unidades */
    obtenerStockEnCarrito(clave) {
        return this.ventaActual
            .filter(item => item.producto.clave === clave)
            .reduce((sum, item) => sum + (item.esGranel ? item.gramos : item.cantidad), 0);
    }

    // ─── EXISTENCIAS ─────────────────────────────────────────────────────

    /** Agrupa el consumo del carrito por producto (un producto = un documento) */
    _consumoPorProducto(items) {
        const consumo = new Map();
        for (const item of items) {
            const id = item.producto.id
                || this._productosManager?.obtenerPorClave(item.producto.clave)?.id
                || null;
            const llave = id || `sin-id:${item.producto.clave}`;
            const previo = consumo.get(llave) || {
                id, nombre: item.producto.nombre, esGranel: !!item.esGranel, cantidad: 0, mezclado: false
            };
            if (previo.esGranel !== !!item.esGranel) previo.mezclado = true;
            previo.cantidad = redondearCantidad(previo.cantidad + (item.esGranel ? item.gramos / 1000 : item.cantidad));
            consumo.set(llave, previo);
        }
        return [...consumo.values()];
    }

    /**
     * Compara lo que pide el carrito con el producto guardado.
     * @returns {{ bloqueo: string|null, faltante: number }}
     *   bloqueo  → motivo que impide vender (o null)
     *   faltante → cantidad que no tiene existencias registradas (0 si alcanza)
     *   Con «vender sin existencias» activo, el faltante NO bloquea.
     *   Sin inventario (`conInventario` false) no hay existencias que comparar.
     */
    _evaluarExistencias(pedido, snap, conInventario) {
        if (!snap || !snap.exists) {
            return { bloqueo: `"${pedido.nombre}" ya no existe en Productos`, faltante: 0 };
        }
        const actual = snap.data();
        if (pedido.mezclado || !!actual.esGranel !== pedido.esGranel) {
            return {
                bloqueo: `"${pedido.nombre}" cambió entre venta por unidad y a granel; quítalo y vuelve a agregarlo`,
                faltante: 0
            };
        }
        if (!conInventario) return { bloqueo: null, faltante: 0 };
        const disponible = Math.max(0, Number(actual.stock) || 0);
        const faltante   = redondearCantidad(Math.max(0, pedido.cantidad - disponible));
        if (faltante > 1e-9 && !this.permiteSinExistencias()) {
            return {
                bloqueo: `Stock insuficiente de "${pedido.nombre}": disponibles ${disponible} ${unidadDe(pedido)}, solicitados ${pedido.cantidad}`,
                faltante
            };
        }
        return { bloqueo: null, faltante: faltante > 1e-9 ? faltante : 0 };
    }

    /**
     * Comprueba contra el servidor que el carrito puede venderse. Se usa ANTES
     * de enviar un cobro a la terminal. No escribe nada.
     */
    async verificarDisponibilidad() {
        if (this.ventaActual.length === 0) return { success: false, message: 'No hay productos en la venta' };
        try {
            await StorageManager.runTransaction(async tx => {
                const conInventario = await StorageManager.llevaInventarioEn(tx);
                for (const pedido of this._consumoPorProducto(this.ventaActual)) {
                    const snap = pedido.id
                        ? await tx.get(StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, pedido.id))
                        : null;
                    const { bloqueo } = this._evaluarExistencias(pedido, snap, conInventario);
                    if (bloqueo) throw errorNegocio(bloqueo);
                }
            });
            return { success: true };
        } catch (error) {
            return {
                success: false,
                message: error.esNegocio ? error.message
                    : mensajeDeError('VEN-001', 'No se pudo comprobar el inventario. Verifica tu conexión.', error)
            };
        }
    }

    // ─── NÚMERO DE TICKET ────────────────────────────────────────────────

    /**
     * Ventas anteriores al contador: se numeran por orden cronológico. Una
     * venta con ticket provisional (hecha sin conexión) NO es una de ellas.
     */
    _ventasSinNumero() {
        return this.ventas
            .filter(v => !Number.isInteger(v.numeroTicket) && !v.ticketProvisional)
            .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || String(a.id).localeCompare(String(b.id)));
    }

    /** Posición de cada venta sin número. Se recalcula solo cuando cambia la lista. */
    _rangosSinNumero() {
        const cache = this._cacheRangos;
        if (cache && cache.lista === this.ventas && cache.largo === this.ventas.length) return cache.rangos;
        const rangos = new Map(this._ventasSinNumero().map((v, i) => [v.id, i + 1]));
        this._cacheRangos = { lista: this.ventas, largo: this.ventas.length, rangos };
        return rangos;
    }

    /**
     * Número que se imprime en el ticket: entero consecutivo, o la serie
     * provisional del dispositivo (texto) si la venta se hizo sin conexión.
     */
    obtenerNumeroTicket(venta) {
        if (Number.isInteger(venta.numeroTicket)) return venta.numeroTicket;
        if (venta.ticketProvisional) return venta.ticketProvisional;
        return this._rangosSinNumero().get(venta.id) || 0;
    }

    _ultimoTicketConocido() {
        return this.ventas.reduce(
            (max, v) => Number.isInteger(v.numeroTicket) ? Math.max(max, v.numeroTicket) : max,
            this._rangosSinNumero().size
        );
    }

    /** Siguiente ticket provisional de este dispositivo: SERIE-0001 */
    _siguienteTicketProvisional() {
        const uid  = window.currentUser?.uid || 'sin-cuenta';
        const clave = CLAVE_CONTADOR_TKT(uid);
        const siguiente = (Number(leerLocal(clave, 0)) || 0) + 1;
        // Si el contador no puede guardarse, se usa la hora para no repetir ticket
        const numero = escribirLocal(clave, siguiente) ? siguiente : Number(String(Date.now()).slice(-4));
        return `${serieDelDispositivo()}-${String(numero).padStart(4, '0')}`;
    }

    // ─── FINALIZAR VENTA ─────────────────────────────────────────────────

    /**
     * Guarda la venta, descuenta el stock, asigna el ticket y registra la
     * auditoría en UNA sola operación atómica.
     *
     *   • Con conexión: transacción (número consecutivo, stock exacto).
     *   • Sin conexión: lote guardado en el dispositivo (ticket provisional,
     *     stock con incrementos). Firestore lo envía al volver la red.
     *
     * @param {object} [opcionesPago]
     *   metodoPago: 'efectivo' | 'tarjeta' | 'fiado'
     *   cliente: { id, nombre }  (obligatorio con 'fiado')
     *   pago:   monto entregado por el cliente (solo efectivo; para tarjeta = total)
     *   infoTarjeta: { terminalNombre, terminalId, orderId, montoCobrado }  (solo tarjeta)
     *   cobroConfirmado: true cuando la terminal YA cobró. El dinero ya se movió,
     *     así que la venta se registra aunque falte algo, anotando la incidencia.
     *
     * El cambio se calcula aquí; no se confía en el valor recibido.
     */
    async finalizarVenta(opcionesPago = {}) {
        if (this._procesando) {
            return { success: false, enProceso: true, message: 'La venta ya se está procesando' };
        }
        if (this.ventaActual.length === 0) {
            return { success: false, message: 'No hay productos en la venta' };
        }

        const metodoPago = opcionesPago.metodoPago || 'efectivo';
        if (!METODOS_PAGO.includes(metodoPago)) return { success: false, message: 'Método de pago inválido' };

        // B-03: «Exigir caja abierta» se cumple en toda ruta de cobro, no solo en la
        // pantalla. Un pago que la terminal YA cobró se registra siempre.
        if (window.configuracionManager?.exigirCajaAbierta?.() === true &&
            !(metodoPago === 'tarjeta' && opcionesPago.cobroConfirmado === true) &&
            !window.appInstance?.cajaManager?.turnoAbiertoActual?.()) {
            return { success: false, cajaCerrada: true, message: 'Abre tu caja antes de cobrar (botón Caja en el Inicio).' };
        }

        // Fiado: necesita un cliente y que el perfil pueda llevar clientes
        let cliente = null;
        if (metodoPago === 'fiado') {
            if (window.configuracionManager?.permitirFiado?.() === false) {
                return { success: false, message: 'El fiado está desactivado. Un administrador puede activarlo en Configuración.' };
            }
            const c = opcionesPago.cliente;
            if (!c?.id || !String(c.nombre || '').trim()) {
                return { success: false, message: 'Elige a qué cliente se le fía' };
            }
            const usuarios = window.appInstance?.usuariosManager;
            if (usuarios?.tienePermiso && !usuarios.tienePermiso('clientes')) {
                return { success: false, message: 'Tu perfil no tiene permiso para vender a fiado' };
            }
            cliente = { id: String(c.id), nombre: String(c.nombre).trim() };
        }

        const items = this.ventaActual.map(i => ({ ...i, producto: { ...i.producto } }));
        const total = this.calcularTotal();
        const infoTarjeta     = opcionesPago.infoTarjeta || null;
        const cobroConfirmado = metodoPago === 'tarjeta' && opcionesPago.cobroConfirmado === true;

        // Para tarjeta no hay cambio de por medio: pago = total, cambio = 0.
        let pago = total, cambio = 0;
        if (metodoPago === 'efectivo' && opcionesPago.pago !== undefined) {
            pago = redondearMoneda(leerNumero(opcionesPago.pago));
            if (!(pago >= total)) return { success: false, message: 'El pago es insuficiente' };
            cambio = redondearMoneda(pago - total);
        }
        if (infoTarjeta?.montoCobrado !== undefined && redondearMoneda(infoTarjeta.montoCobrado) !== total) {
            return {
                success: false,
                message: `El monto cobrado ($${infoTarjeta.montoCobrado}) no coincide con el total del carrito ($${total}).`
            };
        }

        // Fiado: no se recibe dinero ahora
        if (metodoPago === 'fiado') { pago = 0; cambio = 0; }

        const usuarioActual = window.appInstance?.usuariosManager?.obtenerUsuarioActual?.();
        const usuario = usuarioActual
            ? { id: usuarioActual.id, nombre: usuarioActual.nombre, rol: usuarioActual.rol }
            : { id: 'system', nombre: 'Sistema', rol: 'sistema' };
        // C-17: anotar el turno de caja en la venta, para que el corte la cuente
        // por turno y no por la hora local (que puede cambiar durante el turno).
        const turnoId = window.appInstance?.cajaManager?.turnoAbiertoActual?.()?.id ?? null;

        this._procesando = true;
        try {
            // El mismo carrito reutiliza el mismo id: reintentar tras un corte
            // de red, o cobrar desde otra pestaña, no puede crear una segunda
            // venta. Se parte del id fijado al agregar el primer producto (C-05).
            if (!this._ventaPendienteId) {
                this._ventaPendienteId = this._idCarrito || StorageManager.getDocRef(STORAGE_KEYS.VENTAS).id;
                this._persistirCarrito();
            }

            const contexto = {
                ventaRef: StorageManager.getDocRef(STORAGE_KEYS.VENTAS, this._ventaPendienteId),
                items, total, metodoPago, infoTarjeta, cobroConfirmado, usuario,
                firma:   firmaVenta(items, total, metodoPago, cliente?.id),
                consumo: this._consumoPorProducto(items),
                venta: {
                    items,
                    total,
                    fecha: new Date().toISOString(),
                    dia: Reloj.dia(),   // T-02: el día según el servidor, no según este reloj
                    usuario,
                    metodoPago,
                    pago,
                    cambio,
                    ...(turnoId && { turnoId }),
                    ...(cliente && { cliente }),
                    ...(infoTarjeta && { infoTarjeta })
                }
            };

            let guardada, sinConexion = false;
            if (!StorageManager.hayRed()) {
                guardada   = await this._guardarSinConexion(contexto);
                sinConexion = true;
            } else {
                try {
                    guardada = await this._guardarEnLinea(contexto);
                } catch (error) {
                    // Cayó la red a mitad del cobro: se guarda en el dispositivo
                    // con el MISMO id, así que no puede duplicarse.
                    if (!esErrorDeRed(error)) throw error;
                    guardada   = await this._guardarSinConexion(contexto);
                    sinConexion = true;
                }
            }

            const ventaFinalizada = { ...guardada, id: contexto.ventaRef.id };
            this.vaciarCarrito();
            return {
                success: true,
                venta: ventaFinalizada,
                ticket: String(this.obtenerNumeroTicket(ventaFinalizada)),
                sinConexion
            };
        } catch (error) {
            if (error.esNegocio) {
                if (error.ventaYaGuardada) {
                    this._ventaPendienteId = null;
                    this._carritoRehecho   = false;
                    this._persistirCarrito();
                }
                return { success: false, message: error.message, ventaYaGuardada: !!error.ventaYaGuardada };
            }
            return {
                success: false,
                message: mensajeDeError('VEN-002', 'No se pudo confirmar la venta. El carrito se conserva: revisa tu conexión y vuelve a cobrar (no se duplicará).', error)
            };
        } finally {
            this._procesando = false;
        }
    }

    /** Detalles de la auditoría de una venta (iguales con y sin conexión) */
    _detallesAuditoriaVenta({ ticket, total, metodoPago, infoTarjeta, items, incidencias, sinConexion, cliente }) {
        const resumenItems = items
            .map(i => i.esGranel
                ? `${i.producto.nombre} ${i.gramos}g`
                : `${i.producto.nombre} ×${i.cantidad}`)
            .join(', ');
        return {
            ticket:     `#${ticket}`,
            total:      `$${total.toFixed(2)}`,
            metodoPago: metodoPago === 'tarjeta' ? `Tarjeta (${infoTarjeta?.terminalNombre || 'terminal'})`
                      : metodoPago === 'fiado'   ? `Fiado (${cliente?.nombre || 'cliente'})` : 'Efectivo',
            items:      resumenItems,
            cantidad:   items.length,
            ...(sinConexion && { sinConexion: 'Sí (ticket provisional)' }),
            ...(incidencias?.length && { incidencias: incidencias.join('; ') })
        };
    }

    /** Camino normal: una transacción con ticket consecutivo y stock exacto */
    async _guardarEnLinea(ctx) {
        const { ventaRef, items, total, metodoPago, infoTarjeta, cobroConfirmado, usuario, firma, consumo, venta } = ctx;
        const contadorRef = StorageManager.getDocRef('contadores', 'ventas');
        const ticketBase  = this._ultimoTicketConocido();

        return StorageManager.runTransaction(async tx => {
            const previa = await tx.get(ventaRef);
            if (previa.exists) {
                const datos = previa.data();
                // El intento anterior sí se guardó
                if (datos.firma === firma && !this._carritoRehecho) return datos;
                throw errorNegocio(
                    `Un intento anterior sí guardó una venta (ticket #${this.obtenerNumeroTicket({ ...datos, id: ventaRef.id })}). ` +
                    'Revísala en Reportes: si es la misma, no la vuelvas a cobrar; si es otra venta, pulsa Cobrar de nuevo.',
                    { ventaYaGuardada: true }
                );
            }

            const contador = await tx.get(contadorRef);
            const conInventario = await StorageManager.llevaInventarioEn(tx);
            const existencias = [];
            for (const pedido of consumo) {
                const ref  = pedido.id ? StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, pedido.id) : null;
                const snap = ref ? await tx.get(ref) : null;
                existencias.push({ pedido, ref, snap });
            }

            const incidencias  = [];
            const descuentos   = [];
            const porConciliar = [];
            for (const { pedido, ref, snap } of existencias) {
                const { bloqueo, faltante } = this._evaluarExistencias(pedido, snap, conInventario);
                const mismaUnidad = !!snap?.exists && !pedido.mezclado && !!snap.data().esGranel === pedido.esGranel;
                if (bloqueo) {
                    if (!cobroConfirmado) throw errorNegocio(bloqueo);
                    incidencias.push(bloqueo);
                    if (!mismaUnidad) continue; // no hay un stock comparable que ajustar
                } else if (faltante > 0) {
                    incidencias.push(
                        `Sin existencias registradas de "${pedido.nombre}": faltaron ${faltante} ${unidadDe(pedido)} (por conciliar)`);
                }
                if (!conInventario) continue;   // las existencias están congeladas
                if (faltante > 0 && mismaUnidad) porConciliar.push({ pedido, faltante });

                // Puede quedar negativo: significa «vendido sin existencias, por conciliar»
                const restante = redondearCantidad((Number(snap.data().stock) || 0) - pedido.cantidad);
                descuentos.push({ ref, stock: restante });
            }

            const ultimo = contador.exists ? Number(contador.data().ultimoTicket) || 0 : 0;
            const numeroTicket = Math.max(ultimo, ticketBase) + 1;
            const documento = { ...venta, numeroTicket, firma, ...(incidencias.length && { incidencias }) };

            descuentos.forEach(d => tx.update(d.ref, { stock: d.stock, updatedAt: StorageManager.marcaServidor() }));
            tx.set(ventaRef, {
                ...documento,
                createdAt: StorageManager.marcaServidor(),
                updatedAt: StorageManager.marcaServidor()
            });
            tx.set(contadorRef, { ultimoTicket: numeroTicket, updatedAt: StorageManager.marcaServidor() }, { merge: true });

            // ── Auditoría: dentro de la MISMA transacción (K-06) ──
            this._auditoria?.registrarEn(tx, 'VENTA_CREAR', this._detallesAuditoriaVenta({
                ticket: numeroTicket, total, metodoPago, infoTarjeta, items, incidencias, cliente: venta.cliente
            }), usuario);
            porConciliar.forEach(({ pedido, faltante }) => this._auditoria?.registrarEn(tx, 'PRODUCTO_STOCK_POR_CONCILIAR', {
                producto: pedido.nombre,
                faltante: `${faltante} ${unidadDe(pedido)}`,
                ticket:   `#${numeroTicket}`
            }, usuario));

            return documento;
        });
    }

    /**
     * Camino sin conexión: un lote que Firestore guarda en el dispositivo y
     * envía solo cuando vuelve la red. El lote es atómico: venta, stock y
     * auditoría se aplican juntos o ninguno.
     */
    async _guardarSinConexion(ctx) {
        const { items, total, metodoPago, infoTarjeta, cobroConfirmado, usuario, firma, consumo, venta } = ctx;

        if (!(await StorageManager.persistenciaActiva())) {
            throw errorNegocio(
                'No hay conexión y este navegador no puede guardar ventas en el dispositivo. ' +
                'Espera a que vuelva el internet para cobrar (el carrito se conserva).');
        }

        const incidencias  = [];
        const descuentos   = [];
        const porConciliar = [];
        const conInventario = llevaInventario();   // sin red no se puede preguntar: vale el último ajuste conocido
        for (const pedido of consumo) {
            const producto = pedido.id ? this._productosManager?.obtenerPorId(pedido.id) : null;
            const snapLocal = { exists: !!producto, data: () => producto };
            const { bloqueo, faltante } = this._evaluarExistencias(pedido, snapLocal, conInventario);
            const mismaUnidad = !!producto && !pedido.mezclado && !!producto.esGranel === pedido.esGranel;
            if (bloqueo) {
                if (!cobroConfirmado) throw errorNegocio(bloqueo);
                incidencias.push(bloqueo);
                if (!mismaUnidad) continue;
            } else if (faltante > 0) {
                incidencias.push(
                    `Sin existencias registradas de "${pedido.nombre}": faltaron ${faltante} ${unidadDe(pedido)} (por conciliar)`);
            }
            if (!conInventario) continue;
            if (faltante > 0 && mismaUnidad) porConciliar.push({ pedido, faltante });
            descuentos.push({ ref: StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, pedido.id), cantidad: pedido.cantidad });
        }

        const ticketProvisional = this._siguienteTicketProvisional();
        const documento = {
            ...venta,
            ticketProvisional,
            sinConexion: true,
            firma,
            ...(incidencias.length && { incidencias })
        };

        const lote = StorageManager.lote();
        // Incremento: dos cajas sin conexión que venden el mismo producto suman bien al sincronizar
        descuentos.forEach(d => lote.update(d.ref, {
            stock:     StorageManager.incremento(-d.cantidad),
            updatedAt: StorageManager.marcaServidor()
        }));
        lote.set(ctx.ventaRef, {
            ...documento,
            createdAt: StorageManager.marcaServidor(),
            updatedAt: StorageManager.marcaServidor()
        });
        this._auditoria?.registrarEn(lote, 'VENTA_CREAR', this._detallesAuditoriaVenta({
            ticket: ticketProvisional, total, metodoPago, infoTarjeta, items, incidencias, sinConexion: true, cliente: venta.cliente
        }), usuario);
        porConciliar.forEach(({ pedido, faltante }) => this._auditoria?.registrarEn(lote, 'PRODUCTO_STOCK_POR_CONCILIAR', {
            producto: pedido.nombre,
            faltante: `${faltante} ${unidadDe(pedido)}`,
            ticket:   `#${ticketProvisional}`
        }, usuario));

        // Quedó en el dispositivo; la promesa solo se resuelve cuando el servidor
        // la confirma, así que NO se espera: se vigila en segundo plano.
        // A-02: el detalle se guarda para no perder la venta si el servidor la rechaza
        this._registrarPendiente({
            id: ctx.ventaRef.id, ticket: ticketProvisional, total, guardadaEn: Date.now(),
            venta: {
                fecha: venta.fecha, metodoPago, items,
                ...(venta.cliente && { cliente: venta.cliente }),
                pago: venta.pago, cambio: venta.cambio, usuario
            }
        });
        lote.commit().catch(error => this._alFallarSincronizacion(ctx.ventaRef, firma, ticketProvisional, error));

        return documento;
    }

    // ─── VENTAS HECHAS SIN CONEXIÓN: SEGUIMIENTO ─────────────────────────

    _registrarPendiente(pendiente) {
        const uid = window.currentUser?.uid;
        if (!uid) return;
        const lista = leerLocal(CLAVE_PENDIENTES(uid), []);
        escribirLocal(CLAVE_PENDIENTES(uid), [...lista.filter(p => p.id !== pendiente.id), pendiente]);
    }

    _quitarPendientes(ids) {
        const uid = window.currentUser?.uid;
        if (!uid || ids.length === 0) return;
        const lista = leerLocal(CLAVE_PENDIENTES(uid), []);
        escribirLocal(CLAVE_PENDIENTES(uid), lista.filter(p => !ids.includes(p.id)));
    }

    // ── Ventas rechazadas al sincronizar (A-02) ──

    /** Guarda una venta que el servidor rechazó, para que no se pierda su detalle */
    _guardarRechazada(pendiente, motivo) {
        const uid = window.currentUser?.uid;
        if (!uid || !pendiente) return;
        const lista = leerLocal(CLAVE_RECHAZADAS(uid), []);
        const registro = { ...pendiente, rechazadaEn: Date.now(), motivo: String(motivo || '').slice(0, 200) };
        escribirLocal(CLAVE_RECHAZADAS(uid),
            [...lista.filter(r => r.id !== pendiente.id), registro].slice(-MAXIMO_RECHAZADAS));
    }

    /** Ventas sin conexión que el servidor no aceptó y aún no se vuelven a capturar */
    obtenerVentasRechazadas() {
        const uid = window.currentUser?.uid;
        return uid ? leerLocal(CLAVE_RECHAZADAS(uid), []) : [];
    }

    descartarVentaRechazada(id) {
        const uid = window.currentUser?.uid;
        if (!uid) return;
        escribirLocal(CLAVE_RECHAZADAS(uid), this.obtenerVentasRechazadas().filter(r => r.id !== id));
    }

    /**
     * Vuelve a poner en el carrito los productos de una venta rechazada, para
     * cobrarla de nuevo (el cliente ya pagó: se registra con «pago exacto»).
     * Si hay una venta en curso, la rechazada entra a las ventas en espera.
     * @returns {{success: boolean, destino?: 'carrito'|'espera', message?: string}}
     */
    restaurarVentaRechazada(id) {
        const registro = this.obtenerVentasRechazadas().find(r => r.id === id);
        const items = (registro?.venta?.items || []).filter(renglonValido);
        if (!registro || items.length === 0) {
            return { success: false, message: 'No se encontró el detalle de esa venta en este dispositivo' };
        }
        if (this.ventas.some(v => v.id === id)) {
            this.descartarVentaRechazada(id);
            return { success: false, message: 'Esa venta sí llegó al servidor: no hace falta capturarla de nuevo' };
        }
        let destino;
        if (this.ventaActual.length === 0 && !this.carritoBloqueado() && !this._ventaPendienteId) {
            this.ventaActual = items.map(i => ({ ...i, producto: { ...i.producto } }));
            this._persistirCarrito();
            destino = 'carrito';
        } else if (this.ventasEnEspera.length < MAXIMO_EN_ESPERA) {
            const idEspera = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
            this.ventasEnEspera.push({ id: idEspera, creadaEn: new Date().toISOString(), items });
            this._persistirEspera();
            destino = 'espera';
        } else {
            return { success: false, message: `Hay una venta en curso y ${MAXIMO_EN_ESPERA} en espera. Cobra o descarta una primero.` };
        }
        this.descartarVentaRechazada(id);
        return { success: true, destino };
    }

    /** Ventas guardadas en este dispositivo que el servidor aún no confirma */
    obtenerPendientesLocales() {
        const uid = window.currentUser?.uid;
        return uid ? leerLocal(CLAVE_PENDIENTES(uid), []) : [];
    }

    /**
     * Compara las ventas guardadas sin conexión con lo que dice el servidor.
     * Se llama en cada actualización de la escucha. Devuelve:
     *   sincronizadas → ya llegaron al servidor
     *   rechazadas    → desaparecieron sin llegar (el servidor las rechazó)
     * Una venta rechazada se avisa UNA vez y se retira del seguimiento.
     */
    conciliarPendientes(ventas, estado) {
        // Una venta dada por rechazada que al final sí llegó deja de ofrecerse
        // para recapturar: recapturarla la duplicaría
        if (estado && !estado.desdeCache) {
            const llegaron = this.obtenerVentasRechazadas().filter(r => ventas.some(v => v.id === r.id));
            llegaron.forEach(r => this.descartarVentaRechazada(r.id));
        }
        const registro = this.obtenerPendientesLocales();
        if (registro.length === 0 || !estado) return { sincronizadas: [], rechazadas: [] };

        const sincronizadas = [], rechazadas = [];
        for (const p of registro) {
            const enServidor = ventas.some(v => v.id === p.id);
            if (estado.idsPendientes?.includes(p.id)) continue; // sigue en cola
            if (enServidor && !estado.desdeCache) {
                sincronizadas.push(p);
            } else if (!enServidor && !estado.desdeCache && estado.pendientes === 0 &&
                       Date.now() - p.guardadaEn > GRACIA_SINCRONIZACION_MS) {
                rechazadas.push(p);
            }
        }
        this._quitarPendientes([...sincronizadas, ...rechazadas].map(p => p.id));
        rechazadas.forEach(p => this._guardarRechazada(p, 'No llegó al servidor'));
        return { sincronizadas, rechazadas };
    }

    /**
     * El lote guardado sin conexión fue rechazado al llegar al servidor.
     * Primero se comprueba que la venta no esté ya guardada por otro intento
     * (el mismo id): en ese caso no hay nada que lamentar.
     */
    async _alFallarSincronizacion(ventaRef, firma, ticket, error) {
        try {
            const snap = await ventaRef.get({ source: 'server' });
            if (snap.exists && snap.data().firma === firma) {
                this._quitarPendientes([ventaRef.id]);
                return;
            }
        } catch (_) { /* sin red de nuevo: se avisa igual */ }
        console.error(`[${codigoCompleto('VEN-004', error)}] Una venta sin conexión no se pudo sincronizar`, ticket, error);
        const registrada = this.obtenerPendientesLocales().find(p => p.id === ventaRef.id);
        // La conciliación ya la dio por rechazada y la avisó: no se repite
        if (!registrada && this.obtenerVentasRechazadas().some(r => r.id === ventaRef.id)) return;
        const pendiente = registrada || { id: ventaRef.id, ticket, guardadaEn: Date.now() };
        this._guardarRechazada(pendiente, error?.code || error?.message);
        this._quitarPendientes([ventaRef.id]);
        window.appInstance?.notificarVentaNoSincronizada?.({ ...pendiente, id: ventaRef.id, ticket }, error);
    }

    // ─── DEVOLUCIONES (K-03) ─────────────────────────────────────────────

    /** Id para una devolución: se genera al abrir el formulario, así reintentar no duplica */
    nuevoIdOperacion() {
        return StorageManager.getDocRef(STORAGE_KEYS.VENTAS).id;
    }

    obtenerDevolucionesDe(ventaId) {
        return this.ventas.filter(v => esDevolucion(v) && v.ventaOriginalId === ventaId);
    }

    /**
     * Qué se puede devolver de una venta: un renglón por producto con la
     * cantidad que aún queda. `maximo` es 0 cuando ya se devolvió todo.
     */
    obtenerRenglonesDevolvibles(venta) {
        if (!venta || esDevolucion(venta)) return [];
        const devueltoPorIndice = new Map();
        for (const dev of this.obtenerDevolucionesDe(venta.id)) {
            for (const item of dev.items || []) {
                const cantidad = item.esGranel ? 1 : item.cantidad;
                devueltoPorIndice.set(item.indiceOriginal, (devueltoPorIndice.get(item.indiceOriginal) || 0) + cantidad);
            }
        }
        return (venta.items || []).map((item, indice) => {
            const vendida = item.esGranel ? 1 : item.cantidad;
            return {
                indice,
                producto: item.producto,
                esGranel: !!item.esGranel,
                gramos:   item.gramos,
                vendida,
                devuelta: devueltoPorIndice.get(indice) || 0,
                maximo:   Math.max(0, vendida - (devueltoPorIndice.get(indice) || 0)),
                subtotal: item.subtotal
            };
        });
    }

    puedeDevolverse(venta) {
        return this.obtenerRenglonesDevolvibles(venta).some(r => r.maximo > 0);
    }

    /**
     * Registra una devolución ligada a una venta. No modifica la venta original.
     * Repone el stock, resta de reportes y de caja, y deja la auditoría en la
     * misma transacción. Requiere conexión.
     *
     * @param {string} ventaId
     * @param {Array<{indice:number, cantidad:number}>} lineas  (granel: cantidad 1 = el renglón completo)
     * @param {{idOperacion?: string, motivo?: string}} [opciones]
     */
    async devolverVenta(ventaId, lineas, { idOperacion = null, motivo = '' } = {}) {
        const usuariosManager = window.appInstance?.usuariosManager;
        if (usuariosManager && !usuariosManager.tienePermiso('ventas_devolver')) {
            return { success: false, message: 'Tu perfil no tiene permiso para registrar devoluciones' };
        }
        if (!StorageManager.hayRed()) {
            return { success: false, message: 'Las devoluciones requieren conexión a internet. Inténtalo cuando vuelva la red.' };
        }
        if (this._devolviendo) {
            return { success: false, enProceso: true, message: 'Ya se está registrando una devolución' };
        }
        const pedidas = (Array.isArray(lineas) ? lineas : [])
            .map(l => ({ indice: Number(l.indice), cantidad: leerNumero(l.cantidad) }))
            .filter(l => Number.isInteger(l.indice) && l.cantidad > 0);
        if (pedidas.length === 0) {
            return { success: false, message: 'Selecciona al menos un producto a devolver' };
        }

        const usuarioActual = usuariosManager?.obtenerUsuarioActual?.();
        const usuario = usuarioActual
            ? { id: usuarioActual.id, nombre: usuarioActual.nombre, rol: usuarioActual.rol }
            : { id: 'system', nombre: 'Sistema', rol: 'sistema' };

        this._devolviendo = true;
        try {
            const devolucionRef = StorageManager.getDocRef(STORAGE_KEYS.VENTAS, idOperacion || undefined);
            const originalRef   = StorageManager.getDocRef(STORAGE_KEYS.VENTAS, ventaId);
            const controlRef    = StorageManager.getDocRef(COLECCION_DEVOLUCIONES, ventaId);
            const contadorRef   = StorageManager.getDocRef('contadores', 'ventas');
            const ticketBase    = this._ultimoTicketConocido();
            const motivoLimpio  = String(motivo ?? '').trim().slice(0, 200);

            const guardada = await StorageManager.runTransaction(async tx => {
                // Reintento de la misma operación: ya se guardó
                const previa = await tx.get(devolucionRef);
                if (previa.exists) return { ...previa.data(), repetida: true };

                const originalSnap = await tx.get(originalRef);
                if (!originalSnap.exists) throw errorNegocio('La venta ya no existe');
                const original = originalSnap.data();
                if (esDevolucion(original)) throw errorNegocio('No se puede devolver una devolución');

                const controlSnap = await tx.get(controlRef);
                const control  = controlSnap.exists ? controlSnap.data() : {};
                const devuelto = { ...(control.devuelto || {}) };

                // ── Validar cada renglón contra lo que aún se puede devolver ──
                const renglones = [];
                for (const { indice, cantidad } of pedidas) {
                    const item = original.items?.[indice];
                    if (!item) throw errorNegocio('La venta cambió; vuelve a abrirla e inténtalo de nuevo.');
                    const vendida = item.esGranel ? 1 : item.cantidad;
                    const cantidadDevuelta = item.esGranel ? 1 : cantidad;
                    if (!item.esGranel && !Number.isInteger(cantidadDevuelta)) {
                        throw errorNegocio(`La cantidad a devolver de "${item.producto.nombre}" debe ser un número entero`);
                    }
                    const yaDevuelta = Number(devuelto[indice]) || 0;
                    if (cantidadDevuelta + yaDevuelta > vendida) {
                        const quedan = vendida - yaDevuelta;
                        throw errorNegocio(quedan <= 0
                            ? `"${item.producto.nombre}" ya fue devuelto por completo`
                            : `De "${item.producto.nombre}" solo se pueden devolver ${quedan} más`);
                    }
                    renglones.push({ indice, item, cantidad: cantidadDevuelta, yaDevuelta });
                }

                // ── Reponer stock: un producto = un documento ──
                const reposicion = new Map();
                for (const { item, cantidad } of renglones) {
                    const id = item.producto.id
                        || this._productosManager?.obtenerPorClave(item.producto.clave)?.id
                        || null;
                    if (!id) continue;
                    const previo = reposicion.get(id) || { id, nombre: item.producto.nombre, esGranel: !!item.esGranel, cantidad: 0 };
                    previo.cantidad = redondearCantidad(previo.cantidad + (item.esGranel ? item.gramos / 1000 : cantidad));
                    reposicion.set(id, previo);
                }
                const conInventario = await StorageManager.llevaInventarioEn(tx);
                if (!conInventario) reposicion.clear();   // las existencias están congeladas
                const lecturas = [];
                for (const pedido of reposicion.values()) {
                    const ref = StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, pedido.id);
                    lecturas.push({ pedido, ref, snap: await tx.get(ref) });
                }
                const contador = await tx.get(contadorRef);

                const incidencias = [];
                const reposiciones = [];
                for (const { pedido, ref, snap } of lecturas) {
                    if (!snap.exists) { incidencias.push(`"${pedido.nombre}" ya no existe: no se repuso su stock`); continue; }
                    if (!!snap.data().esGranel !== pedido.esGranel) {
                        incidencias.push(`"${pedido.nombre}" cambió de tipo: no se repuso su stock`);
                        continue;
                    }
                    reposiciones.push({ ref, pedido, stock: redondearCantidad((Number(snap.data().stock) || 0) + pedido.cantidad) });
                }

                // ── Documento de la devolución (importes positivos, total NEGATIVO) ──
                const items = renglones.map(({ indice, item, cantidad }) => item.esGranel
                    ? {
                        producto: { ...item.producto }, cantidad: 1, gramos: item.gramos,
                        subtotal: item.subtotal, esGranel: true, indiceOriginal: indice,
                        ...(item.costoGranel != null && { costoGranel: item.costoGranel })
                    }
                    : {
                        producto: { ...item.producto }, cantidad,
                        subtotal: redondearMoneda(item.producto.precioVenta * cantidad),
                        esGranel: false, indiceOriginal: indice
                    });
                const importe = redondearMoneda(items.reduce((suma, i) => suma + i.subtotal, 0));

                const ultimo = contador.exists ? Number(contador.data().ultimoTicket) || 0 : 0;
                const numeroTicket = Math.max(ultimo, ticketBase) + 1;
                const ticketOriginal = Number.isInteger(original.numeroTicket)
                    ? original.numeroTicket
                    : (original.ticketProvisional || this.obtenerNumeroTicket({ ...original, id: ventaId }));

                const documento = {
                    tipo:            'devolucion',
                    ventaOriginalId: ventaId,
                    ticketOriginal,
                    items,
                    total:           -importe,
                    fecha:           new Date().toISOString(),
                    dia:             Reloj.dia(),
                    usuario,
                    metodoPago:      original.metodoPago,
                    // Fiado: no hubo dinero de por medio; la devolución baja el saldo del cliente
                    pago:            original.metodoPago === 'fiado' ? 0 : -importe,
                    cambio:          0,
                    ...(original.cliente && { cliente: original.cliente }),
                    numeroTicket,
                    ...(motivoLimpio && { motivo: motivoLimpio }),
                    ...(incidencias.length && { incidencias })
                };

                // ── A partir de aquí solo escrituras ──
                reposiciones.forEach(r => tx.update(r.ref, { stock: r.stock, updatedAt: StorageManager.marcaServidor() }));
                tx.set(devolucionRef, { ...documento, createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor() });
                tx.set(contadorRef, { ultimoTicket: numeroTicket, updatedAt: StorageManager.marcaServidor() }, { merge: true });
                const nuevoDevuelto = { ...devuelto };
                renglones.forEach(r => { nuevoDevuelto[r.indice] = r.yaDevuelta + r.cantidad; });
                tx.set(controlRef, {
                    ventaOriginalId: ventaId,
                    devuelto:        nuevoDevuelto,
                    totalDevuelto:   redondearMoneda((Number(control.totalDevuelto) || 0) + importe),
                    ultimaDevolucionId: devolucionRef.id,   // las reglas ligan el control con ESTA devolución
                    updatedAt:       StorageManager.marcaServidor()
                });

                // ── Auditoría: dentro de la MISMA transacción (K-06) ──
                this._auditoria?.registrarEn(tx, 'VENTA_DEVOLUCION', {
                    ticket:         `#${numeroTicket}`,
                    ticketOriginal: `#${ticketOriginal}`,
                    importe:        `$${importe.toFixed(2)}`,
                    metodoPago:     original.metodoPago === 'tarjeta' ? 'Tarjeta (reembolso aparte)'
                                  : original.metodoPago === 'fiado'   ? `Fiado (baja el saldo de ${original.cliente?.nombre || 'el cliente'})` : 'Efectivo',
                    items:          items.map(i => i.esGranel ? `${i.producto.nombre} ${i.gramos}g` : `${i.producto.nombre} ×${i.cantidad}`).join(', '),
                    ...(conInventario && { stockRepuesto: reposiciones.map(r => `${r.pedido.nombre} +${r.pedido.cantidad}`).join(', ') || 'Ninguno' }),
                    ...(motivoLimpio && { motivo: motivoLimpio }),
                    ...(incidencias.length && { incidencias: incidencias.join('; ') })
                }, usuario);

                return documento;
            });

            return {
                success: true,
                devolucion: { ...guardada, id: devolucionRef.id },
                ticket: String(guardada.numeroTicket),
                reembolsoTarjeta: guardada.metodoPago === 'tarjeta'
            };
        } catch (error) {
            if (error.esNegocio) return { success: false, message: error.message };
            return {
                success: false,
                message: mensajeDeError('VEN-003', esErrorDeRed(error)
                    ? 'Se perdió la conexión. Revisa en Reportes si la devolución quedó registrada antes de repetirla.'
                    : 'No se pudo registrar la devolución. Verifica tu conexión e intenta de nuevo.', error)
            };
        } finally {
            this._devolviendo = false;
        }
    }

    // ─── TICKET ──────────────────────────────────────────────────────────

    generarTicket(venta, numeroTicket = this.obtenerNumeroTicket(venta)) {
        const fecha         = new Date(venta.fecha);
        const usuarioNombre = venta.usuario?.nombre || 'Sistema';
        const metodoPago    = venta.metodoPago === 'tarjeta'
            ? `Tarjeta (${venta.infoTarjeta?.terminalNombre || 'terminal'})`
            : venta.metodoPago === 'fiado'
                ? `Fiado${venta.cliente?.nombre ? ` — ${venta.cliente.nombre}` : ''}`
                : 'Efectivo';
        const esDev         = esDevolucion(venta);

        const lineasProductos = venta.items.map(item => {
            if (item.esGranel) {
                return `${item.producto.nombre} [GRANEL]
  ${item.gramos}g x $${item.producto.precioVenta.toFixed(2)}/kg = $${item.subtotal.toFixed(2)}`;
            }
            return `${item.producto.nombre}
  Cantidad: ${item.cantidad} x $${item.producto.precioVenta.toFixed(2)} = $${item.subtotal.toFixed(2)}`;
        }).join('\n');

        if (esDev) {
            return `===== TICKET DE DEVOLUCIÓN =====
Fecha: ${fecha.toLocaleDateString()} ${fecha.toLocaleTimeString()}
Ticket #${numeroTicket}
Venta original: #${venta.ticketOriginal ?? '?'}
Atendido por: ${usuarioNombre}
Método de pago original: ${metodoPago}
${venta.motivo ? `Motivo: ${venta.motivo}\n` : ''}
PRODUCTOS DEVUELTOS:
${lineasProductos}

================================
TOTAL A DEVOLVER: $${Math.abs(venta.total).toFixed(2)}
${venta.metodoPago === 'tarjeta' ? 'El reembolso a tarjeta se realiza desde Mercado Pago.\n' : ''}${venta.metodoPago === 'fiado' ? 'No se entrega dinero: baja lo que el cliente debe.\n' : ''}================================
`;
        }

        return `======= TICKET DE VENTA =======
Fecha: ${fecha.toLocaleDateString()} ${fecha.toLocaleTimeString()}
Ticket #${numeroTicket}${venta.ticketProvisional ? ' (provisional, venta sin conexión)' : ''}
Atendido por: ${usuarioNombre}
Método de pago: ${metodoPago}

PRODUCTOS:
${lineasProductos}

================================
TOTAL: $${venta.total.toFixed(2)}
${venta.metodoPago === 'fiado'
    ? `A CRÉDITO: se anota a ${venta.cliente?.nombre || 'el cliente'}`
    : `PAGO: $${(venta.pago ?? venta.total).toFixed(2)}\nCAMBIO: $${(venta.cambio ?? 0).toFixed(2)}`}
================================

¡Gracias por su compra!
`;
    }

    descargarTicket(venta, numeroTicket = this.obtenerNumeroTicket(venta)) {
        const contenido     = this.generarTicket(venta, numeroTicket);
        const fecha         = new Date(venta.fecha);
        const nombreArchivo = `TICKET_${numeroTicket}_${fecha.getDate()}-${fecha.getMonth()+1}-${fecha.getFullYear()}_${fecha.getHours()}-${fecha.getMinutes()}.txt`;

        descargarArchivoTexto(contenido, nombreArchivo);

        this._auditoria?.registrar('VENTA_TICKET_DESCARGADO', {
            ticket: `#${numeroTicket}`,
            total:  `$${Math.abs(venta.total).toFixed(2)}`
        });
    }
}
