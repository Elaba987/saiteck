// planes.js - Planes de suscripción (servidor). Copia de
// public/js/modules/planes.js: test/planes.test.js falla si dejan de coincidir.
//
// El plan de la cuenta lo marca users/{uid}.accesoTotal (false = Básico, true = Pro).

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
    pro:    { id: 'pro',    nombre: 'Pro',    usuariosAdicionales: 3, permisos: PERMISOS_PRO }
};

function planDeCuenta(accesoTotal) {
    return accesoTotal === true ? PLANES.pro : PLANES.basico;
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

module.exports = { PERMISOS_BASICO, PERMISOS_PRO, PLANES, planDeCuenta, perfilesHabilitados };
