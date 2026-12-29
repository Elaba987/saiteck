// app.js - Módulo principal de la aplicación

import { ProductosManager }    from './modules/productos.js';
import { VentasManager, interpretarEntrada, MAXIMO_EN_ESPERA } from './modules/ventas.js';
import { ProveedoresManager }  from './modules/proveedores.js';
import { ReportesManager }     from './modules/reportes.js';
import { DashboardManager }    from './modules/dashboard.js';
import { UIManager }           from './modules/ui.js';
import { ConfiguracionManager } from './modules/configuracion.js';
import { UsuariosManager, ajustarDependencias } from './modules/usuarios.js';
import { EscanerManager }      from './modules/escaner.js';
import { AuditoriaManager }    from './modules/auditoria.js';
import { AdminPanelManager }   from './modules/adminPanel.js';
import { TerminalesManager }   from './modules/terminales.js';
import { MercadoPagoManager, ESTADOS_FINALES_MP } from './modules/mercadopago.js';
import { ConexionMPManager }   from './modules/mpConexion.js';
import { codigoCompleto, conCodigo, mensajeDeError } from './modules/errores.js';
import { PedidosManager }      from './modules/pedidos.js';
import { GastosManager }       from './modules/gastos.js';
import { ClientesManager }     from './modules/clientes.js';
import { CajaManager }         from './modules/caja.js';
import { CajaUI }              from './modules/cajaUI.js';
import { TotalesDiariosManager } from './modules/totales.js';
import { CierreManager }       from './modules/cierre.js';
import { Reloj }               from './modules/reloj.js';
import { descargarArchivoTexto } from './modules/descargas.js';
import { instalarLimites } from './modules/limites.js';
import { PaquetesManager, formatearClaveEscrita } from './modules/paquetes.js';
import { PanelSaikiTeck, formatearLicenciaEscrita } from './modules/panelSaikiTeck.js';
import { ControlAcceso } from './modules/acceso.js';
import { Bienvenida } from './modules/bienvenida.js';
import { instalarAccesibilidad } from './modules/accesibilidad.js';
import { MENSAJE_SIN_COMPLEMENTO } from './modules/planes.js';
import { escaparHTML as esc, sinAcentos as sinAcentosTexto, aFechaISOLocal, redondearMoneda, leerNumero, stockVisible, esDevolucion, veCostos, llevaInventario } from './modules/util.js';

// El simulador de pagos aprueba cobros SIN cobrar nada: solo existe cuando la
// app se sirve desde la propia computadora (desarrollo).
const MP_IS_TEST_MODE = ['localhost', '127.0.0.1'].includes(window.location.hostname);

const SECCIONES = ['dashboard', 'productos', 'ventas', 'proveedores', 'reportes', 'configuracion'];

const NOMBRES_COLECCION = {
    productos: 'Productos', ventas: 'Ventas', proveedores: 'Proveedores', pedidos: 'Pedidos',
    visitasProveedor: 'Historial de visitas', terminales: 'Terminales'
};

class TiendaApp {
    constructor() {
        this.productosManager    = new ProductosManager();
        this.ventasManager       = new VentasManager();
        this.proveedoresManager  = new ProveedoresManager();
        this.pedidosManager      = new PedidosManager();
        this.gastosManager       = new GastosManager();
        this.clientesManager     = new ClientesManager();
        this.cajaManager         = new CajaManager();
        this.totalesManager      = new TotalesDiariosManager();
        this.reportesManager     = new ReportesManager(this.ventasManager, this.pedidosManager);
        this.dashboardManager    = new DashboardManager(
            this.productosManager,
            this.proveedoresManager,
            this.ventasManager
        );
        this.cajaUI               = new CajaUI(this);
        this.uiManager            = new UIManager();
        this.configuracionManager = new ConfiguracionManager();
        this.usuariosManager      = new UsuariosManager();
        this.escanerManager       = new EscanerManager();
        this.auditoriaManager     = new AuditoriaManager();
        this.terminalesManager    = new TerminalesManager();
        this.mercadoPagoManager   = new MercadoPagoManager();
        this.conexionMPManager    = new ConexionMPManager(this.mercadoPagoManager);
        this.adminPanelManager    = null;
        this.paquetesManager      = new PaquetesManager(this.productosManager, this.usuariosManager, this.auditoriaManager);

        this.panelSaikiTeck         = new PanelSaikiTeck({
            ui: this.uiManager,
            usuarios: this.usuariosManager,
            abrirModal: id => this.abrirModal(id),
            cerrarModal: id => this.cerrarModal(id),
            alAbrirPaquetes: () => this._listarPaquetesAdmin()
        });

        // Regreso desde la autorización de Mercado Pago (?mp=...): se lee una
        // sola vez al abrir la app y se muestra cuando haya datos cargados
        this._retornoOAuthMP = ConexionMPManager.leerRetornoOAuth();

        this.productoSeleccionado = null;
        this.datosInicializados   = false;

        // Cobro con tarjeta en curso (null = ninguno). Se conserva hasta que el
        // cobro se descarta con certeza o la venta queda guardada.
        this._cobro = null;

        this._cargandoDatos        = false;
        this._solicitandoPerfil    = false;
        this._cancelarNIP          = null;
        this._coleccionesSinSync   = new Set();

        // Copias tomadas al ABRIR un formulario de edición: permiten detectar si
        // el registro cambió mientras tanto.
        this._productoEnEdicion  = null;
        this._proveedorEnEdicion = null;
        this._itemsPedidoAlAbrir = null;

        // ── Detalle de proveedor (catálogo / listas frecuentes / historiales) ──
        this._proveedorDetalleActual = null;

        // ── Modal multipropósito de pedido/catálogo/lista frecuente ──
        // modo: 'nuevo' | 'editar' | 'frecuente'
        this._modoPedidoModal          = 'nuevo';
        this._pedidoEditandoId         = null;
        this._listaFrecuenteEditandoId = null; // null en 'frecuente' = crear lista nueva

        // ── Recepción de pedido (checklist) ──
        this._pedidoRecepcionId = null;

        this.init();
    }

    init() {
        window.appInstance = this;
        this.ventasManager.setProductosManager(this.productosManager);
        this.renderizarMenu();
        this.inicializarEventListeners();
        this.inicializarModales();
        instalarAccesibilidad();
        this.inicializarMenuMobile();
        this.inicializarGestionUsuarios();
        this.inicializarModalNIP();
        this.inicializarEscaner();
        this.inicializarFormulariosColapsables();
        this.inicializarModalDevolucion();
        this.inicializarBuscarTicket();
        this.inicializarIndicadorConexion();
        this.controlAcceso = new ControlAcceso(this.uiManager);
        this.controlAcceso.inicializar();
        this.bienvenida = new Bienvenida(this.uiManager);
        this.bienvenida.inicializar();
        this.registrarServiceWorker();
        this.capturarErroresInesperados();
        instalarLimites(document, mensaje => this.uiManager.advertencia(mensaje));

        // Acciones sensibles: si la sesión de seguridad caducó, se vuelve a pedir el NIP
        this.usuariosManager.pedirNIP = (usuario, accion) =>
            this.solicitarNIP(usuario.id, { capturar: true, accion });

        this.inicializarDetalleProveedor();
        this.inicializarPedidos();
        this.inicializarRecepcionPedido();
        this._inicializarAniosReporte();

        // Recargar con un cobro en curso haría olvidar la order de la terminal
        window.addEventListener('beforeunload', (e) => {
            if (this._cobro) { e.preventDefault(); e.returnValue = ''; }
        });

        setTimeout(() => {
            this.configuracionManager.inicializar(this.auditoriaManager);
        }, 500);

        // Firebase puede confirmar la sesión ANTES de que exista la app
        if (window.seleccionPerfilPendiente) {
            window.seleccionPerfilPendiente = false;
            this.cargarPantallaPerfil();
        }
    }

    _inicializarAniosReporte() {
        const anio = String(new Date().getFullYear());
        ['añoMesEspecifico', 'añoEspecifico'].forEach(id => {
            const input = document.getElementById(id);
            if (input) input.value = anio;
        });
    }

    // ============================================================
    // DEVOLUCIONES (K-03) — se abren desde Reportes → tickets, sin pestaña nueva
    // ============================================================
    inicializarModalDevolucion() {
        const modal = document.getElementById('modalDevolucion');
        if (!modal) return;
        document.getElementById('cerrarModalDevolucion')?.addEventListener('click', () => this.cerrarModal('modalDevolucion'));
        document.getElementById('btnCancelarDevolucion')?.addEventListener('click', () => this.cerrarModal('modalDevolucion'));
        modal.addEventListener('click', (e) => { if (e.target === modal) this.cerrarModal('modalDevolucion'); });
        document.getElementById('devolucionRenglones')?.addEventListener('input', () => this._actualizarTotalDevolucion());
        document.getElementById('devolucionRenglones')?.addEventListener('change', () => this._actualizarTotalDevolucion());
        document.getElementById('btnConfirmarDevolucion')?.addEventListener('click', () => this.confirmarDevolucion());
    }

    /** P-03: devolver desde Realizar Venta, sin necesitar el permiso de Reportes */
    inicializarBuscarTicket() {
        const cerrar = () => this.cerrarModal('modalBuscarTicket');
        document.getElementById('btnDevolverTicket')?.addEventListener('click', () => this.abrirBuscarTicket());
        document.getElementById('cerrarModalBuscarTicket')?.addEventListener('click', cerrar);
        document.getElementById('modalBuscarTicket')?.addEventListener('click', (e) => {
            if (e.target.id === 'modalBuscarTicket') { cerrar(); return; }
            const boton = e.target.closest('[data-devolver-ticket]');
            if (!boton) return;
            cerrar();
            this.abrirModalDevolucion(boton.dataset.devolverTicket);
        });
        document.getElementById('buscarTicket')?.addEventListener('input', () => this._pintarTickets());
    }

    abrirBuscarTicket() {
        if (!this.usuariosManager.tienePermiso('ventas_devolver')) {
            this.uiManager.advertencia('Tu perfil no tiene permiso para registrar devoluciones');
            return;
        }
        document.getElementById('buscarTicket').value = '';
        this._pintarTickets();
        this.abrirModal('modalBuscarTicket');
        document.getElementById('buscarTicket').focus();
    }

    _pintarTickets() {
        const MAXIMO = 20;
        const buscado = sinAcentosTexto(document.getElementById('buscarTicket').value.trim().replace(/^#/, '')).toLowerCase();
        const numero  = v => String(this.ventasManager.obtenerNumeroTicket(v));
        const coincide = v => !buscado || numero(v).toLowerCase().includes(buscado) ||
            (v.items || []).some(i => sinAcentosTexto(i.producto?.nombre || '').toLowerCase().includes(buscado));
        const ventas = this.ventasManager.obtenerTodas()
            .filter(v => !esDevolucion(v) && coincide(v) && this.ventasManager.puedeDevolverse(v))
            // El ticket exacto primero; después, lo más reciente
            .sort((a, b) => (numero(b) === buscado) - (numero(a) === buscado) || new Date(b.fecha) - new Date(a.fecha));

        document.getElementById('listaTickets').innerHTML = ventas.length === 0
            ? '<p class="empty-state">No hay tickets por devolver con esos datos.</p>'
            : ventas.slice(0, MAXIMO).map(v => `
                <div class="list-item">
                    <div class="list-item-header">
                        <strong>Ticket #${esc(numero(v))}</strong>
                        <strong class="text-primary">$${v.total.toFixed(2)}</strong>
                    </div>
                    <div class="list-item-body">
                        ${esc(new Date(v.fecha).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' }))} · ${this._etiquetaMetodoPago(v.metodoPago)}<br>
                        ${esc((v.items || []).map(i => i.producto?.nombre).filter(Boolean).slice(0, 4).join(', '))}${(v.items || []).length > 4 ? '…' : ''}
                    </div>
                    <button type="button" class="btn btn-warning btn-sm mt-sm" data-devolver-ticket="${esc(v.id)}">↩ Devolver</button>
                </div>`).join('') +
                (ventas.length > MAXIMO ? '<p class="text-muted text-sm">Se muestran los 20 más recientes. Escribe el número del ticket para encontrar otro.</p>' : '');
    }

    abrirModalDevolucion(ventaId) {
        if (!this.usuariosManager.tienePermiso('ventas_devolver')) {
            this.uiManager.advertencia('Tu perfil no tiene permiso para registrar devoluciones');
            return;
        }
        if (navigator.onLine === false) {
            this.uiManager.advertencia('Las devoluciones requieren conexión a internet. Inténtalo cuando vuelva la red.');
            return;
        }
        const venta = this.ventasManager.obtenerTodas().find(v => v.id === ventaId);
        if (!venta) { this.uiManager.error('La venta ya no está disponible'); return; }

        const renglones = this.ventasManager.obtenerRenglonesDevolvibles(venta).filter(r => r.maximo > 0);
        if (renglones.length === 0) {
            this.uiManager.info('Este ticket ya se devolvió por completo.');
            return;
        }

        this._devolucionEnCurso = {
            ventaId,
            venta,
            // Se genera al abrir: si se repite el envío no se duplica la devolución
            idOperacion: this.ventasManager.nuevoIdOperacion()
        };

        const ticket = this.ventasManager.obtenerNumeroTicket(venta);
        document.getElementById('devolucionResumen').textContent =
            `Ticket #${ticket} · ${new Date(venta.fecha).toLocaleString()} · ${this._etiquetaMetodoPago(venta.metodoPago)}`;
        document.getElementById('devolucionMotivo').value = '';

        document.getElementById('devolucionRenglones').innerHTML = renglones.map(r => {
            const nombre = esc(r.producto.nombre);
            if (r.esGranel) {
                return `
                    <label class="check-label devolucion-renglon">
                        <input type="checkbox" data-indice="${r.indice}">
                        <span>${nombre} — ${r.gramos} g · $${r.subtotal.toFixed(2)}</span>
                    </label>`;
            }
            return `
                <div class="devolucion-renglon">
                    <span>${nombre} <small>(vendidos ${r.vendida}${r.devuelta ? `, ya devueltos ${r.devuelta}` : ''})</small></span>
                    <input type="number" min="0" max="${r.maximo}" step="1" value="0"
                        data-indice="${r.indice}" aria-label="Unidades a devolver de ${nombre}">
                </div>`;
        }).join('');

        const aviso = document.getElementById('devolucionAvisoTarjeta');
        if (aviso) aviso.classList.toggle('hidden', venta.metodoPago !== 'tarjeta');

        this._actualizarTotalDevolucion();
        this.abrirModal('modalDevolucion');
    }

    /** Renglones marcados en el formulario → [{ indice, cantidad }] */
    _leerLineasDevolucion() {
        return [...document.querySelectorAll('#devolucionRenglones [data-indice]')]
            .map(el => ({
                indice:   Number(el.dataset.indice),
                cantidad: el.type === 'checkbox' ? (el.checked ? 1 : 0) : Math.floor(leerNumero(el.value)) || 0,
                maximo:   el.type === 'checkbox' ? 1 : Number(el.max)
            }))
            .filter(l => l.cantidad > 0)
            .map(l => ({ ...l, cantidad: Math.min(l.cantidad, l.maximo) }));
    }

    _actualizarTotalDevolucion() {
        const actual = this._devolucionEnCurso;
        const destino = document.getElementById('devolucionTotal');
        if (!actual || !destino) return;
        const total = this._leerLineasDevolucion().reduce((suma, l) => {
            const item = actual.venta.items[l.indice];
            if (!item) return suma;
            return suma + (item.esGranel ? item.subtotal : item.producto.precioVenta * l.cantidad);
        }, 0);
        destino.textContent = `A devolver al cliente: $${redondearMoneda(total).toFixed(2)}`;
    }

    async confirmarDevolucion() {
        const actual = this._devolucionEnCurso;
        if (!actual) return;
        const lineas = this._leerLineasDevolucion().map(({ indice, cantidad }) => ({ indice, cantidad }));
        if (lineas.length === 0) {
            this.uiManager.advertencia('Indica qué productos se devuelven');
            return;
        }

        const boton = document.getElementById('btnConfirmarDevolucion');
        if (boton) boton.disabled = true;
        let resultado;
        try {
            resultado = await this.ventasManager.devolverVenta(actual.ventaId, lineas, {
                idOperacion: actual.idOperacion,
                motivo:      document.getElementById('devolucionMotivo').value
            });
        } finally {
            if (boton) boton.disabled = false;
        }

        if (resultado.enProceso) return;
        if (!resultado.success) { this.uiManager.error(resultado.message); return; }

        this._devolucionEnCurso = null;
        this.cerrarModal('modalDevolucion');
        const dev = resultado.devolucion;
        const notas = [];
        if (resultado.reembolsoTarjeta) notas.push('La venta fue con tarjeta: el reembolso se hace aparte en la terminal o en Mercado Pago.');
        if (dev.incidencias?.length) notas.push(`Revisa el inventario:\n- ${dev.incidencias.join('\n- ')}`);
        await this.uiManager.dialogo({
            tipo:    notas.length ? 'advertencia' : 'exito',
            titulo:  'Devolución registrada',
            mensaje: `Ticket de devolución #${resultado.ticket} (del ticket #${dev.ticketOriginal}). ${llevaInventario() ? 'El stock se repuso y se' : 'Se'} restó de los reportes.`,
            detalles: [{ etiqueta: 'Devolver al cliente', valor: `$${Math.abs(dev.total).toFixed(2)}`, destacado: true }],
            nota:    notas.join('\n\n') || undefined,
            botones: [
                { id: 'cerrar',    texto: 'Cerrar',             variante: 'secondary', cancelar: true },
                { id: 'descargar', texto: '📥 Descargar ticket', variante: 'primary',   predeterminado: true }
            ]
        }).then(r => {
            if (r.id === 'descargar') this.ventasManager.descargarTicket(dev, resultado.ticket);
        });
    }

    /** Desde el tablero: abre la edición del producto cuyo stock está por conciliar */
    conciliarProducto(id) {
        this._navegarA('productos');
        this.mostrarModalEditarProducto(id);
    }

    // ============================================================
    // SIN CONEXIÓN (K-01) — service worker, indicador y avisos
    // ============================================================
    /**
     * Último recurso: un error que ninguna pantalla atrapó se muestra con el
     * código GEN-001 para que el usuario lo reporte. Solo errores del propio
     * SaikiTeck (no de extensiones del navegador) y como máximo un aviso cada 30 s.
     */
    capturarErroresInesperados() {
        let ultimoAviso = 0;
        const avisar = (error) => {
            const mensaje = mensajeDeError('GEN-001',
                'Ocurrió un error inesperado. Si se repite, recarga la página y comunícalo a soporte', error);
            if (Date.now() - ultimoAviso < 30000) return;
            ultimoAviso = Date.now();
            this.uiManager?.error?.(mensaje);
        };
        window.addEventListener('error', (e) => {
            if (e.filename && !e.filename.startsWith(window.location.origin)) return;
            avisar(e.error || { message: e.message });
        });
        window.addEventListener('unhandledrejection', (e) => {
            // Una consulta cancelada a propósito (tiempo agotado) no es un fallo
            if (e.reason?.name === 'AbortError') return;
            avisar(e.reason);
        });
    }

    registrarServiceWorker() {
        if (!('serviceWorker' in navigator)) return;
        // localhost sirve archivos que cambian a cada rato: ahí no se guarda nada
        if (['localhost', '127.0.0.1'].includes(window.location.hostname)) return;
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('sw.js').catch(error =>
                console.warn('[SW] No se pudo registrar el modo sin conexión:', error));
        });
    }

    /** Franja discreta: sin conexión / sincronizando ventas guardadas en el equipo */
    inicializarIndicadorConexion() {
        const barra = document.createElement('div');
        barra.id = 'indicadorConexion';
        barra.className = 'indicador-conexion hidden';
        barra.setAttribute('role', 'status');
        barra.setAttribute('aria-live', 'polite');
        document.body.appendChild(barra);
        this._indicadorConexion = barra;

        window.addEventListener('online',  () => this.actualizarIndicadorConexion());
        window.addEventListener('offline', () => this.actualizarIndicadorConexion());
        this.actualizarIndicadorConexion();
    }

    actualizarIndicadorConexion() {
        const barra = this._indicadorConexion;
        if (!barra) return;
        const enLinea    = navigator.onLine !== false;
        const pendientes = this.ventasManager.estadoSync?.pendientes || 0;

        if (!enLinea) {
            // En el celular solo se ve lo corto (glass.css oculta el <span>)
            barra.innerHTML = pendientes > 0
                ? `📴 Sin conexión · ${pendientes} venta(s)<span> guardada(s) en este equipo</span>`
                : '📴 Sin conexión<span> · puedes seguir vendiendo, todo se guarda en este equipo</span>';
            barra.classList.remove('hidden', 'is-sync');
        } else if (pendientes > 0) {
            barra.textContent = `🔄 Sincronizando ${pendientes} venta(s)…`;
            barra.classList.remove('hidden');
            barra.classList.add('is-sync');
        } else {
            barra.classList.add('hidden');
        }
    }

    /** Lo llama VentasManager cuando una venta hecha sin conexión fue rechazada al llegar */
    /**
     * Una venta hecha sin conexión que el servidor no aceptó (auditoría A-02).
     * Su detalle se conserva en el dispositivo: se muestra y se ofrece volver a
     * ponerla en el carrito para registrarla de nuevo.
     */
    async notificarVentaNoSincronizada(pendiente, error) {
        const { id, ticket } = pendiente || {};
        const codigo = codigoCompleto('VEN-004', error);
        console.error(`[${codigo}] Venta sin sincronizar`, ticket, error);
        const venta = pendiente?.venta;
        if (!venta?.items?.length) {
            this.uiManager.error(conCodigo(
                `La venta con ticket ${ticket} se hizo sin conexión, pero el servidor no la aceptó. ` +
                'Revisa tu inventario y, si el cliente ya pagó, vuelve a capturarla.', codigo),
                { titulo: 'Venta sin sincronizar', persistente: true });
            return;
        }
        const productos = venta.items.map(i => i.esGranel
            ? `${i.producto.nombre} ${i.gramos} g`
            : `${i.producto.nombre} ×${i.cantidad}`).join(', ');
        const metodo = venta.metodoPago === 'fiado' ? `Fiado (${venta.cliente?.nombre || 'cliente'})`
                     : venta.metodoPago === 'tarjeta' ? 'Tarjeta' : 'Efectivo';
        const eleccion = await this.uiManager.dialogo({
            tipo: 'error',
            titulo: 'Venta sin sincronizar',
            mensaje: `La venta con ticket ${ticket} se hizo sin conexión, pero el servidor no la aceptó ` +
                '(por ejemplo, un producto se borró mientras tanto). Su detalle se conservó en este dispositivo.',
            detalles: [
                { etiqueta: 'Fecha', valor: new Date(venta.fecha).toLocaleString('es-MX') },
                { etiqueta: 'Total', valor: `$${Number(pendiente.total || 0).toFixed(2)}`, destacado: true },
                { etiqueta: 'Pago', valor: metodo },
                { etiqueta: 'Productos', valor: productos },
                { etiqueta: 'Código de error', valor: codigo }
            ],
            nota: 'Si el cliente ya pagó, vuelve a capturarla: los productos regresan al carrito y la cobras con «pago exacto».',
            botones: [
                { id: 'despues', texto: 'Más tarde', variante: 'secondary' },
                { id: 'recapturar', texto: 'Volver a capturar', variante: 'primary', predeterminado: true }
            ]
        });
        if (eleccion?.id !== 'recapturar') return;
        const r = this.ventasManager.restaurarVentaRechazada(id);
        if (!r.success) { this.uiManager.advertencia(r.message); return; }
        this.actualizarVistaVentaActual();
        this.uiManager.info(r.destino === 'carrito'
            ? 'Los productos están en el carrito. Revísalos y cobra con «pago exacto».'
            : 'La venta quedó en espera: recupérala cuando termines la venta actual.');
    }

    /** Ventas rechazadas que siguen guardadas en este dispositivo (p. ej. tras recargar) */
    _avisarVentasRechazadasGuardadas() {
        const guardadas = this.ventasManager.obtenerVentasRechazadas();
        if (guardadas.length === 0) return;
        // Se avisa de la más reciente; las demás se ofrecen al cerrar ese aviso
        const [ultima] = guardadas.slice(-1);
        this.notificarVentaNoSincronizada(ultima, new Error(ultima.motivo || 'Rechazada al sincronizar'));
    }

    /** Lo llama AuditoriaManager cuando un registro de auditoría no se pudo guardar */
    notificarFalloAuditoria(registro, error) {
        console.error('[Auditoría] No se guardó un registro', registro?.tipo, error);
        const ahora = Date.now();
        if (ahora - (this._ultimoAvisoAuditoria || 0) < 60000) return;
        this._ultimoAvisoAuditoria = ahora;
        this.uiManager.advertencia(
            'No se pudo guardar el registro de auditoría de una operación. La operación sí se realizó.',
            { titulo: 'Auditoría' });
    }

    /** Resultados de conciliar las ventas hechas sin conexión con el servidor */
    _procesarConciliacion(ventas, estado) {
        const { sincronizadas, rechazadas } = this.ventasManager.conciliarPendientes(ventas, estado);
        if (sincronizadas.length > 0) {
            this.uiManager.exito(`${sincronizadas.length} venta(s) hecha(s) sin conexión ya se sincronizaron.`);
        }
        for (const p of rechazadas) {
            this.notificarVentaNoSincronizada(p, new Error('Rechazada al sincronizar'));
        }
    }

    /**
     * Pide un NIP nuevo dos veces hasta que coincidan.
     * @returns {Promise<string|null>} null si se cancela
     */
    async _pedirNIPNuevo(perfilId, { titulo, texto, obligatorio = false, anterior = null }) {
        const comun = { capturar: true, titulo, sinCancelar: obligatorio };
        let aviso = '';
        for (;;) {
            const nuevo = await this.solicitarNIP(perfilId, { ...comun, texto, aviso });
            if (nuevo === null) return null;
            if (nuevo === anterior) { aviso = 'Elige un NIP distinto al anterior.'; continue; }
            const repetido = await this.solicitarNIP(perfilId, { ...comun, texto: 'Escríbelo otra vez para confirmarlo' });
            if (repetido === null) return null;
            if (repetido === nuevo) return nuevo;
            aviso = 'Los NIP no coinciden. Inténtalo de nuevo.';
        }
    }

    /** Primer inicio de sesión de la cuenta: el dueño crea su NIP */
    async _crearNIPPrincipal() {
        const principal = this.usuariosManager.principalSinNIP();
        if (!principal) return;
        const nip = await this._pedirNIPNuevo(principal.id, {
            titulo: 'Crea tu NIP', obligatorio: true,
            texto: 'Elige 4 dígitos que recuerdes. Protege las acciones importantes de tu negocio.'
        });
        if (nip === null) return;
        const r = await this.usuariosManager.crearNIPPrincipal(nip);
        if (r.success) { this.uiManager.exito('Tu NIP quedó guardado. No lo compartas.'); return; }
        // Con un aviso que se cierra solo, parecería que el NIP nuevo sí sirve
        await this.uiManager.dialogo({
            tipo:    'advertencia',
            titulo:  'Tu NIP nuevo no se guardó',
            mensaje: r.message,
            nota:    'El NIP que acabas de escribir no servirá. Si ya tenías uno y no lo recuerdas, pide a SaikiTeck que lo reinicie.',
            botones: [{ id: 'ok', texto: 'Entendido', variante: 'primary', predeterminado: true }]
        });
    }

    /**
     * El NIP con el que entró se lo dio un administrador: elige el suyo.
     * Si la red falla, entra con el temporal y se le vuelve a pedir después.
     * @returns {Promise<boolean>} false si canceló
     */
    async _reemplazarNIPTemporal(perfil, nipTemporal) {
        const nip = await this._pedirNIPNuevo(perfil.id, {
            titulo: 'Crea tu NIP', anterior: nipTemporal,
            texto: `${perfil.nombre}, tu NIP es temporal. Elige 4 dígitos que solo tú conozcas.`
        });
        if (nip === null) return false;
        const r = await this.usuariosManager.actualizarNIP(perfil.id, nip, nipTemporal);
        if (r.success) {
            this.auditoriaManager.registrar('USUARIO_NIP_CAMBIO', { nombre: perfil.nombre }, perfil);
            this.uiManager.exito('Tu NIP quedó guardado. Úsalo la próxima vez que entres.');
        } else {
            this.uiManager.error(`${r.message} Por ahora sigue sirviendo tu NIP temporal.`);
        }
        return true;
    }

    /** Configuración → Cuenta y Panel SaikiTeck: el perfil en uso cambia su NIP */
    async cambiarMiNIP() {
        const perfil = this.usuariosManager.obtenerUsuarioActual();
        if (!perfil || this._cambiandoNIP) return;
        if (navigator.onLine === false) {
            this.uiManager.advertencia('Para cambiar tu NIP necesitas conexión a internet.');
            return;
        }
        this._cambiandoNIP = true;
        try {
            const actual = await this.solicitarNIP(perfil.id, {
                capturar: true, titulo: 'Cambiar mi NIP', texto: 'Escribe tu NIP actual' });
            if (actual === null) return;
            const nuevo = await this._pedirNIPNuevo(perfil.id, {
                titulo: 'Cambiar mi NIP', texto: 'Escribe tu NIP nuevo', anterior: actual });
            if (nuevo === null) return;
            const r = await this.usuariosManager.cambiarMiNIP(actual, nuevo);
            if (!r.success) { this.uiManager.error(`Tu NIP no cambió. ${r.message}`); return; }
            this.auditoriaManager.registrar('USUARIO_NIP_CAMBIO', { nombre: perfil.nombre });
            this.uiManager.exito('Tu NIP cambió. Úsalo desde ahora en todos tus equipos.');
        } finally {
            this._cambiandoNIP = false;
        }
    }

    /** Lo llama StorageManager cuando una escucha en tiempo real falla */
    notificarErrorSincronizacion(coleccion, error) {
        if (!window.currentUser || this._coleccionesSinSync.has(coleccion)) return;
        this._coleccionesSinSync.add(coleccion);
        // Persistente: lo que se ve puede estar desactualizado mientras no se recargue
        this.uiManager.advertencia(conCodigo(
            `Se perdió la sincronización de "${NOMBRES_COLECCION[coleccion] || coleccion}". ` +
            'Lo que ves puede estar desactualizado. Revisa tu conexión y recarga la página.',
            codigoCompleto('SYN-002', error)),
            { titulo: 'Sin sincronización', persistente: true });
    }

    // ============================================================
    // FORMULARIOS COLAPSABLES
    // ============================================================
    inicializarFormulariosColapsables() {
        this._bindCollapsible('headerRegistrarProducto',  'bodyRegistrarProducto');
        this._bindCollapsible('headerRegistrarProveedor', 'bodyRegistrarProveedor');
    }

    _bindCollapsible(headerId, bodyId) {
        const header = document.getElementById(headerId);
        const body   = document.getElementById(bodyId);
        if (!header || !body) return;
        const icon = header.querySelector('.collapsible-toggle-icon');
        header.addEventListener('click', () => {
            const isOpen = body.classList.contains('open');
            if (isOpen) {
                body.classList.remove('open');
                header.classList.remove('open');
                icon?.classList.remove('open');
            } else {
                body.classList.add('open');
                header.classList.add('open');
                icon?.classList.add('open');
            }
        });
    }

    // ============================================================
    // MENÚ MOBILE
    // ============================================================
    inicializarMenuMobile() {
        const menuToggle  = document.getElementById('menuToggle');
        const sidebar     = document.getElementById('sidebar');
        const mainContent = document.querySelector('.main-content');

        if (menuToggle && sidebar) {
            menuToggle.addEventListener('click', () => sidebar.classList.toggle('active'));
            mainContent?.addEventListener('click', () => {
                if (window.innerWidth <= 768 && sidebar.classList.contains('active')) {
                    sidebar.classList.remove('active');
                }
            });
            sidebar.addEventListener('click', (e) => {
                if (e.target.closest('.menu-item') && window.innerWidth <= 768) {
                    setTimeout(() => sidebar.classList.remove('active'), 300);
                }
            });
        }
    }

    // ============================================================
    // AUTENTICACIÓN / CARGA DE DATOS
    // ============================================================
    _detenerEscuchas() {
        window.configuracionManager?.detenerEscuchaAjustes();
        this.productosManager.detenerEscucha();
        this.ventasManager.detenerEscucha();
        this.proveedoresManager.detenerEscucha();
        this.proveedoresManager.detenerEscuchaVisitas();
        this.terminalesManager.detenerEscucha();
        this.conexionMPManager.detenerEscucha();
        this.pedidosManager.detenerEscucha();
        this.gastosManager.detenerEscucha();
        this.clientesManager.detenerEscucha();
        this.usuariosManager.detenerEscucha();
        this.cajaManager.detenerEscucha();
        this.adminPanelManager?.desactivar();
        this.panelSaikiTeck.olvidarSesion();
        this._limpiarPaquetesAdmin();
    }

    async onUserAuthenticated() {
        if (this.datosInicializados || this._cargandoDatos) return;
        this._cargandoDatos = true;
        this._coleccionesSinSync.clear();

        try {
            this.uiManager.mostrarCargando();
            await this.usuariosManager.inicializar();

            this.productosManager.setAuditoriaManager(this.auditoriaManager);
            this.ventasManager.setAuditoriaManager(this.auditoriaManager);
            this.proveedoresManager.setAuditoriaManager(this.auditoriaManager);
            this.terminalesManager.setAuditoriaManager(this.auditoriaManager);
            this.conexionMPManager.setAuditoriaManager(this.auditoriaManager);
            this.pedidosManager.setAuditoriaManager(this.auditoriaManager);
            this.reportesManager.setAuditoriaManager(this.auditoriaManager);
            this.pedidosManager.setProductosManager(this.productosManager);

            // Fase 4: clientes/fiado, caja y gastos
            this.gastosManager.setAuditoriaManager(this.auditoriaManager);
            this.clientesManager.setAuditoriaManager(this.auditoriaManager);
            this.clientesManager.setVentasManager(this.ventasManager);
            this.cajaManager.setAuditoriaManager(this.auditoriaManager);
            this.cajaManager.setVentasManager(this.ventasManager);
            this.cajaManager.setClientesManager(this.clientesManager);
            this.cajaManager.setGastosManager(this.gastosManager);
            this.reportesManager.setClientesManager(this.clientesManager);
            this.reportesManager.setGastosManager(this.gastosManager);
            this.reportesManager.setTotalesManager(this.totalesManager);
            this.reportesManager.setProductosManager(this.productosManager);
            this.cierreManager = new CierreManager({
                ventas: this.ventasManager, productos: this.productosManager, gastos: this.gastosManager,
                clientes: this.clientesManager, caja: this.cajaManager, dashboard: this.dashboardManager
            });
            this.dashboardManager.setGastosManager(this.gastosManager);
            this.dashboardManager.setClientesManager(this.clientesManager);
            this.dashboardManager.setCajaManager(this.cajaManager);

            // ── Limpieza de la sesión de perfil anterior ──
            // Las instancias de los managers (productos, ventas, proveedores,
            // terminales, pedidos) se reutilizan durante toda la vida de la
            // pestaña. Si el usuario usa "Cambiar Perfil" (sin recargar la
            // página), este método vuelve a ejecutarse y antes llamaba de
            // nuevo a iniciarEscucha() sobre las MISMAS instancias sin haber
            // cancelado la suscripción de Firestore anterior: cada cambio de
            // perfil dejaba una suscripción en tiempo real "huérfana" activa
            // y abría otra encima, acumulando listeners duplicados (más
            // lecturas de Firestore de las necesarias y renders repetidos).
            this._detenerEscuchas();

            this.adminPanelManager = new AdminPanelManager(
                this.auditoriaManager,
                this.usuariosManager
            );

            if (window.configuracionManager) {
                await Promise.all([
                    window.configuracionManager.cargarColoresDesdeFirestore(),
                    window.configuracionManager.cargarMetaVentasDiaria(),
                    window.configuracionManager.cargarAjustesVenta()
                ]);
            }

            // Una sola lectura inicial por colección (T-01): la primera carga de
            // cada escucha ES la lectura. Mientras llega, los avisos de cambio
            // no redibujan nada; la primera pintada la hace este método al final.
            this._cargaInicialLista = false;
            const lista = () => this._cargaInicialLista;
            await Promise.all([
                this.productosManager.iniciarEscucha(() => {
                    if (!lista()) return;
                    this.actualizarVistaProductos();
                    this.actualizarSelectVentas();
                    this.actualizarDashboard();
                    if (this._proveedorDetalleActual) {
                        this._refrescarCatalogoDetalle();
                        this._refrescarListasFrecuentesDetalle();
                    }
                }),
                this.proveedoresManager.iniciarEscucha(() => {
                    if (!lista()) return;
                    this.actualizarVistaProveedores();
                    this.actualizarDashboard();
                    if (this._proveedorDetalleActual) {
                        this._refrescarCatalogoDetalle();
                        this._refrescarListasFrecuentesDetalle();
                    }
                }),
                this.ventasManager.iniciarEscucha((ventas, estado) => {
                    // La conciliación de ventas hechas sin conexión corre desde la primera carga
                    this._procesarConciliacion(ventas, estado);
                    if (!lista()) return;
                    this.actualizarIndicadorConexion();
                    this.actualizarDashboard();
                    this._refrescarReporteSiVisible();
                }),
                this.terminalesManager.iniciarEscucha(() => {
                    if (lista()) this._actualizarVistaTerminales();
                }),
                this.pedidosManager.iniciarEscucha(() => {
                    if (!lista()) return;
                    this.actualizarVistaPedidos();
                    if (this._proveedorDetalleActual) this._refrescarHistorialComprasDetalle();
                    this._refrescarReporteSiVisible();
                }),
                this.proveedoresManager.iniciarEscuchaVisitas(() => {
                    if (lista() && this._proveedorDetalleActual) this._refrescarHistorialVisitasDetalle();
                })
            ]);
            this._cargaInicialLista = true;
            const alCambiarDinero = () => {
                this.actualizarDashboard();
                this.cajaUI.refrescar();
                this._refrescarReporteSiVisible();
            };
            this.gastosManager.iniciarEscucha(alCambiarDinero);
            this.clientesManager.iniciarEscucha(alCambiarDinero);
            this.cajaManager.iniciarEscucha(alCambiarDinero);
            this.conexionMPManager.iniciarEscucha((actual, anterior) => this._alCambiarConexionMP(actual, anterior));
            window.configuracionManager?.iniciarEscuchaAjustes();
            this._cambioDePerfil = null;
            this.usuariosManager.iniciarEscucha(cambio => this._alCambiarPerfiles(cambio));

            this.aplicarAjusteInventario();
            this.actualizarDashboard();
            this.actualizarVistaProductos();
            this.actualizarVistaProveedores();
            this.actualizarSelectVentas();
            this.actualizarVistaPedidos();
            this.actualizarMenuSegunPermisos();
            this.aplicarPermisosEnPantalla();
            this.actualizarInfoUsuarioEnConfiguracion();
            this.aplicarAjusteFiado();
            this.controlAcceso.pintarAviso();

            // K-01: la venta en curso sobrevive a recargas y cierres del navegador
            const recuperados = this.ventasManager.restaurarCarrito();
            this.actualizarVistaVentaActual();
            this.datosInicializados = true;
            this.uiManager.ocultarCargando();
            if (recuperados > 0) {
                this.uiManager.info(
                    `Se recuperó la venta en curso (${recuperados} producto(s)). Revísala antes de cobrar.`,
                    { titulo: 'Venta recuperada', duracion: 9000 });
                this._revisarPreciosCarrito();
            }
            // Cada perfil entra en la primera sección que SÍ puede usar
            this._navegarA(this._primeraSeccion());
            // A-01: ¿quedó un cobro con tarjeta sin resolver antes de recargar?
            this._revisarCobroTarjetaPendiente();
            this._actualizarAccesoPanelSaikiTeck();
            this._avisarVentasRechazadasGuardadas();
            this._mostrarRetornoOAuthMP();
            this.bienvenida.recordarTerminos();
            this._tareasEnSegundoPlano();
        } catch (error) {
            // No se opera con datos a medias: se vuelve a la pantalla de perfiles
            const mensaje = mensajeDeError('GEN-003', 'No se pudieron cargar los datos. Revisa tu conexión y vuelve a elegir tu perfil.', error);
            this._detenerEscuchas();
            this._limpiarPantallasDelPerfil();
            this.usuariosManager.cerrarSesionPerfil();
            this.uiManager.error(mensaje);
            window.mostrarSeleccionPerfil();
        } finally {
            this._cargandoDatos = false;
        }
    }

    /**
     * Trabajo que no debe retrasar la primera pantalla (fase 5):
     *  - medir el reloj contra el servidor (T-02) y avisar si está desajustado;
     *  - compactar en totales diarios los días que salieron de la ventana de
     *    ventas (T-01), para que sus reportes sigan disponibles.
     * Ninguno bloquea ni interrumpe la venta: si fallan, se reintentan en el
     * próximo arranque.
     */
    _tareasEnSegundoPlano() {
        const sesion = this._sesionDatos = (this._sesionDatos || 0) + 1;
        Reloj.sincronizar().then(({ ok }) => {
            if (sesion !== this._sesionDatos || !ok || this._avisoRelojMostrado) return;
            if (Reloj.estaDesfasado()) {
                this._avisoRelojMostrado = true;
                const min = Math.round(Math.abs(Reloj.desfaseMs()) / 60000);
                const horas = min >= 90 ? `${Math.round(min / 60)} h` : `${min} min`;
                this.uiManager.advertencia(
                    `El reloj de este equipo va ${Reloj.desfaseMs() > 0 ? 'atrasado' : 'adelantado'} unos ${horas}. ` +
                    'Las ventas se anotan con el día correcto, pero conviene poner la fecha y hora en automático.',
                    { titulo: 'Reloj desajustado', duracion: 12000 });
            }
        });
        setTimeout(async () => {
            if (sesion !== this._sesionDatos || navigator.onLine === false) return;
            const { dias } = await this.totalesManager.compactar();
            if (dias > 0) this._refrescarReporteSiVisible();
        }, 4000);
    }

    // ============================================================
    // MODAL NIP
    // ============================================================
    inicializarModalNIP() {
        const modal = document.getElementById('modalNIP');
        if (!modal) return;
        modal.addEventListener('click', (e) => {
            if (e.target === modal && !modal.querySelector('.nip-key.invisible')) this.cerrarModalNIP();
        });
    }

    cerrarModalNIP() {
        // Cerrar por el fondo también debe retirar el listener de teclado
        if (this._cancelarNIP) { this._cancelarNIP(); return; }
        const modal = document.getElementById('modalNIP');
        if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
    }

    // ============================================================
    // ESCÁNER
    // ============================================================
    inicializarEscaner() {
        const btnVenta = document.getElementById('btnEscanerVenta');
        if (btnVenta) {
            btnVenta.addEventListener('click', () => {
                this._escanearVarios(this._buscadorVenta,
                    p => this.ventasManager.obtenerStockEnCarrito(p.clave));
            });
        }

        const btnLlegada = document.getElementById('btnEscanerLlegada');
        if (btnLlegada) {
            btnLlegada.addEventListener('click', () => {
                this._escanearVarios(this._buscadorLlegada, p => this._llegada.get(p.id)?.cantidad);
            });
        }

        const btnProducto = document.getElementById('btnEscanerProducto');
        if (btnProducto) {
            btnProducto.addEventListener('click', () => {
                this.escanerManager.abrir((codigo) => {
                    const campo = document.getElementById('clave');
                    if (campo) {
                        campo.value = codigo;
                        document.getElementById('nombre')?.focus();
                    }
                });
            });
        }

        const btnCerrar = document.getElementById('btnCerrarEscaner');
        if (btnCerrar) btnCerrar.addEventListener('click', () => this.escanerManager.cerrar());

        const overlay = document.getElementById('modalEscaner');
        if (overlay) {
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) this.escanerManager.cerrar();
            });
        }

        // En segundo plano la imagen se congela y su código se leería como otra pieza
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) this.escanerManager.cerrar();
        });
    }

    /** Cámara abierta para pasar varios productos; `cuantos` dice cuántas piezas van de cada uno */
    _escanearVarios(buscador, cuantos) {
        this.escanerManager.abrir((codigo) => {
            const { producto, agregado } = buscador.escanear(codigo);
            if (!producto) return { ok: false, texto: `⚠️ ${codigo} no está registrado` };
            if (!agregado) return { ok: false, texto: `⚠️ No se agregó ${producto.nombre}` };
            return { ok: true, texto: `✅ ${producto.nombre} · van ${cuantos(producto)}` };
        }, { continuo: true });
    }

    // ============================================================
    // NIP — SELECCIONAR PERFIL
    // ============================================================
    /**
     * Teclado de NIP.
     *  · Normal: verifica el NIP del perfil (servidor, o este equipo si no hay red)
     *    y devuelve false o { nip, nipTemporal }.
     *  · opciones.capturar: solo captura los 4 dígitos y los devuelve (string) o
     *    null si se cancela; sirve para volver a autorizar una acción sensible y
     *    para elegir un NIP nuevo.
     *  · opciones.titulo, texto y aviso cambian lo que se lee; sinCancelar quita la salida.
     */
    async solicitarNIP(perfilId, opciones = {}) {
        const resultado = await this._solicitarNIP(perfilId, opciones);
        return opciones.capturar ? (resultado === false ? null : resultado) : resultado;
    }

    async _solicitarNIP(perfilId, opciones = {}) {
        this._cancelarNIP?.();
        return new Promise((resolve) => {
            const perfil = this.usuariosManager.obtenerPorId(perfilId);
            if (!perfil) { this.uiManager.error('Perfil no encontrado'); resolve(false); return; }

            const modal         = document.getElementById('modalNIP');
            const nombreElement = document.getElementById('nipUsuarioNombre');
            const inputs        = [1,2,3,4].map(i => document.getElementById(`nip${i}`));
            const errorElement  = document.getElementById('nipError');

            modal.querySelector('.nip-modal-header h3').textContent = `🔒 ${opciones.titulo || 'Ingresa tu NIP'}`;
            modal.querySelector('.nip-key[data-digit="cancel"]').classList.toggle('invisible', opciones.sinCancelar === true);
            nombreElement.textContent = opciones.texto || (opciones.capturar && opciones.accion
                ? `${perfil.nombre} · confirma para ${opciones.accion}`
                : perfil.nombre);
            errorElement.textContent  = opciones.aviso ? `❌ ${opciones.aviso}` : '';
            let nipActual = '';
            let verificando = false;
            inputs.forEach(inp => inp.value = '');

            const actualizarDisplay = () => {
                inputs.forEach((inp, index) => { inp.value = nipActual[index] ? '•' : ''; });
                inputs[Math.min(nipActual.length, 3)].focus();
            };

            const verificarNIP = async () => {
                if (nipActual.length === 4 && !verificando) {
                    if (opciones.capturar) {
                        modal.classList.add('hidden');
                        modal.style.display = 'none';
                        resolve(nipActual);
                        return;
                    }
                    verificando = true;
                    errorElement.textContent = '⏳ Verificando…';
                    let detalle;
                    try {
                        detalle = await this.usuariosManager.verificarNIPDetallado(perfilId, nipActual);
                    } catch (error) {
                        console.error(`[${codigoCompleto('PER-008', error)}] No se pudo verificar el NIP`, error);
                        detalle = { ok: false, codigo: 'error' };
                    } finally {
                        verificando = false;
                    }
                    if (detalle.ok) {
                        modal.classList.add('hidden');
                        modal.style.display = 'none';
                        resolve({ nip: nipActual, nipTemporal: detalle.nipTemporal === true });
                    } else {
                        errorElement.textContent = detalle.codigo === 'bloqueado'
                            ? `⏳ ${this.usuariosManager.mensajeResultadoNIP(detalle)}`
                            : `❌ ${this.usuariosManager.mensajeResultadoNIP(detalle)}`;
                        nipActual = '';
                        actualizarDisplay();
                        const content = modal.querySelector('.nip-modal-content');
                        content.style.animation = 'none';
                        setTimeout(() => { content.style.animation = 'slideUp 0.3s ease-out, shake 0.5s ease-in-out'; }, 10);
                    }
                }
            };

            modal.querySelectorAll('.nip-key').forEach(tecla => {
                const nuevo = tecla.cloneNode(true);
                tecla.parentNode.replaceChild(nuevo, tecla);
            });

            modal.querySelectorAll('.nip-key').forEach(tecla => {
                tecla.addEventListener('click', () => {
                    const digit = tecla.dataset.digit;
                    if (digit === 'clear') {
                        if (nipActual.length > 0) { nipActual = nipActual.slice(0,-1); actualizarDisplay(); errorElement.textContent = ''; }
                    } else if (digit === 'cancel') {
                        modal.classList.add('hidden'); modal.style.display = 'none'; resolve(false);
                    } else if (nipActual.length < 4) {
                        nipActual += digit; actualizarDisplay(); verificarNIP();
                    }
                });
            });

            const handleKeyPress = (e) => {
                if (e.key >= '0' && e.key <= '9') {
                    if (nipActual.length < 4) { nipActual += e.key; actualizarDisplay(); errorElement.textContent = ''; verificarNIP(); }
                } else if (e.key === 'Backspace') {
                    if (nipActual.length > 0) { nipActual = nipActual.slice(0,-1); actualizarDisplay(); errorElement.textContent = ''; }
                } else if (e.key === 'Escape') {
                    if (opciones.sinCancelar) return;
                    document.removeEventListener('keydown', handleKeyPress);
                    modal.classList.add('hidden'); modal.style.display = 'none'; resolve(false);
                } else if (e.key === 'Enter' && nipActual.length === 4) {
                    verificarNIP();
                }
            };

            document.addEventListener('keydown', handleKeyPress);
            const originalResolve = resolve;
            resolve = (value) => {
                document.removeEventListener('keydown', handleKeyPress);
                this._cancelarNIP = null;
                originalResolve(value);
            };
            this._cancelarNIP = () => {
                modal.classList.add('hidden'); modal.style.display = 'none';
                resolve(false);
            };

            modal.classList.remove('hidden');
            modal.style.display = 'flex';
            actualizarDisplay();
        });
    }

    // ============================================================
    // GESTIÓN DE PERFILES
    // ============================================================
    async cargarPantallaPerfil() {
        // Prueba o periodo pagado vencidos: en lugar de los perfiles queda la pantalla de bloqueo
        if (!await this.controlAcceso.permitido()) return;
        // Primer ingreso: la contraseña temporal se cambia antes de seguir (D-18)
        if (!await this.bienvenida.completa()) return;

        // La cuenta ya se conoce: la apariencia (modo oscuro y colores) se aplica
        // desde la selección de perfil, sin esperar al NIP. No bloquea la lista.
        this.configuracionManager.cargarColoresDesdeFirestore();

        const contenedor = document.getElementById('profilesList');
        try {
            await this.usuariosManager.inicializar();
            await this._crearNIPPrincipal();
        } catch (error) {
            const mensaje = mensajeDeError('PER-007', 'No se pudieron cargar los perfiles. Revisa tu conexión.', error);
            contenedor.innerHTML = `
                <div class="empty-state grid-full">
                    <p>${esc(mensaje)}</p>
                    <button type="button" class="btn btn-primary" id="btnReintentarPerfiles">Reintentar</button>
                </div>`;
            document.getElementById('btnReintentarPerfiles')
                ?.addEventListener('click', () => this.cargarPantallaPerfil());
            return;
        }
        // UX-08: con un único perfil (el administrador principal) no hay a quién
        // elegir: se entra directo y el NIP solo se pide en acciones sensibles.
        if (this.usuariosManager.entrarDirectoSiEsPerfilUnico()) {
            this._iniciarSesionDePerfil(this.usuariosManager.obtenerUsuarioActual());
            return;
        }
        const perfiles = this.usuariosManager.obtenerTodos();

        const emailElement = document.getElementById('profileUserEmail');
        if (emailElement && window.currentUser) emailElement.textContent = window.currentUser.email;

        if (perfiles.length === 0) {
            contenedor.innerHTML = '<p class="empty-state grid-full">No hay perfiles disponibles</p>';
            return;
        }

        contenedor.innerHTML = perfiles.map(perfil => {
            const icono    = perfil.rol === 'administrador' ? '👑' : '👤';
            const clase    = perfil.rol === 'administrador' ? 'admin' : 'employee';
            const rolTexto = perfil.rol === 'administrador' ? 'Administrador' : 'Empleado';
            const pausado  = !this.usuariosManager.perfilHabilitado(perfil.id);
            return `
                <div class="profile-card-item ${clase}" data-id="${esc(perfil.id)}">
                    <span class="profile-card-icon">${icono}</span>
                    <div class="profile-card-name">${esc(perfil.nombre)}</div>
                    <div class="profile-card-role">${rolTexto}${pausado ? ' · ⏸️ Pausado por tu plan' : ''}</div>
                </div>
            `;
        }).join('');

        contenedor.querySelectorAll('.profile-card-item').forEach(item => {
            item.addEventListener('click', () => this.seleccionarPerfil(item.dataset.id));
        });
    }

    async seleccionarPerfil(perfilId) {
        const perfil = this.usuariosManager.obtenerPorId(perfilId);
        if (!perfil) { this.uiManager.error('Perfil no encontrado'); return; }

        if (this._solicitandoPerfil) return;
        this._solicitandoPerfil = true;
        try {
            const entrada = await this.solicitarNIP(perfilId);
            if (!entrada) return;
            if (entrada.nipTemporal && !await this._reemplazarNIPTemporal(perfil, entrada.nip)) return;
        } finally {
            this._solicitandoPerfil = false;
        }

        this.usuariosManager.establecerUsuarioActual(perfil);
        this._iniciarSesionDePerfil(perfil);
    }

    /** Pasos comunes al entrar a la app (con NIP o directo) */
    _iniciarSesionDePerfil(perfil) {
        this.auditoriaManager.registrar('SESION_INICIO', { perfil: perfil.nombre, rol: perfil.rol }, perfil);

        if (this.datosInicializados) {
            this.datosInicializados = false;
            this.ventasManager.vaciarCarrito();
        }

        window.mostrarApp();
    }

    actualizarMenuSegunPermisos() {
        document.querySelectorAll('.menu-item').forEach(item => {
            const seccion = item.dataset.section;
            item.style.display = this.usuariosManager.tienePermiso(seccion) ? 'flex' : 'none';
        });
    }

    /**
     * Botones y formularios fijos del HTML que el perfil no puede usar (P-09).
     * Lo que se dibuja en listas lo decide cada pantalla al dibujarse.
     */
    aplicarPermisosEnPantalla() {
        const um = this.usuariosManager;
        const mostrar = (elemento, visible) => elemento?.classList.toggle('hidden', !visible);
        const porId = id => document.getElementById(id);
        mostrar(porId('headerRegistrarProducto')?.closest('.collapsible-form-card'), um.tienePermiso('productos_crear'));
        mostrar(porId('headerRegistrarProveedor')?.closest('.collapsible-form-card'), um.tienePermiso('proveedores_crear'));
        mostrar(porId('btnLlegoMercancia'),    um.tienePermiso('mercancia_recibir'));
        mostrar(porId('btnCodigosEtiquetas'),  um.tienePermiso('productos_crear'));
        mostrar(porId('btnCargarPaquete'),     um.esAdministrador());
        mostrar(porId('formCatalogoProducto'), um.tienePermiso('proveedores_editar'));
        mostrar(porId('btnCrearPedidoDesdeDetalle'), um.tienePermiso('pedidos_gestionar'));
        mostrar(porId('btnDevolverTicket'),    um.tienePermiso('ventas_devolver'));
        mostrar(porId('seccionColores'),       um.tienePermiso('configuracion_colores'));
        const modoOscuro = porId('toggleModoOscuro');
        if (modoOscuro) modoOscuro.disabled = !um.tienePermiso('configuracion_colores');
        this._actualizarBotonTarjeta();
    }

    /** Sin el complemento el botón se oculta, salvo que haya un cobro que terminar */
    _actualizarBotonTarjeta() {
        document.getElementById('btnCobrarTarjeta')?.classList.toggle('hidden',
            !this.usuariosManager.puedeCobrarConTarjeta() && !this._cobro);
    }

    /**
     * P-04: el administrador cambió, pausó o eliminó perfiles desde otro equipo.
     * Con un cobro o una venta a medias se espera a que termine.
     */
    async _alCambiarPerfiles(cambio) {
        if (cambio.tipo === 'lista') {
            if (this.usuariosManager.esAdministrador()) this.cargarListaUsuarios();
            return;
        }
        if (this._cobro || this._guardandoVenta) {
            const previo = this._cambioDePerfil;
            this._cambioDePerfil = previo && cambio.tipo === 'permisos'
                ? { ...cambio, perdidos: [...(previo.perdidos || []), ...cambio.perdidos], dejoDeSerAdmin: previo.dejoDeSerAdmin || cambio.dejoDeSerAdmin }
                : cambio;
            return;
        }
        if (cambio.tipo === 'sin-acceso') {
            this.usuariosManager.detenerEscucha();
            this._cerrarVentanas();
            this.usuariosManager.exigirNIPEnEsteEquipo();
            await this.cambiarPerfil();
            this.uiManager.alertaModal(cambio.motivo === 'pausado'
                ? 'Este perfil quedó en pausa por el plan de la cuenta. Elige otro perfil para continuar.'
                : 'Un administrador eliminó este perfil. Elige otro perfil para continuar.',
                { tipo: 'advertencia', titulo: 'Sesión terminada' });
            return;
        }

        // Una ventana abierta puede ser justo de lo que se quitó
        if (cambio.perdidos.length > 0 || cambio.dejoDeSerAdmin) this._cerrarVentanas();
        this.actualizarMenuSegunPermisos();
        this.aplicarPermisosEnPantalla();
        this.aplicarAjusteFiado();
        this.actualizarInfoUsuarioEnConfiguracion();
        this.actualizarDashboard();
        this.actualizarVistaProductos();
        this.actualizarVistaProveedores();
        this.actualizarVistaPedidos();
        const actual = this.uiManager.currentSection;
        if (!this.usuariosManager.tienePermiso(actual)) this._navegarA(this._primeraSeccion());
        else if (actual === 'reportes') this.mostrarOpcionesReporte();
        this.uiManager.info('Un administrador cambió los permisos de tu perfil. Ya están aplicados.', { titulo: 'Tus permisos cambiaron', duracion: 9000 });
    }

    /** Aplica el cambio de perfil que esperaba a que terminara la venta o el cobro */
    _aplicarCambioDePerfilPendiente() {
        if (!this._cambioDePerfil || this._cobro || this._guardandoVenta) return;
        const cambio = this._cambioDePerfil;
        this._cambioDePerfil = null;
        this._alCambiarPerfiles(cambio);
    }

    _cerrarVentanas() {
        document.querySelectorAll('.modal-overlay[id]').forEach(m => {
            if (m.style.display === 'flex') this.cerrarModal(m.id);
        });
    }

    _primeraSeccion() {
        return SECCIONES.find(sec => this.usuariosManager.tienePermiso(sec)) || 'configuracion';
    }

    // ============================================================
    // MODALES GENERALES
    // ============================================================
    inicializarModales() {
        const modales = [
            { id: 'modalEditarProducto',  cerrarId: 'cerrarModalEditarProducto' },
            { id: 'modalEditarProveedor', cerrarId: 'cerrarModalEditarProveedor' },
            { id: 'modalSiguienteVisita', cerrarId: 'cerrarModalSiguienteVisita' },
            { id: 'modalTerminal',        cerrarId: 'btnCerrarModalTerminal' },
            { id: 'modalDetalleProveedor', cerrarId: 'cerrarModalDetalleProveedor' },
            { id: 'modalPedidoCatalogo',   cerrarId: 'cerrarModalPedidoCatalogo' },
            { id: 'modalRecepcionPedido',  cerrarId: 'cerrarModalRecepcionPedido' },
            { id: 'modalLlegada',          cerrarId: 'cerrarModalLlegada' }
        ];
        // La ventana del cobro con tarjeta tiene su propio cierre: cancela la orden en la terminal
        document.getElementById('btnCerrarModalTarjeta')?.addEventListener('click', () => this._cancelarCobroTarjeta());
        document.getElementById('modalCobrarTarjeta')?.addEventListener('click', (e) => {
            if (e.target.id === 'modalCobrarTarjeta') this._cancelarCobroTarjeta();
        });
        document.getElementById('btnCancelarTerminal')?.addEventListener('click', () => this.cerrarModal('modalTerminal'));

        modales.forEach(({ id, cerrarId }) => {
            const modal     = document.getElementById(id);
            const btnCerrar = document.getElementById(cerrarId);
            if (btnCerrar) btnCerrar.addEventListener('click', () => this.cerrarModal(id));
            if (modal) modal.addEventListener('click', (e) => { if (e.target === modal) this.cerrarModal(id); });
        });

        document.getElementById('btnCancelarSiguienteVisita')
            ?.addEventListener('click', () => this.cerrarModal('modalSiguienteVisita'));
    }

    cerrarModal(modalId) {
        const modal = document.getElementById(modalId);
        if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
    }

    abrirModal(modalId) {
        const modal = document.getElementById(modalId);
        if (modal) { modal.classList.remove('hidden'); modal.style.display = 'flex'; }
    }

    // ============================================================
    // MENÚ PRINCIPAL
    // ============================================================
    renderizarMenu() {
        const menuContainer = document.getElementById('mainMenu');
        this.uiManager.renderizarMenu(menuContainer);
        menuContainer.addEventListener('click', (e) => {
            const menuItem = e.target.closest('.menu-item');
            if (menuItem) this._navegarA(menuItem.dataset.section);
        });
        // C-21: las opciones del menú también se activan con teclado (Enter o Espacio)
        menuContainer.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const menuItem = e.target.closest('.menu-item');
            if (menuItem) { e.preventDefault(); this._navegarA(menuItem.dataset.section); }
        });
        document.getElementById('statsGrid').addEventListener('click', (e) => {
            const statCard = e.target.closest('.stat-card');
            // C-11: pasar por _navegarA para que la sección (p. ej. Reportes) se genere
            if (statCard?.dataset.section) this._navegarA(statCard.dataset.section);
        });
        // C-21: las tarjetas de estadística navegables también responden al teclado
        document.getElementById('statsGrid').addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const statCard = e.target.closest('.stat-card');
            if (statCard?.dataset.section) { e.preventDefault(); this._navegarA(statCard.dataset.section); }
        });
        // C-23: el botón «Atrás» vuelve a la sección anterior en lugar de salir
        if (!this._popstateListo) {
            this._popstateListo = true;
            window.addEventListener('popstate', (e) => {
                const seccion = e.state?.saikiteckSeccion;
                // Sin perfil elegido (pantalla de perfiles) no hay sección a la cual volver
                if (seccion && this.usuariosManager.obtenerUsuarioActual()) this._navegarA(seccion, { push: false });
            });
        }
    }

    _navegarA(seccion, opciones = {}) {
        const previa = this.uiManager.currentSection;
        this.uiManager.mostrarSeccion(seccion);
        if (this.uiManager.currentSection !== seccion) return; // sin permiso
        // Registrar la navegación en el historial del navegador (no al volver con «Atrás»)
        if (opciones.push !== false && seccion !== previa) {
            try { history.pushState({ saikiteckSeccion: seccion }, ''); } catch { /* sin historial */ }
        }
        if (seccion === 'dashboard')      this.actualizarDashboard();
        if (seccion === 'reportes')       this.mostrarOpcionesReporte();
        if (seccion === 'administracion') this._activarAdminPanel();
        else                               this.adminPanelManager?.desactivar();
        if (seccion === 'saikiteck')        this.panelSaikiTeck.abrir();
        if (seccion === 'configuracion')  this._actualizarVistaTerminales();
        if (seccion === 'proveedores')    this.actualizarVistaPedidos();
    }

    async _activarAdminPanel() {
        if (!this.usuariosManager.tienePermiso('administracion')) return;
        if (!this.adminPanelManager) {
            this.adminPanelManager = new AdminPanelManager(this.auditoriaManager, this.usuariosManager);
        }
        await this.adminPanelManager.activar();
    }

    /** C-15: el administrador recalcula el resumen de un día antiguo */
    async recalcularDiaTotales() {
        if (!this.usuariosManager.tienePermiso('administracion')) {
            this.uiManager.advertencia('Solo un administrador puede recalcular un día.');
            return;
        }
        const auth = await this.usuariosManager.asegurarAdministrador?.('recalcular totales de un día');
        if (auth && !auth.ok) { this.uiManager.advertencia(auth.message); return; }
        const dia = await this.uiManager.prompt(
            'Recalcula el resumen de ese día releyendo sus tickets. Útil si una venta llegó tarde.',
            '', { titulo: 'Recalcular día', etiqueta: 'Día (AAAA-MM-DD)', placeholder: '2026-11-15' });
        if (!dia) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dia.trim())) {
            this.uiManager.advertencia('Indica un día válido con el formato AAAA-MM-DD.');
            return;
        }
        const r = await this.totalesManager.recalcularDia(dia.trim());
        if (r.success) {
            this.uiManager.exito(`Día ${r.dia} recalculado (${r.tickets} ticket(s), $${(r.totales?.totalVentas || 0).toFixed(2)}).`);
        } else {
            this.uiManager.error(r.message || 'No se pudo recalcular el día.');
        }
    }

    inicializarEventListeners() {
        this.inicializarProductos();
        this.inicializarVentas();
        this.cajaUI.inicializar();
        this.inicializarAltaRapida();
        this.inicializarLlegada();
        this.inicializarCodigos();
        this.inicializarPaquetes();
        this.panelSaikiTeck.inicializar();
        for (const id of ['btnCambiarMiNIP', 'btnCambiarMiNIPPanel']) {
            document.getElementById(id)?.addEventListener('click', () => this.cambiarMiNIP());
        }
        document.getElementById('btnActivarLicencia')?.addEventListener('click', () => this.activarLicencia());
        this.inicializarProveedores();
        this.inicializarReportes();
        this.inicializarTerminales();
    }

    // ============================================================
    // PRODUCTOS
    // ============================================================
    inicializarProductos() {
        document.getElementById('formProducto').addEventListener('submit', (e) => {
            e.preventDefault();
            this.registrarProducto();
        });

        document.getElementById('esGranel')?.addEventListener('change', () => this._toggleCamposGranel());
        document.getElementById('editEsGranel')?.addEventListener('change', () => this._toggleCamposEditarGranel());
        document.getElementById('buscarProducto').addEventListener('input', () => this.actualizarVistaProductos());
        document.getElementById('ordenarStock').addEventListener('change',  () => this.actualizarVistaProductos());
        document.getElementById('btnDescargarAlmacen').addEventListener('click', () => this.productosManager.descargarArchivoAlmacen());
        document.getElementById('btnDescargarAlmacenCSV')?.addEventListener('click', () => this.productosManager.descargarInventarioCSV());

        document.getElementById('tablaProductos').addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            const { accion, id } = btn.dataset;
            if (accion === 'ver-mas-productos') {
                this._productosVisibles = (this._productosVisibles || 100) + 100;
                this.actualizarVistaProductos();
                return;
            }
            if (accion === 'editar')   this.mostrarModalEditarProducto(id);
            if (accion === 'eliminar') this.eliminarProducto(id);
            if (accion === 'baja')     this.cajaUI.abrirBaja(id);
        });

        document.getElementById('formEditarProducto').addEventListener('submit', (e) => {
            e.preventDefault();
            this.guardarEdicionProducto();
        });
    }

    _toggleCamposGranel() {
        const esGranel     = document.getElementById('esGranel').checked;
        const grupoKilos   = document.getElementById('grupoKilos');
        const grupoKilosPV = document.getElementById('grupoPrecioVentaKilo');
        const labelStock   = document.getElementById('labelStock');
        const labelPrecioV = document.getElementById('labelPrecioVenta');

        if (esGranel) {
            grupoKilos?.classList.remove('hidden');
            grupoKilosPV?.classList.remove('hidden');
            if (labelStock)   labelStock.textContent   = 'Kilos disponibles (opcional)';
            const labelMin = document.getElementById('labelStockMinimo');
            if (labelMin) labelMin.textContent = 'Mínimo en kg (opcional)';
            if (labelPrecioV) labelPrecioV.textContent = 'Precio por kilo (Venta) *';
        } else {
            grupoKilos?.classList.add('hidden');
            grupoKilosPV?.classList.add('hidden');
            if (labelStock)   labelStock.textContent   = 'Stock (opcional)';
            const labelMin = document.getElementById('labelStockMinimo');
            if (labelMin) labelMin.textContent = 'Mínimo (opcional)';
            if (labelPrecioV) labelPrecioV.textContent = 'Precio de Venta *';
        }
    }

    _toggleCamposEditarGranel() {
        const esGranel        = document.getElementById('editEsGranel').checked;
        const labelEditStock  = document.getElementById('labelEditStock');
        const labelEditPrecioV = document.getElementById('labelEditPrecioVenta');
        if (esGranel) {
            if (labelEditStock)   labelEditStock.textContent   = 'Kilos disponibles';
            if (labelEditPrecioV) labelEditPrecioV.textContent = 'Precio por kilo (Venta)';
        } else {
            if (labelEditStock)   labelEditStock.textContent   = 'Stock';
            if (labelEditPrecioV) labelEditPrecioV.textContent = 'Precio de Venta';
        }
    }

    async registrarProducto() {
        if (!this.usuariosManager.tienePermiso('productos_crear')) {
            this.uiManager.advertencia('No tienes permiso para crear productos');
            return;
        }
        const esGranel = document.getElementById('esGranel')?.checked || false;
        const producto = {
            clave:        document.getElementById('clave').value,
            nombre:       document.getElementById('nombre').value,
            precioCompra: document.getElementById('precioCompra').value,
            precioVenta:  document.getElementById('precioVenta').value,
            stock:        document.getElementById('stock').value,
            stockMinimo:  document.getElementById('stockMinimo')?.value ?? '',
            esGranel
        };
        const resultado = await this.productosManager.agregar(producto);
        if (resultado.enProceso) return;
        if (resultado.success) {
            this.uiManager.mostrarMensaje('mensajeProductos',
                `✓ ${resultado.message}${resultado.claveAutomatica ? ` — código asignado: ${resultado.clave}` : ''}`, 'success');
            this.uiManager.limpiarFormulario(document.getElementById('formProducto'));
            if (document.getElementById('esGranel')) document.getElementById('esGranel').checked = false;
            this._toggleCamposGranel();
            const body   = document.getElementById('bodyRegistrarProducto');
            const header = document.getElementById('headerRegistrarProducto');
            const icon   = header?.querySelector('.collapsible-toggle-icon');
            body?.classList.remove('open');
            header?.classList.remove('open');
            icon?.classList.remove('open');
        } else {
            // El aviso flotante se ve siempre: el de #mensajeProductos queda debajo del formulario
            this.uiManager.error(resultado.message);
            if (resultado.claveEnUso) {
                const campo = document.getElementById('clave');
                campo?.focus();
                campo?.select();
            }
        }
    }

    mostrarModalEditarProducto(id) {
        if (!this.usuariosManager.tienePermiso('productos_editar')) {
            this.uiManager.advertencia('No tienes permiso para editar productos');
            return;
        }
        const producto = this.productosManager.obtenerPorId(id);
        if (!producto) return;
        this._productoEnEdicion = { ...producto };
        document.getElementById('editProductoId').value   = producto.id;
        document.getElementById('editClave').value        = producto.clave;
        document.getElementById('editNombre').value       = producto.nombre;
        document.getElementById('editPrecioCompra').value = producto.precioCompra;
        const conCostos = veCostos();
        document.getElementById('grupoEditPrecioCompra').classList.toggle('hidden', !conCostos);
        document.getElementById('editPrecioCompra').required = conCostos;
        document.getElementById('editPrecioVenta').value  = producto.precioVenta;
        document.getElementById('editStock').value        = producto.stock;
        document.getElementById('editStockMinimo').value  = producto.stockMinimo ?? '';
        const chkEditGranel = document.getElementById('editEsGranel');
        if (chkEditGranel) {
            chkEditGranel.checked = producto.esGranel || false;
            this._toggleCamposEditarGranel();
        }
        this.abrirModal('modalEditarProducto');
    }

    async guardarEdicionProducto() {
        const productoId = document.getElementById('editProductoId').value;
        const esGranel   = document.getElementById('editEsGranel')?.checked || false;
        const datos = {
            clave:        document.getElementById('editClave').value,
            nombre:       document.getElementById('editNombre').value,
            // Quien no ve costos tampoco los cambia
            ...(veCostos() && { precioCompra: document.getElementById('editPrecioCompra').value }),
            precioVenta:  document.getElementById('editPrecioVenta').value,
            stock:        document.getElementById('editStock').value,
            stockMinimo:  document.getElementById('editStockMinimo').value,
            esGranel
        };
        const original  = this._productoEnEdicion?.id === productoId ? this._productoEnEdicion : null;
        const resultado = await this.productosManager.actualizar(productoId, datos, original);
        if (resultado.enProceso) return;
        if (resultado.success) {
            this.cerrarModal('modalEditarProducto');
            this.uiManager.exito('Producto actualizado exitosamente. Los Catálogos y Listas Frecuentes muestran el nombre y precio nuevos; los pedidos ya creados conservan los que tenían.');
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    async eliminarProducto(id) {
        if (!this.usuariosManager.tienePermiso('productos_eliminar')) {
            this.uiManager.advertencia('No tienes permiso para eliminar productos');
            return;
        }
        if (await this.uiManager.confirmar('¿Eliminar este producto?', {
            tipo: 'peligro', titulo: 'Eliminar producto', textoAceptar: 'Eliminar'
        })) {
            const resultado = await this.productosManager.eliminar(id);
            if (!resultado.success && !resultado.enProceso) this.uiManager.error(resultado.message);
        }
    }

    actualizarVistaProductos() {
        const busqueda = document.getElementById('buscarProducto').value;
        const ordenar  = document.getElementById('ordenarStock').value;
        let productos  = this.productosManager.buscar(busqueda);
        productos      = ordenar ? this.productosManager.ordenar(ordenar, productos) : productos;
        // Una búsqueda o un orden nuevos vuelven a empezar por los primeros renglones
        const llave = `${busqueda}|${ordenar}`;
        if (llave !== this._llaveListaProductos) { this._llaveListaProductos = llave; this._productosVisibles = 100; }
        const tbody    = document.querySelector('#tablaProductos tbody');
        // Productos bajo su mínimo (fijado o calculado con las ventas): se marcan en la tabla
        const idsPorPedir = new Set(this.dashboardManager.obtenerPorPedir()
            .grupos.flatMap(g => g.items.map(it => it.producto.id)));
        this.uiManager.renderizarTablaProductos(productos, tbody, idsPorPedir, this._productosVisibles || 100);
    }

    // ============================================================
    // VENTAS
    // ============================================================
    inicializarVentas() {
        // ── Un solo cuadro para código o nombre (UX-01, UX-02, UX-03) ──
        this._buscadorVenta = this._crearBuscadorProductos({
            inputId:    'buscarVenta',
            listaId:    'sugerenciasVenta',
            cantidadExtra: () => {
                const n = Math.floor(leerNumero(document.getElementById('cantidadVenta')?.value));
                return n >= 1 ? n : 1;
            },
            alElegir:       (producto, cantidad) => this._elegirProductoVenta(producto, cantidad),
            alNoRegistrado: (codigo, cantidad)   => this._mostrarNoRegistrado(codigo, cantidad),
            alSinResultados:(termino)            => this._mostrarAvisoVenta(`No hay productos que coincidan con «${esc(termino)}».`),
            alEnterVacio:   () => this._enterSinTexto()
        });

        const campoBuscar = document.getElementById('buscarVenta');
        campoBuscar.addEventListener('input', () => {
            // Escribir de nuevo descarta avisos y el resultado del cobro anterior
            document.getElementById('infoProductoVenta').innerHTML = '';
        });

        // Cantidad: Enter aplica lo escrito (o vuelve al buscador); «×N» lleva el foco ahí
        const campoCantidad = document.getElementById('cantidadVenta');
        campoCantidad.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (campoBuscar.value.trim()) this._buscadorVenta.ejecutar();
            else campoBuscar.focus();
        });
        document.getElementById('btnMultiplicarVenta')?.addEventListener('click', () => {
            campoCantidad.focus();
            campoCantidad.select();
        });

        // «No registrado» → «Registrar ahora»
        document.getElementById('infoProductoVenta').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-accion="registrar-ahora"]');
            if (btn) this.abrirAltaRapida({ codigo: btn.dataset.codigo, contexto: 'venta', cantidad: Number(btn.dataset.cantidad) || 1 });
        });

        // ── Granel ──
        document.getElementById('btnAgregarGranel')?.addEventListener('click', () => this._confirmarGranel());
        document.getElementById('btnCancelarGranel')?.addEventListener('click', () => this._cerrarGranel());
        this._inicializarGranelListeners();

        // ── Cobro (UX-04): billetes, exacto, Enter cobra ──
        const pago = document.getElementById('pagoCliente');
        pago.addEventListener('input', () => this.calcularCambio());
        // El lector de códigos "teclea" muy rápido y termina con Enter. Si el foco
        // quedó en «Pago», esa ráfaga no debe cobrar: se detecta por el ritmo y se
        // reenvía al buscador (C-03). Un escaneo son muchas teclas con < 45 ms entre
        // sí; nadie teclea 8 dígitos a esa velocidad.
        let rafagaPago = { ultimo: 0, largo: 0, rapida: false };
        const ahoraMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        pago.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const esEscaneo = rafagaPago.rapida && rafagaPago.largo >= 8
                    && (ahoraMs() - rafagaPago.ultimo) < 200;
                rafagaPago = { ultimo: 0, largo: 0, rapida: false };
                if (esEscaneo) { this._reenviarEscaneoDesdePago(pago); return; }
                if (!pago.value) this.establecerPagoExacto();
                this.finalizarVenta();
                return;
            }
            if (e.key.length === 1) {
                const t = ahoraMs();
                if (rafagaPago.largo === 0 || t - rafagaPago.ultimo > 45) {
                    rafagaPago = { ultimo: t, largo: 1, rapida: true };
                } else {
                    rafagaPago.largo += 1;
                    rafagaPago.ultimo = t;
                }
            }
        });
        document.getElementById('billetesVenta')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-billete]');
            if (!btn) return;
            this.establecerPagoConBillete(Number(btn.dataset.billete));
        });
        document.getElementById('btnPagoExacto').addEventListener('click',     () => this.establecerPagoExacto());
        document.getElementById('btnFinalizarVenta').addEventListener('click', () => this.finalizarVenta());
        document.getElementById('btnCobrarTarjeta')?.addEventListener('click', () => this.abrirModalCobrarTarjeta());
        document.getElementById('btnCobrarFiado')?.addEventListener('click', () => this.cobrarAFiado());
        document.getElementById('btnTicketUltimaVenta')?.addEventListener('click', () => {
            if (this._ultimaVenta) this.ventasManager.descargarTicket(this._ultimaVenta.venta, this._ultimaVenta.ticket);
        });

        // ── Ventas en espera (UX-05) ──
        document.getElementById('btnPonerEnEspera')?.addEventListener('click', () => this.ponerVentaEnEspera());
        document.getElementById('listaEspera')?.addEventListener('click', (e) => this._clicEnEspera(e));
        // Botones de cada renglón del carrito (W-09: sin acciones escritas dentro del HTML)
        document.getElementById('listaVenta')?.addEventListener('click', (e) => {
            const boton = e.target.closest('[data-carrito]');
            if (!boton) return;
            const indice = Number(boton.dataset.indice);
            const acciones = {
                editar: () => this.editarGranelCarrito(indice), quitar: () => this.eliminarDelCarrito(indice),
                menos: () => this.disminuirCantidadCarrito(indice), mas: () => this.aumentarCantidadCarrito(indice)
            };
            acciones[boton.dataset.carrito]?.();
        });

        // C-05: si otra pestaña cambia el carrito, esta lo adopta en lugar de
        // mantener una copia que se cobraría por separado. No se interrumpe un
        // cobro con tarjeta en curso.
        if (!this._storageCarritoListo) {
            this._storageCarritoListo = true;
            window.addEventListener('storage', (e) => {
                if (!e.key || !e.key.startsWith('saiteck.carrito.')) return;
                if (this._cobro) return;
                const uid = window.currentUser?.uid;
                if (uid && e.key !== `saiteck.carrito.${uid}`) return;
                if (this.ventasManager.adoptarCarritoDeAlmacen()) {
                    this.actualizarVistaVentaActual();
                }
            });
        }
    }

    /**
     * Cuadro de búsqueda con sugerencias, reutilizable (venta y «Llegó mercancía»).
     * El lector de códigos "teclea" el código y pulsa Enter: eso agrega solo.
     *
     * @param {object} cfg
     * @param {string} cfg.inputId / cfg.listaId  elementos del cuadro y de la lista
     * @param {() => number} cfg.cantidadExtra    cantidad del campo «×N» (1 por defecto)
     * @param {(producto, cantidad) => boolean|void} cfg.alElegir   false si no se agregó
     * @param {(codigo, cantidad) => void} [cfg.alNoRegistrado]
     * @param {(termino) => void} [cfg.alSinResultados]
     * @param {() => void} [cfg.alEnterVacio]
     */
    _crearBuscadorProductos(cfg) {
        const input = document.getElementById(cfg.inputId);
        const lista = document.getElementById(cfg.listaId);
        let sugerencias = [];
        let activa = -1;

        const ocultar = () => {
            sugerencias = []; activa = -1;
            lista.classList.add('hidden');
            lista.innerHTML = '';
            input.setAttribute('aria-expanded', 'false');
        };
        const marcar = () => {
            [...lista.children].forEach((li, i) => li.classList.toggle('is-activa', i === activa));
            lista.children[activa]?.scrollIntoView?.({ block: 'nearest' });
        };
        const mostrar = () => {
            const { termino } = interpretarEntrada(input.value);
            sugerencias = termino ? this.productosManager.buscarSugerencias(termino) : [];
            activa = -1;
            if (sugerencias.length === 0) { ocultar(); return; }
            lista.innerHTML = sugerencias.map((p, i) => {
                const stock = stockVisible(p);
                const precio = p.esGranel ? `$${p.precioVenta.toFixed(2)}/kg` : `$${p.precioVenta.toFixed(2)}`;
                return `<li class="sugerencia-item" role="option" data-indice="${i}">
                    <span class="sugerencia-nombre">${esc(p.nombre)}${p.esGranel ? ' ⚖' : ''}</span>
                    <span class="sugerencia-meta">${esc(p.clave)} · ${precio}${llevaInventario() ? ` · stock ${p.esGranel ? stock.toFixed(2) : stock}` : ''}</span>
                </li>`;
            }).join('');
            lista.classList.remove('hidden');
            input.setAttribute('aria-expanded', 'true');
        };

        const elegir = (producto, textoOriginal) => {
            const { cantidad, explicita } = interpretarEntrada(textoOriginal);
            ocultar();
            input.value = '';
            return cfg.alElegir(producto, explicita ? cantidad : cfg.cantidadExtra());
        };

        const ejecutar = () => {
            const texto = input.value;
            if (!texto.trim()) { cfg.alEnterVacio?.(); return; }

            // Sugerencia resaltada con las flechas: gana sobre lo demás
            if (activa >= 0 && sugerencias[activa]) { elegir(sugerencias[activa], texto); return; }

            const r = this.ventasManager.resolverEntrada(texto);
            const { cantidad, explicita } = interpretarEntrada(texto);
            const cant = explicita ? cantidad : cfg.cantidadExtra();
            switch (r.tipo) {
                case 'agregar':
                case 'granel':
                    elegir(r.producto, texto); break;
                case 'sugerencias':
                    // Varias coincidencias: Enter toma la mejor (la primera de la lista)
                    elegir(r.sugerencias[0], texto); break;
                case 'no-registrado':
                    ocultar();
                    cfg.alNoRegistrado?.(r.codigo, cant); break;
                case 'sin-resultados':
                    ocultar();
                    cfg.alSinResultados?.(r.termino); break;
            }
        };

        // Cámara: solo el código exacto; una lectura parcial no debe agregar un producto parecido
        const escanear = (codigo) => {
            const producto = this.productosManager.obtenerPorClave(codigo);
            if (!producto) { cfg.alNoRegistrado?.(codigo, cfg.cantidadExtra()); return { producto: null, agregado: false }; }
            return { producto, agregado: elegir(producto, '') !== false };
        };

        input.addEventListener('input', mostrar);
        input.addEventListener('focus', () => { if (input.value.trim()) mostrar(); });
        input.addEventListener('blur',  () => setTimeout(ocultar, 150));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown' && sugerencias.length) {
                e.preventDefault(); activa = (activa + 1) % sugerencias.length; marcar();
            } else if (e.key === 'ArrowUp' && sugerencias.length) {
                e.preventDefault(); activa = activa <= 0 ? sugerencias.length - 1 : activa - 1; marcar();
            } else if (e.key === 'Escape') {
                ocultar();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                ejecutar();
            }
        });
        // mousedown (no click): se dispara antes del blur que oculta la lista
        lista.addEventListener('mousedown', (e) => {
            const li = e.target.closest('[data-indice]');
            if (!li) return;
            e.preventDefault();
            const producto = sugerencias[Number(li.dataset.indice)];
            if (producto) elegir(producto, input.value);
        });

        return { ejecutar, escanear, ocultar, enfocar: () => input.focus() };
    }

    _inicializarGranelListeners() {
        const granelPrecio = document.getElementById('granelPrecio');
        const granelGramos = document.getElementById('granelGramos');

        if (granelPrecio) {
            granelPrecio.addEventListener('input', () => {
                if (!this.productoSeleccionado?.esGranel) return;
                const precio     = parseFloat(granelPrecio.value) || 0;
                const precioKilo = this.productoSeleccionado.precioVenta;
                const gramos     = precioKilo > 0 ? (precio / precioKilo) * 1000 : 0;
                if (precio > 0 && granelGramos) granelGramos.value = gramos.toFixed(1);
            });
            granelPrecio.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); this._confirmarGranel(); }
                if (e.key === 'Escape') this._cerrarGranel();
            });
        }

        if (granelGramos) {
            granelGramos.addEventListener('input', () => {
                if (!this.productoSeleccionado?.esGranel) return;
                const gramos     = parseFloat(granelGramos.value) || 0;
                const precioKilo = this.productoSeleccionado.precioVenta;
                const precio     = (gramos / 1000) * precioKilo;
                if (gramos > 0 && granelPrecio) granelPrecio.value = precio.toFixed(2);
            });
            granelGramos.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); this._confirmarGranel(); }
                if (e.key === 'Escape') this._cerrarGranel();
            });
        }
    }

    /** Ya no hay lista desplegable: se conserva el nombre porque el resto del código lo llama */
    actualizarSelectVentas() {
        this._refrescarAvisoStockVenta();
    }

    _mostrarAvisoVenta(html, tipo = 'warning') {
        const contenedor = document.getElementById('infoProductoVenta');
        if (contenedor) contenedor.innerHTML = `<div class="info-panel is-${tipo}">${html}</div>`;
    }

    _refrescarAvisoStockVenta() { /* el aviso de stock se muestra al elegir el producto */ }

    /** Elegir un producto (lector, Enter, sugerencia): agrega directo; el granel pide peso */
    _elegirProductoVenta(producto, cantidad) {
        const vigente = (producto.id && this.productosManager.obtenerPorId(producto.id)) || producto;
        if (vigente.esGranel) {
            this.escanerManager.cerrar(); // falta escribir el peso
            this._pedirGranel(vigente);
            return;
        }
        return this._agregarProductoEnVenta(vigente, { cantidad });
    }

    _agregarProductoEnVenta(producto, opciones) {
        const resultado = this.ventasManager.agregarConValidacion(producto, opciones);
        if (!resultado.success) {
            this.uiManager.advertencia(resultado.message);
            document.getElementById('buscarVenta')?.focus();
            return false;
        }
        this._ocultarResultadoCobro();
        const campoCantidad = document.getElementById('cantidadVenta');
        if (campoCantidad) campoCantidad.value = 1;
        document.getElementById('infoProductoVenta').innerHTML = '';

        // Aviso discreto si lo vendido supera las existencias registradas (K-02)
        const stock = stockVisible(producto);
        if (llevaInventario() && this.ventasManager.permiteSinExistencias() && !producto.esGranel &&
            this.ventasManager.obtenerStockEnCarrito(producto.clave) > stock) {
            this._mostrarAvisoVenta(`⚠ «${esc(producto.nombre)}» no tiene existencias registradas: se vende y queda <strong>por conciliar</strong>.`);
        }
        this.actualizarVistaVentaActual();
        document.getElementById('buscarVenta')?.focus();
        return true;
    }

    // ── Granel ──
    _pedirGranel(producto, edicion = null) {
        this.productoSeleccionado = producto;
        // edicion = { item, gramos, precio } cuando se corrige un renglón ya agregado
        this._granelEditando = edicion ? edicion.item : null;
        const grupo = document.getElementById('granelVentaGroup');
        document.getElementById('granelVentaTitulo').textContent =
            `${producto.nombre} — $${producto.precioVenta.toFixed(2)}/kg`;
        document.getElementById('granelPrecio').value = edicion ? Number(edicion.precio).toFixed(2) : '';
        const gramos = document.getElementById('granelGramos');
        gramos.value = edicion ? String(edicion.gramos) : '';
        const boton = document.getElementById('btnAgregarGranel');
        if (boton) boton.textContent = edicion ? 'Guardar cambio (Enter)' : 'Agregar (Enter)';
        grupo.style.display = 'block';
        gramos.focus();
        if (edicion) gramos.select();
    }

    /** Corrige gramos o precio de un producto a granel que ya está en la venta */
    editarGranelCarrito(index) {
        const item = this.ventasManager.obtenerVentaActual()[index];
        if (!item?.esGranel) return;
        if (this.ventasManager.carritoBloqueado()) {
            this.uiManager.advertencia('Hay un cobro con tarjeta en curso. Termínalo o cancélalo antes de cambiar la venta.');
            return;
        }
        const vigente = (item.producto.id && this.productosManager.obtenerPorId(item.producto.id)) || item.producto;
        this._pedirGranel(vigente, { item, gramos: item.gramos, precio: item.subtotal });
        document.getElementById('granelVentaTitulo').textContent =
            `Editar ${vigente.nombre} — $${Number(vigente.precioVenta).toFixed(2)}/kg`;
    }

    _cerrarGranel() {
        this.productoSeleccionado = null;
        this._granelEditando = null;
        const grupo = document.getElementById('granelVentaGroup');
        if (grupo) grupo.style.display = 'none';
        document.getElementById('buscarVenta')?.focus();
    }

    _confirmarGranel() {
        const producto = this.productoSeleccionado;
        if (!producto) return;
        if (this._granelEditando != null) {
            // Se busca por el renglón mismo: si la venta cambió mientras tanto, el índice ya no sirve
            const indice = this.ventasManager.obtenerVentaActual().indexOf(this._granelEditando);
            const r = this.ventasManager.editarItemGranel(indice, {
                gramos: document.getElementById('granelGramos').value,
                precio: document.getElementById('granelPrecio').value
            });
            if (!r.success) { this.uiManager.advertencia(r.message); return; }
            this.actualizarVistaVentaActual();
            this._cerrarGranel();
            return;
        }
        const vigente = (producto.id && this.productosManager.obtenerPorId(producto.id)) || producto;
        const ok = this._agregarProductoEnVenta(vigente, {
            gramos: document.getElementById('granelGramos').value,
            precio: document.getElementById('granelPrecio').value
        });
        if (ok) this._cerrarGranel();
    }

    // ── Código desconocido (UX-03) ──
    _mostrarNoRegistrado(codigo, cantidad) {
        const contenedor = document.getElementById('infoProductoVenta');
        const puede = this.usuariosManager.tienePermiso('productos_crear');
        contenedor.innerHTML = `
            <div class="aviso-no-registrado">
                <span>❓ El código <strong>${esc(codigo)}</strong> no está registrado.</span>
                ${puede ? `<button type="button" class="btn btn-primary btn-sm" data-accion="registrar-ahora"
                        data-codigo="${esc(codigo)}" data-cantidad="${esc(cantidad)}">➕ Registrar ahora</button>` : ''}
            </div>`;
        document.getElementById('buscarVenta')?.focus();
    }

    /** Una ráfaga del lector cayó en el campo de pago: mándala al buscador (C-03) */
    _reenviarEscaneoDesdePago(campoPago) {
        const codigo = String(campoPago.value || '').trim();
        campoPago.value = '';
        this.calcularCambio();
        const buscar = document.getElementById('buscarVenta');
        if (buscar) { buscar.value = codigo; buscar.focus(); }
        if (codigo) this._buscadorVenta?.ejecutar();
    }

    /** Enter con el cuadro vacío: cobrar (si ya hay pago) o ir al pago */
    _enterSinTexto() {
        const items = this.ventasManager.obtenerVentaActual();
        if (items.length === 0) return;
        const total = this.ventasManager.calcularTotal();
        const pago  = redondearMoneda(parseFloat(document.getElementById('pagoCliente').value) || 0);
        if (pago >= total) { this.finalizarVenta(); return; }
        const campoPago = document.getElementById('pagoCliente');
        campoPago.focus();
        campoPago.select();
    }

    // ============================================================
    // LLEGÓ MERCANCÍA (UX-06)
    // ============================================================
    inicializarLlegada() {
        this._llegada = new Map();   // productoId → { producto, cantidad, costo, actualizar }

        this._buscadorLlegada = this._crearBuscadorProductos({
            inputId: 'llegadaBuscar',
            listaId: 'llegadaSugerencias',
            cantidadExtra: () => 1,
            alElegir:       (producto, cantidad) => this._agregarALlegada(producto, cantidad),
            alNoRegistrado: (codigo, cantidad) => {
                const puede = this.usuariosManager.tienePermiso('productos_crear');
                document.getElementById('llegadaAviso').innerHTML = `
                    <div class="aviso-no-registrado">
                        <span>❓ El código <strong>${esc(codigo)}</strong> no está registrado.</span>
                        ${puede ? `<button type="button" class="btn btn-primary btn-sm" data-accion="registrar-ahora"
                            data-codigo="${esc(codigo)}" data-cantidad="${esc(cantidad)}">➕ Registrar ahora</button>` : ''}
                    </div>`;
            },
            alSinResultados: (termino) => {
                document.getElementById('llegadaAviso').innerHTML =
                    `<div class="info-panel is-warning">No hay productos que coincidan con «${esc(termino)}».</div>`;
            }
        });
        document.getElementById('llegadaBuscar').addEventListener('input', () => {
            document.getElementById('llegadaAviso').innerHTML = '';
        });
        document.getElementById('llegadaAviso').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-accion="registrar-ahora"]');
            if (btn) this.abrirAltaRapida({ codigo: btn.dataset.codigo, contexto: 'llegada', cantidad: Number(btn.dataset.cantidad) || 1 });
        });

        const cuerpo = document.querySelector('#tablaLlegada tbody');
        cuerpo.addEventListener('input', (e) => {
            const fila = e.target.closest('tr[data-id]');
            const linea = fila && this._llegada.get(fila.dataset.id);
            if (!linea) return;
            if (e.target.matches('[data-campo="cantidad"]')) linea.cantidad = e.target.value;
            if (e.target.matches('[data-campo="costo"]')) {
                linea.costo = e.target.value;
                this._actualizarOpcionCosto(fila, linea);
            }
            this._resumenLlegada();
        });
        cuerpo.addEventListener('change', (e) => {
            const fila = e.target.closest('tr[data-id]');
            const linea = fila && this._llegada.get(fila.dataset.id);
            if (linea && e.target.matches('[data-campo="actualizar"]')) linea.actualizar = e.target.checked;
        });
        cuerpo.addEventListener('click', (e) => {
            const quitar = e.target.closest('[data-quitar]');
            if (!quitar) return;
            this._llegada.delete(quitar.dataset.quitar);
            this._renderLlegada();
            document.getElementById('llegadaBuscar').focus();
        });

        document.getElementById('btnCancelarLlegada')?.addEventListener('click', () => this.cerrarModal('modalLlegada'));
        document.getElementById('btnRegistrarLlegada')?.addEventListener('click', () => this.confirmarLlegada());
        document.getElementById('btnLlegoMercancia')?.addEventListener('click', () => this.abrirModalLlegada());
    }

    abrirModalLlegada() {
        if (!this.usuariosManager.tienePermiso('mercancia_recibir')) {
            this.uiManager.advertencia('No tienes permiso para registrar entradas de mercancía');
            return;
        }
        this._llegada = new Map();
        const select = document.getElementById('llegadaProveedor');
        select.innerHTML = '<option value="">Sin proveedor</option>' +
            this.proveedoresManager.obtenerTodos()
                .map(p => `<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join('');
        document.getElementById('llegadaBuscar').value = '';
        document.getElementById('llegadaAviso').innerHTML = navigator.onLine === false
            ? '<div class="info-panel is-warning">Sin conexión: la entrada de mercancía se registra cuando haya internet.</div>' : '';
        this._renderLlegada();
        this.abrirModal('modalLlegada');
        setTimeout(() => document.getElementById('llegadaBuscar')?.focus(), 50);
    }

    _agregarALlegada(producto, cantidad = 1) {
        const vigente = (producto.id && this.productosManager.obtenerPorId(producto.id)) || producto;
        const existente = this._llegada.get(vigente.id);
        if (existente) existente.cantidad = String((Number(existente.cantidad) || 0) + (Number(cantidad) || 1));
        else this._llegada.set(vigente.id, { producto: vigente, cantidad: String(cantidad || 1), costo: '', actualizar: true });
        document.getElementById('llegadaAviso').innerHTML = '';
        this._renderLlegada();
        const campo = document.querySelector(`#tablaLlegada tr[data-id="${CSS.escape(vigente.id)}"] [data-campo="cantidad"]`);
        // El foco vuelve al buscador para seguir escaneando; la cantidad se corrige con clic o con «N*código»
        document.getElementById('llegadaBuscar').focus();
        campo?.closest('tr')?.scrollIntoView?.({ block: 'nearest' });
    }

    _renderLlegada() {
        const cuerpo = document.querySelector('#tablaLlegada tbody');
        const conCostos = veCostos();
        document.getElementById('thLlegadaCosto').classList.toggle('hidden', !conCostos);
        if (this._llegada.size === 0) {
            cuerpo.innerHTML = `<tr><td colspan="${conCostos ? 4 : 3}" class="empty-state">Escanea o busca un producto para empezar</td></tr>`;
        } else {
            cuerpo.innerHTML = [...this._llegada.entries()].map(([id, l]) => `
                <tr data-id="${esc(id)}">
                    <td>${esc(l.producto.nombre)}<br><small>${esc(l.producto.clave)}${conCostos ? ` · costo actual $${(Number(l.producto.precioCompra) || 0).toFixed(2)}` : ''}</small></td>
                    <td><input type="number" data-campo="cantidad" min="0" step="${l.producto.esGranel ? '0.001' : '1'}" value="${esc(l.cantidad)}" aria-label="Cantidad"></td>
                    <td class="${conCostos ? '' : 'hidden'}"><input type="number" data-campo="costo" min="0" step="0.01" value="${esc(l.costo)}" placeholder="${(Number(l.producto.precioCompra) || 0).toFixed(2)}" aria-label="Costo">
                        <label class="llegada-costo-actualizar hidden"><input type="checkbox" data-campo="actualizar" ${l.actualizar ? 'checked' : ''}> Actualizar costo</label></td>
                    <td><button type="button" class="btn btn-danger btn-sm" data-quitar="${esc(id)}" aria-label="Quitar">×</button></td>
                </tr>`).join('');
            cuerpo.querySelectorAll('tr[data-id]').forEach(fila => this._actualizarOpcionCosto(fila, this._llegada.get(fila.dataset.id)));
        }
        this._resumenLlegada();
    }

    /** Solo se ofrece actualizar el costo cuando el escrito difiere del registrado */
    _actualizarOpcionCosto(fila, linea) {
        const etiqueta = fila.querySelector('.llegada-costo-actualizar');
        if (!etiqueta) return;
        const costo = linea.costo === '' ? null : Number(linea.costo);
        const cambia = costo !== null && Number.isFinite(costo) && costo !== (Number(linea.producto.precioCompra) || 0);
        etiqueta.classList.toggle('hidden', !cambia);
    }

    _resumenLlegada() {
        const resumen = document.getElementById('llegadaResumen');
        let piezas = 0, costo = 0;
        for (const l of this._llegada.values()) {
            const cant = Number(l.cantidad) || 0;
            piezas += cant;
            const c = l.costo === '' ? (Number(l.producto.precioCompra) || 0) : (Number(l.costo) || 0);
            costo += cant * c;
        }
        resumen.classList.toggle('hidden', this._llegada.size === 0);
        resumen.textContent = `${this._llegada.size} producto(s) · ${piezas} pieza(s)/kg${veCostos() ? ` · costo aprox. $${costo.toFixed(2)}` : ''}`;
    }

    async confirmarLlegada() {
        if (this._llegada.size === 0) { this.uiManager.advertencia('Agrega al menos un producto'); return; }
        const proveedorId = document.getElementById('llegadaProveedor').value || null;
        const proveedor = proveedorId ? this.proveedoresManager.obtenerTodos().find(p => p.id === proveedorId) : null;
        const lineas = [...this._llegada.entries()].map(([productoId, l]) => {
            const costo = l.costo === '' ? null : l.costo;
            const cambia = costo !== null && Number(costo) !== (Number(l.producto.precioCompra) || 0);
            return { productoId, cantidad: l.cantidad, costo, actualizarCosto: cambia && l.actualizar };
        });
        const boton = document.getElementById('btnRegistrarLlegada');
        boton.disabled = true;
        let r;
        try {
            r = await this.productosManager.registrarLlegada(lineas, {
                proveedorId, proveedorNombre: proveedor?.nombre || null
            });
        } finally {
            boton.disabled = false;
        }
        if (r.enProceso) return;
        if (!r.success) { this.uiManager.error(r.message); return; }
        this.cerrarModal('modalLlegada');
        this._llegada = new Map();
        this.uiManager.exito(r.message);
        this.actualizarVistaProductos();
    }

    // ============================================================
    // PAQUETES DE PRODUCTOS CON CLAVE (V 1.1)
    // ============================================================
    inicializarPaquetes() {
        const $ = id => document.getElementById(id);
        this._paquete = null;          // { canje, renglones }
        const MAX_FILAS = 300;

        $('btnCargarPaquete')?.addEventListener('click', () => {
            if (!this.usuariosManager.tienePermiso('productos_crear')) {
                this.uiManager.advertencia('Tu perfil no tiene permiso para agregar productos');
                return;
            }
            if (!this.usuariosManager.esAdministrador()) {
                this.uiManager.advertencia('Solo un administrador puede cargar paquetes de productos');
                return;
            }
            this._mostrarCanjesPaquete();
            this.abrirModal('modalPaquete');
            setTimeout(() => $('paqueteClave')?.focus(), 50);
        });
        const cerrar = () => this.cerrarModal('modalPaquete');
        $('cerrarModalPaquete')?.addEventListener('click', cerrar);

        $('paqueteClave')?.addEventListener('input', (e) => {
            e.target.value = formatearClaveEscrita(e.target.value);
        });
        $('paqueteClave')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnCanjearPaquete').click(); });
        $('btnCanjearPaquete')?.addEventListener('click', async () => {
            const clave = $('paqueteClave').value.trim();
            if (clave.replace(/[^0-9A-Z]/gi, '').length !== 19) {
                this.uiManager.advertencia('Escribe la clave completa: SAI-XXXX-XXXX-XXXX-XXXX');
                return;
            }
            const boton = $('btnCanjearPaquete');
            boton.disabled = true;
            let r;
            try { r = await this.paquetesManager.canjear(clave); } finally { boton.disabled = false; }
            if (r.enProceso) return;
            if (!r.success) { this.uiManager.error(r.message); return; }
            $('paqueteClave').value = '';
            this.uiManager.exito(r.repetido ? 'Esta clave ya era tuya: abrimos tu paquete' : 'Clave canjeada. Revisa la lista y cárgala.');
            this._abrirRevisionPaquete(r.id);
        });

        $('paquetesCanjeados')?.addEventListener('click', (e) => {
            const id = e.target.closest('[data-abrir-paquete]')?.dataset.abrirPaquete;
            if (id) this._abrirRevisionPaquete(id);
        });
        $('btnVolverPaquetes')?.addEventListener('click', () => this._mostrarCanjesPaquete());

        // ── Revisión editable ──
        const tbody = document.querySelector('#tablaPaquete tbody');
        const renglon = (el) => this._paquete?.renglones[Number(el.closest('tr')?.dataset.idx)];
        tbody?.addEventListener('input', (e) => {
            const r = renglon(e.target);
            const campo = e.target.dataset.campo;
            if (!r || !campo) return;
            r[campo] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        });
        tbody?.addEventListener('change', (e) => {
            const r = renglon(e.target);
            if (!r) return;
            if (e.target.dataset.accion !== undefined) {
                r.accion = e.target.type === 'checkbox'
                    ? (e.target.checked ? 'crear' : 'omitir')
                    : e.target.value;
                this._pintarRevisionPaquete();
            } else if (e.target.dataset.campo === 'esGranel') {
                r.esGranel = e.target.checked;
            }
        });
        $('paqueteBuscar')?.addEventListener('input', () => this._pintarRevisionPaquete());
        $('paqueteFiltro')?.addEventListener('change', () => this._pintarRevisionPaquete());
        const todos = (fn) => { this._paquete?.renglones.forEach(fn); this._pintarRevisionPaquete(); };
        $('btnPaqueteTodos')?.addEventListener('click', () => todos(r => { if (!r.existente) r.accion = 'crear'; }));
        $('btnPaqueteNinguno')?.addEventListener('click', () => todos(r => { r.accion = 'omitir'; }));
        $('btnPaqueteActualizarTodos')?.addEventListener('click', () => todos(r => { if (r.existente) r.accion = 'actualizar'; }));

        $('btnImportarPaquete')?.addEventListener('click', async () => {
            if (!this._paquete) return;
            const boton = $('btnImportarPaquete');
            const progreso = $('paqueteProgreso');
            boton.disabled = true;
            progreso.classList.remove('hidden');
            progreso.textContent = 'Cargando…';
            let r;
            try {
                r = await this.paquetesManager.importar(this._paquete.canje.id, this._paquete.renglones,
                    (hechos, total) => { progreso.textContent = `Cargando… ${hechos} de ${total}`; });
            } finally {
                boton.disabled = false;
            }
            if (r.enProceso) return;
            progreso.textContent = r.message;
            if (!r.success) { this.uiManager.error(r.message); return; }
            this.uiManager.exito(r.message);
            this.actualizarVistaProductos();
            cerrar();
        });

        this._maxFilasPaquete = MAX_FILAS;
        this._inicializarPaquetesAdmin();
    }

    async _mostrarCanjesPaquete() {
        const $ = id => document.getElementById(id);
        this._paquete = null;
        $('paqueteCanje').classList.remove('hidden');
        $('paqueteRevision').classList.add('hidden');
        const caja = $('paquetesCanjeados');
        caja.textContent = 'Cargando…';
        try {
            const canjes = await this.paquetesManager.obtenerCanjes();
            if (canjes.length === 0) { caja.textContent = 'Aún no has canjeado ningún paquete.'; return; }
            caja.innerHTML = `<div class="paquete-tarjetas">${canjes.map(c => {
                const fecha = c.canjeadoEn?.toDate ? c.canjeadoEn.toDate().toLocaleDateString('es-MX') : '';
                const estado = c.estado === 'importado'
                    ? `<span class="badge badge-success">Cargado${c.resumen ? `: ${c.resumen.creados} nuevos` : ''}</span>`
                    : '<span class="badge badge-warning">Pendiente de cargar</span>';
                return `<div class="paquete-tarjeta">
                    <div><strong>${esc(c.nombre)}</strong> · ${c.total} productos<br>
                    <small>Clave …${esc(c.sufijo || '')} · ${esc(fecha)}</small></div>
                    <div class="acciones">${estado}
                    <button type="button" class="btn btn-secondary btn-sm" data-abrir-paquete="${esc(c.id)}">${c.estado === 'importado' ? 'Ver o cargar de nuevo' : 'Revisar y cargar'}</button></div>
                </div>`;
            }).join('')}</div>`;
        } catch (error) {
            caja.textContent = mensajeDeError('PAQ-003', 'No se pudieron leer tus paquetes. Revisa tu conexión.', error);
        }
    }

    async _abrirRevisionPaquete(id) {
        const $ = id => document.getElementById(id);
        let canje;
        try { canje = await this.paquetesManager.obtenerCanje(id); } catch (_) { canje = null; }
        if (!canje) { this.uiManager.error('No se pudo abrir el paquete. Revisa tu conexión.'); return; }
        this._paquete = { canje, renglones: this.paquetesManager.revisar(canje) };
        $('paqueteCanje').classList.add('hidden');
        $('paqueteRevision').classList.remove('hidden');
        $('paqueteNombre').textContent = canje.nombre;
        $('paqueteBuscar').value = '';
        $('paqueteFiltro').value = '';
        $('paqueteProgreso').classList.add('hidden');
        this._pintarRevisionPaquete();
    }

    _pintarRevisionPaquete() {
        const $ = id => document.getElementById(id);
        const p = this._paquete;
        if (!p) return;
        const termino = sinAcentosTexto($('paqueteBuscar').value);
        const filtro = $('paqueteFiltro').value;
        const visibles = p.renglones.filter(r =>
            (!termino || sinAcentosTexto(r.nombre).includes(termino) || String(r.clave).includes(termino))
            && (!filtro || (filtro === 'existe' ? !!r.existente : r.accion === filtro)));
        const mostrar = visibles.slice(0, this._maxFilasPaquete);

        const dinero = v => `$${(Number(v) || 0).toFixed(2)}`;
        document.querySelector('#tablaPaquete tbody').innerHTML = mostrar.map(r => {
            const e = r.existente;
            const actualiza = r.accion === 'actualizar';
            const control = e
                ? `<select data-accion>
                       <option value="omitir" ${r.accion === 'omitir' ? 'selected' : ''}>Omitir (ya lo tengo)</option>
                       <option value="actualizar" ${actualiza ? 'selected' : ''}>Actualizar nombre y precios</option>
                   </select>
                   <span class="paq-existente">Tienes: ${esc(e.nombre)} · ${dinero(e.precioVenta)}${llevaInventario() ? ` · stock ${esc(e.stock ?? 0)}` : ''}</span>`
                : `<input type="checkbox" data-accion ${r.accion === 'crear' ? 'checked' : ''} aria-label="Cargar ${esc(r.nombre)}">`;
            const bloqueaAlta = !!e;    // clave, stock y tipo de lo existente no se cambian aquí
            return `<tr data-idx="${r.idx}" class="${r.accion === 'omitir' ? 'paq-omitir' : ''} ${e ? 'paq-existe' : ''}">
                <td>${control}</td>
                <td class="paq-clave"><input type="text" inputmode="numeric" data-campo="clave" value="${esc(e ? e.clave : r.clave)}" ${bloqueaAlta ? 'disabled' : ''} placeholder="Automática"></td>
                <td class="paq-nombre"><input type="text" data-campo="nombre" value="${esc(r.nombre)}"></td>
                <td><input type="number" step="0.01" min="0" data-campo="precioCompra" value="${esc(r.precioCompra)}"></td>
                <td><input type="number" step="0.01" min="0" data-campo="precioVenta" value="${esc(r.precioVenta)}"></td>
                <td class="solo-inventario"><input type="number" step="${r.esGranel ? '0.001' : '1'}" min="0" data-campo="stock" value="${esc(e ? (e.stock ?? 0) : r.stock)}" ${bloqueaAlta ? 'disabled' : ''}></td>
                <td><input type="checkbox" data-campo="esGranel" ${r.esGranel ? 'checked' : ''} ${bloqueaAlta ? 'disabled' : ''} aria-label="A granel"></td>
            </tr>`;
        }).join('');

        const mas = $('paqueteMasFilas');
        mas.classList.toggle('hidden', visibles.length <= mostrar.length);
        mas.textContent = `Se muestran ${mostrar.length} de ${visibles.length}. Usa el buscador para ver y editar los demás (todos se cargan aunque no se vean).`;

        const nuevos = p.renglones.filter(r => r.accion === 'crear').length;
        const actualizar = p.renglones.filter(r => r.accion === 'actualizar').length;
        const existentes = p.renglones.filter(r => r.existente).length;
        $('paqueteResumen').textContent = `${p.renglones.length} productos · ${existentes} ya registrados · `
            + `se cargarán ${nuevos} nuevos${actualizar ? ` y se actualizarán ${actualizar}` : ''}`;
        const boton = $('btnImportarPaquete');
        boton.textContent = `Cargar ${nuevos + actualizar} producto(s)`;
        boton.disabled = nuevos + actualizar === 0;
    }

    // ── Administración de paquetes (solo cuentas de SaikiTeck) ──
    _inicializarPaquetesAdmin() {
        const $ = id => document.getElementById(id);
        $('paqAdminArchivo')?.addEventListener('change', async (e) => {
            const archivo = e.target.files?.[0];
            if (!archivo) return;
            $('paqAdminLista').value = await archivo.text();
            if (!$('paqAdminNombre').value) $('paqAdminNombre').value = archivo.name.replace(/\.[^.]+$/, '');
            e.target.value = '';
            $('btnPaqAdminValidar').click();
        });
        $('btnPaqAdminPlantilla')?.addEventListener('click', () =>
            descargarArchivoTexto('\uFEFF' + PaquetesManager.plantillaCSV(), 'plantilla-paquete-saikiteck.csv', 'text/csv;charset=utf-8'));

        const mostrarValidacion = (r) => {
            const caja = $('paqAdminValidacion');
            if (!r.ok && !r.errores) { caja.innerHTML = `<span class="texto-falta">${esc(r.error)}</span>`; return; }
            const errores = r.errores || [];
            const avisos = r.avisos || [];
            caja.innerHTML = `${r.total !== undefined ? `<p><strong>${r.total}</strong> producto(s) válidos.</p>` : ''}`
                + (errores.length ? `<p class="texto-falta">${r.totalErrores || errores.length} error(es):</p><ul>${errores.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '')
                + (avisos.length ? `<p>Avisos:</p><ul>${avisos.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '')
                + (r.muestra?.length ? `<p>Primeros productos: ${r.muestra.slice(0, 5).map(m => esc(`${m.clave ?? '(auto)'} ${m.nombre} $${m.precioVenta}`)).join(' · ')}</p>` : '');
        };
        $('btnPaqAdminValidar')?.addEventListener('click', async () => {
            const lista = $('paqAdminLista').value;
            if (!lista.trim()) { this.uiManager.advertencia('Pega o sube la lista primero'); return; }
            $('paqAdminValidacion').textContent = 'Revisando…';
            mostrarValidacion(await this.paquetesManager.validarLista(lista));
        });
        $('btnPaqAdminCrear')?.addEventListener('click', async () => {
            const boton = $('btnPaqAdminCrear');
            boton.disabled = true;
            try {
                const r = await this.paquetesManager.crearPaquete($('paqAdminNombre').value, $('paqAdminDescripcion').value, $('paqAdminLista').value);
                if (!r.ok) { mostrarValidacion(r); this.uiManager.error(r.error); return; }
                this.uiManager.exito(`Paquete creado con ${r.total} productos`);
                ['paqAdminNombre', 'paqAdminDescripcion', 'paqAdminLista'].forEach(id => { $(id).value = ''; });
                $('paqAdminValidacion').textContent = '';
                this._listarPaquetesAdmin();
            } finally {
                boton.disabled = false;
            }
        });

        $('paqAdminLista2')?.addEventListener('click', async (e) => {
            const b = e.target.closest('button[data-paq]');
            if (!b) return;
            const id = b.dataset.paq;
            b.disabled = true;
            try {
                if (b.dataset.op === 'generar') {
                    const cantidad = Number(document.querySelector(`input[data-cantidad="${id}"]`)?.value);
                    const nota = document.querySelector(`input[data-nota="${id}"]`)?.value || '';
                    const r = await this.paquetesManager.generarClaves(id, cantidad, nota);
                    if (!r.ok) { this.uiManager.error(r.error); return; }
                    this._clavesGeneradas = { texto: r.claves.join('\n'), nombre: `claves-${r.paquete}-${r.lote}.txt` };
                    $('paqAdminClavesTexto').value = `${r.paquete}\n${'-'.repeat(30)}\n${r.claves.join('\n')}`;
                    $('paqAdminClavesNuevas').classList.remove('hidden');
                    $('paqAdminClavesNuevas').scrollIntoView({ behavior: 'smooth' });
                    this.uiManager.exito(`${r.claves.length} clave(s) generadas`);
                    this._listarPaquetesAdmin();
                } else if (b.dataset.op === 'ver') {
                    this._verClavesAdmin(id, b.dataset.nombre);
                } else if (b.dataset.op === 'activar') {
                    const r = await this.paquetesManager.activarPaquete(id, b.dataset.activo === 'true');
                    if (!r.ok) { this.uiManager.error(r.error); return; }
                    this._listarPaquetesAdmin();
                }
            } finally {
                b.disabled = false;
            }
        });
        $('paqAdminClavesLista')?.addEventListener('click', async (e) => {
            const b = e.target.closest('button[data-anular]');
            if (!b) return;
            b.disabled = true;
            const r = await this.paquetesManager.anularClave(b.dataset.anular);
            if (!r.ok) { this.uiManager.error(r.error); b.disabled = false; return; }
            this.uiManager.exito('Clave anulada');
            this._verClavesAdmin(this._clavesAdminPaquete.id, this._clavesAdminPaquete.nombre);
        });
        $('btnPaqAdminCopiar')?.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText($('paqAdminClavesTexto').value);
                this.uiManager.exito('Claves copiadas');
            } catch (_) {
                $('paqAdminClavesTexto').select();
                this.uiManager.info('Selecciona y copia con Ctrl+C');
            }
        });
        $('btnPaqAdminDescargarClaves')?.addEventListener('click', () => {
            if (this._clavesGeneradas) descargarArchivoTexto($('paqAdminClavesTexto').value, this._clavesGeneradas.nombre);
        });
    }

    /** Panel SaikiTeck: aparece en el menú solo si el servidor dice que la cuenta lo administra */
    async _actualizarAccesoPanelSaikiTeck() {
        if (!this.usuariosManager.esAdministrador()) return;
        const perfil = this.usuariosManager.obtenerUsuarioActual()?.id;
        const { admin, pendientes } = await this.paquetesManager.soyAdmin();
        // Mientras respondía el servidor pudo cambiar el perfil
        if (!admin || this.usuariosManager.obtenerUsuarioActual()?.id !== perfil) return;
        window.cuentaAdministraSaikiTeck = true;
        window.cuentaAccesoTotal = true;      // el servidor acaba de asegurar su plan Pro
        this.actualizarMenuSegunPermisos();
        this.actualizarInfoUsuarioEnConfiguracion();
        this.panelSaikiTeck.iniciarAvisos(pendientes, async () => (await this.paquetesManager.soyAdmin()));
    }

    /** Claves recién generadas y listas de paquetes no quedan a la vista del siguiente perfil */
    _limpiarPaquetesAdmin() {
        this._clavesGeneradas = null;
        document.getElementById('paqAdminClavesTexto').value = '';
        for (const id of ['paqAdminLista2', 'paqAdminClavesLista']) document.getElementById(id).innerHTML = '';
        for (const id of ['paqAdminClavesNuevas', 'paqAdminClaves']) document.getElementById(id).classList.add('hidden');
    }

    /** El cliente activa su licencia permanente con la clave que compró (LIC-…) */
    async activarLicencia() {
        const escrita = await this.uiManager.prompt(
            'Escribe la clave de tu licencia permanente. Es de un solo uso y queda ligada a esta cuenta.', '',
            { titulo: 'Activar licencia', etiqueta: 'Clave', placeholder: 'LIC-XXXX-XXXX-XXXX-XXXX', textoAceptar: 'Activar' });
        if (!escrita?.trim()) return;
        const r = await this.panelSaikiTeck.canjearLicencia(formatearLicenciaEscrita(escrita));
        if (!r.ok) { this.uiManager.error(r.error); return; }
        if (!r.repetido) await this.auditoriaManager.registrar('LICENCIA_ACTIVAR', {});
        await this.uiManager.alertaModal('Tu licencia permanente quedó activa. SaikiTeck se va a recargar para mostrar todas las funciones.',
            { titulo: 'Licencia activada', tipo: 'exito' });
        window.location.reload();
    }

    async _listarPaquetesAdmin() {
        const caja = document.getElementById('paqAdminLista2');
        caja.textContent = 'Cargando…';
        const r = await this.paquetesManager.listarPaquetes();
        if (!r.ok) { caja.textContent = r.error; return; }
        if (r.paquetes.length === 0) { caja.textContent = 'Aún no hay paquetes.'; return; }
        caja.innerHTML = `<div class="paquete-tarjetas">${r.paquetes.map(p => `
            <div class="paquete-tarjeta">
                <div><strong>${esc(p.nombre)}</strong> ${p.activo ? '' : '<span class="badge badge-danger">Desactivado</span> <small>Sus claves sin usar están en pausa</small>'}<br>
                <small>${p.total} productos · claves: ${p.claves.disponible} sin usar, ${p.claves.canjeada} canjeadas${p.claves.anulada ? `, ${p.claves.anulada} anuladas` : ''}</small>
                ${p.descripcion ? `<br><small>${esc(p.descripcion)}</small>` : ''}</div>
                <div class="acciones">
                    ${p.activo ? `<input type="number" min="1" max="200" value="1" data-cantidad="${esc(p.id)}" aria-label="Cantidad de claves">
                    <input type="text" placeholder="Nota (cliente)" data-nota="${esc(p.id)}" maxlength="120" style="width:140px">
                    <button type="button" class="btn btn-primary btn-sm" data-paq="${esc(p.id)}" data-op="generar">Generar claves</button>` : ''}
                    <button type="button" class="btn btn-secondary btn-sm" data-paq="${esc(p.id)}" data-op="ver" data-nombre="${esc(p.nombre)}">Ver claves</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-paq="${esc(p.id)}" data-op="activar" data-activo="${!p.activo}">${p.activo ? 'Desactivar' : 'Activar'}</button>
                </div>
            </div>`).join('')}</div>`;
    }

    async _verClavesAdmin(paqueteId, nombre) {
        this._clavesAdminPaquete = { id: paqueteId, nombre };
        const seccion = document.getElementById('paqAdminClaves');
        const caja = document.getElementById('paqAdminClavesLista');
        document.getElementById('paqAdminClavesTitulo').textContent = `Claves de «${nombre}»`;
        seccion.classList.remove('hidden');
        caja.textContent = 'Cargando…';
        const r = await this.paquetesManager.listarClaves(paqueteId);
        if (!r.ok) { caja.textContent = r.error; return; }
        if (r.claves.length === 0) { caja.textContent = 'Este paquete aún no tiene claves.'; return; }
        const fecha = ms => ms ? new Date(ms).toLocaleString('es-MX') : '';
        const etiqueta = { disponible: 'badge-success', canjeada: 'badge-warning', anulada: 'badge-danger' };
        caja.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Clave</th><th>Estado</th><th>Nota</th><th>Creada</th><th>Canjeada</th><th></th></tr></thead><tbody>${
            r.claves.map(k => `<tr>
                <td>SAI-…-${esc(k.sufijo)}</td>
                <td><span class="badge ${etiqueta[k.estado] || ''}">${esc(k.estado)}</span></td>
                <td>${esc(k.nota)}</td>
                <td>${esc(fecha(k.creadaEn))}</td>
                <td>${esc(fecha(k.canjeadaEn))}</td>
                <td>${k.estado === 'disponible' ? `<button type="button" class="btn-link" data-anular="${esc(k.id)}">Anular</button>` : ''}</td>
            </tr>`).join('')}</tbody></table></div>`;
        seccion.scrollIntoView({ behavior: 'smooth' });
    }

    // ============================================================
    // CÓDIGOS Y ETIQUETAS (UX-07)
    // ============================================================
    inicializarCodigos() {
        document.getElementById('btnCodigosEtiquetas')?.addEventListener('click', () => {
            if (!this.usuariosManager.tienePermiso('productos_crear')) {
                this.uiManager.advertencia('No tienes permiso para crear códigos');
                return;
            }
            this.abrirModal('modalCodigos');
        });
        const crear = async (imprimir) => {
            const r = await this.productosManager.reservarCodigos(document.getElementById('codigosCantidad').value);
            if (r.enProceso) return;
            if (!r.success) { this.uiManager.error(r.message); return; }
            const hoja = this.productosManager.generarEtiquetasCodigos(r.codigos);
            this._entregarHojaEtiquetas(hoja.html, `codigos-${r.codigos[0]}.html`, imprimir);
            this.uiManager.exito(`${r.codigos.length} código(s) creados`);
        };
        document.getElementById('btnCrearCodigosDescargar')?.addEventListener('click', () => crear(false));
        document.getElementById('btnCrearCodigosImprimir')?.addEventListener('click', () => crear(true));

        const productos = (imprimir) => {
            const hoja = this.productosManager.generarEtiquetasProductos();
            if (hoja.incluidos === 0) {
                this.uiManager.advertencia('Ningún producto tiene aún un código de 13 dígitos válido.');
                return;
            }
            this._entregarHojaEtiquetas(hoja.html, 'etiquetas-productos.html', imprimir);
            if (hoja.omitidos) this.uiManager.info(`${hoja.omitidos} producto(s) sin código válido de 13 dígitos no se incluyeron.`);
        };
        document.getElementById('btnEtiquetasProductosDescargar')?.addEventListener('click', () => productos(false));
        document.getElementById('btnEtiquetasProductosImprimir')?.addEventListener('click', () => productos(true));

        const modal = document.getElementById('modalCodigos');
        document.getElementById('cerrarModalCodigos')?.addEventListener('click', () => this.cerrarModal('modalCodigos'));
        modal?.addEventListener('click', (e) => { if (e.target === modal) this.cerrarModal('modalCodigos'); });
    }

    _entregarHojaEtiquetas(html, nombreArchivo, imprimir) {
        if (!imprimir) { descargarArchivoTexto(html, nombreArchivo, 'text/html'); return; }
        const marco = document.createElement('iframe');
        marco.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
        marco.srcdoc = html;
        const origen = document.activeElement;
        marco.onload = () => {
            marco.contentWindow.focus();
            marco.contentWindow.print();
            // El teclado y el lector vuelven a la página, no a la hoja oculta
            window.focus();
            origen?.focus?.();
            setTimeout(() => marco.remove(), 60000);
        };
        document.body.appendChild(marco);
    }

    // ── Alta rápida de producto (UX-03 / UX-07) ──
    inicializarAltaRapida() {
        const cerrar = () => this.cerrarModal('modalAltaRapida');
        document.getElementById('cerrarModalAltaRapida')?.addEventListener('click', cerrar);
        document.getElementById('btnCancelarAltaRapida')?.addEventListener('click', cerrar);
        const modal = document.getElementById('modalAltaRapida');
        modal?.addEventListener('click', (e) => { if (e.target === modal) cerrar(); });
        document.getElementById('formAltaRapida')?.addEventListener('submit', (e) => {
            e.preventDefault();
            this.guardarAltaRapida();
        });
    }

    abrirAltaRapida({ codigo = '', contexto = 'venta', cantidad = 1 } = {}) {
        if (!this.usuariosManager.tienePermiso('productos_crear')) {
            this.uiManager.advertencia('No tienes permiso para registrar productos');
            return;
        }
        if (navigator.onLine === false) {
            this.uiManager.advertencia('Registrar un producto necesita internet (así el código no se repite entre equipos). Cobra otro producto o inténtalo cuando vuelva la red.');
            return;
        }
        this._altaRapida = { codigo, contexto, cantidad };
        document.getElementById('altaRapidaCodigo').textContent = codigo
            ? `Código: ${codigo}`
            : 'Se le asignará un código interno de 13 dígitos.';
        ['altaRapidaNombre', 'altaRapidaPrecio', 'altaRapidaCosto', 'altaRapidaStock'].forEach(id => {
            document.getElementById(id).value = '';
        });
        document.getElementById('altaRapidaGranel').checked = false;
        this.abrirModal('modalAltaRapida');
        setTimeout(() => document.getElementById('altaRapidaNombre')?.focus(), 50);
    }

    async guardarAltaRapida() {
        const ctx = this._altaRapida;
        if (!ctx) return;
        const datos = {
            clave:        ctx.codigo,
            nombre:       document.getElementById('altaRapidaNombre').value,
            precioVenta:  document.getElementById('altaRapidaPrecio').value,
            precioCompra: document.getElementById('altaRapidaCosto').value,
            stock:        document.getElementById('altaRapidaStock').value,
            esGranel:     document.getElementById('altaRapidaGranel').checked
        };
        const boton = document.getElementById('btnGuardarAltaRapida');
        boton.disabled = true;
        let resultado;
        try {
            resultado = await this.productosManager.agregar(datos);
        } finally {
            boton.disabled = false;
        }
        if (resultado.enProceso) return;
        if (!resultado.success) { this.uiManager.error(resultado.message); return; }

        this.cerrarModal('modalAltaRapida');
        this._altaRapida = null;
        this.uiManager.exito(resultado.claveAutomatica
            ? `Producto registrado con el código ${resultado.clave}`
            : 'Producto registrado');

        if (ctx.contexto === 'venta') {
            // Se vende de inmediato con los datos recién guardados (la lista tarda un instante en llegar)
            const producto = this.productosManager.obtenerPorId(resultado.id) || {
                id: resultado.id, clave: resultado.clave, nombre: datos.nombre.trim(),
                precioCompra: Number(datos.precioCompra) || 0, precioVenta: Number(datos.precioVenta),
                stock: Number(datos.stock) || 0, esGranel: datos.esGranel
            };
            document.getElementById('infoProductoVenta').innerHTML = '';
            if (producto.esGranel) this._pedirGranel(producto);
            else this._agregarProductoEnVenta(producto, { cantidad: ctx.cantidad });
        } else if (ctx.contexto === 'llegada') {
            const producto = this.productosManager.obtenerPorId(resultado.id);
            if (producto) this._agregarALlegada(producto, ctx.cantidad);
            else this.uiManager.info('Producto registrado. Búscalo para agregarlo a la entrada.');
        }
    }

    // ── Ventas en espera (UX-05) ──
    ponerVentaEnEspera() {
        const r = this.ventasManager.ponerEnEspera();
        if (!r.success) { this.uiManager.advertencia(r.message); return; }
        this._ocultarResultadoCobro();
        // D-13: el dinero capturado era de la venta que se guardó, no de la siguiente
        document.getElementById('pagoCliente').value = '';
        this.actualizarVistaVentaActual();
        document.getElementById('buscarVenta')?.focus();
    }

    async _clicEnEspera(e) {
        const quitar = e.target.closest('[data-quitar-espera]');
        if (quitar) {
            e.stopPropagation();
            if (await this.uiManager.confirmar('¿Descartar esta venta en espera?', {
                tipo: 'peligro', titulo: 'Descartar venta', textoAceptar: 'Descartar'
            })) {
                this.ventasManager.descartarEspera(quitar.dataset.quitarEspera);
                this.actualizarVistaVentaActual();
            }
            return;
        }
        const chip = e.target.closest('[data-espera]');
        if (!chip) return;
        const r = this.ventasManager.recuperarDeEspera(chip.dataset.espera);
        if (!r.success) { this.uiManager.advertencia(r.message); return; }
        this._ocultarResultadoCobro();
        this.actualizarVistaVentaActual();
        document.getElementById('buscarVenta')?.focus();
        this._revisarPreciosCarrito();   // C-08: puede traer precios de antes
    }

    renderizarEspera() {
        const lista = document.getElementById('listaEspera');
        const boton = document.getElementById('btnPonerEnEspera');
        if (!lista) return;
        const enEspera = this.ventasManager.obtenerEnEspera();
        lista.innerHTML = enEspera.map(v => `
            <span class="espera-chip" data-espera="${esc(v.id)}" role="button" tabindex="0"
                  title="Recuperar esta venta${this.ventasManager.obtenerVentaActual().length ? ' (se intercambia con la actual)' : ''}">
                <span class="espera-chip-texto">⏸ $${v.total.toFixed(2)} · ${esc(v.resumen)}</span>
                <button type="button" class="espera-chip-quitar" data-quitar-espera="${esc(v.id)}" aria-label="Descartar venta en espera">×</button>
            </span>`).join('');
        if (boton) {
            boton.disabled = !this.ventasManager.puedePonerEnEspera();
            boton.textContent = `⏸ Poner en espera (${enEspera.length}/${MAXIMO_EN_ESPERA})`;
        }
    }

    // ── Billetes (UX-04) ──
    establecerPagoConBillete(billete) {
        const campo = document.getElementById('pagoCliente');
        campo.value = billete.toFixed(2);
        this.calcularCambio();
        // El foco queda en el pago: Enter cobra
        campo.focus();
        campo.select();
    }

    _ocultarResultadoCobro() {
        document.getElementById('resultadoCobro')?.classList.add('hidden');
    }

    actualizarVistaVentaActual() {
        const items         = this.ventasManager.obtenerVentaActual();
        const contenedor    = document.getElementById('listaVenta');
        const totalElemento = document.getElementById('totalVenta');
        this.uiManager.renderizarListaVenta(items, contenedor);
        this.uiManager.actualizarTotalVenta(this.ventasManager.calcularTotal(), totalElemento);
        this.calcularCambio();
        this.renderizarEspera();
    }

    _aplicarCambioCarrito(resultado) {
        if (!resultado.success) this.uiManager.advertencia(resultado.message);
        this.actualizarVistaVentaActual();
    }

    /** C-08: al recuperar un carrito, avisar si algún precio cambió y ofrecer actualizarlo */
    async _revisarPreciosCarrito() {
        const cambios = this.ventasManager.conciliarPreciosConCatalogo();
        if (cambios.length === 0) return;
        const ok = await this.uiManager.confirmar(
            `${cambios.length} producto(s) del carrito tienen un precio distinto al vigente. ` +
            '¿Actualizar el carrito a los precios vigentes?',
            { tipo: 'advertencia', titulo: 'Precios cambiados',
              textoAceptar: 'Usar precios vigentes', textoCancelar: 'Mantener' });
        if (ok && this.ventasManager.actualizarPreciosDesdeCatalogo()) {
            this.actualizarVistaVentaActual();
        }
    }

    aumentarCantidadCarrito(index) {
        const item = this.ventasManager.obtenerVentaActual()[index];
        if (!item) return;
        const vigente         = (item.producto.id && this.productosManager.obtenerPorId(item.producto.id)) || item.producto;
        const stockEnCarrito  = this.ventasManager.obtenerStockEnCarrito(item.producto.clave);
        const stockDisponible = stockVisible(vigente) - (stockEnCarrito - item.cantidad);
        if (!this.ventasManager.permiteSinExistencias() && item.cantidad >= stockDisponible) {
            this.uiManager.advertencia(`Stock insuficiente. Máximo disponible: ${stockDisponible}`);
            return;
        }
        this._aplicarCambioCarrito(this.ventasManager.modificarCantidadItem(index, 1));
    }

    disminuirCantidadCarrito(index) {
        const item = this.ventasManager.obtenerVentaActual()[index];
        if (!item) return;
        if (item.cantidad <= 1) {
            this.eliminarDelCarrito(index);
            return;
        }
        this._aplicarCambioCarrito(this.ventasManager.modificarCantidadItem(index, -1));
    }

    async eliminarDelCarrito(index) {
        if (await this.uiManager.confirmar('¿Eliminar este producto del carrito?', {
            tipo: 'peligro', titulo: 'Quitar del carrito', textoAceptar: 'Quitar'
        })) {
            this._aplicarCambioCarrito(this.ventasManager.quitarItemVenta(index));
        }
    }

    calcularCambio() {
        const total       = this.ventasManager.calcularTotal();
        const pago        = redondearMoneda(parseFloat(document.getElementById('pagoCliente').value) || 0);
        const cambio      = redondearMoneda(pago - total);
        const cambioInput = document.getElementById('cambioVenta');
        const suficiente = pago >= total && total > 0;
        const falta      = !suficiente && pago > 0;

        cambioInput.classList.toggle('cambio-ok', suficiente);
        cambioInput.classList.toggle('cambio-falta', falta);
        cambioInput.value = suficiente ? `$${cambio.toFixed(2)}` : (falta ? 'Insuficiente' : '');
    }

    establecerPagoExacto() {
        const total = this.ventasManager.calcularTotal();
        document.getElementById('pagoCliente').value = total.toFixed(2);
        this.calcularCambio();
    }

    _bloquearBotonesCobro(bloquear) {
        this._guardandoVenta = bloquear;
        // Después de que finalizarVenta termine de mostrar el cambio
        if (!bloquear) setTimeout(() => this._aplicarCambioDePerfilPendiente(), 0);
        ['btnFinalizarVenta', 'btnCobrarTarjeta', 'btnCobrarFiado'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.disabled = bloquear;
        });
    }

    _etiquetaMetodoPago(metodo) {
        return metodo === 'tarjeta' ? 'Tarjeta' : metodo === 'fiado' ? 'Fiado' : 'Efectivo';
    }

    /** Venta a crédito (N-01): se elige el cliente y la venta se anota a su cuenta */
    /** Muestra u oculta lo relacionado con el fiado según el ajuste y el permiso del perfil */
    aplicarAjusteFiado() {
        const boton = document.getElementById('btnCobrarFiado');
        if (boton) {
            const visible = this.clientesManager.fiadoActivo() && this.usuariosManager.tienePermiso('clientes');
            boton.classList.toggle('hidden', !visible);
        }
    }

    /** Muestra u oculta lo que depende de las existencias (clases solo-inventario y solo-sin-inventario) */
    aplicarAjusteInventario() {
        const activo = llevaInventario();
        document.body.classList.toggle('sin-inventario', !activo);
        const orden = document.getElementById('ordenarStock');
        orden.querySelectorAll('[value="mayor"], [value="menor"]').forEach(o => { o.hidden = o.disabled = !activo; });
        if (orden.selectedOptions[0]?.disabled) orden.value = '';
    }

    /** Lo llama Configuración cuando se enciende o apaga el inventario, también desde otro equipo */
    alCambiarInventario() {
        this.aplicarAjusteInventario();
        this.actualizarVistaProductos();
        this.actualizarDashboard();
        this._refrescarReporteSiVisible();
        this._pintarRevisionPaquete();
    }

    /** Lo llama Configuración cuando el administrador activa o desactiva el fiado */
    alCambiarAjusteFiado() {
        this.aplicarAjusteFiado();
        this.actualizarDashboard();
    }

    /**
     * Con el ajuste «Exigir caja abierta para cobrar», ningún perfil cobra sin
     * su turno abierto. Devuelve true si se puede cobrar.
     */
    _cajaPermiteCobrar() {
        if (window.configuracionManager?.exigirCajaAbierta?.() !== true) return true;
        if (this.cajaManager.turnoAbiertoActual()) return true;
        if (this.usuariosManager.tienePermiso('caja')) {
            this.uiManager.advertencia('Abre tu caja antes de cobrar (botón «Abrir caja», arriba de la venta).');
            this.cajaUI?.abrirCaja?.();
        } else {
            this.uiManager.advertencia('Para cobrar necesitas una caja abierta y tu perfil no puede abrirla. Pide a un administrador el permiso «Caja».');
        }
        return false;
    }

    cobrarAFiado() {
        if (!this._cajaPermiteCobrar()) return;
        if (!this.clientesManager.fiadoActivo()) {
            this.uiManager.advertencia('El fiado está desactivado. Un administrador puede activarlo en Configuración.');
            return;
        }
        if (this.ventasManager.obtenerVentaActual().length === 0) {
            this.uiManager.advertencia('Agrega productos a la venta antes de fiar');
            return;
        }
        if (this._cobro) {
            this.uiManager.advertencia('Hay un cobro con tarjeta en curso. Termínalo o cancélalo antes de fiar.');
            return;
        }
        this.cajaUI.abrirClientes('elegir', (cliente) => this.finalizarVenta({ metodoPago: 'fiado', cliente }));
    }

    /**
     * Registra la venta. ventasManager guarda venta, stock y número de ticket en
     * una sola operación; aquí solo se validan datos y se informa el resultado.
     */
    async finalizarVenta(opcionesPago = {}) {
        const items = this.ventasManager.obtenerVentaActual();
        if (items.length === 0) {
            this.uiManager.advertencia('No hay productos en la venta');
            return { success: false };
        }

        const total      = this.ventasManager.calcularTotal();
        const metodoPago = opcionesPago.metodoPago || 'efectivo';

        if (metodoPago === 'efectivo') {
            if (!this._cajaPermiteCobrar()) return { success: false };
            if (this._cobro) {
                this.uiManager.advertencia('Hay un cobro con tarjeta en curso. Termínalo o cancélalo antes de cobrar en efectivo.');
                return { success: false };
            }
            const pago = redondearMoneda(parseFloat(document.getElementById('pagoCliente').value) || 0);
            if (pago < total) {
                this.uiManager.advertencia('El pago es insuficiente');
                return { success: false };
            }
            // Respaldo de C-03: un cambio desproporcionado suele ser un código de
            // barras tecleado por error en «Pago». Se pide confirmar antes de cobrar.
            const cambio = redondearMoneda(pago - total);
            if (cambio > 50000 && !opcionesPago.cambioConfirmado) {
                const ok = await this.uiManager.confirmar(
                    `El pago es $${pago.toFixed(2)} y el cambio sería $${cambio.toFixed(2)}. ` +
                    '¿Seguro que el cliente pagó esa cantidad?',
                    { tipo: 'advertencia', titulo: 'Cambio muy alto', textoAceptar: 'Sí, cobrar', textoCancelar: 'Revisar' });
                if (!ok) {
                    const campoPago = document.getElementById('pagoCliente');
                    campoPago?.focus(); campoPago?.select();
                    return { success: false };
                }
            }
            opcionesPago = { ...opcionesPago, pago };
        }

        this._bloquearBotonesCobro(true);
        let resultado;
        try {
            resultado = await this.ventasManager.finalizarVenta(opcionesPago);
        } finally {
            this._bloquearBotonesCobro(false);
        }
        if (!resultado.success) {
            if (!resultado.enProceso) this.uiManager.error(resultado.message);
            return resultado;
        }

        // La venta ya está guardada: se cierra el cobro con tarjeta si lo había
        if (metodoPago === 'tarjeta') {
            this._finalizarCobro();
            this.cerrarModal('modalCobrarTarjeta');
        }
        document.getElementById('pagoCliente').value = '';
        document.getElementById('cambioVenta').value = '';
        this.actualizarVistaVentaActual();

        const venta  = resultado.venta;
        const ticket = resultado.ticket;
        this._ultimaVenta = { venta, ticket };

        // UX-04: sin cuadros. El cambio queda grande en pantalla, el ticket es
        // opcional y la siguiente venta empieza sola.
        const notas = [];
        if (resultado.sinConexion) {
            notas.push(`Guardada sin conexión con ticket provisional ${ticket}. Se sincroniza sola cuando vuelva internet.`);
        }
        if (venta.incidencias?.length) {
            notas.push(`Revisa el inventario: ${venta.incidencias.join(' · ')}`);
        }
        const banner = document.getElementById('resultadoCobro');
        if (banner) {
            document.getElementById('resultadoCobroTicket').textContent =
                `Venta ${ticket} guardada · Total $${venta.total.toFixed(2)}` +
                (metodoPago === 'tarjeta' ? ' · Tarjeta' : metodoPago === 'fiado' ? ' · Fiado' : '');
            const saldoCliente = metodoPago === 'fiado' && venta.cliente
                ? this.clientesManager.saldoTrasVenta(venta.cliente.id, venta) : null;
            document.getElementById('resultadoCobroCambio').textContent = metodoPago === 'efectivo'
                ? `CAMBIO $${venta.cambio.toFixed(2)}`
                : metodoPago === 'fiado'
                    ? `Anotado a ${venta.cliente?.nombre || 'el cliente'}${saldoCliente != null ? ` · debe $${saldoCliente.toFixed(2)}` : ''}`
                    : 'Pago con tarjeta aprobado';
            document.getElementById('resultadoCobroNota').textContent = notas.join('\n');
            banner.classList.toggle('con-nota', notas.length > 0);
            banner.classList.remove('hidden');
        }
        this.actualizarIndicadorConexion();
        document.getElementById('buscarVenta')?.focus();
        return resultado;
    }

    // ============================================================
    // COBRO CON TARJETA — MERCADO PAGO (Orders API v1)
    // ============================================================

    /**
     * A-01: al abrir la app, un cobro con tarjeta que quedó sin resolver (se
     * recargó la página o se cerró el navegador con la order en la terminal)
     * se consulta a Mercado Pago:
     *   · terminó sin pago → se libera el carrito;
     *   · sigue activo o ya se pagó → se reabre la ventana de cobro para
     *     registrar la venta o cancelarlo, como si nunca se hubiera cerrado.
     * Sin respuesta de Mercado Pago el carrito sigue bloqueado y se reintenta
     * al volver la conexión: así no se cobra dos veces ni se pierde un pago.
     */
    async _revisarCobroTarjetaPendiente() {
        const pendiente = this.ventasManager.cobroTarjetaPendiente();
        if (!pendiente || this._cobro || this._revisandoCobro) return;
        this._revisandoCobro = true;
        try {
            const order  = await this.mercadoPagoManager.obtenerEstadoOrder(pendiente.orderId);
            const estado = order?.status || null;
            if (this._cobro || !this.ventasManager.cobroTarjetaPendiente()) return;

            if (!estado) {
                this.uiManager.advertencia(
                    `Hay un cobro con tarjeta de $${pendiente.total.toFixed(2)} sin confirmar (folio MP ${pendiente.orderId}). ` +
                    'No se pudo consultar a Mercado Pago: el carrito queda bloqueado y se revisará al volver la conexión. ' +
                    'No lo cobres de otra forma todavía.',
                    { titulo: 'Cobro con tarjeta pendiente', persistente: true });
                window.addEventListener('online', () => this._revisarCobroTarjetaPendiente(), { once: true });
                return;
            }

            if (['canceled', 'expired', 'failed', 'refunded'].includes(estado)) {
                this.ventasManager.olvidarCobroTarjeta();
                this.ventasManager.bloquearPorCobro(false);
                this.auditoriaManager.registrar('PAGO_TARJETA_CANCELADO', {
                    terminal: pendiente.terminal?.nombre || '-',
                    orderId:  pendiente.orderId,
                    monto:    `$${pendiente.total.toFixed(2)}`,
                    motivo:   `Recuperado al abrir la app: ${estado}`
                });
                this.actualizarVistaVentaActual();
                this.uiManager.info(
                    `El cobro con tarjeta que quedó pendiente terminó sin pago (${this.mercadoPagoManager.describirEstado(estado).texto}). ` +
                    'El carrito está libre: cóbralo de nuevo.',
                    { titulo: 'Cobro con tarjeta', duracion: 12000 });
                return;
            }

            this.abrirModalCobrarTarjeta({ recuperado: { ...pendiente, estado } });
        } catch (error) {
            console.error('[MP] No se pudo revisar el cobro pendiente:', error);
        } finally {
            this._revisandoCobro = false;
        }
    }

    abrirModalCobrarTarjeta({ recuperado = null } = {}) {
        // Cobro en curso: volver a mostrarlo, sin olvidar su order
        if (this._cobro) { this.abrirModal('modalCobrarTarjeta'); return; }
        // A-01: un cobro que quedó en curso antes de recargar la página
        if (recuperado) { this._reabrirCobroRecuperado(recuperado); return; }
        if (!this.usuariosManager.puedeCobrarConTarjeta()) {
            this.uiManager.advertencia(MENSAJE_SIN_COMPLEMENTO, { titulo: 'Cobro con tarjeta' });
            return;
        }
        if (!this._cajaPermiteCobrar()) return;

        if (navigator.onLine === false) {
            this.uiManager.advertencia('El cobro con tarjeta necesita internet. Sin conexión solo se puede cobrar en efectivo.');
            return;
        }

        const items = this.ventasManager.obtenerVentaActual();
        if (items.length === 0) {
            this.uiManager.advertencia('Agrega productos a la venta antes de cobrar con tarjeta');
            return;
        }

        const terminales = this.terminalesManager.obtenerActivas();
        if (terminales.length === 0) {
            this.uiManager.advertencia('No hay terminales registradas. Ve a Configuración → Terminales para agregar una.');
            return;
        }

        this._pintarVentanaCobro(this.ventasManager.calcularTotal(), terminales);
    }

    /** Ventana de cobro con tarjeta (paso 1: elegir terminal; paso 2: estado de la order) */
    _pintarVentanaCobro(total, terminales) {
        const contenedor = document.getElementById('cobrarTarjetaContenido');
        if (!contenedor) return false;

        this.mercadoPagoManager.limpiarOrderActual();

        const testBadge = MP_IS_TEST_MODE
            ? '<span class="mp-test-badge">🧪 Modo prueba</span>'
            : '';

        contenedor.innerHTML = `
            <div id="mpPaso1">
                <div class="mp-total-badge">
                    <span class="mp-total-label">Total a cobrar ${testBadge}</span>
                    <span class="mp-total-amount">$${total.toFixed(2)}</span>
                </div>

                <div class="form-group mp-terminal-field">
                    <label>
                        🖥️ Seleccionar terminal
                    </label>
                    <select id="mpSelectTerminal" class="mp-terminal-select">
                        <option value="">-- Elige una terminal --</option>
                        ${terminales.map(t => `
                            <option value="${esc(t.id)}"
                                    data-terminal-id="${esc(t.terminalId)}"
                                    data-nombre="${esc(t.nombre)}">
                                ${esc(t.nombre)} (${esc(t.terminalId)})
                            </option>
                        `).join('')}
                    </select>
                </div>

                <div class="mp-actions form-actions">
                    <button id="btnMPEnviar" class="btn-mp-confirmar">
                        💳 Enviar cobro a terminal
                    </button>
                    <button id="btnMPCancelarPaso1" class="btn-mp-cancelar">
                        Cancelar
                    </button>
                </div>
            </div>

            <div id="mpPaso2" class="hidden">
                <div class="mp-estado-container" id="mpEstadoContenedor">
                    <span id="mpEstadoIcono" class="mp-estado-icono">📡</span>
                    <p id="mpEstadoTexto" class="mp-estado-texto">Enviando a terminal...</p>
                    <p id="mpEstadoSub" class="mp-estado-sub"></p>
                    <div id="mpOrderIdBadge" class="mp-order-id-badge hidden"></div>
                </div>

                <div class="mp-progress-bar" id="mpProgressBar">
                    <div class="mp-progress-fill"></div>
                </div>

                <div class="mp-actions">
                    <button id="btnMPConfirmar" class="btn-mp-confirmar hidden">
                        ✅ Confirmar pago recibido
                    </button>
                    <button id="btnMPCancelarIntent" class="btn-mp-cancelar">
                        ❌ Cancelar cobro
                    </button>
                </div>

                ${MP_IS_TEST_MODE ? `
                <div class="mp-simulator-section" id="mpSimulador">
                    <div class="mp-simulator-title">
                        Simulador de pago (solo en modo prueba)
                    </div>
                    <p class="field-hint mb-sm">
                        Como no hay terminal física, simula el resultado del pago:
                    </p>
                    <div class="mp-simulator-btns">
                        <button id="btnSimulateApproved" class="btn-simulate btn-simulate-approved">
                            ✅ Simular pago aprobado
                        </button>
                        <button id="btnSimulateRejected" class="btn-simulate btn-simulate-rejected">
                            ❌ Simular pago rechazado
                        </button>
                        <button id="btnSimulateCancel" class="btn-simulate btn-simulate-cancel">
                            🚫 Simular cancelación
                        </button>
                    </div>
                </div>
                ` : ''}
            </div>
        `;

        document.getElementById('btnMPEnviar')?.addEventListener('click',       () => this._enviarCobroATerminal());
        document.getElementById('btnMPCancelarPaso1')?.addEventListener('click', () => this._cancelarCobroTarjeta());
        document.getElementById('btnMPCancelarIntent')?.addEventListener('click', () => this._cancelarCobroTarjeta());
        document.getElementById('btnMPConfirmar')?.addEventListener('click',     () => this._confirmarPagoTarjeta());

        if (MP_IS_TEST_MODE) {
            document.getElementById('btnSimulateApproved')?.addEventListener('click', () => this._simularEstado('processed'));
            document.getElementById('btnSimulateRejected')?.addEventListener('click', () => this._simularEstado('failed'));
            document.getElementById('btnSimulateCancel')?.addEventListener('click',   () => this._simularEstado('canceled'));
        }

        this.abrirModal('modalCobrarTarjeta');
        return true;
    }

    /**
     * Reconstruye la ventana de cobro de una order que siguió viva tras una
     * recarga (A-01): la terminal puede estar cobrando, o ya cobró.
     */
    _reabrirCobroRecuperado(pendiente) {
        const terminal = pendiente.terminal || {};
        const contenedor = document.getElementById('cobrarTarjetaContenido');
        if (!contenedor) return;

        if (this.ventasManager.obtenerVentaActual().length === 0) {
            // El carrito se perdió (datos del navegador borrados a medias): sin
            // productos no hay venta que registrar; se avisa para conciliarlo a mano.
            this.ventasManager.olvidarCobroTarjeta();
            this.ventasManager.bloquearPorCobro(false);
            this.uiManager.error(
                `El cobro con folio MP ${pendiente.orderId} por $${pendiente.total.toFixed(2)} sigue ${pendiente.estado === 'processed' ? 'PAGADA' : 'activa'} ` +
                'pero ya no está el carrito que se cobraba. Revisa la terminal y tu cuenta de Mercado Pago, y captura la venta a mano.',
                { titulo: 'Cobro con tarjeta pendiente', persistente: true });
            return;
        }

        // La ventana de siempre, con la única terminal que importa
        const pintada = this._pintarVentanaCobro(pendiente.total, [{
            id: terminal.id || '', terminalId: terminal.terminalId || '', nombre: terminal.nombre || 'Terminal'
        }]);
        if (!pintada) return;

        const cobro = {
            terminal: { id: terminal.id, terminalId: terminal.terminalId, nombre: terminal.nombre },
            total:    pendiente.total,
            orderId:  pendiente.orderId,
            creando:  false,
            cancelarSolicitado: false,
            cancelando: false,
            pagado:     pendiente.estado === 'processed',
            simulado:   false,
            registrando: false,
            recuperado: true
        };
        this._cobro = cobro;
        this._actualizarBotonTarjeta();
        this.ventasManager.bloquearPorCobro(true);
        this.mercadoPagoManager.restaurarOrderActual({
            id: pendiente.orderId, terminalId: terminal.terminalId, monto: pendiente.total, status: pendiente.estado
        });

        document.getElementById('mpPaso1')?.classList.add('hidden');
        document.getElementById('mpPaso2')?.classList.remove('hidden');
        const orderBadge = document.getElementById('mpOrderIdBadge');
        if (orderBadge) {
            orderBadge.textContent = `Folio MP: ${pendiente.orderId} (recuperado)`;
            orderBadge.classList.remove('hidden');
        }
        this._actualizarEstadoMP(pendiente.estado);

        if (!ESTADOS_FINALES_MP.includes(pendiente.estado)) {
            this.mercadoPagoManager.setOnEstadoCambia((estado, order) => {
                this._actualizarEstadoMP(estado, order?.transactions?.payments?.[0]?.status_detail);
                this._auditarCierreTarjeta(estado);
            });
            this.mercadoPagoManager.iniciarPolling(pendiente.orderId);
        }
        this.uiManager.advertencia(
            pendiente.estado === 'processed'
                ? `El cobro con tarjeta de $${pendiente.total.toFixed(2)} SÍ se aprobó, pero la venta no se registró. Pulsa «Confirmar pago recibido».`
                : 'Hay un cobro con tarjeta en curso desde antes de recargar. Termínalo en la terminal o cancélalo.',
            { titulo: 'Cobro con tarjeta recuperado', duracion: 15000 });
    }

    /** Olvida el cobro. Llamar SOLO cuando ya no puede cobrar o la venta se guardó */
    _finalizarCobro() {
        this.mercadoPagoManager.limpiarOrderActual();
        this.ventasManager.olvidarCobroTarjeta();
        this.ventasManager.bloquearPorCobro(false);
        clearTimeout(this._avisoTerminal);
        this._cobro = null;
        this._actualizarBotonTarjeta();
        setTimeout(() => this._aplicarCambioDePerfilPendiente(), 0);
    }

    _volverAPaso1(mensaje) {
        this._finalizarCobro();
        document.getElementById('mpPaso2')?.classList.add('hidden');
        document.getElementById('mpPaso1')?.classList.remove('hidden');
        // Se debe leer sí o sí: puede haber un cobro pendiente en la terminal
        this.uiManager.alertaModal(mensaje, { tipo: 'error', titulo: 'No se envió el cobro' });
    }

    async _enviarCobroATerminal() {
        if (this._cobro) return; // doble clic

        const select    = document.getElementById('mpSelectTerminal');
        const option    = select?.selectedOptions[0];
        const firestoreId = select?.value;
        const terminalId  = option?.dataset.terminalId;
        const nombre      = option?.dataset.nombre;

        if (!firestoreId || !terminalId) {
            this.uiManager.advertencia('Selecciona una terminal');
            return;
        }

        const items = this.ventasManager.obtenerVentaActual();
        if (items.length === 0) { this.uiManager.advertencia('No hay productos en la venta'); return; }

        // Desde aquí el carrito no puede cambiar: es lo que se va a cobrar
        const cobro = {
            terminal: { id: firestoreId, terminalId, nombre },
            total:    this.ventasManager.calcularTotal(),
            orderId:  null,
            creando:  true,
            cancelarSolicitado: false,
            cancelando: false,
            pagado:     false,
            simulado:   false,
            registrando: false
        };
        this._cobro = cobro;
        this.ventasManager.bloquearPorCobro(true);

        const descripcion = items.length === 1
            ? items[0].producto.nombre
            : `Venta de ${items.length} productos`;

        document.getElementById('mpPaso1').classList.add('hidden');
        document.getElementById('mpPaso2').classList.remove('hidden');

        if (MP_IS_TEST_MODE) {
            document.getElementById('mpSimulador')?.classList.add('hidden');
        }

        this._actualizarEstadoMP('created');

        // Comprobar existencias ANTES de cobrar al cliente
        const disponibilidad = await this.ventasManager.verificarDisponibilidad();
        if (!disponibilidad.success) {
            this._volverAPaso1(`❌ ${disponibilidad.message}\nNo se envió ningún cobro.`);
            return;
        }
        // Fuera de modo PDV la order no llega a la terminal
        const lista = await this.terminalesManager.comprobarListaParaCobrar(terminalId, this.mercadoPagoManager);
        if (!lista.ok) {
            this._volverAPaso1(`❌ ${lista.mensaje}\nNo se envió ningún cobro.`);
            return;
        }
        if (cobro.cancelarSolicitado) {
            this._finalizarCobro();
            this.cerrarModal('modalCobrarTarjeta');
            return;
        }

        const resultado = await this.mercadoPagoManager.crearOrder(terminalId, cobro.total, descripcion,
            { referencia: this.ventasManager.referenciaCobro() });

        if (!resultado.success) {
            this._volverAPaso1(`❌ No se pudo enviar el cobro a la terminal:\n${resultado.mensaje}\n\nAntes de reintentar, confirma que la terminal no muestre un cobro pendiente.`);
            return;
        }

        cobro.orderId = resultado.orderId;
        cobro.creando = false;
        // A-01: la order queda anotada con el carrito, por si se cierra el navegador
        this.ventasManager.registrarCobroTarjeta({ orderId: resultado.orderId, terminal: cobro.terminal, total: cobro.total });

        const orderBadge = document.getElementById('mpOrderIdBadge');
        if (orderBadge) {
            orderBadge.textContent = `Folio MP: ${resultado.orderId}`;
            orderBadge.classList.remove('hidden');
        }

        if (MP_IS_TEST_MODE) {
            document.getElementById('mpSimulador')?.classList.remove('hidden');
        }

        this.auditoriaManager.registrar('PAGO_TARJETA_INICIADO', {
            terminal: nombre,
            terminalId,
            orderId:  resultado.orderId,
            monto:    `$${cobro.total.toFixed(2)}`
        });

        this.mercadoPagoManager.setOnEstadoCambia((estado, order) => {
            this._actualizarEstadoMP(estado, order?.transactions?.payments?.[0]?.status_detail);
            this._auditarCierreTarjeta(estado);
        });
        this.mercadoPagoManager.iniciarPolling(resultado.orderId);

        // El usuario pidió cancelar mientras la order se estaba creando
        if (cobro.cancelarSolicitado) await this._cancelarCobroTarjeta();
    }

    /** Deja en auditoría (una sola vez) un cobro que terminó sin pago */
    _auditarCierreTarjeta(estado, extra = {}) {
        const cobro = this._cobro;
        // Estados intermedios: se registran una vez, sin cerrar el cobro
        if (estado === 'action_required' && cobro && !cobro.accionAuditada) {
            cobro.accionAuditada = true;
            this.auditoriaManager.registrar('PAGO_TARJETA_ACCION', {
                terminal: cobro.terminal.nombre || '-',
                orderId:  cobro.orderId
            });
            return;
        }
        const tipo = { canceled: 'PAGO_TARJETA_CANCELADO', expired: 'PAGO_TARJETA_EXPIRADO',
                       failed: 'PAGO_TARJETA_FALLIDO', refunded: 'PAGO_TARJETA_REEMBOLSADO' }[estado];
        if (!cobro || !tipo || cobro.cierreAuditado) return;
        cobro.cierreAuditado = true;
        this.auditoriaManager.registrar(tipo, {
            terminal: cobro.terminal.nombre || '-',
            orderId:  cobro.orderId,
            monto:    `$${cobro.total.toFixed(2)}`,
            ...extra
        });
    }

    _actualizarEstadoMP(estado, detalle = '') {
        const info = this.mercadoPagoManager.describirEstado(estado);

        const iconoEl    = document.getElementById('mpEstadoIcono');
        const textoEl    = document.getElementById('mpEstadoTexto');
        const subEl      = document.getElementById('mpEstadoSub');
        const barEl      = document.getElementById('mpProgressBar');
        const btnConf    = document.getElementById('btnMPConfirmar');
        const btnCancel  = document.getElementById('btnMPCancelarIntent');

        if (iconoEl) {
            iconoEl.textContent = info.icono;
            if (ESTADOS_FINALES_MP.includes(estado)) {
                iconoEl.classList.add('static');
            } else {
                iconoEl.classList.remove('static');
            }
        }
        if (textoEl) { textoEl.textContent = info.texto; textoEl.style.color = info.color; }

        const subs = {
            'created':         'El cobro fue enviado. La terminal debería mostrar la pantalla de pago en breve.',
            'at_terminal':     'La terminal recibió la solicitud. Pide al cliente que acerque o inserte su tarjeta.',
            'processed':       '¡El pago fue aprobado! Confirma para registrar la venta en el sistema.',
            'canceled':        'El pago fue cancelado. Puedes intentar de nuevo o cobrar en efectivo.',
            'expired':         'El cobro expiró sin pagarse (15 min). Intenta de nuevo.',
            'failed':          'El pago fue rechazado. Intenta de nuevo o cobra en efectivo.',
            'refunded':        'El pago fue reembolsado al cliente. La venta no se registró como cobrada.',
            'action_required': 'La terminal requiere una acción del cliente o del cajero. Revisa la pantalla de la terminal.'
        };
        if (subEl) {
            subEl.textContent = (subs[estado] || '') +
                (estado === 'failed' && detalle ? ` (${detalle})` : '');
        }

        // Si la terminal se queda sin mostrar el cobro, decir qué hacer
        clearTimeout(this._avisoTerminal);
        if (estado === 'created' || estado === 'at_terminal') {
            const orderId = this._cobro?.orderId;
            this._avisoTerminal = setTimeout(() => {
                if (!subEl || !this._cobro || this._cobro.orderId !== orderId) return;
                subEl.textContent = '¿La terminal no muestra el cobro? Pulsa "Actualizar" o el botón verde en ella. ' +
                    'Si sigue igual, pulsa "Cancelar cobro", reinicia la terminal, actualiza su software y vuelve a intentar.';
            }, 30000);
        }

        if (btnConf) {
            if (estado === 'processed') btnConf.classList.remove('hidden');
            else btnConf.classList.add('hidden');
        }

        if (btnCancel) {
            if (estado === 'processed') {
                btnCancel.disabled    = true;
                btnCancel.textContent = '✅ Pago exitoso';
            } else if (['canceled', 'expired', 'failed', 'refunded'].includes(estado)) {
                btnCancel.disabled    = false;
                btnCancel.textContent = 'Cerrar';
            }
        }

        if (ESTADOS_FINALES_MP.includes(estado)) {
            if (barEl) barEl.style.display = 'none';
        }
    }

    _simularEstado(estado) {
        if (!MP_IS_TEST_MODE || !this._cobro?.orderId) return;
        this.mercadoPagoManager.marcarSimulado(estado);
        this._actualizarEstadoMP(estado);

        if (estado === 'failed' || estado === 'canceled' || estado === 'expired') {
            const tipo = estado === 'canceled' ? 'PAGO_TARJETA_CANCELADO'
                       : estado === 'expired'  ? 'PAGO_TARJETA_EXPIRADO'
                       : 'PAGO_TARJETA_FALLIDO';
            this.auditoriaManager.registrar(tipo, {
                terminal: this._cobro.terminal.nombre || '-',
                motivo:   `Simulado: ${estado}`
            });
        }
    }

    /**
     * Cierra la ventana de cobro. Solo la cierra si es seguro que la terminal ya
     * no puede cobrar; si no, la conserva para no cobrar dos veces ni perder
     * un pago.
     */
    async _cancelarCobroTarjeta() {
        const cobro = this._cobro;
        if (!cobro) { this.cerrarModal('modalCobrarTarjeta'); return; }
        if (cobro.registrando || cobro.cancelando) return;

        if (cobro.pagado) {
            this.uiManager.alerta('⚠️ El pago ya fue aprobado. Pulsa el botón para registrar la venta; no la cobres otra vez.');
            return;
        }
        if (cobro.creando) {
            cobro.cancelarSolicitado = true;
            const sub = document.getElementById('mpEstadoSub');
            if (sub) sub.textContent = 'Se cancelará en cuanto el cobro termine de enviarse…';
            return;
        }

        const order = this.mercadoPagoManager.obtenerOrderActual();
        const yaInactiva = ['canceled', 'expired', 'failed', 'refunded'].includes(order?.status);

        if (!yaInactiva) {
            cobro.cancelando = true;
            const resultado = await this.mercadoPagoManager.cancelarOrder(cobro.orderId);
            cobro.cancelando = false;

            // Mientras se esperaba, la consulta periódica pudo cerrar este cobro
            if (this._cobro !== cobro) return;

            if (!resultado.success) {
                if (resultado.pendiente) {
                    // La consulta periódica avisará cuando pase a "cancelado"
                    const sub = document.getElementById('mpEstadoSub');
                    clearTimeout(this._avisoTerminal);
                    if (sub) sub.textContent = resultado.mensaje;
                    return;
                }
                if (resultado.pagada) {
                    cobro.pagado = true;
                    this._actualizarEstadoMP('processed');
                }
                this.uiManager.alerta(`ℹ️ ${resultado.mensaje}`);
                return;
            }

            this._auditarCierreTarjeta('canceled');
        }

        this._finalizarCobro();
        this.cerrarModal('modalCobrarTarjeta');
    }

    async _confirmarPagoTarjeta() {
        const cobro = this._cobro;
        if (!cobro?.orderId || cobro.registrando) return;
        cobro.registrando = true;

        const boton = document.getElementById('btnMPConfirmar');
        if (boton) boton.disabled = true;
        const permitirReintento = () => {
            cobro.registrando = false;
            if (boton) boton.disabled = false;
        };

        if (!cobro.pagado) {
            // Se vuelve a preguntar a Mercado Pago: la pantalla no es prueba de pago
            const verificacion = await this.mercadoPagoManager.verificarPagoAprobado(
                cobro.orderId, { permitirSimulado: MP_IS_TEST_MODE });
            if (!verificacion.aprobado) {
                permitirReintento();
                this.uiManager.alerta(`❌ ${verificacion.mensaje || 'El pago no está aprobado.'}`);
                return;
            }
            cobro.pagado   = true;
            cobro.simulado = !!verificacion.simulado;
            this.auditoriaManager.registrar('PAGO_TARJETA_CONFIRMADO', {
                terminal: cobro.terminal.nombre,
                orderId:  cobro.orderId,
                monto:    `$${cobro.total.toFixed(2)}`,
                ...(cobro.simulado && { simulado: 'Sí (prueba local)' })
            });
        }

        // La order se conserva hasta que la venta quede guardada
        const resultado = await this.finalizarVenta({
            metodoPago: 'tarjeta',
            cobroConfirmado: true,
            infoTarjeta: {
                terminalNombre: cobro.terminal.nombre,
                terminalId:     cobro.terminal.terminalId,
                orderId:        cobro.orderId,
                montoCobrado:   cobro.total,
                ...(cobro.simulado && { simulado: true })
            }
        });

        if (!resultado.success) {
            permitirReintento();
            if (boton) {
                boton.textContent = '🔁 Reintentar registrar la venta';
                boton.classList.remove('hidden');
            }
        }
    }

    // ============================================================
    // PROVEEDORES
    // ============================================================
    inicializarProveedores() {
        document.getElementById('formProveedor').addEventListener('submit', (e) => {
            e.preventDefault();
            this.registrarProveedor();
        });
        document.getElementById('tipoReparto').addEventListener('change', () => this.toggleTipoReparto());
        this.establecerFechasMinimas();
        document.getElementById('buscarProveedor').addEventListener('input', () => this.actualizarVistaProveedores());

        document.getElementById('tablaProveedores').addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            const { accion, id, listaId } = btn.dataset;
            if (accion === 'eliminar-proveedor')      this.eliminarProveedor(id);
            if (accion === 'marcar-visita')           this.marcarVisita(id);
            if (accion === 'editar-proveedor')        this.mostrarModalEditarProveedor(id);
            if (accion === 'ver-detalle-proveedor')   this.mostrarModalDetalleProveedor(id);
            if (accion === 'pedido-frecuente-rapido') this.crearPedidoRapidoFrecuente(id, listaId);
        });

        document.getElementById('formEditarProveedor').addEventListener('submit', (e) => {
            e.preventDefault();
            this.guardarEdicionProveedor();
        });
        document.getElementById('btnConfirmarSiguienteVisita').addEventListener('click', () => this.confirmarSiguienteVisita());
    }

    establecerFechasMinimas() {
        const hoy      = new Date();
        const fechaHoy = `${hoy.getFullYear()}-${String(hoy.getMonth()+1).padStart(2,'0')}-${String(hoy.getDate()).padStart(2,'0')}`;
        ['fechaVisita','siguienteVisitaFecha'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.setAttribute('min', fechaHoy);
        });
    }

    toggleTipoReparto() {
        const tipo = document.getElementById('tipoReparto').value;
        if (tipo === 'manual') {
            document.getElementById('grupoFechaManual')?.classList.remove('hidden');
            document.getElementById('grupoDiasConstantes')?.classList.add('hidden');
        } else {
            document.getElementById('grupoFechaManual')?.classList.add('hidden');
            document.getElementById('grupoDiasConstantes')?.classList.remove('hidden');
        }
    }

    async registrarProveedor() {
        if (!this.usuariosManager.tienePermiso('proveedores_crear')) {
            this.uiManager.advertencia('No tienes permiso para crear proveedores');
            return;
        }
        const tipoReparto = document.getElementById('tipoReparto').value;
        const proveedor   = {
            nombre:   document.getElementById('nombreProveedor').value,
            telefono: document.getElementById('telefonoProveedor').value,
            email:    document.getElementById('emailProveedor').value,
            tipoReparto
        };

        if (tipoReparto === 'manual') {
            proveedor.fechaVisita = document.getElementById('fechaVisita').value;
            if (!proveedor.fechaVisita) { this.uiManager.advertencia('Seleccione una fecha de visita'); return; }
            proveedor.diasReparto       = [];
            proveedor.frecuenciaReparto = 1;
        } else {
            const checkboxes = document.querySelectorAll('input[name="diasReparto"]:checked');
            proveedor.diasReparto = Array.from(checkboxes).map(cb => parseInt(cb.value));
            if (proveedor.diasReparto.length === 0) { this.uiManager.advertencia('Seleccione al menos un día de reparto'); return; }
            proveedor.frecuenciaReparto = parseInt(document.getElementById('frecuenciaReparto').value) || 1;
            proveedor.fechaVisita = this.proveedoresManager.calcularProximaFechaConstante(proveedor.diasReparto, proveedor.frecuenciaReparto);
        }

        const resultado = await this.proveedoresManager.agregar(proveedor);
        if (resultado.enProceso) return;
        if (resultado.success) {
            this.uiManager.exito(resultado.message);
            document.getElementById('formProveedor').reset();
            document.querySelectorAll('input[name="diasReparto"]').forEach(cb => cb.checked = false);
            document.getElementById('grupoFechaManual')?.classList.remove('hidden');
            document.getElementById('grupoDiasConstantes')?.classList.add('hidden');
            const body   = document.getElementById('bodyRegistrarProveedor');
            const header = document.getElementById('headerRegistrarProveedor');
            const icon   = header?.querySelector('.collapsible-toggle-icon');
            body?.classList.remove('open');
            header?.classList.remove('open');
            icon?.classList.remove('open');
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    _puedeEditarProveedores() {
        if (this.usuariosManager.tienePermiso('proveedores_editar')) return true;
        this.uiManager.advertencia('No tienes permiso para editar proveedores, su catálogo ni sus visitas');
        return false;
    }

    async marcarVisita(id) {
        if (!this._puedeEditarProveedores()) return;
        const proveedor = this.proveedoresManager.obtenerPorId(id);
        if (!proveedor) { this.uiManager.error('Error: Proveedor no encontrado'); return; }
        const fechaVista = proveedor.fechaVisita;
        if (!await this.uiManager.confirmar(`¿Marcar visita de "${proveedor.nombre}" como realizada?`, {
            titulo: 'Marcar visita', textoAceptar: 'Marcar como realizada'
        })) return;

        const resultado = await this.proveedoresManager.marcarVisitaRealizada(id, fechaVista);
        if (!resultado.success) {
            if (!resultado.enProceso) this.uiManager.error(resultado.message);
            return;
        }
        if (resultado.proximaFecha) {
            // Reparto constante: la siguiente ya quedó programada en la misma operación
            this.uiManager.exito(`Visita marcada. Próxima visita programada automáticamente: ${resultado.proximaFecha}`);
            return;
        }
        document.getElementById('siguienteVisitaId').value = id;
        const manana = new Date();
        manana.setDate(manana.getDate() + 1);
        document.getElementById('siguienteVisitaFecha').value = aFechaISOLocal(manana);
        this.abrirModal('modalSiguienteVisita');
    }

    async confirmarSiguienteVisita() {
        const proveedorId = document.getElementById('siguienteVisitaId').value;
        const nuevaFecha  = document.getElementById('siguienteVisitaFecha').value;
        if (nuevaFecha) {
            const resultado = await this.proveedoresManager.programarSiguienteVisita(proveedorId, nuevaFecha);
            if (!resultado.success) { this.uiManager.error(resultado.message); return; }
        }
        this.cerrarModal('modalSiguienteVisita');
    }

    mostrarModalEditarProveedor(id) {
        if (!this.usuariosManager.tienePermiso('proveedores_editar')) {
            this.uiManager.advertencia('No tienes permiso para editar proveedores');
            return;
        }
        const proveedor = this.proveedoresManager.obtenerPorId(id);
        if (!proveedor) { this.uiManager.error('Error: Proveedor no encontrado'); return; }

        this._proveedorEnEdicion = { ...proveedor, diasReparto: [...(proveedor.diasReparto || [])] };
        document.getElementById('editProveedorId').value          = proveedor.id;
        document.getElementById('editTipoRepartoProveedor').value = proveedor.tipoReparto;
        document.getElementById('editNombreProveedor').value      = proveedor.nombre;
        document.getElementById('editTelefonoProveedor').value    = proveedor.telefono || '';
        document.getElementById('editEmailProveedor').value       = proveedor.email    || '';

        if (proveedor.tipoReparto === 'constante') {
            document.getElementById('editGrupoFechaManual').classList.add('hidden');
            document.getElementById('editGrupoDiasConstantes').classList.remove('hidden');
            document.querySelectorAll('input[name="editDiasReparto"]').forEach(cb => {
                cb.checked = proveedor.diasReparto?.includes(parseInt(cb.value)) || false;
            });
            document.getElementById('editFrecuenciaReparto').value = proveedor.frecuenciaReparto || 1;
        } else {
            document.getElementById('editGrupoFechaManual').classList.remove('hidden');
            document.getElementById('editGrupoDiasConstantes').classList.add('hidden');
            const campoFecha = document.getElementById('editFechaVisita');
            const hoy        = aFechaISOLocal(new Date());
            const actual     = proveedor.fechaVisita || '';
            // Permite conservar una fecha atrasada; una fecha NUEVA la valida el módulo
            campoFecha.setAttribute('min', actual && actual < hoy ? actual : hoy);
            campoFecha.value = actual;
        }
        this.abrirModal('modalEditarProveedor');
    }

    async guardarEdicionProveedor() {
        const proveedorId = document.getElementById('editProveedorId').value;
        const tipoReparto = document.getElementById('editTipoRepartoProveedor').value;
        const datos = {
            nombre:   document.getElementById('editNombreProveedor').value,
            telefono: document.getElementById('editTelefonoProveedor').value,
            email:    document.getElementById('editEmailProveedor').value,
            tipoReparto
        };
        if (tipoReparto === 'constante') {
            const checkboxes = document.querySelectorAll('input[name="editDiasReparto"]:checked');
            datos.diasReparto = Array.from(checkboxes).map(cb => parseInt(cb.value));
            if (datos.diasReparto.length === 0) { this.uiManager.advertencia('Seleccione al menos un día de reparto'); return; }
            datos.frecuenciaReparto = parseInt(document.getElementById('editFrecuenciaReparto').value) || 1;
        } else {
            datos.fechaVisita = document.getElementById('editFechaVisita').value;
        }
        const original  = this._proveedorEnEdicion?.id === proveedorId ? this._proveedorEnEdicion : null;
        const resultado = await this.proveedoresManager.actualizar(proveedorId, datos, original);
        if (resultado.enProceso) return;
        if (resultado.success) {
            this.cerrarModal('modalEditarProveedor');
            this.uiManager.exito('Proveedor actualizado exitosamente');
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    async eliminarProveedor(id) {
        if (!this.usuariosManager.tienePermiso('proveedores_eliminar')) {
            this.uiManager.advertencia('No tienes permiso para eliminar proveedores');
            return;
        }
        if (await this.uiManager.confirmar('¿Eliminar este proveedor?', {
            tipo: 'peligro', titulo: 'Eliminar proveedor', textoAceptar: 'Eliminar'
        })) {
            const resultado = await this.proveedoresManager.eliminar(id);
            if (!resultado.success && !resultado.enProceso) this.uiManager.error(resultado.message);
        }
    }

    actualizarVistaProveedores() {
        const busqueda  = document.getElementById('buscarProveedor').value;
        let proveedores = busqueda ? this.proveedoresManager.buscar(busqueda) : this.proveedoresManager.obtenerTodos();
        const tbody     = document.querySelector('#tablaProveedores tbody');
        this.uiManager.renderizarTablaProveedores(proveedores, tbody, this.proveedoresManager);
    }

    // ============================================================
    // DETALLE DE PROVEEDOR (Catálogo / Listas Frecuentes / Historial Visitas / Historial Compras)
    // ============================================================
    inicializarDetalleProveedor() {
        document.getElementById('detalleProveedorTabs')?.addEventListener('click', (e) => {
            const tabBtn = e.target.closest('[data-tab]');
            if (!tabBtn) return;
            this._cambiarTabDetalleProveedor(tabBtn.dataset.tab);
        });

        document.getElementById('formCatalogoProducto')?.addEventListener('submit', (e) => {
            e.preventDefault();
            this._agregarProductoAlCatalogo();
        });

        document.getElementById('tablaCatalogoProveedor')?.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            const { accion, clave, productoId } = btn.dataset;
            if (accion === 'quitar-producto-catalogo') this._quitarProductoDelCatalogo(clave, productoId || null);
        });

        document.getElementById('btnCrearPedidoDesdeDetalle')?.addEventListener('click', () => {
            if (!this._proveedorDetalleActual) return;
            this.cerrarModal('modalDetalleProveedor');
            this.abrirModalPedidoCatalogo(this._proveedorDetalleActual.id, 'nuevo');
        });

        // Delegación en el panel de Listas Frecuentes (se re-renderiza seguido)
        document.getElementById('panelDetalle_frecuente')?.addEventListener('click', (e) => {
            if (e.target.id === 'btnNuevaListaFrecuente') {
                this.cerrarModal('modalDetalleProveedor');
                this.abrirModalPedidoCatalogo(this._proveedorDetalleActual.id, 'frecuente', null, null);
                return;
            }
            const btn = e.target.closest('button[data-accion]');
            if (!btn) return;
            const { accion, listaId } = btn.dataset;
            if (accion === 'editar-lista-frecuente') {
                this.cerrarModal('modalDetalleProveedor');
                this.abrirModalPedidoCatalogo(this._proveedorDetalleActual.id, 'frecuente', null, listaId);
            }
            if (accion === 'eliminar-lista-frecuente') this._eliminarListaFrecuenteDetalle(listaId);
            if (accion === 'pedido-lista-frecuente')    this.crearPedidoRapidoFrecuente(this._proveedorDetalleActual.id, listaId);
        });
    }

    mostrarModalDetalleProveedor(id) {
        const proveedor = this.proveedoresManager.obtenerPorId(id);
        if (!proveedor) { this.uiManager.error('Proveedor no encontrado'); return; }

        this._proveedorDetalleActual = proveedor;

        document.getElementById('detalleProveedorNombre').textContent   = proveedor.nombre;
        document.getElementById('detalleProveedorTelefono').textContent = proveedor.telefono || 'Sin teléfono';
        document.getElementById('detalleProveedorEmail').textContent    = proveedor.email    || 'Sin email';

        this._poblarSelectProductosCatalogo();
        this._refrescarCatalogoDetalle();
        this._refrescarListasFrecuentesDetalle();
        this._refrescarHistorialVisitasDetalle();
        this._refrescarHistorialComprasDetalle();
        this._cambiarTabDetalleProveedor('catalogo');

        this.abrirModal('modalDetalleProveedor');
    }

    _cambiarTabDetalleProveedor(tab) {
        document.querySelectorAll('#detalleProveedorTabs [data-tab]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === tab);
        });
        ['catalogo', 'frecuente', 'visitas', 'compras'].forEach(t => {
            document.getElementById(`panelDetalle_${t}`)?.classList.toggle('hidden', t !== tab);
        });
    }

    _poblarSelectProductosCatalogo() {
        const select = document.getElementById('catalogoProductoSelect');
        if (!select) return;
        // Un producto solo puede estar en el catálogo de un proveedor: se ofrecen los libres
        const productos = this.productosManager.obtenerTodos()
            .filter(p => !this.proveedoresManager.proveedorDeProducto(p.clave, p.id));
        const elegido = select.value;
        select.innerHTML = '<option value="">-- Seleccione un producto --</option>' +
            productos.map(p => `<option value="${esc(p.id)}">${esc(p.nombre)} (Clave: ${esc(p.clave)})</option>`).join('');
        if (elegido && productos.some(p => p.id === elegido)) select.value = elegido;
    }

    /**
     * Resuelve una referencia guardada contra Productos EN VIVO. productoId es
     * el de la referencia guardada: identifica la entrada que se edita o quita.
     */
    _resolverReferencia(ref) {
        const producto = this.productosManager.obtenerPorReferencia(ref);
        return {
            productoId:     ref.productoId || null,
            idVigente:      producto?.id || null,
            productoClave:  producto ? producto.clave : ref.productoClave,
            productoNombre: producto ? producto.nombre : `Producto #${ref.productoClave}`,
            precioCompra:   producto ? producto.precioCompra : 0,
            esGranel:       !!producto?.esGranel,
            existe:         !!producto
        };
    }

    /** Resuelve el catálogo del proveedor contra Productos EN VIVO */
    _resolverCatalogo(proveedorId) {
        return this.proveedoresManager.obtenerProductosAsociados(proveedorId)
            .map(ref => this._resolverReferencia(ref));
    }

    /** Resuelve TODAS las listas frecuentes del proveedor contra Productos EN VIVO */
    _resolverListasFrecuentes(proveedorId) {
        return this.proveedoresManager.obtenerListasFrecuentes(proveedorId).map(lista => ({
            id:     lista.id,
            nombre: lista.nombre,
            items:  lista.items.map(i => ({ ...this._resolverReferencia(i), cantidad: i.cantidad }))
        }));
    }

    _refrescarCatalogoDetalle() {
        if (!this._proveedorDetalleActual) return;
        const proveedorActualizado = this.proveedoresManager.obtenerPorId(this._proveedorDetalleActual.id);
        if (proveedorActualizado) this._proveedorDetalleActual = proveedorActualizado;
        this._poblarSelectProductosCatalogo();
        const contenedor = document.getElementById('tablaCatalogoProveedor');
        this.uiManager.renderizarCatalogoProveedor(this._resolverCatalogo(this._proveedorDetalleActual.id), contenedor);
    }

    _refrescarListasFrecuentesDetalle() {
        if (!this._proveedorDetalleActual) return;
        const contenedor = document.getElementById('panelDetalle_frecuente');
        this.uiManager.renderizarListasFrecuentes(this._resolverListasFrecuentes(this._proveedorDetalleActual.id), contenedor);
    }

    _refrescarHistorialVisitasDetalle() {
        if (!this._proveedorDetalleActual) return;
        const visitas    = this.proveedoresManager.obtenerHistorialVisitas(this._proveedorDetalleActual.id);
        const contenedor = document.getElementById('panelDetalle_visitas');
        this.uiManager.renderizarHistorialVisitas(visitas, contenedor);
    }

    _refrescarHistorialComprasDetalle() {
        if (!this._proveedorDetalleActual) return;
        const compras    = this.pedidosManager.obtenerHistorialComprasPorProveedor(this._proveedorDetalleActual.id);
        const contenedor = document.getElementById('panelDetalle_compras');
        this.uiManager.renderizarHistorialComprasProveedor(compras, contenedor);
    }

    async _agregarProductoAlCatalogo() {
        if (!this._proveedorDetalleActual || !this._puedeEditarProveedores()) return;

        const productoId = document.getElementById('catalogoProductoSelect').value;
        const producto   = this.productosManager.obtenerPorId(productoId);

        if (!producto) { this.uiManager.advertencia('Selecciona un producto válido'); return; }

        const resultado = await this.proveedoresManager.agregarProductoAsociado(
            this._proveedorDetalleActual.id, producto.clave, producto.id);
        if (resultado.enProceso) return;

        if (resultado.success) {
            document.getElementById('formCatalogoProducto').reset();
            this._refrescarCatalogoDetalle();
            this.actualizarVistaProveedores();
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    async _quitarProductoDelCatalogo(clave, productoId = null) {
        if (!this._proveedorDetalleActual || !this._puedeEditarProveedores()) return;
        if (!await this.uiManager.confirmar('¿Quitar este producto del catálogo del proveedor?', {
            tipo: 'peligro', titulo: 'Quitar del catálogo', textoAceptar: 'Quitar'
        })) return;

        const resultado = await this.proveedoresManager.eliminarProductoAsociado(
            this._proveedorDetalleActual.id, clave, productoId);
        if (resultado.enProceso) return;

        if (resultado.success) {
            this._refrescarCatalogoDetalle();
            this.actualizarVistaProveedores();
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    async _eliminarListaFrecuenteDetalle(listaId) {
        if (!this._proveedorDetalleActual) return;
        if (!this.usuariosManager.tienePermiso('pedidos_gestionar')) {
            this.uiManager.advertencia('No tienes permiso para gestionar listas frecuentes');
            return;
        }
        if (!await this.uiManager.confirmar('¿Eliminar esta lista frecuente?', {
            tipo: 'peligro', titulo: 'Eliminar lista frecuente', textoAceptar: 'Eliminar'
        })) return;

        const resultado = await this.proveedoresManager.eliminarListaFrecuente(this._proveedorDetalleActual.id, listaId);
        if (resultado.success) {
            this._refrescarListasFrecuentesDetalle();
            this.actualizarVistaProveedores();
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    // ============================================================
    // MODAL MULTIPROPÓSITO: NUEVO PEDIDO / EDITAR PEDIDO / LISTA FRECUENTE
    // ============================================================
    inicializarPedidos() {
        document.getElementById('btnNuevoPedidoCatalogo')?.addEventListener('click', () => {
            this.abrirModalPedidoCatalogo(null, 'nuevo');
        });

        document.getElementById('pedidoCatalogoProveedor')?.addEventListener('change', (e) => {
            this._cargarCatalogoEnModalPedido(e.target.value);
        });

        document.getElementById('btnCrearPedidoCatalogo')?.addEventListener('click', () => {
            this._confirmarModalPedidoCatalogo();
        });

        document.getElementById('listaPedidosPendientes')?.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            const { accion, id } = btn.dataset;
            if (accion === 'completar-pedido')        this.abrirModalRecepcionPedido(id);
            if (accion === 'descargar-pedido')         this._descargarPedido(id);
            if (accion === 'editar-pedido')            this._editarPedido(id);
            if (accion === 'guardar-frecuente-pedido') this._guardarPedidoComoFrecuente(id);
            if (accion === 'eliminar-pedido')          this._eliminarPedido(id);
        });
    }

    actualizarVistaPedidos() {
        const puedeVerPedidos = this.usuariosManager.tienePermiso('pedidos');
        const seccionPedidos  = document.getElementById('seccionPedidosEmbebida');
        if (seccionPedidos) seccionPedidos.style.display = puedeVerPedidos ? 'block' : 'none';
        if (!puedeVerPedidos) return;

        const pendientes = this.pedidosManager.obtenerTodos().filter(p => !p.completado);
        const contenedor = document.getElementById('listaPedidosPendientes');
        this.uiManager.renderizarTablaPedidos(pendientes, contenedor);

        const puedeGestionar = this.usuariosManager.tienePermiso('pedidos_gestionar');
        const btnNuevo = document.getElementById('btnNuevoPedidoCatalogo');
        if (btnNuevo) btnNuevo.style.display = puedeGestionar ? 'inline-flex' : 'none';
    }

    /**
     * @param {string|null} proveedorIdPreset
     * @param {'nuevo'|'editar'|'frecuente'} modo
     * @param {string|null} pedidoId - requerido si modo === 'editar'
     * @param {string|null} listaId  - si modo === 'frecuente': id de la lista a editar, o null para crear una nueva
     */
    abrirModalPedidoCatalogo(proveedorIdPreset = null, modo = 'nuevo', pedidoId = null, listaId = null) {
        if (!this.usuariosManager.tienePermiso('pedidos_gestionar')) {
            this.uiManager.advertencia('No tienes permiso para gestionar pedidos');
            return;
        }

        this._modoPedidoModal          = modo;
        this._pedidoEditandoId         = pedidoId;
        this._listaFrecuenteEditandoId = listaId;

        const titulo       = document.querySelector('#modalPedidoCatalogo .modal-header h3');
        const btnConfirmar = document.getElementById('btnCrearPedidoCatalogo');
        const textosPorModo = {
            'nuevo':     { titulo: '🛒 Nuevo Pedido desde Catálogo', boton: '✅ Crear Pedido' },
            'editar':    { titulo: '✏️ Editar Pedido',                boton: '💾 Guardar Cambios' },
            'frecuente': { titulo: listaId ? '⭐ Editar Lista Frecuente' : '⭐ Nueva Lista Frecuente', boton: '💾 Guardar Lista Frecuente' }
        };
        if (titulo)       titulo.textContent = textosPorModo[modo].titulo;
        if (btnConfirmar) btnConfirmar.textContent = textosPorModo[modo].boton;

        // Campo "Nombre de la lista" solo visible en modo frecuente
        const grupoNombreLista = document.getElementById('pedidoCatalogoNombreListaGroup');
        const inputNombreLista = document.getElementById('pedidoCatalogoNombreLista');
        if (grupoNombreLista) grupoNombreLista.classList.toggle('hidden', modo !== 'frecuente');
        if (inputNombreLista) {
            if (modo === 'frecuente' && listaId && proveedorIdPreset) {
                const lista = this.proveedoresManager.obtenerListaFrecuentePorId(proveedorIdPreset, listaId);
                inputNombreLista.value = lista?.nombre || '';
            } else {
                inputNombreLista.value = '';
            }
        }

        const select = document.getElementById('pedidoCatalogoProveedor');
        const proveedores = this.proveedoresManager.obtenerTodos();
        select.innerHTML = '<option value="">-- Selecciona un proveedor --</option>' +
            proveedores.map(p => `<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join('');

        const pedidoAEditar = modo === 'editar' ? this.pedidosManager.obtenerPorId(pedidoId) : null;
        this._itemsPedidoAlAbrir = pedidoAEditar ? pedidoAEditar.items.map(i => ({ ...i })) : null;

        // En "editar" y "frecuente" el proveedor queda fijo
        select.disabled = (modo !== 'nuevo');

        if (proveedorIdPreset) {
            select.value = proveedorIdPreset;
            this._cargarCatalogoEnModalPedido(proveedorIdPreset);
        } else {
            document.getElementById('pedidoCatalogoContenedor').innerHTML =
                '<p class="empty-state">Selecciona un proveedor para ver su catálogo.</p>';
        }

        this.abrirModal('modalPedidoCatalogo');
    }

    _cargarCatalogoEnModalPedido(proveedorId) {
        const contenedor = document.getElementById('pedidoCatalogoContenedor');
        if (!proveedorId) {
            contenedor.innerHTML = '<p class="empty-state">Selecciona un proveedor para ver su catálogo.</p>';
            return;
        }

        let lineas = [];
        if (this._modoPedidoModal === 'editar' && this._pedidoEditandoId) {
            lineas = this._itemsPedidoAlAbrir || [];
        } else if (this._modoPedidoModal === 'frecuente' && this._listaFrecuenteEditandoId) {
            lineas = this.proveedoresManager
                .obtenerListaFrecuentePorId(proveedorId, this._listaFrecuenteEditandoId)?.items || [];
        }

        // Cada línea guardada se asigna a su producto del catálogo (por id si lo tiene)
        const llave = ref => this.productosManager.obtenerPorReferencia(ref)?.id
            || ref.productoId || `clave:${ref.productoClave}`;
        const pendientes = new Map(lineas.map(l => [llave(l), l]));

        const items = this._resolverCatalogo(proveedorId).map(item => {
            const k     = item.idVigente || item.productoId || `clave:${item.productoClave}`;
            const linea = pendientes.get(k);
            pendientes.delete(k);
            return { ...item, productoId: item.idVigente, cantidadInicial: linea?.cantidad || 0 };
        });

        // Al EDITAR un pedido no se pierden las líneas que ya no están en el catálogo
        if (this._modoPedidoModal === 'editar') {
            for (const linea of pendientes.values()) {
                const producto = this.productosManager.obtenerPorReferencia(linea);
                items.push({
                    productoId:      linea.productoId || producto?.id || null,
                    productoClave:   linea.productoClave,
                    productoNombre:  linea.productoNombre,
                    precioCompra:    Number(linea.precioCompra) || 0,
                    esGranel:        !!producto?.esGranel,
                    existe:          true,
                    cantidadInicial: linea.cantidad
                });
            }
        }

        this.uiManager.renderizarSelectorPedidoDesdeCatalogo(items, contenedor);
    }

    async _confirmarModalPedidoCatalogo() {
        const proveedorId = document.getElementById('pedidoCatalogoProveedor').value;
        if (!proveedorId) { this.uiManager.advertencia('Selecciona un proveedor'); return; }

        const proveedor = this.proveedoresManager.obtenerPorId(proveedorId);
        if (!proveedor) { this.uiManager.error('Proveedor no encontrado'); return; }

        const inputs = document.querySelectorAll('#pedidoCatalogoContenedor .input-cantidad-catalogo');
        const itemsCatalogo = Array.from(inputs).map(input => ({
            productoId:     input.dataset.idCatalogo || null,
            productoClave:  input.dataset.claveCatalogo,
            productoNombre: input.dataset.nombreCatalogo,
            precioCompra:   input.dataset.precioCatalogo,
            cantidad:       input.value
        }));

        let resultado;
        const boton = document.getElementById('btnCrearPedidoCatalogo');
        if (boton) boton.disabled = true;

        try {
        if (this._modoPedidoModal === 'nuevo') {
            resultado = await this.pedidosManager.crearPedidoDesdeCatalogo(proveedor, itemsCatalogo);
        } else if (this._modoPedidoModal === 'editar') {
            resultado = await this.pedidosManager.actualizarItemsPedido(
                this._pedidoEditandoId, itemsCatalogo, this._itemsPedidoAlAbrir);
        } else if (this._modoPedidoModal === 'frecuente') {
            const nombre = document.getElementById('pedidoCatalogoNombreLista')?.value || '';
            const itemsLista = itemsCatalogo.map(i => (
                { productoId: i.productoId, productoClave: i.productoClave, cantidad: i.cantidad }));
            resultado = this._listaFrecuenteEditandoId
                ? await this.proveedoresManager.actualizarListaFrecuente(proveedorId, this._listaFrecuenteEditandoId, { nombre, items: itemsLista })
                : await this.proveedoresManager.crearListaFrecuente(proveedorId, nombre, itemsLista);
        }
        } finally {
            if (boton) boton.disabled = false;
        }

        if (resultado.enProceso) return;
        if (resultado.success) {
            this.cerrarModal('modalPedidoCatalogo');
            const mensajes = {
                'nuevo':     '✅ Pedido creado correctamente',
                'editar':    '✅ Pedido actualizado correctamente',
                'frecuente': '✅ Lista frecuente guardada. Estará disponible mientras este proveedor tenga una visita programada.'
            };
            this.uiManager.alerta(mensajes[this._modoPedidoModal]);
            this.actualizarVistaPedidos();
            this.actualizarVistaProveedores();
            if (this._proveedorDetalleActual?.id === proveedorId) {
                this._refrescarCatalogoDetalle();
                this._refrescarListasFrecuentesDetalle();
            }
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    _descargarPedido(id) {
        const pedido = this.pedidosManager.obtenerPorId(id);
        if (pedido) this.pedidosManager.descargarTicketPedido(pedido);
    }

    _editarPedido(id) {
        const pedido = this.pedidosManager.obtenerPorId(id);
        if (!pedido) return;
        this.abrirModalPedidoCatalogo(pedido.proveedorId, 'editar', id);
    }

    async _guardarPedidoComoFrecuente(id) {
        if (!this.usuariosManager.tienePermiso('pedidos_gestionar')) {
            this.uiManager.advertencia('No tienes permiso para gestionar listas frecuentes');
            return;
        }
        const pedido = this.pedidosManager.obtenerPorId(id);
        if (!pedido) return;

        const nombreSugerido = `Pedido habitual — ${pedido.proveedorNombre}`;
        const nombre = await this.uiManager.prompt('Nombre para esta lista frecuente:', nombreSugerido, {
            titulo: 'Guardar como lista frecuente', etiqueta: 'Nombre de la lista',
            requerido: true, maxLength: 60, textoAceptar: 'Guardar'
        });
        if (!nombre) return;

        const items = pedido.items.map(i => (
            { productoId: i.productoId || null, productoClave: i.productoClave, cantidad: i.cantidad }));
        const resultado = await this.proveedoresManager.crearListaFrecuente(pedido.proveedorId, nombre, items);

        if (resultado.success) {
            this.uiManager.alerta('⭐ Lista frecuente guardada correctamente');
            this.actualizarVistaProveedores();
            if (this._proveedorDetalleActual?.id === pedido.proveedorId) this._refrescarListasFrecuentesDetalle();
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    async _eliminarPedido(id) {
        if (!this.usuariosManager.tienePermiso('pedidos_gestionar')) {
            this.uiManager.advertencia('No tienes permiso para eliminar pedidos');
            return;
        }
        if (!await this.uiManager.confirmar('¿Eliminar este pedido?', {
            tipo: 'peligro', titulo: 'Eliminar pedido', textoAceptar: 'Eliminar'
        })) return;
        const resultado = await this.pedidosManager.eliminarPedido(id);
        if (resultado.enProceso) return;
        if (!resultado.success) this.uiManager.error(resultado.message);
        else this.actualizarVistaPedidos();
    }

    /** Acceso rápido: crea un pedido nuevo usando UNA lista frecuente específica */
    async crearPedidoRapidoFrecuente(proveedorId, listaId) {
        if (!this.usuariosManager.tienePermiso('pedidos_gestionar')) {
            this.uiManager.advertencia('No tienes permiso para crear pedidos');
            return;
        }
        const proveedor = this.proveedoresManager.obtenerPorId(proveedorId);
        if (!proveedor) return;

        const lista = this.proveedoresManager.obtenerListaFrecuentePorId(proveedorId, listaId);
        if (!lista) { this.uiManager.advertencia('Esta lista frecuente ya no existe'); return; }

        const itemsCatalogo = lista.items.map(li => {
            const producto = this.productosManager.obtenerPorReferencia(li);
            return producto ? {
                productoId:     producto.id,
                productoClave:  producto.clave,
                productoNombre: producto.nombre,
                precioCompra:   producto.precioCompra,
                cantidad:       li.cantidad
            } : null;
        }).filter(Boolean);

        if (itemsCatalogo.length === 0) {
            this.uiManager.advertencia('Los productos de esta lista ya no existen en Productos');
            return;
        }

        const omitidos = lista.items.length - itemsCatalogo.length;
        const aviso    = omitidos > 0
            ? `${omitidos} producto(s) de la lista ya no existen y NO se incluirán.`
            : undefined;
        if (!await this.uiManager.confirmar(
            `¿Crear un nuevo pedido a "${proveedor.nombre}" con la lista "${lista.nombre}" (${itemsCatalogo.length} producto(s))?`,
            { titulo: 'Crear pedido', textoAceptar: 'Crear pedido', nota: aviso, tipo: omitidos > 0 ? 'advertencia' : 'pregunta' }
        )) return;

        const resultado = await this.pedidosManager.crearPedidoDesdeCatalogo(proveedor, itemsCatalogo);
        if (resultado.enProceso) return;
        if (resultado.success) {
            this.uiManager.alerta('✅ Pedido creado desde la lista frecuente');
            this.actualizarVistaPedidos();
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    /** «Crear pedido» desde la lista Por pedir del panel: cantidades sugeridas por producto */
    async crearPedidoDesdePorPedir(proveedorId) {
        if (!this.usuariosManager.tienePermiso('pedidos_gestionar')) {
            this.uiManager.advertencia('No tienes permiso para crear pedidos');
            return;
        }
        const proveedor = this.proveedoresManager.obtenerPorId(proveedorId);
        const grupo = this.dashboardManager.obtenerPorPedir().grupos.find(g => g.proveedor?.id === proveedorId);
        if (!proveedor || !grupo) { this.uiManager.info('Ya no hay productos por pedir a este proveedor'); return; }

        const itemsCatalogo = grupo.items.map(it => ({
            productoId:     it.producto.id,
            productoClave:  it.producto.clave,
            productoNombre: it.producto.nombre,
            precioCompra:   it.producto.precioCompra,
            cantidad:       it.sugerido
        }));
        if (!await this.uiManager.confirmar(
            `¿Crear un pedido a "${proveedor.nombre}" con ${itemsCatalogo.length} producto(s) por pedir? Podrás ajustar las cantidades antes de enviarlo.`,
            { titulo: 'Crear pedido', textoAceptar: 'Crear pedido' }
        )) return;

        const resultado = await this.pedidosManager.crearPedidoDesdeCatalogo(proveedor, itemsCatalogo);
        if (resultado.enProceso) return;
        if (resultado.success) {
            this.uiManager.exito('Pedido creado con las cantidades sugeridas. Revísalo en Proveedores → Pedidos.');
            this.actualizarVistaPedidos();
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    // ============================================================
    // RECEPCIÓN DE PEDIDO (checklist con cantidad y precio reales)
    // ============================================================
    inicializarRecepcionPedido() {
        document.getElementById('recepcionPedidoContenedor')?.addEventListener('change', (e) => {
            if (e.target.id === 'chkMarcarTodoRecibido') {
                document.querySelectorAll('.chk-item-recibido').forEach(chk => { chk.checked = e.target.checked; });
            }
        });

        document.getElementById('btnConfirmarRecepcionPedido')?.addEventListener('click', () => {
            this._confirmarRecepcionPedido();
        });
    }

    abrirModalRecepcionPedido(pedidoId) {
        if (!this.usuariosManager.tienePermiso('mercancia_recibir')) {
            this.uiManager.advertencia('No tienes permiso para recibir pedidos');
            return;
        }
        const pedido = this.pedidosManager.obtenerPorId(pedidoId);
        if (!pedido) { this.uiManager.error('Pedido no encontrado'); return; }

        this._pedidoRecepcionId = pedidoId;

        document.getElementById('recepcionPedidoProveedor').textContent = pedido.proveedorNombre;
        const contenedor = document.getElementById('recepcionPedidoContenedor');
        this.uiManager.renderizarChecklistRecepcion(pedido, contenedor,
            item => !!this.productosManager.obtenerPorReferencia(item)?.esGranel);

        this.abrirModal('modalRecepcionPedido');
    }

    /**
     * F-05: si lo recibido llegó a un precio distinto del costo del producto,
     * pregunta qué hacer. Devuelve 'no' | 'ultimo' | 'promedio'.
     */
    async _preguntarActualizarCosto(pedidoId, itemsRecibidos) {
        if (!veCostos()) return 'no';   // la pregunta muestra costos
        const diferencias = this.pedidosManager.obtenerDiferenciasCosto(pedidoId, itemsRecibidos);
        if (diferencias.length === 0) return 'no';

        const dinero = n => `$${n.toFixed(2)}`;
        const MAXIMO = 6;
        const detalles = diferencias.slice(0, MAXIMO).map(d => ({
            etiqueta: d.nombre,
            valor: `${dinero(d.costoActual)} → ${dinero(d.precioRecibido)}${d.esGranel ? '/kg' : ''}`
        }));
        if (diferencias.length > MAXIMO) {
            detalles.push({ etiqueta: 'Y otros', valor: `${diferencias.length - MAXIMO} producto(s) más` });
        }
        const respuesta = await this.uiManager.dialogo({
            tipo:    'pregunta',
            titulo:  '¿Actualizar el costo del producto?',
            mensaje: 'Algunos productos llegaron a un precio distinto del costo que tienen registrado.',
            detalles,
            nota:    'Último costo: el costo queda como lo pagaste ahora. ' +
                (llevaInventario() ? 'Promediar: se mezcla con el costo de lo que ya tenías en existencia. ' : '') + 'Las ventas ya hechas no cambian.',
            botones: [
                { id: 'no',       texto: 'No actualizar',    variante: 'secondary', predeterminado: true, cancelar: true },
                { id: 'ultimo',   texto: 'Usar último costo', variante: 'primary' },
                ...(llevaInventario() ? [{ id: 'promedio', texto: 'Promediar', variante: 'primary' }] : [])
            ]
        });
        return ['ultimo', 'promedio'].includes(respuesta?.id) ? respuesta.id : 'no';
    }

    async _confirmarRecepcionPedido() {
        if (!this._pedidoRecepcionId) return;

        const filas = document.querySelectorAll('#recepcionPedidoContenedor .recepcion-item-row');
        const itemsRecibidos = Array.from(filas).map(fila => {
            const inputCantidad = fila.querySelector('.input-cantidad-recibida');
            const inputPrecio   = fila.querySelector('.input-precio-recibido');
            const chkRecibido   = fila.querySelector('.chk-item-recibido');
            return {
                productoId:     inputCantidad.dataset.productoId || null,
                productoClave:  inputCantidad.dataset.clave,
                productoNombre: inputCantidad.dataset.nombre,
                cantidad:       inputCantidad.value,
                precioCompra:   inputPrecio.value,
                recibido:       chkRecibido.checked
            };
        });

        const boton = document.getElementById('btnConfirmarRecepcionPedido');
        if (boton) boton.disabled = true;
        let resultado;
        try {
            const modoCosto = await this._preguntarActualizarCosto(this._pedidoRecepcionId, itemsRecibidos);
            resultado = await this.pedidosManager.completarPedido(
                this._pedidoRecepcionId, itemsRecibidos, { actualizarCosto: modoCosto });
        } finally {
            if (boton) boton.disabled = false;
        }
        if (resultado.enProceso) return;

        if (resultado.success) {
            this.cerrarModal('modalRecepcionPedido');

            const costos = resultado.costosActualizados || [];
            this.uiManager.exito((llevaInventario() ? 'Pedido recibido. El stock de los productos marcados ya fue actualizado.' : 'Pedido recibido.') +
                (costos.length ? ` Costo actualizado en ${costos.length} producto(s).` : ''));
            if (resultado.productosNoActualizados?.length > 0) {
                this.uiManager.advertencia(
                    `No se pudo actualizar: ${resultado.productosNoActualizados.join(', ')} ` +
                    '(probablemente fueron eliminados de Productos). El resto sí se registró correctamente en Compras.',
                    { titulo: 'Productos sin actualizar', persistente: true });
            }

            this.actualizarVistaPedidos();
            this.actualizarVistaProductos();
            this.actualizarDashboard();
            if (this._proveedorDetalleActual) this._refrescarHistorialComprasDetalle();
            this._pedidoRecepcionId = null;
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    // ============================================================
    // REPORTES (Ventas, Compras a Proveedores y Entradas/Salidas)
    // ============================================================
    inicializarReportes() {
        document.getElementById('tipoDatoReporte')?.addEventListener('change', () => this.mostrarOpcionesReporte());
        document.getElementById('tipoReporte').addEventListener('change', () => this.mostrarOpcionesReporte());
        document.getElementById('btnGenerarReporte').addEventListener('click', () => this.generarReporte());
        document.getElementById('compararCon').addEventListener('change', () => { this.mostrarOpcionesReporte(); this._refrescarReporteSiVisible(); });
        document.getElementById('compararDesde').addEventListener('change', () => this.generarReporte());
    }

    /** Si el usuario está viendo Reportes, lo refresca solo cuando cambian ventas o pedidos */
    _refrescarReporteSiVisible() {
        if (this.uiManager.currentSection === 'reportes' && this.datosInicializados) {
            // Refresco automático: nunca interrumpe con avisos
            this.generarReporte({ silencioso: true });
        }
    }

    mostrarOpcionesReporte() {
        // Cada reporte tiene su permiso; en el plan Básico solo está el de ventas (y sus tickets)
        const selectTipoDato = document.getElementById('tipoDatoReporte');
        if (selectTipoDato) {
            const permisosPorTipo = {
                ventas: ['reportes_ventas', 'reportes_generar'], compras: ['pedidos_reportes'], flujo: ['reportes_generar']
            };
            for (const opcion of selectTipoDato.options) {
                const oculta = !(permisosPorTipo[opcion.value] || []).some(p => this.usuariosManager.tienePermiso(p));
                opcion.hidden = oculta;
                opcion.disabled = oculta;
            }
            if (selectTipoDato.selectedOptions[0]?.disabled) {
                selectTipoDato.value = [...selectTipoDato.options].find(o => !o.disabled)?.value || 'ventas';
            }
        }
        const tipoDato       = selectTipoDato?.value || 'ventas';
        const tipo           = document.getElementById('tipoReporte').value;
        const opcionesFecha  = document.getElementById('opcionesFecha');

        document.getElementById('opcionCompararDesde').classList.toggle('hidden',
            document.getElementById('compararCon').value !== 'otra');
        document.getElementById('compararDesdeEtiqueta').textContent = {
            diario: 'Día a comparar', fecha: 'Día a comparar',
            semanal: 'Primer día de la semana a comparar', rango: 'Primer día del rango a comparar',
            mensual: 'Cualquier día del mes a comparar', 'mes-especifico': 'Cualquier día del mes a comparar',
            anual: 'Cualquier día del año a comparar', 'año-especifico': 'Cualquier día del año a comparar'
        }[tipo];
        document.getElementById('compararDesde').max = aFechaISOLocal(Reloj.ahora());

        if (tipoDato !== 'compras') {
            document.getElementById('btnExportarReporteCompras')?.remove();
        }
        // El botón de CSV pertenece al reporte que se muestra: se vuelve a poner al generarlo
        document.getElementById('btnExportarReporteCSV')?.remove();

        document.getElementById('opcionProveedorReporte')?.classList.toggle('hidden', tipoDato !== 'compras');
        if (tipoDato === 'compras') this._poblarSelectProveedorReporte();

        ['opcionFechaEspecifica','opcionRangoFechas','opcionMesEspecifico','opcionAñoEspecifico']
            .forEach(id => document.getElementById(id)?.classList.add('hidden'));

        const mapeo = {
            'fecha':          'opcionFechaEspecifica',
            'rango':          'opcionRangoFechas',
            'mes-especifico': 'opcionMesEspecifico',
            'año-especifico': 'opcionAñoEspecifico'
        };
        if (mapeo[tipo]) {
            opcionesFecha.classList.remove('hidden');
            document.getElementById(mapeo[tipo])?.classList.remove('hidden');
        } else {
            opcionesFecha.classList.add('hidden');
            this.generarReporte();
        }
    }

    /** Siempre refresca la lista de proveedores del filtro (antes solo se poblaba una vez) */
    _poblarSelectProveedorReporte() {
        const select = document.getElementById('proveedorReporteSelect');
        if (!select) return;
        const valorActual = select.value;
        const proveedores = this.proveedoresManager.obtenerTodos();
        select.innerHTML = '<option value="">Todos los proveedores</option>' +
            proveedores.map(p => `<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join('');
        if (valorActual && proveedores.some(p => p.id === valorActual)) select.value = valorActual;
    }

    _leerParametrosPeriodo(tipo) {
        const parametros = {};
        if (tipo === 'fecha') {
            parametros.fecha = document.getElementById('fechaEspecifica').value;
        } else if (tipo === 'rango') {
            parametros.fechaInicio = document.getElementById('fechaInicio').value;
            parametros.fechaFin    = document.getElementById('fechaFin').value;
        } else if (tipo === 'mes-especifico') {
            parametros.mes = document.getElementById('mesEspecifico').value;
            parametros.año = document.getElementById('añoMesEspecifico').value;
        } else if (tipo === 'año-especifico') {
            parametros.año = document.getElementById('añoEspecifico').value;
        }
        return parametros;
    }

    _avisarReporte(mensaje, silencioso) {
        if (!silencioso) this.uiManager.advertencia(mensaje);
    }

    /** Periodo elegido, o null si faltan datos o el rango está invertido */
    _periodoValido(tipo, parametros, silencioso) {
        let falta = '';
        const añoNum = Number(String(parametros.año ?? '').trim());
        const añoOk  = Number.isInteger(añoNum) && añoNum >= 2000 && añoNum <= 2100;
        if (tipo === 'fecha' && !parametros.fecha) falta = 'Seleccione una fecha';
        else if (tipo === 'rango' && (!parametros.fechaInicio || !parametros.fechaFin)) falta = 'Seleccione ambas fechas';
        else if (tipo === 'rango' && parametros.fechaInicio > parametros.fechaFin) falta = 'La fecha inicial no puede ser posterior a la final';
        // C-20: un año o mes vacío mostraba ceros en vez de pedir el dato
        else if (tipo === 'mes-especifico' && !parametros.mes) falta = 'Seleccione un mes';
        else if ((tipo === 'mes-especifico' || tipo === 'año-especifico') && !añoOk) falta = 'Indique un año válido entre 2000 y 2100';
        if (falta) this._avisarReporte(falta, silencioso);
        return !falta;
    }

    async generarReporte({ silencioso = false } = {}) {
        const tipoDato = document.getElementById('tipoDatoReporte')?.value || 'ventas';
        // Un reporte pedido a propósito vuelve a empezar por los primeros tickets
        if (!silencioso) this.uiManager.limiteTickets = 50;

        if (tipoDato === 'compras') { this._generarReporteCompras(silencioso); return; }

        // No estamos en Compras: si quedó el botón de exportar de una vista anterior, se quita.
        document.getElementById('btnExportarReporteCompras')?.remove();
        if (tipoDato === 'flujo') document.getElementById('btnExportarReporteCSV')?.remove();

        if (tipoDato === 'flujo') { this._generarReporteFlujo(silencioso); return; }

        if (!this.usuariosManager.tienePermiso('reportes_generar') &&
            !this.usuariosManager.tienePermiso('reportes_ventas')) {
            this._avisarReporte('❌ No tienes permisos para ver reportes', silencioso);
            return;
        }

        const tipo       = document.getElementById('tipoReporte').value;
        const parametros = this._leerParametrosPeriodo(tipo);

        if (!this._periodoValido(tipo, parametros, silencioso)) return;

        const reporte = this.reportesManager.generarReporte(tipo, parametros);
        if (!reporte) return;

        // Periodos que llegan a días antiguos: se suman los totales diarios (T-01)
        const secuencia = this._reporteSeq = (this._reporteSeq || 0) + 1;
        if (this.reportesManager.requiereHistorico(reporte)) {
            await this.reportesManager.completarHistorico(reporte);
            if (secuencia !== this._reporteSeq) return;   // se pidió otro reporte mientras tanto
        }
        await this._compararReporte(reporte, tipo, parametros);
        if (secuencia !== this._reporteSeq) return;

        // Se clona/reemplaza el contenedor para no acumular listeners
        // cada vez que se regenera el reporte (evita fugas de memoria y
        // duplicidad de eventos si se genera varias veces seguidas).
        const contenedorOriginal = document.getElementById('contenidoReporte');
        const contenedor = contenedorOriginal.cloneNode(false);
        contenedorOriginal.parentNode.replaceChild(contenedor, contenedorOriginal);

        const todasVentas = this.ventasManager.obtenerTodas();
        this.uiManager.renderizarReporte(reporte, contenedor, todasVentas, this.reportesManager);
        this.inicializarEventListenersReporte(reporte, todasVentas);
        this._insertarBotonExportarReporte(contenedor, () => this.reportesManager.descargarCSVVentas(reporte),
            { id: 'btnExportarReporteCSV', texto: '📊 Exportar ventas (CSV / Excel)' });
    }

    /** Agrega al reporte la comparación elegida en «Comparar con» */
    async _compararReporte(reporte, tipo, parametros) {
        const desde = this._fechaDeComparacion();
        if (desde === undefined) return;   // eligió «otra fecha» y todavía no la indica
        await this.reportesManager.completarComparacion(reporte, {
            tipoDato: document.getElementById('tipoDatoReporte').value, tipo, parametros, desde,
            proveedorId: document.getElementById('proveedorReporteSelect').value || null
        });
    }

    /** null = periodo anterior; 'YYYY-MM-DD' = la elegida; undefined = falta elegirla */
    _fechaDeComparacion() {
        if (document.getElementById('compararCon').value !== 'otra') return null;
        const input = document.getElementById('compararDesde');
        return input.value && input.checkValidity() ? input.value : undefined;
    }

    async _generarReporteCompras(silencioso = false) {
        if (!this.usuariosManager.tienePermiso('pedidos_reportes')) {
            this._avisarReporte('❌ No tienes permiso para ver reportes de compras', silencioso);
            return;
        }

        const tipo       = document.getElementById('tipoReporte').value;
        const parametros = this._leerParametrosPeriodo(tipo);

        if (!this._periodoValido(tipo, parametros, silencioso)) return;

        const proveedorId = document.getElementById('proveedorReporteSelect')?.value || null;
        const reporte      = this.pedidosManager.generarReporteCompras(tipo, parametros, proveedorId || null);
        const secuencia    = this._reporteSeq = (this._reporteSeq || 0) + 1;
        await this._compararReporte(reporte, tipo, parametros);
        if (secuencia !== this._reporteSeq) return;

        const contenedorOriginal = document.getElementById('contenidoReporte');
        const contenedor = contenedorOriginal.cloneNode(false);
        contenedorOriginal.parentNode.replaceChild(contenedor, contenedorOriginal);

        this.uiManager.renderizarReporteCompras(reporte, contenedor);

        contenedor.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-accion="descargar-pedido-reporte"]');
            if (!btn) return;
            const pedido = reporte.pedidos[parseInt(btn.dataset.index)];
            if (pedido) this.pedidosManager.descargarTicketPedido(pedido);
        });

        this._insertarBotonExportarReporte(contenedor, () => this.pedidosManager.descargarReporteCompras(reporte, 'csv'),
            { id: 'btnExportarReporteCSV', texto: '📊 Exportar compras (CSV / Excel)' });
        this._insertarBotonExportarReporte(contenedor, () => this.pedidosManager.descargarReporteCompras(reporte));
    }

    async _generarReporteFlujo(silencioso = false) {
        if (!this.usuariosManager.tienePermiso('reportes_generar')) {
            this._avisarReporte('❌ No tienes permiso para ver este reporte', silencioso);
            return;
        }

        const tipo       = document.getElementById('tipoReporte').value;
        const parametros = this._leerParametrosPeriodo(tipo);

        if (!this._periodoValido(tipo, parametros, silencioso)) return;

        const reporte    = this.reportesManager.generarReporteFlujo(tipo, parametros);
        const secuencia  = this._reporteSeq = (this._reporteSeq || 0) + 1;
        if (this.reportesManager.requiereHistorico(reporte)) {
            await this.reportesManager.completarHistorico(reporte);
            if (secuencia !== this._reporteSeq) return;
        }
        await this._compararReporte(reporte, tipo, parametros);
        if (secuencia !== this._reporteSeq) return;
        const contenedor = document.getElementById('contenidoReporte');
        this.uiManager.renderizarReporteFlujo(reporte, contenedor);
    }

    _insertarBotonExportarReporte(contenedor, onClick,
        { id = 'btnExportarReporteCompras', texto = '📥 Exportar Reporte de Compras (.txt)' } = {}) {
        let btnExportar = document.getElementById(id);
        if (!btnExportar) {
            btnExportar = document.createElement('button');
            btnExportar.id = id;
            btnExportar.className = 'btn btn-success mt-sm';
            btnExportar.textContent = texto;
            contenedor.parentElement.insertBefore(btnExportar, contenedor);
        }
        btnExportar.onclick = onClick;
    }

    inicializarEventListenersReporte(reporte, todasVentas) {
        const contenedor = document.getElementById('contenidoReporte');
        contenedor.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            if (btn.dataset.accion === 'ver-mas-tickets') {
                this.uiManager.limiteTickets = (this.uiManager.limiteTickets || 50) + 50;
                this.generarReporte({ silencioso: true });
                return;
            }
            if (btn.dataset.accion === 'descargar-ticket') {
                // Por id: la posición en la lista cambia cuando llega una venta nueva
                const venta = reporte.ventas.find(v => v.id === btn.dataset.id);
                if (venta) this.ventasManager.descargarTicket(venta, this.ventasManager.obtenerNumeroTicket(venta));
            } else if (btn.dataset.accion === 'devolver-venta') {
                this.abrirModalDevolucion(btn.dataset.id);
            }
        });

        const btnBarras = document.getElementById('btnGraficoBarras');
        const btnPastel = document.getElementById('btnGraficoPastel');
        // El gráfico activo se marca como primario; el otro, como secundario
        const activarGrafico = (activo, inactivo, tipo) => {
            this.uiManager.dibujarGraficoComparativo(reporte, tipo);
            activo?.classList.replace('btn-secondary', 'btn-primary');
            inactivo?.classList.replace('btn-primary', 'btn-secondary');
        };
        btnBarras?.addEventListener('click', () => activarGrafico(btnBarras, btnPastel, 'barras'));
        btnPastel?.addEventListener('click', () => activarGrafico(btnPastel, btnBarras, 'pastel'));

        const btnMostrarRanking = document.getElementById('btnMostrarRankingProductos');
        if (btnMostrarRanking) {
            btnMostrarRanking.addEventListener('click', () => {
                const seccionRanking = document.getElementById('seccionRankingProductos');
                const seccionTickets = document.getElementById('seccionTickets');
                if (seccionRanking.classList.contains('hidden')) {
                    this.mostrarRankingProductos(reporte);
                    seccionRanking.classList.remove('hidden');
                    seccionTickets.classList.add('hidden');
                    btnMostrarRanking.textContent = '🎫 Ver Tickets';
                    btnMostrarRanking.classList.replace('btn-primary','btn-secondary');
                } else {
                    seccionRanking.classList.add('hidden');
                    seccionTickets.classList.remove('hidden');
                    btnMostrarRanking.textContent = '📋 Ver Ranking de Productos';
                    btnMostrarRanking.classList.replace('btn-secondary','btn-primary');
                }
            });
        }

        const statTotalVentas = document.getElementById('statTotalVentas');
        if (statTotalVentas) {
            const verTickets = () => {
                document.getElementById('seccionRankingProductos')?.classList.add('hidden');
                document.getElementById('seccionTickets')?.classList.remove('hidden');
                const btnRanking = document.getElementById('btnMostrarRankingProductos');
                if (btnRanking) {
                    btnRanking.textContent = '📋 Ver Ranking de Productos';
                    btnRanking.classList.replace('btn-secondary','btn-primary');
                }
            };
            statTotalVentas.addEventListener('click', verTickets);
            // C-21: activable con teclado (Enter o Espacio)
            statTotalVentas.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); verTickets(); }
            });
        }

        const ordenRanking = document.getElementById('ordenRankingProductos');
        if (ordenRanking) {
            ordenRanking.addEventListener('change', () => this.mostrarRankingProductos(reporte));
        }
    }

    mostrarRankingProductos(reporte) {
        const orden      = document.getElementById('ordenRankingProductos')?.value || 'mayor';
        const productos  = this.reportesManager.ordenarProductosPorVentas(reporte.ventas, orden);
        const contenedor = document.getElementById('tablaRankingProductos');
        this.uiManager.renderizarRankingProductos(productos, contenedor);
    }

    actualizarDashboard() {
        const contenedor = document.getElementById('statsGrid');
        this.dashboardManager.renderizar(contenedor);
    }

    // ============================================================
    // TERMINALES MERCADO PAGO
    // ============================================================
    inicializarTerminales() {
        // El form se bindea en actualizarInfoUsuarioEnConfiguracion()
    }

    _actualizarVistaTerminales() {
        const contenedor = document.getElementById('seccionTerminalesContenido');
        if (!contenedor) return;

        if (!this.usuariosManager.esAdministrador()) {
            contenedor.innerHTML = '<p class="text-muted">Solo el administrador puede gestionar las terminales.</p>';
            return;
        }

        const terminales = this.terminalesManager.obtenerTodas();
        const conexion   = this.conexionMPManager.resumen();
        const conectada  = conexion.estado === 'conectada';
        const contratado = this.usuariosManager.puedeCobrarConTarjeta();
        const avisoComplemento = contratado ? '' : `
            <div class="info-panel is-warning mp-conexion-panel">
                <p class="text-bold mb-sm">🔒 Cobro con tarjeta no incluido</p>
                <p class="text-muted text-sm">${esc(MENSAJE_SIN_COMPLEMENTO)}</p>
                ${terminales.length || conectada ? '<p class="text-muted text-sm">Tu cuenta conectada y tus terminales se conservan para cuando lo actives.</p>' : ''}
            </div>`;
        // Sin el complemento solo queda la opción de desconectar una cuenta ya conectada
        const panelConexion = !this.conexionMPManager.estaCargada() || (!contratado && !conectada) ? '' : `
            <div class="info-panel ${conectada ? 'is-success' : (conexion.estado === 'sin-conectar' ? 'is-primary' : 'is-warning')} mp-conexion-panel">
                <p class="text-bold mb-sm">${conectada ? '🔗' : '⚠️'} ${esc(conexion.texto)}</p>
                ${conectada ? `
                    <p class="text-muted text-sm">
                        Cuenta MP: ${esc(conexion.mpUserId || '-')}
                        ${conexion.liveMode ? '' : ' · <strong>modo de prueba</strong>'}
                        ${conexion.venceEn ? ` · autorización vigente hasta ${esc(new Date(conexion.venceEn).toLocaleDateString('es-MX'))} (se renueva sola)` : ''}
                    </p>` : `
                    <p class="text-muted text-sm">
                        Conecta la cuenta de Mercado Pago de tu negocio para cobrar con tus terminales Point.
                        El dinero llega directo a tu cuenta y SaikiTeck nunca ve tu contraseña.
                    </p>`}
                <div class="btn-row mt-sm">
                    ${conectada
                        ? '<button id="btnDesconectarMP" class="btn btn-secondary btn-sm">Desconectar cuenta</button>'
                        : `<button id="btnConectarMP" class="btn-mp-add">🔗 ${conexion.estado === 'sin-conectar' ? 'Conectar' : 'Volver a conectar'} Mercado Pago</button>`}
                </div>
            </div>`;

        contenedor.innerHTML = `
            ${avisoComplemento}
            ${panelConexion}
            ${contratado ? `<div class="btn-row terminales-toolbar">
                <button id="btnAgregarTerminal" class="btn-mp-add">
                    ➕ Agregar Terminal
                </button>
                <button id="btnVerTerminalesMP" class="btn-mp-sync">
                    🔄 Ver terminales en mi cuenta MP
                </button>
            </div>` : ''}

            <div id="mpApiTerminalsList" class="hidden"></div>

            ${terminales.length === 0 ? (!contratado ? '' : `
                <div class="terminales-empty">
                    <span class="terminales-empty-icon">🖥️</span>
                    <p class="terminales-empty-title">No hay terminales registradas.</p>
                    <p class="terminales-empty-text">
                        Registra el <strong>Terminal ID</strong> de tu dispositivo Mercado Pago Point
                        (lo encuentras en la app MP → Cobrar con Point → tu dispositivo → Ajustes).
                    </p>
                </div>
            `) : terminales.map(t => `
                <div class="terminal-card ${t.activa ? '' : 'inactiva'}">
                    <div class="terminal-card-info">
                        <span class="terminal-card-icon">🖥️</span>
                        <div class="terminal-card-details">
                            <div class="terminal-card-name">
                                ${esc(t.nombre)}
                                <span class="badge ${t.activa ? 'badge-success' : 'badge-danger'}">
                                    ${t.activa ? '● Activa' : '● Inactiva'}
                                </span>
                            </div>
                            <p class="terminal-card-device-id">Terminal ID: ${esc(t.terminalId)}</p>
                        </div>
                    </div>
                    <div class="terminal-card-actions btn-row">
                        ${contratado ? `<button class="btn btn-primary btn-sm"   data-accion="editar-terminal"   data-id="${esc(t.id)}">✏️ Editar</button>
                        <button class="btn btn-secondary btn-sm" data-accion="toggle-terminal"   data-id="${esc(t.id)}">
                            ${t.activa ? '⏸ Desactivar' : '▶ Activar'}
                        </button>` : ''}
                        <button class="btn btn-danger btn-sm"    data-accion="eliminar-terminal" data-id="${esc(t.id)}">🗑️ Eliminar</button>
                    </div>
                </div>
            `).join('')}
        `;

        document.getElementById('btnConectarMP')?.addEventListener('click', (e) => this._conectarCuentaMP(e.currentTarget));
        document.getElementById('btnDesconectarMP')?.addEventListener('click', (e) => this._desconectarCuentaMP(e.currentTarget));
        document.getElementById('btnAgregarTerminal')?.addEventListener('click', () => this.abrirModalTerminal());
        document.getElementById('btnVerTerminalesMP')?.addEventListener('click', () => this._cargarTerminalesDeMP());

        contenedor.querySelectorAll('button[data-accion]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const { accion, id } = btn.dataset;
                if (accion === 'editar-terminal')   this.abrirModalTerminal(id);
                if (accion === 'toggle-terminal')   await this._toggleTerminal(id);
                if (accion === 'eliminar-terminal') await this._eliminarTerminal(id);
            });
        });
    }

    async _cargarTerminalesDeMP() {
        const btn = document.getElementById('btnVerTerminalesMP');
        if (btn) { btn.disabled = true; btn.textContent = '🔄 Cargando...'; }

        const listDiv = document.getElementById('mpApiTerminalsList');

        try {
            const terminalesMP = await this.terminalesManager.obtenerTerminalesDeMP(this.mercadoPagoManager);

            if (!listDiv) return;

            if (terminalesMP.length === 0) {
                listDiv.innerHTML = `
                    <div class="info-panel is-warning">
                        <p>
                            ⚠️ No se encontraron terminales en tu cuenta de Mercado Pago, o el Access Token
                            no tiene los permisos necesarios (<em>point:read</em>).
                        </p>
                    </div>`;
            } else {
                listDiv.innerHTML = `
                    <div class="info-panel is-success">
                        <p class="text-bold text-success mb-sm">
                            ✅ Terminales encontradas en tu cuenta MP (${terminalesMP.length}):
                        </p>
                        <div class="mp-api-terminals-list">
                            ${terminalesMP.map(t => `
                                <div class="mp-api-terminal-item">
                                    <div>
                                        <div class="mp-api-terminal-id">${esc(t.id)}</div>
                                        <div class="text-muted text-sm">
                                            Modo: <span class="mp-api-terminal-mode ${t.operating_mode === 'PDV' ? 'pdv' : 'standalone'}">
                                                ${esc(t.operating_mode || 'STANDALONE')}
                                            </span>
                                            ${t.store_id ? ` | Tienda: ${esc(t.store_id)}` : ''}
                                        </div>
                                    </div>
                                    ${t.operating_mode === 'PDV' ? '' : `
                                    <button class="btn btn-secondary btn-sm"
                                        data-accion="activar-pdv" data-terminal-id="${esc(t.id)}">
                                        ⚙️ Activar modo PDV
                                    </button>`}
                                    <button class="btn-mp-add btn-sm"
                                        data-accion="usar-terminal-id" data-terminal-id="${esc(t.id)}">
                                        ➕ Usar este ID
                                    </button>
                                </div>
                            `).join('')}
                        </div>
                        <p class="field-hint">
                            Haz clic en "Usar este ID" para pre-rellenar el formulario de registro.
                        </p>
                    </div>`;

                listDiv.querySelectorAll('button[data-accion="activar-pdv"]').forEach(btn2 => {
                    btn2.addEventListener('click', () => this._activarModoPDV(btn2.dataset.terminalId, btn2));
                });

                listDiv.querySelectorAll('button[data-accion="usar-terminal-id"]').forEach(btn2 => {
                    btn2.addEventListener('click', () => {
                        const tid = btn2.dataset.terminalId;
                        this.abrirModalTerminal(null, tid);
                    });
                });
            }

            listDiv.classList.remove('hidden');
        } catch (err) {
            const mensaje = mensajeDeError('MP-010', 'No se pudieron consultar las terminales de tu cuenta de Mercado Pago. Revisa tu conexión e intenta de nuevo.', err);
            if (listDiv) {
                listDiv.innerHTML = `
                    <div class="info-panel is-danger">
                        <p class="text-danger">❌ ${esc(mensaje)}</p>
                    </div>`;
                listDiv.classList.remove('hidden');
            }
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '🔄 Ver terminales en mi cuenta MP'; }
        }
    }

    async _activarModoPDV(terminalId, boton) {
        if (!this._puedeGestionarTerminales()) return;
        boton.disabled = true;
        const resultado = await this.terminalesManager.activarPDV(terminalId, this.mercadoPagoManager);
        if (resultado.success) {
            this.uiManager.alerta('✅ Modo PDV activado. Reinicia la terminal para que tome el cambio.');
            await this._cargarTerminalesDeMP();
        } else {
            boton.disabled = false;
            this.uiManager.error(resultado.error || 'No se pudo activar el modo PDV.');
        }
    }

    abrirModalTerminal(id = null, terminalId = null) {
        const terminal = id ? this.terminalesManager.obtenerPorId(id) : null;
        const titulo   = document.getElementById('tituloModalTerminal');
        const form     = document.getElementById('formTerminal');

        if (!form) return;
        form.reset();
        document.getElementById('terminalId').value = id || '';

        if (titulo) titulo.textContent = terminal ? 'Editar Terminal' : 'Registrar Terminal';

        if (terminal) {
            document.getElementById('terminalNombre').value   = terminal.nombre;
            document.getElementById('terminalDeviceId').value = terminal.terminalId;
        } else if (terminalId) {
            document.getElementById('terminalDeviceId').value = terminalId;
            setTimeout(() => document.getElementById('terminalNombre')?.focus(), 100);
        }

        this.abrirModal('modalTerminal');
    }

    // ─── CUENTA DE MERCADO PAGO (OAuth) ──────────────────────────────────────

    async _conectarCuentaMP(boton) {
        if (!this._puedeGestionarTerminales()) return;
        // El servidor exige la sesión de administrador verificada con NIP
        const autorizacion = await this.usuariosManager.asegurarAdministrador('conectar Mercado Pago');
        if (!autorizacion.ok) {
            if (!autorizacion.cancelado) this.uiManager.alerta(`❌ ${autorizacion.message}`);
            return;
        }
        if (boton) { boton.disabled = true; boton.textContent = '🔗 Abriendo Mercado Pago...'; }
        const resultado = await this.conexionMPManager.conectar();
        // Si todo sale bien la página ya se fue a Mercado Pago
        if (!resultado.success) {
            if (boton) { boton.disabled = false; boton.textContent = '🔗 Conectar Mercado Pago'; }
            this.uiManager.alerta(`❌ ${resultado.mensaje}`);
        }
    }

    async _desconectarCuentaMP(boton) {
        if (!this._puedeGestionarTerminales()) return;
        if (this._cobro) {
            this.uiManager.advertencia('Hay un cobro con tarjeta en curso. Termínalo antes de desconectar la cuenta.');
            return;
        }
        const ok = await this.uiManager.confirmar(
            'Si desconectas la cuenta de Mercado Pago, ninguna terminal podrá cobrar hasta que la vuelvas a conectar. ¿Continuar?');
        if (!ok) return;
        const autorizacion = await this.usuariosManager.asegurarAdministrador('desconectar Mercado Pago');
        if (!autorizacion.ok) {
            if (!autorizacion.cancelado) this.uiManager.alerta(`❌ ${autorizacion.message}`);
            return;
        }
        if (boton) boton.disabled = true;
        const resultado = await this.conexionMPManager.desconectar();
        if (boton) boton.disabled = false;
        if (resultado.success) this.uiManager.exito('Cuenta de Mercado Pago desconectada');
        else this.uiManager.alerta(`❌ ${resultado.mensaje}`);
    }

    /** El servidor cambió el estado de la conexión (OAuth, mp-connect, renovación) */
    _alCambiarConexionMP(actual, anterior) {
        this._actualizarVistaTerminales();
        if (anterior?.estado === 'conectada' && actual.estado !== 'conectada' && actual.motivo !== 'usuario') {
            this.uiManager.advertencia(actual.texto, { titulo: 'Mercado Pago', duracion: 12000 });
        }
    }

    _mostrarRetornoOAuthMP() {
        const retorno = this._retornoOAuthMP;
        if (!retorno) return;
        this._retornoOAuthMP = null;
        if (retorno.exito) {
            this.auditoriaManager.registrar('MP_CUENTA_CONECTADA', {});
            this.uiManager.exito(retorno.mensaje, { titulo: 'Mercado Pago', duracion: 9000 });
        } else {
            this.uiManager.alerta(`❌ ${retorno.mensaje}`);
        }
        if (this.usuariosManager.tienePermiso('configuracion')) this._navegarA('configuracion');
    }

    _puedeGestionarTerminales() {
        if (this.usuariosManager.esAdministrador()) return true;
        this.uiManager.advertencia('Solo el administrador puede gestionar las terminales');
        return false;
    }

    async _guardarTerminal() {
        if (!this._puedeGestionarTerminales()) return;
        const id         = document.getElementById('terminalId').value;
        const nombre     = document.getElementById('terminalNombre').value;
        const terminalId = document.getElementById('terminalDeviceId').value;

        const datos     = { nombre, terminalId };
        const resultado = id
            ? await this.terminalesManager.actualizar(id, datos)
            : await this.terminalesManager.agregar(datos);

        if (resultado.enProceso) return;
        if (resultado.success) {
            this.cerrarModal('modalTerminal');
            this._actualizarVistaTerminales();
            this.uiManager.exito(resultado.message);
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    async _toggleTerminal(id) {
        if (!this._puedeGestionarTerminales()) return;
        const resultado = await this.terminalesManager.toggleActiva(id);
        if (resultado.success) {
            this._actualizarVistaTerminales();
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    async _eliminarTerminal(id) {
        if (!this._puedeGestionarTerminales()) return;
        if (!await this.uiManager.confirmar('¿Eliminar esta terminal? Esta acción no se puede deshacer.', {
            tipo: 'peligro', titulo: 'Eliminar terminal', textoAceptar: 'Eliminar'
        })) return;
        const resultado = await this.terminalesManager.eliminar(id);
        if (resultado.success) {
            this._actualizarVistaTerminales();
            this.uiManager.exito('Terminal eliminada');
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    // ============================================================
    // CONFIGURACIÓN — INFO DE USUARIO Y PLAN
    // ============================================================
    actualizarInfoUsuarioEnConfiguracion() {
        const usuario = this.usuariosManager.obtenerUsuarioActual();
        if (!usuario) return;

        const configEmail       = document.getElementById('configUserEmail');
        const configProfileName = document.getElementById('configProfileName');
        const configProfileRole = document.getElementById('configProfileRole');
        const configPlanBadge   = document.getElementById('configPlanBadge');

        if (configEmail && window.currentUser) configEmail.textContent = window.currentUser.email;
        if (configProfileName) configProfileName.textContent = usuario.nombre;
        if (configProfileRole) configProfileRole.textContent =
            usuario.rol === 'administrador' ? '👑 Administrador' : '👤 Empleado';

        if (configPlanBadge) {
            const esPlanTotal = this.usuariosManager.cuentaTieneAccesoTotal();
            const plan        = this.usuariosManager.obtenerPlan();
            const limite      = plan.usuariosAdicionales;
            const textoExtra  = plan.usuariosExtra ? ` (${limite - plan.usuariosExtra} del plan + ${plan.usuariosExtra} extra)` : '';
            if (esPlanTotal) {
                configPlanBadge.innerHTML = `
                    <span class="acceso-badge total">🟢 ${plan.id === 'completa' ? `${plan.nombre} — Acceso total permanente` : `Plan ${plan.nombre} — Acceso Total`}</span>
                    <p class="plan-note">
                        Usuarios adicionales incluidos: <strong>${limite}</strong>${textoExtra}
                    </p>`;
            } else {
                configPlanBadge.innerHTML = `
                    <span class="acceso-badge basico">🔵 Plan ${plan.nombre} — ${plan.resumen}</span>
                    <p class="plan-note">
                        Usuarios adicionales incluidos: <strong>${limite}</strong>${textoExtra}<br>
                        Cobro con tarjeta: <strong>${this.usuariosManager.puedeCobrarConTarjeta() ? 'complemento activo' : 'no incluido'}</strong>
                    </p>
                    <a href="/home/#planes" target="_blank" rel="noopener"
                       class="btn btn-primary btn-sm plan-upgrade">
                        ⚡ Actualizar a Pro
                    </a>`;
            }
        }

        const vigencia = this.controlAcceso.textoVigencia();
        if (vigencia) configPlanBadge?.insertAdjacentHTML('beforeend', `<p class="plan-note"><strong>${esc(vigencia)}</strong></p>`);

        document.getElementById('btnActivarLicencia')?.classList.toggle('hidden',
            !this.usuariosManager.esAdministrador() || this.usuariosManager.obtenerPlan().id === 'completa');

        this.configuracionManager.actualizarInputMeta();

        const seccionGestion = document.getElementById('seccionGestionUsuarios');
        if (seccionGestion) {
            if (this.usuariosManager.esAdministrador()) {
                const limite   = this.usuariosManager.obtenerLimiteUsuarios();
                const actuales = this.usuariosManager.contarUsuariosSecundarios();
                const descEl   = seccionGestion.querySelector('.desc-limite-usuarios');
                if (descEl) descEl.textContent = `Tu plan incluye ${limite} usuario(s) adicional(es) (${actuales}/${limite} usados).`;
                seccionGestion.classList.remove('hidden');
                this.cargarListaUsuarios();
            } else {
                seccionGestion.classList.add('hidden');
            }
        }

        this._actualizarVistaTerminales();

        const formTerminal = document.getElementById('formTerminal');
        if (formTerminal && !formTerminal.dataset.bound) {
            formTerminal.dataset.bound = 'true';
            formTerminal.addEventListener('submit', (e) => {
                e.preventDefault();
                this._guardarTerminal();
            });
        }
    }

    // ============================================================
    // GESTIÓN DE USUARIOS
    // ============================================================
    inicializarGestionUsuarios() {
        const btnChangeProfile = document.getElementById('btnChangeProfile');
        if (btnChangeProfile) {
            btnChangeProfile.addEventListener('click', async () => {
                if (this.usuariosManager.soloAdministradorPrincipal()) {
                    this.uiManager.info('Solo existe el administrador principal. Crea otro usuario si quieres separar perfiles.');
                    return;
                }
                if (await this.uiManager.confirmar('¿Cambiar de perfil? Los datos no guardados se perderán.', {
                    tipo: 'advertencia', titulo: 'Cambiar de perfil', textoAceptar: 'Cambiar de perfil'
                })) {
                    await this.cambiarPerfil();
                }
            });
        }

        const btnCrearUsuario = document.getElementById('btnCrearUsuario');
        if (btnCrearUsuario) {
            btnCrearUsuario.addEventListener('click', () => this.mostrarModalUsuario());
        }

        const btnCerrar   = document.getElementById('cerrarModalUsuario');
        const btnCancelar = document.getElementById('btnCancelarUsuario');
        if (btnCerrar)   btnCerrar.addEventListener('click',   () => this.cerrarModalUsuario());
        if (btnCancelar) btnCancelar.addEventListener('click', () => this.cerrarModalUsuario());

        const formUsuario = document.getElementById('formUsuario');
        if (formUsuario) {
            formUsuario.addEventListener('submit', (e) => { e.preventDefault(); this.guardarUsuario(); });
        }

        const rolUsuario = document.getElementById('rolUsuario');
        if (rolUsuario) {
            rolUsuario.addEventListener('change', () => this.toggleSeccionPermisos());
        }
    }

    /**
     * W-01, W-02: lo que ya se dibujó con los permisos del perfil que sale
     * (reportes con costos, auditoría, fichas del panel) no debe quedar en la
     * página para el siguiente perfil.
     */
    _limpiarPantallasDelPerfil() {
        this._reporteSeq = (this._reporteSeq || 0) + 1;   // descarta un reporte que venía en camino
        this._cerrarVentanas();
        this.adminPanelManager?.desactivar();
        this.uiManager.olvidarGrafico();
        for (const id of ['contenidoReporte', 'statsGrid']) {
            const el = document.getElementById(id);
            if (el) el.innerHTML = '';
        }
        for (const id of ['btnExportarReporteCSV', 'btnExportarReporteCompras']) document.getElementById(id)?.remove();
        const cobro = document.getElementById('resultadoCobro');
        cobro?.classList.add('hidden');
        cobro?.querySelectorAll('div').forEach(d => { d.textContent = ''; });
        const pago = document.getElementById('pagoCliente');
        if (pago) pago.value = '';
    }

    async cambiarPerfil() {
        if (this._cobro) {
            this.uiManager.advertencia('Hay un cobro con tarjeta en curso. Termínalo o cancélalo antes de cambiar de perfil.');
            return;
        }
        const usuarioSaliente = this.usuariosManager.obtenerUsuarioActual();
        if (usuarioSaliente) {
            await this.auditoriaManager.registrar('SESION_CIERRE', {
                perfil: usuarioSaliente.nombre,
                rol:    usuarioSaliente.rol
            }, usuarioSaliente);
        }
        this.ventasManager.vaciarCarrito();
        this.actualizarVistaVentaActual();
        this._limpiarPantallasDelPerfil();
        this.usuariosManager.detenerEscucha();
        this.usuariosManager.cerrarSesionPerfil();
        this.datosInicializados = false;
        window.mostrarSeleccionPerfil();
    }

    cerrarModalUsuario()  { this.cerrarModal('modalUsuario'); }

    mostrarModalUsuario(usuarioId = null) {
        const modal  = document.getElementById('modalUsuario');
        const titulo = document.getElementById('tituloModalUsuario');
        const form   = document.getElementById('formUsuario');

        form.reset();
        document.getElementById('usuarioId').value = '';

        const displayNIP = document.getElementById('displayNIP');
        let inputNIP     = document.getElementById('inputNIP');
        let nipVisible   = false;

        const toggleNIP     = document.getElementById('toggleNIP');
        const btnGenerarNIP = document.getElementById('btnGenerarNIP');

        const newToggle  = toggleNIP.cloneNode(true);
        toggleNIP.parentNode.replaceChild(newToggle, toggleNIP);
        const newGenerar = btnGenerarNIP.cloneNode(true);
        btnGenerarNIP.parentNode.replaceChild(newGenerar, btnGenerarNIP);
        const newInputNIP = inputNIP.cloneNode(true);
        inputNIP.parentNode.replaceChild(newInputNIP, inputNIP);
        inputNIP = newInputNIP;

        this.cargarPermisosEnModal();

        if (usuarioId) {
            const usuario = this.usuariosManager.obtenerPorId(usuarioId);
            if (!usuario) return;
            titulo.textContent = 'Editar Usuario';
            document.getElementById('usuarioId').value     = usuario.id;
            document.getElementById('nombreUsuario').value = usuario.nombre;
            document.getElementById('rolUsuario').value    = usuario.rol;
            // El NIP no se puede consultar (solo existe su hash en el servidor):
            // vacío = conservar el actual; escribir o generar uno = restablecerlo.
            inputNIP.value = '';
            inputNIP.placeholder = 'Sin cambio';
            inputNIP.required = false;
            displayNIP.textContent = '••••';
            displayNIP.classList.add('hidden-nip');
            nipVisible = false;
            if (usuario.rol === 'empleado') {
                this.usuariosManager.permisosDePerfil(usuario).forEach(permiso => {
                    const cb = document.querySelector(`input[name="permisos"][value="${permiso}"]`);
                    if (cb && !cb.disabled) cb.checked = true;
                });
            }
        } else {
            titulo.textContent = 'Crear Usuario';
            const nipGenerado = this.usuariosManager.generarNIPAleatorio();
            inputNIP.required = true;
            inputNIP.value = nipGenerado;
            displayNIP.textContent = nipGenerado;
            displayNIP.classList.remove('hidden-nip');
            nipVisible = true;
        }

        document.getElementById('toggleNIP').addEventListener('click', () => {
            nipVisible = !nipVisible;
            const btn = document.getElementById('toggleNIP');
            if (nipVisible) {
                displayNIP.classList.remove('hidden-nip');
                displayNIP.textContent = document.getElementById('inputNIP').value || '(sin cambio)';
                if (btn) btn.textContent = '🙈';
            } else {
                displayNIP.classList.add('hidden-nip');
                displayNIP.textContent = '••••';
                if (btn) btn.textContent = '👁';
            }
        });

        document.getElementById('btnGenerarNIP').addEventListener('click', () => {
            const nuevoNIP = this.usuariosManager.generarNIPAleatorio();
            document.getElementById('inputNIP').value = nuevoNIP;
            // Se muestra siempre: es la única vez que se puede ver antes de guardarlo
            nipVisible = true;
            displayNIP.classList.remove('hidden-nip');
            displayNIP.textContent = nuevoNIP;
            const btn = document.getElementById('toggleNIP');
            if (btn) btn.textContent = '🙈';
        });

        document.getElementById('inputNIP').addEventListener('input', (e) => {
            if (nipVisible) displayNIP.textContent = e.target.value || '(sin cambio)';
        });

        this.toggleSeccionPermisos();
        modal.classList.remove('hidden');
        modal.style.display = 'flex';
    }

    cargarPermisosEnModal() {
        const contenedor        = document.getElementById('listadoPermisos');
        if (!contenedor) return;
        const permisosAgrupados = this.usuariosManager.obtenerPermisosAgrupados();
        const enPlan            = (p) => this.usuariosManager.permisoIncluidoEnPlan(p);

        let html = '';
        for (const [grupo, permisos] of Object.entries(permisosAgrupados)) {
            const claves         = Object.keys(permisos);
            const grupoBloqueado = claves.every(p => !enPlan(p));
            const parcial        = !grupoBloqueado && claves.some(p => !enPlan(p));
            html += `
                <div class="permission-group">
                    <div class="permission-group-title">
                        ${grupo}
                        ${grupoBloqueado ? '<span class="label-hint text-warning">(requiere Plan Pro)</span>'
                          : parcial ? '<span class="label-hint text-warning">(algunas opciones requieren Plan Pro)</span>' : ''}
                    </div>`;
            for (const [key, descripcion] of Object.entries(permisos)) {
                const bloqueado = !enPlan(key);
                html += `
                    <div class="permission-checkbox ${bloqueado ? 'is-disabled' : ''}">
                        <input type="checkbox" name="permisos" value="${key}" id="perm_${key}"
                            ${bloqueado ? 'disabled title="No disponible en tu plan actual"' : ''}>
                        <label for="perm_${key}">${descripcion}</label>
                    </div>`;
            }
            html += '</div>';
        }
        contenedor.innerHTML = html;
        document.getElementById('avisoPermisos')?.classList.add('hidden');
        contenedor.onchange = (e) => { if (e.target.name === 'permisos') this._ajustarCasillas(e.target); };
    }

    /** P-12: marca lo que un permiso necesita y quita lo que sin él no sirve, diciéndolo */
    _ajustarCasillas(casilla) {
        const casillas = [...document.querySelectorAll('#listadoPermisos input[name="permisos"]')];
        const { marcados, agregados, quitados } = ajustarDependencias(
            casillas.filter(c => c.checked).map(c => c.value), casilla.value);
        casillas.forEach(c => { if (!c.disabled) c.checked = marcados.has(c.value); });

        const nombres = this._nombresDePermisos();
        const lista = claves => claves.map(c => `«${nombres[c] || c}»`).join(', ');
        const aviso = document.getElementById('avisoPermisos');
        const texto = agregados.length ? `También se marcó ${lista(agregados)}, porque «${nombres[casilla.value]}» lo necesita.`
            : quitados.length ? `También se quitó ${lista(quitados)}, porque necesita «${nombres[casilla.value]}».` : '';
        aviso.textContent = texto;
        aviso.classList.toggle('hidden', !texto);
    }

    _nombresDePermisos() {
        return Object.assign({}, ...Object.values(this.usuariosManager.obtenerPermisosAgrupados()));
    }

    toggleSeccionPermisos() {
        const rol             = document.getElementById('rolUsuario').value;
        const seccionPermisos = document.getElementById('seccionPermisos');
        if (seccionPermisos) seccionPermisos.style.display = rol === 'empleado' ? 'block' : 'none';
    }

    async guardarUsuario() {
        const usuarioId = document.getElementById('usuarioId').value;
        const nombre    = document.getElementById('nombreUsuario').value.trim();
        const rol       = document.getElementById('rolUsuario').value;
        const nip       = document.getElementById('inputNIP').value;

        if (!nombre)               { this.uiManager.advertencia('Ingrese un nombre para el usuario'); return; }
        // Al editar, el NIP vacío significa "conservar el actual"
        if ((!usuarioId || nip) && !/^\d{4}$/.test(nip)) {
            this.uiManager.advertencia('El NIP debe tener exactamente 4 dígitos');
            return;
        }

        let permisos = [];
        if (rol === 'empleado') {
            const checkboxes = document.querySelectorAll('input[name="permisos"]:checked');
            permisos = Array.from(checkboxes).map(cb => cb.value);
            if (permisos.length === 0) {
                this.uiManager.advertencia('Debe seleccionar al menos un permiso para el empleado');
                return;
            }
        }

        const datos     = { nombre, rol, permisos, ...(nip && { nip }) };
        const resultado = usuarioId
            ? await this.usuariosManager.actualizarUsuario(usuarioId, datos)
            : await this.usuariosManager.crearUsuario(datos);

        if (resultado.enProceso) return;
        if (resultado.success) {
            if (usuarioId) {
                this.auditoriaManager.registrar('USUARIO_EDITAR', { nombre, rol, permisos: permisos.length > 0 ? `${permisos.length} permiso(s)` : 'Acceso total' });
            } else {
                this.auditoriaManager.registrar('USUARIO_CREAR', { nombre, rol, permisos: permisos.length > 0 ? `${permisos.length} permiso(s)` : 'Acceso total' });
            }
            this.cerrarModalUsuario();
            this.cargarListaUsuarios();
            this.uiManager.exito(usuarioId ? 'Usuario actualizado correctamente' : 'Usuario creado correctamente');
            // Última vez que se ve este NIP: después solo existe su hash en el servidor
            if (nip) {
                await this.uiManager.dialogo({
                    tipo:    'advertencia',
                    titulo:  usuarioId ? 'NIP restablecido' : 'NIP temporal del nuevo usuario',
                    mensaje: `Entrega este NIP a ${nombre}. Cuando entre con él, creará el suyo. No se podrá consultar después.`,
                    detalles: [{ etiqueta: 'NIP', valor: nip, destacado: true }],
                    botones: [{ id: 'ok', texto: 'Ya lo anoté', variante: 'primary', predeterminado: true }]
                });
            }
        } else {
            this.uiManager.error(resultado.message);
        }
    }

    cargarListaUsuarios() {
        const contenedor = document.getElementById('listaUsuarios');
        if (!contenedor) return;

        const usuarios            = this.usuariosManager.obtenerTodos();
        const usuariosSecundarios = usuarios.filter(u => !u.esPrincipal);

        if (usuariosSecundarios.length === 0) {
            const limite = this.usuariosManager.obtenerLimiteUsuarios();
            contenedor.innerHTML = `
                <div class="empty-state">
                    <p>No hay usuarios secundarios creados</p>
                    <p class="text-sm">Puedes crear ${limite === 1 ? '1 usuario' : `hasta ${limite} usuarios`} con sus propios permisos</p>
                </div>`;
            return;
        }

        const permisosMap   = this._nombresDePermisos();

        contenedor.innerHTML = usuariosSecundarios.map(usuario => {
            const esAdmin   = usuario.rol === 'administrador';
            const rolTexto  = esAdmin ? '👑 Administrador' : '👤 Empleado';
            const rolClase  = esAdmin ? 'admin' : 'employee';
            const efectivos = this.usuariosManager._resolverPermisosEfectivos(usuario);

            let permisosHtml = '';
            if (esAdmin) {
                permisosHtml = `<span class="text-success text-sm">✅ Acceso completo (${this.usuariosManager.obtenerPlan().nombre})</span>`;
            } else if (efectivos.length === 0) {
                permisosHtml = '<span class="text-danger text-sm">Sin permisos asignados</span>';
            } else {
                permisosHtml = efectivos
                    .filter(p => permisosMap[p])
                    .map(p => `<span class="badge">${esc(permisosMap[p])}</span>`)
                    .join('');
            }

            return `
                <div class="user-card">
                    <div class="user-card-header">
                        <div class="user-card-info">
                            <h4>${esc(usuario.nombre)}</h4>
                            <span class="user-card-role ${rolClase}">${rolTexto}</span>
                        </div>
                        <div class="user-card-actions">
                            <button class="btn btn-primary btn-sm" data-accion="editar-usuario"   data-id="${esc(usuario.id)}">✏️ Editar</button>
                            <button class="btn btn-danger  btn-sm" data-accion="eliminar-usuario" data-id="${esc(usuario.id)}">🗑️ Eliminar</button>
                        </div>
                    </div>
                    <div class="permission-tags">${permisosHtml}</div>
                    <div class="user-card-nip">
                        ${usuario.nipConfigurado ? '🔒 NIP configurado' : '⚠️ Sin NIP: edita el usuario para asignarle uno'}
                    </div>
                    ${this.usuariosManager.perfilHabilitado(usuario.id) ? '' : `
                    <div class="user-card-nip text-warning">
                        ⏸️ Pausado: tu plan incluye ${this.usuariosManager.obtenerLimiteUsuarios()} usuario(s) adicional(es). ${this.usuariosManager.consejoLimiteUsuarios()} para reactivarlo.
                    </div>`}
                </div>
            `;
        }).join('');

        contenedor.querySelectorAll('button[data-accion]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const { accion, id } = btn.dataset;
                if (accion === 'editar-usuario') {
                    this.mostrarModalUsuario(id);
                } else if (accion === 'eliminar-usuario') {
                    if (await this.uiManager.confirmar('¿Eliminar este usuario? Esta acción no se puede deshacer.', {
                        tipo: 'peligro', titulo: 'Eliminar usuario', textoAceptar: 'Eliminar'
                    })) {
                        const usuario   = this.usuariosManager.obtenerPorId(id);
                        const resultado = await this.usuariosManager.eliminarUsuario(id);
                        if (resultado.success) {
                            if (usuario) {
                                this.auditoriaManager.registrar('USUARIO_ELIMINAR', { nombre: usuario.nombre, rol: usuario.rol });
                            }
                            this.cargarListaUsuarios();
                            this.uiManager.exito('Usuario eliminado correctamente');
                        } else {
                            this.uiManager.error(resultado.message);
                        }
                    }
                }
            });
        });
    }
}

document.addEventListener('DOMContentLoaded', () => {
    new TiendaApp();
});