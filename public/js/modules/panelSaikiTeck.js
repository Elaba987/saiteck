// panelSaikiTeck.js - Panel SaikiTeck (V 1.7): la administración del negocio de SaikiTeck.
//
// Solo lo ven las cuentas de SAITECK_ADMIN_UIDS (functions/.env) con un perfil
// administrador. Ocultar la sección es comodidad: quien autoriza cada acción es
// la Cloud Function panelSaiTeck, y firestore.rules cierra estas colecciones.
//
//   Clientes      contacto, plan, cuota, próxima fecha de pago e historial de pagos
//   Licencias     claves de licencia permanente (LIC-…), de un solo uso
//   Claves de productos   paquetes y claves SAI-… (la pantalla la maneja app.js)
//   Solicitudes   formularios de la página de ventas
//   Historial     quién cambió planes, cuentas y pagos, y quién generó claves

import { escaparHTML as esc, aFechaISOLocal, fechaLocalDesdeISO, sumarDiasISO, sinAcentos, cifraTarjeta } from './util.js';
import { llamarFuncion, llamarComoAdministracion } from './servidor.js';
import { descargarArchivoTexto } from './descargas.js';
import { mensajeDeError } from './errores.js';
import { DIAS_PRUEBA, DIAS_CONSERVACION } from './planes.js';

const FUNCION = 'panelSaiTeck';
const CODIGO_ERROR = 'PNL-001';
const DIAS_AVISO = 5;             // igual que en functions/panel.js
const CADA_CUANTO_AVISAR_MS = 10 * 60 * 1000;

const PLANES = { basico: 'Básico', pro: 'Pro', completa: 'Licencia permanente' };
/** Precio publicado del complemento de Mercado Pago para el plan Básico */
const PRECIO_COMPLEMENTO = '$89';
const PERIODOS = { mensual: 'al mes', anual: 'al año', ninguno: 'sin cobro periódico' };
const METODOS = { transferencia: 'Transferencia', efectivo: 'Efectivo', tarjeta: 'Tarjeta o Mercado Pago', otro: 'Otro' };
const ACCESOS = { prueba: 'Prueba gratis', suscripcion: 'Periodo pagado', libre: 'Sin vencimiento' };
const ESTADOS_SOLICITUD = {
    nueva: ['Nueva', 'badge-warning'], contactada: ['Contactada', 'badge-solid'],
    cliente: ['Ya es cliente', 'badge-success'], descartada: ['Descartada', 'badge-danger']
};
const ESTADOS_PAGO = {
    vencido: ['Pago vencido', 'badge-danger', 0], porVencer: ['Por vencer', 'badge-warning', 1],
    alCorriente: ['Al corriente', 'badge-success', 2], sinFecha: ['Sin fecha de pago', 'badge-warning', 3],
    prueba: ['En prueba gratis', 'badge-solid', 2],
    licencia: ['Sin mensualidad', 'badge-success', 4], sinCobro: ['Sin cobro periódico', 'badge-solid', 5]
};

/**
 * Situación de pago de un cliente en el día `hoy` ('YYYY-MM-DD'). Con licencia
 * permanente la mensualidad ya no corre; la renovación anual sí se vigila.
 */
export function estadoDePago(cliente, hoy) {
    if (cliente.periodo === 'ninguno') return cliente.cuenta?.plan === 'completa' ? 'licencia' : 'sinCobro';
    if (cliente.cuenta?.plan === 'completa' && cliente.periodo !== 'anual') return 'licencia';
    if (!cliente.proximoPago) return 'sinFecha';
    if (cliente.proximoPago < hoy) return 'vencido';
    if (cliente.proximoPago <= sumarDiasISO(hoy, DIAS_AVISO)) return 'porVencer';
    return cliente.cuenta?.enPrueba ? 'prueba' : 'alCorriente';
}

/** Ingreso mensual esperado: cuotas mensuales + la doceava parte de las anuales. Quien está en prueba aún no paga. */
export function ingresoMensual(clientes, hoy) {
    return clientes.filter(c => !c.archivado && !c.cuenta?.enPrueba && !['licencia', 'sinCobro'].includes(estadoDePago(c, hoy)))
        .reduce((s, c) => s + (Number(c.cuota) || 0) / (c.periodo === 'anual' ? 12 : 1), 0);
}

/** Enlace de WhatsApp. Un número de 10 dígitos es de México (+52). '' si no hay número útil. */
export function enlaceWhatsApp(telefono, texto = '') {
    const d = String(telefono ?? '').replace(/\D/g, '');
    if (d.length < 10) return '';
    return `https://wa.me/${d.length === 10 ? `52${d}` : d}${texto ? `?text=${encodeURIComponent(texto)}` : ''}`;
}

/** Clave de licencia escrita por el cliente con el formato de pantalla */
export function formatearLicenciaEscrita(texto) {
    let s = String(texto ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (s.startsWith('LIC')) s = s.slice(3);
    else if ('LIC'.startsWith(s)) return s;      // aún está escribiendo el prefijo
    s = s.slice(0, 16);
    return s ? ['LIC', ...s.match(/.{1,4}/g)].join('-') : 'LIC';
}

/** "2 solicitudes nuevas · 1 pago vencido" */
export function textoPendientes({ solicitudes, vencidos, porVencer }) {
    return [
        solicitudes && (solicitudes === 1 ? '1 solicitud nueva' : `${solicitudes} solicitudes nuevas`),
        vencidos && (vencidos === 1 ? '1 pago vencido' : `${vencidos} pagos vencidos`),
        porVencer && (porVencer === 1 ? `1 pago vence en ${DIAS_AVISO} días o menos` : `${porVencer} pagos vencen en ${DIAS_AVISO} días o menos`)
    ].filter(Boolean).join(' · ');
}

const pesos = n => `$${(Number(n) || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fechaTexto = iso => iso ? fechaLocalDesdeISO(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const momentoTexto = ms => ms ? new Date(ms).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' }) : '';
const badge = ([texto, clase]) => `<span class="badge ${clase}">${esc(texto)}</span>`;
const opciones = (mapa, elegido) => Object.entries(mapa)
    .map(([v, t]) => `<option value="${v}" ${v === elegido ? 'selected' : ''}>${esc(t)}</option>`).join('');
const nombreDe = c => c.negocio || c.contacto || 'Cliente';
const $ = id => document.getElementById(id);

export class PanelSaikiTeck {
    /** @param {object} deps { ui, usuarios, abrirModal, cerrarModal, alAbrirPaquetes } */
    constructor(deps) {
        Object.assign(this, deps);
        this._reiniciar();
    }

    _reiniciar() {
        this._pestana = 'clientes';
        this._clientes = [];
        this._cuentasSinFicha = [];
        this._solicitudes = [];
        this._hoy = aFechaISOLocal(new Date());
        this._pendientes = { solicitudes: 0, vencidos: 0, porVencer: 0 };
    }

    _llamar(cuerpo) { return llamarComoAdministracion(this.usuarios, FUNCION, cuerpo, CODIGO_ERROR); }

    // ─── Acceso ─────────────────────────────────────────────────────────────

    /** Al cambiar de perfil o cerrar sesión: nada de los clientes queda en pantalla */
    olvidarSesion() {
        window.cuentaAdministraSaikiTeck = false;
        clearInterval(this._relojAvisos);
        this._reiniciar();
        for (const id of ['stkClientes', 'stkLicencias', 'stkSolicitudes', 'stkHistorial', 'stkLicenciasTexto', 'modalStkContenido']) {
            const el = $(id);
            if (el) { el.innerHTML = ''; if ('value' in el) el.value = ''; }
        }
        $('stkLicenciasNuevas')?.classList.add('hidden');
        this._pintarAviso();
    }

    /**
     * Avisos dentro de la app: un resumen al entrar y, mientras siga abierta,
     * otro cuando llega algo nuevo. No se envía nada por correo.
     * @param {object} pendientes { solicitudes, vencidos, porVencer }
     * @param {Function} consultar vuelve a preguntar al servidor
     */
    iniciarAvisos(pendientes, consultar) {
        this._avisarPendientes(pendientes);
        clearInterval(this._relojAvisos);
        this._relojAvisos = setInterval(async () => {
            if (document.hidden) return;
            const reloj = this._relojAvisos;
            const r = await consultar();
            // Si no hubo respuesta o ya se cambió de perfil, no hay nada que avisar
            if (r.admin && reloj === this._relojAvisos && window.cuentaAdministraSaikiTeck) this._avisarPendientes(r.pendientes);
        }, CADA_CUANTO_AVISAR_MS);
    }

    _avisarPendientes(nuevo) {
        const antes = this._pendientes;
        this._pendientes = nuevo;
        this._pintarAviso();
        if (!Object.keys(nuevo).some(k => nuevo[k] > antes[k])) return;
        this.ui.info(`${textoPendientes(nuevo)}.`, { titulo: 'Panel SaikiTeck', duracion: 9000 });
    }

    _pintarAviso() {
        const cantidad = this._pendientes.solicitudes + this._pendientes.vencidos;
        const menu = document.querySelector('.menu-item[data-section="saikiteck"]');
        if (!menu) return;
        menu.querySelector('.menu-aviso')?.remove();
        if (cantidad > 0) {
            menu.insertAdjacentHTML('beforeend',
                `<span class="menu-aviso" title="${esc(textoPendientes(this._pendientes))}" aria-label="${esc(textoPendientes(this._pendientes))}">${cantidad > 99 ? '99+' : cantidad}</span>`);
        }
    }

    // ─── Navegación ─────────────────────────────────────────────────────────

    inicializar() {
        $('stkPestanas')?.addEventListener('click', e => {
            const b = e.target.closest('[data-stk-tab]');
            if (b) this.abrir(b.dataset.stkTab);
        });
        $('cerrarModalStk')?.addEventListener('click', () => this.cerrarModal('modalStk'));
        $('modalStkContenido')?.addEventListener('submit', e => {
            e.preventDefault();
            this._enviarFormulario(e.target);
        });
        // Un solo oyente para los botones de las listas y del modal
        for (const id of ['saikiteck', 'modalStk']) {
            $(id)?.addEventListener('click', e => {
                const b = e.target.closest('button[data-stk]');
                if (b) this._conBoton(b, () => this._accion(b.dataset.stk, b.dataset.id, b));
            });
        }
        $('stkBuscar')?.addEventListener('input', () => this._pintarClientes());
        $('stkFiltro')?.addEventListener('change', () => this._pintarClientes());
        $('stkSolicitudesFiltro')?.addEventListener('change', () => this._pintarSolicitudes());
    }

    async _conBoton(boton, fn) {
        if (boton.disabled) return;
        boton.disabled = true;
        try { await fn(); } finally { boton.disabled = false; }
    }

    async abrir(pestana = this._pestana) {
        this._pestana = pestana;
        document.querySelectorAll('[data-stk-tab]').forEach(b => {
            b.classList.toggle('active', b.dataset.stkTab === pestana);
            b.setAttribute('aria-pressed', b.dataset.stkTab === pestana);
        });
        document.querySelectorAll('[data-stk-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.stkPanel !== pestana));
        if (pestana === 'clientes') await this._cargarClientes();
        if (pestana === 'licencias') await this._cargarLicencias();
        if (pestana === 'productos') await this.alAbrirPaquetes();
        if (pestana === 'solicitudes') await this._cargarSolicitudes();
        if (pestana === 'historial') await this._cargarHistorial();
    }

    /** Ejecuta en el servidor y avisa. Devuelve la respuesta, o null si falló. */
    async _hacer(cuerpo, exito) {
        const r = await this._llamar(cuerpo);
        if (!r.ok) { this.ui.error(r.error); return null; }
        if (exito) this.ui.exito(exito);
        return r;
    }

    async _accion(accion, id, boton) {
        const cliente = this._clientes.find(c => c.id === id);
        const solicitud = this._solicitudes.find(s => s.id === id);
        switch (accion) {
            case 'cliente-nuevo':  return this._formCliente({});
            case 'cliente-editar': return this._formCliente(cliente);
            case 'cuenta-ficha': {
                const cuenta = this._cuentasSinFicha.find(c => c.uid === id);
                return this._formCliente({ correo: cuenta.correo, cuenta, proximoPago: cuenta.accesoHasta });
            }
            case 'cliente-pago':   return this._formPago(cliente);
            case 'cliente-pagos':  return this._verPagos(cliente);
            case 'cliente-plan':   return this._formPlan(cliente.cuenta, nombreDe(cliente));
            case 'cuenta-plan': {
                const cuenta = this._cuentasSinFicha.find(c => c.uid === id);
                return this._formPlan(cuenta, cuenta.correo);
            }
            case 'cuenta-tarjeta':  return this._cambiarComplemento(id, boton.dataset.activo === 'si');
            case 'cliente-acceso':  return this._formAcceso(cliente.cuenta, nombreDe(cliente));
            case 'cuenta-acceso': {
                const cuenta = this._cuentasSinFicha.find(c => c.uid === id);
                return this._formAcceso(cuenta, cuenta.correo);
            }
            case 'cliente-cuenta':  return this._formCuenta(cliente);
            case 'cuenta-suspender': return this._suspender(id, true);
            case 'cuenta-reactivar': return this._suspender(id, false);
            case 'cuenta-copiar':    return this._copiar($('stkAcceso'));
            case 'cuenta-correo':    return this._enviarCorreoContrasena(id);
            case 'cliente-archivar': {
                if (await this._hacer({ accion: 'archivarCliente', id, archivado: !cliente.archivado },
                    cliente.archivado ? 'Cliente restaurado' : 'Cliente archivado')) await this._cargarClientes();
                return;
            }
            case 'pago-anular': {
                const cli = boton.dataset.cliente;
                if (!await this.ui.confirmar('El pago queda en el historial como anulado. Si fue el último, la fecha de pago y el acceso que dio regresan a como estaban.',
                    { titulo: 'Anular pago', textoAceptar: 'Anular pago', tipo: 'advertencia' })) return;
                const r = await this._hacer({ accion: 'anularPago', id: cli, pagoId: id }, 'Pago anulado');
                if (!r) return;
                await this._cargarClientes();
                const actual = this._clientes.find(c => c.id === cli);
                if (actual) await this._verPagos(actual);
                return;
            }
            case 'licencia-generar': return this._generarLicencias();
            case 'licencia-copiar':  return this._copiar($('stkLicenciasTexto'));
            case 'licencia-descargar':
                return descargarArchivoTexto($('stkLicenciasTexto').value, `licencias-saikiteck-${this._hoy}.txt`);
            case 'licencia-anular': {
                if (!await this.ui.confirmar('La clave dejará de servir y no se puede recuperar.',
                    { titulo: 'Anular clave de licencia', textoAceptar: 'Anular clave', tipo: 'advertencia' })) return;
                if (await this._hacer({ accion: 'anularLicencia', id }, 'Clave anulada')) await this._cargarLicencias();
                return;
            }
            case 'solicitud-estado':
                if (await this._hacer({ accion: 'estadoSolicitud', id, estado: boton.dataset.estado })) await this._cargarSolicitudes();
                return;
            case 'solicitud-cliente':
                return this._formCliente({
                    negocio: solicitud.negocio, contacto: solicitud.nombre, telefono: solicitud.telefono, correo: solicitud.correo,
                    notas: [solicitud.giro && `Giro: ${solicitud.giro}`, solicitud.plan && `Plan de interés: ${solicitud.plan}`,
                            solicitud.paquete && `Paquete: ${solicitud.paquete}`, solicitud.mensaje].filter(Boolean).join('\n')
                }, solicitud.id);
            case 'solicitud-eliminar':
                if (!await this.ui.confirmar(`Se borran los datos de ${solicitud.nombre} y no se pueden recuperar.`,
                    { titulo: 'Eliminar solicitud', textoAceptar: 'Eliminar', tipo: 'advertencia' })) return;
                if (await this._hacer({ accion: 'eliminarSolicitud', id }, 'Solicitud eliminada')) await this._cargarSolicitudes();
        }
    }

    _abrirFormulario(titulo, html) {
        $('modalStkTitulo').textContent = titulo;
        $('modalStkContenido').innerHTML = html;
        this.abrirModal('modalStk');
    }

    async _enviarFormulario(form) {
        const boton = form.querySelector('button[type="submit"]');
        await this._conBoton(boton, async () => {
            const cuerpo = { ...Object.fromEntries(new FormData(form)), ...JSON.parse(form.dataset.fijos) };
            for (const casilla of form.dataset.casillas.split(' ').filter(Boolean)) cuerpo[casilla] = form.elements[casilla].checked;
            const r = await this._hacer(cuerpo);
            if (!r) return;
            if (cuerpo.accion === 'crearCuenta') {
                this._mostrarAcceso(r);
                await this._cargarClientes();
                return;
            }
            this.cerrarModal('modalStk');
            this.ui.exito(cuerpo.accion === 'cambiarAcceso' ? (r.accesoHasta ? `Acceso hasta el ${fechaTexto(r.accesoHasta)}` : 'La cuenta ya no vence')
                : cuerpo.accion !== 'registrarPago' ? 'Guardado'
                : r.accesoHasta ? `Pago registrado. Acceso hasta el ${fechaTexto(r.accesoHasta)}`
                : r.sinExtender ? `Pago registrado. Su ficha no tiene cobro periódico: el acceso sigue hasta el ${fechaTexto(r.sinExtender)}. Cámbialo en «Prueba y vencimiento» si corresponde.`
                : r.proximoPago ? `Pago registrado. Próximo pago: ${fechaTexto(r.proximoPago)}` : 'Pago registrado');
            if (cuerpo.solicitudId) await this._cargarSolicitudes();
            else await this._cargarClientes();
            // Pagó una cuenta suspendida: se ofrece devolverle el acceso
            const pagado = cuerpo.accion === 'registrarPago' && this._clientes.find(c => c.id === cuerpo.id);
            if (pagado?.cuenta?.suspendida) await this._suspender(pagado.uid, false);
        });
    }

    _formulario(fijos, campos, { boton = 'Guardar', casillas = '' } = {}) {
        return `<form data-fijos="${esc(JSON.stringify(fijos))}" data-casillas="${casillas}">${campos}
            <div class="btn-row form-actions"><button type="submit" class="btn btn-primary">${boton}</button></div></form>`;
    }

    // ─── Clientes ───────────────────────────────────────────────────────────

    async _cargarClientes() {
        const caja = $('stkClientes');
        if (!this._clientes.length) caja.textContent = 'Cargando…';
        const r = await this._llamar({ accion: 'listarClientes' });
        if (!r.ok) { caja.textContent = r.error; return; }
        this._clientes = r.clientes;
        this._cuentasSinFicha = r.cuentasSinFicha;
        this._hoy = r.hoy;
        const cuantos = e => r.clientes.filter(c => !c.archivado && estadoDePago(c, r.hoy) === e).length;
        this._pendientes.vencidos = cuantos('vencido');
        this._pendientes.porVencer = cuantos('porVencer');
        this._pintarAviso();
        this._pintarClientes();
    }

    _pintarClientes() {
        const hoy = this._hoy;
        const activos = this._clientes.filter(c => !c.archivado);
        const cuantos = e => activos.filter(c => estadoDePago(c, hoy) === e).length;
        const bloqueadas = activos.filter(c => c.cuenta?.vencida).length;
        const enPrueba = activos.filter(c => c.cuenta?.enPrueba && !c.cuenta.vencida).length;
        const dato = (titulo, valor, clase) => `<div class="stat-card ${clase}"><h4>${titulo}</h4>${cifraTarjeta(valor)}</div>`;
        $('stkResumen').innerHTML = dato('Vencidos', cuantos('vencido'), 'is-danger')
            + dato(`Vencen en ${DIAS_AVISO} días`, cuantos('porVencer'), 'is-warning')
            + dato('Al corriente', cuantos('alCorriente'), 'is-success')
            + dato('En prueba gratis', enPrueba, 'is-info')
            + dato('Acceso bloqueado', bloqueadas, 'is-danger')
            + dato('Ingreso mensual esperado', pesos(ingresoMensual(this._clientes, hoy)), 'is-info');

        const termino = sinAcentos($('stkBuscar').value);
        const filtro = $('stkFiltro').value;
        const visibles = this._clientes
            .filter(c => (filtro === 'archivado') === (c.archivado === true))
            .filter(c => !filtro || filtro === 'archivado'
                || (filtro === 'bloqueado' ? c.cuenta?.vencida
                    : filtro === 'prueba' ? c.cuenta?.enPrueba && !c.cuenta.vencida
                    : estadoDePago(c, hoy) === filtro))
            .filter(c => !termino || sinAcentos([c.negocio, c.contacto, c.telefono, c.correo, c.cuenta?.correo].join(' ')).includes(termino))
            .sort((a, b) => ESTADOS_PAGO[estadoDePago(a, hoy)][2] - ESTADOS_PAGO[estadoDePago(b, hoy)][2]
                || String(a.proximoPago || '').localeCompare(String(b.proximoPago || ''))
                || nombreDe(a).localeCompare(nombreDe(b), 'es'));

        const lista = visibles.length
            ? `<div class="paquete-tarjetas">${visibles.map(c => this._tarjetaCliente(c)).join('')}</div>`
            : `<p class="field-hint">${this._clientes.length ? 'Ningún cliente coincide.' : 'Aún no hay clientes. Agrega el primero o crea la ficha de una cuenta existente.'}</p>`;
        const sinFicha = !filtro && !termino && this._cuentasSinFicha.length ? `
            <h4 class="stk-subtitulo">Cuentas de SaikiTeck sin ficha</h4>
            <div class="paquete-tarjetas">${this._cuentasSinFicha.map(c => `
                <div class="paquete-tarjeta">
                    <div><strong>${esc(c.correo)}</strong> ${this._etiquetaPlan(c)}<br><small>${this._ultimoAcceso(c)}</small>${this._vigencia(c)}</div>
                    <div class="acciones">
                        <button type="button" class="btn btn-primary btn-sm" data-stk="cuenta-ficha" data-id="${esc(c.uid)}">Crear ficha</button>
                        <button type="button" class="btn btn-secondary btn-sm" data-stk="cuenta-plan" data-id="${esc(c.uid)}">Cambiar plan</button>
                        ${this._botonAcceso(c, 'cuenta-acceso', c.uid)}
                        ${this._botonTarjeta(c)}
                        ${this._botonSuspender(c)}
                    </div>
                </div>`).join('')}</div>` : '';
        $('stkClientes').innerHTML = lista + sinFicha;
    }

    _etiquetaPlan(cuenta) {
        const extra = cuenta.usuariosExtra ? ` + ${cuenta.usuariosExtra} usuario(s)` : '';
        const tarjeta = cuenta.plan === 'basico' && cuenta.cobroTarjeta ? ' + cobro con tarjeta' : '';
        return `<span class="badge badge-solid">${esc(PLANES[cuenta.plan] + extra + tarjeta)}</span>${cuenta.suspendida ? ' <span class="badge badge-danger">Suspendida</span>' : ''}${cuenta.vencida ? ' <span class="badge badge-danger">Acceso bloqueado</span>' : ''}`;
    }
    /** Hasta cuándo puede entrar la cuenta. La licencia permanente no vence. */
    _vigencia(cuenta) {
        if (cuenta.plan === 'completa') return '';
        const hasta = cuenta.accesoHasta;
        const texto = !hasta ? (cuenta.sinVencimiento ? 'Sin vencimiento' : 'Sin vencimiento automático: no se bloquea sola')
            : cuenta.vencida ? `${cuenta.enPrueba ? 'Su prueba gratis' : 'Su periodo pagado'} terminó el ${fechaTexto(hasta)}. Sus datos se conservan hasta el ${fechaTexto(sumarDiasISO(hasta, DIAS_CONSERVACION))}`
            : `${cuenta.enPrueba ? 'Prueba gratis' : 'Acceso'} hasta el ${fechaTexto(hasta)}; después se bloquea sola`;
        return `<br><small>${esc(texto)}</small>`;
    }
    _botonAcceso(cuenta, accion, id) {
        return cuenta.plan === 'completa' ? ''
            : `<button type="button" class="btn btn-secondary btn-sm" data-stk="${accion}" data-id="${esc(id)}">Prueba y vencimiento</button>`;
    }
    /** El complemento solo existe en Básico: los otros planes ya cobran con tarjeta */
    _botonTarjeta(cuenta) {
        if (cuenta.plan !== 'basico') return '';
        return `<button type="button" class="btn btn-secondary btn-sm" data-stk="cuenta-tarjeta" data-id="${esc(cuenta.uid)}" data-activo="${cuenta.cobroTarjeta ? 'no' : 'si'}">${cuenta.cobroTarjeta ? 'Quitar cobro con tarjeta' : 'Activar cobro con tarjeta'}</button>`;
    }
    async _cambiarComplemento(uid, activo) {
        const r = activo || await this.ui.confirmar(
            'La tienda ya no podrá enviar cobros a su terminal. Su cuenta de Mercado Pago y sus terminales quedan guardadas por si lo vuelves a activar.',
            { titulo: 'Quitar cobro con tarjeta', textoAceptar: 'Quitar', tipo: 'advertencia' });
        if (!r) return;
        if (await this._hacer({ accion: 'cambiarComplemento', uid, activo }, activo
            ? `Cobro con tarjeta activado. El cliente lo ve al recargar SaikiTeck; suma ${PRECIO_COMPLEMENTO} al mes a su cuota.`
            : `Cobro con tarjeta desactivado. Si pagaba el complemento, resta ${PRECIO_COMPLEMENTO} de su cuota.`)) await this._cargarClientes();
    }
    _botonSuspender(cuenta) {
        return `<button type="button" class="btn btn-secondary btn-sm" data-stk="cuenta-${cuenta.suspendida ? 'reactivar' : 'suspender'}" data-id="${esc(cuenta.uid)}">${cuenta.suspendida ? 'Reactivar' : 'Suspender'}</button>`;
    }
    _ultimoAcceso(cuenta) {
        return cuenta.ultimoAcceso ? `Último acceso: ${esc(momentoTexto(cuenta.ultimoAcceso))}` : 'Nunca ha entrado';
    }

    _tarjetaCliente(c) {
        const estado = estadoDePago(c, this._hoy);
        const id = esc(c.id);
        const prueba = c.cuenta?.enPrueba === true;
        const etiqueta = prueba && estado === 'vencido' ? ['Prueba terminada', 'badge-danger']
            : prueba && estado === 'porVencer' ? ['Prueba por terminar', 'badge-warning'] : ESTADOS_PAGO[estado];
        const recordatorio = (prueba ? {
            vencido: `Hola${c.contacto ? ` ${c.contacto}` : ''}, tu prueba gratis de SaikiTeck terminó el ${fechaTexto(c.proximoPago)}. Tus productos y ventas siguen guardados. ¿Te comparto los datos para contratar tu plan?`,
            porVencer: `Hola${c.contacto ? ` ${c.contacto}` : ''}, tu prueba gratis de SaikiTeck termina el ${fechaTexto(c.proximoPago)}. ¿Te gustaría seguir? Te comparto los planes.`
        } : {
            vencido: `Hola${c.contacto ? ` ${c.contacto}` : ''}, tu pago de SaikiTeck (${pesos(c.cuota)}) venció el ${fechaTexto(c.proximoPago)}. ¿Te comparto los datos para pagarlo?`,
            porVencer: `Hola${c.contacto ? ` ${c.contacto}` : ''}, te recuerdo que tu pago de SaikiTeck (${pesos(c.cuota)}) vence el ${fechaTexto(c.proximoPago)}.`
        })[estado] || '';
        const wa = enlaceWhatsApp(c.telefono, recordatorio);
        const cobro = ['licencia', 'sinCobro'].includes(estado) ? '' : [
            `${pesos(c.cuota)} ${PERIODOS[c.periodo]}`, c.proximoPago && `${prueba ? 'primer' : 'próximo'} pago ${fechaTexto(c.proximoPago)}`
        ].filter(Boolean).join(' · ');
        const cuenta = c.cuenta ? `Cuenta: ${esc(c.cuenta.correo)} · ${this._ultimoAcceso(c.cuenta)}`
            : c.uid ? 'La cuenta ligada ya no existe' : 'Sin cuenta de SaikiTeck ligada';
        return `<div class="paquete-tarjeta">
            <div class="stk-datos">
                <strong>${esc(nombreDe(c))}</strong> ${badge(etiqueta)} ${c.cuenta ? this._etiquetaPlan(c.cuenta) : ''}
                ${cobro ? `<br>${esc(cobro)}` : ''}
                <br><small>${esc([c.negocio && c.contacto, c.telefono, c.correo].filter(Boolean).join(' · ') || 'Sin datos de contacto')}</small>
                <br><small>${cuenta}</small>${c.cuenta ? this._vigencia(c.cuenta) : ''}
                ${c.notas ? `<br><small class="stk-notas">${esc(c.notas)}</small>` : ''}
            </div>
            <div class="acciones">
                <button type="button" class="btn btn-primary btn-sm" data-stk="cliente-pago" data-id="${id}">Registrar pago</button>
                ${wa ? `<a class="btn btn-success btn-sm" href="${esc(wa)}" target="_blank" rel="noopener">${recordatorio ? 'Recordar por WhatsApp' : 'WhatsApp'}</a>` : ''}
                <button type="button" class="btn btn-secondary btn-sm" data-stk="cliente-pagos" data-id="${id}">Pagos</button>
                ${c.cuenta ? `<button type="button" class="btn btn-secondary btn-sm" data-stk="cliente-plan" data-id="${id}">Cambiar plan</button>${this._botonAcceso(c.cuenta, 'cliente-acceso', c.id)}${this._botonTarjeta(c.cuenta)}${this._botonSuspender(c.cuenta)}`
                    : `<button type="button" class="btn btn-secondary btn-sm" data-stk="cliente-cuenta" data-id="${id}">Crear cuenta</button>`}
                <button type="button" class="btn btn-secondary btn-sm" data-stk="cliente-editar" data-id="${id}">Editar</button>
                <button type="button" class="btn-link" data-stk="cliente-archivar" data-id="${id}">${c.archivado ? 'Restaurar' : 'Archivar'}</button>
            </div>
        </div>`;
    }

    _formCliente(c, solicitudId = null) {
        const v = (campo) => esc(c[campo] ?? '');
        const fijos = { accion: 'guardarCliente', ...(c.id ? { id: c.id } : {}), ...(solicitudId ? { solicitudId } : {}) };
        this._abrirFormulario(c.id ? 'Editar cliente' : 'Nuevo cliente', this._formulario(fijos, `
            <div class="form-row">
                <div class="form-group"><label for="stkNegocio">Negocio</label><input type="text" id="stkNegocio" name="negocio" maxlength="80" value="${v('negocio')}"></div>
                <div class="form-group"><label for="stkContacto">Persona de contacto</label><input type="text" id="stkContacto" name="contacto" maxlength="80" value="${v('contacto')}"></div>
            </div>
            <div class="form-row">
                <div class="form-group"><label for="stkTelefono">Teléfono o WhatsApp</label><input type="tel" id="stkTelefono" name="telefono" maxlength="20" value="${v('telefono')}"></div>
                <div class="form-group"><label for="stkCorreo">Correo de contacto</label><input type="email" id="stkCorreo" name="correo" maxlength="120" value="${v('correo')}"></div>
            </div>
            <div class="form-group"><label for="stkCuenta">Correo con el que entra a SaikiTeck</label>
                <input type="email" id="stkCuenta" name="correoCuenta" maxlength="120" value="${esc(c.cuenta?.correo ?? '')}">
                <small class="field-hint">Déjalo vacío si todavía no tiene cuenta: la creas después desde su tarjeta.</small></div>
            <div class="form-row">
                <div class="form-group"><label for="stkPeriodo">Cobro</label><select id="stkPeriodo" name="periodo">${opciones({ mensual: 'Mensual', anual: 'Anual', ninguno: 'Sin cobro periódico' }, c.periodo || 'mensual')}</select></div>
                <div class="form-group"><label for="stkCuota">Cuota</label><input type="number" id="stkCuota" name="cuota" min="0" step="0.01" value="${v('cuota')}"></div>
                <div class="form-group"><label for="stkProximo">Próximo pago</label><input type="date" id="stkProximo" name="proximoPago" value="${v('proximoPago')}"></div>
            </div>
            ${c.cuenta?.accesoHasta && c.cuenta.plan !== 'completa' ? '<small class="field-hint">Esta cuenta vence sola: si cambias el próximo pago, su acceso cambia a esa misma fecha.</small>' : ''}
            <div class="form-group"><label for="stkNotas">Notas</label><textarea id="stkNotas" name="notas" rows="3" maxlength="1000">${v('notas')}</textarea></div>`));
    }

    _formPlan(cuenta, nombre) {
        this._abrirFormulario(`Plan de ${nombre}`, this._formulario({ accion: 'cambiarPlan', uid: cuenta.uid }, `
            <p class="section-desc">El cliente ve el cambio al recargar SaikiTeck. Si baja de plan, sus datos se conservan y los usuarios que sobren quedan en pausa.</p>
            <div class="form-row">
                <div class="form-group"><label for="stkPlan">Plan</label><select id="stkPlan" name="plan">${opciones(PLANES, cuenta.plan)}</select></div>
                <div class="form-group"><label for="stkExtra">Usuarios extra comprados</label><input type="number" id="stkExtra" name="usuariosExtra" min="0" max="50" step="1" value="${cuenta.usuariosExtra || 0}"></div>
            </div>
            ${this._casillaTarjeta(cuenta.plan === 'basico' && cuenta.cobroTarjeta)}`, { boton: 'Cambiar plan', casillas: 'complementoTarjeta' }));
        this._enlazarCasillaTarjeta();
    }

    _casillaTarjeta(marcada) {
        return `<div class="form-group"><label class="check-label"><input type="checkbox" id="stkTarjeta" name="complementoTarjeta" ${marcada ? 'checked' : ''}> Cobro con tarjeta (complemento del Básico, ${PRECIO_COMPLEMENTO} al mes)</label>
            <small class="field-hint" id="stkTarjetaNota"></small></div>`;
    }
    /** En Pro y Licencia el cobro con tarjeta viene incluido: la casilla solo se usa en Básico */
    _enlazarCasillaTarjeta() {
        const casilla = $('stkTarjeta');
        const contratado = casilla.checked;
        const pintar = () => {
            const basico = $('stkPlan').value === 'basico';
            casilla.disabled = !basico;
            casilla.checked = basico ? contratado : true;
            $('stkTarjetaNota').textContent = basico ? 'Sin esta casilla, un Básico no puede enviar cobros a la terminal.' : 'Incluido en este plan.';
        };
        $('stkPlan').addEventListener('change', pintar);
        pintar();
    }

    /** Campos compartidos por «Crear cuenta» y «Prueba y vencimiento» */
    _camposAcceso(tipo, hasta) {
        return `<div class="form-row">
                <div class="form-group"><label for="stkTipoAcceso">Acceso</label><select id="stkTipoAcceso" name="acceso">${opciones(ACCESOS, tipo)}</select></div>
                <div class="form-group" id="stkHastaGrupo"><label for="stkHasta">Último día de acceso</label><input type="date" id="stkHasta" name="hasta" min="${this._hoy}" value="${esc(hasta || '')}"></div>
            </div>
            <small class="field-hint" id="stkAccesoNota"></small>`;
    }
    /** @param {string|null} pagado  fecha sugerida para el periodo pagado */
    _enlazarAcceso(pagado) {
        const pintar = () => {
            const libre = $('stkTipoAcceso').value === 'libre';
            $('stkHastaGrupo').classList.toggle('hidden', libre);
            $('stkHasta').required = !libre;
            $('stkAccesoNota').textContent = libre ? 'La cuenta no se bloquea sola.'
                : 'A la mañana siguiente se bloquea sola, sin borrar sus datos. Al registrar un pago vuelve a abrirse.';
        };
        $('stkTipoAcceso').addEventListener('change', () => {
            $('stkHasta').value = $('stkTipoAcceso').value === 'prueba' ? sumarDiasISO(this._hoy, DIAS_PRUEBA) : (pagado || '');
            pintar();
        });
        pintar();
    }

    _formAcceso(cuenta, nombre) {
        const vigente = cuenta.accesoHasta >= this._hoy ? cuenta.accesoHasta : null;
        const pagado = this._clientes.find(c => c.uid === cuenta.uid)?.proximoPago;
        const tipo = cuenta.enPrueba || !cuenta.accesoHasta && !cuenta.sinVencimiento ? 'prueba' : cuenta.accesoHasta ? 'suscripcion' : 'libre';
        this._abrirFormulario(`Acceso de ${nombre}`, this._formulario({ accion: 'cambiarAcceso', uid: cuenta.uid },
            this._camposAcceso(tipo, vigente || (tipo === 'prueba' ? sumarDiasISO(this._hoy, DIAS_PRUEBA) : ''))));
        this._enlazarAcceso(!cuenta.enPrueba && pagado >= this._hoy ? pagado : null);
    }

    // ─── Cuentas de acceso ──────────────────────────────────────────────────

    _formCuenta(c) {
        const pagado = c.proximoPago >= this._hoy ? c.proximoPago : null;
        this._abrirFormulario(`Crear cuenta para ${nombreDe(c)}`, this._formulario({ accion: 'crearCuenta', id: c.id }, `
            <div class="form-group"><label for="stkCorreoNuevo">Correo con el que va a entrar</label><input type="email" id="stkCorreoNuevo" name="correo" maxlength="120" required value="${esc(c.correo ?? '')}"></div>
            <div class="form-row">
                <div class="form-group"><label for="stkPlan">Plan</label><select id="stkPlan" name="plan">${opciones(PLANES, 'basico')}</select></div>
                <div class="form-group"><label for="stkExtra">Usuarios extra comprados</label><input type="number" id="stkExtra" name="usuariosExtra" min="0" max="50" step="1" value="0"></div>
            </div>
            ${this._casillaTarjeta(false)}
            <div id="stkAccesoCampos">${this._camposAcceso(pagado ? 'suscripcion' : 'prueba', pagado || sumarDiasISO(this._hoy, DIAS_PRUEBA))}</div>`,
            { boton: 'Crear cuenta', casillas: 'complementoTarjeta' }));
        this._enlazarCasillaTarjeta();
        this._enlazarAcceso(pagado);
        // La licencia permanente no vence: no hay nada que elegir
        $('stkPlan').addEventListener('change', () => {
            const licencia = $('stkPlan').value === 'completa';
            $('stkAccesoCampos').classList.toggle('hidden', licencia);
            $('stkHasta').required = !licencia && $('stkTipoAcceso').value !== 'libre';
        });
        this._clienteNuevo = c;
    }

    /** Datos de acceso recién creados: la contraseña solo se ve esta vez */
    _mostrarAcceso({ correo, contrasena, pruebaHasta }) {
        const texto = `Hola${this._clienteNuevo.contacto ? ` ${this._clienteNuevo.contacto}` : ''}, ya puedes entrar a SaikiTeck:\n${window.location.origin}\nCorreo: ${correo}\nContraseña temporal: ${contrasena}${pruebaHasta ? `\nTu prueba gratis llega hasta el ${fechaTexto(pruebaHasta)}.` : ''}`;
        const wa = enlaceWhatsApp(this._clienteNuevo.telefono, texto);
        this._abrirFormulario('Cuenta creada', `
            <p class="section-desc">Mándale estos datos ahora: la contraseña no se vuelve a mostrar. Si prefiere elegir la suya, envíale el correo para cambiarla.</p>
            <textarea id="stkAcceso" rows="4" readonly aria-label="Datos de acceso">${esc(texto)}</textarea>
            <div class="btn-row form-actions">
                ${wa ? `<a class="btn btn-success btn-sm" href="${esc(wa)}" target="_blank" rel="noopener">Enviar por WhatsApp</a>` : ''}
                <button type="button" class="btn btn-secondary btn-sm" data-stk="cuenta-copiar">Copiar</button>
                <button type="button" class="btn btn-secondary btn-sm" data-stk="cuenta-correo" data-id="${esc(correo)}">Enviar correo para cambiar contraseña</button>
            </div>`);
    }

    /** El correo lo manda Firebase, con su plantilla, a la dirección del cliente */
    async _enviarCorreoContrasena(correo) {
        try {
            window.auth.languageCode = 'es';
            await window.auth.sendPasswordResetEmail(correo);
            this.ui.exito(`Correo enviado a ${correo}`);
        } catch (error) {
            this.ui.error(mensajeDeError('PNL-002', 'No se pudo enviar el correo.', error));
        }
    }

    async _suspender(uid, suspender) {
        const cliente = this._clientes.find(c => c.uid === uid);
        const cuenta = cliente?.cuenta || this._cuentasSinFicha.find(c => c.uid === uid);
        const nombre = cliente ? nombreDe(cliente) : cuenta.correo;
        const ok = await this.ui.confirmar(suspender
            ? `${nombre} ya no podrá entrar a SaikiTeck. Si lo tiene abierto, se cierra en menos de una hora. Sus datos se conservan y puedes reactivarlo cuando quieras.`
            : `${nombre} podrá volver a entrar con su misma contraseña y todos sus datos.`,
        suspender ? { titulo: 'Suspender cuenta', textoAceptar: 'Suspender', tipo: 'advertencia' }
            : { titulo: 'Reactivar cuenta', textoAceptar: 'Reactivar' });
        if (!ok) return;
        if (await this._hacer({ accion: 'suspenderCuenta', uid, suspender }, suspender ? 'Cuenta suspendida' : 'Cuenta reactivada')) {
            await this._cargarClientes();
        }
    }

    // ─── Pagos ──────────────────────────────────────────────────────────────

    _formPago(c) {
        const periodico = c.periodo !== 'ninguno';
        const vence = periodico && c.cuenta && c.cuenta.plan !== 'completa';
        const yaVence = vence && Boolean(c.cuenta.accesoHasta);
        const activable = vence && !yaVence;
        this._abrirFormulario(`Pago de ${nombreDe(c)}`, this._formulario(
            { accion: 'registrarPago', id: c.id, pagoId: crypto.randomUUID() }, `
            <div class="form-row">
                <div class="form-group"><label for="stkMonto">Monto</label><input type="number" id="stkMonto" name="monto" min="0.01" step="0.01" required value="${c.cuota || ''}"></div>
                <div class="form-group"><label for="stkFecha">Fecha del pago</label><input type="date" id="stkFecha" name="fecha" required value="${this._hoy}"></div>
                <div class="form-group"><label for="stkMetodo">Forma de pago</label><select id="stkMetodo" name="metodo">${opciones(METODOS, 'transferencia')}</select></div>
            </div>
            <div class="form-group"><label for="stkNotaPago">Nota</label><input type="text" id="stkNotaPago" name="nota" maxlength="120" placeholder="Opcional"></div>
            ${periodico ? `<label class="check-label" for="stkAvanzar"><input type="checkbox" id="stkAvanzar" name="avanzar" checked> Cubre ${c.periodo === 'anual' ? 'un año' : 'un mes'}: recorrer la fecha del próximo pago${yaVence ? ' y su acceso' : ''}</label>` : ''}
            ${activable ? `<label class="check-label" for="stkActivarVence"><input type="checkbox" id="stkActivarVence" name="activarVencimiento" ${c.cuenta.sinVencimiento ? '' : 'checked'}> Bloquear la cuenta sola si no paga el siguiente periodo</label>` : ''}`,
            { boton: 'Registrar pago', casillas: [periodico && 'avanzar', activable && 'activarVencimiento'].filter(Boolean).join(' ') }));
    }

    async _verPagos(c) {
        this._abrirFormulario(`Pagos de ${nombreDe(c)}`, '<p class="field-hint">Cargando…</p>');
        const r = await this._llamar({ accion: 'listarPagos', id: c.id });
        const caja = $('modalStkContenido');
        if (!r.ok) { caja.textContent = r.error; return; }
        if (!r.pagos.length) { caja.innerHTML = '<p class="field-hint">Aún no hay pagos registrados.</p>'; return; }
        caja.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Monto</th><th>Forma</th><th>Nota</th><th></th></tr></thead><tbody>${r.pagos.map(p => `
            <tr><td>${esc(fechaTexto(p.fecha))}</td><td>${pesos(p.monto)}</td><td>${esc(METODOS[p.metodo] || p.metodo)}</td><td>${esc(p.nota)}</td>
            <td>${p.anulado ? '<span class="badge badge-danger">Anulado</span>'
                : `<button type="button" class="btn-link" data-stk="pago-anular" data-id="${esc(p.id)}" data-cliente="${esc(c.id)}">Anular</button>`}</td></tr>`).join('')}</tbody></table></div>`;
    }

    // ─── Licencias permanentes ──────────────────────────────────────────────

    async _generarLicencias() {
        const r = await this._hacer({ accion: 'generarLicencias', cantidad: $('stkLicenciaCantidad').value, nota: $('stkLicenciaNota').value });
        if (!r) return;
        $('stkLicenciasTexto').value = r.claves.join('\n');
        $('stkLicenciasNuevas').classList.remove('hidden');
        $('stkLicenciaNota').value = '';
        this.ui.exito(r.claves.length === 1 ? 'Clave generada' : `${r.claves.length} claves generadas`);
        await this._cargarLicencias();
    }

    async _copiar(campo) {
        try {
            await navigator.clipboard.writeText(campo.value);
            this.ui.exito('Copiado');
        } catch (_) {
            campo.select();
            this.ui.info('Selecciona y copia con Ctrl+C');
        }
    }

    async _cargarLicencias() {
        const caja = $('stkLicencias');
        const r = await this._llamar({ accion: 'listarLicencias' });
        if (!r.ok) { caja.textContent = r.error; return; }
        if (!r.licencias.length) { caja.innerHTML = '<p class="field-hint">Aún no hay claves de licencia.</p>'; return; }
        const estados = { disponible: ['Sin usar', 'badge-success'], canjeada: ['Activada', 'badge-solid'], anulada: ['Anulada', 'badge-danger'] };
        caja.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Clave</th><th>Estado</th><th>Nota</th><th>Creada</th><th>Activada por</th><th></th></tr></thead><tbody>${r.licencias.map(k => `
            <tr><td>LIC-…-${esc(k.sufijo)}</td><td>${badge(estados[k.estado])}</td><td>${esc(k.nota)}</td><td>${esc(momentoTexto(k.creadaEn))}</td>
            <td>${k.cuenta ? `${esc(k.cuenta)}<br><small>${esc(momentoTexto(k.canjeadaEn))}</small>` : ''}</td>
            <td>${k.estado === 'disponible' ? `<button type="button" class="btn-link" data-stk="licencia-anular" data-id="${esc(k.id)}">Anular</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    }

    /** Lado del cliente: activa la licencia de SU cuenta con la clave que compró */
    async canjearLicencia(clave) {
        const auth = await this.usuarios.asegurarAdministrador('activar la licencia');
        if (!auth.ok) return { ok: false, error: auth.message };
        return llamarFuncion(FUNCION, { accion: 'canjearLicencia', clave }, 'LIC-001');
    }

    // ─── Historial ──────────────────────────────────────────────────────────

    async _cargarHistorial() {
        const caja = $('stkHistorial');
        const r = await this._llamar({ accion: 'listarBitacora' });
        if (!r.ok) { caja.textContent = r.error; return; }
        caja.innerHTML = r.movimientos.length ? `<div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Qué pasó</th><th>Quién</th></tr></thead><tbody>${r.movimientos.map(m => `
            <tr><td>${esc(momentoTexto(m.en))}</td><td>${esc(m.texto)}</td><td>${esc(m.quien)}</td></tr>`).join('')}</tbody></table></div>`
            : '<p class="field-hint">Aún no hay movimientos.</p>';
    }

    // ─── Solicitudes de la página de ventas ─────────────────────────────────

    async _cargarSolicitudes() {
        const caja = $('stkSolicitudes');
        if (!this._solicitudes.length) caja.textContent = 'Cargando…';
        const r = await this._llamar({ accion: 'listarSolicitudes' });
        if (!r.ok) { caja.textContent = r.error; return; }
        this._solicitudes = r.solicitudes;
        this._pendientes.solicitudes = r.solicitudes.filter(s => s.estado === 'nueva').length;
        this._pintarAviso();
        this._pintarSolicitudes();
    }

    _pintarSolicitudes() {
        const filtro = $('stkSolicitudesFiltro').value;
        const visibles = this._solicitudes.filter(s => filtro === 'todas' || (filtro === 'pendientes' ? ['nueva', 'contactada'].includes(s.estado) : s.estado === filtro));
        const caja = $('stkSolicitudes');
        if (!visibles.length) { caja.innerHTML = '<p class="field-hint">No hay solicitudes aquí.</p>'; return; }
        caja.innerHTML = `<div class="paquete-tarjetas">${visibles.map(s => {
            const wa = enlaceWhatsApp(s.telefono, `Hola ${s.nombre}, soy de SaikiTeck. Recibí tu solicitud de información${s.negocio ? ` para ${s.negocio}` : ''}.`);
            const id = esc(s.id);
            const mover = (estado, texto) => s.estado === estado ? '' : `<button type="button" class="btn btn-secondary btn-sm" data-stk="solicitud-estado" data-estado="${estado}" data-id="${id}">${texto}</button>`;
            const interes = [s.plan && `Plan: ${s.plan}`, s.paquete && `Paquete: ${s.paquete}`, s.giro].filter(Boolean).join(' · ');
            return `<div class="paquete-tarjeta">
                <div class="stk-datos">
                    <strong>${esc(s.nombre)}</strong>${s.negocio ? ` · ${esc(s.negocio)}` : ''} ${badge(ESTADOS_SOLICITUD[s.estado] || ESTADOS_SOLICITUD.nueva)}
                    <br>${esc([s.telefono, s.correo].filter(Boolean).join(' · '))}
                    ${interes ? `<br><small>${esc(interes)}</small>` : ''}
                    ${s.mensaje ? `<p class="stk-notas">${esc(s.mensaje)}</p>` : '<br>'}
                    <small>${esc(momentoTexto(s.recibidaEn))}</small>
                </div>
                <div class="acciones">
                    ${wa ? `<a class="btn btn-success btn-sm" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
                    ${s.estado === 'cliente' ? '' : `<button type="button" class="btn btn-primary btn-sm" data-stk="solicitud-cliente" data-id="${id}">Hacer cliente</button>
                    ${mover('contactada', 'Ya lo contacté')}${mover('descartada', 'Descartar')}`}
                    <button type="button" class="btn-link" data-stk="solicitud-eliminar" data-id="${id}">Eliminar</button>
                </div>
            </div>`;
        }).join('')}</div>`;
    }
}
