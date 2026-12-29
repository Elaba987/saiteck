// util.js - Validaciones y conversiones compartidas por todos los módulos

import { codigoCompleto, conCodigo } from './errores.js';

const ENTIDADES_HTML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * Escapa un valor antes de insertarlo en una plantilla de innerHTML (texto o
 * atributo). TODO dato capturado por un usuario o recibido de una API debe
 * pasar por aquí: evita la inyección de HTML/JavaScript y que unas comillas
 * (ej. Tubo 1/2") corten un atributo y se guarde el nombre truncado.
 */
export function escaparHTML(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, c => ENTIDADES_HTML[c]);
}

/**
 * Cifra grande de una tarjeta. Lleva su número de caracteres para que glass.css
 * reduzca la letra cuando no cabe, en vez de partir el importe en dos renglones.
 */
export function cifraTarjeta(valor) {
    const texto = String(valor ?? '');
    return `<div class="stat-value" style="--cifras:${Math.max(1, texto.length)}">${escaparHTML(texto)}</div>`;
}

/** Convierte a número de forma estricta: '', null, '12abc' → NaN */
export function leerNumero(valor) {
    if (typeof valor === 'number') return Number.isFinite(valor) ? valor : NaN;
    // Solo números como los escribe una persona: ni 1e5 ni 0x1F
    if (typeof valor !== 'string' || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(valor.trim())) return NaN;
    const n = Number(valor.trim());
    return Number.isFinite(n) ? n : NaN;
}

/** Clave de producto: entero no negativo representable sin pérdida de precisión */
export function leerClave(valor) {
    const n = leerNumero(valor);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * Dinero: siempre en centavos exactos (evita 1.1 + 2.2 = 3.3000000000000003). El
 * medio centavo sube: 10.075 da 10.08. Como 10.075 se guarda como 10.0749999…, se
 * compensa en proporción al tamaño del número (D-16). Los negativos redondean igual
 * que su positivo, para que una devolución regrese justo lo que se cobró.
 */
export function redondearMoneda(n) {
    const centavos = Math.abs(n) * 100;
    const r = Math.sign(n) * Math.round(centavos + centavos * 1e-12) / 100;
    return r === 0 ? 0 : r;   // nunca -0
}

/** Cantidades de inventario: kg con precisión de gramos */
export function redondearCantidad(n) {
    return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

/** Cantidad válida: > 0; entera salvo productos a granel (máx. 3 decimales) */
export function cantidadValida(n, permiteDecimales) {
    if (!Number.isFinite(n) || n <= 0) return false;
    return permiteDecimales ? redondearCantidad(n) > 0 : Number.isInteger(n);
}

const SOLO_FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 'YYYY-MM-DD' → medianoche LOCAL. `new Date('2026-11-29')` se interpreta como
 * UTC y en México (UTC-6) cae el día 28.
 */
export function fechaLocalDesdeISO(valor) {
    const m = typeof valor === 'string' ? SOLO_FECHA.exec(valor) : null;
    if (!m) return new Date(valor);
    const [anio, mes, dia] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    const fecha = new Date(anio, mes, dia);
    // Rechaza fechas inexistentes (ej. 2026-02-31)
    const existe = fecha.getFullYear() === anio && fecha.getMonth() === mes && fecha.getDate() === dia;
    return existe ? fecha : new Date(NaN);
}

/** Date → 'YYYY-MM-DD' en hora local (toISOString() usa UTC y puede cambiar el día) */
export function aFechaISOLocal(fecha) {
    const mes = String(fecha.getMonth() + 1).padStart(2, '0');
    const dia = String(fecha.getDate()).padStart(2, '0');
    return `${fecha.getFullYear()}-${mes}-${dia}`;
}

export function esFechaISOValida(valor) {
    return SOLO_FECHA.test(valor || '') && !Number.isNaN(fechaLocalDesdeISO(valor).getTime());
}

/** Celda CSV: comillas escapadas y sin fórmulas ejecutables en Excel/Sheets */
export function celdaCSV(valor) {
    let texto = String(valor ?? '');
    if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
    return `"${texto.replace(/"/g, '""')}"`;
}

/** Error esperado (regla de negocio): su mensaje se puede mostrar al usuario */
export function errorNegocio(mensaje, extra = {}) {
    return Object.assign(new Error(mensaje), { esNegocio: true }, extra);
}

/**
 * Traduce cualquier error de una operación a un resultado { success:false }.
 * `codigo` es la operación de errores.js (p. ej. 'CAJ-001'): el mensaje sale
 * con el código completo para que el usuario lo comunique a soporte.
 */
export function resultadoError(error, mensajeGenerico, codigo = 'GEN-002') {
    if (error?.esNegocio) return { success: false, message: error.message };
    const completo = codigoCompleto(codigo, error);
    console.error(`[${completo}]`, mensajeGenerico, error);
    return { success: false, codigo: completo,
        message: conCodigo(`${mensajeGenerico}. Verifica tu conexión e intenta de nuevo.`, completo) };
}

/**
 * Impide que la misma operación se ejecute dos veces a la vez (doble clic,
 * Enter repetido). La segunda llamada se rechaza sin tocar la base de datos.
 */
export async function sinDuplicar(enCurso, llave, tarea) {
    if (enCurso.has(llave)) {
        return { success: false, enProceso: true, message: 'La operación ya se está procesando' };
    }
    enCurso.add(llave);
    try {
        return await tarea();
    } finally {
        enCurso.delete(llave);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// VENTAS Y DEVOLUCIONES
//
// Una devolución es un registro más de la colección `ventas` con
// tipo: 'devolucion'. Guarda los MISMOS importes en positivo (lo que se
// devuelve) y un `total` NEGATIVO: así toda suma de totales (dashboard,
// reportes, caja) la resta sola, y los costos usan signoVenta().
// ─────────────────────────────────────────────────────────────────────────────

export const esDevolucion = venta => venta?.tipo === 'devolucion';

/** +1 para una venta, -1 para una devolución */
export const signoVenta = venta => (esDevolucion(venta) ? -1 : 1);

/** Costo de la mercancía de una lista de renglones (sin signo) */
export function costoItems(items = []) {
    return items.reduce((suma, item) => {
        if (item.esGranel) {
            const costo = (item.costoGranel != null)
                ? item.costoGranel
                : (item.producto?.precioCompra || 0) * ((item.gramos || 0) / 1000);
            return suma + costo;
        }
        return suma + ((item.producto?.precioCompra || 0) * item.cantidad);
    }, 0);
}

/** Costo de una venta CON signo: una devolución recupera el costo */
export function costoVenta(venta) {
    return signoVenta(venta) * costoItems(venta.items);
}

/**
 * ¿El error significa "no hay conexión"? Distingue una caída de red (la venta
 * puede guardarse en el dispositivo) de un rechazo real del servidor.
 */
export function esErrorDeRed(error) {
    const codigo = String(error?.code || '');
    if (['unavailable', 'deadline-exceeded', 'network-request-failed'].some(c => codigo.includes(c))) return true;
    return /offline|network|unavailable|Failed to fetch/i.test(String(error?.message || ''));
}

/**
 * ¿La tienda lleva inventario? (Configuración → «Llevar inventario»). Es el último
 * valor conocido, para la pantalla y las ventas sin internet; lo que se guarda con
 * conexión lo confirma StorageManager.llevaInventarioEn() en su transacción.
 */
export const llevaInventario = () => window.configuracionManager?.llevaInventario?.() !== false;

/** Stock que se muestra: nunca negativo (un negativo significa "por conciliar") */
export const stockVisible = producto => Math.max(0, Number(producto?.stock) || 0);

/** Unidades (o kg) vendidas sin existencias registradas; 0 si el stock es correcto */
export const stockFaltante = producto => {
    const stock = Number(producto?.stock);
    return Number.isFinite(stock) && stock < 0 ? redondearCantidad(-stock) : 0;
};


// ─────────────────────────────────────────────────────────────────────────────
// CSV (F-04) — se abre directo en Excel / Hojas de cálculo
// ─────────────────────────────────────────────────────────────────────────────

/** Un texto que empieza con = + - @ se tomaría como fórmula al abrirlo en Excel */
function valorCSV(valor) {
    if (valor === null || valor === undefined) return '';
    if (typeof valor === 'number') return Number.isFinite(valor) ? String(valor) : '';
    if (typeof valor === 'boolean') return valor ? 'Sí' : 'No';
    let texto = String(valor);
    if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
    return /[",\r\n]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto;
}

/**
 * Arma el contenido de un CSV. Los números salen como números (sin "$"), para
 * que la hoja de cálculo pueda sumarlos. Separador coma, saltos CRLF.
 * @param {string[]} encabezados
 * @param {Array<Array<string|number|boolean|null>>} filas
 */
export function aCSV(encabezados, filas) {
    return [encabezados, ...filas].map(f => f.map(valorCSV).join(',')).join('\r\n') + '\r\n';
}

/**
 * Pide la autorización de seguridad del perfil actual (verificada por el
 * servidor). Devuelve null si todo bien, o un resultado { success:false }.
 */
export async function exigirAutorizacion(requisito, accion) {
    const usuarios = window.appInstance?.usuariosManager;
    if (!usuarios?.asegurarAutorizacion) return null; // sin gestor de usuarios (pruebas)
    const auth = await usuarios.asegurarAutorizacion(requisito, accion);
    return auth.ok ? null : { success: false, message: auth.message };
}

/** ¿El perfil en uso puede ver costos y utilidad? (sin gestor de usuarios, en pruebas: sí) */
export const veCostos = () => window.appInstance?.usuariosManager?.puedeVerCostos?.() ?? true;

// ─────────────────────────────────────────────────────────────────────────────
// AYUDAS DE FASE 4 (fiado, caja, gastos, bajas)
// ─────────────────────────────────────────────────────────────────────────────

/** El perfil que opera ahora, en la forma que se guarda en cada registro */
export function perfilActual() {
    const u = window.appInstance?.usuariosManager?.obtenerUsuarioActual?.();
    return u ? { id: u.id, nombre: u.nombre, rol: u.rol } : { id: 'system', nombre: 'Sistema', rol: 'sistema' };
}

/** ¿Dos fechas (Date o ISO) caen en el mismo día local? */
export const mismoDia = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

/** Texto sin acentos ni mayúsculas, para buscar por nombre */
export const sinAcentos = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Monto de dinero positivo con 2 decimales, o null si no es válido */
export function leerMonto(valor) {
    const n = leerNumero(valor);
    if (!Number.isFinite(n) || !(n > 0)) return null;
    const m = redondearMoneda(n);
    return m > 0 && m <= 10000000 ? m : null;
}


// ─────────────────────────────────────────────────────────────────────────────
// AYUDAS DE FASE 5 (día de la venta, historial y listas largas)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Día ('YYYY-MM-DD') al que pertenece una venta. Las ventas nuevas traen `dia`,
 * calculado con el reloj corregido con la hora del servidor (reloj.js). Las
 * antiguas no lo tienen: se usa la fecha que guardó el dispositivo.
 */
export function diaDeVenta(venta) {
    if (typeof venta?.dia === 'string' && SOLO_FECHA.test(venta.dia)) return venta.dia;
    const f = new Date(venta?.fecha);
    return Number.isNaN(f.getTime()) ? '' : aFechaISOLocal(f);
}

/**
 * Fecha (ISO) con la que una venta entra a reportes, dashboard y filtros. Es la
 * misma `fecha` de siempre; solo cuando el reloj del dispositivo estaba
 * desajustado (su día no coincide con `dia`) se coloca al mediodía de `dia`.
 */
export function fechaDeVenta(venta) {
    const dia = diaDeVenta(venta);
    if (!dia) return venta?.fecha;
    const f = new Date(venta?.fecha);
    if (!Number.isNaN(f.getTime()) && aFechaISOLocal(f) === dia) return venta.fecha;
    const [a, m, d] = dia.split('-').map(Number);
    return new Date(a, m - 1, d, 12).toISOString();
}

/** 'YYYY-MM-DD' ± n días (calendario local, sin saltos por horario de verano) */
export function sumarDiasISO(dia, n) {
    const [a, m, d] = dia.split('-').map(Number);
    return aFechaISOLocal(new Date(a, m - 1, d + n));
}

/**
 * Parte de una lista larga: la que se muestra ahora y cuánto falta. Las tablas
 * dibujan solo `visibles` y ofrecen «Ver más».
 */
export function paginar(items, limite) {
    const lista = Array.isArray(items) ? items : [];
    const tope = Math.max(1, Math.floor(Number(limite)) || 1);
    return { visibles: lista.slice(0, tope), total: lista.length, restantes: Math.max(0, lista.length - tope) };
}
