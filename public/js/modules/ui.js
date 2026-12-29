// ui.js - Módulo para manejo de la interfaz de usuario
import { leerColor, mezclar } from './tema.js';
import { escaparHTML as esc, fechaLocalDesdeISO, aFechaISOLocal, esFechaISOValida, redondearCantidad, redondearMoneda, stockVisible, stockFaltante, cifraTarjeta } from './util.js';
import { dialogos } from './dialogos.js';
import { Reloj } from './reloj.js';
//
// Todo dato capturado por usuarios se inserta con esc(): evita inyectar código
// y que unas comillas (ej. 1/2") corten un atributo y trunquen el valor.

export class UIManager {
    constructor() {
        this.currentSection = 'dashboard';
    }

    // === INDICADORES DE CARGA ===
    mostrarCargando() {
        const contenedor = document.getElementById('statsGrid');
        if (contenedor) {
            contenedor.innerHTML = `
                <div class="loading grid-full">
                    Cargando datos...
                </div>
            `;
        }
    }

    ocultarCargando() {
        // Se eliminará automáticamente al actualizar el contenido
    }

    // === NAVEGACIÓN ===
    mostrarSeccion(seccionId) {
        const usuarios = window.appInstance?.usuariosManager;
        if (usuarios?.obtenerUsuarioActual() && !usuarios.tienePermiso(seccionId)) {
            this.advertencia('No tienes permiso para acceder a esta sección');
            return;
        }

        document.querySelectorAll('.section').forEach(section => {
            section.classList.add('hidden');
        });
        const seccion = document.getElementById(seccionId);
        if (seccion) {
            seccion.classList.remove('hidden');
            this.currentSection = seccionId;
        }
        this.actualizarMenuActivo(seccionId);

        // El canvas no cambia solo con el tema: se redibuja al volver a Reportes
        if (seccionId === 'reportes' && this._graficoActual) {
            const { reporte, tipo } = this._graficoActual;
            this.dibujarGraficoComparativo(reporte, tipo);
        }

        if (seccionId === 'ventas') {
            setTimeout(() => {
                const claveInput = document.getElementById('buscarVenta');
                if (claveInput) claveInput.focus();
            }, 100);
        }

        if (seccionId === 'configuracion' && window.configuracionManager) {
            window.configuracionManager.actualizarEmailUsuario();
            window.configuracionManager.cargarColoresDesdeFirestore();

            if (window.appInstance && window.appInstance.actualizarInfoUsuarioEnConfiguracion) {
                window.appInstance.actualizarInfoUsuarioEnConfiguracion();
            }
        }
    }

    /** El gráfico guarda las cifras del reporte: no debe pasar a otro perfil */
    olvidarGrafico() { this._graficoActual = null; }

    actualizarMenuActivo(seccionId) {
        document.querySelectorAll('.menu-item').forEach(item => {
            item.classList.remove('active');
            if (item.dataset.section === seccionId) {
                item.classList.add('active');
            }
        });
    }

    // === MENSAJES Y ALERTAS ===
    mostrarMensaje(contenedorId, mensaje, tipo = 'success') {
        const contenedor = document.getElementById(contenedorId);
        if (!contenedor) return;
        const clase = tipo === 'success' ? 'alert-success' : 'alert-danger';
        contenedor.innerHTML = `<div class="alert ${clase}">${esc(mensaje)}</div>`;
        setTimeout(() => {
            contenedor.innerHTML = '';
        }, 3000);
    }

    // ── Avisos y diálogos del sistema (ya no se usa window.alert/confirm/prompt) ──
    // Ver dialogos.js. Los avisos NO bloquean; los diálogos devuelven una Promise.

    /** Aviso temporal. El tipo se deduce del emoji inicial ("❌ …", "✅ …") o de `opciones.tipo` */
    alerta(mensaje, opciones = {}) { return dialogos.notificar(mensaje, opciones); }
    exito(mensaje, opciones = {})       { return dialogos.exito(mensaje, opciones); }
    error(mensaje, opciones = {})       { return dialogos.error(mensaje, opciones); }
    advertencia(mensaje, opciones = {}) { return dialogos.advertencia(mensaje, opciones); }
    info(mensaje, opciones = {})        { return dialogos.info(mensaje, opciones); }

    /** Pregunta de aceptar/cancelar. Devuelve Promise<boolean>: usar con `await` */
    confirmar(mensaje, opciones = {}) { return dialogos.confirmar(mensaje, opciones); }

    /** Pregunta con campo de texto. Devuelve Promise<string|null>: usar con `await` */
    prompt(mensaje, valorDefault = '', opciones = {}) { return dialogos.preguntar(mensaje, valorDefault, opciones); }

    /** Mensaje que obliga a pulsar "Entendido". Devuelve Promise<void> */
    alertaModal(mensaje, opciones = {}) { return dialogos.alerta(mensaje, opciones); }

    /** Diálogo personalizado (detalles, botones propios…). Ver DialogosManager.mostrar */
    dialogo(config) { return dialogos.mostrar(config); }

    cerrarAvisos() { dialogos.cerrarAvisos(); }

    // === RENDERIZADO DE MENÚ ===
    renderizarMenu(contenedor) {
        const menuItems = [
            { id: 'dashboard',      icono: '📊', texto: 'Dashboard' },
            { id: 'productos',      icono: '📦', texto: 'Productos' },
            { id: 'ventas',         icono: '💰', texto: 'Realizar Venta' },
            { id: 'proveedores',    icono: '🚚', texto: 'Proveedores y Pedidos' },
            { id: 'reportes',       icono: '📈', texto: 'Reportes' },
            { id: 'administracion', icono: '🛡️', texto: 'Administración' },
            { id: 'saikiteck',        icono: '🏢', texto: 'Panel SaikiTeck' },
            { id: 'configuracion',  icono: '⚙️', texto: 'Configuración' }
        ];
        // C-21: cada opción es operable con teclado (Tab para enfocar, Enter/Espacio
        // para activar) y se anuncia como botón de navegación a los lectores de pantalla.
        const html = menuItems.map(item => `
            <div class="menu-item ${item.id === 'dashboard' ? 'active' : ''}" data-section="${item.id}"
                 role="button" tabindex="0" aria-label="${item.texto}">
                ${item.icono} ${item.texto}
            </div>
        `).join('');
        contenedor.innerHTML = html;
    }

    /**
     * Aviso de un reporte que incluye días antiguos (T-01): de esos días solo
     * hay totales. Devuelve '' si el reporte no llega a días antiguos.
     */
    _avisoHistorico(reporte) {
        const h = reporte?.historico;
        if (!h) return '';
        const dia = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
        if (h.error) {
            return `<div class="alert alert-warning">⚠️ No se pudieron leer los totales de días anteriores al ${esc(dia(h.hasta))}. Las cifras de abajo cubren solo los últimos días.${h.codigo ? ` (Código ${esc(h.codigo)})` : ''}</div>`;
        }
        const faltan = h.faltan
            ? `<br>⚠️ Aún faltan los totales del ${esc(dia(h.faltan.desde))} al ${esc(dia(h.faltan.hasta))}: se completan solos al abrir la app con internet.`
            : '';
        return `<div class="info-panel">📦 Incluye ${h.dias} día(s) anteriores (hasta el ${esc(dia(h.hasta))}) con solo sus totales: de esos días no hay detalle por ticket ni por producto.${faltan}</div>`;
    }

    /** El reporte contra otro periodo ('' si no hay qué comparar) */
    _panelComparacion(c) {
        if (!c) return '';
        const cifra = (n, formato) => formato === 'numero' ? String(redondearCantidad(n)).replace('-', '−')
            : `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`;
        const dia = (d, opciones) => fechaLocalDesdeISO(d).toLocaleDateString('es-MX', opciones);
        const periodo = ({ fechaInicio: a, fechaFin: b }) => {
            const completa = { day: 'numeric', month: 'short', year: 'numeric' };
            if (a === b) return dia(a, completa);
            return `${dia(a, a.slice(0, 4) === b.slice(0, 4) ? { day: 'numeric', month: 'short' } : completa)} al ${dia(b, completa)}`;
        };
        const elOtro = `${c.otro.fechaInicio === c.otro.fechaFin ? 'el' : 'del'} ${periodo(c.otro)}`;
        const clave = c.filas[c.filas.length - 1];
        const dif = redondearMoneda(clave.actual - clave.otro);
        // Gastar más con proveedores no es bueno ni malo: ahí no lleva color
        const color = n => c.tipoDato === 'compras' ? '' : n >= 0 ? 'text-success' : 'text-danger';

        let texto;
        if (!c.hayDatos) texto = `Sin registros ${elOtro}: no hay con qué comparar.`;
        else if (dif === 0) texto = `Igual que ${elOtro}.`;
        else {
            // Sobre un resultado de cero o negativo, el porcentaje no dice nada
            const pct = clave.otro > 0 ? ` (${dif < 0 ? '−' : '+'}${Math.abs(dif / clave.otro * 100).toFixed(1)}%)` : '';
            texto = `<strong class="${color(dif)}">${dif > 0 ? '▲' : '▼'} ${cifra(Math.abs(dif), clave.formato)} ${dif > 0 ? 'más' : 'menos'}${pct}</strong> que ${elOtro}.`;
        }
        const avisos = [
            c.incompleta ? '⚠️ Faltan totales de días antiguos: la comparación estará completa al abrir la app con internet.' : '',
            c.sinCompras ? '⚠️ Las compras a proveedores solo se conservan 400 días: las de ese periodo pueden faltar.' : '',
            c.actual.fechaFin === aFechaISOLocal(Reloj.ahora()) && c.actual.fechaFin !== c.otro.fechaFin ? 'El día de hoy todavía no termina.' : ''
        ].filter(Boolean);
        return `
            <div class="glass-panel" id="panelComparacion">
                <h4 class="block-title">⚖️ ${clave.concepto}: <span class="${color(clave.actual)}">${cifra(clave.actual, clave.formato)}</span></h4>
                <p>${texto}</p>
                <div class="table-wrap"><table class="table-summary">
                    <thead><tr><th>Concepto</th><th class="text-right">${periodo(c.actual)}</th><th class="text-right">${periodo(c.otro)}</th><th class="text-right">Diferencia</th></tr></thead>
                    <tbody>
                        ${c.filas.map(f => `
                            <tr${f === clave ? ' class="table-total-row text-bold"' : ''}><td>${f.concepto}</td>${[f.actual, f.otro, redondearMoneda(f.actual - f.otro)].map(n =>
                                `<td class="text-right">${cifra(n, f.formato)}</td>`).join('')}</tr>`).join('')}
                    </tbody>
                </table></div>
                ${avisos.length ? `<p class="note-panel-text">${avisos.join('<br>')}</p>` : ''}
                ${clave.concepto === 'Ganancia neta' ? '<p class="note-panel-text">Resta solo los gastos y mermas que registraste. La mercancía ya está en el costo de lo vendido: no la registres también como gasto.</p>' : ''}
            </div>`;
    }

    /** Productos con existencias que no se vendieron en el periodo ('' si no aplica) */
    _panelSinMovimiento(datos) {
        if (!datos) return '';
        const LIMITE = 100;
        const veCostos = window.appInstance?.usuariosManager?.puedeVerCostos() ?? true;
        const dia = d => fechaLocalDesdeISO(d).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
        const { items } = datos;
        const etiqueta = veCostos ? 'Dinero detenido (costo)' : 'Valor a precio de venta';
        return `
            <details class="glass-panel" id="panelSinMovimiento">
                <summary><strong>🐌 Productos sin movimiento: ${items.length}</strong></summary>
                <p class="note-panel-text">
                    Tienen existencias y no se vendieron del ${dia(datos.desde)} al ${dia(datos.hasta)}.
                    ${datos.recortado ? 'De días anteriores no hay detalle por producto.' : ''}
                    ${items.length ? `${etiqueta}: <strong>$${datos.total.toFixed(2)}</strong>.` : ''}
                    ${items.length > LIMITE ? `Se muestran los ${LIMITE} de mayor valor.` : ''}
                </p>
                ${items.length ? `
                <div class="table-wrap"><table>
                    <thead><tr><th>Producto</th><th>Existencias hoy</th><th>${etiqueta}</th></tr></thead>
                    <tbody>
                        ${items.slice(0, LIMITE).map(p => `
                            <tr>
                                <td>${esc(p.nombre)} <small class="text-muted">clave: ${esc(p.clave)}</small>${p.agregado ? ` <span class="badge">Agregado el ${dia(p.agregado)}</span>` : ''}</td>
                                <td>${p.stock} ${p.esGranel ? 'kg' : 'unidades'}</td>
                                <td>$${p.valor.toFixed(2)}</td>
                            </tr>`).join('')}
                    </tbody>
                </table></div>` : '<p class="empty-state">✅ Todo lo que tienes en existencia se vendió al menos una vez</p>'}
            </details>`;
    }

    // === RENDERIZADO DE PRODUCTOS ===
    /**
     * @param {Set<string>|null} idsPorPedir  productos bajo su mínimo (de la lista «Por pedir»)
     * @param {number} [limite]  cuántos renglones se dibujan; el resto se pide con «Mostrar más»
     */
    renderizarTablaProductos(productos, tbody, idsPorPedir = null, limite = Infinity) {
        if (!tbody) return;
        const total = productos.length;
        productos = productos.slice(0, limite);

        const tienePermisoEditar   = window.appInstance?.usuariosManager.tienePermiso('productos_editar')   || false;
        const tienePermisoEliminar = window.appInstance?.usuariosManager.tienePermiso('productos_eliminar') || false;
        const veCostos             = window.appInstance?.usuariosManager.puedeVerCostos() || false;
        document.getElementById('thPrecioCompra')?.classList.toggle('hidden', !veCostos);

        tbody.innerHTML = productos.map((producto) => {
            // Stock negativo = se vendió sin existencias registradas: se muestra 0
            // y la diferencia queda marcada "por conciliar" hasta corregir el stock
            const visible     = stockVisible(producto);
            const faltante    = stockFaltante(producto);
            const stockTexto  = producto.esGranel
                ? `${visible.toFixed(3)} kg`
                : esc(visible);
            const porConciliar = faltante > 0
                ? ` <span class="badge badge-warning" title="Se vendieron ${producto.esGranel ? faltante.toFixed(3) + ' kg' : faltante} sin existencias registradas. Edita el producto para corregir el stock.">⚖️ Por conciliar: ${producto.esGranel ? faltante.toFixed(3) + ' kg' : faltante}</span>`
                : '';
            const precioTexto = producto.esGranel
                ? `$${producto.precioVenta.toFixed(2)}/kg`
                : `$${producto.precioVenta.toFixed(2)}`;
            const granelBadge = producto.esGranel
                ? '<span class="badge badge-primary">⚖ Granel</span>'
                : '';
            // Bajo su mínimo: el fijado en el producto o el calculado con las ventas (F-02)
            const stockBajo = idsPorPedir
                ? idsPorPedir.has(producto.id)
                : (producto.stockMinimo != null && visible < Number(producto.stockMinimo));

            return `
                <tr>
                    <td>${esc(producto.clave)}</td>
                    <td>${esc(producto.nombre)}${granelBadge}${producto.datosDanados ? ` <span class="badge badge-warning" title="Falta o no es válido: ${esc(producto.datosDanados.join(', '))}. Edita el producto para corregirlo.">⚠️ Revisar datos</span>` : ''}</td>
                    ${veCostos ? `<td>$${producto.precioCompra.toFixed(2)}</td>` : ''}
                    <td>${precioTexto}</td>
                    <td class="solo-inventario${stockBajo ? ' low-stock' : ''}"${stockBajo ? ' title="Por debajo de su mínimo: toca pedirlo"' : ''}>${stockTexto}${porConciliar}</td>
                    <td>
                        <div class="table-actions">
                            ${tienePermisoEditar   ? `<button class="btn btn-primary btn-sm" data-accion="editar"   data-id="${esc(producto.id)}">✏️ Editar</button>`   : ''}
                            ${tienePermisoEditar   ? `<button class="btn btn-secondary btn-sm" data-accion="baja" data-id="${esc(producto.id)}" title="Dañado, caducado o consumo propio">📉 Baja</button>`   : ''}
                            ${tienePermisoEliminar ? `<button class="btn btn-danger btn-sm"  data-accion="eliminar" data-id="${esc(producto.id)}">🗑️ Eliminar</button>` : ''}
                            ${!tienePermisoEditar && !tienePermisoEliminar ? '<span class="text-muted text-sm">Solo consulta</span>' : ''}
                        </div>
                    </td>
                </tr>
            `;
        }).join('');
        if (total > productos.length) {
            tbody.insertAdjacentHTML('beforeend', `
                <tr class="fila-ver-mas"><td colspan="${veCostos ? 6 : 5}">
                    <button type="button" class="btn btn-secondary" data-accion="ver-mas-productos">
                        Mostrar más (${total - productos.length} restantes)
                    </button>
                </td></tr>`);
        }
    }

    // === RENDERIZADO DE SELECT DE PRODUCTOS ===
    actualizarSelectProductos(productos, select) {
        if (!select) return;
        const opciones = productos.map((producto, index) => {
            const stockTexto = producto.esGranel
                ? `${stockVisible(producto).toFixed(2)} kg`
                : `Stock: ${esc(stockVisible(producto))}`;
            const granelTag = producto.esGranel ? ' ⚖' : '';
            return `<option value="${index}">${esc(producto.nombre)}${granelTag} - ${stockTexto}</option>`;
        }).join('');
        select.innerHTML = '<option value="">-- Seleccione --</option>' + opciones;
    }

    // === RENDERIZADO DE INFORMACIÓN DEL PRODUCTO EN VENTA ===
    mostrarInfoProducto(producto, stockEnCarrito, contenedor) {
        if (!contenedor) return;

        if (producto.esGranel) {
            const kgEnCarrito     = stockEnCarrito / 1000;
            const kgDisponible    = Math.max(0, stockVisible(producto) - kgEnCarrito);
            const stockBajo       = kgDisponible < 0.5;

            contenedor.innerHTML = `
                <div class="info-panel is-primary">
                    <strong>⚖ ${esc(producto.nombre)}</strong>
                    <span class="badge badge-solid">GRANEL</span><br>
                    Precio: <strong>$${producto.precioVenta.toFixed(2)}/kg</strong><br>
                    Stock disponible: <span class="${stockBajo ? 'low-stock' : ''}">${kgDisponible.toFixed(3)} kg</span>
                    ${kgEnCarrito > 0 ? `<br><small>(${(kgEnCarrito * 1000).toFixed(0)}g ya en carrito)</small>` : ''}
                </div>
            `;
        } else {
            const stockDisponible = Math.max(0, stockVisible(producto) - stockEnCarrito);
            contenedor.innerHTML = `
                <div class="info-panel">
                    <strong>${esc(producto.nombre)}</strong><br>
                    Precio: $${producto.precioVenta.toFixed(2)}<br>
                    Stock disponible: <span class="${stockDisponible < 5 ? 'low-stock' : ''}">${stockDisponible}</span>
                    ${stockEnCarrito > 0 ? `<br><small>(${stockEnCarrito} ya en carrito)</small>` : ''}
                </div>
            `;
        }
    }

    // === RENDERIZADO DE LISTA DE VENTA ACTUAL ===
    renderizarListaVenta(items, contenedor) {
        if (!contenedor) return;
        if (items.length === 0) {
            contenedor.innerHTML = '';
            return;
        }

        const html = '<h4>Productos en la venta:</h4>' + items.map((item, index) => {
            if (item.esGranel) {
                return `
                    <div class="venta-item">
                        <div class="venta-item-main">
                            <strong>${esc(item.producto.nombre)}</strong>
                            <span class="badge badge-solid">⚖ Granel</span>
                            <div class="venta-item-detalle">
                                <strong class="text-primary">${esc(item.gramos)}g</strong>
                                &nbsp;×&nbsp; $${item.producto.precioVenta.toFixed(2)}/kg
                            </div>
                        </div>
                        <div class="venta-item-side">
                            <strong class="venta-item-total">$${item.subtotal.toFixed(2)}</strong>
                            <button class="btn btn-secondary btn-sm" title="Cambiar gramos o precio"
                                data-carrito="editar" data-indice="${index}">✏️ Editar</button>
                            <button class="btn btn-danger btn-sm"
                                data-carrito="quitar" data-indice="${index}">🗑️ Quitar</button>
                        </div>
                    </div>
                `;
            }

            return `
                <div class="venta-item">
                    <div class="venta-item-main">
                        <strong>${esc(item.producto.nombre)}</strong>
                        <div class="qty-control">
                            <button type="button" class="btn-cantidad" data-carrito="menos" data-indice="${index}" title="Disminuir cantidad" aria-label="Disminuir cantidad">−</button>
                            <strong class="qty-value">${item.cantidad}</strong>
                            <button type="button" class="btn-cantidad" data-carrito="mas" data-indice="${index}" title="Aumentar cantidad" aria-label="Aumentar cantidad">+</button>
                            <span>× $${item.producto.precioVenta.toFixed(2)}</span>
                        </div>
                    </div>
                    <div class="venta-item-side">
                        <strong class="venta-item-total">$${item.subtotal.toFixed(2)}</strong>
                        <button class="btn btn-danger btn-sm"
                            data-carrito="quitar" data-indice="${index}">🗑️ Quitar</button>
                    </div>
                </div>
            `;
        }).join('');

        contenedor.innerHTML = html;
    }

    // === ACTUALIZAR TOTAL DE VENTA ===
    actualizarTotalVenta(total, elemento) {
        if (elemento) {
            elemento.textContent = total.toFixed(2);
        }
    }

    // === RENDERIZADO DE PROVEEDORES ===
    // Un botón de acceso rápido POR CADA lista frecuente (0 a muchas),
    // visible solo si el proveedor tiene fechaVisita asignada.
    renderizarTablaProveedores(proveedores, tbody, proveedoresManager) {
        if (!tbody) return;

        const tienePermisoEditar   = window.appInstance?.usuariosManager.tienePermiso('proveedores_editar')   || false;
        const tienePermisoEliminar = window.appInstance?.usuariosManager.tienePermiso('proveedores_eliminar') || false;
        const puedeGestionarPedidos = window.appInstance?.usuariosManager.tienePermiso('pedidos_gestionar')   || false;

        tbody.innerHTML = proveedores.map((proveedor) => {
            const esHoy = proveedoresManager.esVisitaHoy(proveedor.fechaVisita);
            // Un registro antiguo sin fecha no debe impedir mostrar la tabla
            const textoFecha = esFechaISOValida(proveedor.fechaVisita)
                ? fechaLocalDesdeISO(proveedor.fechaVisita).toLocaleDateString('es-ES')
                : '-';
            const claseFecha = esHoy ? 'text-primary text-bold' : '';
            let infoReparto = '';
            if (proveedor.tipoReparto === 'constante' && proveedor.diasReparto && proveedor.diasReparto.length > 0) {
                const nombresDias = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
                const diasTexto = [...proveedor.diasReparto].sort((a,b)=>a-b).map(d=>nombresDias[d]).join(', ');
                const frecuencia = proveedor.frecuenciaReparto || 1;
                let textoFrecuencia = 'Semanal';
                if (frecuencia === 2) textoFrecuencia = 'Quincenal';
                else if (frecuencia === 3) textoFrecuencia = 'Cada 3 semanas';
                infoReparto = `<div class="info-tag is-primary">
                    🔄 <strong>${textoFrecuencia}:</strong> ${diasTexto}
                </div>`;
            } else {
                infoReparto = `<div class="info-tag">
                    📅 <strong>Fecha fija</strong>
                </div>`;
            }
            const cantidadCatalogo = (proveedor.productosAsociados || []).length;
            const catalogoBadge = cantidadCatalogo > 0
                ? `<div class="info-tag is-secondary">
                       📋 ${cantidadCatalogo} producto(s) en catálogo
                   </div>`
                : '';

            const listasFrecuentes = proveedor.listasFrecuentes || [];
            const listasFrecuentesBloque = (listasFrecuentes.length > 0 && proveedor.fechaVisita && puedeGestionarPedidos)
                ? `<div class="quick-lists">
                       ${listasFrecuentes.map(l => `
                           <button class="btn btn-success btn-xs"
                               data-accion="pedido-frecuente-rapido" data-id="${esc(proveedor.id)}" data-lista-id="${esc(l.id)}">
                               ⭐ ${esc(l.nombre)}
                           </button>
                       `).join('')}
                   </div>`
                : '';

            return `
                <tr class="${proveedor.visitaRealizada ? 'is-dimmed' : ''}">
                    <td>
                        <strong>${esc(proveedor.nombre)}</strong>
                        ${infoReparto}
                        ${catalogoBadge}
                        ${listasFrecuentesBloque}
                    </td>
                    <td>${esc(proveedor.telefono || '-')}</td>
                    <td>${esc(proveedor.email || '-')}</td>
                    <td class="${claseFecha}">
                        ${esHoy ? '<strong>🔵 Hoy</strong>' : textoFecha}
                    </td>
                    <td>
                        <div class="table-actions table-actions-grid">
                            ${proveedor.visitaRealizada ? '<span class="badge badge-success">✓ Visitado</span>'
                                : tienePermisoEditar ? `<button class="btn btn-success btn-sm" data-accion="marcar-visita" data-id="${esc(proveedor.id)}">✓ Marcar</button>` : ''
                            }
                            ${tienePermisoEditar   ? `<button class="btn btn-primary btn-sm"  data-accion="editar-proveedor"   data-id="${esc(proveedor.id)}">✏️ Editar</button>`   : ''}
                            <button class="btn btn-secondary btn-sm" data-accion="ver-detalle-proveedor" data-id="${esc(proveedor.id)}">📋 Ver Detalle</button>
                            ${tienePermisoEliminar ? `<button class="btn btn-danger btn-sm"   data-accion="eliminar-proveedor" data-id="${esc(proveedor.id)}">🗑️ Eliminar</button>` : ''}
                        </div>
                    </td>
                </tr>
            `;
        }).join('');
    }

    // === RENDERIZADO DE REPORTES DE VENTAS ===
    renderizarReporte(reporte, contenedor, ventas, reportesManager) {
        if (!contenedor) return;

        const um = window.appInstance?.usuariosManager;
        const puedeVerVentas  = um ? um.tienePermiso('reportes_ventas')  : true;
        const puedeGenerarRep = um ? um.tienePermiso('reportes_generar') : true;
        const puedeDevolverPerm = um ? um.tienePermiso('ventas_devolver') : true;
        const veCostos        = um ? um.puedeVerCostos() : true;

        const porcentajeGanancia = reporte.totalVentas > 0
            ? ((reporte.ganancia / reporte.totalVentas) * 100).toFixed(2) : 0;

        const htmlAviso = this._avisoHistorico(reporte);
        const htmlStats = htmlAviso + `
            <div class="stats-grid">
                <div class="stat-card is-clickable" id="statTotalVentas" role="button" tabindex="0" title="Ver tickets de ventas">
                    <h4>Total Ventas</h4>
                    ${cifraTarjeta(reporte.cantidadVentas)}
                </div>
                <div class="stat-card">
                    <h4>Ingresos Totales</h4>
                    ${cifraTarjeta(`$${reporte.totalVentas.toFixed(2)}`)}
                </div>
                ${veCostos ? `
                <div class="stat-card">
                    <h4>Costos Proveedores</h4>
                    ${cifraTarjeta(`$${reporte.totalCostos.toFixed(2)}`)}
                </div>
                <div class="stat-card is-success">
                    <h4>Utilidad bruta</h4>
                    ${cifraTarjeta(`$${reporte.ganancia.toFixed(2)}`)}
                    <small>${porcentajeGanancia}% de margen</small>
                </div>` : ''}
                ${reporte.cantidadDevoluciones > 0 ? `
                <div class="stat-card">
                    <h4>Devoluciones</h4>
                    ${cifraTarjeta(reporte.cantidadDevoluciones)}
                    <small>−$${Math.abs(reporte.totalDevoluciones || 0).toFixed(2)} ya restado de los ingresos</small>
                </div>` : ''}
                ${reporte.totalFiado ? `
                <div class="stat-card is-warning">
                    <h4>Vendido a fiado</h4>
                    ${cifraTarjeta(`$${reporte.totalFiado.toFixed(2)}`)}
                    <small>Parte de los ingresos que aún no se cobra</small>
                </div>` : ''}
            </div>
        `;

        // El gráfico compara ingresos contra costos: sin permiso de costos no hay qué graficar
        const htmlGrafico = puedeGenerarRep && veCostos && reporte.ventas.length > 0 ? `
            <div class="glass-panel">
                <div class="btn-row btn-row-center chart-toolbar">
                    <button id="btnGraficoBarras" class="btn btn-primary">📊 Gráfico de Barras</button>
                    <button id="btnGraficoPastel" class="btn btn-secondary">🥧 Gráfico de Pastel</button>
                </div>
                <div id="contenedorGrafico" class="chart-box">
                    <canvas id="graficoComparativo"></canvas>
                </div>
            </div>
        ` : !puedeGenerarRep ? `
            <div class="alert alert-danger">
                🔒 No tienes permiso para generar reportes estadísticos.
            </div>
        ` : '';

        const htmlRanking = puedeGenerarRep && reporte.ventas.length > 0 ? `
            <div class="btn-row panel-spaced">
                <button id="btnMostrarRankingProductos" class="btn btn-primary">📋 Ver Ranking de Productos</button>
            </div>
            <div id="seccionRankingProductos" class="glass-panel hidden">
                <h4>Ranking de Productos Vendidos</h4>
                <div class="form-group field-narrow">
                    <label for="ordenRankingProductos">Ordenar por:</label>
                    <select id="ordenRankingProductos">
                        <option value="mayor">Mayor cantidad vendida</option>
                        <option value="menor">Menor cantidad vendida</option>
                    </select>
                </div>
                <div id="tablaRankingProductos"></div>
            </div>
        ` : '';

        const limiteTickets = this.limiteTickets || 50;
        const ticketsVisibles = reporte.ventas.slice(0, limiteTickets);
        const htmlTickets = puedeVerVentas ? `
            <div id="seccionTickets">
                <h4>${esc(reporte.titulo)}</h4>
                ${reporte.ventas.length > 0 ? `
                    <div class="table-wrap"><table>
                        <thead>
                            <tr>
                                <th>Ticket</th>
                                <th>Fecha</th>
                                <th>Usuario</th>
                                <th>Productos</th>
                                <th>Total</th>
                                <th>Acciones</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${ticketsVisibles.map((venta) => {
                                // Mismo número que se entregó en el ticket de la venta
                                const ventasManager = reportesManager.ventasManager;
                                const numeroTicket = ventasManager.obtenerNumeroTicket(venta);
                                const esDev = venta.tipo === 'devolucion';
                                const usuarioNombre = venta.usuario?.nombre || 'Sistema';
                                const usuarioRol    = venta.usuario?.rol    || 'sistema';
                                const iconoRol = usuarioRol === 'administrador' ? '👑' : '👤';
                                const puedeDevolver = !esDev && puedeDevolverPerm && ventasManager.puedeDevolverse(venta);
                                const etiquetaDev = esDev
                                    ? ` <span class="badge badge-warning" title="Devolución del ticket #${esc(venta.ticketOriginal ?? '')}">↩ Devolución de #${esc(venta.ticketOriginal ?? '?')}</span>`
                                    : (ventasManager.obtenerDevolucionesDe(venta.id).length > 0
                                        ? ' <span class="badge badge-warning">↩ Con devolución</span>' : '');
                                const etiquetaPendiente = ventasManager.estadoSync?.idsPendientes?.includes(venta.id)
                                    ? ' <span class="badge" title="Aún no se sincroniza con el servidor">⏳ Pendiente</span>' : '';
                                return `
                                    <tr${esDev ? ' class="is-devolucion"' : ''}>
                                        <td>#${esc(numeroTicket)}${etiquetaDev}${etiquetaPendiente}${venta.incidencias?.length ? ` <span class="text-danger" title="${esc(venta.incidencias.join(' | '))}">⚠️</span>` : ''}</td>
                                        <td>${new Date(venta.fecha).toLocaleString()}</td>
                                        <td>
                                            <div class="ticket-usuario">
                                                ${iconoRol} ${esc(usuarioNombre)}
                                            </div>
                                        </td>
                                        <td>${venta.items.length} producto(s)</td>
                                        <td${esDev ? ' class="text-danger"' : ''}>${venta.total < 0 ? '−' : ''}$${Math.abs(venta.total).toFixed(2)}</td>
                                        <td>
                                            <div class="table-actions">
                                                <button class="btn btn-secondary btn-sm"
                                                    data-accion="descargar-ticket"
                                                    data-id="${esc(venta.id)}">
                                                    📥 Descargar Ticket
                                                </button>
                                                ${puedeDevolver ? `
                                                <button class="btn btn-warning btn-sm"
                                                    data-accion="devolver-venta"
                                                    data-id="${esc(venta.id)}">
                                                    ↩ Devolver
                                                </button>` : ''}
                                            </div>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table></div>
                    ${reporte.ventas.length > ticketsVisibles.length ? `
                        <button type="button" class="btn btn-secondary" data-accion="ver-mas-tickets">
                            Mostrar más tickets (${reporte.ventas.length - ticketsVisibles.length} restantes)
                        </button>` : ''}
                ` : '<p class="empty-state">No hay ventas para mostrar</p>'}
            </div>
        ` : `
            <div class="alert alert-danger">
                🔒 No tienes permiso para ver el historial de ventas y tickets.
            </div>
        `;

        const htmlSinMovimiento = puedeGenerarRep ? this._panelSinMovimiento(reportesManager.productosSinMovimiento(reporte)) : '';

        contenedor.innerHTML = htmlStats + this._panelComparacion(reporte.comparacion) + htmlGrafico + htmlSinMovimiento + htmlRanking + htmlTickets;

        if (puedeGenerarRep && veCostos && reporte.ventas.length > 0) {
            this.dibujarGraficoComparativo(reporte, 'barras');
        }
    }

    // === RENDERIZAR RANKING DE PRODUCTOS ===
    renderizarRankingProductos(productos, contenedor) {
        if (!contenedor) return;
        if (productos.length === 0) {
            contenedor.innerHTML = '<p class="empty-state">No hay datos de productos vendidos</p>';
            return;
        }
        const veCostos = window.appInstance?.usuariosManager?.puedeVerCostos() ?? true;
        const html = `
            <div class="table-wrap"><table>
                <thead>
                    <tr>
                        <th>Posición</th>
                        <th>Producto</th>
                        <th>Cantidad Vendida</th>
                        <th>Total Ventas</th>
                        ${veCostos ? '<th>Total Costos</th><th>Ganancia</th>' : ''}
                    </tr>
                </thead>
                <tbody>
                    ${productos.map((producto, index) => `
                        <tr>
                            <td><strong>${index + 1}°</strong></td>
                            <td>${esc(producto.nombre)}</td>
                            <td><strong>${redondearCantidad(producto.cantidadVendida)}</strong> ${esc(producto.unidad || 'unidades')}</td>
                            <td>$${producto.totalVentas.toFixed(2)}</td>
                            ${veCostos ? `<td>$${producto.totalCostos.toFixed(2)}</td>
                            <td class="text-bold ${producto.ganancia >= 0 ? 'text-success' : 'text-danger'}">
                                $${producto.ganancia.toFixed(2)}
                            </td>` : ''}
                        </tr>
                    `).join('')}
                </tbody>
            </table></div>
        `;
        contenedor.innerHTML = html;
    }

    // === DIBUJAR GRÁFICO COMPARATIVO ===
    dibujarGraficoComparativo(reporte, tipo = 'barras') {
        this._graficoActual = { reporte, tipo };
        const canvas = document.getElementById('graficoComparativo');
        if (!canvas) return;
        const contenedor = document.getElementById('contenedorGrafico');
        if (tipo === 'barras') {
            canvas.width  = contenedor.offsetWidth - 50;
            canvas.height = 300;
            this.dibujarGraficoBarrasHorizontal(canvas, reporte);
        } else if (tipo === 'pastel') {
            const size = Math.min(contenedor.offsetWidth - 50, 500);
            canvas.width  = size;
            canvas.height = size;
            this.dibujarGraficoPastel(canvas, reporte);
        }
    }

    dibujarGraficoBarrasHorizontal(canvas, reporte) {
        const ctx = canvas.getContext('2d');
        const width = canvas.width, height = canvas.height;
        ctx.clearRect(0, 0, width, height);
        // Márgenes proporcionales para que las barras no desaparezcan en pantallas angostas
        const compacto  = width < 520;
        const margenIzq = compacto ? 84 : 150, margenDer = compacto ? 96 : 120, margenTop = 40;
        const colorTexto = leerColor('--ink', '#23213a');
        const alturaBarra = 60, espacioEntreBarra = 30;
        const anchoDisponible = width - margenIzq - margenDer;
        // C-13: la ganancia puede ser negativa (pérdida). Se escala por el mayor
        // valor absoluto y se dibuja a ambos lados de un eje cero.
        const maxValor = Math.max(reporte.totalVentas, reporte.totalCostos, Math.abs(reporte.ganancia));

        if (!maxValor || maxValor <= 0 || !isFinite(maxValor)) {
            ctx.fillStyle = leerColor('--ink-soft', '#718096'); ctx.font = '16px Inter, Arial'; ctx.textAlign = 'center';
            ctx.fillText('No hay datos suficientes para graficar', width / 2, height / 2);
            return;
        }

        const hayPerdida = reporte.ganancia < 0;
        // Con pérdida se reserva algo de espacio a la izquierda del eje para la barra negativa
        const anchoNeg  = hayPerdida ? anchoDisponible * 0.28 : 0;
        const anchoPos  = anchoDisponible - anchoNeg;
        const ejeX      = margenIzq + anchoNeg;

        const datos = [
            { label: 'Ingresos', valor: reporte.totalVentas, color: leerColor('--color-primario', '#667eea') },
            { label: 'Costos',   valor: reporte.totalCostos, color: leerColor('--color-peligro',  '#f56565') },
            { label: reporte.ganancia < 0 ? 'Pérdida' : 'Ganancia', valor: reporte.ganancia,
              color: reporte.ganancia < 0 ? leerColor('--color-peligro', '#f56565') : leerColor('--color-exito', '#48bb78') }
        ];

        // Eje cero
        ctx.strokeStyle = leerColor('--ink-soft', '#718096'); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(ejeX, margenTop - 8);
        ctx.lineTo(ejeX, margenTop + datos.length * (alturaBarra + espacioEntreBarra) - espacioEntreBarra + 8); ctx.stroke();

        datos.forEach((dato, index) => {
            const y = margenTop + (index * (alturaBarra + espacioEntreBarra));
            const escala = dato.valor >= 0 ? anchoPos : anchoNeg || anchoPos;
            const anchoBarra = (Math.abs(dato.valor) / maxValor) * escala;
            if (!isFinite(anchoBarra)) return;
            const negativa = dato.valor < 0;
            const x = negativa ? ejeX - anchoBarra : ejeX;

            const gradient = ctx.createLinearGradient(x, 0, x + Math.max(1, anchoBarra), 0);
            gradient.addColorStop(0, dato.color);
            gradient.addColorStop(1, dato.color + 'cc');
            ctx.fillStyle = gradient;
            ctx.fillRect(x, y, anchoBarra, alturaBarra);
            ctx.strokeStyle = dato.color; ctx.lineWidth = 2;
            ctx.strokeRect(x, y, anchoBarra, alturaBarra);
            ctx.fillStyle = colorTexto; ctx.font = `bold ${compacto ? 13 : 16}px Inter, Arial`; ctx.textAlign = 'right';
            ctx.fillText(dato.label, margenIzq - 10, y + alturaBarra / 2 + 6);
            const textoValor = `${negativa ? '-' : ''}$${Math.abs(dato.valor).toFixed(2)}`;
            ctx.fillStyle = colorTexto; ctx.font = `bold ${compacto ? 13 : 18}px Inter, Arial`;
            if (negativa) { ctx.textAlign = 'right'; ctx.fillText(textoValor, x - 10, y + alturaBarra / 2 + 6); }
            else { ctx.textAlign = 'left'; ctx.fillText(textoValor, x + anchoBarra + 10, y + alturaBarra / 2 + 6); }
        });

        ctx.fillStyle = colorTexto; ctx.font = 'bold 20px Sora, Inter, Arial'; ctx.textAlign = 'center';
        ctx.fillText('Análisis Financiero', width / 2, 25);
    }

    dibujarGraficoPastel(canvas, reporte) {
        const ctx = canvas.getContext('2d');
        const width = canvas.width, height = canvas.height;
        ctx.clearRect(0, 0, width, height);
        const centerX = width / 2, centerY = height / 2;
        const radius = Math.min(width, height) / 2.8;
        const total = reporte.totalVentas;

        if (total === 0 || !isFinite(total)) {
            ctx.fillStyle = leerColor('--ink-soft', '#718096'); ctx.font = '18px Inter, Arial'; ctx.textAlign = 'center';
            ctx.fillText('No hay datos para mostrar', centerX, centerY);
            return;
        }

        // C-13: con pérdida, el pastel no tiene sentido (porciones negativas).
        // Se muestra un aviso y la pérdida en claro, en vez de dibujarlo mal.
        if (reporte.ganancia < 0) {
            ctx.fillStyle = leerColor('--ink', '#23213a'); ctx.font = 'bold 18px Inter, Arial'; ctx.textAlign = 'center';
            ctx.fillText('Hubo pérdida en este periodo', centerX, centerY - 12);
            ctx.fillStyle = leerColor('--color-peligro', '#f56565'); ctx.font = 'bold 22px Inter, Arial';
            ctx.fillText(`Pérdida: -$${Math.abs(reporte.ganancia).toFixed(2)}`, centerX, centerY + 18);
            ctx.fillStyle = leerColor('--ink-soft', '#718096'); ctx.font = '13px Inter, Arial';
            ctx.fillText('Usa la vista de barras para el detalle', centerX, centerY + 44);
            return;
        }

        const costoAngulo    = (reporte.totalCostos / total) * 2 * Math.PI;
        const gananciaAngulo = (reporte.ganancia    / total) * 2 * Math.PI;
        let currentAngle = -Math.PI / 2;

        ctx.beginPath(); ctx.moveTo(centerX, centerY);
        ctx.arc(centerX, centerY, radius, currentAngle, currentAngle + costoAngulo); ctx.closePath();
        const gradC = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, radius);
        const colorCostos = leerColor('--color-peligro', '#f56565');
        gradC.addColorStop(0, mezclar(colorCostos, '#ffffff', 0.25)); gradC.addColorStop(1, colorCostos);
        ctx.fillStyle = gradC; ctx.fill(); ctx.strokeStyle = leerColor('--panel', '#ffffff'); ctx.lineWidth = 3; ctx.stroke();
        const cMid = currentAngle + costoAngulo / 2;
        ctx.fillStyle = '#fff'; ctx.font = 'bold 16px Inter, Arial'; ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 4;
        ctx.fillText('Costos', centerX + Math.cos(cMid) * (radius * 0.65), centerY + Math.sin(cMid) * (radius * 0.65) - 10);
        ctx.font = 'bold 14px Inter, Arial';
        ctx.fillText(`${((reporte.totalCostos / total) * 100).toFixed(1)}%`, centerX + Math.cos(cMid) * (radius * 0.65), centerY + Math.sin(cMid) * (radius * 0.65) + 8);
        ctx.font = '12px Inter, Arial';
        ctx.fillText(`$${reporte.totalCostos.toFixed(2)}`, centerX + Math.cos(cMid) * (radius * 0.65), centerY + Math.sin(cMid) * (radius * 0.65) + 24);
        ctx.shadowBlur = 0; currentAngle += costoAngulo;

        ctx.beginPath(); ctx.moveTo(centerX, centerY);
        ctx.arc(centerX, centerY, radius, currentAngle, currentAngle + gananciaAngulo); ctx.closePath();
        const gradG = ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, radius);
        const colorGanancia = leerColor('--color-exito', '#48bb78');
        gradG.addColorStop(0, mezclar(colorGanancia, '#ffffff', 0.25)); gradG.addColorStop(1, colorGanancia);
        ctx.fillStyle = gradG; ctx.fill(); ctx.strokeStyle = leerColor('--panel', '#ffffff'); ctx.lineWidth = 3; ctx.stroke();
        const gMid = currentAngle + gananciaAngulo / 2;
        ctx.fillStyle = '#fff'; ctx.font = 'bold 16px Inter, Arial'; ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 4;
        ctx.fillText('Ganancia', centerX + Math.cos(gMid) * (radius * 0.65), centerY + Math.sin(gMid) * (radius * 0.65) - 10);
        ctx.font = 'bold 14px Inter, Arial';
        ctx.fillText(`${((reporte.ganancia / total) * 100).toFixed(1)}%`, centerX + Math.cos(gMid) * (radius * 0.65), centerY + Math.sin(gMid) * (radius * 0.65) + 8);
        ctx.font = '12px Inter, Arial';
        ctx.fillText(`$${reporte.ganancia.toFixed(2)}`, centerX + Math.cos(gMid) * (radius * 0.65), centerY + Math.sin(gMid) * (radius * 0.65) + 24);
        ctx.shadowBlur = 0;

        ctx.fillStyle = leerColor('--ink', '#23213a'); ctx.font = 'bold 20px Sora, Inter, Arial'; ctx.textAlign = 'center';
        ctx.fillText('Distribución de Ingresos', centerX, 30);
        ctx.font = 'bold 16px Inter, Arial';
        ctx.fillStyle = leerColor('--color-primario-ink', '#576bc7');
        ctx.fillText(`Total: $${total.toFixed(2)}`, centerX, height - 20);
    }

    // === LIMPIAR FORMULARIO ===
    limpiarFormulario(formulario) {
        if (formulario) formulario.reset();
    }

    // ═══════════════════════════════════════════════════════════════
    // CATÁLOGO DE PRODUCTOS DEL PROVEEDOR
    // `itemsResueltos`: [{ productoId, productoClave, productoNombre, precioCompra, esGranel, existe }]
    // ═══════════════════════════════════════════════════════════════

    renderizarCatalogoProveedor(itemsResueltos, contenedor) {
        if (!contenedor) return;
        const usuarios  = window.appInstance?.usuariosManager;
        const vePrecios = usuarios?.puedeVerPreciosDePedido() ?? true;
        const puedeEditar = usuarios?.tienePermiso('proveedores_editar') ?? true;

        if (!itemsResueltos || itemsResueltos.length === 0) {
            contenedor.innerHTML = `
                <div class="empty-state empty-state-box">
                    <span class="empty-state-icon">📋</span>
                    <p>Aún no hay productos vinculados a este proveedor.</p>
                    ${puedeEditar ? '<p class="text-sm">Agrega productos para armar pedidos con un solo toque.</p>' : ''}
                </div>`;
            return;
        }

        contenedor.innerHTML = `
            ${vePrecios ? `<p class="field-hint">
                💡 El precio de compra siempre es el mismo registrado en <strong>Productos</strong> —
                si lo actualizas ahí, se refleja aquí automáticamente.
            </p>` : ''}
            <div class="table-wrap"><table>
                <thead>
                    <tr>
                        <th>Clave</th>
                        <th>Producto</th>
                        ${vePrecios ? '<th>Precio Compra (Productos)</th>' : ''}
                        ${puedeEditar ? '<th>Acciones</th>' : ''}
                    </tr>
                </thead>
                <tbody>
                    ${itemsResueltos.map(p => `
                        <tr class="${!p.existe ? 'is-dimmed' : ''}">
                            <td>${esc(p.productoClave)}</td>
                            <td>${p.existe ? esc(p.productoNombre) : `${esc(p.productoNombre)} <small class="text-danger">(eliminado de Productos)</small>`}</td>
                            ${vePrecios ? `<td>${p.existe ? `$${p.precioCompra.toFixed(2)}` : '-'}</td>` : ''}
                            ${puedeEditar ? `<td>
                                <button class="btn btn-danger btn-sm" data-accion="quitar-producto-catalogo" data-clave="${esc(p.productoClave)}" data-producto-id="${esc(p.productoId || '')}">🗑️ Quitar</button>
                            </td>` : ''}
                        </tr>
                    `).join('')}
                </tbody>
            </table></div>
        `;
    }

    // === Selector de productos para armar un pedido (o Lista Frecuente) desde el catálogo ===
    renderizarSelectorPedidoDesdeCatalogo(itemsResueltos, contenedor) {
        if (!contenedor) return;

        const disponibles = (itemsResueltos || []).filter(p => p.existe);

        if (disponibles.length === 0) {
            contenedor.innerHTML = `
                <div class="empty-state">
                    Este proveedor todavía no tiene productos disponibles en su catálogo.
                </div>`;
            return;
        }

        contenedor.innerHTML = `
            <div class="scroll-area">
                ${disponibles.map(p => `
                    <div class="list-item list-item-row">
                        <div class="list-item-main">
                            <strong>${esc(p.productoNombre)}</strong>
                            <br><small class="text-muted">Clave: ${esc(p.productoClave)} — $${p.precioCompra.toFixed(2)} ${p.esGranel ? 'por kg' : 'c/u'} (precio de Productos)</small>
                        </div>
                        <input type="number" min="0" step="${p.esGranel ? '0.001' : '1'}"
                               value="${esc(p.cantidadInicial || 0)}"
                               data-id-catalogo="${esc(p.productoId || '')}"
                               data-clave-catalogo="${esc(p.productoClave)}"
                               data-nombre-catalogo="${esc(p.productoNombre)}"
                               data-precio-catalogo="${esc(p.precioCompra)}"
                               class="field input-cantidad-catalogo">
                    </div>
                `).join('')}
            </div>
        `;
    }

    // ═══════════════════════════════════════════════════════════════
    // LISTAS FRECUENTES (0 a muchas por proveedor)
    // ═══════════════════════════════════════════════════════════════

    renderizarListasFrecuentes(listas, contenedor) {
        if (!contenedor) return;
        // Son plantillas de pedido: las maneja quien puede hacer pedidos
        const puedeGestionar = window.appInstance?.usuariosManager?.tienePermiso('pedidos_gestionar') ?? true;

        const encabezado = `
            <div class="block-header">
                <p class="text-muted text-sm">
                    Cada lista queda disponible como acceso rápido en Proveedores y en el Dashboard
                    mientras este proveedor tenga una visita programada.
                </p>
                ${puedeGestionar ? '<button class="btn btn-primary btn-sm" id="btnNuevaListaFrecuente">➕ Nueva Lista</button>' : ''}
            </div>
        `;

        if (!listas || listas.length === 0) {
            contenedor.innerHTML = encabezado + `
                <div class="empty-state">
                    <span class="empty-state-icon">⭐</span>
                    <p>Este proveedor no tiene listas frecuentes guardadas todavía.</p>
                </div>`;
            return;
        }

        contenedor.innerHTML = encabezado + listas.map(lista => `
            <div class="list-item">
                <div class="list-item-header">
                    <strong>⭐ ${esc(lista.nombre)}</strong>
                    <span class="text-muted text-sm">${lista.items.length} producto(s)</span>
                </div>
                <div class="list-item-body">
                    ${lista.items.map(i => `${i.existe ? esc(i.productoNombre) : `${esc(i.productoNombre)} <small class="text-danger">(eliminado)</small>`} ×${esc(i.cantidad)}`).join(', ')}
                </div>
                ${puedeGestionar ? `<div class="btn-row">
                    <button class="btn btn-success btn-sm" data-accion="pedido-lista-frecuente" data-lista-id="${esc(lista.id)}">🛒 Crear Pedido</button>
                    <button class="btn btn-primary btn-sm" data-accion="editar-lista-frecuente" data-lista-id="${esc(lista.id)}">✏️ Editar</button>
                    <button class="btn btn-danger btn-sm" data-accion="eliminar-lista-frecuente" data-lista-id="${esc(lista.id)}">🗑️ Eliminar</button>
                </div>` : ''}
            </div>
        `).join('');
    }

    // ═══════════════════════════════════════════════════════════════
    // HISTORIAL DE VISITAS
    // ═══════════════════════════════════════════════════════════════

    renderizarHistorialVisitas(visitas, contenedor) {
        if (!contenedor) return;

        if (!visitas || visitas.length === 0) {
            contenedor.innerHTML = `
                <div class="empty-state">
                    <span class="empty-state-icon">📭</span>
                    <p>Todavía no hay visitas registradas para este proveedor.</p>
                </div>`;
            return;
        }

        contenedor.innerHTML = `
            <div class="scroll-area">
                ${visitas.map(v => {
                    const fecha = new Date(v.fechaRealizada);
                    return `
                        <div class="list-item list-item-row">
                            <div>
                                <strong>✅ Visita realizada</strong>
                                ${v.fechaProgramada ? `<br><small class="text-muted">Programada: ${esc(v.fechaProgramada)}</small>` : ''}
                            </div>
                            <div class="list-item-side">
                                <div class="text-bold">${fecha.toLocaleDateString()}</div>
                                <small class="text-muted">${fecha.toLocaleTimeString()}</small>
                            </div>
                        </div>`;
                }).join('')}
            </div>
        `;
    }

    // ═══════════════════════════════════════════════════════════════
    // PEDIDOS (lista de pendientes)
    // ═══════════════════════════════════════════════════════════════

    renderizarTablaPedidos(pedidos, contenedor) {
        if (!contenedor) return;

        if (!pedidos || pedidos.length === 0) {
            contenedor.innerHTML = `
                <div class="empty-state">
                    <span class="empty-state-icon">🛒</span>
                    <p>No hay pedidos pendientes.</p>
                </div>`;
            return;
        }

        const usuarios    = window.appInstance?.usuariosManager;
        const puedeGestionar = usuarios?.tienePermiso('pedidos_gestionar') ?? true;
        const puedeRecibir   = usuarios?.tienePermiso('mercancia_recibir') ?? true;
        const vePrecios      = usuarios?.puedeVerPreciosDePedido() ?? true;

        contenedor.innerHTML = pedidos.map(p => {
            const fecha = new Date(p.fechaCreacion);
            const descripcionItems = p.items
                .map(i => `${esc(i.productoNombre)} ×${esc(i.cantidad)}`)
                .join(', ');
            return `
                <div class="list-item">
                    <div class="list-item-header">
                        <div>
                            <strong>${esc(p.proveedorNombre)}</strong>
                            <br><small class="text-muted">${fecha.toLocaleDateString()} — ${p.items.length} producto(s)</small>
                        </div>
                        ${vePrecios ? `<strong class="list-item-total">$${p.total.toFixed(2)}</strong>` : ''}
                    </div>
                    <div class="list-item-note">📝 ${descripcionItems}</div>
                    <div class="btn-row">
                        ${puedeRecibir ? `<button class="btn btn-success btn-sm" data-accion="completar-pedido" data-id="${esc(p.id)}">✅ Recibir Pedido</button>` : ''}
                        ${puedeGestionar ? `<button class="btn btn-primary btn-sm" data-accion="editar-pedido" data-id="${esc(p.id)}">✏️ Editar</button>` : ''}
                        ${vePrecios ? `<button class="btn btn-secondary btn-sm" data-accion="descargar-pedido" data-id="${esc(p.id)}">📥 Descargar</button>` : ''}
                        ${puedeGestionar ? `<button class="btn btn-secondary btn-sm" data-accion="guardar-frecuente-pedido" data-id="${esc(p.id)}">⭐ Guardar como Lista Frecuente</button>
                        <button class="btn btn-danger btn-sm btn-push" data-accion="eliminar-pedido" data-id="${esc(p.id)}">🗑️ Eliminar</button>` : ''}
                    </div>
                </div>`;
        }).join('');
    }

    // ═══════════════════════════════════════════════════════════════
    // CHECKLIST DE RECEPCIÓN DE PEDIDO
    // ═══════════════════════════════════════════════════════════════

    /** @param {(item) => boolean} [esGranel] indica si la línea admite decimales */
    renderizarChecklistRecepcion(pedido, contenedor, esGranel = () => false) {
        if (!contenedor) return;
        // Sin permiso para ver precios, el pedido se recibe al precio pedido
        const vePrecios = window.appInstance?.usuariosManager?.puedeVerPreciosDePedido?.() ?? true;

        contenedor.innerHTML = `
            <label class="check-label check-all">
                <input type="checkbox" id="chkMarcarTodoRecibido" checked>
                Marcar todo como recibido
            </label>
            <div class="scroll-area">
                ${pedido.items.map((item, index) => `
                    <div class="list-item recepcion-item-row" data-index="${index}">
                        <label class="check-label recepcion-item-title">
                            <input type="checkbox" class="chk-item-recibido" checked>
                            <strong>${esc(item.productoNombre)}</strong>
                        </label>
                        <div class="form-row form-row-compact">
                            <div class="form-group">
                                <label for="recibido_${esc(item.productoId || item.productoClave)}">Cantidad recibida</label>
                                <input type="number" min="0" class="input-cantidad-recibida" id="recibido_${esc(item.productoId || item.productoClave)}"
                                       step="${esGranel(item) || !Number.isInteger(Number(item.cantidad)) ? '0.001' : '1'}"
                                       value="${esc(item.cantidad)}" data-clave="${esc(item.productoClave)}"
                                       data-producto-id="${esc(item.productoId || '')}"
                                       data-nombre="${esc(item.productoNombre)}">
                            </div>
                            <div class="form-group ${vePrecios ? '' : 'hidden'}">
                                <label for="precio_${esc(item.productoId || item.productoClave)}">Precio de compra real</label>
                                <input type="number" step="0.01" min="0" class="input-precio-recibido" id="precio_${esc(item.productoId || item.productoClave)}"
                                       value="${esc(item.precioCompra)}">
                                <small class="field-hint">Si cambió, al confirmar eliges si también se actualiza el costo del producto.</small>
                            </div>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    // ═══════════════════════════════════════════════════════════════
    // HISTORIAL DE COMPRAS POR PROVEEDOR
    // ═══════════════════════════════════════════════════════════════

    renderizarHistorialComprasProveedor(pedidos, contenedor) {
        if (!contenedor) return;

        if (!pedidos || pedidos.length === 0) {
            contenedor.innerHTML = `
                <div class="empty-state">
                    <span class="empty-state-icon">🧾</span>
                    <p>Sin compras registradas con este proveedor todavía.</p>
                </div>`;
            return;
        }

        const totalGastado = pedidos.reduce((sum, p) => sum + p.total, 0);

        const vePrecios = window.appInstance?.usuariosManager?.puedeVerPreciosDePedido?.() ?? true;

        contenedor.innerHTML = `
            ${vePrecios ? `<div class="info-panel is-success">
                <strong>Total histórico con este proveedor:</strong>
                <span class="info-panel-total text-success">$${totalGastado.toFixed(2)}</span>
            </div>` : ''}
            <div class="scroll-area">
                ${pedidos.map(p => {
                    const fecha = new Date(p.fechaCompletado || p.fechaCreacion);
                    return `
                        <div class="list-item">
                            <div class="list-item-header">
                                <small class="text-muted">${fecha.toLocaleDateString()}</small>
                                ${vePrecios ? `<strong class="text-primary">$${p.total.toFixed(2)}</strong>` : ''}
                            </div>
                            <div class="list-item-body">
                                ${p.items.map(i => `${esc(i.productoNombre)} ×${esc(i.cantidad)}`).join(', ')}
                            </div>
                        </div>`;
                }).join('')}
            </div>
        `;
    }

    // ═══════════════════════════════════════════════════════════════
    // REPORTE DE COMPRAS A PROVEEDORES
    // ═══════════════════════════════════════════════════════════════

    renderizarReporteCompras(reporte, contenedor) {
        if (!contenedor) return;

        const htmlStats = `
            <div class="stats-grid">
                <div class="stat-card">
                    <h4>Pedidos</h4>
                    ${cifraTarjeta(reporte.cantidadPedidos)}
                </div>
                <div class="stat-card is-info">
                    <h4>Productos Comprados</h4>
                    ${cifraTarjeta(reporte.cantidadProductos)}
                </div>
                <div class="stat-card is-warning">
                    <h4>Total Gastado</h4>
                    ${cifraTarjeta(`$${reporte.totalCompras.toFixed(2)}`)}
                </div>
            </div>
        `;

        const htmlLista = reporte.pedidos.length > 0 ? `
            <h4 class="block-title">${esc(reporte.titulo)}</h4>
            <div class="table-wrap"><table>
                <thead>
                    <tr>
                        <th>Fecha</th>
                        <th>Proveedor</th>
                        <th>Productos</th>
                        <th>Total</th>
                        <th>Acciones</th>
                    </tr>
                </thead>
                <tbody>
                    ${reporte.pedidos.map((p, index) => {
                        const fecha = new Date(p.fechaCompletado || p.fechaCreacion);
                        return `
                            <tr>
                                <td>${fecha.toLocaleDateString()}</td>
                                <td>${esc(p.proveedorNombre)}</td>
                                <td>${p.items.length} producto(s)</td>
                                <td>$${p.total.toFixed(2)}</td>
                                <td>
                                    <button class="btn btn-secondary btn-sm" data-accion="descargar-pedido-reporte" data-index="${index}">
                                        📥 Ticket
                                    </button>
                                </td>
                            </tr>`;
                    }).join('')}
                </tbody>
            </table></div>
        ` : '<p class="empty-state">No hay compras para este periodo</p>';

        contenedor.innerHTML = htmlStats + this._panelComparacion(reporte.comparacion) + htmlLista;
    }

    // ═══════════════════════════════════════════════════════════════
    // REPORTE DE ENTRADAS Y SALIDAS (flujo de caja)
    // ═══════════════════════════════════════════════════════════════

    renderizarReporteFlujo(reporte, contenedor) {
        if (!contenedor) return;
        const veCostos = window.appInstance?.usuariosManager?.puedeVerCostos() ?? true;

        const netoPositivo  = reporte.neto >= 0;
        const gananciaClase = reporte.utilidadBruta >= 0 ? 'text-success' : 'text-danger';

        contenedor.innerHTML = this._avisoHistorico(reporte) + `
            <div class="stats-grid">
                <div class="stat-card is-success">
                    <h4>🟢 Entradas (Ventas)</h4>
                    ${cifraTarjeta(`$${reporte.entradas.toFixed(2)}`)}
                    <small>${reporte.cantidadVentas} venta(s)</small>
                </div>
                <div class="stat-card is-danger">
                    <h4>🔴 Salidas (Proveedores)</h4>
                    ${cifraTarjeta(`$${reporte.salidasProveedor.toFixed(2)}`)}
                    <small>${reporte.cantidadCompras} compra(s)</small>
                </div>
                <div class="stat-card is-warning">
                    <h4>🔴 Salidas (Cambio a clientes)</h4>
                    ${cifraTarjeta(`$${reporte.salidasCambio.toFixed(2)}`)}
                </div>
                <div class="stat-card is-danger">
                    <h4>🔴 Salidas (Gastos)</h4>
                    ${cifraTarjeta(`$${(reporte.salidasGastos || 0).toFixed(2)}`)}
                </div>
                <div class="stat-card ${netoPositivo ? 'is-success' : 'is-danger'}">
                    <h4>${reporte.neto >= 0 ? '📈' : '📉'} Flujo Neto (Caja)</h4>
                    ${cifraTarjeta(`$${reporte.neto.toFixed(2)}`)}
                </div>
            </div>
            ${this._panelComparacion(reporte.comparacion)}

            <div class="glass-panel">
                <h4 class="block-title">Resumen — ${esc(reporte.titulo)}</h4>
                <div class="table-wrap"><table class="table-summary">
                    <tbody>
                        <tr><td><strong>Total Entradas</strong> (ventas cobradas + abonos de clientes)</td><td class="text-right text-success text-bold">$${reporte.entradas.toFixed(2)}</td></tr>
                        <tr><td>&nbsp;&nbsp;· Abonos de clientes incluidos</td><td class="text-right">$${(reporte.abonos || 0).toFixed(2)}</td></tr>
                        <tr><td>&nbsp;&nbsp;· Vendido a fiado (aún sin cobrar, no entra)</td><td class="text-right">$${(reporte.fiadoOtorgado || 0).toFixed(2)}</td></tr>
                        <tr><td>&nbsp;&nbsp;— Cambio entregado a clientes</td><td class="text-right text-danger">-$${reporte.salidasCambio.toFixed(2)}</td></tr>
                        <tr><td>&nbsp;&nbsp;— Pagos a proveedores</td><td class="text-right text-danger">-$${reporte.salidasProveedor.toFixed(2)}</td></tr>
                        <tr><td>&nbsp;&nbsp;— Gastos del negocio</td><td class="text-right text-danger">-$${(reporte.salidasGastos || 0).toFixed(2)}</td></tr>
                        <tr class="table-total-row"><td><strong>Flujo Neto (dinero que entró/salió de caja)</strong></td><td class="text-right text-bold ${netoPositivo ? 'text-success' : 'text-danger'}">$${reporte.neto.toFixed(2)}</td></tr>
                    </tbody>
                </table></div>
            </div>

            ${veCostos ? `<div class="note-panel">
                <strong>💹 Utilidad bruta (ventas − costo de lo vendido) de este periodo</strong>
                <div class="note-panel-value ${gananciaClase}">
                    $${reporte.utilidadBruta.toFixed(2)}
                </div>
                <p class="note-panel-text">
                    <strong>¿Por qué puede ser distinto al Flujo Neto?</strong> El Flujo Neto es el dinero que
                    realmente entró y salió de caja en este periodo. La Utilidad bruta es el margen de lo que
                    <em>vendiste</em> (ingresos menos costo de esa mercancía), sin importar cuándo se le pagó
                    al proveedor. Si compraste inventario para vender después, o vendiste mercancía comprada en
                    otro periodo, es normal que los dos números no coincidan — ambas cifras son correctas, solo
                    miden cosas distintas.
                </p>
            </div>` : ''}
        `;
    }
}