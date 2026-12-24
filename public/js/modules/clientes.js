// clientes.js - Clientes, fiado y abonos (N-01)
//
// El tendero lleva el fiado en una libreta; aquí queda así de simple:
//   • Un cliente es solo nombre (y teléfono si se quiere). Sin límites ni
//     intereses al inicio.
//   • Vender «a fiado» es una venta normal con método de pago «fiado» y el
//     cliente anotado. El fiado NO es efectivo: no entra a la caja.
//   • Un abono es dinero que el cliente entrega después. En efectivo entra a
//     la caja del turno; con otro medio (transferencia…) solo baja la deuda.
//
// SALDO = lo fiado − lo devuelto − lo abonado. No se guarda: se CALCULA con los
// registros, así nunca se descuadra, ni siquiera con ventas hechas sin
// conexión o devoluciones posteriores.
//
// Clientes: se pueden crear, consultar, modificar (nombre y teléfono) y
// eliminar. Eliminar solo se permite si el cliente no debe nada, y pide NIP.
//
// Las ventas y los abonos son solo de agregar. Un abono equivocado se ANULA
// (queda marcado; pide NIP), no se borra.

import { StorageManager, STORAGE_KEYS } from './storage.js';
import {
    leerMonto, redondearMoneda, perfilActual, sinAcentos, resultadoError,
    errorNegocio, exigirAutorizacion, esDevolucion, fechaDeVenta
} from './util.js';

const LONGITUD_MAXIMA_NOMBRE   = 60;
const LONGITUD_MAXIMA_TELEFONO = 20;

export const METODOS_ABONO = { efectivo: 'Efectivo', otro: 'Transferencia u otro' };

export class ClientesManager {
    constructor() {
        this.clientes = [];
        this.abonos   = [];
        this._unsubClientes = null;
        this._unsubAbonos   = null;
        this._ventasManager = null;
        this._auditoria     = null;
        this._enCurso       = new Set();
    }

    setVentasManager(mgr)    { this._ventasManager = mgr; }
    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    iniciarEscucha(callback) {
        this._unsubClientes = StorageManager.onSnapshot(STORAGE_KEYS.CLIENTES, (clientes) => {
            this.clientes = clientes;
            if (callback) callback();
        }, { incremental: STORAGE_KEYS.CLIENTES, borrables: true });
        // Los abonos solo se agregan o anulan (nunca se borran): sincronización incremental
        this._unsubAbonos = StorageManager.onSnapshot(STORAGE_KEYS.ABONOS, (abonos) => {
            this.abonos = abonos;
            if (callback) callback();
        }, { incremental: STORAGE_KEYS.ABONOS });
    }

    detenerEscucha() {
        this._unsubClientes?.(); this._unsubAbonos?.();
        this._unsubClientes = this._unsubAbonos = null;
        this.clientes = []; this.abonos = [];
    }

    // ─── CONSULTAS ───────────────────────────────────────────────────────

    /** ¿El administrador activó el fiado en Configuración? */
    fiadoActivo() { return window.configuracionManager?.permitirFiado?.() !== false; }

    /**
     * ¿Se muestran las opciones de clientes y fiado? Sí si el fiado está activo
     * o si todavía hay saldos por cobrar (los abonos deben poder registrarse).
     */
    visible() { return this.fiadoActivo() || this.totalPorCobrar() > 0; }

    obtenerPorId(id) { return this.clientes.find(c => c.id === id) || null; }

    /** Ventas a fiado (y sus devoluciones) de un cliente */
    _ventasFiadoDe(clienteId) {
        // De TODO el historial: la deuda de un cliente no caduca con la ventana de ventas
        const ventas = this._ventasManager?.obtenerFiado?.() || this._ventasManager?.obtenerTodas?.() || [];
        return ventas.filter(v => v.metodoPago === 'fiado' && v.cliente?.id === clienteId);
    }

    /**
     * Saldo de cada persona con movimientos, a partir de las ventas a fiado y
     * los abonos, NO de la lista de clientes (A-14): un fiado hecho sin conexión
     * puede llegar después de que otro equipo borró al cliente, y esa deuda
     * también se cobra.
     * @returns {Map<string, {saldo: number, nombre: string}>}
     */
    _saldos() {
        const saldos = new Map();
        const sumar = (id, monto, nombre) => {
            if (!id) return;
            const s = saldos.get(id) || { saldo: 0, nombre: '' };
            s.saldo += Number(monto) || 0;
            if (nombre) s.nombre = nombre;
            saldos.set(id, s);
        };
        const ventas = this._ventasManager?.obtenerFiado?.() || this._ventasManager?.obtenerTodas?.() || [];
        for (const v of ventas) if (v.metodoPago === 'fiado') sumar(v.cliente?.id, v.total, v.cliente?.nombre);
        for (const a of this.abonos) if (!a.anulado) sumar(a.clienteId, -(Number(a.monto) || 0), a.clienteNombre);
        for (const s of saldos.values()) s.saldo = redondearMoneda(s.saldo);
        return saldos;
    }

    /** Clientes borrados que todavía deben (o tienen saldo a favor) */
    _eliminadosConSaldo(saldos = this._saldos()) {
        const vivos = new Set(this.clientes.map(c => c.id));
        return [...saldos].filter(([id, s]) => !vivos.has(id) && s.saldo !== 0)
            .map(([id, s]) => ({ id, nombre: `${s.nombre || 'Cliente'} (cliente eliminado)`, saldo: s.saldo, eliminado: true }));
    }

    /** Cliente de la lista o, si ya se borró, el que aún tiene saldo */
    obtenerConCuenta(id) {
        return this.obtenerPorId(id) || this._eliminadosConSaldo().find(c => c.id === id) || null;
    }

    _abonosVigentesDe(clienteId) {
        return this.abonos.filter(a => a.clienteId === clienteId && !a.anulado);
    }

    /** Lo que el cliente debe. Un número negativo sería saldo a su favor. */
    saldoDe(clienteId) {
        const fiado   = this._ventasFiadoDe(clienteId).reduce((s, v) => s + (Number(v.total) || 0), 0);
        const abonado = this._abonosVigentesDe(clienteId).reduce((s, a) => s + (Number(a.monto) || 0), 0);
        return redondearMoneda(fiado - abonado);
    }

    /**
     * Saldo justo después de fiar `venta`. La escucha de ventas puede tardar un
     * instante en traer la venta recién guardada (sobre todo con un cliente
     * nuevo): si todavía no está en la lista, se suma aquí para que el aviso
     * muestre saldo anterior + nueva venta y no «debe $0.00».
     */
    saldoTrasVenta(clienteId, venta) {
        const saldo = this.saldoDe(clienteId);
        if (!venta?.id) return saldo;
        const yaContada = this._ventasFiadoDe(clienteId).some(v => v.id === venta.id);
        return yaContada ? saldo : redondearMoneda(saldo + (Number(venta.total) || 0));
    }

    /** Clientes con su saldo, primero los que más deben (incluye borrados con saldo) */
    obtenerConSaldo() {
        const saldos = this._saldos();
        return this.clientes
            .map(c => ({ ...c, saldo: saldos.get(c.id)?.saldo ?? 0 }))
            .concat(this._eliminadosConSaldo(saldos))
            .sort((a, b) => (b.saldo - a.saldo) || a.nombre.localeCompare(b.nombre, 'es'));
    }

    /** Búsqueda por nombre o teléfono, sin importar acentos ni mayúsculas */
    buscar(termino) {
        const t = sinAcentos(termino);
        const todos = this.obtenerConSaldo();
        if (!t) return todos;
        return todos.filter(c => sinAcentos(c.nombre).includes(t) || sinAcentos(c.telefono).includes(t));
    }

    /** Total que los clientes deben (solo saldos positivos) */
    totalPorCobrar() {
        return redondearMoneda([...this._saldos().values()]
            .filter(c => c.saldo > 0)
            .reduce((s, c) => s + c.saldo, 0));
    }

    clientesConDeuda() {
        return this.obtenerConSaldo().filter(c => c.saldo > 0);
    }

    /** Fiado vendido a fiado en un periodo (neto de devoluciones), para reportes */
    totalFiadoEntre(inicio, fin) {
        const ventas = this._ventasManager?.obtenerTodas?.() || [];
        return redondearMoneda(ventas
            .filter(v => v.metodoPago === 'fiado' && new Date(fechaDeVenta(v)) >= inicio && new Date(fechaDeVenta(v)) <= fin)
            .reduce((s, v) => s + (Number(v.total) || 0), 0));
    }

    /** Abonos vigentes entre dos momentos (todos los medios) */
    abonosEntre(inicio, fin) {
        return this.abonos.filter(a => !a.anulado && new Date(a.fecha) >= new Date(inicio) && new Date(a.fecha) <= new Date(fin));
    }

    /** Abonos en EFECTIVO de un perfil en un turno: entran a la caja */
    abonosEnEfectivoDeCaja({ usuarioId, desde, hasta = new Date() }) {
        return redondearMoneda(this.abonosEntre(desde, hasta)
            .filter(a => a.metodo === 'efectivo' && a.usuario?.id === usuarioId)
            .reduce((s, a) => s + (Number(a.monto) || 0), 0));
    }

    /**
     * Historial de un cliente: fiados, devoluciones y abonos, del más reciente
     * al más antiguo. `saldoDespues` es el saldo tras cada movimiento.
     */
    movimientosDe(clienteId) {
        const mov = [];
        for (const v of this._ventasFiadoDe(clienteId)) {
            mov.push({
                id: v.id, tipo: esDevolucion(v) ? 'devolucion' : 'fiado', fecha: v.fecha,
                monto: Number(v.total) || 0,   // fiado positivo; devolución negativa
                ticket: this._ventasManager?.obtenerNumeroTicket?.(v) ?? ''
            });
        }
        for (const a of this.abonos.filter(x => x.clienteId === clienteId)) {
            mov.push({
                id: a.id, tipo: 'abono', fecha: a.fecha, monto: -(Number(a.monto) || 0),
                metodo: a.metodo, anulado: Boolean(a.anulado), usuario: a.usuario?.nombre
            });
        }
        mov.sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
        let acumulado = 0;
        for (const m of mov) {
            if (!m.anulado) acumulado = redondearMoneda(acumulado + m.monto);
            m.saldoDespues = acumulado;
        }
        return mov.reverse();
    }

    // ─── ESCRITURAS ──────────────────────────────────────────────────────

    /** Crea un cliente. Funciona sin conexión. */
    async crear({ nombre, telefono = '' }) {
        try {
            const { nombre: limpio, telefono: tel } = this._limpiarDatos({ nombre, telefono });
            const existente = this.clientes.find(c => sinAcentos(c.nombre) === sinAcentos(limpio));
            if (existente) {
                return { success: false, duplicado: true, cliente: existente,
                    message: `Ya existe un cliente llamado "${existente.nombre}"` };
            }
            if (this._enCurso.has('crear:' + sinAcentos(limpio))) {
                return { success: false, enProceso: true, message: 'El cliente ya se está guardando' };
            }
            this._enCurso.add('crear:' + sinAcentos(limpio));

            try {
                const usuario = perfilActual();
                const ref = StorageManager.getDocRef(STORAGE_KEYS.CLIENTES);
                const cliente = { nombre: limpio, ...(tel && { telefono: tel }) };
                const lote = StorageManager.lote();
                lote.set(ref, {
                    ...cliente, creadoPor: usuario,
                    createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor()
                });
                this._auditoria?.registrarEn(lote, 'CLIENTE_CREAR', { nombre: limpio, ...(tel && { telefono: tel }) }, usuario);
                const { pendiente } = await StorageManager.confirmarLote(lote);
                return { success: true, pendiente, cliente: { ...cliente, id: ref.id }, message: 'Cliente registrado' };
            } finally {
                this._enCurso.delete('crear:' + sinAcentos(limpio));
            }
        } catch (error) {
            return resultadoError(error, 'No se pudo registrar el cliente', 'CLI-001');
        }
    }

    /** Valida y limpia nombre y teléfono (lanza errores de negocio) */
    _limpiarDatos({ nombre, telefono = '' }) {
        const limpio = String(nombre ?? '').trim().replace(/\s+/g, ' ');
        if (!limpio) throw errorNegocio('Escribe el nombre del cliente');
        if (limpio.length > LONGITUD_MAXIMA_NOMBRE) {
            throw errorNegocio(`El nombre no puede pasar de ${LONGITUD_MAXIMA_NOMBRE} caracteres`);
        }
        const tel = String(telefono ?? '').trim();
        if (tel.length > LONGITUD_MAXIMA_TELEFONO) throw errorNegocio('El teléfono es demasiado largo');
        return { nombre: limpio, telefono: tel };
    }

    /**
     * Modifica el nombre y/o el teléfono de un cliente. No cambia su saldo ni su
     * historial: los tickets y abonos anteriores conservan el nombre con que se hicieron.
     */
    async actualizar(id, { nombre, telefono = '' }) {
        const llave = `editar:${id}`;
        if (this._enCurso.has(llave)) return { success: false, enProceso: true, message: 'El cliente ya se está guardando' };
        this._enCurso.add(llave);
        try {
            const actual = this.obtenerPorId(id);
            if (!actual) throw errorNegocio('Cliente no encontrado');
            const datos = this._limpiarDatos({ nombre, telefono });
            const otro = this.clientes.find(c => c.id !== id && sinAcentos(c.nombre) === sinAcentos(datos.nombre));
            if (otro) throw errorNegocio(`Ya existe un cliente llamado "${otro.nombre}"`);
            if (datos.nombre === actual.nombre && datos.telefono === (actual.telefono || '')) {
                return { success: true, sinCambios: true, message: 'No hubo cambios' };
            }

            const usuario = perfilActual();
            const lote = StorageManager.lote();
            lote.update(StorageManager.getDocRef(STORAGE_KEYS.CLIENTES, id), {
                nombre: datos.nombre,
                telefono: datos.telefono,
                updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'CLIENTE_EDITAR', {
                antes: `${actual.nombre}${actual.telefono ? ` (${actual.telefono})` : ''}`,
                despues: `${datos.nombre}${datos.telefono ? ` (${datos.telefono})` : ''}`
            }, usuario);
            const { pendiente } = await StorageManager.confirmarLote(lote);
            return { success: true, pendiente, cliente: { ...actual, ...datos }, message: 'Cliente actualizado' };
        } catch (error) {
            return resultadoError(error, 'No se pudo actualizar el cliente', 'CLI-002');
        } finally {
            this._enCurso.delete(llave);
        }
    }

    /**
     * Elimina un cliente. Solo si no debe nada (ni tiene saldo a favor): así no
     * se pierde dinero por cobrar. Sus tickets y abonos anteriores se conservan.
     * Pide NIP y conexión, igual que anular un abono.
     */
    async eliminar(id) {
        const llave = `eliminar:${id}`;
        if (this._enCurso.has(llave)) return { success: false, enProceso: true, message: 'El cliente ya se está eliminando' };
        this._enCurso.add(llave);
        try {
            const cliente = this.obtenerPorId(id);
            if (!cliente) throw errorNegocio('Cliente no encontrado');
            const saldo = this.saldoDe(id);
            if (saldo > 0) {
                throw errorNegocio(`${cliente.nombre} debe $${saldo.toFixed(2)}. Registra los abonos antes de eliminarlo.`);
            }
            if (saldo < 0) {
                throw errorNegocio(`${cliente.nombre} tiene $${(-saldo).toFixed(2)} a su favor. Resuélvelo antes de eliminarlo.`);
            }

            const denegado = await exigirAutorizacion('anularRegistros', 'eliminar clientes');
            if (denegado) return denegado;

            const usuario = perfilActual();
            const lote = StorageManager.lote();
            lote.delete(StorageManager.getDocRef(STORAGE_KEYS.CLIENTES, id));
            StorageManager.marcarEliminado(lote, STORAGE_KEYS.CLIENTES, id);
            this._auditoria?.registrarEn(lote, 'CLIENTE_ELIMINAR', {
                nombre: cliente.nombre, ...(cliente.telefono && { telefono: cliente.telefono })
            }, usuario);
            await StorageManager.confirmarLote(lote);
            return { success: true, message: 'Cliente eliminado' };
        } catch (error) {
            return resultadoError(error, 'No se pudo eliminar el cliente', 'CLI-003');
        } finally {
            this._enCurso.delete(llave);
        }
    }

    /**
     * Registra un abono. No puede ser mayor que lo que el cliente debe según
     * este equipo. Si dos equipos abonan a la vez y entre ambos se pasan (A-15),
     * los dos abonos son dinero recibido y se conservan: el excedente queda como
     * saldo a favor, visible en la ficha, y se descuenta del siguiente fiado.
     * @param {string} clienteId
     * @param {number|string} monto
     * @param {'efectivo'|'otro'} [metodo]
     */
    async registrarAbono(clienteId, monto, metodo = 'efectivo') {
        const llave = `abono:${clienteId}`;
        if (this._enCurso.has(llave)) {
            return { success: false, enProceso: true, message: 'El abono ya se está guardando' };
        }
        this._enCurso.add(llave);
        try {
            const cliente = this.obtenerConCuenta(clienteId);
            if (!cliente) throw errorNegocio('Cliente no encontrado');
            if (!Object.keys(METODOS_ABONO).includes(metodo)) throw errorNegocio('Medio de pago no válido');
            const importe = leerMonto(monto);
            if (importe === null) throw errorNegocio('Escribe un monto mayor a 0');
            const saldo = this.saldoDe(clienteId);
            if (!(saldo > 0)) throw errorNegocio(`${cliente.nombre} no tiene saldo pendiente`);
            if (importe > saldo) {
                throw errorNegocio(`El abono ($${importe.toFixed(2)}) es mayor que lo que debe ($${saldo.toFixed(2)})`);
            }

            const usuario = perfilActual();
            const ref = StorageManager.getDocRef(STORAGE_KEYS.ABONOS);
            const lote = StorageManager.lote();
            lote.set(ref, {
                clienteId, clienteNombre: cliente.nombre, monto: importe, metodo,
                fecha: new Date().toISOString(), usuario,
                createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'ABONO_REGISTRAR', {
                cliente: cliente.nombre, monto: `$${importe.toFixed(2)}`,
                medio: METODOS_ABONO[metodo], saldoAntes: `$${saldo.toFixed(2)}`,
                saldoDespues: `$${redondearMoneda(saldo - importe).toFixed(2)}`
            }, usuario);

            const { pendiente } = await StorageManager.confirmarLote(lote);
            return {
                success: true, pendiente, id: ref.id,
                saldo: redondearMoneda(saldo - importe),
                message: pendiente ? 'Abono guardado; se sincroniza al volver el internet' : 'Abono registrado'
            };
        } catch (error) {
            return resultadoError(error, 'No se pudo registrar el abono', 'CLI-004');
        } finally {
            this._enCurso.delete(llave);
        }
    }

    /** Anula un abono (no se borra). Pide NIP y conexión. */
    async anularAbono(abonoId) {
        try {
            const abono = this.abonos.find(a => a.id === abonoId);
            if (!abono) throw errorNegocio('Abono no encontrado');
            if (abono.anulado) throw errorNegocio('Este abono ya estaba anulado');

            const denegado = await exigirAutorizacion('anularRegistros', 'anular abonos');
            if (denegado) return denegado;

            const usuario = perfilActual();
            const lote = StorageManager.lote();
            lote.update(StorageManager.getDocRef(STORAGE_KEYS.ABONOS, abonoId), {
                anulado: true, anuladoPor: usuario, anuladoEn: new Date().toISOString(),
                updatedAt: StorageManager.marcaServidor()
            });
            this._auditoria?.registrarEn(lote, 'ABONO_ANULAR', {
                cliente: abono.clienteNombre, monto: `$${Number(abono.monto).toFixed(2)}`
            }, usuario);
            await StorageManager.confirmarLote(lote);
            return { success: true, message: 'Abono anulado' };
        } catch (error) {
            return resultadoError(error, 'No se pudo anular el abono', 'CLI-005');
        }
    }
}
