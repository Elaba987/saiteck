// cierre.js - Resumen de cierre del día para el dueño (C-03).
//
// Junta en un solo texto lo que el dueño quiere saber al terminar el día: cuánto
// se vendió, cuánto le quedó (utilidad estimada), cuánto efectivo debería haber
// en la caja, cuánto se fió y qué toca pedir. No calcula nada nuevo: usa las
// mismas cuentas del panel de inicio y del corte de caja, para que las cifras
// coincidan en todas partes. El texto sale listo para pegarlo en WhatsApp.

import { Reloj } from './reloj.js';
import {
    redondearMoneda, esDevolucion, costoVenta, mismoDia, aFechaISOLocal, perfilActual, veCostos, llevaInventario
} from './util.js';

export const dinero = (n) => {
    const v = Number(n) || 0;
    const texto = Math.abs(v).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${v < 0 ? '−' : ''}$${texto}`;
};

const suma = (lista, f) => redondearMoneda(lista.reduce((s, x) => s + (Number(f(x)) || 0), 0));

export class CierreManager {
    /**
     * @param {{ventas, productos, gastos, clientes, caja, dashboard}} managers
     */
    constructor(managers = {}) {
        this.m = managers;
    }

    /**
     * Cifras del día `fecha` (hoy por omisión).
     * Devuelve { error } si ese día ya no tiene detalle de tickets.
     */
    generar(fecha = Reloj.ahora()) {
        const { ventas, productos, gastos, clientes, caja, dashboard } = this.m;
        const dia = aFechaISOLocal(fecha);
        const esHoy = dia === Reloj.dia();

        const primero = ventas.primerDiaConDetalle?.();
        if (primero && dia < primero) {
            return { error: `Del ${dia} ya solo quedan totales por día. El cierre se puede ver de los últimos días.` };
        }

        const delDia = ventas.obtenerVentasPorFecha(fecha);
        const netoPor = (metodo) => suma(delDia.filter(v => v.metodoPago === metodo), v => v.total);
        const devoluciones = delDia.filter(esDevolucion);
        const totalVentas = suma(delDia, v => v.total);
        const utilidadBruta = redondearMoneda(totalVentas - suma(delDia, v => costoVenta(v)));
        const gastosDelDia = gastos ? gastos.obtenerTotalDelDia(fecha) : 0;
        const mermas = productos?.costoMermasDelDia ? productos.costoMermasDelDia(fecha) : 0;

        // Fiado: lo otorgado hoy, lo que abonaron hoy y lo que siguen debiendo
        const abonosDelDia = clientes
            ? clientes.abonos.filter(a => !a.anulado && mismoDia(a.fecha, fecha)) : [];
        const deudores = clientes ? clientes.clientesConDeuda().slice(0, 3)
            .map(c => ({ nombre: c.nombre, saldo: c.saldo })) : [];

        // Caja: cada turno que tocó este día, aunque se abriera la noche anterior (D-06),
        // con su esperado (el cerrado conserva el suyo)
        const inicioDia = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
        const finDia = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate() + 1);
        const turnos = (caja?.turnos || [])
            .filter(t => new Date(t.apertura) < finDia && (!t.cierre || new Date(t.cierre) >= inicioDia) && !t.duplicadoDe)
            .filter(t => t.estado !== 'abierto' || caja.turnosAbiertos().some(a => a.id === t.id))   // sin repetidos (A-11)
            .sort((a, b) => new Date(a.apertura) - new Date(b.apertura))
            .map(t => {
                const cerrado = t.estado === 'cerrado';
                const esperado = cerrado ? Number(t.esperado) || 0 : caja.calcular(t).esperado;
                return {
                    usuario: t.usuario?.nombre || '',
                    estado: t.estado,
                    abiertaAntes: mismoDia(t.apertura, fecha) ? null : t.apertura,
                    fondo: Number(t.fondo) || 0,
                    esperado: redondearMoneda(esperado),
                    contado: cerrado ? Number(t.contado) || 0 : null,
                    diferencia: cerrado ? Number(t.diferencia) || 0 : null
                };
            });
        const efectivoEsperado = turnos.length ? suma(turnos, t => t.esperado) : null;
        const abiertos = turnos.filter(t => t.estado === 'abierto').length;

        // Por pedir: solo tiene sentido con las existencias de ahora (hoy)
        let porPedir = null;
        if (esHoy && llevaInventario() && dashboard?.obtenerPorPedir) {
            const { grupos, total } = dashboard.obtenerPorPedir();
            porPedir = {
                total,
                grupos: grupos.map(g => ({
                    proveedor: g.proveedor?.nombre || null,
                    productos: g.items.map(i => i.producto.nombre)
                }))
            };
        }

        return {
            dia, fecha, esHoy,
            quien: perfilActual().nombre,
            ventas: {
                total: totalVentas,
                tickets: delDia.filter(v => !esDevolucion(v)).length,
                efectivo: netoPor('efectivo'),
                tarjeta: netoPor('tarjeta'),
                fiado: netoPor('fiado'),
                devoluciones: { cantidad: devoluciones.length, total: suma(devoluciones, v => Math.abs(v.total)) }
            },
            utilidad: {
                bruta: utilidadBruta,
                gastos: gastosDelDia,
                mermas,
                estimada: redondearMoneda(utilidadBruta - gastosDelDia - mermas)
            },
            caja: { turnos, efectivoEsperado, abiertos },
            fiado: {
                otorgado: netoPor('fiado'),
                abonos: suma(abonosDelDia, a => a.monto),
                porCobrar: clientes ? clientes.totalPorCobrar() : 0,
                deudores
            },
            porPedir,
            porConciliar: productos?.obtenerPorConciliar ? productos.obtenerPorConciliar().length : 0
        };
    }

    /** El cierre como texto para WhatsApp (negritas con *asteriscos*) */
    aTexto(c) {
        if (c.error) return c.error;
        const titulo = c.fecha.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
        const L = [];
        L.push(`📋 *Resumen del día* — ${titulo}`);
        L.push('');
        L.push(`💰 *Ventas:* ${dinero(c.ventas.total)} (${c.ventas.tickets} ticket${c.ventas.tickets === 1 ? '' : 's'})`);
        L.push(`• Efectivo ${dinero(c.ventas.efectivo)} · Tarjeta ${dinero(c.ventas.tarjeta)} · Fiado ${dinero(c.ventas.fiado)}`);
        if (c.ventas.devoluciones.cantidad) {
            L.push(`• Devoluciones: ${c.ventas.devoluciones.cantidad} (${dinero(c.ventas.devoluciones.total)})`);
        }
        L.push('');
        if (veCostos()) {
            L.push(`📈 *Utilidad estimada:* ${dinero(c.utilidad.estimada)}`);
            const resta = [];
            if (c.utilidad.gastos) resta.push(`gastos ${dinero(c.utilidad.gastos)}`);
            if (c.utilidad.mermas) resta.push(`mermas ${dinero(c.utilidad.mermas)}`);
            L.push(`• Utilidad bruta ${dinero(c.utilidad.bruta)}${resta.length ? ` − ${resta.join(' − ')}` : ''}`);
            L.push('');
        }
        if (c.caja.efectivoEsperado === null) {
            L.push('🏧 *Efectivo esperado:* no se abrió caja hoy');
        } else {
            L.push(`🏧 *Efectivo esperado en caja:* ${dinero(c.caja.efectivoEsperado)}`);
            for (const t of c.caja.turnos) {
                const cierre = t.estado === 'cerrado'
                    ? ` · contado ${dinero(t.contado)} · ${t.diferencia === 0 ? 'cuadra' : t.diferencia > 0 ? `sobra ${dinero(t.diferencia)}` : `falta ${dinero(-t.diferencia)}`}`
                    : ' · sigue abierta';
                const desde = t.abiertaAntes
                    ? ` (abierta el ${new Date(t.abiertaAntes).toLocaleString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})` : '';
                L.push(`• ${t.usuario}${desde}: esperado ${dinero(t.esperado)}${cierre}`);
            }
        }
        L.push('');
        L.push(`📒 *Fiado:* otorgado ${dinero(c.fiado.otorgado)} · abonos ${dinero(c.fiado.abonos)}`);
        L.push(`• Por cobrar en total: ${dinero(c.fiado.porCobrar)}`);
        if (c.fiado.deudores.length) {
            L.push(`• Deben más: ${c.fiado.deudores.map(d => `${d.nombre} ${dinero(d.saldo)}`).join(', ')}`);
        }
        if (c.porPedir) {
            L.push('');
            if (!c.porPedir.total) {
                L.push('🛒 *Por pedir:* nada, el inventario está al corriente');
            } else {
                L.push(`🛒 *Por pedir:* ${c.porPedir.total} producto${c.porPedir.total === 1 ? '' : 's'}`);
                for (const g of c.porPedir.grupos) {
                    const nombres = g.productos.slice(0, 6).join(', ') + (g.productos.length > 6 ? `… (+${g.productos.length - 6})` : '');
                    L.push(`• ${g.proveedor || 'Sin proveedor'}: ${nombres}`);
                }
            }
        }
        if (c.porConciliar) {
            L.push('');
            L.push(`⚖️ ${c.porConciliar} producto${c.porConciliar === 1 ? '' : 's'} con stock por conciliar`);
        }
        return L.join('\n');
    }
}
