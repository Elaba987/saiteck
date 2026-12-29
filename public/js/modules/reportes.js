// reportes.js - Módulo optimizado para generación de reportes

import { filtrarPorPeriodo, tituloPeriodo, rangoDePeriodo, rangoAComparar } from './fechasUtil.js';
import { descargarCSV } from './descargas.js';
import { Reloj } from './reloj.js';
import { primerDiaDeVentana, VENTANA_COMPRAS_DIAS } from './historial.js';
import { codigoCompleto } from './errores.js';
import {
    fechaLocalDesdeISO, aFechaISOLocal, sumarDiasISO, redondearMoneda, redondearCantidad,
    esDevolucion, signoVenta, costoVenta, costoItems, aCSV, fechaDeVenta, veCostos, stockVisible, llevaInventario
} from './util.js';
import { ventasPorProducto } from './reposicion.js';

export class ReportesManager {
    constructor(ventasManager, pedidosManager = null) {
        this.ventasManager  = ventasManager;
        this.pedidosManager = pedidosManager;
    }

    setPedidosManager(mgr) { this.pedidosManager = mgr; }
    setAuditoriaManager(mgr) { this._auditoria = mgr; }
    setClientesManager(mgr)  { this.clientesManager = mgr; }
    setGastosManager(mgr)    { this.gastosManager = mgr; }
    setTotalesManager(mgr)   { this.totalesManager = mgr; }
    setProductosManager(mgr) { this.productosManager = mgr; }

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

        if (!generadores[tipo]) return null;
        const reporte = generadores[tipo]();
        // El periodo que cubre: sirve para completar con los totales de días antiguos
        if (reporte) reporte.rango = rangoDePeriodo(tipo, parametros);
        return reporte;
    }

    /** ¿Este periodo llega a días anteriores a la ventana de tickets? (entonces hay que completarlo) */
    requiereHistorico(reporte) {
        if (!reporte?.rango || !this.totalesManager) return false;
        const primero = this.ventasManager.primerDiaConDetalle?.();
        return !!primero && aFechaISOLocal(reporte.rango.inicio) < primero;
    }

    /**
     * Si el periodo llega a días anteriores a la ventana de tickets (T-01), suma
     * los totales diarios guardados. Esos días no tienen detalle por ticket ni
     * por producto: `reporte.historico` lo indica para que la pantalla lo avise.
     * Sirve para el reporte de ventas y para el de entradas y salidas.
     * Nunca lanza: si no se pueden leer los totales lo deja anotado.
     */
    async completarHistorico(reporte) {
        if (!reporte?.rango || !this.totalesManager) return reporte;
        const primero = this.ventasManager.primerDiaConDetalle?.();
        if (!primero) return reporte;
        const inicio = aFechaISOLocal(reporte.rango.inicio);
        const fin    = aFechaISOLocal(reporte.rango.fin);
        if (inicio >= primero) return reporte;
        const hasta = fin < primero ? fin : sumarDiasISO(primero, -1);

        let h;
        try {
            h = await this.totalesManager.obtener(inicio, hasta);
        } catch (error) {
            const codigo = codigoCompleto('REP-001', error);
            console.warn(`[${codigo}] No se pudieron leer los totales diarios`, error);
            reporte.historico = { desde: inicio, hasta, error: true, codigo, dias: 0 };
            return reporte;
        }
        const t = h.suma;
        reporte.historico = { desde: inicio, hasta, dias: h.docs.length, ...t, faltan: h.faltan };

        reporte.cantidadVentas        += t.tickets;
        reporte.cantidadDevoluciones  += t.devoluciones;
        reporte.totalVentas            = redondearMoneda(reporte.totalVentas + t.totalVentas);
        if (reporte.entradas !== undefined) {
            // Entradas y salidas
            reporte.entradas       = redondearMoneda(reporte.entradas + t.entradasVentas);
            reporte.salidasCambio  = redondearMoneda(reporte.salidasCambio + t.salidasCambio);
            reporte.fiadoOtorgado  = redondearMoneda(reporte.fiadoOtorgado + t.totalFiado);
            reporte.salidas        = redondearMoneda(reporte.salidasCambio + reporte.salidasProveedor + reporte.salidasGastos);
            reporte.neto           = redondearMoneda(reporte.entradas - reporte.salidas);
            reporte.utilidadBruta  = redondearMoneda(reporte.utilidadBruta + t.totalVentas - t.totalCostos);
        } else {
            // Ventas
            reporte.totalDevoluciones = redondearMoneda(reporte.totalDevoluciones + t.totalDevoluciones);
            reporte.totalFiado        = redondearMoneda(reporte.totalFiado + t.totalFiado);
            reporte.totalCostos       = redondearMoneda(reporte.totalCostos + t.totalCostos);
            reporte.ganancia          = redondearMoneda(reporte.totalVentas - reporte.totalCostos);
        }
        return reporte;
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
        const ahora = Reloj.ahora();
        const ventasFiltradas = this.ventasManager.obtenerVentasPorFecha(ahora);
        return this.crearReporte('Ventas del Día', ventasFiltradas);
    }

    generarReporteSemanal() {
        // Los mismos siete días completos que Compras y Entradas y Salidas (C-14)
        const { inicio, fin } = rangoDePeriodo('semanal');
        const ventasFiltradas = this.ventasManager.obtenerVentasPorRango(inicio, fin);
        return this.crearReporte('Ventas de la Semana', ventasFiltradas);
    }

    generarReporteMensual() {
        const ahora  = Reloj.ahora();
        const ventas = this.ventasManager.obtenerTodas();
        const ventasFiltradas = ventas.filter(v => {
            const fv = new Date(fechaDeVenta(v));
            return fv.getMonth()     === ahora.getMonth() &&
                   fv.getFullYear()  === ahora.getFullYear();
        });
        return this.crearReporte('Ventas del Mes', ventasFiltradas);
    }

    generarReporteAnual() {
        const ahora  = Reloj.ahora();
        const ventas = this.ventasManager.obtenerTodas();
        const ventasFiltradas = ventas.filter(v =>
            new Date(fechaDeVenta(v)).getFullYear() === ahora.getFullYear()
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
            const fv = new Date(fechaDeVenta(v));
            return fv.getMonth()    === parseInt(mes) &&
                   fv.getFullYear() === parseInt(año);
        });
        const nombreMes = new Date(año, mes, 1).toLocaleDateString('es', { month: 'long', year: 'numeric' });
        return this.crearReporte(`Ventas de ${nombreMes}`, ventasFiltradas);
    }

    generarReporteAñoEspecifico(año) {
        const ventas = this.ventasManager.obtenerTodas();
        const ventasFiltradas = ventas.filter(v =>
            new Date(fechaDeVenta(v)).getFullYear() === parseInt(año)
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

    // ─── COMPARACIÓN ENTRE PERIODOS ───────────────────────────────────────

    /**
     * Lo que se compara de cada tipo de reporte: [concepto, valor, formato]. Lo
     * que resta va en negativo y el último renglón es el resultado principal.
     */
    _filasComparables(tipoDato, r, dias) {
        if (tipoDato === 'compras') {
            return [['Pedidos', r.cantidadPedidos, 'numero'], ['Productos comprados', r.cantidadProductos, 'numero'], ['Total gastado', r.totalCompras]];
        }
        if (tipoDato === 'flujo') {
            return [['Entradas', r.entradas], ['Cambio a clientes', -r.salidasCambio], ['Pagos a proveedores', -r.salidasProveedor],
                ['Gastos registrados', -r.salidasGastos], ['Flujo neto (caja)', r.neto]];
        }
        const ventas = [['Ventas', r.cantidadVentas, 'numero'], ['Ingresos', r.totalVentas]];
        if (!veCostos()) return ventas;
        // Ganancia neta = utilidad bruta − gastos − mermas
        const sumar = (lista, campo) => redondearMoneda(filtrarPorPeriodo(lista, 'rango', dias)
            .reduce((s, x) => s + (Number(x[campo]) || 0), 0));
        const gastos = sumar(this.gastosManager?.obtenerVigentes() ?? [], 'monto');
        const mermas = sumar(this.productosManager?.bajas ?? [], 'costoPerdido');
        return [...ventas, ['Costo de lo vendido', -r.totalCostos], ['Gastos registrados', -gastos],
            ['Mermas (costo)', -mermas], ['Ganancia neta', redondearMoneda(r.ganancia - gastos - mermas)]];
    }

    /**
     * Agrega `reporte.comparacion`: el mismo reporte en otro periodo. Sin `desde`
     * es el periodo anterior; con `desde`, el que empieza (o contiene) ese día.
     */
    async completarComparacion(reporte, { tipoDato, tipo, parametros = {}, desde = null, proveedorId = null }) {
        const rango = rangoDePeriodo(tipo, parametros);
        const otro  = rango && rangoAComparar(tipo, rango, desde);
        if (!otro) return reporte;
        const generar = {
            ventas:  p => this.completarHistorico(this.generarReporte('rango', p)),
            flujo:   p => this.completarHistorico(this.generarReporteFlujo('rango', p)),
            compras: p => this.pedidosManager.generarReporteCompras('rango', p, proveedorId)
        }[tipoDato];
        const reporteOtro = await generar(otro);
        const dias = {
            fechaInicio: aFechaISOLocal(rango.inicio),
            fechaFin: [aFechaISOLocal(rango.fin), aFechaISOLocal(Reloj.ahora())].sort()[0]
        };
        const filasOtro = this._filasComparables(tipoDato, reporteOtro, otro);
        const sinCompras = tipoDato !== 'ventas' && otro.fechaInicio < primerDiaDeVentana(Reloj.ahora(), VENTANA_COMPRAS_DIAS);
        reporte.comparacion = {
            tipoDato, actual: dias, otro,
            filas: this._filasComparables(tipoDato, reporte, dias)
                .map(([concepto, valor, formato = 'dinero'], i) => ({ concepto, formato, actual: valor, otro: filasOtro[i][1] })),
            hayDatos: filasOtro.some(([, valor]) => valor !== 0),
            incompleta: [reporte, reporteOtro].some(r => r.historico?.error || r.historico?.faltan),
            sinCompras
        };
        return reporte;
    }

    // ─── PRODUCTOS SIN MOVIMIENTO ─────────────────────────────────────────

    /**
     * Productos con existencias que no se vendieron en el periodo, primero los
     * que tienen más dinero detenido. Solo mira los días con detalle de tickets:
     * `recortado` avisa que el periodo empezaba antes.
     * @returns {{desde: string, hasta: string, recortado: boolean, items: object[], total: number}|null}
     *          null si el periodo es de un solo día, no tiene detalle por producto
     *          o la tienda no lleva inventario
     */
    productosSinMovimiento(reporte) {
        if (!reporte?.rango || !this.productosManager || !llevaInventario()) return null;
        const primero = this.ventasManager.primerDiaConDetalle();
        const inicio  = aFechaISOLocal(reporte.rango.inicio);
        const desde   = inicio < primero ? primero : inicio;
        const hasta   = [aFechaISOLocal(reporte.rango.fin), aFechaISOLocal(Reloj.ahora())].sort()[0];
        if (desde >= hasta) return null;

        const vendidos = ventasPorProducto(reporte.ventas, new Date(0));
        // Quien no puede ver costos ve el valor a precio de venta
        const precio = veCostos() ? 'precioCompra' : 'precioVenta';
        const items = [];
        for (const p of this.productosManager.obtenerTodos()) {
            const stock = stockVisible(p);
            // Los tickets antiguos guardaban solo la clave del producto
            const vendido = (vendidos.get(p.id) || 0) + (vendidos.get(`clave:${p.clave}`) || 0);
            if (!(stock > 0) || vendido > 0) continue;
            const alta = p.createdAt?.toDate?.();
            const diaAlta = alta ? aFechaISOLocal(alta) : '';
            if (diaAlta > hasta) continue;   // todavía no existía
            items.push({
                clave: p.clave, nombre: p.nombre, esGranel: Boolean(p.esGranel), stock: redondearCantidad(stock),
                valor: redondearMoneda(stock * (Number(p[precio]) || 0)),
                agregado: diaAlta > desde ? diaAlta : null
            });
        }
        items.sort((a, b) => b.valor - a.valor);
        return { desde, hasta, recortado: inicio < primero, items, total: redondearMoneda(items.reduce((s, i) => s + i.valor, 0)) };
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
        const ventas  = filtrarPorPeriodo(this.ventasManager.obtenerTodas(), tipo, parametros, fechaDeVenta);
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
            rango: rangoDePeriodo(tipo, parametros),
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

    // ─── EXPORTAR VENTAS A CSV / EXCEL (F-04) ───────────────────────────
    // UNA FILA POR VENTA: todos los productos del ticket van juntos en la celda
    // «Productos» (uno por renglón, con su importe) y el total es de la venta
    // completa, no de cada producto. Las devoluciones salen con importes
    // NEGATIVOS, así que sumar la columna «Total» da el neto del periodo.

    generarCSVVentas(reporte) {
        const conCostos = veCostos();
        const encabezados = ['Fecha', 'Hora', 'Ticket', 'Tipo', 'Método de pago', 'Atendió', 'Cliente (fiado)',
            'Artículos', 'Productos (cantidad × producto = importe)', 'Total', ...(conCostos ? ['Costo', 'Utilidad'] : [])];
        const unidades = item => item.esGranel ? (Number(item.gramos) || 0) / 1000 : Number(item.cantidad) || 0;
        const filas = [];
        const ordenadas = [...(reporte.ventas || [])].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
        for (const venta of ordenadas) {
            const f = new Date(venta.fecha);
            const signo = signoVenta(venta);
            const items = venta.items || [];
            const detalle = items.map(item => {
                const cant = redondearCantidad(unidades(item));
                const importe = redondearMoneda(Number(item.subtotal) || 0);
                return `${cant}${item.esGranel ? ' kg' : ''} × ${item.producto?.nombre ?? ''} = $${importe.toFixed(2)}`;
            }).join('\n');
            // Se suma de los renglones (en una devolución venta.total ya viene negativo; aquí el signo se aplica una sola vez)
            const total = signo * redondearMoneda(items.reduce((s, i) => s + (Number(i.subtotal) || 0), 0));
            const costo = signo * redondearMoneda(costoItems(items));
            filas.push([
                `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`,
                `${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')}`,
                this.ventasManager?.obtenerNumeroTicket?.(venta) ?? '',
                esDevolucion(venta) ? 'Devolución' : 'Venta',
                venta.metodoPago === 'tarjeta' ? 'Tarjeta' : venta.metodoPago === 'fiado' ? 'Fiado' : 'Efectivo',
                venta.usuario?.nombre || 'Sistema',
                venta.cliente?.nombre ?? '',
                items.length,
                detalle,
                total,
                ...(conCostos ? [costo, redondearMoneda(total - costo)] : [])
            ]);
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
