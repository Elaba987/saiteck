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

// Cloud Functions (proyecto: saiteck-pos-db907)
const URL_FUNCIONES = 'https://us-central1-saiteck-pos-db907.cloudfunctions.net';

/** Estados en los que la order ya no puede cobrar */
export const ESTADOS_FINALES_MP = ['processed', 'canceled', 'expired', 'failed', 'refunded'];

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
        this._registro = null;
    }

    /** @param {import('./mpRegistro.js').RegistroMPManager} registro */
    setRegistro(registro) { this._registro = registro; }

    _log(etapa, nivel, mensaje, detalle = null) {
        this._registro?.registrar(etapa, nivel, mensaje, detalle);
    }

    // ─── CONFIGURACIÓN ────────────────────────────────────────────────────────

    setProxyUrl(url)       { this._proxyUrl = url; }
    setOnEstadoCambia(fn)  { this._onEstadoCambia = fn; }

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
            console.error('[MP] Error al desconectar la cuenta:', err);
            return { success: false, mensaje: this._mensajeAmigable(err) };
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
            console.error('[MP] Error al activar modo PDV:', err);
            return { success: false, error: err.message };
        }
    }

    // ─── ORDERS ───────────────────────────────────────────────────────────────

    /**
     * Crea una order de pago y la envía a la terminal especificada.
     *
     * @param {string} terminalId   - ID de la terminal (campo id del listado)
     * @param {number} monto        - Monto en pesos MXN (ej: 150.50)
     * @param {string} descripcion  - Descripción del pago (máx 60 chars)
     * @returns {Object} { success, orderId, paymentId, estado, mensaje }
     */
    async crearOrder(terminalId, monto, descripcion = 'Venta') {
        if (!terminalId) return { success: false, mensaje: 'Terminal ID requerido' };
        if (!monto || monto <= 0) return { success: false, mensaje: 'Monto inválido' };

        const externalRef = `SAITECK_${Date.now()}`;
        const montoStr    = monto.toFixed(2);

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

        const idempotencyKey = `SAITECK_ORD_${Date.now()}_${Math.random().toString(36).slice(2)}`;

        try {
            const resp = await this._mp('POST', '/v1/orders', body, idempotencyKey);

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

                this._log('cobro', 'ok', `Order creada y enviada a la terminal por $${montoStr}`,
                    { orderId: resp.id, terminalId, estado: resp.status || 'created', externalRef });

                return {
                    success:   true,
                    orderId:   resp.id,
                    paymentId,
                    estado:    resp.status || 'created',
                    mensaje:   '✅ Order enviada a la terminal'
                };
            }

            this._log('cobro', 'error', 'Mercado Pago no devolvió la order', { terminalId, respuesta: this._parsearError(resp) });
            return { success: false, mensaje: this._parsearError(resp) || 'Error al crear order' };

        } catch (err) {
            console.error('[MP] Error al crear order:', err);
            this._log('cobro', 'error', 'No se pudo crear la order', { terminalId, monto: montoStr, http: err.status || null, codigo: err.codigo || this._codigoError(err.data) || null, error: err.message });
            return { success: false, mensaje: this._mensajeAmigable(err) };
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
        if (!orderId) return { success: false, mensaje: 'Order ID requerido' };

        const idempotencyKey = `SAITECK_CANCEL_${orderId}_${Date.now()}`;
        let resp  = null;
        let error = null;

        try {
            resp = await this._mp('POST', `/v1/orders/${orderId}/cancel`, null, idempotencyKey,
                                  { permitirEnTerminal: true });
        } catch (err) {
            console.error('[MP] Error al cancelar order:', err);
            error = err;
        }

        const descartar = () => {
            if (!this._orderActual || this._orderActual.id === orderId) this.limpiarOrderActual();
        };

        this._log('cobro', error ? 'error' : 'info', `Cancelación solicitada para ${orderId}`,
            { respuesta: resp?.status || (resp?.noContent ? 'aceptada' : null), error: error?.message || null });

        if (resp?.status === 'canceled' || resp?.success || resp?.noContent) {
            descartar();
            return { success: true, mensaje: 'Order cancelada correctamente' };
        }

        const real = await this.obtenerEstadoOrder(orderId);

        if (['canceled', 'expired', 'failed', 'refunded'].includes(real?.status)) {
            descartar();
            return { success: true, estado: real.status, mensaje: 'La order ya no está activa' };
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
            ? 'La order ya está en la terminal y no se pudo cancelar desde aquí. Cancélala en el dispositivo (y actualiza su software).'
            : error ? this._mensajeAmigable(error) : (this._parsearError(resp) || 'No se pudo cancelar');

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
        this._log('cobro', aprobado ? 'ok' : 'aviso', aprobado ? 'Pago verificado con Mercado Pago antes de registrar la venta'
            : `Se intentó registrar la venta pero la order está "${resp.status}"`, { orderId });
        return {
            aprobado,
            estado:  resp.status,
            mensaje: aprobado ? '' : `Mercado Pago reporta la order como "${resp.status}", no como pagada.`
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
                this._log('cobro', 'aviso', 'Sin tiempo real para esta order: se consulta cada pocos segundos', { orderId, error: error?.code || error?.message || null });
                programar(intervaloMs);
            });
    }

    /** Aplica un estado nuevo (venga del Webhook o de la consulta) */
    _procesarEstado(orderId, estadoNuevo, order, generacion, fuente = '') {
        if (!estadoNuevo || generacion !== this._generacionPolling) return;
        const estadoAnterior = this._orderActual?.status;

        if (estadoNuevo !== estadoAnterior) {
            const nivel = estadoNuevo === 'processed' ? 'ok'
                : ['failed', 'expired', 'canceled', 'refunded'].includes(estadoNuevo) ? 'aviso' : 'info';
            this._log('cobro', nivel, `Order ${estadoAnterior || '-'} → ${estadoNuevo}`, {
                orderId, fuente,
                detalle: order?.transactions?.payments?.[0]?.status_detail || order?.status_detail || null
            });
        }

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
            'expired':         { texto: 'Order expirada',               icono: '⏱️', color: 'var(--color-peligro-ink)' },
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
        const iKey = idempotencyKey || `SAITECK_${Date.now()}_${Math.random().toString(36).slice(2)}`;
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

    _mensajeAmigable(err) {
        const status = err.status;
        const msg    = err.message || '';

        if (err.codigo === 'cuenta-no-conectada') {
            return 'Tu cuenta de Mercado Pago no está conectada. Un administrador debe conectarla en Configuración → Terminales.';
        }
        if (err.codigo === 'sin-permiso') {
            return 'Solo un administrador con NIP verificado puede hacer esto. Cambia al perfil de administrador e intenta de nuevo.';
        }
        if (err.codigo === 'sin-configurar') {
            return 'La conexión con Mercado Pago aún no está configurada en el servidor.';
        }

        if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
            return 'Sin conexión a internet o la Cloud Function no responde.';
        }

        const tabla = {
            400: this._parsearError(err.data) || `Solicitud inválida: ${msg}`,
            401: ['No autorizado', 'Token de Firebase inválido'].includes(err.data?.error)
                ? 'No autorizado. Vuelve a iniciar sesión.'
                : 'Mercado Pago rechazó la autorización. Vuelve a conectar tu cuenta en Configuración → Terminales.',
            403: this._parsearError(err.data) || 'Sin permisos para usar la API de Point. Verifica tu cuenta de Mercado Pago.',
            404: 'Recurso no encontrado. Verifica el ID de la terminal o la order.',
            409: this._codigoError(err.data) === 'already_queued_order_for_terminal'
                ? 'La terminal ya tiene un cobro pendiente. Cancélalo en el dispositivo (o espera a que expire) e intenta de nuevo.'
                : `Conflicto en Mercado Pago: ${msg}`,
            422: `Datos inválidos: ${msg}`,
            500: 'Error interno. Intenta de nuevo en unos momentos.'
        };

        return tabla[status] || `Error ${status || ''}: ${msg}`;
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