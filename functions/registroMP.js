// registroMP.js - Registro de diagnóstico de Mercado Pago por negocio.
//
//   users/{uid}/mpRegistro/{id}
//     { en, etapa, nivel, mensaje, detalle, origen: 'servidor' | 'app', expiraEn }
//
// etapa: 'oauth' | 'token' | 'api' | 'webhook' | 'cobro' | 'conexion'
// nivel: 'info' | 'ok' | 'aviso' | 'error'
//
// La app lo muestra en Configuración → Terminales → Registro de Mercado Pago.
// Cada entrada también sale en `firebase functions:log` con el prefijo [mpRegistro].
// NUNCA se registran tokens, secretos ni datos de tarjeta.
// `expiraEn` (30 días) sirve para una política TTL opcional de Firestore.

const admin = require('firebase-admin');

const DIAS_RETENCION = 30;
const NIVELES = ['info', 'ok', 'aviso', 'error'];
const CLAVES_PROHIBIDAS = /token|secret|password|verifier|authorization|card|tarjeta/i;

/** Copia "segura" del detalle: sin secretos, sin anidar de más y con textos cortos */
function limpiarDetalle(valor, profundidad = 0) {
    if (valor === null || valor === undefined) return null;
    if (typeof valor === 'string') return valor.length > 500 ? `${valor.slice(0, 500)}…` : valor;
    if (typeof valor === 'number' || typeof valor === 'boolean') return valor;
    if (profundidad >= 3) return '[…]';
    if (Array.isArray(valor)) return valor.slice(0, 10).map(v => limpiarDetalle(v, profundidad + 1));
    if (typeof valor === 'object') {
        const salida = {};
        for (const [clave, v] of Object.entries(valor).slice(0, 20)) {
            salida[clave] = CLAVES_PROHIBIDAS.test(clave) ? '[oculto]' : limpiarDetalle(v, profundidad + 1);
        }
        return salida;
    }
    return String(valor);
}

function construirEntrada(etapa, nivel, mensaje, detalle, ahora = Date.now()) {
    return {
        etapa:   String(etapa || 'general').slice(0, 30),
        nivel:   NIVELES.includes(nivel) ? nivel : 'info',
        mensaje: String(mensaje || '').slice(0, 300),
        detalle: limpiarDetalle(detalle),
        origen:  'servidor',
        expiraEn: new Date(ahora + DIAS_RETENCION * 24 * 60 * 60 * 1000)
    };
}

/**
 * Registra un evento. Nunca lanza: un fallo del registro no debe romper un cobro.
 * Sin uid (p. ej. un Webhook de una cuenta desconocida) solo va a los logs.
 */
async function registrar(uid, etapa, nivel, mensaje, detalle = null) {
    const entrada = construirEntrada(etapa, nivel, mensaje, detalle);
    const linea = `[mpRegistro] ${uid || '-'} ${entrada.etapa} ${entrada.nivel}: ${entrada.mensaje}` +
        (entrada.detalle ? ` ${JSON.stringify(entrada.detalle)}` : '');
    if (entrada.nivel === 'error') console.error(linea);
    else if (entrada.nivel === 'aviso') console.warn(linea);
    else console.log(linea);

    if (!uid) return;
    try {
        await admin.firestore().collection('users').doc(uid).collection('mpRegistro').add({
            ...entrada,
            en: admin.firestore.FieldValue.serverTimestamp()
        });
    } catch (err) {
        console.error('[mpRegistro] No se pudo guardar:', err.message);
    }
}

module.exports = { registrar, limpiarDetalle, construirEntrada, DIAS_RETENCION };
