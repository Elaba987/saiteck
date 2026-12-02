// util.js - Validaciones y conversiones compartidas por todos los módulos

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

/** Convierte a número de forma estricta: '', null, '12abc' → NaN */
export function leerNumero(valor) {
    if (typeof valor === 'number') return Number.isFinite(valor) ? valor : NaN;
    if (typeof valor !== 'string' || valor.trim() === '') return NaN;
    const n = Number(valor.trim());
    return Number.isFinite(n) ? n : NaN;
}

/** Clave de producto: entero no negativo representable sin pérdida de precisión */
export function leerClave(valor) {
    const n = leerNumero(valor);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** Dinero: siempre en centavos exactos (evita 1.1 + 2.2 = 3.3000000000000003) */
export function redondearMoneda(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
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

/** Traduce cualquier error de una operación a un resultado { success:false } */
export function resultadoError(error, mensajeGenerico) {
    if (error?.esNegocio) return { success: false, message: error.message };
    console.error(mensajeGenerico, error);
    return { success: false, message: `${mensajeGenerico}. Verifica tu conexión e intenta de nuevo.` };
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
