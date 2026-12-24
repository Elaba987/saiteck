// nip.js - Lógica del NIP de perfiles (K-05). Funciones sin dependencias de
// Firebase para poder probarlas por separado.
//
// El NIP de 4 dígitos tiene solo 10 000 combinaciones: lo que lo protege es
//   1) que el hash NUNCA sale del servidor (users/{uid}/seguridad/{perfilId},
//      cerrado a los clientes por firestore.rules), y
//   2) el bloqueo por intentos que se aplica AQUÍ, no en el navegador.

const crypto = require('crypto');
const { promisify } = require('util');

const pbkdf2 = promisify(crypto.pbkdf2);

const ITERACIONES   = 120000;
const LONGITUD_HASH = 32;
const ALGORITMO     = 'sha256';

const MAX_INTENTOS      = 5;
const BLOQUEO_BASE_MS   = 30000;
const BLOQUEO_MAXIMO_MS = 15 * 60 * 1000;
const VIGENCIA_CLAIMS_MS = 8 * 60 * 60 * 1000;

const ACCIONES = ['verificar', 'guardar', 'eliminar'];
const ID_PRINCIPAL = 'principal';
const ID_PERFIL = /^[A-Za-z0-9_-]{1,64}$/;

// Techo de permisos de cada plan (Básico / Pro): ver planes.js
const { PERMISOS_BASICO, PERMISOS_PRO, planDeCuenta } = require('./planes');

function nipValido(nip) {
    return typeof nip === 'string' && /^\d{4}$/.test(nip);
}

/** @returns {{ok: true, ...} | {ok: false, error: string}} */
function validarSolicitudNip(datos) {
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) {
        return { ok: false, error: 'Solicitud vacía o con formato inválido' };
    }
    const { accion, perfilId, nip, nipActual } = datos;
    if (!ACCIONES.includes(accion)) return { ok: false, error: 'Acción no permitida' };
    if (typeof perfilId !== 'string' || !ID_PERFIL.test(perfilId)) {
        return { ok: false, error: 'Perfil inválido' };
    }
    if ((accion === 'verificar' || accion === 'guardar') && !nipValido(nip)) {
        return { ok: false, error: 'El NIP debe tener exactamente 4 dígitos' };
    }
    if (nipActual !== undefined && nipActual !== null && !nipValido(nipActual)) {
        return { ok: false, error: 'El NIP actual debe tener exactamente 4 dígitos' };
    }
    return { ok: true, accion, perfilId, nip, nipActual: nipActual ?? null };
}

async function hashearNIP(nip, saltHex) {
    const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
    const hash = await pbkdf2(String(nip), salt, ITERACIONES, LONGITUD_HASH, ALGORITMO);
    return {
        salt: salt.toString('hex'),
        hash: hash.toString('hex'),
        iteraciones: ITERACIONES,
        algoritmo: ALGORITMO
    };
}

async function coincideConHash(nip, registro) {
    if (!registro?.hash || !registro?.salt) return false;
    const salt = Buffer.from(registro.salt, 'hex');
    const esperado = Buffer.from(registro.hash, 'hex');
    const calculado = await pbkdf2(
        String(nip), salt, registro.iteraciones || ITERACIONES, esperado.length, registro.algoritmo || ALGORITMO);
    return calculado.length === esperado.length && crypto.timingSafeEqual(calculado, esperado);
}

/** Comparación en tiempo constante (NIP en texto plano de cuentas antiguas) */
function coincideConTextoPlano(nip, guardado) {
    const a = Buffer.from(String(nip));
    const b = Buffer.from(String(guardado ?? ''));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Segundos que faltan para poder volver a intentar (0 = libre) */
function segundosDeBloqueo(seguridad, ahora) {
    const hasta = Number(seguridad?.bloqueadoHasta) || 0;
    return Math.max(0, Math.ceil((hasta - ahora) / 1000));
}

/**
 * Estado de intentos tras un fallo. Cada ronda de 5 fallos duplica el bloqueo
 * (30 s, 60 s, 2 min… hasta 15 min).
 */
function registrarFallo(seguridad, ahora) {
    const fallos = (Number(seguridad?.fallos) || 0) + 1;
    const rondas = Number(seguridad?.rondas) || 0;
    if (fallos < MAX_INTENTOS) return { fallos, rondas, bloqueadoHasta: 0 };
    const espera = Math.min(BLOQUEO_BASE_MS * 2 ** rondas, BLOQUEO_MAXIMO_MS);
    return { fallos: 0, rondas: rondas + 1, bloqueadoHasta: ahora + espera };
}

/** Permisos efectivos del perfil: lo asignado, acotado al plan de la cuenta */
function permisosEfectivos(perfil, accesoTotal) {
    const techo = planDeCuenta(accesoTotal).permisos;
    if (perfil.rol === 'administrador' || perfil.esPrincipal) return techo;
    let asignados = [];
    if (Array.isArray(perfil.permisos) && perfil.permisos.length > 0) asignados = perfil.permisos;
    else if (typeof perfil.accesoTotal === 'boolean') {
        asignados = perfil.accesoTotal ? PERMISOS_PRO : PERMISOS_BASICO;
    }
    return asignados.filter(p => techo.includes(p));
}

/**
 * Claims que firestore.rules exige para las acciones sensibles. Viajan en un
 * token de sesión del DISPOSITIVO donde se ingresó el NIP (emitirSesionPerfil)
 * y caducan a las 8 h.
 */
function calcularClaims(perfilId, perfil, accesoTotal, ahora) {
    const permisos = permisosEfectivos(perfil, accesoTotal);
    const esAdmin = perfil.rol === 'administrador' || perfil.esPrincipal === true;
    return {
        perfilId,
        perfilRol:    esAdmin ? 'administrador' : 'empleado',
        perfilHasta:  ahora + VIGENCIA_CLAIMS_MS,
        pEditar:      permisos.includes('productos_editar'),
        pEliminar:    permisos.includes('productos_eliminar'),
        pProveedores: permisos.includes('proveedores_eliminar')
    };
}

/**
 * Entrega los claims del perfil SOLO al dispositivo que verificó el NIP
 * (auditoría A-07). Antes se guardaban en la cuenta de Firebase, que comparten
 * todos los equipos: cuando el dueño ingresaba su NIP en uno, los demás
 * heredaban sus permisos hasta 8 horas.
 *
 * El token propio (createCustomToken) usa el MISMO uid, así que los datos no se
 * mueven; sus claims son de esa sesión y no se ven en otros dispositivos. Los
 * claims que la versión anterior dejó en la cuenta se borran.
 *
 * Firmarlo exige el permiso iam.serviceAccounts.signBlob en la cuenta de
 * servicio de las funciones (ver DESPLIEGUE.md).
 * Si falta, se usa el modo anterior para no dejar al dueño sin acceso, y queda
 * un error en los logs.
 *
 * @param {import('firebase-admin/auth').Auth} auth
 * @returns {Promise<string|null>} token para signInWithCustomToken, o null si se usó el modo anterior
 */
async function emitirSesionPerfil(auth, uid, claims, registrar = console.error) {
    let token;
    try {
        token = await auth.createCustomToken(uid, claims);
    } catch (error) {
        registrar('[nipPerfil] A-07: no se pudo firmar la sesión por dispositivo; los permisos quedan en la CUENTA. ' +
            'Da el rol «Creador de tokens de cuenta de servicio» a la cuenta de servicio de las funciones.', error);
        await auth.setCustomUserClaims(uid, claims);
        return null;
    }
    const cuenta = await auth.getUser(uid);
    if (cuenta.customClaims && Object.keys(cuenta.customClaims).length > 0) {
        await auth.setCustomUserClaims(uid, null);
    }
    return token;
}

/** ¿Los claims del token corresponden a un administrador con sesión vigente? */
function adminVigente(token, ahora) {
    return token?.perfilRol === 'administrador' && Number(token?.perfilHasta) > ahora;
}

module.exports = {
    ITERACIONES, MAX_INTENTOS, ID_PRINCIPAL, VIGENCIA_CLAIMS_MS,
    nipValido, validarSolicitudNip, hashearNIP, coincideConHash, coincideConTextoPlano,
    segundosDeBloqueo, registrarFallo, permisosEfectivos, calcularClaims, emitirSesionPerfil, adminVigente
};
