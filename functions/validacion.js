// validacion.js - Reglas de entrada del proxy de Mercado Pago.
// Funciones puras (sin dependencias) para poder probarlas por separado.

// Cada ruta permitida SOLO con el método que le corresponde
const OPERACIONES_PERMITIDAS = [
    { method: 'GET',   path: /^\/terminals\/v1\/list(\?[A-Za-z0-9_=&-]*)?$/ },
    { method: 'PATCH', path: /^\/terminals\/v1\/setup$/ },
    { method: 'POST',  path: /^\/v1\/orders$/ },
    { method: 'GET',   path: /^\/v1\/orders\/[A-Z0-9]+$/ },
    { method: 'POST',  path: /^\/v1\/orders\/[A-Z0-9]+\/cancel$/, cancelacion: true },
    { method: 'POST',  path: /^\/v1\/orders\/[A-Z0-9]+\/events$/ }
];

const LLAVE_IDEMPOTENCIA = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Valida el cuerpo de la petición del navegador.
 * @returns {{ok: true, method, path, body, idempotencyKey} | {ok: false, error: string}}
 */
function validarSolicitud(datos) {
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) {
        return { ok: false, error: 'Solicitud vacía o con formato inválido' };
    }

    const { method = 'GET', path, body = null, idempotencyKey = null, permitirEnTerminal = false } = datos;

    if (typeof method !== 'string' || typeof path !== 'string') {
        return { ok: false, error: 'Método o path inválido' };
    }

    const metodo = method.toUpperCase();
    const permitida = OPERACIONES_PERMITIDAS.find(o => o.method === metodo && o.path.test(path));
    if (!permitida) return { ok: false, error: 'Operación no permitida' };

    if (body !== null && (typeof body !== 'object' || Array.isArray(body))) {
        return { ok: false, error: 'El cuerpo debe ser un objeto' };
    }

    if (idempotencyKey !== null &&
        (typeof idempotencyKey !== 'string' || !LLAVE_IDEMPOTENCIA.test(idempotencyKey))) {
        return { ok: false, error: 'Llave de idempotencia inválida' };
    }

    return {
        ok: true,
        method: metodo,
        path,
        body: metodo === 'GET' ? null : body,
        idempotencyKey,
        // Solo tiene efecto al cancelar: el proxy agrega el header que exige MP
        cancelarEnTerminal: permitida.cancelacion === true && permitirEnTerminal === true
    };
}

/**
 * Lista opcional de cuentas que pueden usar el token de Mercado Pago
 * (variable MP_UIDS_PERMITIDOS: UIDs separados por coma).
 * Devuelve null cuando no está configurada.
 */
function leerUidsPermitidos(valor) {
    const uids = String(valor || '').split(',').map(u => u.trim()).filter(Boolean);
    return uids.length > 0 ? new Set(uids) : null;
}

/** ID de la order que toca un path (/v1/orders/:id[/...]), o null */
function orderIdDePath(path) {
    const m = /^\/v1\/orders\/([A-Z0-9]+)(\/|$)/.exec(String(path || ''));
    return m ? m[1] : null;
}

module.exports = { validarSolicitud, leerUidsPermitidos, orderIdDePath };
