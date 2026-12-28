// errores.js - Códigos de error para soporte (V 1.4)
//
// Cuando algo falla, el usuario ve un mensaje claro y al final un código:
//
//     No se pudo abrir la caja. Verifica tu conexión e intenta de nuevo. (Código CAJ-001-R)
//
// El código tiene dos partes:
//   • OPERACIÓN (CAJ-001): qué se estaba haciendo. Lista completa en CODIGOS.
//   • CAUSA (letra final): por qué falló, según el error técnico. Lista en CAUSAS.
//
// Con el código, soporte sabe qué pantalla y qué operación revisar sin pedir
// capturas de la consola. El detalle técnico se queda solo en la consola del
// navegador (console.error), con el mismo código, para quien depure.
//
// Este archivo no importa nada: lo usan util.js y los módulos sin crear ciclos.

/** Causa técnica → letra que se agrega al código */
export const CAUSAS = {
    R: 'Red: sin internet, servidor sin respuesta o tiempo agotado',
    P: 'Permiso: la sesión expiró, el perfil no tiene permiso o las reglas de seguridad lo rechazaron',
    C: 'Cuota: se alcanzó un límite de uso del servicio (Firebase o Mercado Pago)',
    D: 'Datos: el registro no existe, ya existe o tiene datos que el servidor no acepta',
    X: 'Conflicto: otro dispositivo cambió el mismo dato al mismo tiempo',
    S: 'Servidor: error interno de Firebase, de las Cloud Functions o de Mercado Pago',
    N: 'Navegador: el dispositivo bloqueó la función (cámara, almacenamiento, portapapeles)',
    E: 'Error de la aplicación no clasificado (revisar la consola con el código)'
};

/**
 * Operaciones. Prefijos:
 *   GEN general · SES sesión · PER perfiles y NIP · VEN ventas · CAJ caja ·
 *   CLI clientes y fiado · GAS gastos · PRD productos e inventario ·
 *   PRV proveedores · PED pedidos · REP reportes · CFG configuración ·
 *   MP Mercado Pago · ESC escáner · PAQ paquetes de productos · PNL Panel SaikiTeck · LIC licencia · SYN sincronización
 */
export const CODIGOS = {
    // ── General ──
    'GEN-001': 'Error inesperado de la aplicación (no atrapado por ninguna pantalla)',
    'GEN-002': 'Error inesperado al guardar o leer datos (operación sin código propio)',
    'GEN-003': 'No se pudieron cargar los datos del negocio al entrar con un perfil',

    // ── Sesión ──
    'SES-001': 'No se pudo iniciar sesión (correo o contraseña, o sin conexión)',
    'SES-002': 'No se pudo cerrar la sesión',
    'SES-003': 'No se pudo leer el plan de la cuenta (se usa el último conocido)',
    'SES-004': 'No se pudo limpiar o comprobar la copia local al cerrar sesión (se conserva)',
    'SES-005': 'No se pudo guardar la contraseña nueva o la aceptación de los términos',

    // ── Perfiles y NIP ──
    'PER-001': 'No se pudo validar la autorización con NIP',
    'PER-002': 'No se pudo actualizar el NIP',
    'PER-003': 'No se pudo crear el administrador principal',
    'PER-004': 'No se pudo crear el perfil',
    'PER-005': 'No se pudo actualizar el perfil',
    'PER-006': 'No se pudo eliminar el perfil',
    'PER-007': 'No se pudo cargar la lista de perfiles',
    'PER-008': 'No se pudo verificar el NIP',

    // ── Ventas ──
    'VEN-001': 'No se pudo comprobar el inventario antes de cobrar',
    'VEN-002': 'No se pudo confirmar la venta (el carrito se conserva)',
    'VEN-003': 'No se pudo registrar la devolución',
    'VEN-004': 'Una venta hecha sin conexión fue rechazada al sincronizar',

    // ── Caja ──
    'CAJ-001': 'No se pudo abrir la caja',
    'CAJ-002': 'No se pudo registrar el retiro',
    'CAJ-003': 'No se pudo anular el retiro',
    'CAJ-004': 'No se pudo cerrar la caja (corte)',

    // ── Clientes y fiado ──
    'CLI-001': 'No se pudo registrar el cliente',
    'CLI-002': 'No se pudo actualizar el cliente',
    'CLI-003': 'No se pudo eliminar el cliente',
    'CLI-004': 'No se pudo registrar el abono',
    'CLI-005': 'No se pudo anular el abono',

    // ── Gastos ──
    'GAS-001': 'No se pudo registrar el gasto',
    'GAS-002': 'No se pudo anular el gasto',

    // ── Productos e inventario ──
    'PRD-001': 'No se pudieron crear los códigos de barras',
    'PRD-002': 'No se pudo registrar el producto',
    'PRD-003': 'No se pudo actualizar el producto',
    'PRD-004': 'No se pudo registrar la mercancía (entrada de stock)',
    'PRD-005': 'No se pudieron cargar los productos (importación)',
    'PRD-006': 'No se pudo eliminar el producto',
    'PRD-007': 'No se pudo registrar la baja de mercancía (merma)',

    // ── Proveedores ──
    'PRV-001': 'No se pudo registrar el proveedor',
    'PRV-002': 'No se pudo actualizar el proveedor',
    'PRV-003': 'No se pudo eliminar el proveedor',
    'PRV-004': 'No se pudo marcar la visita del proveedor',
    'PRV-005': 'No se pudo programar la visita del proveedor',
    'PRV-006': 'No se pudo vincular el producto al proveedor',
    'PRV-007': 'No se pudo desvincular el producto del proveedor',
    'PRV-008': 'No se pudo crear la lista frecuente',
    'PRV-009': 'No se pudo actualizar la lista frecuente',
    'PRV-010': 'No se pudo eliminar la lista frecuente',

    // ── Pedidos ──
    'PED-001': 'No se pudo crear el pedido',
    'PED-002': 'No se pudo actualizar el pedido',
    'PED-003': 'No se pudo eliminar el pedido',
    'PED-004': 'No se pudo completar el pedido (no se modificó el pedido ni el stock)',

    // ── Reportes ──
    'REP-001': 'No se pudieron leer los totales diarios del periodo',

    // ── Configuración ──
    'CFG-001': 'No se pudo guardar un ajuste de venta',
    'CFG-002': 'No se pudo guardar la meta de ventas',
    'CFG-003': 'No se pudo guardar el tema o los colores',
    'CFG-004': 'No se pudieron activar, probar o quitar las notificaciones de este equipo',

    // ── Mercado Pago ──
    'MP-001': 'La cuenta de Mercado Pago del negocio no está conectada',
    'MP-002': 'La operación requiere un administrador con NIP verificado',
    'MP-003': 'La conexión con Mercado Pago no está configurada en el servidor',
    'MP-004': 'Sin conexión con el servidor de cobros (Cloud Function)',
    'MP-005': 'No se pudo iniciar la conexión de la cuenta de Mercado Pago',
    'MP-006': 'No se pudo desconectar la cuenta de Mercado Pago',
    'MP-007': 'No se pudo activar el modo PDV de la terminal',
    'MP-008': 'No se pudo enviar el cobro a la terminal',
    'MP-009': 'No se pudo cancelar el cobro en la terminal',
    'MP-010': 'No se pudieron consultar las terminales de la cuenta',
    'MP-011': 'No se pudo registrar la terminal en SaikiTeck',
    'MP-012': 'No se pudo actualizar la terminal en SaikiTeck',
    'MP-013': 'No se pudo eliminar la terminal de SaikiTeck',
    'MP-014': 'El plan Básico no tiene activo el complemento de cobro con tarjeta',
    'MP-400': 'Mercado Pago rechazó la solicitud por datos inválidos',
    'MP-401': 'Mercado Pago rechazó la autorización (hay que volver a conectar la cuenta)',
    'MP-402': 'La sesión de SaikiTeck expiró (volver a iniciar sesión)',
    'MP-403': 'La cuenta de Mercado Pago no tiene permiso para usar Point',
    'MP-404': 'La terminal o el cobro no existen en Mercado Pago',
    'MP-409': 'La terminal ya tiene un cobro pendiente',
    'MP-410': 'Conflicto en Mercado Pago',
    'MP-422': 'Mercado Pago no aceptó los datos del cobro',
    'MP-500': 'Error interno de Mercado Pago o del servidor de cobros',
    'MP-999': 'Respuesta inesperada de Mercado Pago',

    // ── Escáner ──
    'ESC-001': 'Permiso de cámara denegado',
    'ESC-002': 'No se encontró ninguna cámara',
    'ESC-003': 'La cámara está ocupada por otra aplicación',
    'ESC-004': 'No se pudo abrir la cámara',

    // ── Paquetes de productos ──
    'PAQ-001': 'No se pudo contactar al servidor de paquetes',
    'PAQ-002': 'No se pudo marcar el paquete como cargado',
    'PAQ-003': 'No se pudieron leer los paquetes de la cuenta',

    // ── Panel SaikiTeck y licencias ──
    'PNL-001': 'No se pudo contactar al servidor del Panel SaikiTeck',
    'PNL-002': 'No se pudo enviar el correo para cambiar la contraseña',
    'LIC-001': 'No se pudo activar la licencia permanente',

    // ── Sincronización ──
    'SYN-001': 'No se pudo activar el modo sin conexión en este navegador',
    'SYN-002': 'Una escucha de datos en tiempo real se detuvo'
};

/** Letra de causa a partir del error técnico (Firestore, Functions, fetch, navegador) */
export function causaDe(error) {
    if (!error) return 'E';
    if (error.sinConexion) return error.servidor ? 'S' : 'R';
    const codigo  = String(error.code || error.codigo || '').replace(/^(firestore|functions|auth)\//, '');
    const mensaje = String(error.message || '');
    const status  = Number(error.status) || 0;

    if (['unavailable', 'deadline-exceeded', 'network-request-failed', 'cancelled'].includes(codigo)) return 'R';
    if (/offline|network|Failed to fetch|NetworkError|Load failed/i.test(mensaje)) return 'R';
    if (['permission-denied', 'unauthenticated', 'user-token-expired', 'requires-recent-login'].includes(codigo) || status === 401 || status === 403) return 'P';
    if (['resource-exhausted', 'quota-exceeded', 'too-many-requests'].includes(codigo) || status === 429) return 'C';
    if (['aborted', 'failed-precondition'].includes(codigo) || status === 409) return 'X';
    if (['not-found', 'already-exists', 'invalid-argument', 'out-of-range'].includes(codigo) || status === 400 || status === 404 || status === 422) return 'D';
    if (['internal', 'unknown', 'data-loss', 'unimplemented'].includes(codigo) || status >= 500) return 'S';
    if (['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SecurityError', 'QuotaExceededError'].includes(error.name)) return 'N';
    return 'E';
}

/** Código completo: 'CAJ-001' + causa → 'CAJ-001-R' */
export function codigoCompleto(operacion, error) {
    return `${CODIGOS[operacion] ? operacion : 'GEN-002'}-${causaDe(error)}`;
}

/** Agrega el código al final de un mensaje para el usuario */
export function conCodigo(mensaje, codigo) {
    const texto = String(mensaje || 'Ocurrió un error').trim();
    return `${texto}${/[.!?)]$/.test(texto) ? '' : '.'} (Código ${codigo})`;
}

/**
 * Registra el error en la consola con su código y devuelve el mensaje para el
 * usuario ya con el código. `operacion` es una llave de CODIGOS.
 */
export function mensajeDeError(operacion, mensaje, error) {
    const codigo = codigoCompleto(operacion, error);
    console.error(`[${codigo}]`, mensaje, error ?? '');
    return conCodigo(mensaje, codigo);
}
