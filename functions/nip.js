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
// V-08: los permisos verificados viven en el token de la cuenta y, al quitar un
// permiso, borrar un perfil o bajar de plan, siguen activos hasta que caducan.
// Se reduce la ventana de 8 h a 2 h para acortar ese margen tras un despido.
// Es un equilibrio seguridad/comodidad (el administrador reingresa el NIP para
// acciones sensibles con más frecuencia); se puede ajustar aquí.
const VIGENCIA_CLAIMS_MS = 2 * 60 * 60 * 1000;

const ACCIONES = ['verificar', 'guardar', 'eliminar'];
const ID_PRINCIPAL = 'principal';
const ID_PERFIL = /^[A-Za-z0-9_-]{1,64}$/;

// Techo de permisos de cada plan (Básico / Pro / Licencia completa): ver planes.js
const { permisosAsignados } = require('./planes');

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
function permisosEfectivos(perfil, plan) {
    const techo = plan.permisos;
    if (perfil.rol === 'administrador' || perfil.esPrincipal) return techo;
    return permisosAsignados(perfil).filter(p => techo.includes(p));
}

/**
 * Claims que firestore.rules exige para las acciones sensibles. Viven en el
 * token de la CUENTA: reflejan al último perfil verificado en cualquier
 * dispositivo y caducan a las 2 h (VIGENCIA_CLAIMS_MS).
 */
function calcularClaims(perfilId, perfil, plan, ahora) {
    const permisos = permisosEfectivos(perfil, plan);
    const esAdmin = perfil.rol === 'administrador' || perfil.esPrincipal === true;
    return {
        perfilId,
        perfilRol:    esAdmin ? 'administrador' : 'empleado',
        perfilHasta:  ahora + VIGENCIA_CLAIMS_MS,
        pEditar:      permisos.includes('productos_editar'),
        pEliminar:    permisos.includes('productos_eliminar'),
        pProveedores: permisos.includes('proveedores_eliminar'),
        pAnular:      permisos.includes('registros_anular'),
        pCrear:       permisos.includes('productos_crear'),
        pRecibir:     permisos.includes('mercancia_recibir'),
        pProvCrear:   permisos.includes('proveedores_crear'),
        pProvEditar:  permisos.includes('proveedores_editar'),
        pPedidos:     permisos.includes('pedidos_gestionar'),
        pColores:     permisos.includes('configuracion_colores')
    };
}

/** ¿Los claims del token corresponden a un administrador con sesión vigente? */
function adminVigente(token, ahora) {
    return token?.perfilRol === 'administrador' && Number(token?.perfilHasta) > ahora;
}

/**
 * ¿El NIP lo asigna alguien distinto al dueño del perfil? Entonces es temporal.
 * El del principal nunca lo asigna otra persona.
 */
function asignadoPorOtro(perfilId, token) {
    return perfilId !== ID_PRINCIPAL && token?.perfilId !== perfilId;
}

module.exports = {
    ITERACIONES, MAX_INTENTOS, ID_PRINCIPAL, VIGENCIA_CLAIMS_MS,
    nipValido, validarSolicitudNip, hashearNIP, coincideConHash, coincideConTextoPlano,
    segundosDeBloqueo, registrarFallo, permisosEfectivos, calcularClaims, adminVigente, asignadoPorOtro
};
