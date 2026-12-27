// planes.js - Planes de SaikiTeck: Básico, Pro y Licencia completa
//
// Un solo lugar para lo que incluye cada plan. El plan de la cuenta lo marcan
// estos campos de users/{uid}, que solo se cambian desde el Panel SaikiTeck, con una
// clave de licencia o en la consola de Firebase:
//   accesoTotal:      false = Básico, true = Pro
//   licenciaCompleta: true  = Licencia completa (pago único, sin vencimiento).
//                     Basta por sí sola, sea cual sea accesoTotal.
//   usuariosExtra:    número de usuarios comprados aparte; se suman a los que
//                     incluye el plan (cualquiera de los tres).
//   complementoTarjeta: true = un Básico que paga aparte el cobro con tarjeta.
//                     El Pro y la Licencia completa ya lo incluyen.
//   accesoHasta:      'YYYY-MM-DD', último día con acceso (prueba o periodo pagado).
//                     Sin este campo la cuenta no vence.
//   enPrueba:         true = está en su prueba gratis.
//
// Las mismas listas viven en functions/planes.js (servidor). Una prueba
// (functions/test/planes.test.js) falla si dejan de coincidir.

/** Básico: Dashboard, Productos, Realizar venta, Reportes (solo tickets y reporte de ventas), Configuración */
export const PERMISOS_BASICO = [
    'dashboard',
    'productos',
    'productos_crear',
    'productos_editar',
    'productos_eliminar',
    'mercancia_recibir',
    'costos',
    'ventas',
    'ventas_devolver',
    'caja',
    'clientes',
    'registros_anular',
    'reportes',
    'reportes_ventas',
    'configuracion',
    'configuracion_colores'
];

/** Pro: todo el sistema */
export const PERMISOS_PRO = [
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

export const PLANES = {
    basico: {
        id: 'basico',
        nombre: 'Básico',
        usuariosAdicionales: 1,
        resumen: 'Dashboard, Productos, Ventas, Reportes de ventas y tickets y Configuración',
        permisos: PERMISOS_BASICO
    },
    pro: {
        id: 'pro',
        nombre: 'Pro',
        usuariosAdicionales: 3,
        resumen: 'Acceso total: proveedores, pedidos, reportes avanzados y auditoría',
        permisos: PERMISOS_PRO
    },
    // Todo lo del Pro; 5 usuarios adicionales: los 3 del Pro + 2 de regalo
    completa: {
        id: 'completa',
        nombre: 'Licencia completa',
        usuariosAdicionales: 5,
        resumen: 'Acceso total permanente: todo lo del plan Pro, sin mensualidad',
        permisos: PERMISOS_PRO
    }
};

/**
 * Versión de la lista de permisos con la que se guardó un perfil (`permisosV`).
 * La 2 (V 1.7.4) separó tres permisos que antes venían dentro de otros:
 * registros_anular, mercancia_recibir y costos.
 */
export const VERSION_PERMISOS = 2;

/**
 * Permisos asignados a un empleado, en la lista vigente. Un perfil guardado antes
 * de la versión 2 conserva lo que ya podía hacer; ver costos y utilidad es lo
 * único que el dueño tiene que autorizar. Al volver a guardarlo mandan sus casillas.
 */
export function permisosAsignados(perfil) {
    const conLista = Array.isArray(perfil.permisos) && perfil.permisos.length > 0;
    if (conLista && Number(perfil.permisosV) >= VERSION_PERMISOS) return perfil.permisos;
    let previos = [];
    if (conLista) previos = perfil.permisos;
    else if (typeof perfil.accesoTotal === 'boolean') previos = perfil.accesoTotal ? PERMISOS_PRO : PERMISOS_BASICO;
    const lista = new Set(previos);
    lista.delete('costos');
    if (lista.has('productos_eliminar')) lista.add('registros_anular');
    if (lista.has('productos_editar') || lista.has('pedidos_gestionar')) lista.add('mercancia_recibir');
    return [...lista];
}

/**
 * ¿La cuenta puede cobrar con tarjeta (Mercado Pago)? El Pro y la Licencia completa
 * lo incluyen; el Básico solo con el complemento (complementoTarjeta en users/{uid}).
 */
export function incluyeCobroConTarjeta(plan, complementoTarjeta) {
    return plan.id !== 'basico' || complementoTarjeta === true;
}

/** Tope de usuarios extra por cuenta: frena un error de captura en la consola */
const USUARIOS_EXTRA_MAXIMO = 50;

/** `usuariosExtra` de la cuenta como entero de 0 a USUARIOS_EXTRA_MAXIMO (acepta "2" como texto) */
function leerUsuariosExtra(valor) {
    if (typeof valor !== 'number' && typeof valor !== 'string') return 0;
    const n = Math.floor(Number(valor));
    return n > 0 ? Math.min(n, USUARIOS_EXTRA_MAXIMO) : 0;
}

/** Plan de la cuenta a partir de los campos de users/{uid}, con sus usuarios extra ya sumados */
export function planDeCuenta(accesoTotal, licenciaCompleta = false, usuariosExtra = 0) {
    const plan = licenciaCompleta === true ? PLANES.completa
               : accesoTotal === true ? PLANES.pro : PLANES.basico;
    const extra = leerUsuariosExtra(usuariosExtra);
    return extra === 0 ? plan : { ...plan, usuariosExtra: extra, usuariosAdicionales: plan.usuariosAdicionales + extra };
}

function milisegundos(fecha) {
    if (!fecha) return 0;
    if (typeof fecha.toMillis === 'function') return fecha.toMillis();
    if (typeof fecha.seconds === 'number') return fecha.seconds * 1000;
    const n = new Date(fecha).getTime();
    return Number.isFinite(n) ? n : 0;
}

/**
 * Ids de los perfiles que el plan deja usar: el principal y los primeros
 * usuarios adicionales por fecha de alta. Si una cuenta Pro baja a Básico,
 * los perfiles más nuevos quedan pausados (no se borran) hasta que vuelva a
 * Pro o el administrador elimine otros.
 */
export function perfilesHabilitados(perfiles, plan) {
    // W-03: hay un solo principal. Otro perfil marcado así cuenta como adicional.
    const principal = perfiles.find(p => p.id === 'principal') || perfiles.find(p => p.esPrincipal);
    const secundarios = perfiles
        .filter(p => p !== principal)
        .sort((a, b) => (milisegundos(a.createdAt) - milisegundos(b.createdAt))
            || String(a.id).localeCompare(String(b.id)));
    return new Set([
        ...(principal ? [principal.id] : []),
        ...secundarios.slice(0, plan.usuariosAdicionales).map(p => p.id)
    ]);
}

// ── Vencimiento del acceso (V 1.8) ──
// users/{uid}.accesoHasta: 'YYYY-MM-DD', último día con acceso. Sin ese campo (o
// null) la cuenta no vence: así siguen las que existían antes. La licencia
// permanente nunca vence. firestore.rules hace la misma cuenta, con unos días de
// margen para que lleguen las ventas hechas sin internet.

export const DIAS_PRUEBA = 15;
/** Días que se conservan los datos después de bloquear una cuenta (Términos, 9.2 y 15.3) */
export const DIAS_CONSERVACION = 90;

/**
 * Momento en que se bloquea una cuenta: las 4:00 a. m. (centro de México) del día
 * siguiente, para no cortar a una tienda que cierra después de medianoche.
 * @returns {number|null} milisegundos, o null si la fecha no es válida
 */
export function corteDeAcceso(accesoHasta) {
    if (typeof accesoHasta !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(accesoHasta)) return null;
    const dia = Date.parse(`${accesoHasta}T00:00:00Z`);
    return Number.isNaN(dia) ? null : dia + 34 * 3600 * 1000;   // 24 h del día + 4 h + 6 h de diferencia con UTC
}

/** ¿Terminó la prueba o el periodo pagado? `cuenta` = campos de users/{uid} */
export function accesoVencido(cuenta, ahora) {
    if (!cuenta || cuenta.licenciaCompleta === true) return false;
    const corte = corteDeAcceso(cuenta.accesoHasta);
    return corte !== null && ahora >= corte;
}

/** Lo que ve una tienda en Básico que intenta cobrar con tarjeta sin el complemento */
export const MENSAJE_SIN_COMPLEMENTO = 'Tu plan Básico no incluye el cobro con tarjeta. Pide a SaikiTeck que active el complemento de Mercado Pago ($89 al mes) o cambia al plan Pro.';
