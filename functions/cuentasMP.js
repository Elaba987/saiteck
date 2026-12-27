// cuentasMP.js - Conexión de cada negocio de SaikiTeck con SU cuenta de Mercado Pago.
//
// Datos (todos escritos solo por el servidor; firestore.rules los cierra a clientes):
//   mpConexiones/{uid}        Tokens CIFRADOS, ID de la cuenta MP, vencimiento
//   mpCuentas/{mpUserId}      Usuario de SaikiTeck que conectó esa cuenta (uno solo)
//   mpOAuthEstados/{state}    Intento de conexión en curso (PKCE), vive 10 min
//   users/{uid}/mercadoPago/conexion   Estado visible para la app (solo lectura)

const admin = require('firebase-admin');
const oauth = require('./oauth');
const { cifrar, descifrar, leerLlave } = require('./cifrado');
const { mpRequest } = require('./httpMP');
const { registrar } = require('./registroMP');

const APP_URL_DEFAULT = 'https://saiteck-pos-db907.web.app';

/** Configuración: secretos (Secret Manager) y parámetros (functions/.env) */
function config() {
    const appUrl = (process.env.MP_APP_URL || APP_URL_DEFAULT).replace(/\/+$/, '');
    return {
        clientId:     process.env.MP_CLIENT_ID || '',
        clientSecret: process.env.MP_CLIENT_SECRET || '',
        appUrl,
        redirectUri:  process.env.MP_REDIRECT_URI || `${appUrl}/mp/oauth/callback`,
        testToken:    String(process.env.MP_OAUTH_TEST_TOKEN || '').toLowerCase() === 'true'
    };
}

function faltaConfiguracion() {
    const c = config();
    const faltan = [];
    if (!c.clientId) faltan.push('MP_CLIENT_ID');
    if (!c.clientSecret) faltan.push('MP_CLIENT_SECRET');
    if (!process.env.MP_TOKEN_KEY) faltan.push('MP_TOKEN_KEY');
    return faltan;
}

const db = () => admin.firestore();
const marca = () => admin.firestore.FieldValue.serverTimestamp();
const refConexion = (uid) => db().collection('mpConexiones').doc(uid);
const refCuenta   = (mpUserId) => db().collection('mpCuentas').doc(String(mpUserId));
const refEstado   = (uid) => db().collection('users').doc(uid).collection('mercadoPago').doc('conexion');

// ─── INICIO DEL FLUJO ─────────────────────────────────────────────────────

async function iniciarConexion(uid) {
    const c = config();
    const state = oauth.generarState();
    const { verifier, challenge } = oauth.generarPkce();
    const llave = leerLlave(process.env.MP_TOKEN_KEY);

    await db().collection('mpOAuthEstados').doc(state).set({
        uid,
        verifier: cifrar(verifier, llave),
        expiraEn: Date.now() + oauth.VIGENCIA_STATE_MS,
        creadoEn: marca()
    });

    return oauth.urlAutorizacion({ clientId: c.clientId, redirectUri: c.redirectUri, state, challenge });
}

/**
 * Consume el state (una sola vez) y canjea el code.
 * @returns {{ok: true, uid, mpUserId} | {ok: false, motivo, uid?}}
 */
async function completarConexion(code, state) {
    const c = config();
    const llave = leerLlave(process.env.MP_TOKEN_KEY);
    const refState = db().collection('mpOAuthEstados').doc(state);

    // El state se borra al leerlo: un code o un enlace reusado no sirve dos veces
    const intento = await db().runTransaction(async tx => {
        const snap = await tx.get(refState);
        if (!snap.exists) return null;
        tx.delete(refState);
        return snap.data();
    });
    if (!intento) return { ok: false, motivo: 'state-desconocido' };
    if (Number(intento.expiraEn) < Date.now()) return { ok: false, motivo: 'state-vencido', uid: intento.uid };

    const resp = await mpRequest({
        method: 'POST',
        path:   '/oauth/token',
        body:   oauth.cuerpoCanje({
            clientId: c.clientId, clientSecret: c.clientSecret, code,
            redirectUri: c.redirectUri, verifier: descifrar(intento.verifier, llave),
            testToken: c.testToken
        })
    });
    const token = oauth.leerRespuestaToken(resp.body);
    if (resp.status >= 400 || !token.ok) {
        await registrar(intento.uid, 'oauth', 'error', `Mercado Pago rechazó el canje del código (${resp.status})`,
            { respuesta: resp.body?.message || resp.body?.error || null, causa: resp.body?.cause || null });
        return { ok: false, motivo: 'canje-rechazado', uid: intento.uid };
    }

    const resultado = await guardarConexion(intento.uid, token, llave);
    return resultado.ok ? { ok: true, uid: intento.uid, mpUserId: token.mpUserId } : { ...resultado, uid: intento.uid };
}

/** Una cuenta de Mercado Pago se conecta a un solo usuario de SaikiTeck */
async function guardarConexion(uid, token, llave) {
    return db().runTransaction(async tx => {
        const [cuentaSnap, conexionSnap] = await tx.getAll(refCuenta(token.mpUserId), refConexion(uid));
        if (cuentaSnap.exists && cuentaSnap.data().uid !== uid) {
            return { ok: false, motivo: 'cuenta-en-uso' };
        }
        // Si este usuario tenía conectada otra cuenta de MP, se libera
        const anterior = conexionSnap.exists ? conexionSnap.data().mpUserId : null;
        if (anterior && anterior !== token.mpUserId) tx.delete(refCuenta(anterior));

        tx.set(refConexion(uid), {
            mpUserId:     token.mpUserId,
            accessToken:  cifrar(token.accessToken, llave),
            refreshToken: token.refreshToken ? cifrar(token.refreshToken, llave) : null,
            venceEn:      token.venceEn,
            liveMode:     token.liveMode,
            scope:        token.scope,
            conectadaEn:  marca(),
            actualizadoEn: marca()
        });
        tx.set(refCuenta(token.mpUserId), { uid, conectadaEn: marca() });
        tx.set(refEstado(uid), {
            estado:   'conectada',
            mpUserId: token.mpUserId,
            liveMode: token.liveMode,
            venceEn:  token.venceEn,
            motivo:   null,
            actualizadoEn: marca()
        });
        return { ok: true };
    });
}

// ─── USO DEL TOKEN ────────────────────────────────────────────────────────

/**
 * Access Token vigente del usuario, renovándolo si está por vencer.
 * @returns {Promise<{token, mpUserId} | null>} null si no hay cuenta conectada
 */
async function tokenDeUsuario(uid, { forzarRenovacion = false } = {}) {
    const snap = await refConexion(uid).get();
    if (!snap.exists) return null;
    const conexion = snap.data();
    const llave = leerLlave(process.env.MP_TOKEN_KEY);

    if (forzarRenovacion || oauth.necesitaRenovar(conexion.venceEn)) {
        const renovado = await renovarConexion(uid, conexion, llave);
        if (renovado) return { token: renovado, mpUserId: conexion.mpUserId };
        // No se pudo renovar: mientras no venza, se sigue usando el actual
        if (Number(conexion.venceEn) <= Date.now()) return null;
    }
    return { token: descifrar(conexion.accessToken, llave), mpUserId: conexion.mpUserId };
}

/** @returns {Promise<string|null>} el access token nuevo, o null si falló */
async function renovarConexion(uid, conexion, llave = leerLlave(process.env.MP_TOKEN_KEY)) {
    const c = config();
    if (!conexion.refreshToken) return null;
    let resp;
    try {
        resp = await mpRequest({
            method: 'POST',
            path:   '/oauth/token',
            body:   oauth.cuerpoRenovacion({
                clientId: c.clientId, clientSecret: c.clientSecret,
                refreshToken: descifrar(conexion.refreshToken, llave)
            })
        });
    } catch (err) {
        await registrar(uid, 'token', 'error', 'Error de red al renovar la autorización', { error: err.message });
        return null;
    }
    const token = oauth.leerRespuestaToken(resp.body);
    if (resp.status >= 400 || !token.ok) {
        await registrar(uid, 'token', 'error', `Mercado Pago rechazó la renovación (${resp.status})`,
            { respuesta: resp.body?.message || resp.body?.error || null });
        // 400/401: el refresh token ya no sirve (revocado o vencido)
        if ([400, 401, 403].includes(resp.status) && Number(conexion.venceEn) <= Date.now()) {
            await marcarEstado(uid, 'vencida', 'renovacion-rechazada');
        }
        return null;
    }
    await refConexion(uid).update({
        accessToken:  cifrar(token.accessToken, llave),
        refreshToken: token.refreshToken ? cifrar(token.refreshToken, llave) : conexion.refreshToken,
        venceEn:      token.venceEn,
        actualizadoEn: marca()
    });
    await refEstado(uid).set({ estado: 'conectada', venceEn: token.venceEn, motivo: null, actualizadoEn: marca() }, { merge: true });
    await registrar(uid, 'token', 'ok', 'Autorización renovada', { vence: new Date(token.venceEn).toISOString() });
    return token.accessToken;
}

/** Renueva todas las conexiones que vencen pronto (tarea programada) */
async function renovarProximasAVencer() {
    const limite = Date.now() + oauth.RENOVAR_ANTES_MS;
    const snap = await db().collection('mpConexiones').where('venceEn', '<', limite).get();
    let renovadas = 0;
    for (const doc of snap.docs) {
        if (await renovarConexion(doc.id, doc.data())) renovadas++;
    }
    return { revisadas: snap.size, renovadas };
}

// ─── DESCONEXIÓN ──────────────────────────────────────────────────────────

/** Borra los tokens del usuario. motivo: 'usuario' | 'revocada-en-mp' */
async function desconectar(uid, motivo) {
    await db().runTransaction(async tx => {
        const snap = await tx.get(refConexion(uid));
        if (snap.exists) {
            const mpUserId = snap.data().mpUserId;
            const cuenta = mpUserId ? await tx.get(refCuenta(mpUserId)) : null;
            if (cuenta?.exists && cuenta.data().uid === uid) tx.delete(refCuenta(mpUserId));
            tx.delete(refConexion(uid));
        }
        tx.set(refEstado(uid), { estado: 'desconectada', motivo, actualizadoEn: marca() }, { merge: true });
    });
}

async function uidDeCuentaMP(mpUserId) {
    if (!mpUserId) return null;
    const snap = await refCuenta(mpUserId).get();
    return snap.exists ? snap.data().uid : null;
}

function marcarEstado(uid, estado, motivo) {
    return refEstado(uid).set({ estado, motivo, actualizadoEn: marca() }, { merge: true });
}

module.exports = {
    config, faltaConfiguracion, iniciarConexion, completarConexion,
    tokenDeUsuario, renovarConexion, renovarProximasAVencer,
    desconectar, uidDeCuentaMP, marcarEstado
};
