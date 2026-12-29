// cajaUI.js - Pantallas de la fase 4: gasto, corte de caja, clientes/fiado y
// baja de inventario.
//
// Ninguna es una pestaña nueva: son ventanas (modales) que se abren desde el
// panel de inicio, desde el botón «Fiado» del cobro y desde cada producto. El
// contenido se dibuja aquí y los datos viven en los managers; este archivo no
// guarda ni calcula nada de dinero por su cuenta.

import { escaparHTML as esc, redondearMoneda, leerNumero, veCostos, llevaInventario } from './util.js';
import { MOTIVOS_BAJA } from './productos.js';
import { METODOS_ABONO } from './clientes.js';
import { Reloj } from './reloj.js';

const dinero = (n) => `${n < 0 ? '−' : ''}$${Math.abs(Number(n) || 0).toFixed(2)}`;
const fechaHora = (iso) => new Date(iso).toLocaleString('es-MX', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
});
const hora = (iso) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

export class CajaUI {
    /** @param {object} app instancia de TiendaApp (managers, uiManager, modales) */
    constructor(app) {
        this.app = app;
        this._modoClientes = 'gestion';   // 'gestion' | 'elegir'
        this._alElegirCliente = null;
        this._clienteAbierto = null;      // id del cliente cuyo detalle se ve
        this._editandoCliente = false;    // el detalle muestra el formulario de edición
        this._busquedaClientes = '';
        this._resultadoCorte = null;      // corte recién cerrado, para mostrarlo
        this._bajaProductoId = null;
        this._enviando = false;
    }

    get ui() { return this.app.uiManager; }

    inicializar() {
        // Acciones del panel de inicio y de la tarjeta «Por cobrar»
        document.addEventListener('click', (e) => {
            const el = e.target.closest('[data-dashboard-accion]');
            if (!el) return;
            e.preventDefault();
            e.stopPropagation();
            const accion = el.dataset.dashboardAccion;
            if (accion === 'caja')     this.abrirCaja();
            if (accion === 'gasto')    this.abrirGasto();
            if (accion === 'clientes') this.abrirClientes('gestion');
            if (accion === 'cierre')   this.abrirCierre();
        }, true);

        for (const id of ['modalGasto', 'modalCaja', 'modalClientes', 'modalBaja', 'modalCierre']) {
            const modal = document.getElementById(id);
            if (!modal) continue;
            modal.addEventListener('click', (e) => { if (e.target === modal) this._cerrar(id); });
            modal.querySelectorAll('[data-cerrar-modal]').forEach(b =>
                b.addEventListener('click', () => this._cerrar(id)));
        }

        this._iniciarGasto();
        this._iniciarBaja();
        this._iniciarCierre();
        document.getElementById('clientesContenido')?.addEventListener('click', (e) => this._clickClientes(e));
        document.getElementById('clientesContenido')?.addEventListener('input', (e) => {
            if (e.target.id === 'clientesBuscar') {
                this._busquedaClientes = e.target.value;
                this._pintarListaClientes();
            }
        });
        document.getElementById('clientesContenido')?.addEventListener('submit', (e) => this._submitClientes(e));
        document.getElementById('cajaContenido')?.addEventListener('click', (e) => this._clickCaja(e));
        document.getElementById('cajaContenido')?.addEventListener('submit', (e) => this._submitCaja(e));
    }

    _cerrar(id) { this.app.cerrarModal(id); }

    /**
     * Los datos cambiaron (llegó una actualización de Firestore): se redibujan
     * las ventanas que estén abiertas, salvo que alguien esté escribiendo en
     * ellas, para no borrarle lo que lleva capturado.
     */
    refrescar() {
        const abierto = (id) => document.getElementById(id)?.style.display === 'flex';
        const sinCaptura = (id) => ![...document.querySelectorAll(`#${id} input`)]
            .some(i => i.type !== 'checkbox' && i.value !== '');
        if (abierto('modalCaja') && sinCaptura('cajaContenido')) this._pintarCaja();
        if (abierto('modalClientes') && sinCaptura('clientesContenido')) {
            if (this._clienteAbierto && !this.app.clientesManager.obtenerConCuenta(this._clienteAbierto)) { this._clienteAbierto = null; this._editandoCliente = false; }
            this._pintarClientes();
        }
    }

    _permiso(p, mensaje) {
        if (this.app.usuariosManager.tienePermiso(p)) return true;
        this.ui.advertencia(mensaje || 'Tu perfil no tiene permiso para esto');
        return false;
    }

    /** Evita doble toque mientras algo se guarda */
    async _una(fn) {
        if (this._enviando) return;
        this._enviando = true;
        try { return await fn(); } finally { this._enviando = false; }
    }

    // ═════════════════════════════════════════════════════════════
    // GASTO (N-05): monto + concepto, dos toques
    // ═════════════════════════════════════════════════════════════
    _iniciarGasto() {
        document.getElementById('formGasto')?.addEventListener('submit', (e) => {
            e.preventDefault();
            this._guardarGasto();
        });
        document.getElementById('gastoChips')?.addEventListener('click', (e) => {
            const chip = e.target.closest('[data-concepto]');
            if (!chip) return;
            const campo = document.getElementById('gastoConcepto');
            campo.value = chip.dataset.concepto;
            // Con el concepto elegido solo falta el monto
            document.getElementById('gastoMonto').focus();
        });
    }

    abrirGasto() {
        if (!this._permiso('caja', 'Tu perfil no puede registrar gastos')) return;
        const chips = this.app.gastosManager.conceptosFrecuentes(6);
        document.getElementById('gastoChips').innerHTML = chips.map(c =>
            `<button type="button" class="chip" data-concepto="${esc(c)}">${esc(c)}</button>`).join('');
        document.getElementById('gastoMonto').value = '';
        document.getElementById('gastoConcepto').value = '';
        document.getElementById('gastoDeCaja').checked = true;
        this.app.abrirModal('modalGasto');
        document.getElementById('gastoMonto').focus();
    }

    async _guardarGasto() {
        await this._una(async () => {
            const monto = document.getElementById('gastoMonto').value;
            const concepto = document.getElementById('gastoConcepto').value;
            const deCaja = document.getElementById('gastoDeCaja').checked;
            const r = await this.app.gastosManager.agregar({ monto, concepto, deCaja });
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this._cerrar('modalGasto');
            this.ui.exito(r.pendiente
                ? 'Gasto guardado en este equipo. Se sincroniza cuando vuelva internet.'
                : 'Gasto registrado');
            this.app.actualizarDashboard();
        });
    }

    // ═════════════════════════════════════════════════════════════
    // CORTE DE CAJA (N-02)
    // ═════════════════════════════════════════════════════════════
    abrirCaja() {
        if (!this._permiso('caja', 'Tu perfil no puede operar la caja')) return;
        this._resultadoCorte = null;
        this._pintarCaja();
        this.app.abrirModal('modalCaja');
    }

    _pintarCaja() {
        const cont = document.getElementById('cajaContenido');
        if (!cont) return;
        const caja = this.app.cajaManager;

        if (this._resultadoCorte) { cont.innerHTML = this._htmlResultadoCorte(this._resultadoCorte); return; }

        const turno = caja.turnoAbiertoActual();
        const recientes = caja.cortesRecientes(5);
        const historial = recientes.length ? `
            <h4 class="caja-subtitulo">Últimos cortes</h4>
            <ul class="caja-lista">${recientes.map(t => `
                <li><span>${esc(t.usuario?.nombre || '')} · ${fechaHora(t.cierre)}</span>
                    <span class="${t.diferencia === 0 ? '' : t.diferencia > 0 ? 'texto-ok' : 'texto-falta'}">
                        ${t.diferencia === 0 ? 'Cuadra' : t.diferencia > 0 ? `Sobra ${dinero(t.diferencia)}` : `Falta ${dinero(-t.diferencia)}`}
                    </span></li>`).join('')}
            </ul>` : '';

        if (!turno) {
            cont.innerHTML = `
                <p class="section-desc">Abre tu caja al empezar el turno. El sistema te dirá al cerrar cuánto efectivo debería haber.</p>
                <form id="formAbrirCaja" data-form="abrir">
                    <div class="form-group">
                        <label for="cajaFondo">Fondo con el que abres (efectivo para dar cambio)</label>
                        <input type="number" id="cajaFondo" step="0.01" min="0" inputmode="decimal" placeholder="0.00" required>
                    </div>
                    <div class="btn-row">
                        <button type="button" class="btn btn-secondary" data-cerrar-caja>Cancelar</button>
                        <button type="submit" class="btn btn-primary">🔓 Abrir caja</button>
                    </div>
                </form>
                ${historial}`;
            return;
        }

        const c = caja.calcular(turno);
        const retiros = caja.retirosDe(turno.id);
        const puedeAnular = this.app.usuariosManager.tienePermiso('registros_anular');
        // Conteo ciego: el esperado no se muestra hasta cerrar, para contar sin sesgo.
        cont.innerHTML = `
            <div class="info-panel is-primary">
                Caja de <strong>${esc(turno.usuario?.nombre || '')}</strong> abierta desde las ${hora(turno.apertura)} ·
                fondo ${dinero(turno.fondo)} · ${c.tickets} venta(s)
            </div>

            <h4 class="caja-subtitulo">Sacar dinero de la caja</h4>
            <form id="formRetiro" data-form="retiro" class="caja-form-fila">
                <input type="number" id="retiroMonto" step="0.01" min="0.01" inputmode="decimal" placeholder="Monto" required aria-label="Monto a retirar">
                <input type="text" id="retiroMotivo" maxlength="80" placeholder="Motivo (ej. depósito)" required aria-label="Motivo del retiro">
                <button type="submit" class="btn btn-secondary">Retirar</button>
            </form>
            ${retiros.length ? `<ul class="caja-lista">${retiros.map(r => `
                <li><span>${hora(r.fecha)} · ${esc(r.motivo)}</span>
                    <span>${dinero(r.monto)}${puedeAnular ? `
                        <button type="button" class="btn btn-link btn-sm" data-anular-retiro="${esc(r.id)}">anular</button>` : ''}</span></li>`).join('')}
            </ul>` : ''}

            <h4 class="caja-subtitulo">Cerrar y hacer el corte</h4>
            <form id="formCerrarCaja" data-form="cerrar">
                <div class="form-group">
                    <label for="cajaContado">Cuenta el efectivo que hay en la caja y escríbelo</label>
                    <input type="number" id="cajaContado" step="0.01" min="0" inputmode="decimal" placeholder="0.00" required>
                    <small class="field-hint">El sistema te mostrará lo esperado y la diferencia al cerrar.</small>
                </div>
                <div class="btn-row">
                    <button type="button" class="btn btn-secondary" data-cerrar-caja>Seguir vendiendo</button>
                    <button type="submit" class="btn btn-warning">🔒 Cerrar caja</button>
                </div>
            </form>
            ${historial}`;
    }

    _htmlResultadoCorte(corte) {
        const fila = (txt, valor, clase = '') => `<tr class="${clase}"><td>${txt}</td><td class="num">${valor}</td></tr>`;
        const d = corte.diferencia;
        const veredicto = d === 0
            ? '<div class="alert alert-success">✅ La caja cuadra.</div>'
            : d > 0
                ? `<div class="alert alert-warning">Sobran ${dinero(d)}.</div>`
                : `<div class="alert alert-danger">Faltan ${dinero(-d)}.</div>`;
        return `
            <h4 class="caja-subtitulo">Corte de ${esc(corte.turnoDe || '')} · ${hora(corte.apertura)} a ${hora(corte.cierre)}</h4>
            ${veredicto}
            <table class="caja-tabla">
                ${fila('Fondo inicial', dinero(corte.fondo))}
                ${fila('+ Efectivo recibido en ventas', dinero(corte.efectivoRecibido))}
                ${fila('− Cambio entregado', dinero(corte.cambioEntregado))}
                ${corte.devolucionesEfectivo ? fila('− Devoluciones en efectivo', dinero(corte.devolucionesEfectivo)) : ''}
                ${corte.abonosEfectivo ? fila('+ Abonos de clientes en efectivo', dinero(corte.abonosEfectivo)) : ''}
                ${corte.gastosCaja ? fila('− Gastos pagados de la caja', dinero(corte.gastosCaja)) : ''}
                ${corte.retiros ? fila('− Retiros', dinero(corte.retiros)) : ''}
                ${fila('Efectivo esperado', dinero(corte.esperado), 'total')}
                ${fila('Efectivo contado', dinero(corte.contado), 'total')}
                ${fila('Diferencia', dinero(corte.diferencia), 'total')}
            </table>
            <p class="field-hint">No son efectivo (no cuentan en la caja):
                tarjeta ${dinero(corte.ventasTarjeta)} · fiado ${dinero(corte.ventasFiado)}.</p>
            <div class="btn-row"><button type="button" class="btn btn-primary" data-cerrar-caja>Listo</button></div>`;
    }

    _clickCaja(e) {
        if (e.target.closest('[data-cerrar-caja]')) { this._cerrar('modalCaja'); return; }
        const anular = e.target.closest('[data-anular-retiro]');
        if (anular) this._anularRetiro(anular.dataset.anularRetiro);
    }

    _submitCaja(e) {
        e.preventDefault();
        const form = e.target.dataset.form;
        if (form === 'abrir')  this._abrirTurno();
        if (form === 'retiro') this._retirar();
        if (form === 'cerrar') this._cerrarTurno();
    }

    async _abrirTurno() {
        await this._una(async () => {
            const r = await this.app.cajaManager.abrir({ fondo: document.getElementById('cajaFondo').value });
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this.ui.exito('Caja abierta');
            this._cerrar('modalCaja');
            this.app.actualizarDashboard();
        });
    }

    async _retirar() {
        const turno = this.app.cajaManager.turnoAbiertoActual();
        if (!turno) return;
        await this._una(async () => {
            const r = await this.app.cajaManager.registrarRetiro(
                turno.id,
                document.getElementById('retiroMonto').value,
                document.getElementById('retiroMotivo').value);
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this.ui.exito('Retiro registrado');
            this._pintarCaja();
            this.app.actualizarDashboard();
        });
    }

    async _anularRetiro(id) {
        await this._una(async () => {
            const r = await this.app.cajaManager.anularRetiro(id);
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this.ui.exito('Retiro anulado');
            this._pintarCaja();
            this.app.actualizarDashboard();
        });
    }

    async _cerrarTurno() {
        const turno = this.app.cajaManager.turnoAbiertoActual();
        if (!turno) return;
        const contado = document.getElementById('cajaContado').value;
        await this._una(async () => {
            const monto = leerNumero(contado);
            // Un monto inválido no se confirma: cerrar() explica qué falta
            if (monto >= 0 && !await this.ui.confirmar(
                `Contaste ${dinero(monto)}. El corte ya no se puede modificar después de cerrar.`,
                { titulo: '¿Cerrar la caja?', textoAceptar: 'Cerrar caja', tipo: 'advertencia' })) return;
            const r = await this.app.cajaManager.cerrar(turno.id, contado);
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this._resultadoCorte = r.corte;
            this._pintarCaja();
            this.app.actualizarDashboard();
        });
    }

    // ═════════════════════════════════════════════════════════════
    // CLIENTES Y FIADO (N-01)
    // ═════════════════════════════════════════════════════════════
    /**
     * @param {'gestion'|'elegir'} modo  'elegir' se usa al cobrar a fiado:
     *        al tocar un cliente se llama a `alElegir(cliente)`.
     */
    abrirClientes(modo = 'gestion', alElegir = null) {
        if (!this._permiso('clientes', 'Tu perfil no puede llevar clientes ni fiado')) return;
        this._modoClientes = modo;
        this._alElegirCliente = alElegir;
        this._clienteAbierto = null;
        this._editandoCliente = false;
        this._busquedaClientes = '';
        this._pintarClientes();
        this.app.abrirModal('modalClientes');
        document.getElementById('clientesBuscar')?.focus();
    }

    _pintarClientes() {
        const cont = document.getElementById('clientesContenido');
        if (!cont) return;
        const mgr = this.app.clientesManager;
        const elegir = this._modoClientes === 'elegir';

        if (this._clienteAbierto) { cont.innerHTML = this._htmlDetalleCliente(this._clienteAbierto); return; }

        const total = mgr.totalPorCobrar();
        cont.innerHTML = `
            ${elegir
                ? `<div class="info-panel is-primary">Elige a quién se le fía esta venta de <strong>${dinero(this.app.ventasManager.calcularTotal())}</strong>.</div>`
                : `<div class="info-panel">Por cobrar en total: <strong>${dinero(total)}</strong></div>`}
            <input type="search" id="clientesBuscar" placeholder="Buscar por nombre o teléfono" value="${esc(this._busquedaClientes)}" autocomplete="off">
            <div id="clientesLista" class="clientes-lista"></div>
            <form id="formNuevoCliente" data-form="nuevo-cliente" class="caja-form-fila">
                <input type="text" id="nuevoClienteNombre" maxlength="60" placeholder="Nuevo cliente: nombre" required aria-label="Nombre del cliente nuevo">
                <input type="tel" id="nuevoClienteTelefono" maxlength="20" placeholder="Teléfono (opcional)" aria-label="Teléfono">
                <button type="submit" class="btn btn-secondary">➕ Agregar</button>
            </form>
            <div class="btn-row"><button type="button" class="btn btn-secondary" data-cerrar-clientes>Cerrar</button></div>`;
        this._pintarListaClientes();
    }

    _pintarListaClientes() {
        const lista = document.getElementById('clientesLista');
        if (!lista) return;
        const clientes = this.app.clientesManager.buscar(this._busquedaClientes)
            .filter(c => !(c.eliminado && this._modoClientes === 'elegir'));   // a uno borrado no se le vuelve a fiar
        if (!clientes.length) {
            lista.innerHTML = '<p class="text-muted">Sin clientes todavía. Agrega el primero abajo.</p>';
            return;
        }
        lista.innerHTML = clientes.map(c => `
            <button type="button" class="cliente-fila" data-cliente="${esc(c.id)}">
                <span>${esc(c.nombre)}${c.telefono ? ` <small>${esc(c.telefono)}</small>` : ''}</span>
                <span class="${c.saldo > 0 ? 'texto-falta' : 'texto-ok'}">${c.saldo > 0 ? `Debe ${dinero(c.saldo)}` : c.saldo < 0 ? `A favor ${dinero(-c.saldo)}` : 'Al corriente'}</span>
            </button>`).join('');
    }

    _htmlDetalleCliente(id) {
        const mgr = this.app.clientesManager;
        const c = mgr.obtenerConCuenta(id);
        if (!c) { this._clienteAbierto = null; return ''; }
        if (this._editandoCliente) {
            return `
            <form id="formEditarCliente" data-form="editar-cliente" class="caja-form">
                <div class="form-group">
                    <label for="editarClienteNombre">Nombre</label>
                    <input type="text" id="editarClienteNombre" maxlength="60" value="${esc(c.nombre)}" required>
                </div>
                <div class="form-group">
                    <label for="editarClienteTelefono">Teléfono (opcional)</label>
                    <input type="tel" id="editarClienteTelefono" maxlength="20" value="${esc(c.telefono || '')}">
                </div>
                <p class="field-hint">Los tickets y abonos anteriores conservan el nombre con el que se hicieron. El saldo no cambia.</p>
                <div class="btn-row">
                    <button type="button" class="btn btn-secondary" data-cancelar-edicion-cliente>Cancelar</button>
                    <button type="submit" class="btn btn-primary">Guardar cambios</button>
                </div>
            </form>`;
        }
        const saldo = mgr.saldoDe(id);
        const etiqueta = { fiado: 'Fiado', devolucion: 'Devolución', abono: 'Abono' };
        const movs = mgr.movimientosDe(id).slice(0, 30);
        const puedeAnular = this.app.usuariosManager.tienePermiso('registros_anular');
        return `
            <div class="info-panel ${saldo > 0 ? 'is-danger' : 'is-success'}">
                <strong>${esc(c.nombre)}</strong>${c.telefono ? ` · ${esc(c.telefono)}` : ''}<br>
                ${saldo > 0 ? `Debe ${dinero(saldo)}` : saldo < 0 ? `Saldo a su favor ${dinero(-saldo)}` : 'Al corriente'}
            </div>
            ${saldo > 0 ? `
            <form id="formAbono" data-form="abono" class="caja-form-fila">
                <input type="number" id="abonoMonto" step="0.01" min="0.01" max="${saldo}" inputmode="decimal" placeholder="Abono" required aria-label="Monto del abono">
                <select id="abonoMetodo" aria-label="Forma de pago del abono">
                    ${Object.entries(METODOS_ABONO).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}
                </select>
                <button type="submit" class="btn btn-primary">💵 Abonar</button>
            </form>` : ''}
            <h4 class="caja-subtitulo">Movimientos</h4>
            ${movs.length ? `<ul class="caja-lista">${movs.map(m => `
                <li class="${m.anulado ? 'anulado' : ''}">
                    <span>${fechaHora(m.fecha)} · ${etiqueta[m.tipo]}${m.tipo === 'abono' ? ` (${esc(METODOS_ABONO[m.metodo] || m.metodo || '')})` : m.ticket ? ` #${esc(m.ticket)}` : ''}${m.anulado ? ' · anulado' : ''}</span>
                    <span>${dinero(m.monto)}${m.anulado ? '' : ` <small class="text-muted">saldo ${dinero(m.saldoDespues)}</small>`}
                        ${m.tipo === 'abono' && !m.anulado && puedeAnular ? `<button type="button" class="btn btn-link btn-sm" data-anular-abono="${esc(m.id)}">anular</button>` : ''}</span>
                </li>`).join('')}</ul>` : '<p class="text-muted">Sin movimientos.</p>'}
            <div class="btn-row">
                <button type="button" class="btn btn-secondary" data-volver-clientes>← Clientes</button>
                ${c.eliminado ? '' : `<button type="button" class="btn btn-secondary" data-editar-cliente="${esc(id)}">✏️ Editar</button>
                ${puedeAnular ? `<button type="button" class="btn btn-danger" data-eliminar-cliente="${esc(id)}">🗑️ Eliminar</button>` : ''}`}
                ${this._modoClientes === 'elegir'
                    ? `<button type="button" class="btn btn-primary" data-elegir-cliente="${esc(id)}">Fiar a ${esc(c.nombre)}</button>` : ''}
            </div>`;
    }

    _clickClientes(e) {
        if (e.target.closest('[data-cerrar-clientes]')) { this._cerrar('modalClientes'); return; }
        if (e.target.closest('[data-volver-clientes]')) { this._clienteAbierto = null; this._editandoCliente = false; this._pintarClientes(); return; }
        if (e.target.closest('[data-editar-cliente]')) { this._editandoCliente = true; this._pintarClientes(); return; }
        if (e.target.closest('[data-cancelar-edicion-cliente]')) { this._editandoCliente = false; this._pintarClientes(); return; }
        const eliminarCliente = e.target.closest('[data-eliminar-cliente]');
        if (eliminarCliente) { this._eliminarCliente(eliminarCliente.dataset.eliminarCliente); return; }
        const elegir = e.target.closest('[data-elegir-cliente]');
        if (elegir) { this._elegirCliente(elegir.dataset.elegirCliente); return; }
        const anular = e.target.closest('[data-anular-abono]');
        if (anular) { this._anularAbono(anular.dataset.anularAbono); return; }
        const fila = e.target.closest('[data-cliente]');
        if (!fila) return;
        if (this._modoClientes === 'elegir') this._elegirCliente(fila.dataset.cliente);
        else { this._clienteAbierto = fila.dataset.cliente; this._pintarClientes(); }
    }

    _submitClientes(e) {
        e.preventDefault();
        const form = e.target.dataset.form;
        if (form === 'nuevo-cliente') this._crearCliente();
        if (form === 'abono') this._abonar();
        if (form === 'editar-cliente') this._editarCliente();
    }

    _elegirCliente(id, recienCreado = null) {
        // Un cliente recién creado puede tardar un instante en llegar a la lista local
        const c = this.app.clientesManager.obtenerPorId(id) || recienCreado;
        if (!c) return;
        const alElegir = this._alElegirCliente;
        this._cerrar('modalClientes');
        this._alElegirCliente = null;
        if (alElegir) alElegir({ id: c.id, nombre: c.nombre });
    }

    async _crearCliente() {
        await this._una(async () => {
            const nombre = document.getElementById('nuevoClienteNombre').value;
            const telefono = document.getElementById('nuevoClienteTelefono').value;
            const r = await this.app.clientesManager.crear({ nombre, telefono });
            if (r.duplicado && r.cliente) {
                // Ya existe: se usa el que está en lugar de crear otro con el mismo nombre
                this.ui.info(`${r.cliente.nombre} ya está registrado.`);
                if (this._modoClientes === 'elegir') this._elegirCliente(r.cliente.id, r.cliente);
                else { this._clienteAbierto = this.app.clientesManager.obtenerPorId(r.cliente.id) ? r.cliente.id : null; this._pintarClientes(); }
                return;
            }
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            if (this._modoClientes === 'elegir') { this._elegirCliente(r.cliente.id, r.cliente); return; }
            this.ui.exito('Cliente registrado');
            this._clienteAbierto = null;
            this._busquedaClientes = '';
            this._pintarClientes();
        });
    }

    async _editarCliente() {
        const id = this._clienteAbierto;
        await this._una(async () => {
            const r = await this.app.clientesManager.actualizar(id, {
                nombre: document.getElementById('editarClienteNombre').value,
                telefono: document.getElementById('editarClienteTelefono').value
            });
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            if (!r.sinCambios) this.ui.exito('Cliente actualizado');
            this._editandoCliente = false;
            this._pintarClientes();
        });
    }

    async _eliminarCliente(id) {
        const c = this.app.clientesManager.obtenerPorId(id);
        if (!c) return;
        if (!await this.ui.confirmar(`¿Eliminar a ${c.nombre}? Sus tickets y abonos anteriores se conservan.`, {
            tipo: 'peligro', titulo: 'Eliminar cliente', textoAceptar: 'Eliminar'
        })) return;
        await this._una(async () => {
            const r = await this.app.clientesManager.eliminar(id);
            if (!r.success) { if (!r.enProceso && !r.cancelado) this.ui.advertencia(r.message); return; }
            this.ui.exito('Cliente eliminado');
            this._clienteAbierto = null;
            this._pintarClientes();
            this.app.actualizarDashboard();
        });
    }

    async _abonar() {
        const id = this._clienteAbierto;
        await this._una(async () => {
            const r = await this.app.clientesManager.registrarAbono(
                id,
                document.getElementById('abonoMonto').value,
                document.getElementById('abonoMetodo').value);
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this.ui.exito(r.saldo > 0 ? `Abono registrado. Resta ${dinero(r.saldo)}` : 'Abono registrado. Cuenta saldada');
            this._pintarClientes();
            this.app.actualizarDashboard();
        });
    }

    async _anularAbono(id) {
        await this._una(async () => {
            const r = await this.app.clientesManager.anularAbono(id);
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this.ui.exito('Abono anulado');
            this._pintarClientes();
            this.app.actualizarDashboard();
        });
    }

    // ═════════════════════════════════════════════════════════════
    // CIERRE DEL DÍA (C-03)
    // ═════════════════════════════════════════════════════════════
    _iniciarCierre() {
        document.getElementById('cierreFecha')?.addEventListener('change', () => this._pintarCierre());
        document.getElementById('btnCierreCopiar')?.addEventListener('click', () => this._copiarCierre());
        document.getElementById('btnCierreCompartir')?.addEventListener('click', () => this._compartirCierre());
    }

    abrirCierre() {
        if (!this.app.usuariosManager.puedeVerResumenDelDia()) {
            this.ui.advertencia('Tu perfil no puede ver el resumen del día');
            return;
        }
        const campo = document.getElementById('cierreFecha');
        const hoy = Reloj.dia();
        campo.max = hoy;
        campo.min = this.app.ventasManager.primerDiaConDetalle?.() || '';
        campo.value = hoy;
        this._pintarCierre();
        this.app.abrirModal('modalCierre');
    }

    _cierreActual() {
        const dia = document.getElementById('cierreFecha').value || Reloj.dia();
        const [a, m, d] = dia.split('-').map(Number);
        const cierre = this.app.cierreManager.generar(new Date(a, m - 1, d, 12));
        return { cierre, texto: this.app.cierreManager.aTexto(cierre) };
    }

    _pintarCierre() {
        const { cierre, texto } = this._cierreActual();
        // Se escapa el texto y solo se convierten en negritas los *asteriscos* de WhatsApp
        document.getElementById('cierreTexto').innerHTML = esc(texto)
            .replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
        const hayDatos = !cierre.error;
        document.getElementById('btnCierreCopiar').disabled = !hayDatos;
        document.getElementById('btnCierreCompartir').disabled = !hayDatos;
    }

    async _copiarCierre() {
        const { texto } = this._cierreActual();
        try {
            await navigator.clipboard.writeText(texto);
        } catch (_) {
            const area = document.createElement('textarea');
            area.value = texto;
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            try { document.execCommand('copy'); } catch (__) { /* sin portapapeles */ }
            area.remove();
        }
        this.ui.exito('Resumen copiado. Pégalo donde quieras.');
    }

    async _compartirCierre() {
        const { texto } = this._cierreActual();
        if (navigator.share) {
            try { await navigator.share({ text: texto }); return; }
            catch (e) { if (e?.name === 'AbortError') return; }
        }
        window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
    }

    // ═════════════════════════════════════════════════════════════
    // BAJA DE INVENTARIO (N-03)
    // ═════════════════════════════════════════════════════════════
    _iniciarBaja() {
        const select = document.getElementById('bajaMotivo');
        if (select) {
            select.innerHTML = Object.entries(MOTIVOS_BAJA)
                .map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
        }
        document.getElementById('bajaCantidad')?.addEventListener('input', () => this._previsualizarBaja());
        document.getElementById('formBaja')?.addEventListener('submit', (e) => {
            e.preventDefault();
            this._guardarBaja();
        });
    }

    abrirBaja(productoId) {
        if (!this._permiso('productos_editar', 'Tu perfil no puede dar de baja productos')) return;
        const p = this.app.productosManager.obtenerPorId(productoId);
        if (!p) { this.ui.error('El producto ya no está disponible'); return; }
        this._bajaProductoId = productoId;
        const unidad = p.esGranel ? 'kg' : 'pieza(s)';
        document.getElementById('bajaProducto').textContent = llevaInventario()
            ? `${p.nombre} · hay ${p.esGranel ? Number(p.stock).toFixed(3) : p.stock} ${unidad}` : p.nombre;
        const cantidad = document.getElementById('bajaCantidad');
        cantidad.value = '';
        cantidad.step = p.esGranel ? '0.001' : '1';
        document.getElementById('bajaCantidadEtiqueta').textContent = p.esGranel ? 'Cantidad que se pierde (kg)' : 'Cantidad que se pierde (piezas)';
        document.getElementById('bajaMotivo').value = 'danado';
        document.getElementById('bajaNota').value = '';
        this._previsualizarBaja();
        this.app.abrirModal('modalBaja');
        cantidad.focus();
    }

    _previsualizarBaja() {
        const conCostos = veCostos();
        document.getElementById('bajaCosto').classList.toggle('hidden', !conCostos);
        if (!conCostos) return;
        const costo = this.app.productosManager.costoDeBaja(
            this._bajaProductoId, document.getElementById('bajaCantidad').value);
        document.getElementById('bajaCosto').textContent = `Costo que se pierde: ${dinero(costo)}`;
    }

    async _guardarBaja() {
        await this._una(async () => {
            if (navigator.onLine === false) {
                this.ui.advertencia('La baja necesita internet para registrarse bien. Inténtalo cuando vuelva la red.');
                return;
            }
            const r = await this.app.productosManager.registrarBaja({
                productoId: this._bajaProductoId,
                cantidad: document.getElementById('bajaCantidad').value,
                motivo: document.getElementById('bajaMotivo').value,
                nota: document.getElementById('bajaNota').value
            });
            if (!r.success) { if (!r.enProceso) this.ui.advertencia(r.message); return; }
            this._cerrar('modalBaja');
            this.ui.exito(veCostos() ? `Baja registrada. Se perdieron ${dinero(r.baja?.costoPerdido ?? 0)} de costo.` : 'Baja registrada');
            this.app.actualizarVistaProductos();
            this.app.actualizarSelectVentas();
            this.app.actualizarDashboard();
        });
    }
}

// Reexporta utilidades por si otra pantalla las necesita
export { redondearMoneda, leerNumero };
