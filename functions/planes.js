// planes.js - Planes de suscripción (servidor). Copia de
// public/js/modules/planes.js: test/planes.test.js falla si dejan de coincidir.
//
// El plan de la cuenta lo marcan dos campos de users/{uid}: accesoTotal (false =
// Básico, true = Pro) y licenciaCompleta (true = Licencia completa, basta por sí sola).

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

function planDeCuenta(accesoTotal, licenciaCompleta = false) {
    if (licenciaCompleta === true) return PLANES.completa;
    return accesoTotal === true ? PLANES.pro : PLANES.basico;
}

/** Plan según el documento users/{uid} (snapshot del Admin SDK; si no existe, Básico) */
function planDeDocumento(raiz) {
    const datos = raiz.exists ? raiz.data() : {};
    return planDeCuenta(datos.accesoTotal, datos.licenciaCompleta);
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

module.exports = { PERMISOS_BASICO, PERMISOS_PRO, PLANES, planDeCuenta, planDeDocumento, perfilesHabilitados };
