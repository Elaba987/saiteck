// functions/index.js
// Cloud Functions de SaikiTeck (proyecto: saiteck-pos-db907)
// Despliega con: firebase deploy --only functions
//
// Mercado Pago Point (Orders API v1), multiusuario: cada negocio conecta SU
// cuenta de Mercado Pago con OAuth y cobra con su propio token.
//
//   mpPoint              Proxy de la API de Point con el token del usuario
//   mpOAuthIniciar       Devuelve la URL para conectar la cuenta (solo administrador)
//   mpOAuthCallback      Redirect URL de OAuth: canjea el code y guarda los tokens
//   mpOAuthDesconectar   Borra los tokens del usuario (solo administrador)
//   mpWebhook            Recibe notificaciones (order, mp-connect) y valida la firma
//   procesarNotificacionMP  Procesa cada notificación guardada (disparador de Firestore)
//   mpRenovarTokens      Renueva cada día los tokens que vencen en menos de 30 días
//   nipPerfil            Verifica el NIP de un perfil y emite sus permisos
//   paquetesProductos    Canje de claves de paquetes de productos y su administración (V 1.1)
//   panelSaiTeck         Canje de licencias y panel de administración de SaikiTeck (V 1.7)
//   solicitudLanding     Recibe el formulario de la página de ventas (V 1.7)
//   avisosEquipo         Activa y configura las notificaciones de un equipo (V 1.10)
//   enviarAvisos         Cada hora manda las notificaciones que ya tocan (V 1.10)
//
// Secretos (Secret Manager):
//   firebase functions:secrets:set MP_CLIENT_ID
//   firebase functions:secrets:set MP_CLIENT_SECRET
//   firebase functions:secrets:set MP_TOKEN_KEY        (32 bytes en base64, ver cifrado.js)
//   firebase functions:secrets:set MP_WEBHOOK_SECRET   (clave de Webhooks del panel de MP)
//   firebase functions:secrets:set MERCADOPAGO_ACCESS_TOKEN   (solo transición, ver abajo)
// Parámetros opcionales (functions/.env): MP_APP_URL, MP_REDIRECT_URI,
//   MP_OAUTH_TEST_TOKEN=true (con credenciales de prueba), MP_UIDS_PERMITIDOS,
//   MP_WEBHOOK_TOLERANCIA_MS

const { onRequest } = require('firebase-functions/v2/https');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const { validarSolicitud, leerUidsPermitidos, orderIdDePath } = require('./validacion');
const { mpRequest } = require('./httpMP');
const { validarFirma } = require('./firma');
const { validarRetorno } = require('./oauth');
const cuentas = require('./cuentasMP');
const ordenes = require('./ordenesMP');
const nip = require('./nip');
const planes = require('./planes');
const paquetes = require('./paquetes');
const panelDatos = require('./panelDatos');
const panel = require('./panel');
const avisos = require('./avisos');
const { registrar } = require('./registroMP');

admin.initializeApp();

// Región donde se desplegarán las funciones
setGlobalOptions({ region: 'us-central1' });

const SECRETOS_OAUTH = ['MP_CLIENT_ID', 'MP_CLIENT_SECRET', 'MP_TOKEN_KEY'];

// ─────────────────────────────────────────────────────────────────────────
// Token global (TRANSICIÓN). Antes todo SaikiTeck cobraba con un solo token.
// Ahora solo lo usan las cuentas listadas en MP_UIDS_PERMITIDOS que aún no
// conectan su propia cuenta. Sin MP_UIDS_PERMITIDOS, nadie lo usa.
// ─────────────────────────────────────────────────────────────────────────
function tokenLegado() {
    return process.env.MERCADOPAGO_ACCESS_TOKEN || null;
}
function puedeUsarTokenLegado(uid) {
    const permitidos = leerUidsPermitidos(process.env.MP_UIDS_PERMITIDOS);
    return Boolean(permitidos && permitidos.has(uid) && tokenLegado());
}

// ─── Helpers HTTP ─────────────────────────────────────────────────────────

/** Verifica el Firebase ID Token del header Authorization. Responde 401 si falla. */
async function usuarioAutenticado(req, res) {
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!idToken) { res.status(401).json({ error: 'No autorizado' }); return null; }
    try {
        return await admin.auth().verifyIdToken(idToken);
    } catch (_) {
        res.status(401).json({ error: 'Token de Firebase inválido' });
        return null;
    }
}

/** Ruta sin parámetros de consulta, para el registro */
function rutaSinQuery(path) {
    return String(path || '').split('?')[0];
}

/** Lo útil de una respuesta de Mercado Pago para diagnosticar, sin datos sensibles */
function resumenRespuesta(result, extra = {}) {
    const b = result.body || {};
    const e = Array.isArray(b.errors) ? b.errors[0] : null;
    return {
        ...extra,
        ...(b.id ? { orderId: b.id } : {}),
        ...(b.status ? { estado: b.status } : {}),
        ...(Array.isArray(b?.data?.terminals) ? { terminales: b.data.terminals.length } : {}),
        ...(e ? { codigo: e.code || null, error: e.message || null, detalles: e.details || null } : {}),
        ...(!e && result.status >= 400 ? { error: b.message || b.error || null } : {})
    };
}

/** ¿La cuenta administra SaikiTeck? (functions/.env: SAITECK_ADMIN_UIDS) */
function esAdminSaikiTeck(uid) {
    return paquetes.leerAdmins(process.env.SAITECK_ADMIN_UIDS).has(uid);
}

/** V 1.7: las cuentas que administran SaikiTeck tienen el plan Pro sin activarlo a mano */
async function asegurarPlanPro(cuentaRef) {
    if (!planes.esAccesoTotal(await cuentaRef.get())) await cuentaRef.set({ accesoTotal: true }, { merge: true });
}

/**
 * Panel y paquetes: la cuenta debe administrar SaikiTeck y el perfil en uso ser
 * administrador con NIP vigente (un empleado de esa cuenta no entra).
 */
function administracionAutorizada(usuario, res) {
    if (!esAdminSaikiTeck(usuario.uid)) {
        res.status(403).json({ ok: false, codigo: 'sin-permiso', error: 'Esta acción es solo para la administración de SaikiTeck' });
        return false;
    }
    if (!nip.adminVigente(usuario, Date.now())) {
        res.status(403).json({ ok: false, codigo: 'nip-vencido', error: 'Verifica tu NIP de administrador para continuar' });
        return false;
    }
    return true;
}

/**
 * V 1.7.4: cobrar con tarjeta viene en el Pro y la Licencia completa; el Básico
 * necesita el complemento, que se activa desde el Panel SaikiTeck. Responde y
 * devuelve false si la cuenta no lo tiene.
 */
async function cobroConTarjetaContratado(uid, res) {
    const raiz = await admin.firestore().collection('users').doc(uid).get();
    if (planes.accesoVencido(raiz.data(), Date.now())) {
        res.status(403).json({ codigo: 'cuenta-vencida', error: 'Tu periodo de uso de SaikiTeck terminó. Renuévalo para volver a cobrar.' });
        return false;
    }
    if (planes.cobroConTarjetaDeDocumento(raiz)) return true;
    res.status(403).json({
        codigo: 'sin-complemento',
        error: 'El plan Básico no incluye el cobro con tarjeta. Pide a SaikiTeck que active el complemento.'
    });
    return false;
}

function soloPost(req, res) {
    if (req.method === 'OPTIONS') { res.status(204).send(''); return false; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return false; }
    return true;
}

// ═══════════════════════════════════════════════════════════════════════════════
// FUNCIÓN: mpPoint
// Proxy para la API de Mercado Pago Point con el token DEL USUARIO que llama.
// El frontend envía: { method, path, body, idempotencyKey, permitirEnTerminal }
//
// Paths permitidos (validacion.js):
//   GET  /terminals/v1/list          PATCH /terminals/v1/setup
//   POST /v1/orders                  GET   /v1/orders/:id
//   POST /v1/orders/:id/cancel       POST  /v1/orders/:id/events (simulación, solo prueba)
//
// Cada order creada queda en mpOrdenes/{id} con su dueño: nadie consulta ni
// cancela una order de otro usuario.
// ═══════════════════════════════════════════════════════════════════════════════
exports.mpPoint = onRequest(
    {
        cors: true,
        region: 'us-central1',
        secrets: ['MERCADOPAGO_ACCESS_TOKEN', ...SECRETOS_OAUTH]
    },
    async (req, res) => {
        if (!soloPost(req, res)) return;
        const usuario = await usuarioAutenticado(req, res);
        if (!usuario) return;
        const uid = usuario.uid;

        const solicitud = validarSolicitud(req.body);
        if (!solicitud.ok) {
            res.status(400).json({ error: solicitud.error });
            return;
        }
        const { method, path, body, idempotencyKey, cancelarEnTerminal } = solicitud;

        try {
            // Solo lo que inicia un cobro o prepara una terminal: consultar o cancelar
            // uno que ya está en marcha sigue funcionando aunque falte el complemento
            if (((method === 'POST' && path === '/v1/orders') || method === 'PATCH')
                && !await cobroConTarjetaContratado(uid, res)) {
                await registrar(uid, 'api', 'aviso', `${method} ${rutaSinQuery(path)} bloqueado: periodo de uso vencido o plan Básico sin el complemento de cobro con tarjeta`);
                return;
            }

            // Token: primero la cuenta conectada por OAuth; si no, el global de transición
            let conexion = null;
            try {
                conexion = await cuentas.tokenDeUsuario(uid);
            } catch (err) {
                console.error('[mpPoint] No se pudo leer la conexión de', uid, err.message);
            }
            const legado = !conexion && puedeUsarTokenLegado(uid);
            if (!conexion && !legado) {
                await registrar(uid, 'api', 'aviso', `${method} ${rutaSinQuery(path)} bloqueado: cuenta de Mercado Pago no conectada`);
                res.status(409).json({
                    codigo: 'cuenta-no-conectada',
                    error: 'Conecta tu cuenta de Mercado Pago en Configuración → Terminales para cobrar con terminal.'
                });
                return;
            }
            let token = conexion ? conexion.token : tokenLegado();

            // Una order registrada solo la consulta o cancela su dueño
            const orderId = orderIdDePath(path);
            if (orderId) {
                const dueno = await ordenes.duenoDeOrden(orderId);
                if (dueno && dueno !== uid) {
                    res.status(403).json({ error: 'Esta order no pertenece a tu cuenta' });
                    return;
                }
            }

            const llamar = () => mpRequest({ method, path, body, token, idempotencyKey, cancelarEnTerminal });
            const inicio = Date.now();
            let result = await llamar();

            // Token rechazado: se renueva una vez y se reintenta
            if (result.status === 401 && conexion) {
                await registrar(uid, 'api', 'aviso', 'Mercado Pago rechazó el token: se intenta renovar');
                const renovado = await cuentas.tokenDeUsuario(uid, { forzarRenovacion: true });
                if (renovado && renovado.token !== token) {
                    token = renovado.token;
                    result = await llamar();
                }
                if (result.status === 401) await cuentas.marcarEstado(uid, 'vencida', 'token-rechazado');
            }

            // Registro: todos los errores y toda operación que cambia algo. Las
            // consultas periódicas exitosas no, para no llenarlo de ruido.
            if (result.status >= 400 || method !== 'GET' || path.startsWith('/terminals/')) {
                await registrar(uid, 'api', result.status >= 400 ? 'error' : 'ok',
                    `${method} ${rutaSinQuery(path)} → ${result.status}`,
                    resumenRespuesta(result, { ms: Date.now() - inicio, cuenta: legado ? 'token global (transición)' : 'cuenta conectada' }));
            }

            // Registro de la order (dueño) y su último estado conocido
            if (result.status < 400 && result.body?.id) {
                try {
                    if (method === 'POST' && path === '/v1/orders') {
                        await ordenes.registrarOrden(uid, result.body, { legado });
                    } else if (orderId) {
                        await ordenes.actualizarOrden(orderId, result.body);
                    }
                } catch (err) {
                    console.error('[mpPoint] No se pudo registrar la order:', err.message);
                }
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
            await registrar(uid, 'api', 'error', `${method} ${rutaSinQuery(path)}: ${err.esTiempoAgotado ? 'Mercado Pago no respondió a tiempo' : 'error interno'}`,
                { error: err.message });
            res.status(err.esTiempoAgotado ? 504 : 500).json({
                error: err.esTiempoAgotado
                    ? 'Mercado Pago no respondió a tiempo'
                    : 'Error interno al comunicarse con Mercado Pago'
            });
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// OAUTH: conectar y desconectar la cuenta de Mercado Pago del negocio
// Solo un administrador con NIP verificado (claims vigentes) puede hacerlo.
// ═══════════════════════════════════════════════════════════════════════════════
exports.mpOAuthIniciar = onRequest(
    { cors: true, region: 'us-central1', secrets: SECRETOS_OAUTH },
    async (req, res) => {
        if (!soloPost(req, res)) return;
        const usuario = await usuarioAutenticado(req, res);
        if (!usuario) return;

        if (!nip.adminVigente(usuario, Date.now())) {
            res.status(403).json({ codigo: 'sin-permiso', error: 'Solo un administrador verificado con NIP puede conectar Mercado Pago' });
            return;
        }
        const faltan = cuentas.faltaConfiguracion();
        if (faltan.length) {
            await registrar(usuario.uid, 'oauth', 'error', 'Falta configurar el servidor', { faltan });
            res.status(503).json({ codigo: 'sin-configurar', error: 'La conexión con Mercado Pago aún no está configurada en el servidor' });
            return;
        }
        try {
            if (!await cobroConTarjetaContratado(usuario.uid, res)) return;
            const url = await cuentas.iniciarConexion(usuario.uid);
            await registrar(usuario.uid, 'oauth', 'info', 'Se envió al administrador a autorizar en Mercado Pago',
                { redirectUri: cuentas.config().redirectUri });
            res.status(200).json({ url });
        } catch (err) {
            console.error('[mpOAuthIniciar] Error:', err);
            await registrar(usuario.uid, 'oauth', 'error', 'No se pudo iniciar la conexión', { error: err.message });
            res.status(500).json({ error: 'No se pudo iniciar la conexión con Mercado Pago' });
        }
    }
);

/**
 * Redirect URL registrada en la aplicación de Mercado Pago. firebase.json la
 * publica como https://saiteck-pos-db907.web.app/mp/oauth/callback
 */
exports.mpOAuthCallback = onRequest(
    { region: 'us-central1', secrets: SECRETOS_OAUTH },
    async (req, res) => {
        const { appUrl } = cuentas.config();
        const volver = (params) => {
            res.set('Cache-Control', 'no-store');
            res.redirect(302, `${appUrl}/?${new URLSearchParams(params).toString()}`);
        };

        if (req.method !== 'GET') { res.status(405).send('Method not allowed'); return; }

        const retorno = validarRetorno(req.query);
        if (!retorno.ok) {
            console.warn('[mpOAuthCallback] Retorno inválido:', retorno.motivo, req.query?.error || '');
            volver({ mp: 'error', motivo: retorno.motivo });
            return;
        }

        try {
            const resultado = await cuentas.completarConexion(retorno.code, retorno.state);
            if (!resultado.ok) {
                await registrar(resultado.uid || null, 'oauth', 'error', `La conexión no se completó: ${resultado.motivo}`);
                volver({ mp: 'error', motivo: resultado.motivo });
                return;
            }
            await registrar(resultado.uid, 'oauth', 'ok', 'Cuenta de Mercado Pago conectada', { cuentaMP: resultado.mpUserId });
            volver({ mp: 'conectada' });
        } catch (err) {
            console.error('[mpOAuthCallback] Error:', err);
            volver({ mp: 'error', motivo: 'interno' });
        }
    }
);

exports.mpOAuthDesconectar = onRequest(
    { cors: true, region: 'us-central1' },
    async (req, res) => {
        if (!soloPost(req, res)) return;
        const usuario = await usuarioAutenticado(req, res);
        if (!usuario) return;

        if (!nip.adminVigente(usuario, Date.now())) {
            res.status(403).json({ codigo: 'sin-permiso', error: 'Solo un administrador verificado con NIP puede desconectar Mercado Pago' });
            return;
        }
        try {
            await cuentas.desconectar(usuario.uid, 'usuario');
            await registrar(usuario.uid, 'oauth', 'info', 'Un administrador desconectó la cuenta de Mercado Pago');
            res.status(200).json({ ok: true });
        } catch (err) {
            console.error('[mpOAuthDesconectar] Error:', err);
            res.status(500).json({ error: 'No se pudo desconectar la cuenta' });
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// WEBHOOKS
// URL a configurar en Tus integraciones → Webhooks → Modo productivo:
//   https://us-central1-saiteck-pos-db907.cloudfunctions.net/mpWebhook
// Eventos: "Order (Mercado Pago)" y "Vinculación de aplicaciones" (mp-connect).
//
// Se valida la firma, se guarda el aviso y se responde 200 de inmediato
// (MP espera respuesta en menos de 22 s). El procesamiento ocurre en
// procesarNotificacionMP, que Firestore reintenta si falla.
// ═══════════════════════════════════════════════════════════════════════════════
exports.mpWebhook = onRequest(
    { region: 'us-central1', secrets: ['MP_WEBHOOK_SECRET'] },
    async (req, res) => {
        if (req.method !== 'POST') { res.status(405).send(''); return; }

        const dataIdQuery = req.query['data.id'] ?? req.query?.data?.id ?? req.body?.data?.id ?? '';
        const firma = validarFirma({
            xSignature:   req.get('x-signature'),
            xRequestId:   req.get('x-request-id'),
            dataId:       String(dataIdQuery),
            secreto:      process.env.MP_WEBHOOK_SECRET,
            toleranciaMs: Number(process.env.MP_WEBHOOK_TOLERANCIA_MS) || 0
        });
        if (!firma.ok) {
            console.warn('[mpWebhook] Firma rechazada:', firma.motivo);
            res.status(401).send('');
            return;
        }

        const n = ordenes.leerNotificacion(req.body, req.query);
        console.log('[mpWebhook] Recibido:', JSON.stringify({ tipo: n.tipo, accion: n.accion, dataId: n.dataId, cuentaMP: n.mpUserId, ok: n.ok }));
        if (!n.ok) {
            // Firmada pero sin datos útiles: se confirma para que MP no la reenvíe
            console.warn('[mpWebhook] Notificación ignorada:', n.motivo);
            res.status(200).send('');
            return;
        }

        try {
            const id = ordenes.idDeNotificacion(n, req.get('x-request-id'));
            await admin.firestore().collection('mpNotificaciones').doc(id).create({
                ...n,
                recibidaEn: admin.firestore.FieldValue.serverTimestamp(),
                procesada: false
            });
        } catch (err) {
            // ALREADY_EXISTS (6): reintento de un aviso ya guardado
            if (err.code !== 6) {
                console.error('[mpWebhook] No se pudo guardar:', err);
                res.status(500).send('');
                return;
            }
        }
        res.status(200).send('');
    }
);

exports.procesarNotificacionMP = onDocumentCreated(
    {
        document: 'mpNotificaciones/{id}',
        region: 'us-central1',
        retry: true,
        secrets: ['MERCADOPAGO_ACCESS_TOKEN', ...SECRETOS_OAUTH]
    },
    async (event) => {
        const snap = event.data;
        if (!snap) return;
        const n = snap.data();

        // Un aviso viejo que sigue fallando deja de reintentarse tras 24 h
        const recibida = snap.createTime?.toMillis?.() || Date.now();
        if (Date.now() - recibida > 24 * 60 * 60 * 1000) {
            await snap.ref.update({ procesada: true, resultado: 'descartada por antigüedad' });
            return;
        }

        const resultado = await ordenes.procesarNotificacion(n, tokenLegado);
        await snap.ref.update({
            procesada: true,
            resultado,
            procesadaEn: admin.firestore.FieldValue.serverTimestamp()
        });
    }
);

exports.mpRenovarTokens = onSchedule(
    {
        schedule: 'every day 03:30',
        timeZone: 'America/Mexico_City',
        region: 'us-central1',
        secrets: SECRETOS_OAUTH
    },
    async () => {
        const r = await cuentas.renovarProximasAVencer();
        console.log(`[mpRenovarTokens] Revisadas ${r.revisadas}, renovadas ${r.renovadas}`);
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
//               o el propio perfil con su NIP actual. Si lo asigna otra persona
//               queda como temporal: 'verificar' responde nipTemporal y la app
//               pide al dueño del perfil crear el suyo.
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

/**
 * ¿El plan de la cuenta deja usar este perfil? Básico: principal + 1 usuario
 * adicional; Pro: principal + 3; Licencia completa: principal + 5;
 * más los usuariosExtra de la cuenta. Cuenta los perfiles reales, así que también
 * frena altas que se salten la pantalla. Lee dentro de la transacción.
 */
async function perfilFueraDePlan(tx, base, perfilId, perfil) {
    if (perfilId === nip.ID_PRINCIPAL) return false;
    const [raiz, perfilesSnap] = await Promise.all([tx.get(base), tx.get(base.collection('perfiles'))]);
    const plan = planes.planDeDocumento(raiz);
    const perfiles = perfilesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    return !planes.perfilesHabilitados(perfiles, plan).has(perfilId);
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

                if (await perfilFueraDePlan(tx, base, perfilId, perfil)) {
                    return { ok: false, codigo: 'fuera-de-plan',
                        error: 'Tu plan no incluye más usuarios. Mejora tu plan o elimina otro usuario.' };
                }

                if (accion === 'verificar') {
                    const r = await evaluarNip(seg, perfil, solicitud.nip, ahora);
                    if (r.estado === 'sin-nip') {
                        if (perfilId !== nip.ID_PRINCIPAL) return { ok: false, codigo: 'sin-nip' };
                        // Se borró su hash en la consola: la app le pedirá crear otro al recargar
                        tx.update(perfilRef, { nipConfigurado: false });
                        return { ok: false, codigo: 'nip-reiniciado' };
                    }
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
                    return { ok: true, perfil, nipTemporal: seg.nipTemporal === true };
                }

                // accion === 'guardar'
                const sinNip = !seg.hash && (perfil.nip === undefined || perfil.nip === null);
                let autorizado = false;

                // La app lo creyó sin NIP porque solo se borró nipConfigurado. El hash
                // manda: no se pisa el NIP anterior y se corrige la marca del perfil.
                if (!sinNip && perfilId === nip.ID_PRINCIPAL && !solicitud.nipActual && perfil.nipConfigurado !== true) {
                    tx.update(perfilRef, { nipConfigurado: true });
                    return { ok: false, codigo: 'ya-tiene-nip',
                        error: 'Tu cuenta ya tenía un NIP y sigue siendo el mismo.' };
                }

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
                tx.set(segRef, {
                    ...registro, fallos: 0, rondas: 0, bloqueadoHasta: 0, actualizadoEn: marca(),
                    nipTemporal: nip.asignadoPorOtro(perfilId, token)
                });
                tx.update(perfilRef, perfil.nip !== undefined
                    ? { nip: Delete(), nipConfigurado: true }
                    : { nipConfigurado: true });
                return { ok: true };
            });

            if (!resultado.ok) {
                const estado = ['sin-permiso', 'fuera-de-plan'].includes(resultado.codigo) ? 403
                             : resultado.codigo === 'perfil-inexistente' ? 404 : 200;
                res.status(estado).json(resultado);
                return;
            }

            if (accion === 'guardar') {
                res.status(200).json({ ok: true });
                return;
            }

            // NIP correcto: el token de la cuenta pasa a llevar el rol y permisos del perfil
            const administraSaikiTeck = esAdminSaikiTeck(uid);
            if (administraSaikiTeck) await asegurarPlanPro(base);
            const raiz = await base.get();
            const claims = nip.calcularClaims(perfilId, resultado.perfil, planes.planDeDocumento(raiz), Date.now());
            await admin.auth().setCustomUserClaims(uid, claims);

            res.status(200).json({
                ok: true,
                perfil: datosPublicosPerfil(perfilId, resultado.perfil),
                vigenteHasta: claims.perfilHasta,
                ...(resultado.nipTemporal ? { nipTemporal: true } : {}),
                ...(administraSaikiTeck ? { administraSaiTeck: true } : {})
            });
        } catch (err) {
            console.error('[nipPerfil] Error:', err);
            res.status(500).json({ ok: false, error: 'Error interno al verificar el NIP' });
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// FUNCIÓN: paquetesProductos (V 1.1)
// Paquetes de productos que SaikiTeck vende con claves de un solo uso (paquetes.js).
//
//   canjear          { clave }  administrador de la cuenta con sesión vigente (NIP).
//                    Marca la clave como usada y copia la lista a
//                    users/{uid}/paquetesCanjeados/{huella}. Repetir el canje
//                    con la misma cuenta devuelve la misma lista (no la gasta dos veces).
//   soyAdmin         ¿La cuenta administra SaikiTeck? Si es así asegura su plan Pro y
//                    dice cuántas solicitudes y pagos hay pendientes.
//   validarLista, crearPaquete, listarPaquetes, activarPaquete,
//   generarClaves, listarClaves, anularClave
//                    Solo cuentas en SAITECK_ADMIN_UIDS (functions/.env).
// ═══════════════════════════════════════════════════════════════════════════════
const { FieldValue } = require('firebase-admin/firestore');

function milis(fecha) {
    return fecha && typeof fecha.toMillis === 'function' ? fecha.toMillis() : null;
}

async function canjearClavePaquete(db, uid, clave) {
    const marca = FieldValue.serverTimestamp;
    const huella = paquetes.huellaClave(clave);
    const claveRef = db.collection('clavesCanje').doc(huella);
    const intentosRef = db.collection('canjeIntentos').doc(uid);
    const canjeRef = db.collection('users').doc(uid).collection('paquetesCanjeados').doc(huella);

    return db.runTransaction(async tx => {
        const ahora = Date.now();
        const [claveSnap, intentosSnap, canjeSnap] = await tx.getAll(claveRef, intentosRef, canjeRef);
        const bloqueo = paquetes.bloqueoCanje(intentosSnap.exists ? intentosSnap.data() : null, ahora);
        if (bloqueo.bloqueado) {
            return { ok: false, codigo: 'bloqueado', error: `Demasiadas claves incorrectas. Intenta de nuevo en ${bloqueo.minutos} min.` };
        }
        const fallo = (codigo, error) => {
            tx.set(intentosRef, paquetes.registrarFalloCanje(intentosSnap.exists ? intentosSnap.data() : null, ahora));
            return { ok: false, codigo, error };
        };
        if (!claveSnap.exists) return fallo('clave-inexistente', 'La clave no existe. Revisa que esté bien escrita.');
        const c = claveSnap.data();
        if (c.estado === 'anulada') return fallo('clave-anulada', 'Esta clave fue cancelada. Contacta a SaikiTeck.');
        if (c.estado === 'canjeada') {
            if (c.canjeadaPor === uid && canjeSnap.exists) return { ok: true, id: huella, repetido: true };
            return fallo('clave-usada', 'Esta clave ya se usó.');
        }

        const paqueteSnap = await tx.get(db.collection('paquetesProductos').doc(c.paqueteId));
        if (!paqueteSnap.exists) return { ok: false, codigo: 'paquete-inexistente', error: 'El paquete de esta clave ya no existe. Contacta a SaikiTeck.' };
        const p = paqueteSnap.data();
        // B-05: desactivar un paquete también detiene sus claves ya vendidas. La
        // clave NO se gasta ni cuenta como intento: al reactivarlo vuelve a servir.
        if (p.activo === false) {
            return { ok: false, codigo: 'paquete-desactivado', error: 'Este paquete está en pausa por el momento. Tu clave sigue siendo válida: inténtalo más tarde o contacta a SaikiTeck.' };
        }

        tx.update(claveRef, { estado: 'canjeada', canjeadaPor: uid, canjeadaEn: marca() });
        tx.set(canjeRef, {
            paqueteId:   c.paqueteId,
            nombre:      p.nombre,
            descripcion: p.descripcion || '',
            productos:   p.productos,
            total:       p.productos.length,
            sufijo:      c.sufijo,
            estado:      'pendiente',
            canjeadoEn:  marca()
        });
        if (intentosSnap.exists) tx.delete(intentosRef);
        return { ok: true, id: huella, repetido: false };
    });
}

exports.paquetesProductos = onRequest(
    { cors: true, region: 'us-central1' },
    async (req, res) => {
        if (!soloPost(req, res)) return;
        const usuario = await usuarioAutenticado(req, res);
        if (!usuario) return;
        const uid = usuario.uid;

        const s = paquetes.validarSolicitud(req.body);
        if (!s.ok) { res.status(400).json(s); return; }

        const db = admin.firestore();
        const marca = FieldValue.serverTimestamp;

        try {
            if (s.accion === 'canjear') {
                if (!nip.adminVigente(usuario, Date.now())) {
                    res.status(403).json({ ok: false, codigo: 'sin-permiso', error: 'Solo un administrador puede canjear paquetes. Verifica tu NIP.' });
                    return;
                }
                const r = await canjearClavePaquete(db, uid, s.clave);
                res.status(r.ok ? 200 : (r.codigo === 'bloqueado' ? 429 : 200)).json(r);
                return;
            }

            if (s.accion === 'soyAdmin') {
                if (!esAdminSaikiTeck(uid)) { res.status(200).json({ ok: true, admin: false }); return; }
                // Aquí y no solo en nipPerfil: con un único perfil la app entra sin pedir el NIP
                await asegurarPlanPro(db.collection('users').doc(uid));
                res.status(200).json({ ok: true, admin: true, ...await panel.pendientes(db) });
                return;
            }

            if (!administracionAutorizada(usuario, res)) return;

            if (s.accion === 'validarLista') {
                const r = paquetes.parsearLista(s.lista);
                res.status(200).json({ ok: true, total: r.productos.length, muestra: r.productos.slice(0, 20), errores: r.errores.slice(0, 50), totalErrores: r.errores.length, avisos: r.avisos.slice(0, 50) });
                return;
            }

            if (s.accion === 'crearPaquete') {
                const r = paquetes.parsearLista(s.lista);
                if (r.errores.length) {
                    res.status(200).json({ ok: false, codigo: 'lista-con-errores', error: `La lista tiene ${r.errores.length} error(es)`, errores: r.errores.slice(0, 50) });
                    return;
                }
                const ref = db.collection('paquetesProductos').doc();
                await ref.set({
                    nombre: s.nombre, descripcion: s.descripcion, productos: r.productos,
                    total: r.productos.length, activo: true, creadoPor: uid, creadoEn: marca()
                });
                await panel.anotar(db, usuario, `Creó el paquete «${s.nombre}» con ${r.productos.length} productos`);
                res.status(200).json({ ok: true, id: ref.id, total: r.productos.length });
                return;
            }

            if (s.accion === 'listarPaquetes') {
                const snap = await db.collection('paquetesProductos').orderBy('creadoEn', 'desc').limit(200).get();
                const lista = await Promise.all(snap.docs.map(async d => {
                    const x = d.data();
                    const claves = await db.collection('clavesCanje').where('paqueteId', '==', d.id).select('estado').get();
                    const cuenta = { disponible: 0, canjeada: 0, anulada: 0 };
                    claves.forEach(k => { cuenta[k.data().estado] = (cuenta[k.data().estado] || 0) + 1; });
                    return { id: d.id, nombre: x.nombre, descripcion: x.descripcion || '', total: x.total,
                             activo: x.activo !== false, creadoEn: milis(x.creadoEn), claves: cuenta };
                }));
                res.status(200).json({ ok: true, paquetes: lista });
                return;
            }

            if (s.accion === 'activarPaquete') {
                const ref = db.collection('paquetesProductos').doc(s.paqueteId);
                const paquete = await ref.get();
                if (!paquete.exists) { res.status(404).json({ ok: false, error: 'Paquete no encontrado' }); return; }
                await ref.update({ activo: s.activo });
                await panel.anotar(db, usuario, `${s.activo ? 'Activó' : 'Desactivó'} el paquete «${paquete.data().nombre}»`);
                res.status(200).json({ ok: true });
                return;
            }

            if (s.accion === 'generarClaves') {
                const paqSnap = await db.collection('paquetesProductos').doc(s.paqueteId).get();
                if (!paqSnap.exists) { res.status(404).json({ ok: false, error: 'Paquete no encontrado' }); return; }
                if (paqSnap.data().activo === false) { res.status(409).json({ ok: false, error: 'El paquete está desactivado' }); return; }
                const lote = db.batch();
                const loteId = `L${Date.now()}`;
                const claves = [];
                const usadas = new Set();
                while (claves.length < s.cantidad) {
                    const clave = paquetes.generarClave();
                    const norm = paquetes.normalizarClave(clave);
                    const huella = paquetes.huellaClave(norm);
                    if (usadas.has(huella)) continue;
                    usadas.add(huella);
                    // create() falla si por azar la huella ya existiera: nunca se pisa una clave
                    lote.create(db.collection('clavesCanje').doc(huella), {
                        paqueteId: s.paqueteId, paqueteNombre: paqSnap.data().nombre,
                        sufijo: paquetes.sufijoClave(norm), estado: 'disponible',
                        lote: loteId, nota: s.nota, creadaPor: uid, creadaEn: marca()
                    });
                    claves.push(clave);
                }
                await lote.commit();
                await panel.anotar(db, usuario, `Generó ${claves.length} clave(s) del paquete «${paqSnap.data().nombre}»${s.nota ? ` (${s.nota})` : ''}`);
                res.status(200).json({ ok: true, claves, lote: loteId, paquete: paqSnap.data().nombre });
                return;
            }

            if (s.accion === 'listarClaves') {
                const snap = await db.collection('clavesCanje').where('paqueteId', '==', s.paqueteId).get();
                const claves = snap.docs.map(d => {
                    const x = d.data();
                    return { id: d.id, sufijo: x.sufijo, estado: x.estado, lote: x.lote, nota: x.nota || '',
                             creadaEn: milis(x.creadaEn), canjeadaEn: milis(x.canjeadaEn), canjeadaPor: x.canjeadaPor || null };
                }).sort((a, b) => (b.creadaEn || 0) - (a.creadaEn || 0));
                res.status(200).json({ ok: true, claves });
                return;
            }

            if (s.accion === 'anularClave') {
                const ref = db.collection('clavesCanje').doc(s.id);
                const r = await db.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) return { ok: false, error: 'Clave no encontrada' };
                    if (snap.data().estado !== 'disponible') return { ok: false, error: 'Solo se anulan claves sin usar' };
                    tx.update(ref, { estado: 'anulada', anuladaEn: marca() });
                    return { ok: true, clave: snap.data() };
                });
                if (r.ok) await panel.anotar(db, usuario, `Anuló la clave SAI-…-${r.clave.sufijo} del paquete «${r.clave.paqueteNombre}»`);
                delete r.clave;
                res.status(200).json(r);
                return;
            }
        } catch (err) {
            console.error('[paquetesProductos] Error:', s.accion, err);
            res.status(500).json({ ok: false, error: 'Error interno. Intenta de nuevo.' });
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// FUNCIÓN: panelSaiTeck (V 1.7)
// Clientes, pagos, licencias permanentes y solicitudes de la página de ventas
// (panel.js). Todo es solo para SAITECK_ADMIN_UIDS con NIP de administrador
// vigente, salvo:
//   canjearLicencia  { clave }  administrador de cualquier cuenta: activa su
//                    licencia permanente con una clave de un solo uso.
//   aceptarTerminos  { version, claveCambiada }  cualquier cuenta con sesión.
// ═══════════════════════════════════════════════════════════════════════════════
exports.panelSaiTeck = onRequest(
    { cors: true, region: 'us-central1' },
    async (req, res) => {
        if (!soloPost(req, res)) return;
        const usuario = await usuarioAutenticado(req, res);
        if (!usuario) return;

        const s = panelDatos.validarPanel(req.body);
        if (!s.ok) { res.status(400).json(s); return; }

        if (s.accion === 'canjearLicencia') {
            // Una cuenta bloqueada no llega a la pantalla del NIP: puede activarla con su sesión
            const bloqueada = async () => planes.accesoVencido(
                (await admin.firestore().collection('users').doc(usuario.uid).get()).data(), Date.now());
            if (!nip.adminVigente(usuario, Date.now()) && !await bloqueada()) {
                res.status(403).json({ ok: false, codigo: 'sin-permiso', error: 'Solo un administrador puede activar la licencia. Verifica tu NIP.' });
                return;
            }
        } else if (s.accion !== 'aceptarTerminos' && !administracionAutorizada(usuario, res)) return;

        try {
            const r = await panel.ejecutar({ db: admin.firestore(), auth: admin.auth() }, s, usuario,
                paquetes.leerAdmins(process.env.SAITECK_ADMIN_UIDS));
            res.status(r.codigo === 'bloqueado' ? 429 : 200).json(r);
        } catch (err) {
            console.error('[panelSaiTeck] Error:', s.accion, err);
            res.status(500).json({ ok: false, codigo: 'interno', error: 'Error interno. Intenta de nuevo.' });
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// FUNCIÓN: solicitudLanding (V 1.7)
// Formulario público de la página de ventas. firebase.json la publica en el
// mismo sitio como /api/solicitud, por eso no necesita CORS. Pocas instancias y
// un tope diario (panelDatos.js) limitan el costo de un ataque.
// ═══════════════════════════════════════════════════════════════════════════════
exports.solicitudLanding = onRequest(
    { cors: false, region: 'us-central1', maxInstances: 2 },
    async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (!soloPost(req, res)) return;
        const s = panelDatos.validarFormulario(req.body);
        if (!s.ok) { res.status(400).json(s); return; }
        // Al bot se le responde igual que a una persona, para que no lo intente de otra forma
        if (s.bot) { res.status(200).json({ ok: true }); return; }
        try {
            const r = await panel.recibirSolicitud({ db: admin.firestore() }, s, panelDatos.conexionesDe(req));
            res.status(r.ok ? 200 : 429).json(r);
        } catch (err) {
            console.error('[solicitudLanding] Error:', err);
            res.status(500).json({ ok: false, codigo: 'interno', error: 'No se pudo enviar. Intenta de nuevo o escríbenos por WhatsApp.' });
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// FUNCIONES: avisosEquipo y enviarAvisos (V 1.10)
// Notificaciones al celular del dueño (avisos.js).
//   clave, leer, quitar   cualquier perfil de la cuenta
//   guardar, probar       administrador con NIP vigente: el aviso lleva ganancias
// ═══════════════════════════════════════════════════════════════════════════════
exports.avisosEquipo = onRequest(
    { cors: true, region: 'us-central1' },
    async (req, res) => {
        if (!soloPost(req, res)) return;
        const usuario = await usuarioAutenticado(req, res);
        if (!usuario) return;
        const s = avisos.validarAvisos(req.body);
        if (!s.ok) { res.status(400).json(s); return; }
        if (['guardar', 'probar'].includes(s.accion) && !nip.adminVigente(usuario, Date.now())) {
            res.status(403).json({ ok: false, codigo: 'nip-vencido', error: 'Verifica tu NIP de administrador para continuar' });
            return;
        }
        try {
            res.status(200).json(await avisos.ejecutar({ db: admin.firestore() }, s, usuario));
        } catch (err) {
            console.error('[avisosEquipo] Error:', s.accion, err?.statusCode || '', err);
            res.status(500).json({ ok: false, codigo: 'interno', error: 'Error interno. Intenta de nuevo.' });
        }
    }
);

exports.enviarAvisos = onSchedule(
    { schedule: '0 * * * *', timeZone: 'America/Mexico_City', region: 'us-central1', timeoutSeconds: 540, maxInstances: 1 },
    async () => {
        const r = await avisos.enviarPendientes({ db: admin.firestore() });
        console.log(`[enviarAvisos] Equipos ${r.equipos}, avisos ${r.enviados}, fallidos ${r.fallidos}`);
    }
);
