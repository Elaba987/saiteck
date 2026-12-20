// caja.js - Corte de caja por turno y por perfil (N-02)
//
// Un turno lo abre un perfil con un FONDO (el efectivo con que empieza) y lo
// cierra contando el efectivo que hay. Cada perfil tiene su propio turno, y el
// corte solo considera lo que ESE perfil hizo mientras estuvo abierto.
//
//   Efectivo esperado =
//       fondo
//     + efectivo recibido en ventas
//     − cambio entregado
//     − devoluciones pagadas en efectivo
//     + abonos de clientes en efectivo
//     − gastos pagados de la caja
//     − retiros
//
// El FIADO y la TARJETA no son efectivo: se muestran aparte y no entran a la
// cuenta. El cierre guarda lo esperado, lo contado y la diferencia (sobra o
// falta), junto con el desglose, para poder revisarlo después.
//
// Se escribe con lotes: abrir, retirar y cerrar funcionan sin conexión y se
// sincronizan al volver el internet.

import { StorageManager, STORAGE_KEYS } from './storage.js';
import {
    leerNumero, leerMonto, redondearMoneda, perfilActual, mismoDia, resultadoError,
    errorNegocio, exigirAutorizacion, esDevolucion
} from './util.js';

const LONGITUD_MAXIMA_MOTIVO = 80;

export class CajaManager {
    constructor() {
        this.turnos  = [];
        this.retiros = [];
        this._unsubTurnos  = null;
        this._unsubRetiros = null;
        this._ventasManager   = null;
        this._clientesManager = null;
        this._gastosManager   = null;
        this._auditoria       = null;
        this._enCurso         = new Set();
    }

    setVentasManager(m)    { this._ventasManager = m; }
    setClientesManager(m)  { this._clientesManager = m; }
    setGastosManager(m)    { this._gastosManager = m; }
    setAuditoriaManager(m) { this._auditoria = m; }

    iniciarEscucha(callback) {
        // Sincronización incremental: turnos y retiros nunca se borran (firestore.rules)
        this._unsubTurnos = StorageManager.onSnapshot(STORAGE_KEYS.TURNOS, (turnos) => {
            this.turnos = turnos;
            if (callback) callback();
        }, { incremental: STORAGE_KEYS.TURNOS });
        this._unsubRetiros = StorageManager.onSnapshot(STORAGE_KEYS.RETIROS, (retiros) => {
            this.retiros = retiros;
            if (callback) callback();
        }, { incremental: STORAGE_KEYS.RETIROS });
    }

    detenerEscucha() {
        this._unsubTurnos?.(); this._unsubRetiros?.();
        this._unsubTurnos = this._unsubRetiros = null;
        this.turnos = []; this.retiros = [];
    }

    // ─── CONSULTAS ───────────────────────────────────────────────────────

    obtenerPorId(id) { return this.turnos.find(t => t.id === id) || null; }

    /** Turno abierto de un perfil (el más reciente si hubiera más de uno) */
    turnoAbiertoDe(usuarioId) {
        return this.turnos
            .filter(t => t.estado === 'abierto' && t.usuario?.id === usuarioId)
            .sort((a, b) => new Date(b.apertura) - new Date(a.apertura))[0] || null;
    }

    turnoAbiertoActual() { return this.turnoAbiertoDe(perfilActual().id); }

    turnosAbiertos() { return this.turnos.filter(t => t.estado === 'abierto'); }

    retirosDe(turnoId) {
        return this.retiros.filter(r => r.turnoId === turnoId && !r.anulado)
            .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
    }

    /** Cortes ya cerrados, del más reciente al más antiguo */
    cortesRecientes(limite = 5) {
        return this.turnos.filter(t => t.estado === 'cerrado')
            .sort((a, b) => new Date(b.cierre) - new Date(a.cierre)).slice(0, limite);
    }

    /**
     * Desglose del efectivo de un turno, hasta su cierre (o hasta ahora si
     * sigue abierto).
     */
    calcular(turno, ahora = new Date()) {
        const desde = new Date(turno.apertura);
        const hasta = turno.cierre ? new Date(turno.cierre) : ahora;
        const usuarioId = turno.usuario?.id;

        const ventas = (this._ventasManager?.obtenerTodas?.() || []).filter(v => {
            const f = new Date(v.fecha);
            return v.usuario?.id === usuarioId && f >= desde && f <= hasta;
        });

        let efectivoRecibido = 0, cambioEntregado = 0, devolucionesEfectivo = 0;
        let ventasTarjeta = 0, ventasFiado = 0, tickets = 0;
        for (const v of ventas) {
            const devolucion = esDevolucion(v);
            if (v.metodoPago === 'efectivo') {
                if (devolucion) devolucionesEfectivo += Math.abs(Number(v.total) || 0);
                else {
                    efectivoRecibido += Number(v.pago ?? v.total) || 0;
                    cambioEntregado  += Number(v.cambio) || 0;
                    tickets++;
                }
            } else if (v.metodoPago === 'tarjeta') {
                ventasTarjeta += Number(v.total) || 0;
                if (!devolucion) tickets++;
            } else if (v.metodoPago === 'fiado') {
                ventasFiado += Number(v.total) || 0;
                if (!devolucion) tickets++;
            }
        }

        const abonosEfectivo = this._clientesManager?.abonosEnEfectivoDeCaja?.({ usuarioId, desde, hasta }) || 0;
        const gastosCaja     = this._gastosManager?.totalDeCaja?.({ usuarioId, desde, hasta }) || 0;
        const retiros = redondearMoneda(this.retirosDe(turno.id)
            .filter(r => new Date(r.fecha) <= hasta)
            .reduce((s, r) => s + (Number(r.monto) || 0), 0));

        const r = redondearMoneda;
        const fondo = r(Number(turno.fondo) || 0);
        const esperado = r(fondo + efectivoRecibido - cambioEntregado - devolucionesEfectivo
            + abonosEfectivo - gastosCaja - retiros);
        return {
            fondo,
            efectivoRecibido:     r(efectivoRecibido),
            cambioEntregado:      r(cambioEntregado),
            devolucionesEfectivo: r(devolucionesEfectivo),
            abonosEfectivo:       r(abonosEfectivo),
            gastosCaja:           r(gastosCaja),
            retiros,
            esperado,
            // Informativo: no es efectivo
            ventasTarjeta: r(ventasTarjeta),
            ventasFiado:   r(ventasFiado),
            tickets
        };
    }

    /** Lo que ya sobró o faltó en los cortes de hoy (suma de diferencias) */
    resumenDelDia(fecha = new Date()) {
        const cerrados = this.turnos.filter(t => t.estado === 'cerrado' && mismoDia(t.cierre, fecha));
        return {
            abiertos: this.turnosAbiertos(),
            cerradosHoy: cerrados.length,
            diferenciaHoy: redondearMoneda(cerrados.reduce((s, t) => s + (Number(t.diferencia) || 0), 0))
        };
    }

    // ─── PERMISOS ────────────────────────────────────────────────────────

    /** Un perfil opera su propio turno; un administrador puede atender el de otros */
    _puedeOperar(turno) {
        const yo = perfilActual();
        const admin = window.appInstance?.usuariosManager?.esAdministrador?.() === true;
        return turno.usuario?.id === yo.id || admin;
    }

    // ─── ABRIR ───────────────────────────────────────────────────────────

    async abrir({ fondo = 0 } = {}) {
        const usuario = perfilActual();
        const llave = `abrir:${usuario.id}`;
        if (this._enCurso.has(llave)) return { success: false, enProceso: true, message: 'La caja ya se está abriendo' };
        this._enCurso.add(llave);
        try {
            const monto = fondo === '' || fondo === null || fondo === undefined ? 0 : leerNumero(fondo);
            if (!Number.isFinite(monto) || monto < 0) throw errorNegocio('El fondo debe ser un monto de 0 o más');
            if (monto > 10000000) throw errorNegocio('El fondo es demasiado grande');
            const abierto = this.turnoAbiertoDe(usuario.id);
            if (abierto) {
                throw errorNegocio(`Ya tienes la caja abierta desde ${new Date(abierto.apertura).toLocaleString('es-MX')}`);
            }

            const ref = StorageManager.getDocRef(STORAGE_KEYS.TURNOS);
            const lote = StorageManager.lote();
            lote.set(ref, {
                estado: 'abierto', fondo: redondearMoneda(monto), usuario,
                apertura: new Date().toISOString(),
                createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'CAJA_ABRIR', { fondo: `$${redondearMoneda(monto).toFixed(2)}` }, usuario);
            const { pendiente } = await StorageManager.confirmarLote(lote);
            return { success: true, pendiente, id: ref.id, message: 'Caja abierta' };
        } catch (error) {
            return resultadoError(error, 'No se pudo abrir la caja', 'CAJ-001');
        } finally {
            this._enCurso.delete(llave);
        }
    }

    // ─── RETIROS ─────────────────────────────────────────────────────────

    async registrarRetiro(turnoId, monto, motivo) {
        const llave = `retiro:${turnoId}`;
        if (this._enCurso.has(llave)) return { success: false, enProceso: true, message: 'El retiro ya se está guardando' };
        this._enCurso.add(llave);
        try {
            const turno = this.obtenerPorId(turnoId);
            if (!turno || turno.estado !== 'abierto') throw errorNegocio('Abre la caja antes de retirar efectivo');
            if (!this._puedeOperar(turno)) throw errorNegocio('Solo puedes retirar de tu propia caja');
            const importe = leerMonto(monto);
            if (importe === null) throw errorNegocio('Escribe un monto mayor a 0');
            const texto = String(motivo ?? '').trim().replace(/\s+/g, ' ');
            if (!texto) throw errorNegocio('Escribe el motivo del retiro');
            if (texto.length > LONGITUD_MAXIMA_MOTIVO) throw errorNegocio(`El motivo no puede pasar de ${LONGITUD_MAXIMA_MOTIVO} caracteres`);
            const hay = this.calcular(turno).esperado;
            if (importe > hay) throw errorNegocio(`En la caja debería haber $${hay.toFixed(2)}: no puedes retirar $${importe.toFixed(2)}`);

            const usuario = perfilActual();
            const ref = StorageManager.getDocRef(STORAGE_KEYS.RETIROS);
            const lote = StorageManager.lote();
            lote.set(ref, {
                turnoId, monto: importe, motivo: texto, fecha: new Date().toISOString(), usuario,
                createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'CAJA_RETIRO', {
                monto: `$${importe.toFixed(2)}`, motivo: texto, turnoDe: turno.usuario?.nombre
            }, usuario);
            const { pendiente } = await StorageManager.confirmarLote(lote);
            return { success: true, pendiente, message: 'Retiro registrado' };
        } catch (error) {
            return resultadoError(error, 'No se pudo registrar el retiro', 'CAJ-002');
        } finally {
            this._enCurso.delete(llave);
        }
    }

    async anularRetiro(retiroId) {
        try {
            const retiro = this.retiros.find(r => r.id === retiroId);
            if (!retiro) throw errorNegocio('Retiro no encontrado');
            if (retiro.anulado) throw errorNegocio('Este retiro ya estaba anulado');
            const turno = this.obtenerPorId(retiro.turnoId);
            if (turno && turno.estado !== 'abierto') throw errorNegocio('El turno ya está cerrado: no se puede anular este retiro');

            const denegado = await exigirAutorizacion('anularRegistros', 'anular retiros');
            if (denegado) return denegado;

            const usuario = perfilActual();
            const lote = StorageManager.lote();
            lote.update(StorageManager.getDocRef(STORAGE_KEYS.RETIROS, retiroId), {
                anulado: true, anuladoPor: usuario, anuladoEn: new Date().toISOString(),
                updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'CAJA_RETIRO_ANULAR', {
                monto: `$${Number(retiro.monto).toFixed(2)}`, motivo: retiro.motivo
            }, usuario);
            await StorageManager.confirmarLote(lote);
            return { success: true, message: 'Retiro anulado' };
        } catch (error) {
            return resultadoError(error, 'No se pudo anular el retiro', 'CAJ-003');
        }
    }

    // ─── CERRAR (CORTE) ──────────────────────────────────────────────────

    /**
     * Cierra el turno con el efectivo contado. Devuelve el desglose, lo
     * esperado, lo contado y la diferencia (positiva = sobra, negativa = falta).
     */
    async cerrar(turnoId, contado) {
        const llave = `cerrar:${turnoId}`;
        if (this._enCurso.has(llave)) return { success: false, enProceso: true, message: 'El corte ya se está guardando' };
        this._enCurso.add(llave);
        try {
            const turno = this.obtenerPorId(turnoId);
            if (!turno || turno.estado !== 'abierto') throw errorNegocio('Esta caja ya está cerrada');
            if (!this._puedeOperar(turno)) throw errorNegocio('Solo puedes cerrar tu propia caja');
            const efectivo = leerNumero(contado);
            if (!Number.isFinite(efectivo) || efectivo < 0) throw errorNegocio('Escribe el efectivo contado (0 o más)');
            if (efectivo > 100000000) throw errorNegocio('El monto contado es demasiado grande');

            const usuario = perfilActual();
            const cierre  = new Date();
            const desglose = this.calcular(turno, cierre);
            const contadoR = redondearMoneda(efectivo);
            const diferencia = redondearMoneda(contadoR - desglose.esperado);

            const lote = StorageManager.lote();
            lote.update(StorageManager.getDocRef(STORAGE_KEYS.TURNOS, turnoId), {
                estado: 'cerrado', cierre: cierre.toISOString(),
                contado: contadoR, esperado: desglose.esperado, diferencia,
                resumen: desglose, cerradoPor: usuario,
                updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'CAJA_CERRAR', {
                turnoDe:    turno.usuario?.nombre,
                esperado:   `$${desglose.esperado.toFixed(2)}`,
                contado:    `$${contadoR.toFixed(2)}`,
                resultado:  diferencia === 0 ? 'Cuadra' : (diferencia > 0 ? `Sobra $${diferencia.toFixed(2)}` : `Falta $${Math.abs(diferencia).toFixed(2)}`),
                fiado:      `$${desglose.ventasFiado.toFixed(2)}`,
                tarjeta:    `$${desglose.ventasTarjeta.toFixed(2)}`
            }, usuario);
            const { pendiente } = await StorageManager.confirmarLote(lote);
            return {
                success: true, pendiente,
                corte: { ...desglose, contado: contadoR, diferencia, apertura: turno.apertura, cierre: cierre.toISOString(), turnoDe: turno.usuario?.nombre },
                message: 'Caja cerrada'
            };
        } catch (error) {
            return resultadoError(error, 'No se pudo cerrar la caja', 'CAJ-004');
        } finally {
            this._enCurso.delete(llave);
        }
    }
}
