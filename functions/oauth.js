// oauth.js - Piezas puras del flujo OAuth (Authorization Code + PKCE) de Mercado Pago.
// Documentación: https://www.mercadopago.com.mx/developers/es/docs/security/oauth
//
// Flujo:
//  1. mpOAuthIniciar genera state + code_verifier y devuelve la URL de autorización.
//  2. El dueño del negocio autoriza en Mercado Pago.
//  3. Mercado Pago redirige a la Redirect URL con ?code=...&state=...
//  4. mpOAuthCallback canjea el code en POST /oauth/token (code válido 10 min).
//  5. El access_token dura 180 días; se renueva con grant_type=refresh_token.

const crypto = require('crypto');

const URL_AUTORIZACION = 'https://auth.mercadopago.com/authorization';
const VIGENCIA_STATE_MS = 10 * 60 * 1000;           // igual que el code de MP
const RENOVAR_ANTES_MS  = 30 * 24 * 60 * 60 * 1000; // renovar 30 días antes de vencer

const base64url = (buffer) => buffer.toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Identificador único por intento; también es la llave del documento en mpOAuthEstados */
function generarState() {
    return base64url(crypto.randomBytes(32));
}

/** PKCE S256: verifier de 43-128 caracteres y su challenge */
function generarPkce() {
    const verifier  = base64url(crypto.randomBytes(48)); // 64 caracteres
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
    return { verifier, challenge };
}

function urlAutorizacion({ clientId, redirectUri, state, challenge }) {
    const params = new URLSearchParams({
        client_id:             clientId,
        response_type:         'code',
        platform_id:           'mp',
        state,
        redirect_uri:          redirectUri,
        code_challenge:        challenge,
        code_challenge_method: 'S256'
    });
    return `${URL_AUTORIZACION}?${params.toString()}`;
}

/** Cuerpo de POST /oauth/token para canjear el code */
function cuerpoCanje({ clientId, clientSecret, code, redirectUri, verifier, testToken = false }) {
    const cuerpo = {
        client_id:     clientId,
        client_secret: clientSecret,
        grant_type:    'authorization_code',
        code,
        redirect_uri:  redirectUri,
        code_verifier: verifier
    };
    if (testToken) cuerpo.test_token = 'true';
    return cuerpo;
}

/** Cuerpo de POST /oauth/token para renovar */
function cuerpoRenovacion({ clientId, clientSecret, refreshToken }) {
    return {
        client_id:     clientId,
        client_secret: clientSecret,
        grant_type:    'refresh_token',
        refresh_token: refreshToken
    };
}

/**
 * Valida la respuesta de /oauth/token.
 * @returns {{ok: true, accessToken, refreshToken, mpUserId, venceEn, liveMode, scope} | {ok: false, error}}
 */
function leerRespuestaToken(body, ahora = Date.now()) {
    if (!body || typeof body !== 'object' || !body.access_token || !body.user_id) {
        return { ok: false, error: body?.message || body?.error || 'Respuesta de token inválida' };
    }
    const segundos = Number(body.expires_in) || 15552000; // 180 días por omisión
    return {
        ok: true,
        accessToken:  String(body.access_token),
        refreshToken: body.refresh_token ? String(body.refresh_token) : null,
        mpUserId:     String(body.user_id),
        venceEn:      ahora + segundos * 1000,
        liveMode:     body.live_mode === true,
        scope:        body.scope ? String(body.scope) : ''
    };
}

/** Parámetros del regreso de Mercado Pago a la Redirect URL */
function validarRetorno(query) {
    const code  = typeof query?.code === 'string' ? query.code : '';
    const state = typeof query?.state === 'string' ? query.state : '';
    if (query?.error) return { ok: false, motivo: 'rechazada' };
    if (!state || !/^[A-Za-z0-9_-]{20,128}$/.test(state)) return { ok: false, motivo: 'state-invalido' };
    if (!code || code.length > 512) return { ok: false, motivo: 'sin-code' };
    return { ok: true, code, state };
}

function necesitaRenovar(venceEn, ahora = Date.now()) {
    return Number(venceEn || 0) - ahora < RENOVAR_ANTES_MS;
}

module.exports = {
    URL_AUTORIZACION, VIGENCIA_STATE_MS, RENOVAR_ANTES_MS,
    generarState, generarPkce, urlAutorizacion, cuerpoCanje, cuerpoRenovacion,
    leerRespuestaToken, validarRetorno, necesitaRenovar
};
