// gastos.js - Gastos del negocio (N-05)
//
// Un gasto es monto + concepto + fecha. Se registra en dos toques y entra al
// resumen del día (utilidad estimada) y al corte de caja.
//
//   • «Lo pagué de la caja» (activo por defecto): el gasto baja el efectivo
//     que el corte espera encontrar. Si lo pagó el dueño de su bolsa, se
//     desmarca y no afecta la caja.
//   • La colección es solo de agregar: un error se corrige ANULANDO el gasto
//     (queda marcado, con quién y cuándo), nunca borrándolo. Anular pide NIP.
//   • Funciona sin conexión (se guarda en el dispositivo y se sincroniza).

import { StorageManager, STORAGE_KEYS } from './storage.js';
import {
    leerMonto, redondearMoneda, perfilActual, mismoDia, resultadoError,
    errorNegocio, exigirAutorizacion
} from './util.js';

const LONGITUD_MAXIMA_CONCEPTO = 80;

/** Conceptos que se ofrecen como botones cuando aún no hay historial */
export const CONCEPTOS_BASE = ['Luz', 'Renta', 'Transporte', 'Sueldos', 'Limpieza', 'Otro'];

export class GastosManager {
    constructor() {
        this.gastos = [];
        this.unsubscribe = null;
        this._auditoria = null;
    }

    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    iniciarEscucha(callback) {
        this.unsubscribe = StorageManager.onSnapshot(STORAGE_KEYS.GASTOS, (gastos) => {
            this.gastos = gastos;
            if (callback) callback(gastos);
        }, { incremental: STORAGE_KEYS.GASTOS });   // los gastos solo se agregan o anulan
    }

    detenerEscucha() {
        if (this.unsubscribe) { this.unsubscribe(); this.unsubscribe = null; }
        this.gastos = [];
    }

    // ─── CONSULTAS ───────────────────────────────────────────────────────

    /** Gastos vigentes (sin anular), del más reciente al más antiguo */
    obtenerVigentes() {
        return this.gastos.filter(g => !g.anulado).sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
    }

    obtenerPorFecha(fecha = new Date()) {
        return this.obtenerVigentes().filter(g => mismoDia(g.fecha, fecha));
    }

    obtenerPorRango(inicio, fin) {
        return this.obtenerVigentes().filter(g => {
            const f = new Date(g.fecha);
            return f >= inicio && f <= fin;
        });
    }

    obtenerTotalDelDia(fecha = new Date()) {
        return redondearMoneda(this.obtenerPorFecha(fecha).reduce((s, g) => s + (Number(g.monto) || 0), 0));
    }

    /** Suma de lo que salió de la caja entre dos momentos, de un perfil */
    totalDeCaja({ usuarioId, desde, hasta = new Date() }) {
        return redondearMoneda(this.obtenerVigentes()
            .filter(g => g.deCaja !== false && g.usuario?.id === usuarioId &&
                new Date(g.fecha) >= new Date(desde) && new Date(g.fecha) <= new Date(hasta))
            .reduce((s, g) => s + (Number(g.monto) || 0), 0));
    }

    /** Los conceptos más usados (para ofrecerlos como botones de un toque) */
    conceptosFrecuentes(limite = 6) {
        const cuenta = new Map();
        for (const g of this.obtenerVigentes()) {
            const c = String(g.concepto || '').trim();
            if (c) cuenta.set(c, (cuenta.get(c) || 0) + 1);
        }
        const propios = [...cuenta.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
        const resultado = [...propios];
        for (const base of CONCEPTOS_BASE) {
            if (resultado.length >= limite) break;
            if (!resultado.some(c => c.toLowerCase() === base.toLowerCase())) resultado.push(base);
        }
        return resultado.slice(0, limite);
    }

    // ─── REGISTRAR ───────────────────────────────────────────────────────

    /**
     * @param {{monto: number|string, concepto: string, deCaja?: boolean}} datos
     */
    async agregar({ monto, concepto, deCaja = true }) {
        try {
            const importe = leerMonto(monto);
            if (importe === null) throw errorNegocio('Escribe un monto mayor a 0');
            const texto = String(concepto ?? '').trim().replace(/\s+/g, ' ');
            if (!texto) throw errorNegocio('Escribe el concepto del gasto');
            if (texto.length > LONGITUD_MAXIMA_CONCEPTO) {
                throw errorNegocio(`El concepto no puede pasar de ${LONGITUD_MAXIMA_CONCEPTO} caracteres`);
            }

            const usuario = perfilActual();
            const ref = StorageManager.getDocRef(STORAGE_KEYS.GASTOS);
            const lote = StorageManager.lote();
            lote.set(ref, {
                fecha:    new Date().toISOString(),
                monto:    importe,
                concepto: texto,
                deCaja:   deCaja !== false,
                usuario,
                createdAt: StorageManager.marcaServidor(),
                updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'GASTO_REGISTRAR', {
                monto: `$${importe.toFixed(2)}`, concepto: texto,
                origen: deCaja !== false ? 'De la caja' : 'Fuera de la caja'
            }, usuario);

            const { pendiente } = await StorageManager.confirmarLote(lote);
            return {
                success: true, id: ref.id, pendiente,
                message: pendiente ? 'Gasto guardado; se sincroniza al volver el internet' : 'Gasto registrado'
            };
        } catch (error) {
            return resultadoError(error, 'No se pudo registrar el gasto', 'GAS-001');
        }
    }

    /** Marca un gasto como anulado (no se borra). Pide NIP y conexión. */
    async anular(gastoId) {
        try {
            const gasto = this.gastos.find(g => g.id === gastoId);
            if (!gasto) throw errorNegocio('Gasto no encontrado');
            if (gasto.anulado) throw errorNegocio('Este gasto ya estaba anulado');

            const denegado = await exigirAutorizacion('anularRegistros', 'anular gastos');
            if (denegado) return denegado;

            const usuario = perfilActual();
            const lote = StorageManager.lote();
            lote.update(StorageManager.getDocRef(STORAGE_KEYS.GASTOS, gastoId), {
                anulado: true, anuladoPor: usuario, anuladoEn: new Date().toISOString(),
                updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'GASTO_ANULAR', {
                monto: `$${Number(gasto.monto).toFixed(2)}`, concepto: gasto.concepto
            }, usuario);
            await StorageManager.confirmarLote(lote);
            return { success: true, message: 'Gasto anulado' };
        } catch (error) {
            return resultadoError(error, 'No se pudo anular el gasto', 'GAS-002');
        }
    }
}
