// dashboard.js - Panel de control con alertas de stock y próximas visitas

import { escaparHTML, costoVenta, stockFaltante, redondearMoneda, cifraTarjeta, veCostos, llevaInventario } from './util.js';
import { calcularPorPedir } from './reposicion.js';
import { Reloj } from './reloj.js';

export class DashboardManager {
    constructor(productosManager, proveedoresManager, ventasManager) {
        this.productosManager   = productosManager;
        this.proveedoresManager = proveedoresManager;
        this.ventasManager      = ventasManager;
        // Opcionales: sin ellos el panel muestra solo lo que sí puede afirmar.
        this.gastosManager      = null;   // N-05: gastos del día
        this.clientesManager    = null;   // N-01: lo que los clientes deben
        this.cajaManager        = null;   // N-02: estado de la caja
    }

    setGastosManager(mgr)   { this.gastosManager = mgr; }
    setClientesManager(mgr) { this.clientesManager = mgr; }
    setCajaManager(mgr)     { this.cajaManager = mgr; }

    /** Lista «Por pedir» (F-02), agrupada por proveedor */
    obtenerPorPedir() {
        if (!llevaInventario()) return { grupos: [], total: 0 };
        return calcularPorPedir({
            productos:   this.productosManager.productos,
            ventas:      this.ventasManager.obtenerTodas(),
            proveedores: this.proveedoresManager.obtenerTodos()
        });
    }

    // ─── ESTADÍSTICAS RÁPIDAS ────────────────────────────────────────────
    obtenerEstadisticas() {
        const utilidadBruta = this.calcularUtilidadBruta();
        const gastosHoy = this.gastosManager?.obtenerTotalDelDia
            ? redondearMoneda(Number(this.gastosManager.obtenerTotalDelDia()) || 0) : null;
        // Mermas (N-03): el costo de lo que se dio de baja también le resta al día
        const mermasHoy = redondearMoneda(Number(this.productosManager.costoMermasDelDia?.()) || 0);
        return {
            ventasHoy:          this.calcularVentasHoy(),
            utilidadBruta,
            gastosHoy,
            mermasHoy,
            utilidadEstimada:   gastosHoy === null ? null : redondearMoneda(utilidadBruta - gastosHoy - mermasHoy),
            porCobrar:          this.clientesManager?.visible() ? this.clientesManager.totalPorCobrar() : null,
            proveedoresHoy:     this.proveedoresManager.obtenerProveedoresHoy().length,
            productosPorPedir:  this.obtenerPorPedir().total,
            productosPorConciliar: this.productosManager.obtenerPorConciliar().length
        };
    }

    calcularVentasHoy() {
        const hoy       = Reloj.ahora();
        const ventasHoy = this.ventasManager.obtenerVentasPorFecha(hoy);
        return ventasHoy.reduce((sum, v) => sum + v.total, 0);
    }

    /** Ventas − costo de lo vendido (el margen bruto). No descuenta gastos. */
    calcularUtilidadBruta() {
        const hoy       = Reloj.ahora();
        const ventasHoy = this.ventasManager.obtenerVentasPorFecha(hoy);
        const ingresos  = ventasHoy.reduce((sum, v) => sum + v.total, 0);
        // Las devoluciones recuperan su costo (costoVenta trae el signo)
        const costos    = ventasHoy.reduce((sum, v) => sum + costoVenta(v), 0);
        return redondearMoneda(ingresos - costos);
    }

    // ─── RENDER PRINCIPAL ────────────────────────────────────────────────
    renderizar(contenedor) {
        const stats = this.obtenerEstadisticas();
        const meta  = window.configuracionManager?.obtenerMetaVentasDiaria() || 0;
        // Una tarjeta solo se puede tocar si el perfil entra a esa sección
        const puedeVer = seccion => window.appInstance?.usuariosManager?.tienePermiso(seccion) ?? true;
        const enlace = (seccion, etiqueta) => puedeVer(seccion)
            ? `class="stat-card is-clickable" data-section="${seccion}" role="button" tabindex="0" title="${etiqueta}"` : 'class="stat-card"';
        const veProveedores = puedeVer('proveedores');   // plan Pro

        contenedor.innerHTML = `
            <div ${enlace('reportes', 'Ver reportes de ventas')}>
                <h4>Ventas Hoy</h4>
                ${cifraTarjeta(`$${stats.ventasHoy.toFixed(2)}`)}
            </div>
            ${veCostos() ? this._tarjetaUtilidad(stats) : ''}
            ${veProveedores ? `
            <div class="stat-card is-clickable" data-section="proveedores" role="button" tabindex="0" title="Ver proveedores">
                <h4>Proveedores Hoy</h4>
                ${cifraTarjeta(stats.proveedoresHoy)}
            </div>` : ''}
            ${llevaInventario() ? `
            <div ${enlace('productos', 'Ver productos por pedir')}>
                <h4>Por pedir</h4>
                ${cifraTarjeta(stats.productosPorPedir)}
            </div>` : ''}
            ${stats.porCobrar === null ? '' : `
            <div class="stat-card is-clickable ${stats.porCobrar > 0 ? 'is-warning' : ''}" data-dashboard-accion="clientes">
                <h4>Por cobrar (fiado)</h4>
                ${cifraTarjeta(`$${stats.porCobrar.toFixed(2)}`)}
            </div>`}
        `;

        this._renderizarBarraMeta(stats.ventasHoy, meta);
        this._renderizarBotonInventario();
        this.renderizarCaja(stats);
        this.renderizarAlertasStock();
        this.renderizarProximasVisitas();
    }

    // ─── UTILIDAD DEL DÍA (F-01) ─────────────────────────────────────────
    // Con gastos registrados la cifra principal es la utilidad ESTIMADA
    // (utilidad bruta − gastos) y el detalle queda plegado. Sin gastos solo se
    // puede afirmar la utilidad BRUTA, y así se llama.
    _tarjetaUtilidad(stats) {
        const dinero = n => `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`;
        if (stats.utilidadEstimada === null) {
            return `
            <div class="stat-card is-success">
                <h4>Utilidad bruta hoy</h4>
                ${cifraTarjeta(dinero(stats.utilidadBruta))}
                <small class="text-muted">Ventas − costo de lo vendido</small>
            </div>`;
        }
        return `
            <div class="stat-card ${stats.utilidadEstimada >= 0 ? 'is-success' : 'is-danger'}">
                <h4>Utilidad estimada del día</h4>
                ${cifraTarjeta(dinero(stats.utilidadEstimada))}
                <details class="stat-detalle">
                    <summary>Ver detalle</summary>
                    <div>Utilidad bruta: ${dinero(stats.utilidadBruta)}</div>
                    <div>Gastos del día: −${dinero(stats.gastosHoy)}</div>
                    ${stats.mermasHoy > 0 ? `<div>Mermas (costo de lo dado de baja): −${dinero(stats.mermasHoy)}</div>` : ''}
                </details>
            </div>`;
    }

    // ─── BARRA DE PROGRESO DE META ───────────────────────────────────────
    _renderizarBarraMeta(ventasHoy, meta) {
        const contenedor = document.getElementById('dashboardMetaVentas');
        if (!contenedor) return;

        if (meta <= 0) {
            contenedor.innerHTML = `
                <span class="text-muted">
                    💡 Sin meta diaria configurada${window.appInstance?.usuariosManager?.esAdministrador() ? `
                    — <a href="#" id="linkIrConfigMeta" class="inline-link">Definir una meta</a>` : ''}
                </span>`;

            document.getElementById('linkIrConfigMeta')?.addEventListener('click', (e) => {
                e.preventDefault();
                window.appInstance?.uiManager.mostrarSeccion('configuracion');
            });
            return;
        }

        const porcentaje  = Math.min((ventasHoy / meta) * 100, 100);
        const completada  = ventasHoy >= meta;
        const falta       = Math.max(meta - ventasHoy, 0);

        let nivel;
        if (completada || porcentaje >= 75) nivel = 'is-success';
        else if (porcentaje >= 40)          nivel = 'is-warning';
        else                                nivel = 'is-danger';

        const etiquetaDentro = porcentaje >= 15;

        contenedor.innerHTML = `
            <div class="meta-progress ${nivel}">
                <div class="meta-progress-header">
                    <div>
                        <strong>🎯 Meta diaria de ventas</strong>
                        <span class="text-muted text-sm">Meta: <strong>$${meta.toFixed(2)}</strong></span>
                    </div>
                    <span class="meta-progress-status">
                        ${completada ? '✅ ¡Meta alcanzada!' : `Faltan $${falta.toFixed(2)}`}
                    </span>
                </div>
                <div class="meta-progress-track">
                    <div id="barraMetaFill" class="meta-progress-fill" style="width:${porcentaje}%;">
                        ${etiquetaDentro ? `<span class="meta-progress-label">${porcentaje.toFixed(1)}%</span>` : ''}
                    </div>
                    ${!etiquetaDentro ? `<span class="meta-progress-label is-outside">${porcentaje.toFixed(1)}%</span>` : ''}
                </div>
                <div class="meta-progress-scale">
                    <span>$0</span>
                    <span>$${(meta / 2).toFixed(0)}</span>
                    <span>$${meta.toFixed(2)}</span>
                </div>
            </div>
        `;

        requestAnimationFrame(() => {
            const fill = document.getElementById('barraMetaFill');
            if (fill) {
                fill.style.width = '0%';
                requestAnimationFrame(() => {
                    fill.style.width = `${porcentaje}%`;
                });
            }
        });
    }

    // ─── BOTÓN DESCARGAR INVENTARIO ──────────────────────────────────────
    _renderizarBotonInventario() {
        const contenedor = document.getElementById('dashboardBotonInventario');
        if (!contenedor) return;
        // El inventario es de Productos: quien no entra ahí tampoco lo descarga aquí
        if (!(window.appInstance?.usuariosManager?.tienePermiso('productos') ?? true)) { contenedor.innerHTML = ''; return; }

        contenedor.innerHTML = `
            <button id="btnDashboardDescargaInventario" class="btn btn-success">
                📥 ${llevaInventario() ? 'Descargar Inventario Completo' : 'Descargar lista de productos'}
            </button>
        `;

        document.getElementById('btnDashboardDescargaInventario')
            ?.addEventListener('click', () => {
                this.productosManager.descargarArchivoAlmacen();
            });
    }

    // ─── CAJA, GASTOS Y MERMAS DEL DÍA (N-02, N-05, N-03) ───────────────

    /** Botones de caja, gasto y clientes que puede usar el perfil (cajaUI.js atiende el clic) */
    _botonesDeCaja(miTurno, tamano = '') {
        const app = window.appInstance;
        const puede = (p) => app?.usuariosManager?.tienePermiso?.(p) === true;
        const boton = (accion, variante, texto) =>
            `<button type="button" class="btn ${variante}${tamano}" data-dashboard-accion="${accion}">${texto}</button>`;
        const botones = [];
        if (puede('caja')) {
            botones.push(miTurno ? boton('caja', 'btn-warning', '🔒 Corte / retiro') : boton('caja', 'btn-primary', '🔓 Abrir caja'));
            botones.push(boton('gasto', 'btn-secondary', '➖ Gasto'));
        }
        if (puede('clientes') && app?.clientesManager?.visible()) botones.push(boton('clientes', 'btn-secondary', '👥 Clientes / fiado'));
        return botones;
    }

    /** Los mismos botones en Realizar Venta: el cajero no necesita el Panel de Control (P-02) */
    renderizarAccionesDeVenta() {
        const contenedor = document.getElementById('ventaCajaAcciones');
        if (!contenedor || !this.cajaManager) return;
        contenedor.innerHTML = this._botonesDeCaja(this.cajaManager.turnoAbiertoActual(), ' btn-sm').join('');
    }

    renderizarCaja(stats = this.obtenerEstadisticas()) {
        this.renderizarAccionesDeVenta();
        const contenedor = document.getElementById('dashboardCaja');
        if (!contenedor) return;
        if (!this.cajaManager) { contenedor.innerHTML = ''; return; }

        const app = window.appInstance;
        const hora = iso => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
        const dinero = n => `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`;

        const miTurno = this.cajaManager.turnoAbiertoActual();
        const otros = this.cajaManager.turnosAbiertos().filter(t => t.id !== miTurno?.id);
        const resumen = this.cajaManager.resumenDelDia();

        const estado = miTurno
            ? `🏧 <strong>Tu caja está abierta</strong> desde las ${hora(miTurno.apertura)} · fondo ${dinero(miTurno.fondo)}`
            : '🏧 <strong>Tu caja está cerrada</strong>';
        const otrosTxt = otros.length
            ? `<div class="text-muted">También abierta: ${otros.map(t => escaparHTML(t.usuario?.nombre || '?')).join(', ')}</div>` : '';
        const corteTxt = resumen.cerradosHoy
            ? `<div class="text-muted">Cortes de hoy: ${resumen.cerradosHoy} · ${resumen.diferenciaHoy === 0 ? 'cuadran' : resumen.diferenciaHoy > 0 ? `sobran $${resumen.diferenciaHoy.toFixed(2)}` : `faltan $${Math.abs(resumen.diferenciaHoy).toFixed(2)}`}</div>` : '';
        const movs = [];
        if (stats.gastosHoy) movs.push(`Gastos hoy: ${dinero(stats.gastosHoy)}`);
        if (stats.mermasHoy && veCostos()) movs.push(`Mermas hoy: ${dinero(stats.mermasHoy)} (costo)`);
        const movTxt = movs.length ? `<div class="text-muted">${movs.join(' · ')}</div>` : '';

        const botones = this._botonesDeCaja(miTurno);
        // Resumen de cierre (C-03): la utilidad solo sale para quien puede ver costos
        if (app?.usuariosManager?.puedeVerResumenDelDia?.() && app?.cierreManager) {
            botones.push('<button type="button" class="btn btn-secondary" data-dashboard-accion="cierre">📋 Resumen del día</button>');
        }

        contenedor.innerHTML = `
            <div class="glass-panel caja-panel">
                <div class="caja-estado">${estado}${otrosTxt}${corteTxt}${movTxt}</div>
                <div class="btn-row">${botones.join('')}</div>
            </div>`;
    }

    // ─── POR PEDIR (F-02) ────────────────────────────────────────────────
    renderizarAlertasStock() {
        const contenedor = document.getElementById('alertasStock');
        if (!contenedor) return;

        // Vendidos sin existencias registradas (stock negativo): primero, aparte
        const porConciliar = this.productosManager.obtenerPorConciliar()
            .sort((a, b) => parseFloat(a.stock) - parseFloat(b.stock));
        const { grupos, total } = this.obtenerPorPedir();

        if (porConciliar.length === 0 && total === 0) {
            contenedor.innerHTML = `
                <div class="empty-state empty-state-success">
                    <span class="empty-state-icon">✅</span>
                    <p>Nada por pedir — el inventario está en buen nivel</p>
                </div>`;
            return;
        }

        const unidad = p => (p.esGranel ? 'kg' : 'unidades');
        const num = (n, granel) => granel ? Number(n).toFixed(1).replace(/\.0$/, '') : String(n);

        const puedeCorregir = window.appInstance?.usuariosManager?.tienePermiso('productos_editar') ?? true;
        const htmlConciliar = porConciliar.length === 0 ? '' : `
            <div class="list-item">
                <strong>⚖️ Por conciliar (${porConciliar.length})</strong>
                <small class="text-muted">Se vendieron sin existencias registradas. ${puedeCorregir ? 'Cuenta el producto y corrige su stock.' : 'Avisa a quien lleva el inventario.'}</small>
            </div>
            ${porConciliar.map(p => `
                <div class="list-item list-item-row is-danger"${puedeCorregir ? ` data-conciliar-id="${escaparHTML(p.id)}"` : ''}>
                    <div class="list-item-main">
                        <span>⚖️</span>
                        <strong>${escaparHTML(p.nombre)}</strong>
                        <small class="text-muted">clave: ${escaparHTML(p.clave)}</small>
                    </div>
                    <strong class="text-danger">Faltaron ${escaparHTML(stockFaltante(p))} ${unidad(p)}</strong>
                </div>`).join('')}`;

        const puedePedir = window.appInstance?.usuariosManager?.tienePermiso('pedidos_gestionar') || false;
        const htmlPedir = grupos.map(g => {
            const nombre = g.proveedor ? escaparHTML(g.proveedor.nombre) : 'Sin proveedor asignado';
            let visita = '';
            if (g.proveedor) {
                visita = g.diasHastaVisita === null ? 'sin visita programada'
                    : g.diasHastaVisita === 0 ? 'visita HOY'
                    : g.diasHastaVisita === 1 ? 'visita mañana' : `visita en ${g.diasHastaVisita} días`;
            }
            const boton = (g.proveedor && puedePedir)
                ? `<button type="button" class="btn btn-success btn-xs" data-pedir-proveedor="${escaparHTML(g.proveedor.id)}">🛒 Crear pedido</button>`
                : '';
            const filas = g.items.map(it => {
                const p = it.producto;
                const nivel = it.agotado ? 'is-danger' : 'is-warning';
                const origen = it.minimoAutomatico ? 'mínimo calculado' : 'mínimo fijado';
                return `
                <div class="list-item list-item-row ${nivel}">
                    <div class="list-item-main">
                        <span>${it.agotado ? '🔴' : '🟡'}</span>
                        <strong>${escaparHTML(p.nombre)}</strong>${p.esGranel ? '<span class="badge badge-primary">⚖ Granel</span>' : ''}
                        <small class="text-muted">clave: ${escaparHTML(p.clave)} · ${origen}: ${num(it.minimo, p.esGranel)}</small>
                    </div>
                    <div class="list-item-side">
                        <strong class="${it.agotado ? 'text-danger' : 'text-warning'}">Hay ${num(it.stock, p.esGranel)} ${unidad(p)}</strong>
                        <small class="text-muted">Pedir ~${num(it.sugerido, p.esGranel)}</small>
                    </div>
                </div>`;
            }).join('');
            return `
                <div class="list-item list-item-row">
                    <div class="list-item-main">
                        <strong>🛒 ${nombre}</strong> <small class="text-muted">(${g.items.length})${visita ? ' · ' + visita : ''}</small>
                    </div>
                    ${boton}
                </div>${filas}`;
        }).join('');

        contenedor.innerHTML = htmlConciliar + htmlPedir;

        contenedor.onclick = (e) => {
            const pedir = e.target.closest('[data-pedir-proveedor]');
            if (pedir) { window.appInstance?.crearPedidoDesdePorPedir?.(pedir.dataset.pedirProveedor); return; }
            // Tocar un producto por conciliar abre su edición para corregir el stock
            const fila = e.target.closest('[data-conciliar-id]');
            if (fila) window.appInstance?.conciliarProducto?.(fila.dataset.conciliarId);
        };
    }

    // ─── PRÓXIMAS VISITAS DE PROVEEDORES ─────────────────────────────────
    // Un botón de acceso rápido POR CADA lista frecuente del proveedor.
    renderizarProximasVisitas() {
        const contenedor = document.getElementById('proximasVisitas');
        if (!contenedor) return;
        const veProveedores = window.appInstance?.usuariosManager?.tienePermiso('proveedores') ?? true;
        contenedor.closest('.card')?.classList.toggle('hidden', !veProveedores);
        if (!veProveedores) { contenedor.innerHTML = ''; return; }

        const hoy = new Date();
        hoy.setHours(0, 0, 0, 0);

        const todos = this.proveedoresManager.obtenerTodos();

        const proximos = todos
            .filter(p => p.fechaVisita && !p.visitaRealizada)
            .map(p => {
                const [y, m, d] = p.fechaVisita.split('-').map(Number);
                const fecha     = new Date(y, m - 1, d);
                fecha.setHours(0, 0, 0, 0);
                const diffMs   = fecha - hoy;
                const diffDias = Math.round(diffMs / (1000 * 60 * 60 * 24));
                return { ...p, fechaObj: fecha, diffDias };
            })
            // C-10: incluir las atrasadas (hasta 30 días) para que no desaparezcan.
            // Al ordenar ascendente, las más atrasadas quedan primero.
            .filter(p => p.diffDias >= -30)
            .sort((a, b) => a.diffDias - b.diffDias)
            .slice(0, 10);

        if (proximos.length === 0) {
            contenedor.innerHTML = `
                <div class="empty-state">
                    <span class="empty-state-icon">📭</span>
                    <p>No hay visitas próximas programadas</p>
                </div>`;
            return;
        }

        // Los ids viajan en atributos data-*, nunca dentro de código en un onclick
        contenedor.onclick = (e) => {
            const btn = e.target.closest('button[data-lista-id]');
            if (btn) window.appInstance?.crearPedidoRapidoFrecuente(btn.dataset.proveedorId, btn.dataset.listaId);
        };

        const nombresDias  = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
        const nombresMeses = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
        const puedeGestionarPedidos = window.appInstance?.usuariosManager?.tienePermiso('pedidos_gestionar') || false;

        contenedor.innerHTML = proximos.map(p => {
            const esHoy    = p.diffDias === 0;
            const esManana = p.diffDias === 1;
            const estasSem = p.diffDias > 1 && p.diffDias <= 6;

            const estaAtrasada = p.diffDias < 0;
            let labelDias, nivel = '';
            if (estaAtrasada) {
                const dias = Math.abs(p.diffDias);
                labelDias = `🔴 Atrasada ${dias} día${dias === 1 ? '' : 's'}`;
                nivel     = 'is-danger';
            } else if (esHoy) {
                labelDias = '🔵 HOY';
                nivel     = 'is-primary';
            } else if (esManana) {
                labelDias = '🟡 Mañana';
                nivel     = 'is-warning';
            } else if (estasSem) {
                labelDias = `en ${p.diffDias} días`;
            } else {
                labelDias = `${nombresDias[p.fechaObj.getDay()]} ${p.fechaObj.getDate()} ${nombresMeses[p.fechaObj.getMonth()]}`;
            }

            let infoProgramacion = '';
            if (p.tipoReparto === 'constante' && p.diasReparto?.length > 0) {
                const diasStr = [...p.diasReparto].sort((a,b)=>a-b).map(d => nombresDias[d]).join(', ');
                infoProgramacion = `<small class="text-primary">🔄 ${diasStr}</small>`;
            } else {
                infoProgramacion = `<small class="text-muted">📅 Fecha manual</small>`;
            }

            const listasFrecuentes  = p.listasFrecuentes || [];
            const botonesFrecuentes = (listasFrecuentes.length > 0 && puedeGestionarPedidos)
                ? `<div class="btn-row quick-lists-row">
                       ${listasFrecuentes.map(l => `
                           <button type="button" class="btn btn-success btn-xs"
                               data-proveedor-id="${escaparHTML(p.id)}" data-lista-id="${escaparHTML(l.id)}">
                               ⭐ ${escaparHTML(l.nombre)}
                           </button>
                       `).join('')}
                   </div>`
                : '';

            return `
                <div class="list-item list-item-row ${nivel}">
                    <div class="list-item-main">
                        <strong>${escaparHTML(p.nombre)}</strong>
                        <br>${infoProgramacion}
                        ${p.telefono ? `<br><small class="text-muted">📞 ${escaparHTML(p.telefono)}</small>` : ''}
                        ${botonesFrecuentes}
                    </div>
                    <div class="list-item-side">
                        <div class="text-bold ${esHoy ? 'text-primary' : ''}">${labelDias}</div>
                        <small class="text-muted">${p.fechaObj.getDate()} ${nombresMeses[p.fechaObj.getMonth()]}</small>
                    </div>
                </div>`;
        }).join('');
    }
}