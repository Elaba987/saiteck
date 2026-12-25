// planes.js - Planes de suscripción (servidor). Copia de
// public/js/modules/planes.js: test/planes.test.js falla si dejan de coincidir.
//
// El plan de la cuenta lo marcan tres campos de users/{uid}: accesoTotal (false =
// Básico, true = Pro), licenciaCompleta (true = Licencia completa, basta por sí sola) y
// usuariosExtra (número de usuarios comprados aparte, se suman a los del plan).

const PERMISOS_BASICO = [
    'dashboard',
    'productos',
    'productos_crear',
    'productos_editar',
    'productos_eliminar',
    'ventas',
    'ventas_devolver',
    'caja',
    'clientes',
    'reportes',
    'reportes_ventas',
    'configuracion',
    'configuracion_colores'
];

const PERMISOS_PRO = [
    ...PERMISOS_BASICO,
    'proveedores',
    'proveedores_crear',
    'proveedores_editar',
    'proveedores_eliminar',
    'reportes_generar',
    'pedidos',
    'pedidos_gestionar',
    'pedidos_reportes'
];

const PLANES = {
    basico: { id: 'basico', nombre: 'Básico', usuariosAdicionales: 1, permisos: PERMISOS_BASICO },
    pro:    { id: 'pro',    nombre: 'Pro',    usuariosAdicionales: 3, permisos: PERMISOS_PRO },
    // Todo lo del Pro; 5 usuarios adicionales: los 3 del Pro + 2 de regalo
    completa: { id: 'completa', nombre: 'Licencia completa', usuariosAdicionales: 5, permisos: PERMISOS_PRO }
};

/** Tope de usuarios extra por cuenta: frena un error de captura en la consola */
const USUARIOS_EXTRA_MAXIMO = 50;

/** `usuariosExtra` de la cuenta como entero de 0 a USUARIOS_EXTRA_MAXIMO (acepta "2" como texto) */
function leerUsuariosExtra(valor) {
    if (typeof valor !== 'number' && typeof valor !== 'string') return 0;
    const n = Math.floor(Number(valor));
    return n > 0 ? Math.min(n, USUARIOS_EXTRA_MAXIMO) : 0;
}

function planDeCuenta(accesoTotal, licenciaCompleta = false, usuariosExtra = 0) {
    const plan = licenciaCompleta === true ? PLANES.completa
               : accesoTotal === true ? PLANES.pro : PLANES.basico;
    const extra = leerUsuariosExtra(usuariosExtra);
    return extra === 0 ? plan : { ...plan, usuariosExtra: extra, usuariosAdicionales: plan.usuariosAdicionales + extra };
}

/** Plan según el documento users/{uid} (snapshot del Admin SDK; si no existe, Básico) */
function planDeDocumento(raiz) {
    const datos = raiz.exists ? raiz.data() : {};
    return planDeCuenta(datos.accesoTotal, datos.licenciaCompleta, datos.usuariosExtra);
}

/** ¿La cuenta ya tiene todas las funciones (Pro o Licencia completa)? */
function esAccesoTotal(raiz) {
    return planDeDocumento(raiz).id !== 'basico';
}

function milisegundos(fecha) {
    if (!fecha) return 0;
    if (typeof fecha.toMillis === 'function') return fecha.toMillis();
    if (typeof fecha.seconds === 'number') return fecha.seconds * 1000;
    const n = new Date(fecha).getTime();
    return Number.isFinite(n) ? n : 0;
}

/** Igual que en el navegador: principal + los primeros usuarios adicionales por fecha de alta */
function perfilesHabilitados(perfiles, plan) {
    const secundarios = perfiles
        .filter(p => !p.esPrincipal)
        .sort((a, b) => (milisegundos(a.createdAt) - milisegundos(b.createdAt))
            || String(a.id).localeCompare(String(b.id)));
    return new Set([
        ...perfiles.filter(p => p.esPrincipal).map(p => p.id),
        ...secundarios.slice(0, plan.usuariosAdicionales).map(p => p.id)
    ]);
}

module.exports = {
    PERMISOS_BASICO, PERMISOS_PRO, PLANES, USUARIOS_EXTRA_MAXIMO,
    planDeCuenta, planDeDocumento, esAccesoTotal, perfilesHabilitados
};
