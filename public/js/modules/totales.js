// totales.js - Resumen de cada día de ventas ya antiguo (T-01).
//
// La app solo descarga los tickets de los últimos días (historial.js). Para que
// los reportes de meses o años anteriores sigan funcionando sin leer todos los
// tickets, cada día que sale de esa ventana se "compacta": se suma una vez y
// queda guardado en `totalesDiarios/{YYYY-MM-DD}`.
//
// Es una compactación y no un contador que se actualiza en cada venta a
// propósito: así el cobro (lo más delicado) no escribe nada extra, el resultado
// sale siempre de los tickets reales (que nunca se modifican) y repetirla no
// duplica nada. Lo que se pierde al compactar es el detalle por ticket y por
// producto: de días antiguos solo quedan los totales.

import { StorageManager } from './storage.js';
import { Reloj } from './reloj.js';
import { primerDiaDeVentana, VENTANA_VENTAS_DIAS } from './historial.js';
import {
    sumarDiasISO, diaDeVenta, esDevolucion, costoVenta, redondearMoneda
} from './util.js';

export const COLECCION_TOTALES = 'totalesDiarios';
const VERSION = 1;
const DIAS_POR_TROZO = 31;
const DIAS_A_COMPROBAR = 60;       // resúmenes recientes en los que se busca un hueco
const HUECO_MAXIMO_DIAS = 400;     // un hueco mayor es un día suelto muy antiguo, no un faltante

/** Campos que se suman entre días */
export const CAMPOS_TOTALES = [
    'tickets', 'devoluciones', 'totalVentas', 'totalDevoluciones',
    'totalFiado', 'totalCostos', 'entradasVentas', 'salidasCambio'
];

const CAMPOS_ENTEROS = new Set(['tickets', 'devoluciones']);

export function totalesVacios() {
    return Object.fromEntries(CAMPOS_TOTALES.map(c => [c, 0]));
}

const redondear = (campo, valor) => (CAMPOS_ENTEROS.has(campo) ? Math.round(valor) : redondearMoneda(valor));

/**
 * Totales de una lista de ventas (del mismo día o no). Las fórmulas son las
 * del reporte de entradas y salidas: lo fiado no entra como dinero, del
 * efectivo cuenta lo que pagó el cliente y el cambio sale aparte.
 */
export function resumirVentas(ventas) {
    const r = totalesVacios();
    for (const v of ventas) {
        const total = Number(v.total) || 0;
        if (esDevolucion(v)) { r.devoluciones++; r.totalDevoluciones += Math.abs(total); }
        else r.tickets++;
        r.totalVentas += total;
        r.totalCostos += costoVenta(v);
        if (v.metodoPago === 'fiado') { r.totalFiado += total; continue; }
        if (v.metodoPago === 'efectivo') {
            r.entradasVentas += Number(v.pago ?? v.total) || 0;
            r.salidasCambio  += Number(v.cambio) || 0;
        } else {
            r.entradasVentas += total;
        }
    }
    for (const c of CAMPOS_TOTALES) r[c] = redondear(c, r[c]);
    return r;
}

/** Suma varios resúmenes diarios en uno */
export function sumarTotales(docs) {
    const r = totalesVacios();
    for (const d of docs) for (const c of CAMPOS_TOTALES) r[c] += Number(d[c]) || 0;
    for (const c of CAMPOS_TOTALES) r[c] = redondear(c, r[c]);
    return r;
}

const inicioDelDiaISO = (dia) => {
    const [a, m, d] = dia.split('-').map(Number);
    return new Date(a, m - 1, d).toISOString();
};

/**
 * La compactación escribe todos los días seguidos, así que un salto entre dos
 * resúmenes delata uno suelto (D-02): lo hecho de verdad llega hasta antes del salto.
 * @param {string[]} dias  del más reciente al más antiguo
 * @returns {string|null}
 */
export function ultimoSinHueco(dias) {
    const validos = dias.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
    let ultimo = validos[0] ?? null;
    for (let i = 1; i < validos.length; i++) {
        const esperado = sumarDiasISO(validos[i], 1);
        if (validos[i - 1] !== esperado && sumarDiasISO(validos[i], HUECO_MAXIMO_DIAS) > validos[i - 1]) ultimo = validos[i];
    }
    return ultimo;
}

export class TotalesDiariosManager {
    constructor() {
        this._cache = new Map();
        this._ultimoDia = undefined;      // undefined = no consultado; null = no hay
        this._verificado = false;         // ¿ya se revisó en esta sesión si había algo que compactar?
        this._compactando = null;
    }

    /** Último día ya compactado (todos los anteriores también lo están), o null */
    async ultimoDiaCompactado({ forzar = false } = {}) {
        if (!forzar && this._ultimoDia !== undefined) return this._ultimoDia;
        // D-02: solo cuentan los días que ya salieron de la ventana. Un resumen de
        // hoy (así lo dejaba «Recalcular día») no significa que lo anterior esté hecho.
        const snap = await StorageManager.getUserCollection(COLECCION_TOTALES)
            .where('dia', '<', primerDiaDeVentana(Reloj.ahora()))
            .orderBy('dia', 'desc').limit(DIAS_A_COMPROBAR).get();
        this._ultimoDia = ultimoSinHueco(snap.docs.map(d => d.data().dia));
        return this._ultimoDia;
    }

    /**
     * Compacta los días que ya salieron de la ventana de ventas y todavía no
     * tienen resumen. La primera vez recorre el historial existente (una sola
     * vez, por trozos); después solo trabaja con el día que acaba de salir.
     * Nunca lanza: devuelve { dias, error? }.
     */
    compactar({ hoy = Reloj.ahora() } = {}) {
        if (this._compactando) return this._compactando;
        this._compactando = this._compactar(hoy)
            .catch(error => {
                console.warn('No se pudieron compactar los totales diarios:', error?.message || error);
                return { dias: 0, error: error?.message || String(error) };
            })
            .finally(() => { this._compactando = null; });
        return this._compactando;
    }

    async _compactar(hoy) {
        const corte = primerDiaDeVentana(hoy);          // los días ANTERIORES a este se compactan
        const ultimo = await this.ultimoDiaCompactado({ forzar: true });
        let desde;
        if (ultimo) {
            desde = sumarDiasISO(ultimo, 1);
        } else {
            const primeras = await StorageManager.leerRango('ventas', 'fecha', null, null, { limite: 1 });
            if (!primeras.length) { this._verificado = true; return { dias: 0 }; }
            desde = diaDeVenta(primeras[0]);
        }

        let escritos = 0;
        if (!(desde < corte)) this._verificado = true;
        while (desde && desde < corte) {
            const hasta = [sumarDiasISO(desde, DIAS_POR_TROZO), corte].sort()[0]; // exclusive
            // Un día de margen a cada lado: el día de una venta puede diferir un poco de su `fecha`
            const ventas = await StorageManager.leerRango('ventas', 'fecha',
                inicioDelDiaISO(sumarDiasISO(desde, -1)), inicioDelDiaISO(sumarDiasISO(hasta, 1)));

            const porDia = new Map();
            for (const v of ventas) {
                const dia = diaDeVenta(v);
                if (!dia || dia < desde || dia >= hasta) continue;
                if (!porDia.has(dia)) porDia.set(dia, []);
                porDia.get(dia).push(v);
            }

            const lote = StorageManager.lote();
            for (let dia = desde; dia < hasta; dia = sumarDiasISO(dia, 1)) {
                lote.set(StorageManager.getDocRef(COLECCION_TOTALES, dia), {
                    dia,
                    ...resumirVentas(porDia.get(dia) || []),
                    version: VERSION,
                    createdAt: StorageManager.marcaServidor(),
                    updatedAt: StorageManager.marcaServidor()
                });
                escritos++;
            }
            await lote.commit();
            this._ultimoDia = sumarDiasISO(hasta, -1);
            desde = hasta;
        }
        this._cache.clear();
        this._verificado = true;
        return { dias: escritos };
    }

    /**
     * Recalcula el resumen de UN día ya compactado, releyendo sus tickets del
     * servidor y sobrescribiendo `totalesDiarios/{dia}` (C-15). Sirve cuando una
     * venta de ese día se sincronizó después de compactarlo (un equipo que pasó
     * mucho tiempo sin conexión). Es una acción de administrador.
     * Los días recientes no se recalculan: sus reportes salen de los tickets.
     * @param {string} dia  'YYYY-MM-DD'
     * @returns {Promise<{success: boolean, dia: string, totales?: object, message?: string}>}
     */
    async recalcularDia(dia) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia || ''))) {
            return { success: false, dia, message: 'Indica un día válido (YYYY-MM-DD)' };
        }
        if (dia >= primerDiaDeVentana(Reloj.ahora())) {
            return { success: false, dia, message: `Los últimos ${VENTANA_VENTAS_DIAS} días no necesitan recalcularse: sus reportes salen directo de los tickets.` };
        }
        try {
            // Un día que todavía no se compacta lo hace la compactación, en orden
            const ultimo = await this.ultimoDiaCompactado({ forzar: true });
            if (!ultimo || dia > ultimo) {
                return { success: false, dia, message: 'Ese día todavía no tiene resumen. Se crea solo al abrir la app con internet; inténtalo en unos minutos.' };
            }
            // Un día de margen a cada lado: el `dia` de una venta puede diferir un poco de su `fecha`
            const ventas = await StorageManager.leerRango('ventas', 'fecha',
                inicioDelDiaISO(sumarDiasISO(dia, -1)), inicioDelDiaISO(sumarDiasISO(dia, 1)));
            const delDia = ventas.filter(v => diaDeVenta(v) === dia);
            const totales = resumirVentas(delDia);
            await StorageManager.getDocRef(COLECCION_TOTALES, dia).set({
                dia,
                ...totales,
                version: VERSION,
                createdAt: StorageManager.marcaServidor(),
                updatedAt: StorageManager.marcaServidor()
            });
            this._cache.clear();
            return { success: true, dia, totales, tickets: delDia.length };
        } catch (error) {
            return { success: false, dia, message: error?.message || String(error) };
        }
    }

    /**
     * Totales de los días entre `diaInicio` y `diaFin` (ambos incluidos) que
     * ya están compactados.
     * @returns {Promise<{docs: object[], suma: object, cubiertoHasta: string|null, faltan: {desde:string, hasta:string}|null}>}
     */
    async obtener(diaInicio, diaFin) {
        const llave = `${diaInicio}|${diaFin}`;
        const cubiertoHasta = await this.ultimoDiaCompactado();
        if (!this._cache.has(llave)) {
            const docs = await StorageManager.leerRango(COLECCION_TOTALES, 'dia', diaInicio, sumarDiasISO(diaFin, 1));
            this._cache.set(llave, docs);
        }
        const docs = this._cache.get(llave);
        // Sin ningún resumen: solo es un faltante si aún no se comprobó que no hay nada que resumir
        const sinResumen = cubiertoHasta === null && !this._verificado;
        const faltan = (sinResumen || (cubiertoHasta !== null && cubiertoHasta < diaFin))
            ? { desde: cubiertoHasta === null ? diaInicio : [diaInicio, sumarDiasISO(cubiertoHasta, 1)].sort().pop(), hasta: diaFin }
            : null;
        return { docs, suma: sumarTotales(docs), cubiertoHasta, faltan };
    }
}
