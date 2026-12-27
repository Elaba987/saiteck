// mercadopago.js - Integración con Mercado Pago Point (Orders API v1)
// Documentación: https://www.mercadopago.com.mx/developers/es/docs/mp-point
//
// Cada negocio cobra con SU cuenta de Mercado Pago, conectada por OAuth
// (ver mpConexion.js). Las Cloud Functions guardan el token; el navegador nunca lo ve.
//
// Flujo:
//  1. GET  /terminals/v1/list         → obtener terminals disponibles
//  2. POST /v1/orders                 → crear order y enviarla a la terminal
//  3. mpOrdenes/{orderId}             → estado en tiempo real (lo actualiza el
//                                       Webhook de MP); GET /v1/orders/:id como respaldo
//  4. POST /v1/orders/:id/cancel      → cancelar order (created o at_terminal)
//
// Estados posibles de la order:
//   created         → Order creada, esperando que la terminal la reciba
//   at_terminal     → Terminal la recibió, esperando pago del cliente
//   processed       → Pago exitoso
//   canceled        → Cancelada (por API o desde la terminal)
//   expired         → Expiró sin ser procesada
//   failed          → Error en el pago
//   refunded        → Pago reembolsado
//   action_required → La terminal pide una acción (estado intermedio)

import { StorageManager } from './storage.js';
import { mensajeDeError } from './errores.js';
import { MENSAJE_SIN_COMPLEMENTO } from './planes.js';

// Cloud Functions (proyecto: saiteck-pos-db907)
const URL_FUNCIONES = 'https://us-central1-saiteck-pos-db907.cloudfunctions.net';

/** Estados en los que la order ya no puede cobrar */
export const ESTADOS_FINALES_MP = ['processed', 'canceled', 'expired', 'failed', 'refunded'];

// Una order expira a los 15 min (expiration_time); un poco menos para no repetir una vencida
const VIGENCIA_ORDER_MS = 14 * 60 * 1000;

// Consulta de respaldo: rápida si el tiempo real falla, lenta si funciona
const RESPALDO_SIN_TIEMPO_REAL_MS = 4000;
const RESPALDO_CON_TIEMPO_REAL_MS = 30000;   // el webhook ya avisa; esto es solo respaldo (cada consulta es una invocación de Functions)

export class MercadoPagoManager {
    constructor() {
        this._urlFunciones = URL_FUNCIONES;
        this._proxyUrl = `${URL_FUNCIONES}/mpPoint`;

        this._orderActual    = null;   // { id, terminalId, monto, status, externalRef }
        this._pollingTimer   = null;
        this._generacionPolling = 0;  // invalida respuestas de consultas anteriores
        this._onEstadoCambia = null;
        this._detenerEscuchaOrder = null;
        this._intentoSinRespuesta = null;   // A-13: { huella, clave, externalRef, en }
    }

    // ─── CONFIGURACIÓN ────────────────────────────────────────────────────────

    setProxyUrl(url)       { this._proxyUrl = url; }
    setOnEstadoCambia(fn)  { this._onEstadoCambia = fn; }

    // ─── INTENTO DE COBRO SIN RESPUESTA (C-07 / A-13) ─────────────────────────
    // La llave de idempotencia debe sobrevivir a una recarga: si la respuesta de
    // Mercado Pago se perdió y el cajero recarga y vuelve a cobrar el mismo
    // carrito, se repite la MISMA solicitud y MP devuelve la order ya creada en
    // lugar de enviar otra a la terminal.
    _claveIntento() {
        const uid = (typeof window !== 'undefined' && window.currentUser?.uid) || null;
        return uid ? `saiteck.mpIntento.${uid}` : null;
    }

    _leerIntento() {
        const clave = this._claveIntento();
        if (clave) {
            try {
                const txt = localStorage.getItem(clave);
                if (txt !== null) { this._intentoSinRespuesta = JSON.parse(txt); }
            } catch (_) { /* almacenamiento ilegible: se usa la memoria */ }
        }
        return this._intentoSinRespuesta;
    }

    _guardarIntento(intento) {
        this._intentoSinRespuesta = intento;
        const clave = this._claveIntento();
        if (!clave) return;
        try {
            if (intento) localStorage.setItem(clave, JSON.stringify(intento));
            else localStorage.removeItem(clave);
        } catch (_) { /* almacenamiento lleno o bloqueado: queda en memoria */ }
    }

    // ─── CONEXIÓN DE LA CUENTA (OAuth) ────────────────────────────────────────

    /**
     * Pide al servidor la URL de autorización de Mercado Pago (OAuth + PKCE).
     * Requiere un administrador con NIP verificado.
     * @returns {Promise<string>} URL a la que hay que llevar al usuario
     */
    async obtenerUrlConexion() {
        const resp = await this._llamarFuncion('mpOAuthIniciar', {});
        if (!resp?.url || !/^https:\/\/auth\.mercadopago\.com\//.test(resp.url)) {
            throw new Error('El servidor no devolvió una URL de Mercado Pago válida');
        }
        return resp.url;
    }

    /** Borra en el servidor los tokens de la cuenta conectada */
    async desconectarCuenta() {
        try {
            await this._llamarFuncion('mpOAuthDesconectar', {});
            return { success: true };
        } catch (err) {
            return { success: false, mensaje: this._mensajeAmigable(err, 'MP-006') };
        }
    }

    // ─── TERMINALES ───────────────────────────────────────────────────────────

    /**
     * Lista las terminals disponibles vinculadas a la cuenta MP.
     * @returns {Array} Lista de objetos terminal { id, pos_id, store_id, operating_mode }
     */
    async obtenerTerminalesMP() {
        const resp = await this._mp('GET', '/terminals/v1/list?limit=50&offset=0');
        return resp?.data?.terminals || [];
    }

    /**
     * Activa el modo PDV en una terminal.
     * @param {string} terminalId - ID de la terminal (ej: NEWLAND_N950__N950NCB801293324)
     */
    async activarModoPDV(terminalId) {
        try {
            const resp = await this._mp('PATCH', '/terminals/v1/setup', {
                terminals: [{ id: terminalId, operating_mode: 'PDV' }]
            });
            const terminal = resp?.terminals?.[0];
            return {
                success: terminal?.operating_mode === 'PDV',
                data: resp
            };
        } catch (err) {
            return { success: false, error: this._mensajeAmigable(err, 'MP-007') };
        }
    }

    // ─── ORDERS ───────────────────────────────────────────────────────────────

    /**
     * Crea una order de pago y la envía a la terminal especificada.
     *
     * @param {string} terminalId   - ID de la terminal (campo id del listado)
     * @param {number} monto        - Monto en pesos MXN (ej: 150.50)
     * @param {string} descripcion  - Descripción del pago (máx 60 chars)
     * @param {{referencia?: string|null}} [opciones]  venta que se cobra
     *   (ventas.referenciaCobro). Si la respuesta de Mercado Pago se pierde,
     *   reintentar la MISMA venta repite la misma solicitud (misma llave de
     *   idempotencia): Mercado Pago devuelve el cobro que ya creó en lugar de
     *   enviar otro a la terminal (auditoría A-13).
     * @returns {Object} { success, orderId, paymentId, estado, mensaje }
     */
    async crearOrder(terminalId, monto, descripcion = 'Venta', { referencia = null } = {}) {
        if (!terminalId) return { success: false, mensaje: 'Terminal ID requerido' };
        if (!monto || monto <= 0) return { success: false, mensaje: 'Monto inválido' };

        const montoStr = monto.toFixed(2);
        const huella   = JSON.stringify([referencia, terminalId, montoStr, this._limpiarDescripcion(descripcion)]);
        const previo   = this._leerIntento();
        // Pasada la vigencia de la order ya no hay nada que recuperar: se crea otra
        const repetir  = referencia && previo?.huella === huella && Date.now() - previo.en < VIGENCIA_ORDER_MS;
        const intento  = repetir ? previo : {
            huella,
            clave:       `SAIKITECK_ORD_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            externalRef: `SAIKITECK_${Date.now()}`,
            en:          Date.now()
        };
        const { externalRef, clave: idempotencyKey } = intento;
        this._guardarIntento(intento);

        const body = {
            type:               'point',
            external_reference: externalRef,
            expiration_time:    'PT15M',   // 15 minutos
            transactions: {
                payments: [{ amount: montoStr }]
            },
            config: {
                point: {
                    terminal_id:      terminalId,
                    print_on_terminal: 'no_ticket'
                }
                // Sin payment_method a propósito: así la terminal acepta crédito
                // y débito, y el cliente elige.
            },
            description: this._limpiarDescripcion(descripcion)
        };

        try {
            const resp = await this._mp('POST', '/v1/orders', body, idempotencyKey);
            this._guardarIntento(null);

            if (resp?.id) {
                const paymentId = resp?.transactions?.payments?.[0]?.id || null;

                this._orderActual = {
                    id:          resp.id,
                    paymentId,
                    terminalId,
                    monto,
                    externalRef,
                    status:      resp.status || 'created',
                    createdAt:   new Date().toISOString()
                };

                return {
                    success:   true,
                    orderId:   resp.id,
                    paymentId,
                    estado:    resp.status || 'created',
                    mensaje:   '✅ Cobro enviado a la terminal'
                };
            }

            return { success: false, mensaje: mensajeDeError('MP-999',
                this._parsearError(resp) || 'Mercado Pago no confirmó el cobro. Revisa la terminal e intenta de nuevo.', resp) };

        } catch (err) {
            // Un rechazo claro (4xx) significa que no se creó nada. Sin respuesta, con
            // error del servidor o con la misma solicitud aún en proceso (409) no se
            // sabe: se conserva el intento para repetirlo igual.
            const enProceso = err?.status === 409 && this._codigoError(err.data) !== 'already_queued_order_for_terminal';
            if (err?.status >= 400 && err.status < 500 && !enProceso) this._guardarIntento(null);
            return { success: false, mensaje: this._mensajeAmigable(err, 'MP-008') };
        }
    }

    /** Texto corto y sin caracteres especiales para la pantalla de la terminal */
    _limpiarDescripcion(texto) {
        const limpio = String(texto || '')
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^A-Za-z0-9 .,_-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .substring(0, 60)
            .trim();
        return limpio || 'Venta';
    }

    /**
     * Obtiene el estado actual de una order.
     * @param {string} orderId - ID de la order
     */
    async obtenerEstadoOrder(orderId) {
        if (!orderId) return null;
        try {
            return await this._mp('GET', `/v1/orders/${orderId}`);
        } catch (err) {
            console.error('[MP] Error al consultar order:', err);
            return null;
        }
    }

    /**
     * Cancela una order en "created" o en "at_terminal". En at_terminal Mercado
     * Pago solo ACEPTA la solicitud (202): se confirma cuando la order pasa a
     * "canceled", y requiere que la terminal tenga el software actualizado.
     *
     * Solo responde success:true si el cobro ya NO puede realizarse. Si la
     * cancelación falla se consulta el estado real y la order se CONSERVA:
     *   { success:false, pagada:true }      → la terminal ya cobró
     *   { success:false, ordenActiva:true } → todavía puede cobrar
     *   { ..., pendiente:true }             → cancelación solicitada, sin confirmar
     *
     * @param {string} orderId - ID de la order a cancelar
     */
    async cancelarOrder(orderId) {
        if (!orderId) return { success: false, mensaje: 'No hay un cobro que cancelar' };

        const idempotencyKey = `SAIKITECK_CANCEL_${orderId}_${Date.now()}`;
        let resp  = null;
        let error = null;

        try {
            resp = await this._mp('POST', `/v1/orders/${orderId}/cancel`, null, idempotencyKey,
                                  { permitirEnTerminal: true });
        } catch (err) {
            error = err;
        }

        const descartar = () => {
            if (!this._orderActual || this._orderActual.id === orderId) this.limpiarOrderActual();
        };

        if (resp?.status === 'canceled' || resp?.success || resp?.noContent) {
            descartar();
            return { success: true, mensaje: 'Cobro cancelado' };
        }

        const real = await this.obtenerEstadoOrder(orderId);

        if (['canceled', 'expired', 'failed', 'refunded'].includes(real?.status)) {
            descartar();
            return { success: true, estado: real.status, mensaje: 'El cobro ya no está activo' };
        }

        if (real?.status === 'processed') {
            this._registrarEstadoDelServidor(orderId, 'processed');
            return {
                success: false,
                pagada:  true,
                mensaje: 'El pago YA fue aprobado en la terminal. Confírmalo para registrar la venta.'
            };
        }

        // Mercado Pago aceptó la solicitud; la terminal todavía no la confirma
        if (resp && !error && real?.status === 'at_terminal') {
            return {
                success:     false,
                ordenActiva: true,
                pendiente:   true,
                mensaje:     'Se pidió la cancelación a la terminal. Espera a que aparezca como cancelado antes de cobrar de otra forma.'
            };
        }

        const motivo = real?.status === 'at_terminal'
            ? 'El cobro ya está en la terminal y no se pudo cancelar desde aquí. Cancélalo en el dispositivo (y actualiza su software).'
            : error ? this._mensajeAmigable(error, 'MP-009') : (this._parsearError(resp) || 'No se pudo cancelar');

        return {
            success:     false,
            ordenActiva: true,
            mensaje:     `${motivo}\nEl cobro todavía puede realizarse: no cobres de otra forma hasta que aparezca como cancelado.`
        };
    }

    /**
     * Pregunta al servidor si la order está pagada, justo antes de registrar la
     * venta. Una order simulada solo se acepta si `permitirSimulado` es true
     * (entorno local).
     */
    async verificarPagoAprobado(orderId, { permitirSimulado = false } = {}) {
        const order = this._orderActual;
        if (permitirSimulado && order?.id === orderId && order.simulado) {
            return { aprobado: order.status === 'processed', estado: order.status, simulado: true };
        }

        const resp = await this.obtenerEstadoOrder(orderId);
        if (!resp?.status) {
            return {
                aprobado: false, estado: null,
                mensaje:  'No se pudo verificar el pago con Mercado Pago. Revisa tu conexión e intenta de nuevo.'
            };
        }
        const aprobado = resp.status === 'processed';
        return {
            aprobado,
            estado:  resp.status,
            mensaje: aprobado ? '' : `Mercado Pago reporta el cobro como "${resp.status}", no como pagado.`
        };
    }

    /** Solo para el simulador de pruebas locales: nunca cobra nada */
    marcarSimulado(estado) {
        this.detenerPolling();
        if (this._orderActual) {
            this._orderActual.status   = estado;
            this._orderActual.simulado = true;
        }
    }

    _registrarEstadoDelServidor(orderId, estado) {
        if (this._orderActual?.id !== orderId) return;
        this._orderActual.status = estado;
        if (estado === 'processed') this._orderActual.verificadoPorServidor = true;
    }

    // ─── SEGUIMIENTO DEL ESTADO ───────────────────────────────────────────────

    /**
     * Sigue el estado de la order:
     *  · En tiempo real: mpOrdenes/{orderId}, que el servidor actualiza al
     *    recibir el Webhook de Mercado Pago (llega aunque se cierre el navegador).
     *  · Respaldo: consulta GET /v1/orders/:id cada 30 s (cada 4 s si el tiempo
     *    real no está disponible).
     * El nombre se conserva por compatibilidad con app.js.
     *
     * @param {string} orderId
     * @param {number} intervaloMs - Intervalo del respaldo sin tiempo real
     */
    iniciarPolling(orderId, intervaloMs = RESPALDO_SIN_TIEMPO_REAL_MS) {
        this.detenerPolling();
        const generacion = this._generacionPolling;
        let consultando  = false;

        const programar = (ms) => {
            if (this._pollingTimer) clearInterval(this._pollingTimer);
            this._pollingTimer = setInterval(consultar, ms);
        };

        const consultar = async () => {
            if (consultando) return; // no acumular consultas con red lenta
            consultando = true;
            try {
                const resp = await this.obtenerEstadoOrder(orderId);
                // Una respuesta tardía de un cobro cerrado no debe tocar el actual
                if (!resp || generacion !== this._generacionPolling) return;
                this._procesarEstado(orderId, resp.status, resp, generacion, 'consulta');
            } finally {
                consultando = false;
            }
        };

        programar(intervaloMs);

        // Tiempo real: con él, el respaldo se vuelve lento
        this._detenerEscuchaOrder = StorageManager.escucharDocumentoRaiz('mpOrdenes', orderId,
            (datos) => {
                if (generacion !== this._generacionPolling || !datos?.status) return;
                programar(Math.max(intervaloMs, RESPALDO_CON_TIEMPO_REAL_MS));
                this._procesarEstado(orderId, datos.status, this._orderDesdeRegistro(datos), generacion, 'tiempo real (webhook)');
            },
            (error) => {
                if (generacion !== this._generacionPolling) return;
                programar(intervaloMs);
            });
    }

    /** Aplica un estado nuevo (venga del Webhook o de la consulta) */
    _procesarEstado(orderId, estadoNuevo, order, generacion, fuente = '') {
        if (!estadoNuevo || generacion !== this._generacionPolling) return;
        const estadoAnterior = this._orderActual?.status;

        this._registrarEstadoDelServidor(orderId, estadoNuevo);
        if (estadoNuevo !== estadoAnterior && this._onEstadoCambia) {
            this._onEstadoCambia(estadoNuevo, order);
        }

        if (ESTADOS_FINALES_MP.includes(estadoNuevo) && generacion === this._generacionPolling) {
            this.detenerPolling();
        }
    }

    /** mpOrdenes guarda un resumen: se le da la forma de la respuesta de la API */
    _orderDesdeRegistro(datos) {
        return {
            id:     datos.id,
            status: datos.status,
            status_detail: datos.statusDetail || null,
            transactions: { payments: [{
                id: datos.paymentId || null,
                status: datos.paymentStatus || null,
                status_detail: datos.statusDetail || null
            }] }
        };
    }

    detenerPolling() {
        this._generacionPolling++;
        if (this._pollingTimer) {
            clearInterval(this._pollingTimer);
            this._pollingTimer = null;
        }
        if (this._detenerEscuchaOrder) {
            this._detenerEscuchaOrder();
            this._detenerEscuchaOrder = null;
        }
    }

    obtenerOrderActual()    { return this._orderActual; }

    /**
     * Vuelve a tomar una order que quedó en curso antes de recargar la página
     * (auditoría A-01). `status` es el que Mercado Pago acaba de reportar.
     */
    restaurarOrderActual({ id, terminalId = null, monto = 0, status = 'created' }) {
        if (!id) return;
        this.detenerPolling();
        this._orderActual = {
            id, paymentId: null, terminalId, monto, externalRef: null, status,
            createdAt: new Date().toISOString(), recuperada: true,
            ...(status === 'processed' && { verificadoPorServidor: true })
        };
    }

    limpiarOrderActual() {
        this._orderActual = null;
        this.detenerPolling();
    }

    // ─── DESCRIPCIÓN DE ESTADOS ───────────────────────────────────────────────

    /**
     * Retorna texto, ícono y color para cada estado de la order.
     * @param {string} estado
     */
    describirEstado(estado) {
        const estados = {
            'created':         { texto: 'Enviando a terminal...',       icono: '📡', color: 'var(--ink-soft)' },
            'at_terminal':     { texto: 'Esperando pago en terminal',   icono: '💳', color: 'var(--color-advertencia-ink)' },
            'processed':       { texto: 'Pago exitoso',                 icono: '✅', color: 'var(--color-exito-ink)' },
            'canceled':        { texto: 'Pago cancelado',               icono: '❌', color: 'var(--color-peligro-ink)' },
            'expired':         { texto: 'Cobro expirado',               icono: '⏱️', color: 'var(--color-peligro-ink)' },
            'failed':          { texto: 'Error en el pago',             icono: '⚠️', color: 'var(--color-peligro-ink)' },
            'refunded':        { texto: 'Pago reembolsado',             icono: '↩️', color: 'var(--color-peligro-ink)' },
            'action_required': { texto: 'Se requiere acción en terminal',icono:'👆', color: 'var(--color-advertencia-ink)' }
        };
        return estados[estado] || { texto: estado || 'Desconocido', icono: '❓', color: 'var(--ink-soft)' };
    }

    // ─── PROXY INTERNO ────────────────────────────────────────────────────────

    /**
     * Envía una petición a la Cloud Function proxy.
     * El Firebase ID Token se verifica en el servidor antes de llamar a MP.
     */
    async _mp(method, path, body = null, idempotencyKey = null, extra = {}) {
        const iKey = idempotencyKey || `SAIKITECK_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        return this._post(this._proxyUrl, { method, path, body, idempotencyKey: iKey, ...extra }, iKey);
    }

    /** Llama a otra Cloud Function de Mercado Pago (mpOAuthIniciar, mpOAuthDesconectar) */
    _llamarFuncion(nombre, datos) {
        return this._post(`${this._urlFunciones}/${nombre}`, datos);
    }

    async _post(url, datos, idempotencyKey = null) {
        const currentUser = window.auth?.currentUser;
        if (!currentUser) throw new Error('Usuario no autenticado en Firebase');

        // Token fresco: los permisos del perfil (claims) cambian al verificar el NIP
        const idToken = await currentUser.getIdToken();
        const headers = {
            'Content-Type':  'application/json',
            'Authorization': `Bearer ${idToken}`
        };
        if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;

        const resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(datos) });

        if (resp.status === 204) return { success: true, noContent: true };

        const data = await resp.json().catch(() => ({}));

        if (!resp.ok) {
            const err  = new Error(this._parsearError(data) || `HTTP ${resp.status}`);
            err.status = resp.status;
            err.data   = data;
            err.codigo = data?.codigo || null;
            throw err;
        }

        return data;
    }

    // ─── MENSAJES DE ERROR ────────────────────────────────────────────────────

    /**
     * Mensaje para el usuario con su código de soporte (errores.js).
     * @param {string} operacion  código de la operación (MP-005…MP-010) que se
     *   usa cuando el error no tiene un código más preciso (cuenta, estado HTTP).
     */
    _mensajeAmigable(err, operacion = 'MP-999') {
        const [codigo, texto] = this._clasificarError(err, operacion);
        return mensajeDeError(codigo, texto, err);
    }

    _clasificarError(err, operacion) {
        const status = err?.status;
        const msg    = err?.message || '';

        if (err?.codigo === 'cuenta-no-conectada') {
            return ['MP-001', 'Tu cuenta de Mercado Pago no está conectada. Un administrador debe conectarla en Configuración → Terminales.'];
        }
        if (err?.codigo === 'sin-complemento') {
            return ['MP-014', MENSAJE_SIN_COMPLEMENTO];
        }
        if (err?.codigo === 'sin-permiso') {
            return ['MP-002', 'Solo un administrador con NIP verificado puede hacer esto. Cambia al perfil de administrador e intenta de nuevo.'];
        }
        if (err?.codigo === 'sin-configurar') {
            return ['MP-003', 'La conexión con Mercado Pago aún no está disponible. Comunícate con soporte.'];
        }
        if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
            return ['MP-004', 'Sin conexión a internet o el servidor de cobros no responde. Intenta de nuevo.'];
        }

        switch (status) {
            case 400: return ['MP-400', this._parsearError(err.data) || 'Mercado Pago rechazó la solicitud. Revisa los datos e intenta de nuevo.'];
            case 401: return ['No autorizado', 'Token de Firebase inválido'].includes(err.data?.error)
                ? ['MP-402', 'Tu sesión expiró. Vuelve a iniciar sesión.']
                : ['MP-401', 'Mercado Pago rechazó la autorización. Vuelve a conectar tu cuenta en Configuración → Terminales.'];
            case 403: return ['MP-403', this._parsearError(err.data) || 'Tu cuenta de Mercado Pago no tiene permiso para usar Point. Verifica tu cuenta.'];
            case 404: return ['MP-404', 'No se encontró la terminal o el cobro en Mercado Pago. Verifica el ID de la terminal.'];
            case 409: return this._codigoError(err.data) === 'already_queued_order_for_terminal'
                ? ['MP-409', 'La terminal ya tiene un cobro pendiente. Cancélalo en el dispositivo (o espera a que expire) e intenta de nuevo.']
                : ['MP-410', 'Mercado Pago no pudo procesar la solicitud por un conflicto. Intenta de nuevo.'];
            case 422: return ['MP-422', 'Mercado Pago no aceptó los datos del cobro. Revisa el monto e intenta de nuevo.'];
        }
        if (status >= 500) return ['MP-500', 'Mercado Pago o el servidor de cobros tuvo un error. Intenta de nuevo en unos momentos.'];
        return [operacion, 'No se pudo completar la operación con Mercado Pago. Intenta de nuevo.'];
    }

    /** La Orders API responde { errors: [{ code, message, details }] } */
    _parsearError(data) {
        if (!data) return '';
        const e = data.errors?.[0];
        if (e) {
            const detalle = Array.isArray(e.details) ? e.details.join('; ') : '';
            return [e.message || e.code, detalle].filter(Boolean).join(' - ');
        }
        return data.message || data.error || data.cause?.[0]?.description || '';
    }

    _codigoError(data) {
        return data?.errors?.[0]?.code || data?.error || '';
    }
}