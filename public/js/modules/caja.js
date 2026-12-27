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

/** Turnos del mismo perfil abiertos con menos de esta diferencia son el mismo (A-11) */
const VENTANA_DUPLICADOS_MS = 24 * 60 * 60 * 1000;
const ESPERA_SERVIDOR_MS = 5000;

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

    /**
     * Turno abierto de un perfil. Dos equipos sin conexión pueden abrir uno cada
     * uno (A-11): si se abrieron el mismo día cuentan como UN solo turno, el
     * primero, que abarca las ventas de ambos; los demás se cierran con él.
     */
    turnoAbiertoDe(usuarioId) {
        const abiertos = this.turnos
            .filter(t => t.estado === 'abierto' && t.usuario?.id === usuarioId)
            .sort((a, b) => new Date(b.apertura) - new Date(a.apertura));
        if (abiertos.length === 0) return null;
        const limite = new Date(abiertos[0].apertura).getTime() - VENTANA_DUPLICADOS_MS;
        return abiertos.filter(t => new Date(t.apertura).getTime() >= limite).pop();
    }

    /** Turnos repetidos del mismo perfil que se cierran junto con `turno` */
    _duplicadosDe(turno) {
        if (turno.estado !== 'abierto') return this.turnos.filter(t => t.duplicadoDe === turno.id);
        const inicio = new Date(turno.apertura).getTime();
        return this.turnos.filter(t => t.id !== turno.id && t.estado === 'abierto' &&
            t.usuario?.id === turno.usuario?.id &&
            new Date(t.apertura).getTime() >= inicio &&
            new Date(t.apertura).getTime() - inicio <= VENTANA_DUPLICADOS_MS);
    }

    /** ¿El servidor ya tiene un turno abierto de este perfil? null si no se pudo preguntar */
    async _turnoAbiertoEnServidor(usuarioId) {
        if (!StorageManager.hayRed()) return null;
        let temporizador;
        try {
            const consulta = StorageManager.getUserCollection(STORAGE_KEYS.TURNOS)
                .where('usuario.id', '==', usuarioId).where('estado', '==', 'abierto')
                .get({ source: 'server' });
            consulta.catch(() => { /* se atiende abajo */ });
            const snap = await Promise.race([
                consulta,
                new Promise((_, rechazar) => { temporizador = setTimeout(() => rechazar(new Error('lento')), ESPERA_SERVIDOR_MS); })
            ]);
            return snap.docs.length ? snap.docs[0].data() : null;
        } catch (_) {
            return null;   // sin respuesta: abrir la caja no debe depender de la red
        } finally {
            clearTimeout(temporizador);
        }
    }

    turnoAbiertoActual() { return this.turnoAbiertoDe(perfilActual().id); }

    /** Cajas abiertas, sin contar los turnos repetidos de un mismo perfil */
    turnosAbiertos() {
        const abiertos = this.turnos.filter(t => t.estado === 'abierto');
        const repetidos = new Set(abiertos.map(t => t.usuario?.id)
            .map(id => this.turnoAbiertoDe(id)).filter(Boolean)
            .flatMap(t => this._duplicadosDe(t)).map(t => t.id));
        return abiertos.filter(t => !repetidos.has(t.id));
    }

    retirosDe(turnoId) {
        const turno = this.obtenerPorId(turnoId);
        const ids = new Set([turnoId, ...(turno ? this._duplicadosDe(turno).map(t => t.id) : [])]);
        return this.retiros.filter(r => ids.has(r.turnoId) && !r.anulado)
            .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
    }

    /** Cortes ya cerrados, del más reciente al más antiguo */
    cortesRecientes(limite = 5) {
        return this.turnos.filter(t => t.estado === 'cerrado' && !t.duplicadoDe)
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
        // C-17: cuando la venta trae el id del turno, se cuenta por turno (no por
        // la hora local, que puede cambiar durante el turno). Las ventas viejas
        // sin turnoId caen en la ventana de tiempo de siempre.
        const idsTurno = new Set([turno.id, ...this._duplicadosDe(turno).map(t => t.id)]);

        const ventas = (this._ventasManager?.obtenerTodas?.() || []).filter(v => {
            if (v.usuario?.id !== usuarioId) return false;
            if (v.turnoId) return idsTurno.has(v.turnoId);
            const f = new Date(v.fecha);
            return f >= desde && f <= hasta;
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
        const cerrados = this.turnos.filter(t => t.estado === 'cerrado' && !t.duplicadoDe && mismoDia(t.cierre, fecha));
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
            const abierto = this.turnoAbiertoDe(usuario.id) || await this._turnoAbiertoEnServidor(usuario.id);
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
            if (importe > hay) {
                // El corte es a ciegas: al cajero no se le dice cuánto debería haber (D-14)
                const admin = window.appInstance?.usuariosManager?.esAdministrador?.() === true;
                throw errorNegocio(admin
                    ? `En la caja debería haber $${hay.toFixed(2)}: no puedes retirar $${importe.toFixed(2)}`
                    : `No hay suficiente efectivo registrado en la caja para retirar $${importe.toFixed(2)}`);
            }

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
            // A-11: los turnos repetidos se cierran en cero; sus ventas y retiros ya están en este corte
            const duplicados = this._duplicadosDe(turno);
            duplicados.forEach(d => lote.update(StorageManager.getDocRef(STORAGE_KEYS.TURNOS, d.id), {
                estado: 'cerrado', cierre: cierre.toISOString(), duplicadoDe: turnoId,
                contado: 0, esperado: 0, diferencia: 0, cerradoPor: usuario,
                updatedAt: StorageManager.marcaServidor()
            }));
            this._auditoria?.registrarEn(lote, 'CAJA_CERRAR', {
                ...(duplicados.length && { turnosRepetidos: `${duplicados.length} (abiertos en otro equipo; incluidos en este corte)` }),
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
