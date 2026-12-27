// ordenesMP.js - Registro de las órdenes de Point y procesamiento de Webhooks.
//
//   mpOrdenes/{orderId}        uid, terminal, monto, estado, version (solo servidor;
//                              el dueño la lee en tiempo real desde la app)
//   mpNotificaciones/{id}      Bandeja de Webhooks recibidos (idempotencia)
//
// Tópicos atendidos:
//   order       order.processed | canceled | refunded | action_required | failed | expired
//   mp-connect  application.authorized | application.deauthorized

const admin = require('firebase-admin');
const cuentas = require('./cuentasMP');
const { mpRequest } = require('./httpMP');
const { registrar } = require('./registroMP');

const ESTADOS_FINALES = ['processed', 'canceled', 'refunded', 'expired', 'failed'];

const db = () => admin.firestore();
const marca = () => admin.firestore.FieldValue.serverTimestamp();
const refOrden = (orderId) => db().collection('mpOrdenes').doc(String(orderId));

// ─── PIEZAS PURAS ─────────────────────────────────────────────────────────

/**
 * Lee lo necesario de una notificación (body + query de la URL).
 * @returns {{ok: true, tipo, accion, dataId, mpUserId, idNotificacion, liveMode} | {ok: false, motivo}}
 */
function leerNotificacion(body, query = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, motivo: 'cuerpo-invalido' };
    const tipo = String(body.type || query.type || '');
    const dataId = String(body?.data?.id ?? query['data.id'] ?? '');
    if (!tipo) return { ok: false, motivo: 'sin-tipo' };
    if (!dataId || dataId.length > 128 || !/^[A-Za-z0-9_-]+$/.test(dataId)) return { ok: false, motivo: 'data-id-invalido' };
    return {
        ok: true,
        tipo,
        accion:   String(body.action || (Array.isArray(body.actions) ? body.actions.join(',') : '')),
        dataId,
        mpUserId: body.user_id !== undefined && body.user_id !== null ? String(body.user_id) : null,
        idNotificacion: body.id !== undefined && body.id !== null ? String(body.id) : null,
        liveMode: body.live_mode === true
    };
}

/** Llave del documento en mpNotificaciones: un mismo aviso reintentado no se procesa dos veces */
function idDeNotificacion(n, xRequestId) {
    const base = n.idNotificacion || xRequestId || `${n.tipo}_${n.dataId}_${n.accion}`;
    return `${n.tipo}_${base}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200);
}

/** Resumen de GET /v1/orders/{id} que se guarda en mpOrdenes */
function resumirOrden(order) {
    const pago = order?.transactions?.payments?.[0] || {};
    return {
        status:            order?.status || null,
        statusDetail:      order?.status_detail || pago.status_detail || null,
        version:           Number(order?.version) || 0,
        externalReference: order?.external_reference || null,
        monto:             order?.total_amount ?? pago.amount ?? null,
        terminalId:        order?.config?.point?.terminal_id || null,
        paymentId:         pago.id || null,
        paymentStatus:     pago.status || null
    };
}

/** ¿Debe la versión nueva reemplazar a la guardada? (los avisos pueden llegar desordenados) */
function esMasReciente(nueva, guardada) {
    if (!guardada) return true;
    const vn = Number(nueva.version) || 0;
    const vg = Number(guardada.version) || 0;
    if (vn !== vg) return vn > vg;
    // Misma versión: no retroceder de un estado final a uno intermedio
    return !(ESTADOS_FINALES.includes(guardada.status) && !ESTADOS_FINALES.includes(nueva.status));
}

// ─── FIRESTORE ────────────────────────────────────────────────────────────

/** Al crear una order desde SaikiTeck: queda registrado de quién es */
async function registrarOrden(uid, order, { legado = false, terminalId = null } = {}) {
    if (!order?.id) return;
    await refOrden(order.id).set({
        uid,
        legado,
        ...resumirOrden(order),
        terminalId: order?.config?.point?.terminal_id || terminalId,
        creadaEn: marca(),
        actualizadoEn: marca()
    }, { merge: true });
}

/** Dueño de una order registrada, o null si SaikiTeck no la conoce */
async function duenoDeOrden(orderId) {
    const snap = await refOrden(orderId).get();
    return snap.exists ? snap.data().uid : null;
}

/** Guarda el estado consultado a MP si es más reciente que el guardado */
async function actualizarOrden(orderId, order, extra = {}) {
    const nueva = resumirOrden(order);
    return db().runTransaction(async tx => {
        const snap = await tx.get(refOrden(orderId));
        const guardada = snap.exists ? snap.data() : null;
        if (!esMasReciente(nueva, guardada)) return false;
        tx.set(refOrden(orderId), { ...nueva, ...extra, actualizadoEn: marca() }, { merge: true });
        return true;
    });
}

/**
 * Procesa una notificación guardada en mpNotificaciones.
 * @param {object} n         resultado de leerNotificacion
 * @param {Function} tokenLegado  () => token global de transición, o null
 * @returns {Promise<string>} resultado legible para el registro
 */
async function procesarNotificacion(n, tokenLegado) {
    const r = await procesarSinRegistro(n, tokenLegado);
    const nivel = r.nivel || 'info';
    await registrar(r.uid || null, 'webhook', nivel,
        `Aviso ${n.tipo}${n.accion ? ` (${n.accion})` : ''}: ${r.texto}`,
        { dataId: n.dataId, cuentaMP: n.mpUserId, liveMode: n.liveMode });
    return r.texto;
}

/** @returns {Promise<{texto: string, uid?: string, nivel?: string}>} */
async function procesarSinRegistro(n, tokenLegado) {
    if (n.tipo === 'mp-connect') {
        const uid = await cuentas.uidDeCuentaMP(n.mpUserId);
        if (!uid) return { texto: 'la cuenta no está conectada a SaikiTeck' };
        if (n.accion === 'application.deauthorized') {
            await cuentas.desconectar(uid, 'revocada-en-mp');
            return { uid, nivel: 'aviso', texto: 'Mercado Pago quitó el permiso: tokens borrados, hay que volver a conectar' };
        }
        if (n.accion === 'application.authorized') return { uid, nivel: 'ok', texto: 'Mercado Pago confirmó la vinculación' };
        return { uid, texto: `acción ignorada ${n.accion}` };
    }

    if (n.tipo !== 'order') return { texto: `tópico ignorado ${n.tipo}` };

    const orderId = n.dataId;
    const snap = await refOrden(orderId).get();
    const registrada = snap.exists ? snap.data() : null;
    const uid = registrada?.uid || await cuentas.uidDeCuentaMP(n.mpUserId);
    if (!uid) return { texto: `order ${orderId}: sin dueño conocido` };

    // Nunca se confía solo en el aviso: se consulta la order con el token de su dueño
    let token = null;
    const deUsuario = registrada?.legado ? null : await cuentas.tokenDeUsuario(uid);
    if (deUsuario) token = deUsuario.token;
    else if (registrada?.legado) token = tokenLegado();
    if (!token) return { uid, nivel: 'error', texto: `order ${orderId}: sin token para consultarla (¿cuenta desconectada?)` };

    const resp = await mpRequest({ method: 'GET', path: `/v1/orders/${encodeURIComponent(orderId)}`, token });
    if (resp.status >= 400 || !resp.body?.id) {
        // Error temporal: se lanza para que Firestore reintente el disparador
        if (resp.status >= 500 || resp.status === 429) throw new Error(`MP respondió ${resp.status}`);
        return { uid, nivel: 'error', texto: `order ${orderId}: Mercado Pago respondió ${resp.status} al consultarla` };
    }

    const cambio = await actualizarOrden(orderId, resp.body, {
        uid,
        ultimaAccion: n.accion || null,
        ...(registrada ? {} : { creadaEn: marca(), legado: false })
    });
    return {
        uid,
        nivel: resp.body.status === 'processed' ? 'ok' : (['failed', 'expired'].includes(resp.body.status) ? 'aviso' : 'info'),
        texto: `order ${orderId}: ${resp.body.status}${cambio ? '' : ' (sin cambios)'}`
    };
}

module.exports = {
    ESTADOS_FINALES,
    leerNotificacion, idDeNotificacion, resumirOrden, esMasReciente,
    registrarOrden, duenoDeOrden, actualizarOrden, procesarNotificacion
};
