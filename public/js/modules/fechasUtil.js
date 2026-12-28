// fechasUtil.js - Utilidades de filtrado por periodo, compartidas entre
// reportes de ventas, reportes de compras a proveedores y el reporte de
// entradas/salidas (flujo de caja).
//
// Las fechas capturadas ('YYYY-MM-DD') se interpretan en hora LOCAL.

import { fechaLocalDesdeISO, aFechaISOLocal } from './util.js';
import { Reloj } from './reloj.js';

export function filtrarPorPeriodo(items, tipo, parametros = {}, obtenerFecha = (item) => item.fecha) {
    const ahora = Reloj.ahora();

    switch (tipo) {
        case 'diario':
            return items.filter(i => new Date(obtenerFecha(i)).toDateString() === ahora.toDateString());

        case 'semanal': {
            // C-14: siete días completos. Empieza a las 0:00 de hace 6 días, no a
            // la hora actual de hace 7, para que el reporte no cambie según la hora.
            const semanaAtras = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 6);
            return items.filter(i => {
                const f = new Date(obtenerFecha(i));
                return f >= semanaAtras && f <= ahora;
            });
        }

        case 'mensual':
            return items.filter(i => {
                const f = new Date(obtenerFecha(i));
                return f.getMonth() === ahora.getMonth() && f.getFullYear() === ahora.getFullYear();
            });

        case 'anual':
            return items.filter(i => new Date(obtenerFecha(i)).getFullYear() === ahora.getFullYear());

        case 'fecha': {
            if (!parametros.fecha) return [];
            const objetivo = fechaLocalDesdeISO(parametros.fecha);
            return items.filter(i => new Date(obtenerFecha(i)).toDateString() === objetivo.toDateString());
        }

        case 'rango': {
            if (!parametros.fechaInicio || !parametros.fechaFin) return [];
            const ini = fechaLocalDesdeISO(parametros.fechaInicio);
            const fin = fechaLocalDesdeISO(parametros.fechaFin);
            fin.setHours(23, 59, 59, 999);
            return items.filter(i => {
                const f = new Date(obtenerFecha(i));
                return f >= ini && f <= fin;
            });
        }

        case 'mes-especifico':
            return items.filter(i => {
                const f = new Date(obtenerFecha(i));
                return f.getMonth() === parseInt(parametros.mes) && f.getFullYear() === parseInt(parametros.año);
            });

        case 'año-especifico':
            return items.filter(i => new Date(obtenerFecha(i)).getFullYear() === parseInt(parametros.año));

        case 'todos':
            return [...items];

        default:
            return [...items];
    }
}

export function tituloPeriodo(tipo, parametros = {}) {
    const titulos = {
        'diario':  'Hoy',
        'semanal': 'Última Semana',
        'mensual': 'Este Mes',
        'anual':   'Este Año',
        'todos':   'Todo el Historial'
    };
    if (titulos[tipo]) return titulos[tipo];
    if (tipo === 'fecha' && parametros.fecha) return `Del ${fechaLocalDesdeISO(parametros.fecha).toLocaleDateString()}`;
    if (tipo === 'rango' && parametros.fechaInicio && parametros.fechaFin) {
        return `Del ${fechaLocalDesdeISO(parametros.fechaInicio).toLocaleDateString()} al ${fechaLocalDesdeISO(parametros.fechaFin).toLocaleDateString()}`;
    }
    if (tipo === 'mes-especifico' && parametros.mes !== undefined && parametros.año) {
        const nombreMes = new Date(parametros.año, parametros.mes, 1).toLocaleDateString('es', { month: 'long', year: 'numeric' });
        return `De ${nombreMes}`;
    }
    if (tipo === 'año-especifico' && parametros.año) return `Del año ${parametros.año}`;
    return 'Periodo seleccionado';
}
/**
 * Primer y último momento que cubre un periodo, para saber si llega a días más
 * antiguos que la ventana de tickets. null si el periodo no se puede calcular.
 */
export function rangoDePeriodo(tipo, parametros = {}) {
    const ahora = Reloj.ahora();
    const inicioDia = (f) => new Date(f.getFullYear(), f.getMonth(), f.getDate());
    const finDia = (f) => new Date(f.getFullYear(), f.getMonth(), f.getDate(), 23, 59, 59, 999);
    let rango = null;
    switch (tipo) {
        case 'diario':  rango = { inicio: inicioDia(ahora), fin: ahora }; break;
        case 'semanal': { const a = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 6); rango = { inicio: a, fin: ahora }; break; }
        case 'mensual': rango = { inicio: new Date(ahora.getFullYear(), ahora.getMonth(), 1), fin: ahora }; break;
        case 'anual':   rango = { inicio: new Date(ahora.getFullYear(), 0, 1), fin: ahora }; break;
        case 'fecha': {
            if (!parametros.fecha) return null;
            const d = fechaLocalDesdeISO(parametros.fecha);
            rango = { inicio: inicioDia(d), fin: finDia(d) };
            break;
        }
        case 'rango': {
            if (!parametros.fechaInicio || !parametros.fechaFin) return null;
            rango = { inicio: fechaLocalDesdeISO(parametros.fechaInicio), fin: finDia(fechaLocalDesdeISO(parametros.fechaFin)) };
            break;
        }
        case 'mes-especifico': {
            const mes = parseInt(parametros.mes), anio = parseInt(parametros.año);
            rango = { inicio: new Date(anio, mes, 1), fin: new Date(anio, mes + 1, 0, 23, 59, 59, 999) };
            break;
        }
        case 'año-especifico': {
            const anio = parseInt(parametros.año);
            rango = { inicio: new Date(anio, 0, 1), fin: new Date(anio, 11, 31, 23, 59, 59, 999) };
            break;
        }
        case 'todos': rango = { inicio: new Date(2000, 0, 1), fin: ahora }; break;
        default: return null;
    }
    return Number.isNaN(rango.inicio.getTime()) || Number.isNaN(rango.fin.getTime()) ? null : rango;
}

/**
 * Periodo contra el que se compara otro del mismo tipo (mes con mes, semana con
 * semana…). Sin `desde` es el inmediato anterior; con `desde` ('YYYY-MM-DD'), el
 * mes o año que contiene ese día, o los mismos días contados desde ahí.
 * Si el periodo sigue en curso se comparan solo los días transcurridos: contra
 * el mes anterior completo, el actual siempre parecería ir perdiendo.
 * @returns {{fechaInicio: string, fechaFin: string}|null}  null si no hay qué comparar
 */
export function rangoAComparar(tipo, rango, desde = null) {
    const ahora = Reloj.ahora();
    const hoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
    const { inicio } = rango;
    const elegido = desde ? fechaLocalDesdeISO(desde) : null;
    if (inicio > hoy || (elegido && !(elegido <= hoy))) return null;

    const anio = inicio.getFullYear(), mes = inicio.getMonth();
    let ini, fin;
    if (tipo === 'mensual' || tipo === 'mes-especifico') {
        ini = elegido ? new Date(elegido.getFullYear(), elegido.getMonth(), 1) : new Date(anio, mes - 1, 1);
        const ultimo = new Date(ini.getFullYear(), ini.getMonth() + 1, 0).getDate();
        const enCurso = anio === hoy.getFullYear() && mes === hoy.getMonth()
            && hoy.getDate() < new Date(anio, mes + 1, 0).getDate();
        fin = new Date(ini.getFullYear(), ini.getMonth(), enCurso ? Math.min(hoy.getDate(), ultimo) : ultimo);
    } else if (tipo === 'anual' || tipo === 'año-especifico') {
        const otro = elegido ? elegido.getFullYear() : anio - 1;
        ini = new Date(otro, 0, 1);
        const mesFin = anio === hoy.getFullYear() ? hoy.getMonth() : 11;
        const ultimo = new Date(otro, mesFin + 1, 0).getDate();   // 29 de febrero
        fin = new Date(otro, mesFin, anio === hoy.getFullYear() ? Math.min(hoy.getDate(), ultimo) : ultimo);
    } else {
        const dias = (a, b) => Math.round((b - a) / 86400000);   // redondeo: un cambio de horario dura 23 o 25 h
        const ultimo = new Date(rango.fin.getFullYear(), rango.fin.getMonth(), rango.fin.getDate());
        ini = elegido || new Date(anio, mes, inicio.getDate() - dias(inicio, ultimo) - 1);
        fin = new Date(ini.getFullYear(), ini.getMonth(), ini.getDate() + dias(inicio, ultimo < hoy ? ultimo : hoy));
    }
    return { fechaInicio: aFechaISOLocal(ini), fechaFin: aFechaISOLocal(fin < hoy ? fin : hoy) };
}
