// historial.js - Cuánto historial se descarga al abrir la app (T-01).
//
// Antes se leía TODO: cada venta desde el primer día, dos veces. Ahora solo se
// descarga lo reciente; lo antiguo vive resumido por día (totales.js).

import { aFechaISOLocal, sumarDiasISO } from './util.js';

/** Días de ventas que se mantienen completas (con cada ticket y producto) */
export const VENTANA_VENTAS_DIAS = 45;

/** Días de compras recibidas y de visitas realizadas que se descargan */
export const VENTANA_COMPRAS_DIAS = 400;

/** Primer día ('YYYY-MM-DD') que está dentro de la ventana de ventas */
export function primerDiaDeVentana(hoy = new Date(), dias = VENTANA_VENTAS_DIAS) {
    return sumarDiasISO(aFechaISOLocal(hoy), -dias);
}

/** Ese mismo día como instante ISO (medianoche local), para filtrar por `fecha` */
export function inicioDeVentanaISO(hoy = new Date(), dias = VENTANA_VENTAS_DIAS) {
    const [a, m, d] = primerDiaDeVentana(hoy, dias).split('-').map(Number);
    return new Date(a, m - 1, d).toISOString();
}
