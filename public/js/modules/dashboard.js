// dashboard.js - Panel de control con alertas de stock y próximas visitas

import { escaparHTML, costoVenta, stockFaltante, stockVisible } from './util.js';

export class DashboardManager {
    constructor(productosManager, proveedoresManager, ventasManager) {
        this.productosManager   = productosManager;
        this.proveedoresManager = proveedoresManager;
        this.ventasManager      = ventasManager;
    }

    // ─── ESTADÍSTICAS RÁPIDAS ────────────────────────────────────────────
    obtenerEstadisticas() {
        return {
            ventasHoy:          this.calcularVentasHoy(),
            gananciaNeta:       this.calcularGananciaNeta(),
            proveedoresHoy:     this.proveedoresManager.obtenerProveedoresHoy().length,
            productosBajoStock: this.productosManager.obtenerBajoStock(5).length,
            productosPorConciliar: this.productosManager.obtenerPorConciliar().length
        };
    }

    calcularVentasHoy() {
        const hoy       = new Date();
        const ventasHoy = this.ventasManager.obtenerVentasPorFecha(hoy);
        return ventasHoy.reduce((sum, v) => sum + v.total, 0);
    }

    calcularGananciaNeta() {
        const hoy       = new Date();
        const ventasHoy = this.ventasManager.obtenerVentasPorFecha(hoy);
        const ingresos  = ventasHoy.reduce((sum, v) => sum + v.total, 0);
        // Las devoluciones recuperan su costo (costoVenta trae el signo)
        const costos    = ventasHoy.reduce((sum, v) => sum + costoVenta(v), 0);
        return ingresos - costos;
    }

    // ─── RENDER PRINCIPAL ────────────────────────────────────────────────
    renderizar(contenedor) {
        const stats = this.obtenerEstadisticas();
        const meta  = window.configuracionManager?.obtenerMetaVentasDiaria() || 0;

        contenedor.innerHTML = `
            <div class="stat-card is-clickable" data-section="reportes">
                <h4>Ventas Hoy</h4>
                <div class="stat-value">$${stats.ventasHoy.toFixed(2)}</div>
            </div>
            <div class="stat-card is-success">
                <h4>Ganancia Neta Hoy</h4>
                <div class="stat-value">$${stats.gananciaNeta.toFixed(2)}</div>
            </div>
            <div class="stat-card is-clickable" data-section="proveedores">
                <h4>Proveedores Hoy</h4>
                <div class="stat-value">${stats.proveedoresHoy}</div>
            </div>
            <div class="stat-card is-clickable" data-section="productos">
                <h4>Bajo Stock</h4>
                <div class="stat-value">${stats.productosBajoStock}</div>
            </div>
        `;

        this._renderizarBarraMeta(stats.ventasHoy, meta);
        this._renderizarBotonInventario();
        this.renderizarAlertasStock();
        this.renderizarProximasVisitas();
    }

    // ─── BARRA DE PROGRESO DE META ───────────────────────────────────────
    _renderizarBarraMeta(ventasHoy, meta) {
        const contenedor = document.getElementById('dashboardMetaVentas');
        if (!contenedor) return;

        if (meta <= 0) {
            contenedor.innerHTML = `
                <span class="text-muted">
                    💡 Sin meta diaria configurada —
                    <a href="#" id="linkIrConfigMeta" class="inline-link">Definir una meta</a>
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

        contenedor.innerHTML = `
            <button id="btnDashboardDescargaInventario" class="btn btn-success">
                📥 Descargar Inventario Completo
            </button>
        `;

        document.getElementById('btnDashboardDescargaInventario')
            ?.addEventListener('click', () => {
                this.productosManager.descargarArchivoAlmacen();
            });
    }

    // ─── ALERTAS DE STOCK BAJO ───────────────────────────────────────────
    renderizarAlertasStock() {
        const contenedor = document.getElementById('alertasStock');
        if (!contenedor) return;

        // Vendidos sin existencias registradas (stock negativo): primero, aparte
        const porConciliar = this.productosManager.obtenerPorConciliar()
            .sort((a, b) => parseFloat(a.stock) - parseFloat(b.stock));
        const bajStock = this.productosManager.obtenerBajoStock(5)
            .filter(p => !(parseFloat(p.stock) < 0))
            .sort((a, b) => parseFloat(a.stock) - parseFloat(b.stock));

        if (porConciliar.length === 0 && bajStock.length === 0) {
            contenedor.innerHTML = `
                <div class="empty-state empty-state-success">
                    <span class="empty-state-icon">✅</span>
                    <p>Sin alertas — todo el inventario está en buen nivel</p>
                </div>`;
            return;
        }

        const unidad = p => (p.esGranel ? 'kg' : 'unidades');

        const htmlConciliar = porConciliar.length === 0 ? '' : `
            <div class="list-item">
                <strong>⚖️ Por conciliar (${porConciliar.length})</strong>
                <small class="text-muted">Se vendieron sin existencias registradas. Cuenta el producto y corrige su stock.</small>
            </div>
            ${porConciliar.map(p => `
                <div class="list-item list-item-row is-danger" data-conciliar-id="${escaparHTML(p.id)}">
                    <div class="list-item-main">
                        <span>⚖️</span>
                        <strong>${escaparHTML(p.nombre)}</strong>
                        <small class="text-muted">clave: ${escaparHTML(p.clave)}</small>
                    </div>
                    <strong class="text-danger">Faltaron ${escaparHTML(stockFaltante(p))} ${unidad(p)}</strong>
                </div>`).join('')}`;

        const htmlBajo = bajStock.map(p => {
            const stockText = p.esGranel
                ? `${parseFloat(p.stock).toFixed(3)} kg`
                : `${escaparHTML(p.stock)} unidades`;
            const urgente   = p.esGranel ? parseFloat(p.stock) < 0.2 : parseInt(p.stock) <= 1;
            const nivel     = urgente ? 'is-danger' : 'is-warning';
            const icono     = urgente ? '🔴' : '🟡';
            const granelTag = p.esGranel
                ? '<span class="badge badge-primary">⚖ Granel</span>'
                : '';

            return `
                <div class="list-item list-item-row ${nivel}">
                    <div class="list-item-main">
                        <span>${icono}</span>
                        <strong>${escaparHTML(p.nombre)}</strong>${granelTag}
                        <small class="text-muted">clave: ${escaparHTML(p.clave)}</small>
                    </div>
                    <strong class="${urgente ? 'text-danger' : 'text-warning'}">${stockText}</strong>
                </div>`;
        }).join('');

        contenedor.innerHTML = htmlConciliar + htmlBajo;

        // Tocar un producto por conciliar abre su edición para corregir el stock
        contenedor.onclick = (e) => {
            const fila = e.target.closest('[data-conciliar-id]');
            if (fila) window.appInstance?.conciliarProducto?.(fila.dataset.conciliarId);
        };
    }

    // ─── PRÓXIMAS VISITAS DE PROVEEDORES ─────────────────────────────────
    // Un botón de acceso rápido POR CADA lista frecuente del proveedor.
    renderizarProximasVisitas() {
        const contenedor = document.getElementById('proximasVisitas');
        if (!contenedor) return;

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
            .filter(p => p.diffDias >= 0)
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

            let labelDias, nivel = '';
            if (esHoy) {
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