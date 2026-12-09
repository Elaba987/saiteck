// reportes.js - Módulo optimizado para generación de reportes

import { filtrarPorPeriodo, tituloPeriodo } from './fechasUtil.js';
import { descargarCSV } from './descargas.js';
import { fechaLocalDesdeISO, redondearMoneda, redondearCantidad, esDevolucion, signoVenta, costoVenta, costoItems, aCSV } from './util.js';

export class ReportesManager {
    constructor(ventasManager, pedidosManager = null) {
        this.ventasManager  = ventasManager;
        this.pedidosManager = pedidosManager;
    }

    setPedidosManager(mgr) { this.pedidosManager = mgr; }
    setAuditoriaManager(mgr) { this._auditoria = mgr; }
    setClientesManager(mgr)  { this.clientesManager = mgr; }
    setGastosManager(mgr)    { this.gastosManager = mgr; }

    generarReporte(tipo, parametros = {}) {
        const generadores = {
            'diario':          () => this.generarReporteDiario(),
            'semanal':         () => this.generarReporteSemanal(),
            'mensual':         () => this.generarReporteMensual(),
            'anual':           () => this.generarReporteAnual(),
            'fecha':           () => this.generarReporteFechaEspecifica(parametros.fecha),
            'rango':           () => this.generarReporteRango(parametros.fechaInicio, parametros.fechaFin),
            'mes-especifico':  () => this.generarReporteMesEspecifico(parametros.mes, parametros.año),
            'año-especifico':  () => this.generarReporteAñoEspecifico(parametros.año)
        };

        return generadores[tipo] ? generadores[tipo]() : null;
    }

    crearReporte(titulo, ventas) {
        return {
            titulo,
            ventas,
            cantidadVentas:      ventas.filter(v => !esDevolucion(v)).length,
            cantidadDevoluciones: ventas.filter(esDevolucion).length,
            totalDevoluciones:   redondearMoneda(ventas.filter(esDevolucion).reduce((s, v) => s + Math.abs(v.total), 0)),
            totalVentas:  this.calcularTotal(ventas),
            // Parte de lo vendido que se fió (neto de devoluciones): ese dinero aún no entra
            totalFiado:   redondearMoneda(ventas.filter(v => v.metodoPago === 'fiado').reduce((s, v) => s + (Number(v.total) || 0), 0)),
            totalCostos:  this.calcularCostos(ventas),
            ganancia:     this.calcularGanancia(ventas)
        };
    }

    // ─── GENERADORES ─────────────────────────────────────────────────────

    generarReporteDiario() {
        const ahora = new Date();
        const ventasFiltradas = this.ventasManager.obtenerVentasPorFecha(ahora);
        return this.crearReporte('Ventas del Día', ventasFiltradas);
    }

    generarReporteSemanal() {
        const ahora = new Date();
        const semanaAtras = new Date(ahora);
        semanaAtras.setDate(ahora.getDate() - 7);
        const ventasFiltradas = this.ventasManager.obtenerVentasPorRango(semanaAtras, ahora);
        return this.crearReporte('Ventas de la Semana', ventasFiltradas);
    }

    generarReporteMensual() {
        const ahora  = new Date();
        const ventas = this.ventasManager.obtenerTodas();
        const ventasFiltradas = ventas.filter(v => {
            const fv = new Date(v.fecha);
            return fv.getMonth()     === ahora.getMonth() &&
                   fv.getFullYear()  === ahora.getFullYear();
        });
        return this.crearReporte('Ventas del Mes', ventasFiltradas);
    }

    generarReporteAnual() {
        const ahora  = new Date();
        const ventas = this.ventasManager.obtenerTodas();
        const ventasFiltradas = ventas.filter(v =>
            new Date(v.fecha).getFullYear() === ahora.getFullYear()
        );
        return this.crearReporte('Ventas del Año', ventasFiltradas);
    }

    generarReporteFechaEspecifica(fecha) {
        const dia = fechaLocalDesdeISO(fecha);
        const ventasFiltradas = this.ventasManager.obtenerVentasPorFecha(dia);
        return this.crearReporte(
            `Ventas del ${dia.toLocaleDateString()}`,
            ventasFiltradas
        );
    }

    generarReporteRango(fechaInicio, fechaFin) {
        const inicio = fechaLocalDesdeISO(fechaInicio);
        const final  = fechaLocalDesdeISO(fechaFin);
        final.setHours(23, 59, 59, 999); // el último día se incluye completo
        const ventasFiltradas = this.ventasManager.obtenerVentasPorRango(inicio, final);
        return this.crearReporte(
            `Ventas del ${inicio.toLocaleDateString()} al ${final.toLocaleDateString()}`,
            ventasFiltradas
        );
    }

    generarReporteMesEspecifico(mes, año) {
        const ventas = this.ventasManager.obtenerTodas();
        const ventasFiltradas = ventas.filter(v => {
            const fv = new Date(v.fecha);
            return fv.getMonth()    === parseInt(mes) &&
                   fv.getFullYear() === parseInt(año);
        });
        const nombreMes = new Date(año, mes, 1).toLocaleDateString('es', { month: 'long', year: 'numeric' });
        return this.crearReporte(`Ventas de ${nombreMes}`, ventasFiltradas);
    }

    generarReporteAñoEspecifico(año) {
        const ventas = this.ventasManager.obtenerTodas();
        const ventasFiltradas = ventas.filter(v =>
            new Date(v.fecha).getFullYear() === parseInt(año)
        );
        return this.crearReporte(`Ventas del año ${año}`, ventasFiltradas);
    }

    // ─── CÁLCULOS FINANCIEROS ─────────────────────────────────────────────

    calcularTotal(ventas) {
        return redondearMoneda(ventas.reduce((sum, v) => sum + v.total, 0));
    }

    /**
     * Calcula el costo total de un conjunto de ventas.
     *
     * CORRECCIÓN GRANEL:
     * Para ítems a granel usa `item.costoGranel` (costo proporcional guardado
     * al momento de crear el ítem). Si no existe el campo (ventas antiguas),
     * recalcula: precioCompra/kg × (gramos / 1000).
     * Para productos normales: precioCompra × cantidad (sin cambios).
     * Las devoluciones restan (ver util.costoVenta).
     */
    calcularCostos(ventas) {
        // Una devolución recupera el costo de lo devuelto (costoVenta ya trae el signo)
        return redondearMoneda(ventas.reduce((sum, v) => sum + costoVenta(v), 0));
    }

    calcularGanancia(ventas) {
        return redondearMoneda(this.calcularTotal(ventas) - this.calcularCostos(ventas));
    }

    /**
     * Desglose de ganancia por producto.
     * Para granel acumula gramos en cantidadVendida y usa costoGranel proporcional.
     * `unidad` dice en qué está cantidadVendida; `cantidadComparable` (kg o
     * unidades) sirve para ordenar sin comparar gramos contra piezas.
     * Se agrupa por clave + nombre: una clave reutilizada por otro producto no
     * mezcla sus ventas.
     */
    obtenerGananciaPorProducto(ventas) {
        const productos = {};

        ventas.forEach(venta => {
            const signo = signoVenta(venta); // las devoluciones restan unidades, ventas y costos
            venta.items.forEach(item => {
                const { clave } = item.producto;
                const grupo = `${clave}|${item.producto.nombre}|${item.esGranel ? 'g' : 'u'}`;
                if (!productos[grupo]) {
                    productos[grupo] = {
                        clave,
                        nombre:          item.producto.nombre,
                        cantidadVendida: 0,
                        totalVentas:     0,
                        totalCostos:     0,
                        ganancia:        0,
                        esGranel:        item.esGranel || false
                    };
                }

                const fila = productos[grupo];
                if (item.esGranel) {
                    fila.cantidadVendida += signo * (item.gramos || 0);
                    const costo = (item.costoGranel != null)
                        ? item.costoGranel
                        : (item.producto.precioCompra || 0) * ((item.gramos || 0) / 1000);
                    fila.totalCostos += signo * costo;
                } else {
                    fila.cantidadVendida += signo * item.cantidad;
                    fila.totalCostos += signo * (item.producto.precioCompra || 0) * item.cantidad;
                }

                fila.totalVentas += signo * item.subtotal;
            });
        });

        Object.values(productos).forEach(fila => {
            fila.unidad             = fila.esGranel ? 'g' : 'unidades';
            fila.cantidadComparable = redondearCantidad(
                fila.esGranel ? fila.cantidadVendida / 1000 : fila.cantidadVendida);
            fila.totalVentas = redondearMoneda(fila.totalVentas);
            fila.totalCostos = redondearMoneda(fila.totalCostos);
            fila.ganancia    = redondearMoneda(fila.totalVentas - fila.totalCostos);
        });

        return Object.values(productos);
    }

    ordenarProductosPorVentas(ventas, orden = 'mayor') {
        const productos  = this.obtenerGananciaPorProducto(ventas);
        const comparador = orden === 'mayor'
            ? (a, b) => b.cantidadComparable - a.cantidadComparable
            : (a, b) => a.cantidadComparable - b.cantidadComparable;
        return productos.sort(comparador);
    }

    // ═══════════════════════════════════════════════════════════════
    // REPORTE DE ENTRADAS Y SALIDAS (flujo de caja)
    //
    // ── LÓGICA DE MOVIMIENTOS DE DINERO ──────────────────────────────
    // Entradas: dinero físico/electrónico que efectivamente entra a caja.
    //   - Venta en efectivo → entra lo que el CLIENTE PAGA EN MANO (`pago`),
    //     no el total de la venta (eso vendría después, neto de cambio).
    //   - Venta con tarjeta  → entra el total cobrado (no hay cambio).
    //
    // Salidas: dinero que sale de caja.
    //   - Cambio entregado en ventas de efectivo (`cambio`).
    //   - Pagos a proveedores: total de los PEDIDOS COMPLETADOS en el
    //     periodo (usa el precio real pagado en cada recepción, que vive
    //     únicamente en el pedido — ver pedidos.js).
    //
    // Con esto, matemáticamente: Entradas − Salidas = Σ(total de ventas)
    // − Σ(pagos a proveedores). El bug anterior restaba el cambio de un
    // total que YA estaba neto de cambio (`venta.total`), descontándolo
    // dos veces y dando un Neto artificialmente bajo.
    //
    // ── UTILIDAD BRUTA vs FLUJO NETO — NO SON LO MISMO ───────────────
    // Utilidad bruta (margen contable) = Ingresos por ventas − Costo de
    // la mercancía VENDIDA (precio de compra congelado al momento de
    // cada venta). Es una medida de rentabilidad, sin importar cuándo se
    // pagó esa mercancía al proveedor.
    //
    // Flujo Neto (caja) = Entradas − Salidas de efectivo/tarjeta de ESTE
    // periodo, incluyendo pagos a proveedores que pueden corresponder a
    // mercancía comprada para vender en OTRO periodo (o que ni se ha
    // vendido todavía).
    //
    // Por diseño pueden diferir: se muestran juntas, con la nota arriba,
    // en vez de forzarlas a coincidir.
    //
    // Devoluciones: son ventas con total y pago NEGATIVOS, así que restan solas
    // de las entradas (efectivo que sale de la caja o reembolso de tarjeta).
    // ═══════════════════════════════════════════════════════════════

    generarReporteFlujo(tipo, parametros = {}) {
        const ventas  = filtrarPorPeriodo(this.ventasManager.obtenerTodas(), tipo, parametros, v => v.fecha);
        const compras = this.pedidosManager
            ? filtrarPorPeriodo(this.pedidosManager.obtenerCompletados(), tipo, parametros, p => p.fechaCompletado || p.fechaCreacion)
            : [];

        // Abonos de clientes y gastos del periodo (N-01, N-05)
        const abonosPeriodo = this.clientesManager
            ? filtrarPorPeriodo(this.clientesManager.abonos.filter(a => !a.anulado), tipo, parametros, a => a.fecha) : [];
        const gastosPeriodo = this.gastosManager
            ? filtrarPorPeriodo(this.gastosManager.obtenerVigentes(), tipo, parametros, g => g.fecha) : [];
        const abonos = redondearMoneda(abonosPeriodo.reduce((s, a) => s + (Number(a.monto) || 0), 0));
        const salidasGastos = redondearMoneda(gastosPeriodo.reduce((s, g) => s + (Number(g.monto) || 0), 0));
        const fiadoOtorgado = redondearMoneda(ventas.filter(v => v.metodoPago === 'fiado')
            .reduce((s, v) => s + (Number(v.total) || 0), 0));

        // Entradas: pago en mano (efectivo), total (tarjeta) y abonos de clientes.
        // Lo FIADO no entra: todavía no es dinero. Con datos antiguos sin `pago`
        // guardado, se usa total como respaldo.
        const entradas = abonos + ventas.reduce((sum, v) => {
            if (v.metodoPago === 'fiado') return sum;
            if (v.metodoPago === 'efectivo') return sum + (v.pago ?? v.total);
            return sum + v.total;
        }, 0);

        const salidasCambio    = ventas.reduce((sum, v) =>
            sum + (v.metodoPago === 'efectivo' ? (v.cambio || 0) : 0), 0);
        const salidasProveedor = compras.reduce((sum, p) => sum + p.total, 0);
        const salidas = redondearMoneda(salidasCambio + salidasProveedor + salidasGastos);

        // Para contexto: utilidad bruta (ventas − costo de lo vendido) del mismo periodo.
        const totalVentas  = this.calcularTotal(ventas);
        const costoVentas   = this.calcularCostos(ventas);
        const utilidadBruta = redondearMoneda(totalVentas - costoVentas);

        return {
            titulo:  `Entradas y Salidas — ${tituloPeriodo(tipo, parametros)}`,
            entradas:         redondearMoneda(entradas),
            salidasProveedor: redondearMoneda(salidasProveedor),
            salidasCambio:    redondearMoneda(salidasCambio),
            salidasGastos,
            abonos,
            fiadoOtorgado,
            salidas,
            neto: redondearMoneda(entradas - salidas),
            totalVentas,
            utilidadBruta,
            cantidadVentas:       ventas.filter(v => !esDevolucion(v)).length,
            cantidadDevoluciones: ventas.filter(esDevolucion).length,
            cantidadCompras: compras.length,
            ventas,
            compras
        };
    }

    // ─── EXPORTAR VENTAS A CSV (F-04) ───────────────────────────────────
    // Una fila por renglón de cada ticket. Las devoluciones salen con importes
    // NEGATIVOS, así que sumar la columna da el neto del periodo.

    generarCSVVentas(reporte) {
        const encabezados = ['Fecha', 'Hora', 'Ticket', 'Tipo', 'Método de pago', 'Atendió', 'Clave',
            'Cliente (fiado)', 'Producto', 'Cantidad (pzas o kg)', 'Precio unitario', 'Importe', 'Costo'];
        const filas = [];
        const ordenadas = [...(reporte.ventas || [])].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
        for (const venta of ordenadas) {
            const f = new Date(venta.fecha);
            const signo = signoVenta(venta);
            const ticket = this.ventasManager?.obtenerNumeroTicket?.(venta) ?? '';
            const base = [
                `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`,
                `${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')}`,
                ticket,
                esDevolucion(venta) ? 'Devolución' : 'Venta',
                venta.metodoPago === 'tarjeta' ? 'Tarjeta' : venta.metodoPago === 'fiado' ? 'Fiado' : 'Efectivo',
                venta.usuario?.nombre || 'Sistema'
            ];
            for (const item of venta.items || []) {
                const cantidad = item.esGranel ? (Number(item.gramos) || 0) / 1000 : Number(item.cantidad) || 0;
                filas.push([
                    ...base,
                    String(item.producto?.clave ?? ''), venta.cliente?.nombre ?? '', item.producto?.nombre ?? '',
                    signo * redondearCantidad(cantidad),
                    Number(item.producto?.precioVenta) || 0,
                    signo * redondearMoneda(Number(item.subtotal) || 0),
                    signo * redondearMoneda(costoItems([item]))
                ]);
            }
        }
        return aCSV(encabezados, filas);
    }

    descargarCSVVentas(reporte) {
        const f = new Date();
        const nombre = `VENTAS_${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}.csv`;
        descargarCSV(this.generarCSVVentas(reporte), nombre);
        this._auditoria?.registrar('REPORTE_VENTAS_EXPORTADO', {
            titulo: reporte.titulo, formato: 'CSV',
            tickets: (reporte.ventas || []).length,
            total: `$${(Number(reporte.totalVentas) || 0).toFixed(2)}`
        });
    }
}
