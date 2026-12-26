// terminales.js - Módulo para gestión de terminales Mercado Pago Point
// Las terminales se consultan con la cuenta de Mercado Pago que el negocio
// conectó por OAuth (mpConexion.js); sin cuenta conectada no se puede cobrar.

import { StorageManager } from './storage.js';
import { sinDuplicar } from './util.js';
import { LIMITES } from './limites.js';
import { conCodigo, codigoCompleto } from './errores.js';

export class TerminalesManager {
    constructor() {
        this.terminales  = [];
        this.unsubscribe = null;
        this._auditoria  = null;
        this._enCurso    = new Set();
    }

    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    // ─── FIRESTORE ────────────────────────────────────────────────────────────

    /** Escucha las terminales; la promesa se cumple con la primera carga */
    iniciarEscucha(callback) {
        const escucha = StorageManager.escuchar('terminales', (terminales) => {
            this.terminales = terminales;
            if (callback) callback(terminales);
        });
        this.unsubscribe = escucha.detener;
        return escucha.primera;
    }

    detenerEscucha() {
        if (this.unsubscribe) this.unsubscribe();
    }

    // ─── ACCESO ───────────────────────────────────────────────────────────────

    obtenerTodas()          { return this.terminales; }
    obtenerActivas()        { return this.terminales.filter(t => t.activa); }
    obtenerPorId(id)        { return this.terminales.find(t => t.id === id); }
    obtenerPorTerminalId(tid){ return this.terminales.find(t => t.terminalId === tid); }

    // ─── CRUD ─────────────────────────────────────────────────────────────────

    /**
     * Agrega una terminal manualmente.
     * El usuario registra: nombre + terminalId (obtenido desde la app MP o el PDF de integración).
     *
     * @param {Object} datos
     *   datos.nombre      - Nombre descriptivo (ej: "Caja 1")
     *   datos.terminalId  - ID de la terminal en MP (ej: "NEWLAND_N950__N950NCB801293324")
     */
    async agregar(datos) {
        const { nombre, terminalId } = datos;

        if (!nombre?.trim())     return { success: false, message: 'El nombre es obligatorio' };
        if (!terminalId?.trim()) return { success: false, message: 'El Terminal ID es obligatorio' };

        const largo = this._mensajeLargo(nombre, terminalId);
        if (largo) return { success: false, message: largo };

        // Evitar Terminal IDs duplicados
        if (this.obtenerPorTerminalId(terminalId.trim())) {
            return { success: false, message: 'Ya existe una terminal con ese Terminal ID' };
        }

        const nueva = {
            nombre:       nombre.trim(),
            terminalId:   terminalId.trim(),
            activa:       true,
            fechaCreacion: new Date().toISOString()
        };

        const denegado = await this._exigirAdministrador();
        if (denegado) return denegado;
        return sinDuplicar(this._enCurso, `crear:${nueva.terminalId}`, async () => {
            const resultado = await StorageManager.add('terminales', nueva);

            if (resultado.success) {
                this._auditoria?.registrar('TERMINAL_CREAR', {
                    nombre:     nueva.nombre,
                    terminalId: nueva.terminalId
                });
                return { success: true, message: 'Terminal registrada correctamente', id: resultado.id };
            }

            return { success: false, message: conCodigo('No se pudo registrar la terminal. Revisa tu conexión', codigoCompleto('MP-011', resultado.original)) };
        });
    }

    /** Las terminales cobran a la cuenta del dueño: solo un administrador con NIP vigente (P-10) */
    async _exigirAdministrador() {
        const auth = await window.appInstance?.usuariosManager?.asegurarAdministrador?.('administrar las terminales');
        return auth && !auth.ok ? { success: false, cancelado: auth.cancelado, message: auth.message } : null;
    }

    _mensajeLargo(nombre = '', terminalId = '') {
        if (nombre.trim().length > LIMITES.nombreTerminal) return `El nombre no puede pasar de ${LIMITES.nombreTerminal} caracteres`;
        if (terminalId.trim().length > LIMITES.terminalId) return `El Terminal ID no puede pasar de ${LIMITES.terminalId} caracteres`;
        return null;
    }

    async actualizar(id, datos) {
        const terminal = this.obtenerPorId(id);
        if (!terminal) return { success: false, message: 'Terminal no encontrada' };

        const { nombre, terminalId, activa } = datos;

        if (nombre !== undefined && !nombre.trim()) {
            return { success: false, message: 'El nombre no puede estar vacío' };
        }
        if (terminalId !== undefined && !String(terminalId).trim()) {
            return { success: false, message: 'El Terminal ID no puede estar vacío' };
        }

        const largo = this._mensajeLargo(nombre, terminalId);
        if (largo) return { success: false, message: largo };

        // Validar que el nuevo terminalId no esté en uso por otra terminal
        if (terminalId && terminalId.trim() !== terminal.terminalId) {
            if (this.obtenerPorTerminalId(terminalId.trim())) {
                return { success: false, message: 'Ese Terminal ID ya está en uso por otra terminal' };
            }
        }

        const datosActualizados = {};
        if (nombre     !== undefined) datosActualizados.nombre     = nombre.trim();
        if (terminalId !== undefined) datosActualizados.terminalId = terminalId.trim();
        if (activa     !== undefined) datosActualizados.activa     = Boolean(activa);

        const denegado = await this._exigirAdministrador();
        if (denegado) return denegado;
        const resultado = await StorageManager.update('terminales', id, datosActualizados);

        if (resultado.success) {
            this._auditoria?.registrar('TERMINAL_EDITAR', {
                nombre:     datosActualizados.nombre     ?? terminal.nombre,
                terminalId: datosActualizados.terminalId ?? terminal.terminalId
            });
            return { success: true, message: 'Terminal actualizada correctamente' };
        }

        return { success: false, message: conCodigo('No se pudo actualizar la terminal. Revisa tu conexión', codigoCompleto('MP-012', resultado.original)) };
    }

    async eliminar(id) {
        const terminal = this.obtenerPorId(id);
        if (!terminal) return { success: false, message: 'Terminal no encontrada' };

        const denegado = await this._exigirAdministrador();
        if (denegado) return denegado;
        const resultado = await StorageManager.delete('terminales', id);

        if (resultado.success) {
            this._auditoria?.registrar('TERMINAL_ELIMINAR', {
                nombre:     terminal.nombre,
                terminalId: terminal.terminalId
            });
            return { success: true, message: 'Terminal eliminada' };
        }

        return { success: false, message: conCodigo('No se pudo eliminar la terminal. Revisa tu conexión', codigoCompleto('MP-013', resultado.original)) };
    }

    async toggleActiva(id) {
        const terminal = this.obtenerPorId(id);
        if (!terminal) return { success: false, message: 'Terminal no encontrada' };

        return await this.actualizar(id, { activa: !terminal.activa });
    }

    // ─── SINCRONIZACIÓN CON MP ────────────────────────────────────────────────

    /**
     * Obtiene la lista de terminales reales desde la API de MP
     * a través de la Cloud Function proxy.
     *
     * @param {MercadoPagoManager} mpManager
     * @returns {Array} Terminales de MP: [{ id, operating_mode, store_id, ... }]
     */
    async obtenerTerminalesDeMP(mpManager) {
        // El error llega a la vista: una falla no debe verse como "no hay terminales"
        return mpManager.obtenerTerminalesMP();
    }

    /**
     * Antes de cobrar: la terminal debe existir en la cuenta y estar en modo PDV,
     * o la order no le llega. Si no se puede consultar, no bloquea el cobro.
     *
     * @returns {{ok: boolean, mensaje?: string}}
     */
    async comprobarListaParaCobrar(terminalId, mpManager) {
        let lista;
        try {
            lista = await mpManager.obtenerTerminalesMP();
        } catch (err) {
            // Sin cuenta conectada la order tampoco se podría crear: se avisa ya
            if (err.codigo === 'cuenta-no-conectada') {
                return { ok: false, mensaje: mpManager._mensajeAmigable(err, 'MP-010') };
            }
            console.warn('[Terminales] No se pudo comprobar la terminal:', err);
            return { ok: true };
        }
        if (lista.length === 0) return { ok: true };

        const real = lista.find(t => t.id === terminalId);
        if (!real) {
            // Con la lista completa (50) puede haber más terminales sin listar
            if (lista.length >= 50) return { ok: true };
            return {
                ok: false,
                mensaje: 'Esta terminal no aparece en tu cuenta de Mercado Pago. Revisa su Terminal ID en Configuración → Terminales.'
            };
        }
        if (real.operating_mode !== 'PDV') {
            return {
                ok: false,
                mensaje: `La terminal está en modo ${real.operating_mode || 'desconocido'}, no en PDV. Actívalo en Configuración → Terminales → "Ver terminales en mi cuenta MP" y reinicia la terminal.`
            };
        }
        return { ok: true };
    }

    /**
     * Activa el modo PDV en una terminal mediante la API de MP.
     *
     * @param {string} terminalId
     * @param {MercadoPagoManager} mpManager
     */
    async activarPDV(terminalId, mpManager) {
        try {
            const resultado = await mpManager.activarModoPDV(terminalId);
            if (resultado.success) {
                this._auditoria?.registrar('TERMINAL_PDV_ACTIVADO', { terminalId });
            }
            return resultado;
        } catch (err) {
            return { success: false, error: mpManager._mensajeAmigable(err, 'MP-007') };
        }
    }
}