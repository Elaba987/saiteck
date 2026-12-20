// registroMP.js - Registro técnico de Mercado Pago para soporte.
//
// V 1.4: el registro ya no se guarda en Firestore ni se muestra al usuario
// final. Cada evento sale solo en los logs de Cloud Functions
// (`firebase functions:log` o Cloud Logging) con el prefijo [mpRegistro] y el
// uid del negocio, para que soporte lo consulte con el código de error que
// reporte el usuario.
//
// etapa: 'oauth' | 'token' | 'api' | 'webhook' | 'cobro' | 'conexion'
// nivel: 'info' | 'ok' | 'aviso' | 'error'
// NUNCA se registran tokens, secretos ni datos de tarjeta.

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

/** Registra un evento en los logs. Nunca lanza: un fallo del registro no debe romper un cobro. */
async function registrar(uid, etapa, nivel, mensaje, detalle = null) {
    const entrada = construirEntrada(etapa, nivel, mensaje, detalle);
    const linea = `[mpRegistro] ${uid || '-'} ${entrada.etapa} ${entrada.nivel}: ${entrada.mensaje}` +
        (entrada.detalle ? ` ${JSON.stringify(entrada.detalle)}` : '');
    if (entrada.nivel === 'error') console.error(linea);
    else if (entrada.nivel === 'aviso') console.warn(linea);
    else console.log(linea);
}

module.exports = { registrar, limpiarDetalle, construirEntrada, DIAS_RETENCION };
