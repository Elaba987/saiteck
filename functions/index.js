// functions/index.js
// Proxy seguro para la API de Mercado Pago Point (Orders API v1)
// Proyecto: saiteck-pos-db907
// Despliega con: firebase deploy --only functions

const { onRequest } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const https = require('https');
const { validarSolicitud, leerUidsPermitidos } = require('./validacion');
const nip = require('./nip');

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
function mpRequest(method, path, body, idempotencyKey, cancelarEnTerminal = false) {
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

        if (cancelarEnTerminal) {
            options.headers['x-allow-cancelable-status'] = 'at_terminal';
        }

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
//   POST /v1/orders/:id/cancel                 → Cancelar order (created o at_terminal)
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
            const { method, path, body, idempotencyKey, cancelarEnTerminal } = solicitud;
            const result = await mpRequest(method, path, body, idempotencyKey, cancelarEnTerminal);

            // Sin esto, un rechazo de Mercado Pago no deja rastro en los logs
            if (result.status >= 400) {
                console.warn('[mpPoint] Mercado Pago respondió con error:',
                    method, path, result.status, JSON.stringify(result.body).slice(0, 1000));
            }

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

// ═══════════════════════════════════════════════════════════════════════════════
// FUNCIÓN: nipPerfil  (K-05)
// Único lugar donde se crea, verifica y borra el NIP de un perfil.
//
//   verificar → { accion, perfilId, nip }
//               Compara contra users/{uid}/seguridad/{perfilId} (hash + sal),
//               aplica el bloqueo por intentos y, si es correcto, emite en el
//               token de la cuenta el rol y los permisos sensibles del perfil
//               (claims) que exigen firestore.rules. Cuentas antiguas: si el
//               perfil aún guarda el NIP en texto plano, se migra aquí a hash
//               y el campo se borra.
//   guardar   → { accion, perfilId, nip, nipActual? }
//               Crea o cambia el NIP. Primer NIP del perfil "principal": libre
//               (alta de la cuenta). Resto: administrador con sesión vigente,
//               o el propio perfil con su NIP actual.
//   eliminar  → { accion, perfilId }
//               Borra el perfil y su hash (solo administrador vigente).
//
// Los hashes nunca se envían al navegador. La colección 'seguridad' está
// cerrada a los clientes en firestore.rules.
// ═══════════════════════════════════════════════════════════════════════════════
function datosPublicosPerfil(id, perfil) {
    return {
        id,
        nombre:      perfil.nombre ?? '',
        rol:         perfil.rol ?? 'empleado',
        esPrincipal: perfil.esPrincipal === true,
        permisos:    Array.isArray(perfil.permisos) ? perfil.permisos : []
    };
}

/**
 * Compara un NIP contra lo guardado de un perfil y calcula el nuevo estado de
 * intentos. No escribe: devuelve lo que hay que escribir.
 */
async function evaluarNip(seguridad, perfil, intento, ahora) {
    const espera = nip.segundosDeBloqueo(seguridad, ahora);
    if (espera > 0) return { estado: 'bloqueado', segundos: espera };

    const tieneHash  = Boolean(seguridad.hash);
    const tieneLegacy = perfil.nip !== undefined && perfil.nip !== null;
    if (!tieneHash && !tieneLegacy) return { estado: 'sin-nip' };

    const coincide = tieneHash
        ? await nip.coincideConHash(intento, seguridad)
        : nip.coincideConTextoPlano(intento, perfil.nip);

    if (coincide) return { estado: 'ok', migrar: !tieneHash };

    const nuevo = nip.registrarFallo(seguridad, ahora);
    return {
        estado: nuevo.bloqueadoHasta > 0 ? 'bloqueado' : 'incorrecto',
        segundos: nuevo.bloqueadoHasta > 0 ? Math.ceil((nuevo.bloqueadoHasta - ahora) / 1000) : 0,
        restantes: nip.MAX_INTENTOS - nuevo.fallos,
        nuevo
    };
}

exports.nipPerfil = onRequest(
    { cors: true, region: 'us-central1' },
    async (req, res) => {
        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        if (req.method !== 'POST')    { res.status(405).json({ error: 'Method not allowed' }); return; }

        const authHeader = req.headers.authorization || '';
        const idToken    = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        if (!idToken) { res.status(401).json({ error: 'No autorizado' }); return; }

        let token;
        try {
            token = await admin.auth().verifyIdToken(idToken);
        } catch (_) {
            res.status(401).json({ error: 'Token de Firebase inválido' });
            return;
        }

        const solicitud = nip.validarSolicitudNip(req.body);
        if (!solicitud.ok) { res.status(400).json({ error: solicitud.error }); return; }

        const { accion, perfilId } = solicitud;
        const uid  = token.uid;
        const db   = admin.firestore();
        const base = db.collection('users').doc(uid);
        const perfilRef = base.collection('perfiles').doc(perfilId);
        const segRef    = base.collection('seguridad').doc(perfilId);
        const Delete = admin.firestore.FieldValue.delete;
        const marca  = admin.firestore.FieldValue.serverTimestamp;

        try {
            const ahora = Date.now();

            // ── eliminar ──────────────────────────────────────────────────────
            if (accion === 'eliminar') {
                if (!nip.adminVigente(token, ahora)) {
                    res.status(403).json({ ok: false, codigo: 'sin-permiso', error: 'Solo un administrador puede eliminar perfiles' });
                    return;
                }
                if (perfilId === nip.ID_PRINCIPAL) {
                    res.status(400).json({ ok: false, codigo: 'principal', error: 'No se puede eliminar el administrador principal' });
                    return;
                }
                const lote = db.batch();
                lote.delete(perfilRef);
                lote.delete(segRef);
                await lote.commit();
                res.status(200).json({ ok: true });
                return;
            }

            // ── verificar / guardar ───────────────────────────────────────────
            const resultado = await db.runTransaction(async tx => {
                const [perfilSnap, segSnap] = await tx.getAll(perfilRef, segRef);
                if (!perfilSnap.exists) return { ok: false, codigo: 'perfil-inexistente' };
                const perfil = perfilSnap.data();
                const seg    = segSnap.exists ? segSnap.data() : {};

                if (accion === 'verificar') {
                    const r = await evaluarNip(seg, perfil, solicitud.nip, ahora);
                    if (r.estado === 'sin-nip')   return { ok: false, codigo: 'sin-nip' };
                    if (r.estado === 'bloqueado') {
                        if (r.nuevo) tx.set(segRef, r.nuevo, { merge: true });
                        return { ok: false, codigo: 'bloqueado', segundos: r.segundos };
                    }
                    if (r.estado === 'incorrecto') {
                        tx.set(segRef, r.nuevo, { merge: true });
                        return { ok: false, codigo: 'nip-incorrecto', restantes: r.restantes };
                    }
                    if (r.migrar) {
                        const registro = await nip.hashearNIP(solicitud.nip);
                        tx.set(segRef, { ...registro, fallos: 0, rondas: 0, bloqueadoHasta: 0, actualizadoEn: marca() });
                        tx.update(perfilRef, { nip: Delete(), nipConfigurado: true });
                    } else if (seg.fallos || seg.rondas || seg.bloqueadoHasta) {
                        tx.set(segRef, { fallos: 0, rondas: 0, bloqueadoHasta: 0 }, { merge: true });
                    }
                    return { ok: true, perfil };
                }

                // accion === 'guardar'
                const sinNip = !seg.hash && (perfil.nip === undefined || perfil.nip === null);
                let autorizado = false;

                if (sinNip) {
                    // Alta: el principal nace con la cuenta; los demás los crea un administrador
                    autorizado = perfilId === nip.ID_PRINCIPAL || nip.adminVigente(token, ahora);
                } else {
                    const esElMismo = token.perfilId === perfilId && Number(token.perfilHasta) > ahora;
                    if (perfilId !== nip.ID_PRINCIPAL && nip.adminVigente(token, ahora)) {
                        autorizado = true;
                    } else if (esElMismo) {
                        if (!solicitud.nipActual) {
                            return { ok: false, codigo: 'falta-nip-actual', error: 'Escribe tu NIP actual para cambiarlo' };
                        }
                        const r = await evaluarNip(seg, perfil, solicitud.nipActual, ahora);
                        if (r.estado === 'bloqueado') {
                            if (r.nuevo) tx.set(segRef, r.nuevo, { merge: true });
                            return { ok: false, codigo: 'bloqueado', segundos: r.segundos };
                        }
                        if (r.estado === 'incorrecto') {
                            tx.set(segRef, r.nuevo, { merge: true });
                            return { ok: false, codigo: 'nip-incorrecto', restantes: r.restantes };
                        }
                        autorizado = r.estado === 'ok';
                    }
                }

                if (!autorizado) {
                    return { ok: false, codigo: 'sin-permiso', error: 'No tienes permiso para cambiar este NIP' };
                }

                const registro = await nip.hashearNIP(solicitud.nip);
                tx.set(segRef, { ...registro, fallos: 0, rondas: 0, bloqueadoHasta: 0, actualizadoEn: marca() });
                tx.update(perfilRef, perfil.nip !== undefined
                    ? { nip: Delete(), nipConfigurado: true }
                    : { nipConfigurado: true });
                return { ok: true };
            });

            if (!resultado.ok) {
                const estado = resultado.codigo === 'sin-permiso' ? 403
                             : resultado.codigo === 'perfil-inexistente' ? 404 : 200;
                res.status(estado).json(resultado);
                return;
            }

            if (accion === 'guardar') {
                res.status(200).json({ ok: true });
                return;
            }

            // NIP correcto: el token de la cuenta pasa a llevar el rol y permisos del perfil
            const raiz = await base.get();
            const accesoTotal = raiz.exists && raiz.data().accesoTotal === true;
            const claims = nip.calcularClaims(perfilId, resultado.perfil, accesoTotal, Date.now());
            await admin.auth().setCustomUserClaims(uid, claims);

            res.status(200).json({
                ok: true,
                perfil: datosPublicosPerfil(perfilId, resultado.perfil),
                vigenteHasta: claims.perfilHasta
            });
        } catch (err) {
            console.error('[nipPerfil] Error:', err);
            res.status(500).json({ ok: false, error: 'Error interno al verificar el NIP' });
        }
    }
);
