// functions/index.js
// Proxy seguro para la API de Mercado Pago Point (Orders API v1)
// Proyecto: saiteck-pos-db907
// Despliega con: firebase deploy --only functions

const { onRequest } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const https = require('https');
const { validarSolicitud, leerUidsPermitidos } = require('./validacion');

// Tiempo máximo de espera a la API de Mercado Pago
const TIEMPO_ESPERA_MP_MS = 20000;

admin.initializeApp();

// Región donde se desplegará la función
setGlobalOptions({ region: 'us-central1' });

// ─────────────────────────────────────────────────────────────────────────
// Access Token de Mercado Pago
// Se obtiene EXCLUSIVAMENTE desde Secret Manager, nunca hardcodeado.
// Configúralo con:
//   firebase functions:secrets:set MERCADOPAGO_ACCESS_TOKEN
// ─────────────────────────────────────────────────────────────────────────
const MP_TOKEN = () => {
    const token = process.env.MERCADOPAGO_ACCESS_TOKEN;
    if (!token) {
        throw new Error(
            'MERCADOPAGO_ACCESS_TOKEN no está configurado. Ejecuta: firebase functions:secrets:set MERCADOPAGO_ACCESS_TOKEN'
        );
    }
    return token;
};

// ─── Helper: llamada HTTPS a MP ───────────────────────────────────────────────
function mpRequest(method, path, body, idempotencyKey) {
    return new Promise((resolve, reject) => {
        const bodyStr = body ? JSON.stringify(body) : null;

        const options = {
            hostname: 'api.mercadopago.com',
            port:     443,
            path,
            method,
            headers: {
                'Authorization':     `Bearer ${MP_TOKEN()}`,
                'Content-Type':      'application/json',
                'X-Idempotency-Key': idempotencyKey || `CF_${Date.now()}`
            }
        };

        if (bodyStr) {
            options.headers['Content-Length'] = Buffer.byteLength(bodyStr);
        }

        const req = https.request(options, (res) => {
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

// ═══════════════════════════════════════════════════════════════════════════════
// FUNCIÓN: mpPoint
// Proxy para la API de Mercado Pago Point (Orders API).
// El frontend envía: { method, path, body, idempotencyKey }
// La función verifica el Firebase ID Token antes de llamar a MP.
//
// Paths permitidos:
//   GET  /terminals/v1/list                    → Listar terminals
//   PATCH /terminals/v1/setup                  → Activar modo PDV
//   POST /v1/orders                            → Crear order de pago
//   GET  /v1/orders/:id                        → Obtener estado de order
//   POST /v1/orders/:id/cancel                 → Cancelar order
//   POST /v1/orders/:id/events                 → Simular evento (modo prueba)
// ═══════════════════════════════════════════════════════════════════════════════
exports.mpPoint = onRequest(
    {
        cors: true,
        region: 'us-central1',
        secrets: ['MERCADOPAGO_ACCESS_TOKEN']
    },
    async (req, res) => {

        // Preflight
        if (req.method === 'OPTIONS') {
            res.status(204).send('');
            return;
        }

        if (req.method !== 'POST') {
            res.status(405).json({ error: 'Method not allowed' });
            return;
        }

        // Verificar Firebase ID Token
        const authHeader = req.headers.authorization || '';
        const idToken    = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

        if (!idToken) {
            res.status(401).json({ error: 'No autorizado' });
            return;
        }

        let usuario;
        try {
            usuario = await admin.auth().verifyIdToken(idToken);
        } catch (_) {
            res.status(401).json({ error: 'Token de Firebase inválido' });
            return;
        }

        // El token de Mercado Pago es UNO para todo el proyecto: si se define
        // MP_UIDS_PERMITIDOS, solo esas cuentas pueden usarlo.
        const permitidos = leerUidsPermitidos(process.env.MP_UIDS_PERMITIDOS);
        if (!permitidos) {
            console.warn('[mpPoint] MP_UIDS_PERMITIDOS no está configurado: cualquier cuenta autenticada del proyecto puede usar el token de Mercado Pago.');
        } else if (!permitidos.has(usuario.uid)) {
            res.status(403).json({ error: 'Esta cuenta no está autorizada para cobrar con terminal' });
            return;
        }

        // Parámetros de la llamada a MP
        const solicitud = validarSolicitud(req.body);
        if (!solicitud.ok) {
            res.status(400).json({ error: solicitud.error });
            return;
        }

        try {
            const { method, path, body, idempotencyKey } = solicitud;
            const result = await mpRequest(method, path, body, idempotencyKey);

            // 204 sin body
            if (result.status === 204) {
                res.status(200).json({ success: true, noContent: true });
                return;
            }

            res.status(result.status).json(result.body);
        } catch (err) {
            // El detalle queda en los logs; al navegador no se le exponen errores internos
            console.error('[mpPoint] Error:', err);
            res.status(err.esTiempoAgotado ? 504 : 500).json({
                error: err.esTiempoAgotado
                    ? 'Mercado Pago no respondió a tiempo'
                    : 'Error interno al comunicarse con Mercado Pago'
            });
        }
    }
);
