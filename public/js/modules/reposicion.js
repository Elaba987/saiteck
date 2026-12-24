// reposicion.js - "Por pedir": qué productos están por debajo de su mínimo (F-02)
//
// Funciones puras (sin Firestore ni DOM): reciben los datos y devuelven la lista.
//
// Mínimo de un producto:
//   1) Si tiene `stockMinimo` escrito, ese es el mínimo.
//   2) Si no, se calcula: lo que se vende por día en las últimas semanas, por
//      los días que faltan para la siguiente visita de su proveedor (más un día
//      de colchón). Sin ventas recientes no hay base para calcularlo: el
//      producto no se marca (nunca se inventa una alerta).
//
// El proveedor de un producto es aquel que lo tiene en su catálogo. Si lo tienen
// varios, el que visite primero. Sin catálogo, queda en «Sin proveedor».

import { stockVisible, redondearCantidad, esDevolucion } from './util.js';

export const SEMANAS_HISTORIAL = 4;
export const DIAS_SIN_VISITA = 7;      // cobertura cuando no hay visita programada
export const DIAS_COLCHON = 1;

const MS_DIA = 24 * 60 * 60 * 1000;

/** ¿La referencia del catálogo apunta a este producto? (por id; o por clave en datos antiguos) */
function apunta(ref, producto) {
    return ref.productoId
        ? ref.productoId === producto.id
        : Number(ref.productoClave) === Number(producto.clave);
}

/** Días enteros desde hoy hasta una fecha 'YYYY-MM-DD' (hora local); null si no es válida */
function diasHasta(fechaISO, hoy) {
    const [y, m, d] = String(fechaISO || '').split('-').map(Number);
    if (!y || !m || !d) return null;
    const inicioHoy = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
    return Math.round((new Date(y, m - 1, d) - inicioHoy) / MS_DIA);
}

/**
 * Unidades (kg en granel) vendidas por producto desde `desde`. Las devoluciones
 * restan. Devuelve Map(clave de producto → cantidad neta).
 */
export function ventasPorProducto(ventas, desde) {
    const total = new Map();
    for (const venta of ventas) {
        const fecha = new Date(venta.fecha);
        if (!(fecha >= desde)) continue;
        const signo = esDevolucion(venta) ? -1 : 1;
        for (const item of venta.items || []) {
            const clave = item.producto?.id || `clave:${item.producto?.clave}`;
            const cantidad = item.esGranel ? (Number(item.gramos) || 0) / 1000 : Number(item.cantidad) || 0;
            total.set(clave, (total.get(clave) || 0) + signo * cantidad);
        }
    }
    return total;
}

/** Proveedor y días hasta su próxima visita para un producto (null si ninguno lo tiene) */
export function proveedorDeProducto(producto, proveedores, hoy = new Date()) {
    const candidatos = proveedores
        .filter(prov => (prov.productosAsociados || []).some(r => apunta(r, producto)))
        .map(prov => {
            const dias = prov.visitaRealizada ? null : diasHasta(prov.fechaVisita, hoy);
            return { proveedor: prov, dias: dias !== null && dias >= 0 ? dias : null };
        });
    if (candidatos.length === 0) return null;
    candidatos.sort((a, b) => (a.dias ?? Infinity) - (b.dias ?? Infinity));
    return candidatos[0];
}

/**
 * Mínimo efectivo de un producto.
 * @returns {{minimo: number, automatico: boolean, ventasDiarias: number, diasCobertura: number|null}}
 */
export function minimoDeProducto(producto, { ventasDiarias = 0, diasHastaVisita = null } = {}) {
    const manual = producto.stockMinimo;
    if (manual !== undefined && manual !== null && manual !== '' && Number(manual) >= 0) {
        return { minimo: Number(manual), automatico: false, ventasDiarias, diasCobertura: null };
    }
    if (!(ventasDiarias > 0)) {
        return { minimo: 0, automatico: true, ventasDiarias: 0, diasCobertura: null };
    }
    const diasCobertura = (diasHastaVisita ?? DIAS_SIN_VISITA) + DIAS_COLCHON;
    const bruto = ventasDiarias * diasCobertura;
    // Piezas: hacia arriba al entero. Granel: hacia arriba a 0.1 kg.
    const minimo = producto.esGranel ? Math.ceil(bruto * 10) / 10 : Math.ceil(bruto);
    return { minimo, automatico: true, ventasDiarias, diasCobertura };
}

/**
 * Lista «Por pedir», agrupada por proveedor.
 * @param {{productos: object[], ventas: object[], proveedores: object[], hoy?: Date}} datos
 * @returns {{grupos: Array<{proveedor: object|null, diasHastaVisita: number|null, items: object[]}>, total: number}}
 */
export function calcularPorPedir({ productos, ventas, proveedores, hoy = new Date() }) {
    const desde = new Date(hoy.getTime() - SEMANAS_HISTORIAL * 7 * MS_DIA);
    const vendidos = ventasPorProducto(ventas, desde);
    // C-16: dividir entre los días que de verdad hay historial (desde la primera
    // venta dentro de la ventana), con un máximo de SEMANAS_HISTORIAL*7. Así un
    // negocio nuevo o un producto recién dado de alta no subestima su promedio.
    const maxDias = SEMANAS_HISTORIAL * 7;
    let primera = null;
    for (const venta of ventas) {
        const f = new Date(venta.fecha);
        if (f >= desde && (!primera || f < primera)) primera = f;
    }
    const diasHistorial = primera
        ? Math.min(maxDias, Math.max(1, Math.floor((hoy - primera) / MS_DIA) + 1))
        : maxDias;

    const grupos = new Map(); // id del proveedor ('' = ninguno) → grupo
    let total = 0;

    for (const producto of productos) {
        const vendido = vendidos.get(producto.id) ?? vendidos.get(`clave:${producto.clave}`) ?? 0;
        const ventasDiarias = vendido > 0 ? vendido / diasHistorial : 0;
        const asignado = proveedorDeProducto(producto, proveedores, hoy);
        const calculo = minimoDeProducto(producto, { ventasDiarias, diasHastaVisita: asignado?.dias ?? null });

        const stock = stockVisible(producto);
        if (!(calculo.minimo > 0) || !(stock < calculo.minimo)) continue;

        const faltante = calculo.minimo - stock;
        const sugerido = producto.esGranel ? Math.ceil(faltante * 10) / 10 : Math.ceil(faltante);
        const llave = asignado?.proveedor.id ?? '';
        if (!grupos.has(llave)) {
            grupos.set(llave, {
                proveedor: asignado?.proveedor ?? null,
                diasHastaVisita: asignado?.dias ?? null,
                items: []
            });
        }
        grupos.get(llave).items.push({
            producto,
            stock: redondearCantidad(stock),
            minimo: calculo.minimo,
            minimoAutomatico: calculo.automatico,
            ventasDiarias: calculo.ventasDiarias,
            sugerido,
            agotado: stock <= 0
        });
        total++;
    }

    const lista = [...grupos.values()];
    for (const g of lista) {
        // Agotados primero; luego los más cortos respecto a su mínimo
        g.items.sort((a, b) => (b.agotado - a.agotado) || ((a.stock / a.minimo) - (b.stock / b.minimo)));
    }
    // Primero los proveedores que visitan antes; «Sin proveedor» al final
    lista.sort((a, b) => {
        if (!a.proveedor !== !b.proveedor) return a.proveedor ? -1 : 1;
        return (a.diasHastaVisita ?? Infinity) - (b.diasHastaVisita ?? Infinity);
    });
    return { grupos: lista, total };
}
