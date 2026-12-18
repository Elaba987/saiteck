// httpMP.js - Llamadas HTTPS a la API de Mercado Pago.
// Sin dependencias: usa el módulo https de Node.

const https = require('https');

// Tiempo máximo de espera a la API de Mercado Pago
const TIEMPO_ESPERA_MP_MS = 20000;

/**
 * Llama a api.mercadopago.com.
 *
 * @param {object} opciones
 *   method, path, body (objeto o null), token (Access Token; null para /oauth/token),
 *   idempotencyKey, cancelarEnTerminal (agrega x-allow-cancelable-status)
 * @returns {Promise<{status: number, body: any}>}
 */
function mpRequest({ method, path, body = null, token = null, idempotencyKey = null, cancelarEnTerminal = false }) {
    return new Promise((resolve, reject) => {
        const bodyStr = body ? JSON.stringify(body) : null;

        const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        if (method !== 'GET') headers['X-Idempotency-Key'] = idempotencyKey || `CF_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        if (cancelarEnTerminal) headers['x-allow-cancelable-status'] = 'at_terminal';
        if (bodyStr) headers['Content-Length'] = Buffer.byteLength(bodyStr);

        const req = https.request({ hostname: 'api.mercadopago.com', port: 443, path, method, headers }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} });
                } catch (_) {
                    resolve({ status: res.statusCode, body: data });
                }
            });
        });

        req.setTimeout(TIEMPO_ESPERA_MP_MS, () => {
            const error = new Error('Mercado Pago no respondió a tiempo');
            error.esTiempoAgotado = true;
            req.destroy(error);
        });
        req.on('error', reject);
        if (bodyStr) req.write(bodyStr);
        req.end();
    });
}

module.exports = { mpRequest, TIEMPO_ESPERA_MP_MS };
