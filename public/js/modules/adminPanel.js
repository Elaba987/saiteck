// adminPanel.js - Módulo de UI para el panel de administración y auditoría

import { TIPOS_OPERACION, CATEGORIAS_OPERACION, LIMITE_HISTORIAL, detallesLegibles } from './auditoria.js';
import { escaparHTML as esc } from './util.js';
import { dialogos } from './dialogos.js';

/** Filas que se dibujan a la vez; el archivo CSV siempre lleva todos los registros encontrados */
const MAX_FILAS_PANTALLA = 1000;

// Íconos por categoría, usados tanto en las tarjetas de estadísticas como en
// los chips de filtro. Debe mantenerse en sincronía con las categorías
// declaradas en CATEGORIAS_OPERACION (auditoria.js).
const CATEGORIA_ICONOS = {
    'Productos':     '📦',
    'Ventas':        '💰',
    'Clientes':      '🧑',
    'Caja':          '🏧',
    'Proveedores':   '🚚',
    'Pedidos':       '🛒',
    'Terminales':    '🖥️',
    'Usuarios':      '👤',
    'Sesión':        '🔑',
    'Configuración': '⚙️'
};

export class AdminPanelManager {
    constructor(auditoriaManager, usuariosManager) {
        this.auditoriaManager = auditoriaManager;
        this.usuariosManager  = usuariosManager;

        // Estado del panel
        this._filtros = this._filtrosPorDefecto();

        this._escuchaActiva = false;
        this._unsubAudit    = null;
        this._historial     = null;   // periodo consultado al servidor (D-07): { registros, truncado } o { error }
        this._consulta      = 0;      // la respuesta de una consulta ya reemplazada se descarta
    }

    _filtrosPorDefecto() {
        return {
            periodo: 'dia', fechaEspecifica: '', fechaInicio: '',
            fechaFin: '', categorias: [], tipos: [], usuarioId: ''
        };
    }

    // ─── CICLO DE VIDA ────────────────────────────────────────────────────

    async activar() {
        if (this._escuchaActiva) return;
        this._escuchaActiva = true;
        // El panel se vuelve a dibujar con los filtros por defecto: el estado
        // interno debe coincidir con lo que se ve (y con lo que se exporta).
        this._filtros = this._filtrosPorDefecto();
        this._historial = null;
        this._vistaActual = 'tabla';

        this._unsubAudit = this.auditoriaManager.iniciarEscucha(() => {
            this._renderizarResultados();
        });

        // La primera carga del listener basta (antes se leía otra vez con cargarRegistros)
        await this.auditoriaManager.primeraCarga;
        if (this._escuchaActiva) this.renderizarPanel();   // pudo salir del panel mientras cargaba
    }

    desactivar() {
        if (this._unsubAudit) {
            this._unsubAudit();
            this._unsubAudit = null;
        }
        this._escuchaActiva = false;
        this._historial = null;
        this._consulta++;
        // Nada de la auditoría se queda en la página al salir del panel (W-02)
        this.auditoriaManager.registros = [];
        const contenedor = document.getElementById('adminPanelContenido');
        if (contenedor) contenedor.innerHTML = '';
    }

    // ─── RENDER PRINCIPAL ─────────────────────────────────────────────────

    renderizarPanel() {
        const contenedor = document.getElementById('adminPanelContenido');
        if (!contenedor) return;

        const usuarios = this.usuariosManager.obtenerTodos();

        contenedor.innerHTML = `
            <!-- ENCABEZADO -->
            <div class="admin-panel-header">
                <div class="admin-panel-title-group">
                    <span class="admin-panel-icon">🛡️</span>
                    <div>
                        <h2 class="admin-panel-title">Panel de Administración</h2>
                        <p class="admin-panel-subtitle">Registro completo de operaciones del sistema</p>
                    </div>
                </div>
                <div class="admin-panel-acciones">
                    <button id="btnRecalcularDia" class="btn btn-secondary btn-sm"
                        title="Recalcula el resumen de un día antiguo si una venta llegó tarde (C-15)">
                        🔄 Recalcular día
                    </button>
                    <button id="btnExportarAuditoria" class="btn btn-success btn-sm admin-export-btn">
                        📊 Exportar CSV
                    </button>
                </div>
            </div>

            <!-- TARJETAS DE RESUMEN -->
            <div id="adminStatsCards" class="admin-stats-grid"></div>

            <!-- PANEL DE FILTROS -->
            <div class="admin-filtros-card">
                <div class="admin-filtros-header" id="adminFiltrosToggle">
                    <span class="admin-filtros-titulo">
                        <span>🔍</span> Filtros de búsqueda
                    </span>
                    <span class="admin-filtros-toggle-icon" id="adminFiltrosIcon">▼</span>
                </div>

                <div class="admin-filtros-body" id="adminFiltrosBody">
                    <!-- Fila 1: Periodo y Usuario -->
                    <div class="admin-filtros-row">
                        <div class="form-group">
                            <label for="adminFiltroPeriodo">📅 Periodo</label>
                            <select id="adminFiltroPeriodo">
                                <option value="dia">Hoy</option>
                                <option value="semana">Última semana</option>
                                <option value="mes">Este mes</option>
                                <option value="año">Este año</option>
                                <option value="fecha">Fecha específica</option>
                                <option value="rango">Rango de fechas</option>
                                <option value="todos">Todos los registros</option>
                            </select>
                        </div>

                        <div class="form-group">
                            <label for="adminFiltroUsuario">👤 Usuario</label>
                            <select id="adminFiltroUsuario">
                                <option value="">Todos los usuarios</option>
                                ${usuarios.map(u => `
                                    <option value="${esc(u.id)}">${esc(u.nombre)} (${esc(u.rol)})</option>
                                `).join('')}
                            </select>
                        </div>
                    </div>

                    <!-- Fechas dinámicas -->
                    <div id="adminFechaEspecificaGroup" class="form-group hidden">
                        <label for="adminFechaEspecifica">Seleccionar fecha</label>
                        <input type="date" id="adminFechaEspecifica" class="field-narrow">
                    </div>

                    <div id="adminRangoFechasGroup" class="hidden">
                        <div class="admin-filtros-row">
                            <div class="form-group">
                                <label for="adminFechaInicio">Fecha inicio</label>
                                <input type="date" id="adminFechaInicio">
                            </div>
                            <div class="form-group">
                                <label for="adminFechaFin">Fecha fin</label>
                                <input type="date" id="adminFechaFin">
                            </div>
                        </div>
                    </div>

                    <!-- Fila 2: Categorías -->
                    <div class="form-group">
                        <label id="etiquetaCategorias">
                            🏷️ Categorías
                            <span class="label-hint">(vacío = todas)</span>
                        </label>
                        <div class="admin-chips-group" id="adminCategoriasChips" role="group" aria-labelledby="etiquetaCategorias">
                            ${CATEGORIAS_OPERACION.map(cat => `
                                <button type="button" class="admin-chip" data-categoria="${cat}" data-activo="false" aria-pressed="false">
                                    ${this._iconoCategoria(cat)} ${cat}
                                </button>
                            `).join('')}
                        </div>
                    </div>

                    <!-- Fila 3: Tipos de operación -->
                    <div class="form-group">
                        <label id="etiquetaTipos">
                            ⚙️ Tipos de operación
                            <span class="label-hint">(vacío = todos)</span>
                        </label>
                        <div class="admin-chips-group" id="adminTiposChips" role="group" aria-labelledby="etiquetaTipos">
                            ${Object.entries(TIPOS_OPERACION).map(([key, val]) => `
                                <button type="button" class="admin-chip admin-chip-sm" data-tipo="${key}" data-activo="false" aria-pressed="false"
                                        title="${val.categoria}">
                                    ${val.icono} ${val.label}
                                </button>
                            `).join('')}
                        </div>
                    </div>

                    <div class="btn-row form-actions">
                        <button id="btnAplicarFiltrosAdmin" class="btn btn-primary">
                            🔍 Aplicar filtros
                        </button>
                        <button id="btnLimpiarFiltrosAdmin" class="btn btn-secondary">
                            ↩️ Limpiar
                        </button>
                    </div>
                </div>
            </div>

            <!-- RESULTADOS -->
            <div class="admin-resultados-card">
                <div class="admin-resultados-header">
                    <span id="adminResultadosCount" class="admin-resultados-count">
                        Cargando...
                    </span>
                    <div class="admin-vista-group">
                        <span class="text-muted text-sm">Vista:</span>
                        <div class="segmented">
                            <button type="button" id="btnVistaTabla" class="admin-vista-btn active" title="Tabla">☰ Tabla</button>
                            <button type="button" id="btnVistaLinea" class="admin-vista-btn"        title="Línea de tiempo">📋 Línea</button>
                        </div>
                    </div>
                </div>
                <div id="adminRegistrosContainer"></div>
            </div>
        `;

        this._bindFiltros();
        this._consultarHistorial();   // una tienda muy activa puede pasar del límite en un solo día
    }

    // ─── BINDING DE EVENTOS ───────────────────────────────────────────────

    _bindFiltros() {
        // Toggle panel filtros
        document.getElementById('adminFiltrosToggle')?.addEventListener('click', () => {
            const body = document.getElementById('adminFiltrosBody');
            const icon = document.getElementById('adminFiltrosIcon');
            body?.classList.toggle('open');
            if (icon) icon.textContent = body?.classList.contains('open') ? '▲' : '▼';
        });

        // Cambio de periodo
        // D-12: elegir un periodo solo muestra sus fechas; los filtros cambian con "Aplicar"
        document.getElementById('adminFiltroPeriodo')?.addEventListener('change', () => this._actualizarVisibilidadFechas());

        // Chips de categorías
        document.getElementById('adminCategoriasChips')?.addEventListener('click', (e) => {
            const chip = e.target.closest('.admin-chip[data-categoria]');
            if (!chip) return;
            const activo = chip.dataset.activo === 'true';
            chip.dataset.activo = (!activo).toString();
            chip.classList.toggle('active', !activo);
            chip.setAttribute('aria-pressed', String(!activo));
        });

        // Chips de tipos
        document.getElementById('adminTiposChips')?.addEventListener('click', (e) => {
            const chip = e.target.closest('.admin-chip[data-tipo]');
            if (!chip) return;
            const activo = chip.dataset.activo === 'true';
            chip.dataset.activo = (!activo).toString();
            chip.classList.toggle('active', !activo);
            chip.setAttribute('aria-pressed', String(!activo));
        });

        // Botones
        document.getElementById('btnAplicarFiltrosAdmin')?.addEventListener('click', () => {
            this._aplicarFiltros();
        });

        document.getElementById('btnLimpiarFiltrosAdmin')?.addEventListener('click', () => {
            this._limpiarFiltros();
        });

        document.getElementById('btnExportarAuditoria')?.addEventListener('click', () => {
            // W-02: el permiso se comprueba al descargar, no solo al abrir el panel
            if (!this.usuariosManager.tienePermiso('administracion')) return;
            this.auditoriaManager.exportarCSV(this._registrosFiltrados());
        });

        // C-15: recalcular el resumen de un día antiguo (venta sincronizada tarde)
        document.getElementById('btnRecalcularDia')?.addEventListener('click', () => {
            window.appInstance?.recalcularDiaTotales?.();
        });

        // Vistas
        document.getElementById('btnVistaTabla')?.addEventListener('click', () => {
            this._vistaActual = 'tabla';
            document.getElementById('btnVistaTabla')?.classList.add('active');
            document.getElementById('btnVistaLinea')?.classList.remove('active');
            this._renderizarResultados();
        });

        document.getElementById('btnVistaLinea')?.addEventListener('click', () => {
            this._vistaActual = 'linea';
            document.getElementById('btnVistaLinea')?.classList.add('active');
            document.getElementById('btnVistaTabla')?.classList.remove('active');
            this._renderizarResultados();
        });
    }

    _actualizarVisibilidadFechas() {
        const p = document.getElementById('adminFiltroPeriodo')?.value;
        document.getElementById('adminFechaEspecificaGroup')?.classList.toggle('hidden', p !== 'fecha');
        document.getElementById('adminRangoFechasGroup')?.classList.toggle('hidden', p !== 'rango');
    }

    async _aplicarFiltros() {
        const valor = id => document.getElementById(id)?.value || '';
        const periodo = valor('adminFiltroPeriodo');
        if (periodo === 'fecha' && !valor('adminFechaEspecifica')) {
            dialogos.advertencia('Elige la fecha que quieres consultar.');
            return;
        }
        if (periodo === 'rango') {
            const inicio = valor('adminFechaInicio'), fin = valor('adminFechaFin');
            if (!inicio || !fin) { dialogos.advertencia('Elige la fecha de inicio y la fecha de fin.'); return; }
            if (inicio > fin) { dialogos.advertencia('La fecha de inicio debe ser anterior a la fecha de fin.'); return; }
        }
        this._recopilarFiltros();
        await this._consultarHistorial();
    }

    /**
     * D-07: la escucha solo trae los registros más recientes. Si el periodo empieza
     * antes que el más antiguo de ellos, lo que falta se pide al servidor.
     */
    async _consultarHistorial() {
        const consulta = ++this._consulta;
        this._historial = null;
        const { inicio, fin } = this.auditoriaManager.rangoDeFiltros(this._filtros);
        const masAntiguo = this.auditoriaManager.fechaMasAntigua();
        const falta = this.auditoriaManager.estaTruncado() && (!inicio || inicio < masAntiguo);
        if (falta) {
            const contador = document.getElementById('adminResultadosCount');
            if (contador) contador.textContent = 'Consultando registros anteriores…';
            let historial;
            try {
                historial = await this.auditoriaManager.consultarHistorial({ inicio, fin });
            } catch (error) {
                console.error('[Auditoría] No se pudo consultar el historial:', error);
                historial = { registros: [], error: true };
            }
            if (consulta !== this._consulta) return;
            this._historial = historial;
        }
        this._renderizarResultados();
    }

    /** Los registros que se están mostrando: exactamente los que se exportan */
    _registrosFiltrados() {
        const recientes = this.auditoriaManager.registros;
        const extra = this._historial?.registros || [];
        const base = extra.length
            ? [...new Map([...extra, ...recientes].map(r => [r.id, r])).values()].sort((a, b) => b.fecha.localeCompare(a.fecha))
            : recientes;
        return this.auditoriaManager.filtrar(this._filtros, base);
    }

    _avisoDeLimite() {
        if (this._historial?.error) return ' — no se pudieron consultar los registros anteriores; revisa tu conexión y aplica de nuevo';
        if (this._historial?.truncado) return ` — el periodo tiene más de ${LIMITE_HISTORIAL.toLocaleString('es-MX')}: se consultan los más recientes; elige un periodo más corto`;
        return '';
    }

    _recopilarFiltros() {
        this._filtros.periodo         = document.getElementById('adminFiltroPeriodo')?.value || 'dia';
        this._filtros.fechaEspecifica = document.getElementById('adminFechaEspecifica')?.value || '';
        this._filtros.fechaInicio     = document.getElementById('adminFechaInicio')?.value || '';
        this._filtros.fechaFin        = document.getElementById('adminFechaFin')?.value || '';
        this._filtros.usuarioId       = document.getElementById('adminFiltroUsuario')?.value || '';

        // Chips categorías activas
        this._filtros.categorias = Array.from(
            document.querySelectorAll('.admin-chip[data-categoria][data-activo="true"]')
        ).map(c => c.dataset.categoria);

        // Chips tipos activos
        this._filtros.tipos = Array.from(
            document.querySelectorAll('.admin-chip[data-tipo][data-activo="true"]')
        ).map(c => c.dataset.tipo);
    }

    _limpiarFiltros() {
        this._filtros = this._filtrosPorDefecto();

        const periodoEl = document.getElementById('adminFiltroPeriodo');
        if (periodoEl) periodoEl.value = 'dia';

        for (const id of ['adminFiltroUsuario', 'adminFechaEspecifica', 'adminFechaInicio', 'adminFechaFin']) {
            const campo = document.getElementById(id);
            if (campo) campo.value = '';
        }

        document.querySelectorAll('.admin-chip').forEach(c => {
            c.dataset.activo = 'false';
            c.classList.remove('active');
            c.setAttribute('aria-pressed', 'false');
        });

        this._actualizarVisibilidadFechas();
        this._consultarHistorial();
    }

    // ─── RENDER DE RESULTADOS ─────────────────────────────────────────────

    _renderizarResultados() {
        const registros  = this._registrosFiltrados();
        const stats      = this.auditoriaManager.generarEstadisticas(registros);
        const countEl    = document.getElementById('adminResultadosCount');
        const contenedor = document.getElementById('adminRegistrosContainer');

        if (countEl) {
            const plural = registros.length !== 1 ? 's' : '';
            const visibles = registros.length > MAX_FILAS_PANTALLA
                ? ` — se muestran los ${MAX_FILAS_PANTALLA.toLocaleString('es-MX')} más recientes; el CSV los incluye todos` : '';
            countEl.textContent = `${registros.length} registro${plural} encontrado${plural}${visibles}${this._avisoDeLimite()}`;
        }

        this._renderizarStatsCards(stats);

        if (!contenedor) return;

        if (registros.length === 0) {
            contenedor.innerHTML = `
                <div class="admin-empty empty-state">
                    <span class="empty-state-icon">🔍</span>
                    <p class="text-bold">
                        Sin registros para los filtros seleccionados
                    </p>
                    <p class="text-muted">
                        Prueba cambiando el periodo o quitando algún filtro
                    </p>
                </div>`;
            return;
        }

        if (this._vistaActual === 'linea') {
            contenedor.innerHTML = this._renderizarLineaTiempo(registros.slice(0, MAX_FILAS_PANTALLA));
        } else {
            contenedor.innerHTML = this._renderizarTabla(registros.slice(0, MAX_FILAS_PANTALLA));
        }
    }

    _renderizarStatsCards(stats) {
        const contenedor = document.getElementById('adminStatsCards');
        if (!contenedor) return;

        const topCats = Object.entries(stats.porCategoria)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 4);

        contenedor.innerHTML = `
            <!-- Total -->
            <div class="admin-stat-card admin-stat-total">
                <div class="admin-stat-icon">📋</div>
                <div class="admin-stat-info">
                    <div class="admin-stat-value">${stats.total}</div>
                    <div class="admin-stat-label">Total operaciones</div>
                </div>
            </div>

            <!-- Por usuario top -->
            ${Object.entries(stats.porUsuario).slice(0, 1).map(([nombre, cnt]) => `
                <div class="admin-stat-card admin-stat-usuario">
                    <div class="admin-stat-icon">👤</div>
                    <div class="admin-stat-info">
                        <div class="admin-stat-value">${cnt}</div>
                        <div class="admin-stat-label">Ops. de ${esc(nombre)}</div>
                    </div>
                </div>
            `).join('')}

            <!-- Por categoría -->
            ${topCats.map(([cat, cnt]) => `
                <div class="admin-stat-card">
                    <div class="admin-stat-icon">${CATEGORIA_ICONOS[cat] || '⚙️'}</div>
                    <div class="admin-stat-info">
                        <div class="admin-stat-value">${cnt}</div>
                        <div class="admin-stat-label">${esc(cat)}</div>
                    </div>
                </div>
            `).join('')}

            <!-- Top operación -->
            ${stats.topOperaciones[0] ? `
                <div class="admin-stat-card admin-stat-top">
                    <div class="admin-stat-icon">${esc(stats.topOperaciones[0].icono)}</div>
                    <div class="admin-stat-info">
                        <div class="admin-stat-value">${stats.topOperaciones[0].count}×</div>
                        <div class="admin-stat-label">${esc(stats.topOperaciones[0].label)}</div>
                    </div>
                </div>
            ` : ''}
        `;
    }

    // ─── VISTA TABLA ──────────────────────────────────────────────────────

    _renderizarTabla(registros) {
        return `
            <div class="table-wrap">
                <table class="admin-tabla" tabindex="0" aria-label="Registros de auditoría">
                    <thead>
                        <tr>
                            <th class="col-fecha">Fecha y hora</th>
                            <th class="col-usuario">Usuario</th>
                            <th class="col-categoria">Categoría</th>
                            <th>Operación</th>
                            <th>Detalles</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${registros.map(r => {
                            const fecha = new Date(r.fecha);
                            const usuarioRol = r.usuario?.rol || 'sistema';
                            const iconoRol = usuarioRol === 'administrador' ? '👑'
                                           : usuarioRol === 'empleado'      ? '👤' : '⚙️';
                            const detallesHtml = this._renderizarDetalles(r.detalles);

                            return `
                                <tr class="admin-tabla-row">
                                    <td class="admin-fecha-cell">
                                        <div class="text-bold">
                                            ${fecha.toLocaleDateString('es-MX', { day:'2-digit', month:'2-digit', year:'2-digit' })}
                                        </div>
                                        <div class="text-muted text-sm">
                                            ${fecha.toLocaleTimeString('es-MX', { hour:'2-digit', minute:'2-digit', second:'2-digit' })}
                                        </div>
                                    </td>
                                    <td>
                                        <div class="admin-usuario-chip ${esc(usuarioRol)}">
                                            ${iconoRol} ${esc(r.usuario?.nombre || 'Sistema')}
                                        </div>
                                    </td>
                                    <td>
                                        <span class="admin-categoria-badge admin-cat-${esc(r.categoria?.toLowerCase().replace(/\s/g,'_') || 'otro')}">
                                            ${esc(r.categoria || '-')}
                                        </span>
                                    </td>
                                    <td>
                                        <span class="admin-op-icon">${esc(r.icono || '⚙️')}</span>
                                        <span>${esc(r.label || r.tipo)}</span>
                                    </td>
                                    <td class="admin-detalles-cell">${detallesHtml}</td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }

    // ─── VISTA LÍNEA DE TIEMPO ────────────────────────────────────────────

    _renderizarLineaTiempo(registros) {
        // Agrupar por día
        const grupos = {};
        registros.forEach(r => {
            const fecha = new Date(r.fecha);
            const diaKey = fecha.toLocaleDateString('es-MX', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
            if (!grupos[diaKey]) grupos[diaKey] = [];
            grupos[diaKey].push(r);
        });

        return `
            <div class="admin-timeline">
                ${Object.entries(grupos).map(([dia, regs]) => `
                    <div class="admin-timeline-group">
                        <div class="admin-timeline-day-header">
                            <span class="admin-timeline-day-dot"></span>
                            <span class="admin-timeline-day-label">${dia}</span>
                            <span class="admin-timeline-day-count">${regs.length} op.</span>
                        </div>

                        <div class="admin-timeline-items">
                            ${regs.map(r => {
                                const fecha = new Date(r.fecha);
                                const usuarioRol = r.usuario?.rol || 'sistema';
                                const iconoRol = usuarioRol === 'administrador' ? '👑'
                                               : usuarioRol === 'empleado'      ? '👤' : '⚙️';
                                const detallesHtml = this._renderizarDetalles(r.detalles);

                                return `
                                    <div class="admin-timeline-item">
                                        <div class="admin-timeline-item-icon">${esc(r.icono || '⚙️')}</div>
                                        <div class="admin-timeline-item-content">
                                            <div class="admin-timeline-item-header">
                                                <span class="admin-timeline-item-op">${esc(r.label || r.tipo)}</span>
                                                <span class="admin-timeline-item-hora">
                                                    ${fecha.toLocaleTimeString('es-MX', { hour:'2-digit', minute:'2-digit' })}
                                                </span>
                                            </div>
                                            <div class="admin-timeline-item-meta">
                                                <span class="admin-usuario-chip ${esc(usuarioRol)} sm">
                                                    ${iconoRol} ${esc(r.usuario?.nombre || 'Sistema')}
                                                </span>
                                                <span class="admin-categoria-badge admin-cat-${esc(r.categoria?.toLowerCase().replace(/\s/g,'_') || 'otro')} sm">
                                                    ${esc(r.categoria || '-')}
                                                </span>
                                            </div>
                                            ${detallesHtml ? `<div class="admin-timeline-item-detalles">${detallesHtml}</div>` : ''}
                                        </div>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    // ─── HELPERS INTERNOS ─────────────────────────────────────────────────

    _renderizarDetalles(detalles) {
        const pares = detallesLegibles(detalles).map(d =>
            `<span class="admin-detalle-tag"><strong>${esc(d.etiqueta)}:</strong> ${esc(d.valor)}</span>`);
        if (pares.length === 0) return '-';

        return `<div class="admin-detalles-lista">${pares.join('')}</div>`;
    }

    _iconoCategoria(cat) {
        return CATEGORIA_ICONOS[cat] || '⚙️';
    }
}