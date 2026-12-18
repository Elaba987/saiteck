// firma.js - Validación del header x-signature de los Webhooks de Mercado Pago.
// Funciones puras (sin dependencias de Firebase) para poder probarlas por separado.
//
// Mercado Pago firma cada notificación con la clave secreta de la aplicación
// (Tus integraciones > Webhooks > Configurar notificaciones). El header llega así:
//   x-signature: ts=1742505638683,v1=ced36ab6...
// y la firma es HMAC-SHA256 (hex) del manifiesto:
//   id:[data.id en minúsculas];request-id:[x-request-id];ts:[ts];
// Si falta data.id o x-request-id, esa parte se omite del manifiesto.

const crypto = require('crypto');

/** Separa "ts=...,v1=..." en { ts, v1 } */
function leerHeaderFirma(valor) {
    const resultado = { ts: null, v1: null };
    for (const parte of String(valor || '').split(',')) {
        const [clave, ...resto] = parte.split('=');
        const k = (clave || '').trim();
        const v = resto.join('=').trim();
        if (k === 'ts') resultado.ts = v;
        if (k === 'v1') resultado.v1 = v;
    }
    return resultado;
}

function construirManifiesto({ dataId, requestId, ts }) {
    const partes = [];
    if (dataId) partes.push(`id:${String(dataId).toLowerCase()}`);
    if (requestId) partes.push(`request-id:${requestId}`);
    partes.push(`ts:${ts}`);
    return partes.join(';') + ';';
}

function calcularFirma(manifiesto, secreto) {
    return crypto.createHmac('sha256', secreto).update(manifiesto).digest('hex');
}

/** ts puede venir en segundos o en milisegundos */
function tsEnMs(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e12 ? n * 1000 : n;
}

/**
 * @param {object} p
 *   xSignature, xRequestId, dataId (query param data.id), secreto,
 *   ahora (ms), toleranciaMs (0 = no comprobar antigüedad)
 * @returns {{ok: true} | {ok: false, motivo: string}}
 */
function validarFirma({ xSignature, xRequestId, dataId, secreto, ahora = Date.now(), toleranciaMs = 0 }) {
    if (!secreto) return { ok: false, motivo: 'sin-secreto' };
    const { ts, v1 } = leerHeaderFirma(xSignature);
    if (!ts || !v1 || !/^[0-9a-f]{64}$/i.test(v1)) return { ok: false, motivo: 'header-invalido' };

    const esperada = calcularFirma(construirManifiesto({ dataId, requestId: xRequestId, ts }), secreto);
    const a = Buffer.from(esperada, 'hex');
    const b = Buffer.from(v1.toLowerCase(), 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, motivo: 'firma-incorrecta' };

    if (toleranciaMs > 0) {
        const ms = tsEnMs(ts);
        if (!ms || Math.abs(ahora - ms) > toleranciaMs) return { ok: false, motivo: 'fuera-de-tiempo' };
    }
    return { ok: true };
}

module.exports = { leerHeaderFirma, construirManifiesto, calcularFirma, validarFirma, tsEnMs };
