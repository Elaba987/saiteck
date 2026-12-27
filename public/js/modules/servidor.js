// servidor.js - Llamadas a las Cloud Functions de SaikiTeck con la sesión de la cuenta.

import { StorageManager } from './storage.js';
import { mensajeDeError } from './errores.js';

const URL_BASE = 'https://us-central1-saiteck-pos-db907.cloudfunctions.net/';
const TIEMPO_SERVIDOR_MS = 30000;

/**
 * POST a una Cloud Function. Nunca lanza: devuelve siempre { ok, ... } y, si
 * falla, un `error` listo para mostrar.
 * @param {string} funcion  nombre de la función ("panelSaiTeck")
 * @param {object} cuerpo   { accion, ... }
 * @param {string} codigo   código de error de soporte (errores.js)
 */
export async function llamarFuncion(funcion, cuerpo, codigo) {
    if (!window.currentUser) return { ok: false, error: 'No hay sesión iniciada' };
    if (!StorageManager.hayRed()) return { ok: false, error: 'Necesitas conexión a internet' };
    const controlador = new AbortController();
    const temporizador = setTimeout(() => controlador.abort(), TIEMPO_SERVIDOR_MS);
    try {
        const idToken = await window.currentUser.getIdToken();
        const r = await fetch(URL_BASE + funcion, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
            body: JSON.stringify(cuerpo),
            signal: controlador.signal
        });
        let datos = {};
        try { datos = await r.json(); } catch (_) { /* sin cuerpo */ }
        if (!r.ok && datos.ok === undefined) datos.ok = false;
        if (!datos.ok && !datos.error) {
            datos.error = mensajeDeError(codigo, 'El servidor no respondió bien. Intenta de nuevo en unos minutos.', { status: r.status });
        }
        return datos;
    } catch (error) {
        return { ok: false, error: mensajeDeError(codigo, 'No se pudo contactar al servidor. Revisa tu conexión.', error?.name === 'AbortError' ? { sinConexion: true } : error) };
    } finally {
        clearTimeout(temporizador);
    }
}

/**
 * Igual, para acciones de la administración de SaikiTeck: si la sesión del NIP
 * venció, lo pide y repite la llamada una vez.
 */
export async function llamarComoAdministracion(usuarios, funcion, cuerpo, codigo) {
    const r = await llamarFuncion(funcion, cuerpo, codigo);
    if (r.codigo !== 'nip-vencido') return r;
    const auth = await usuarios.asegurarAdministrador('usar el Panel SaikiTeck');
    if (!auth.ok) return { ok: false, codigo: 'nip-vencido', error: auth.message };
    return llamarFuncion(funcion, cuerpo, codigo);
}
