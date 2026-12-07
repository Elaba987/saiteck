// app.js - Módulo principal de la aplicación

import { ProductosManager }    from './modules/productos.js';
import { VentasManager }       from './modules/ventas.js';
import { ProveedoresManager }  from './modules/proveedores.js';
import { ReportesManager }     from './modules/reportes.js';
import { DashboardManager }    from './modules/dashboard.js';
import { UIManager }           from './modules/ui.js';
import { ConfiguracionManager } from './modules/configuracion.js';
import { UsuariosManager }     from './modules/usuarios.js';
import { EscanerManager }      from './modules/escaner.js';
import { AuditoriaManager }    from './modules/auditoria.js';
import { AdminPanelManager }   from './modules/adminPanel.js';
import { TerminalesManager }   from './modules/terminales.js';
import { MercadoPagoManager }  from './modules/mercadopago.js';
import { PedidosManager }      from './modules/pedidos.js';
import { escaparHTML as esc, aFechaISOLocal, redondearMoneda, leerNumero, stockVisible, stockFaltante } from './modules/util.js';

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
        this.reportesManager     = new ReportesManager(this.ventasManager, this.pedidosManager);
        this.dashboardManager    = new DashboardManager(
            this.productosManager,
            this.proveedoresManager,
            this.ventasManager
        );
        this.uiManager            = new UIManager();
        this.configuracionManager = new ConfiguracionManager();
        this.usuariosManager      = new UsuariosManager();
        this.escanerManager       = new EscanerManager();
        this.auditoriaManager     = new AuditoriaManager();
        this.terminalesManager    = new TerminalesManager();
        this.mercadoPagoManager   = new MercadoPagoManager();
        this.adminPanelManager    = null;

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
        this.inicializarMenuMobile();
        this.inicializarGestionUsuarios();
        this.inicializarModalNIP();
        this.inicializarEscaner();
        this.inicializarFormulariosColapsables();
        this.inicializarModalDevolucion();
        this.inicializarIndicadorConexion();
        this.registrarServiceWorker();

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
            `Ticket #${ticket} · ${new Date(venta.fecha).toLocaleString()} · ${venta.metodoPago === 'tarjeta' ? 'Tarjeta' : 'Efectivo'}`;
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
            mensaje: `Ticket de devolución #${resultado.ticket} (del ticket #${dev.ticketOriginal}). El stock se repuso y se restó de los reportes.`,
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
            barra.textContent = pendientes > 0
                ? `📴 Sin conexión · ${pendientes} venta(s) guardada(s) en este equipo`
                : '📴 Sin conexión · puedes seguir vendiendo, todo se guarda en este equipo';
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
    notificarVentaNoSincronizada({ ticket }, error) {
        console.error('[Ventas] Venta sin sincronizar', ticket, error);
        this.uiManager.error(
            `La venta con ticket ${ticket} se hizo sin conexión, pero el servidor no la aceptó. ` +
            'Revisa tu inventario y, si el cliente ya pagó, vuelve a capturarla.',
            { titulo: 'Venta sin sincronizar', persistente: true });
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
            this.notificarVentaNoSincronizada({ id: p.id, ticket: p.ticket }, new Error('Rechazada al sincronizar'));
        }
    }

    /** El NIP generado (administrador principal o usuario nuevo) se ve UNA sola vez */
    async _mostrarNIPGenerado() {
        const generado = this.usuariosManager.consumirNIPGenerado();
        if (!generado) return;
        await this.uiManager.dialogo({
            tipo:    'advertencia',
            titulo:  'Anota este NIP',
            mensaje: `NIP de ${generado.nombre}. Por seguridad no se guarda a la vista: no podrás consultarlo después.`,
            detalles: [{ etiqueta: 'NIP', valor: generado.nip, destacado: true }],
            nota:    'Si lo pierdes, el administrador podrá asignar uno nuevo a los usuarios; el del administrador principal se restablece desde la consola de Firebase.',
            botones: [{ id: 'ok', texto: 'Ya lo anoté', variante: 'primary', predeterminado: true }]
        });
    }

    /** Lo llama StorageManager cuando una escucha en tiempo real falla */
    notificarErrorSincronizacion(coleccion) {
        if (!window.currentUser || this._coleccionesSinSync.has(coleccion)) return;
        this._coleccionesSinSync.add(coleccion);
        // Persistente: lo que se ve puede estar desactualizado mientras no se recargue
        this.uiManager.advertencia(
            `Se perdió la sincronización de "${NOMBRES_COLECCION[coleccion] || coleccion}". ` +
            'Lo que ves puede estar desactualizado. Revisa tu conexión y recarga la página.',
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
        this.productosManager.detenerEscucha();
        this.ventasManager.detenerEscucha();
        this.proveedoresManager.detenerEscucha();
        this.proveedoresManager.detenerEscuchaVisitas();
        this.terminalesManager.detenerEscucha();
        this.pedidosManager.detenerEscucha();
        this.adminPanelManager?.desactivar();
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
            this.pedidosManager.setAuditoriaManager(this.auditoriaManager);
            this.pedidosManager.setProductosManager(this.productosManager);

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

            await Promise.all([
                this.productosManager.cargarProductos(),
                this.ventasManager.cargarVentas(),
                this.proveedoresManager.cargarProveedores(),
                this.terminalesManager.cargarTerminales(),
                this.pedidosManager.cargarPedidos(),
                this.proveedoresManager.cargarVisitas()
            ]);

            this.productosManager.iniciarEscucha(() => {
                this.actualizarVistaProductos();
                this.actualizarSelectVentas();
                this.actualizarDashboard();
                if (this._proveedorDetalleActual) {
                    this._refrescarCatalogoDetalle();
                    this._refrescarListasFrecuentesDetalle();
                }
            });
            this.proveedoresManager.iniciarEscucha(() => {
                this.actualizarVistaProveedores();
                this.actualizarDashboard();
                if (this._proveedorDetalleActual) {
                    this._refrescarCatalogoDetalle();
                    this._refrescarListasFrecuentesDetalle();
                }
            });
            this.ventasManager.iniciarEscucha((ventas, estado) => {
                this._procesarConciliacion(ventas, estado);
                this.actualizarIndicadorConexion();
                this.actualizarDashboard();
                this._refrescarReporteSiVisible();
            });
            this.terminalesManager.iniciarEscucha(() => {
                this._actualizarVistaTerminales();
            });
            this.pedidosManager.iniciarEscucha(() => {
                this.actualizarVistaPedidos();
                if (this._proveedorDetalleActual) this._refrescarHistorialComprasDetalle();
                this._refrescarReporteSiVisible();
            });
            this.proveedoresManager.iniciarEscuchaVisitas(() => {
                if (this._proveedorDetalleActual) this._refrescarHistorialVisitasDetalle();
            });

            this.actualizarDashboard();
            this.actualizarVistaProductos();
            this.actualizarVistaProveedores();
            this.actualizarSelectVentas();
            this.actualizarVistaPedidos();
            this.actualizarMenuSegunPermisos();
            this.actualizarInfoUsuarioEnConfiguracion();

            // K-01: la venta en curso sobrevive a recargas y cierres del navegador
            const recuperados = this.ventasManager.restaurarCarrito();
            this.actualizarVistaVentaActual();
            this.datosInicializados = true;
            this.uiManager.ocultarCargando();
            if (recuperados > 0) {
                this.uiManager.info(
                    `Se recuperó la venta en curso (${recuperados} producto(s)). Revísala antes de cobrar.`,
                    { titulo: 'Venta recuperada', duracion: 9000 });
            }
            // Cada perfil entra en la primera sección que SÍ puede usar
            this._navegarA(SECCIONES.find(sec => this.usuariosManager.tienePermiso(sec)) || 'configuracion');
            this._mostrarNIPGenerado();
        } catch (error) {
            // No se opera con datos a medias: se vuelve a la pantalla de perfiles
            console.error('Error al inicializar datos:', error);
            this._detenerEscuchas();
            this.usuariosManager.cerrarSesionPerfil();
            this.uiManager.error('No se pudieron cargar los datos. Revisa tu conexión y vuelve a elegir tu perfil.');
            window.mostrarSeleccionPerfil();
        } finally {
            this._cargandoDatos = false;
        }
    }

    // ============================================================
    // MODAL NIP
    // ============================================================
    inicializarModalNIP() {
        const modal = document.getElementById('modalNIP');
        if (!modal) return;
        modal.addEventListener('click', (e) => {
            if (e.target === modal) this.cerrarModalNIP();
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
                this.escanerManager.abrir((codigo) => {
                    const campo = document.getElementById('buscarClaveVenta');
                    if (!campo) return;
                    campo.value = codigo;
                    campo.dispatchEvent(new Event('input'));
                    setTimeout(() => {
                        campo.dispatchEvent(new KeyboardEvent('keydown', {
                            key: 'Enter', code: 'Enter', bubbles: true, cancelable: true
                        }));
                    }, 80);
                });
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
    }

    // ============================================================
    // NIP — SELECCIONAR PERFIL
    // ============================================================
    /**
     * Teclado de NIP.
     *  · Normal: verifica el NIP del perfil (servidor, o este equipo si no hay red)
     *    y devuelve true/false.
     *  · opciones.capturar: solo captura los 4 dígitos y los devuelve (string) o
     *    null si se cancela; sirve para volver a autorizar una acción sensible.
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

            nombreElement.textContent = opciones.capturar && opciones.accion
                ? `${perfil.nombre} · confirma para ${opciones.accion}`
                : perfil.nombre;
            errorElement.textContent  = '';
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
                        console.error('Error al verificar el NIP:', error);
                        detalle = { ok: false, codigo: 'error' };
                    } finally {
                        verificando = false;
                    }
                    if (detalle.ok) {
                        modal.classList.add('hidden');
                        modal.style.display = 'none';
                        resolve(true);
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
        // La cuenta ya se conoce: la apariencia (modo oscuro y colores) se aplica
        // desde la selección de perfil, sin esperar al NIP. No bloquea la lista.
        this.configuracionManager.cargarColoresDesdeFirestore();

        const contenedor = document.getElementById('profilesList');
        try {
            await this.usuariosManager.inicializar();
            this._mostrarNIPGenerado();
        } catch (error) {
            console.error('Error al cargar perfiles:', error);
            contenedor.innerHTML = `
                <div class="empty-state grid-full">
                    <p>No se pudieron cargar los perfiles. Revisa tu conexión.</p>
                    <button type="button" class="btn btn-primary" id="btnReintentarPerfiles">Reintentar</button>
                </div>`;
            document.getElementById('btnReintentarPerfiles')
                ?.addEventListener('click', () => this.cargarPantallaPerfil());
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
            return `
                <div class="profile-card-item ${clase}" data-id="${esc(perfil.id)}">
                    <span class="profile-card-icon">${icono}</span>
                    <div class="profile-card-name">${esc(perfil.nombre)}</div>
                    <div class="profile-card-role">${rolTexto}</div>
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
        let nipValido = false;
        try {
            nipValido = await this.solicitarNIP(perfilId);
        } finally {
            this._solicitandoPerfil = false;
        }
        if (!nipValido) return;

        this.usuariosManager.establecerUsuarioActual(perfil);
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

    // ============================================================
    // MODALES GENERALES
    // ============================================================
    inicializarModales() {
        const modales = [
            { id: 'modalEditarProducto',  cerrarId: 'cerrarModalEditarProducto' },
            { id: 'modalEditarProveedor', cerrarId: 'cerrarModalEditarProveedor' },
            { id: 'modalSiguienteVisita', cerrarId: 'cerrarModalSiguienteVisita' },
            { id: 'modalTerminal',        cerrarId: 'cerrarModalTerminal' },
            { id: 'modalDetalleProveedor', cerrarId: 'cerrarModalDetalleProveedor' },
            { id: 'modalPedidoCatalogo',   cerrarId: 'cerrarModalPedidoCatalogo' },
            { id: 'modalRecepcionPedido',  cerrarId: 'cerrarModalRecepcionPedido' }
        ];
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
        document.getElementById('statsGrid').addEventListener('click', (e) => {
            const statCard = e.target.closest('.stat-card');
            if (statCard?.dataset.section) this.uiManager.mostrarSeccion(statCard.dataset.section);
        });
    }

    _navegarA(seccion) {
        this.uiManager.mostrarSeccion(seccion);
        if (this.uiManager.currentSection !== seccion) return; // sin permiso
        if (seccion === 'dashboard')      this.actualizarDashboard();
        if (seccion === 'reportes')       this.mostrarOpcionesReporte();
        if (seccion === 'administracion') this._activarAdminPanel();
        else                               this.adminPanelManager?.desactivar();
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

    inicializarEventListeners() {
        this.inicializarProductos();
        this.inicializarVentas();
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

        document.getElementById('tablaProductos').addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            const { accion, id } = btn.dataset;
            if (accion === 'editar')   this.mostrarModalEditarProducto(id);
            if (accion === 'eliminar') this.eliminarProducto(id);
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
            if (labelStock)   labelStock.textContent   = 'Kilos disponibles';
            if (labelPrecioV) labelPrecioV.textContent = 'Precio por kilo (Venta)';
        } else {
            grupoKilos?.classList.add('hidden');
            grupoKilosPV?.classList.add('hidden');
            if (labelStock)   labelStock.textContent   = 'Stock';
            if (labelPrecioV) labelPrecioV.textContent = 'Precio de Venta';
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
            esGranel
        };
        const resultado = await this.productosManager.agregar(producto);
        if (resultado.enProceso) return;
        if (resultado.success) {
            this.uiManager.mostrarMensaje('mensajeProductos', `✓ ${resultado.message}`, 'success');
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
            this.uiManager.mostrarMensaje('mensajeProductos', `⚠️ ${resultado.message}`, 'error');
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
        document.getElementById('editPrecioVenta').value  = producto.precioVenta;
        document.getElementById('editStock').value        = producto.stock;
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
            precioCompra: document.getElementById('editPrecioCompra').value,
            precioVenta:  document.getElementById('editPrecioVenta').value,
            stock:        document.getElementById('editStock').value,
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
        const tbody    = document.querySelector('#tablaProductos tbody');
        this.uiManager.renderizarTablaProductos(productos, tbody);
    }

    // ============================================================
    // VENTAS
    // ============================================================
    inicializarVentas() {
        const buscarClave = document.getElementById('buscarClaveVenta');
        buscarClave.addEventListener('input', () => this.buscarProductoPorClave());
        buscarClave.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                if (this.productoSeleccionado) {
                    if (this.productoSeleccionado.esGranel) {
                        document.getElementById('granelGramos')?.focus();
                    } else {
                        this.agregarAVenta();
                    }
                }
            }
        });

        document.getElementById('buscarNombreVenta').addEventListener('input', () => this.buscarProductoPorNombre());
        document.getElementById('selectProductoVenta').addEventListener('change', () => this.seleccionarProductoPorNombre());
        document.getElementById('btnAgregarVenta').addEventListener('click',   () => this.agregarAVenta());
        document.getElementById('pagoCliente').addEventListener('input',       () => this.calcularCambio());
        document.getElementById('btnPagoExacto').addEventListener('click',     () => this.establecerPagoExacto());
        document.getElementById('btnFinalizarVenta').addEventListener('click', () => this.finalizarVenta());

        document.getElementById('btnCobrarTarjeta')?.addEventListener('click', () => this.abrirModalCobrarTarjeta());

        this._inicializarGranelListeners();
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
                if (e.key === 'Enter') { e.preventDefault(); this.agregarAVenta(); }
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
                if (e.key === 'Enter') { e.preventDefault(); this.agregarAVenta(); }
            });
        }
    }

    actualizarSelectVentas() {
        const select = document.getElementById('selectProductoVenta');
        this._productosEnSelect = this.productosManager.obtenerTodos();
        this.uiManager.actualizarSelectProductos(this._productosEnSelect, select);
    }

    buscarProductoPorClave() {
        const clave = document.getElementById('buscarClaveVenta').value;
        if (!clave) {
            this.productoSeleccionado = null;
            document.getElementById('infoProductoVenta').innerHTML = '';
            this._ocultarGranel();
            return;
        }
        const producto = this.productosManager.obtenerPorClave(clave);
        if (producto) {
            this.productoSeleccionado = producto;
            document.getElementById('buscarNombreVenta').value   = '';
            document.getElementById('selectProductoVenta').value = '';
            this.mostrarInfoProductoVenta();
        } else {
            this.productoSeleccionado = null;
            document.getElementById('infoProductoVenta').innerHTML = '';
            this._ocultarGranel();
        }
    }

    buscarProductoPorNombre() {
        const termino = document.getElementById('buscarNombreVenta').value;
        if (!termino) { this.actualizarSelectVentas(); return; }
        const productos = this.productosManager.buscar(termino);
        this._productosEnSelect = productos;
        if (productos.length === 1) {
            this.productoSeleccionado = productos[0];
            this.mostrarInfoProductoVenta();
        } else {
            // No dejar seleccionado un producto que ya no corresponde a lo escrito
            this._limpiarSeleccionVenta();
        }
        this.uiManager.actualizarSelectProductos(productos, document.getElementById('selectProductoVenta'));
    }

    _limpiarSeleccionVenta() {
        this.productoSeleccionado = null;
        document.getElementById('infoProductoVenta').innerHTML = '';
        this._ocultarGranel();
    }

    seleccionarProductoPorNombre() {
        const select = document.getElementById('selectProductoVenta');
        const idx    = select.value;
        if (idx === '' || idx === null || idx === undefined) {
            this.productoSeleccionado = null;
            document.getElementById('infoProductoVenta').innerHTML = '';
            this._ocultarGranel();
            return;
        }
        const lista    = this._productosEnSelect || this.productosManager.obtenerTodos();
        const producto = lista[parseInt(idx)];
        if (producto) {
            this.productoSeleccionado = producto;
            document.getElementById('buscarClaveVenta').value  = producto.clave;
            document.getElementById('buscarNombreVenta').value = producto.nombre;
            this.mostrarInfoProductoVenta();
        }
    }

    mostrarInfoProductoVenta() {
        const producto   = this.productoSeleccionado;
        const contenedor = document.getElementById('infoProductoVenta');
        if (!producto || !contenedor) return;

        const stockReal   = stockVisible(producto);
        const stockTexto  = producto.esGranel ? `${stockReal.toFixed(3)} kg` : stockReal;
        const faltante    = stockFaltante(producto);
        const avisoStock  = this.ventasManager.permiteSinExistencias() && stockReal <= 0
            ? `<br><small class="text-warning">⚠ Sin existencias registradas: se podrá vender y quedará por conciliar${faltante > 0 ? ` (ya hay ${producto.esGranel ? faltante.toFixed(3) + ' kg' : faltante} vendidos sin stock)` : ''}.</small>`
            : '';
        const precioTexto = producto.esGranel ? `$${producto.precioVenta.toFixed(2)}/kg` : `$${producto.precioVenta.toFixed(2)}`;

        contenedor.innerHTML = `
            <div class="info-panel is-success">
                <strong>${esc(producto.nombre)}</strong>
                ${producto.esGranel ? '<span class="badge badge-primary">⚖ Granel</span>' : ''}
                <br>
                <small>Precio: ${precioTexto} | Stock disponible: ${esc(stockTexto)}</small>${avisoStock}
            </div>
        `;

        if (producto.esGranel) {
            this._mostrarGranel();
        } else {
            this._ocultarGranel();
            const cantInput = document.getElementById('cantidadVenta');
            if (cantInput) { cantInput.value = 1; cantInput.focus(); }
        }
    }

    _mostrarGranel() {
        const grupoGranel   = document.getElementById('granelVentaGroup');
        const cantidadGroup = document.getElementById('cantidadVentaGroup');
        if (grupoGranel)   grupoGranel.style.display = 'block';
        if (cantidadGroup) cantidadGroup.style.display = 'none';
        const granelGramos = document.getElementById('granelGramos');
        document.getElementById('granelPrecio').value = '';
        if (granelGramos) { granelGramos.value = ''; granelGramos.focus(); }
    }

    _ocultarGranel() {
        const grupoGranel   = document.getElementById('granelVentaGroup');
        const cantidadGroup = document.getElementById('cantidadVentaGroup');
        if (grupoGranel)   grupoGranel.style.display = 'none';
        if (cantidadGroup) cantidadGroup.style.display = 'block';
    }

    agregarAVenta() {
        if (!this.productoSeleccionado) { this.uiManager.advertencia('Seleccione un producto'); return; }

        // Usar los datos vigentes: el precio o el stock pudieron cambiar desde la selección
        const idElegido = this.productoSeleccionado.id;
        const producto  = idElegido ? this.productosManager.obtenerPorId(idElegido) : this.productoSeleccionado;
        if (!producto) {
            this.uiManager.advertencia('Ese producto ya no existe en Productos');
            this._limpiarSeleccionVenta();
            return;
        }
        let resultado;

        if (producto.esGranel) {
            const gramosInput = parseFloat(document.getElementById('granelGramos').value) || 0;
            const precioInput = parseFloat(document.getElementById('granelPrecio').value) || 0;

            if (gramosInput < 0 || precioInput < 0 || (gramosInput === 0 && precioInput === 0)) {
                this.uiManager.advertencia('Ingrese los gramos o el precio a cobrar (mayores a 0)');
                return;
            }

            const precioKilo   = producto.precioVenta;
            const gramos       = gramosInput > 0 ? gramosInput : (precioInput / precioKilo) * 1000;
            const precio       = precioInput > 0 ? precioInput : (gramos / 1000) * precioKilo;
            const kgEnCarrito  = this.ventasManager.obtenerStockEnCarrito(producto.clave) / 1000;
            const kgDisponible = stockVisible(producto) - kgEnCarrito;

            if (!this.ventasManager.permiteSinExistencias() && gramos / 1000 > kgDisponible + 1e-9) {
                this.uiManager.advertencia(`Stock insuficiente. Solo quedan ${(kgDisponible * 1000).toFixed(0)} g disponibles.`);
                return;
            }
            resultado = this.ventasManager.agregarItemGranel(producto, gramos, precio);

        } else {
            const texto    = document.getElementById('cantidadVenta').value.trim();
            const cantidad = texto === '' ? 1 : leerNumero(texto);
            if (!Number.isInteger(cantidad) || cantidad <= 0) {
                this.uiManager.advertencia('La cantidad debe ser un número entero mayor a 0');
                return;
            }
            const stockEnCarrito  = this.ventasManager.obtenerStockEnCarrito(producto.clave);
            const stockDisponible = stockVisible(producto) - stockEnCarrito;

            if (!this.ventasManager.permiteSinExistencias() && cantidad > stockDisponible) {
                this.uiManager.advertencia(`Stock insuficiente. Solo quedan ${stockDisponible} unidades disponibles.`);
                return;
            }
            resultado = this.ventasManager.agregarItemVenta(producto, cantidad);
        }

        if (!resultado.success) { this.uiManager.advertencia(resultado.message); return; }

        document.getElementById('cantidadVenta').value         = '';
        document.getElementById('buscarClaveVenta').value      = '';
        document.getElementById('buscarNombreVenta').value     = '';
        document.getElementById('selectProductoVenta').value   = '';
        this._limpiarSeleccionVenta();
        this.actualizarVistaVentaActual();
        setTimeout(() => { document.getElementById('buscarClaveVenta')?.focus(); }, 50);
    }

    actualizarVistaVentaActual() {
        const items         = this.ventasManager.obtenerVentaActual();
        const contenedor    = document.getElementById('listaVenta');
        const totalElemento = document.getElementById('totalVenta');
        this.uiManager.renderizarListaVenta(items, contenedor);
        this.uiManager.actualizarTotalVenta(this.ventasManager.calcularTotal(), totalElemento);
        this.calcularCambio();
    }

    _aplicarCambioCarrito(resultado) {
        if (!resultado.success) this.uiManager.advertencia(resultado.message);
        this.actualizarVistaVentaActual();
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
        ['btnFinalizarVenta', 'btnCobrarTarjeta'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.disabled = bloquear;
        });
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
            if (this._cobro) {
                this.uiManager.advertencia('Hay un cobro con tarjeta en curso. Termínalo o cancélalo antes de cobrar en efectivo.');
                return { success: false };
            }
            const pago = redondearMoneda(parseFloat(document.getElementById('pagoCliente').value) || 0);
            if (pago < total) {
                this.uiManager.advertencia('El pago es insuficiente');
                return { success: false };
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

        const venta          = resultado.venta;
        const ticket         = resultado.ticket;
        const usuarioNombre  = venta.usuario?.nombre || 'Sistema';
        const metodoPagoText = metodoPago === 'tarjeta'
            ? `Tarjeta MP — ${venta.infoTarjeta?.terminalNombre || 'terminal'}`
            : 'Efectivo';
        const notasVenta = [];
        if (resultado.sinConexion) {
            notasVenta.push(`Guardada sin conexión con ticket provisional ${ticket}. Se sincroniza sola cuando vuelva internet.`);
        }
        if (venta.incidencias?.length) {
            notasVenta.push(`Revisa el inventario:\n- ${venta.incidencias.join('\n- ')}`);
        }
        const notaInventario = notasVenta.join('\n\n');

        // Un solo cuadro: resumen de la venta (con el cambio a la vista) y la
        // pregunta de si se descarga el ticket.
        const detalles = [
            { etiqueta: 'Ticket',       valor: `#${ticket}` },
            { etiqueta: 'Atendido por', valor: usuarioNombre },
            { etiqueta: 'Método',       valor: metodoPagoText },
            { etiqueta: 'Total',        valor: `$${venta.total.toFixed(2)}` }
        ];
        if (metodoPago === 'efectivo') {
            detalles.push(
                { etiqueta: 'Pago',   valor: `$${venta.pago.toFixed(2)}` },
                { etiqueta: 'Cambio', valor: `$${venta.cambio.toFixed(2)}`, destacado: true }
            );
        }
        const respuesta = await this.uiManager.dialogo({
            tipo:    notaInventario ? 'advertencia' : 'exito',
            titulo:  'Venta realizada',
            mensaje: '¿Descargar ticket de venta?',
            detalles,
            nota:    notaInventario || undefined,
            botones: [
                { id: 'cerrar',    texto: 'Ahora no',           variante: 'secondary', cancelar: true },
                { id: 'descargar', texto: '📥 Descargar ticket', variante: 'primary',   predeterminado: true }
            ]
        });
        if (respuesta.id === 'descargar') {
            this.ventasManager.descargarTicket(venta, ticket);
        }
        this.actualizarIndicadorConexion();

        setTimeout(() => { document.getElementById('buscarClaveVenta')?.focus(); }, 50);
        return resultado;
    }

    // ============================================================
    // COBRO CON TARJETA — MERCADO PAGO (Orders API v1)
    // ============================================================

    abrirModalCobrarTarjeta() {
        // Cobro en curso: volver a mostrarlo, sin olvidar su order
        if (this._cobro) { this.abrirModal('modalCobrarTarjeta'); return; }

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

        const total      = this.ventasManager.calcularTotal();
        const contenedor = document.getElementById('cobrarTarjetaContenido');
        if (!contenedor) return;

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
    }

    /** Olvida el cobro. Llamar SOLO cuando ya no puede cobrar o la venta se guardó */
    _finalizarCobro() {
        this.mercadoPagoManager.limpiarOrderActual();
        this.ventasManager.bloquearPorCobro(false);
        this._cobro = null;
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
        if (cobro.cancelarSolicitado) {
            this._finalizarCobro();
            this.cerrarModal('modalCobrarTarjeta');
            return;
        }

        const resultado = await this.mercadoPagoManager.crearOrder(terminalId, cobro.total, descripcion);

        if (!resultado.success) {
            this._volverAPaso1(`❌ No se pudo crear la order:\n${resultado.mensaje}\n\nAntes de reintentar, confirma que la terminal no muestre un cobro pendiente.`);
            return;
        }

        cobro.orderId = resultado.orderId;
        cobro.creando = false;

        const orderBadge = document.getElementById('mpOrderIdBadge');
        if (orderBadge) {
            orderBadge.textContent = `Order ID: ${resultado.orderId}`;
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

        this.mercadoPagoManager.setOnEstadoCambia((estado) => {
            this._actualizarEstadoMP(estado);
        });
        this.mercadoPagoManager.iniciarPolling(resultado.orderId);

        // El usuario pidió cancelar mientras la order se estaba creando
        if (cobro.cancelarSolicitado) await this._cancelarCobroTarjeta();
    }

    _actualizarEstadoMP(estado) {
        const info = this.mercadoPagoManager.describirEstado(estado);

        const iconoEl    = document.getElementById('mpEstadoIcono');
        const textoEl    = document.getElementById('mpEstadoTexto');
        const subEl      = document.getElementById('mpEstadoSub');
        const barEl      = document.getElementById('mpProgressBar');
        const btnConf    = document.getElementById('btnMPConfirmar');
        const btnCancel  = document.getElementById('btnMPCancelarIntent');

        if (iconoEl) {
            iconoEl.textContent = info.icono;
            if (['processed', 'canceled', 'expired', 'failed'].includes(estado)) {
                iconoEl.classList.add('static');
            } else {
                iconoEl.classList.remove('static');
            }
        }
        if (textoEl) { textoEl.textContent = info.texto; textoEl.style.color = info.color; }

        const subs = {
            'created':         'La order fue enviada. La terminal debería mostrar la pantalla de pago en breve.',
            'at_terminal':     'La terminal recibió la solicitud. Pide al cliente que acerque o inserte su tarjeta.',
            'processed':       '¡El pago fue aprobado! Confirma para registrar la venta en el sistema.',
            'canceled':        'El pago fue cancelado. Puedes intentar de nuevo o cobrar en efectivo.',
            'expired':         'La order expiró sin ser procesada (15 min). Intenta de nuevo.',
            'failed':          'El pago fue rechazado. Intenta de nuevo o cobra en efectivo.',
            'action_required': 'La terminal requiere una acción del cliente o del cajero.'
        };
        if (subEl) subEl.textContent = subs[estado] || '';

        if (btnConf) {
            if (estado === 'processed') btnConf.classList.remove('hidden');
            else btnConf.classList.add('hidden');
        }

        if (btnCancel) {
            if (estado === 'processed') {
                btnCancel.disabled    = true;
                btnCancel.textContent = '✅ Pago exitoso';
            } else if (['canceled', 'expired', 'failed'].includes(estado)) {
                btnCancel.disabled    = false;
                btnCancel.textContent = 'Cerrar';
            }
        }

        if (['processed', 'canceled', 'expired', 'failed'].includes(estado)) {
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
            if (sub) sub.textContent = 'Se cancelará en cuanto la order termine de crearse…';
            return;
        }

        const order = this.mercadoPagoManager.obtenerOrderActual();
        const yaInactiva = ['canceled', 'expired', 'failed'].includes(order?.status);

        if (!yaInactiva) {
            cobro.cancelando = true;
            const resultado = await this.mercadoPagoManager.cancelarOrder(cobro.orderId);
            cobro.cancelando = false;

            if (!resultado.success) {
                if (resultado.pagada) {
                    cobro.pagado = true;
                    this._actualizarEstadoMP('processed');
                }
                this.uiManager.alerta(`ℹ️ ${resultado.mensaje}`);
                return;
            }

            this.auditoriaManager.registrar('PAGO_TARJETA_CANCELADO', {
                terminal: cobro.terminal.nombre || '-',
                orderId:  cobro.orderId,
                monto:    `$${cobro.total.toFixed(2)}`
            });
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

    async marcarVisita(id) {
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
        const productos = this.productosManager.obtenerTodos();
        select.innerHTML = '<option value="">-- Seleccione un producto --</option>' +
            productos.map(p => `<option value="${esc(p.id)}">${esc(p.nombre)} (Clave: ${esc(p.clave)})</option>`).join('');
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
        if (!this._proveedorDetalleActual) return;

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
        if (!this._proveedorDetalleActual) return;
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
        if (!this.usuariosManager.tienePermiso('pedidos_gestionar')) {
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
            resultado = await this.pedidosManager.completarPedido(this._pedidoRecepcionId, itemsRecibidos);
        } finally {
            if (boton) boton.disabled = false;
        }
        if (resultado.enProceso) return;

        if (resultado.success) {
            this.cerrarModal('modalRecepcionPedido');

            this.uiManager.exito('Pedido recibido. El stock de los productos marcados ya fue actualizado.');
            if (resultado.productosNoActualizados?.length > 0) {
                this.uiManager.advertencia(
                    `No se pudo actualizar el stock de: ${resultado.productosNoActualizados.join(', ')} ` +
                    '(probablemente fueron eliminados de Productos). El resto sí se registró correctamente en Compras.',
                    { titulo: 'Stock sin actualizar', persistente: true });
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
    }

    /** Si el usuario está viendo Reportes, lo refresca solo cuando cambian ventas o pedidos */
    _refrescarReporteSiVisible() {
        if (this.uiManager.currentSection === 'reportes' && this.datosInicializados) {
            // Refresco automático: nunca interrumpe con avisos
            this.generarReporte({ silencioso: true });
        }
    }

    mostrarOpcionesReporte() {
        const tipoDato       = document.getElementById('tipoDatoReporte')?.value || 'ventas';
        const tipo           = document.getElementById('tipoReporte').value;
        const opcionesFecha  = document.getElementById('opcionesFecha');

        if (tipoDato !== 'compras') {
            document.getElementById('btnExportarReporteCompras')?.remove();
        }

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
        if (tipo === 'fecha' && !parametros.fecha) falta = 'Seleccione una fecha';
        else if (tipo === 'rango' && (!parametros.fechaInicio || !parametros.fechaFin)) falta = 'Seleccione ambas fechas';
        else if (tipo === 'rango' && parametros.fechaInicio > parametros.fechaFin) falta = 'La fecha inicial no puede ser posterior a la final';
        if (falta) this._avisarReporte(falta, silencioso);
        return !falta;
    }

    generarReporte({ silencioso = false } = {}) {
        const tipoDato = document.getElementById('tipoDatoReporte')?.value || 'ventas';

        if (tipoDato === 'compras') { this._generarReporteCompras(silencioso); return; }

        // No estamos en Compras: si quedó el botón de exportar de una vista anterior, se quita.
        document.getElementById('btnExportarReporteCompras')?.remove();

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

        // Se clona/reemplaza el contenedor para no acumular listeners
        // cada vez que se regenera el reporte (evita fugas de memoria y
        // duplicidad de eventos si se genera varias veces seguidas).
        const contenedorOriginal = document.getElementById('contenidoReporte');
        const contenedor = contenedorOriginal.cloneNode(false);
        contenedorOriginal.parentNode.replaceChild(contenedor, contenedorOriginal);

        const todasVentas = this.ventasManager.obtenerTodas();
        this.uiManager.renderizarReporte(reporte, contenedor, todasVentas, this.reportesManager);
        this.inicializarEventListenersReporte(reporte, todasVentas);
    }

    _generarReporteCompras(silencioso = false) {
        if (!this.usuariosManager.tienePermiso('pedidos_reportes')) {
            this._avisarReporte('❌ No tienes permiso para ver reportes de compras', silencioso);
            return;
        }

        const tipo       = document.getElementById('tipoReporte').value;
        const parametros = this._leerParametrosPeriodo(tipo);

        if (!this._periodoValido(tipo, parametros, silencioso)) return;

        const proveedorId = document.getElementById('proveedorReporteSelect')?.value || null;
        const reporte      = this.pedidosManager.generarReporteCompras(tipo, parametros, proveedorId || null);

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

        this._insertarBotonExportarReporte(contenedor, () => this.pedidosManager.descargarReporteCompras(reporte));
    }

    _generarReporteFlujo(silencioso = false) {
        if (!this.usuariosManager.tienePermiso('reportes_generar')) {
            this._avisarReporte('❌ No tienes permiso para ver este reporte', silencioso);
            return;
        }

        const tipo       = document.getElementById('tipoReporte').value;
        const parametros = this._leerParametrosPeriodo(tipo);

        if (!this._periodoValido(tipo, parametros, silencioso)) return;

        const reporte    = this.reportesManager.generarReporteFlujo(tipo, parametros);
        const contenedor = document.getElementById('contenidoReporte');
        this.uiManager.renderizarReporteFlujo(reporte, contenedor);
    }

    _insertarBotonExportarReporte(contenedor, onClick) {
        let btnExportar = document.getElementById('btnExportarReporteCompras');
        if (!btnExportar) {
            btnExportar = document.createElement('button');
            btnExportar.id = 'btnExportarReporteCompras';
            btnExportar.className = 'btn btn-success mt-sm';
            btnExportar.textContent = '📥 Exportar Reporte de Compras';
            contenedor.parentElement.insertBefore(btnExportar, contenedor);
        }
        btnExportar.onclick = onClick;
    }

    inicializarEventListenersReporte(reporte, todasVentas) {
        const contenedor = document.getElementById('contenidoReporte');
        contenedor.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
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
            statTotalVentas.addEventListener('click', () => {
                document.getElementById('seccionRankingProductos')?.classList.add('hidden');
                document.getElementById('seccionTickets')?.classList.remove('hidden');
                const btnRanking = document.getElementById('btnMostrarRankingProductos');
                if (btnRanking) {
                    btnRanking.textContent = '📋 Ver Ranking de Productos';
                    btnRanking.classList.replace('btn-secondary','btn-primary');
                }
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

        contenedor.innerHTML = `
            <div class="btn-row terminales-toolbar">
                <button id="btnAgregarTerminal" class="btn-mp-add">
                    ➕ Agregar Terminal
                </button>
                <button id="btnVerTerminalesMP" class="btn-mp-sync">
                    🔄 Ver terminales en mi cuenta MP
                </button>
            </div>

            <div id="mpApiTerminalsList" class="hidden"></div>

            ${terminales.length === 0 ? `
                <div class="terminales-empty">
                    <span class="terminales-empty-icon">🖥️</span>
                    <p class="terminales-empty-title">No hay terminales registradas.</p>
                    <p class="terminales-empty-text">
                        Registra el <strong>Terminal ID</strong> de tu dispositivo Mercado Pago Point
                        (lo encuentras en la app MP → Cobrar con Point → tu dispositivo → Ajustes).
                    </p>
                </div>
            ` : terminales.map(t => `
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
                        <button class="btn btn-primary btn-sm"   data-accion="editar-terminal"   data-id="${esc(t.id)}">✏️ Editar</button>
                        <button class="btn btn-secondary btn-sm" data-accion="toggle-terminal"   data-id="${esc(t.id)}">
                            ${t.activa ? '⏸ Desactivar' : '▶ Activar'}
                        </button>
                        <button class="btn btn-danger btn-sm"    data-accion="eliminar-terminal" data-id="${esc(t.id)}">🗑️ Eliminar</button>
                    </div>
                </div>
            `).join('')}
        `;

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

                listDiv.querySelectorAll('button[data-accion="usar-terminal-id"]').forEach(btn2 => {
                    btn2.addEventListener('click', () => {
                        const tid = btn2.dataset.terminalId;
                        this.abrirModalTerminal(null, tid);
                    });
                });
            }

            listDiv.classList.remove('hidden');
        } catch (err) {
            console.error('[TerminalesMP]', err);
            if (listDiv) {
                listDiv.innerHTML = `
                    <div class="info-panel is-danger">
                        <p class="text-danger">❌ Error al consultar la API de MP: ${esc(err.message)}</p>
                    </div>`;
                listDiv.classList.remove('hidden');
            }
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '🔄 Ver terminales en mi cuenta MP'; }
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
            const limite      = this.usuariosManager.obtenerLimiteUsuarios();
            if (esPlanTotal) {
                configPlanBadge.innerHTML = `
                    <span class="acceso-badge total">🟢 Plan Pro — Acceso Total</span>
                    <p class="plan-note">
                        Máximo de usuarios secundarios: <strong>${limite}</strong>
                    </p>`;
            } else {
                configPlanBadge.innerHTML = `
                    <span class="acceso-badge basico">🔵 Plan Basic — Inventario, Ventas y Configuración</span>
                    <p class="plan-note">
                        Máximo de usuarios secundarios: <strong>${limite}</strong>
                    </p>
                    <a href="https://elaba987.github.io/pagina_inventario/" target="_blank"
                       class="btn btn-primary btn-sm plan-upgrade">
                        ⚡ Actualizar a Pro
                    </a>`;
            }
        }

        this.configuracionManager.actualizarInputMeta();

        const seccionGestion = document.getElementById('seccionGestionUsuarios');
        if (seccionGestion) {
            if (this.usuariosManager.esAdministrador()) {
                const limite   = this.usuariosManager.obtenerLimiteUsuarios();
                const actuales = this.usuariosManager.contarUsuariosSecundarios();
                const descEl   = seccionGestion.querySelector('.desc-limite-usuarios');
                if (descEl) descEl.textContent = `Puedes crear hasta ${limite} usuarios (${actuales}/${limite} usados).`;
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
        this.adminPanelManager?.desactivar();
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
            if (usuario.rol === 'empleado' && usuario.permisos) {
                usuario.permisos.forEach(permiso => {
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
        const cuentaEsTotal     = this.usuariosManager.cuentaTieneAccesoTotal();
        const gruposBloqueados  = cuentaEsTotal ? [] : ['Proveedores', 'Pedidos', 'Reportes'];

        let html = '';
        for (const [grupo, permisos] of Object.entries(permisosAgrupados)) {
            const bloqueado = gruposBloqueados.includes(grupo);
            html += `
                <div class="permission-group">
                    <div class="permission-group-title">
                        ${grupo}
                        ${bloqueado ? '<span class="label-hint text-warning">(requiere Plan Pro)</span>' : ''}
                    </div>`;
            for (const [key, descripcion] of Object.entries(permisos)) {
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
                    titulo:  usuarioId ? 'NIP restablecido' : 'NIP del nuevo usuario',
                    mensaje: `Entrega este NIP a ${nombre}. No se podrá consultar después.`,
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
            contenedor.innerHTML = `
                <div class="empty-state">
                    <p>No hay usuarios secundarios creados</p>
                    <p class="text-sm">Puedes crear hasta ${this.usuariosManager.obtenerLimiteUsuarios()} usuarios con diferentes permisos</p>
                </div>`;
            return;
        }

        const permisosMap   = this.usuariosManager.obtenerPermisos();
        const cuentaEsTotal = this.usuariosManager.cuentaTieneAccesoTotal();

        contenedor.innerHTML = usuariosSecundarios.map(usuario => {
            const esAdmin   = usuario.rol === 'administrador';
            const rolTexto  = esAdmin ? '👑 Administrador' : '👤 Empleado';
            const rolClase  = esAdmin ? 'admin' : 'employee';
            const efectivos = this.usuariosManager._resolverPermisosEfectivos(usuario);

            let permisosHtml = '';
            if (esAdmin) {
                permisosHtml = `<span class="text-success text-sm">✅ Acceso completo al plan ${cuentaEsTotal ? 'Pro' : 'Basic'}</span>`;
            } else if (efectivos.length === 0) {
                permisosHtml = '<span class="text-danger text-sm">Sin permisos asignados</span>';
            } else {
                permisosHtml = efectivos
                    .map(p => `<span class="badge">${esc(permisosMap[p] || p)}</span>`)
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