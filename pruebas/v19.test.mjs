// v19.test.mjs - V 1.9: comparación entre periodos, ganancia neta y productos sin movimiento.

import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { instalarGlobales, perfilEnUso, modulo } from './entorno.mjs';

let m, ahoraReal;
before(async () => {
    instalarGlobales();
    m = Object.assign({}, ...await Promise.all(['reportes.js', 'fechasUtil.js', 'reloj.js', 'pedidos.js'].map(modulo)));
    ahoraReal = m.Reloj.ahora;
});
beforeEach(() => { perfilEnUso(); hoyEs(2026, 12, 28); });
afterEach(() => { m.Reloj.ahora = ahoraReal; });

const hoyEs = (a, mes, d) => { m.Reloj.ahora = () => new Date(a, mes - 1, d, 15); };
const iso = (a, mes, d, h = 12) => new Date(a, mes - 1, d, h).toISOString();
const comparar = (tipo, parametros = {}, desde = null) => {
    const r = m.rangoAComparar(tipo, m.rangoDePeriodo(tipo, parametros), desde);
    return r && `${r.fechaInicio} ${r.fechaFin}`;
};

test('Sin elegir fecha se compara contra el periodo anterior, solo los días transcurridos', () => {
    assert.equal(comparar('diario'), '2026-12-27 2026-12-27');
    assert.equal(comparar('semanal'), '2026-12-15 2026-12-21');
    assert.equal(comparar('mensual'), '2026-11-01 2026-11-28');
    assert.equal(comparar('anual'), '2025-01-01 2025-12-28');
    assert.equal(comparar('fecha', { fecha: '2026-03-01' }), '2026-02-28 2026-02-28');
    assert.equal(comparar('rango', { fechaInicio: '2026-12-11', fechaFin: '2026-12-20' }), '2026-12-01 2026-12-10');
    assert.equal(comparar('mes-especifico', { mes: '9', año: '2026' }), '2026-09-01 2026-09-30');
    assert.equal(comparar('mes-especifico', { mes: '11', año: '2026' }), '2026-11-01 2026-11-28');
    assert.equal(comparar('año-especifico', { año: '2025' }), '2024-01-01 2024-12-31');
});

test('Con fecha elegida se compara contra el periodo que empieza o contiene ese día', () => {
    assert.equal(comparar('diario', {}, '2026-12-21'), '2026-12-21 2026-12-21');
    assert.equal(comparar('semanal', {}, '2026-11-02'), '2026-11-02 2026-11-08');
    assert.equal(comparar('mensual', {}, '2025-12-15'), '2025-12-01 2025-12-28');
    assert.equal(comparar('mes-especifico', { mes: '9', año: '2026' }, '2026-02-10'), '2026-02-01 2026-02-28');
    assert.equal(comparar('anual', {}, '2024-05-05'), '2024-01-01 2024-12-28');
    assert.equal(comparar('rango', { fechaInicio: '2026-12-11', fechaFin: '2026-12-20' }, '2026-06-05'), '2026-06-05 2026-06-14');
});

test('Orillas: meses cortos, año bisiesto y periodos que no han empezado', () => {
    hoyEs(2026, 3, 30);
    assert.equal(comparar('mensual'), '2026-02-01 2026-02-28');
    hoyEs(2026, 2, 28);     // último día: el mes ya se compara completo
    assert.equal(comparar('mensual'), '2026-01-01 2026-01-31');
    hoyEs(2028, 2, 29);
    assert.equal(comparar('anual'), '2027-01-01 2027-02-28');
    hoyEs(2026, 12, 28);
    assert.equal(comparar('mes-especifico', { mes: '0', año: '2027' }), null);
    assert.equal(comparar('diario', {}, '2026-12-29'), null);
    assert.equal(comparar('rango', { fechaInicio: '2026-12-27', fechaFin: '2027-01-05' }), '2026-12-17 2026-12-18');
    assert.equal(comparar('semanal', {}, '2026-12-26'), '2026-12-26 2026-12-28');   // nunca pasa de hoy
});

/** Reportes con datos en memoria. Los tickets llegan hasta el 13 de noviembre; antes solo hay totales diarios */
function armar() {
    const venta = (fecha, id, cantidad, precio = 10, costo = 6) => ({
        fecha, total: cantidad * precio, pago: cantidad * precio, cambio: 0, metodoPago: 'efectivo',
        items: [{ producto: { id, clave: 1, nombre: id, precioCompra: costo }, cantidad, subtotal: cantidad * precio }]
    });
    const ventas = [venta(iso(2026, 12, 5), 'pan', 100), venta(iso(2026, 12, 28), 'pan', 10),
        venta(iso(2026, 11, 20), 'leche', 50), venta(iso(2026, 11, 29), 'leche', 1000)];
    const vm = {
        obtenerVentasPorFecha: (d) => ventas.filter(v => new Date(v.fecha).toDateString() === d.toDateString()),
        obtenerTodas: () => ventas, primerDiaConDetalle: () => '2026-11-13',
        obtenerVentasPorRango: (a, b) => ventas.filter(v => new Date(v.fecha) >= a && new Date(v.fecha) <= b)
    };
    const pm = new m.PedidosManager();
    pm.obtenerCompletados = () => [
        { proveedorId: 'p1', fechaCompletado: iso(2026, 12, 3), total: 300, items: [{ cantidad: 3 }] },
        { proveedorId: 'p2', fechaCompletado: iso(2026, 11, 3), total: 200, items: [{ cantidad: 2 }] }
    ];
    const rep = new m.ReportesManager(vm, pm);
    const gastos = [{ fecha: iso(2026, 12, 28, 23), monto: 100 }, { fecha: iso(2026, 11, 2), monto: 50 }, { fecha: iso(2026, 11, 30), monto: 9999 }];
    rep.setGastosManager({ obtenerVigentes: () => gastos });
    const alta = f => ({ toDate: () => new Date(f) });
    rep.setProductosManager({
        bajas: [{ fecha: iso(2026, 12, 10), costoPerdido: 20 }],
        obtenerTodos: () => [
            { id: 'pan', clave: 1, nombre: 'pan', stock: 5, precioCompra: 6, precioVenta: 10 },
            { id: 'leche', clave: 2, nombre: 'leche', stock: 4, precioCompra: 6, precioVenta: 10, createdAt: alta(iso(2026, 1, 1)) },
            { id: 'vela', clave: 3, nombre: 'vela', stock: 10, precioCompra: 9, precioVenta: 12, createdAt: alta(iso(2026, 12, 20)) },
            { id: 'agotado', clave: 4, nombre: 'agotado', stock: 0, precioCompra: 9, precioVenta: 12 }
        ]
    });
    const pedidos = [];
    rep.setTotalesManager({
        obtener: async (a, b) => {
            pedidos.push(`${a} ${b}`);
            return { docs: [{}], faltan: null, suma: { tickets: 2, devoluciones: 0, totalVentas: 200, totalDevoluciones: 0, totalFiado: 0, totalCostos: 120, entradasVentas: 200, salidasCambio: 0 } };
        }
    });
    return { rep, pedidos };
}
const fila = (r, concepto) => {
    const f = r.comparacion.filas.find(x => x.concepto === concepto);
    return [f.actual, f.otro];
};

test('Ganancia neta del mes: resta gastos y mermas, y al anterior le suma los días antiguos', async () => {
    const { rep, pedidos } = armar();
    const r = await rep.completarComparacion(rep.generarReporte('mensual'), { tipoDato: 'ventas', tipo: 'mensual' });
    // Diciembre: 1100 − 660 − 100 − 20. Noviembre (1 al 28): 500 + 200 − 300 − 120 − 50
    assert.deepEqual(fila(r, 'Ganancia neta'), [320, 230]);
    assert.deepEqual(fila(r, 'Ingresos'), [1100, 700]);
    assert.deepEqual(fila(r, 'Mermas (costo)').map(Math.abs), [20, 0]);
    assert.deepEqual(pedidos, ['2026-11-01 2026-11-12'], 'lo antiguo sale de los totales diarios');
    assert.equal(r.comparacion.incompleta, false);
});

test('Quien no puede ver costos compara ventas, sin costos ni ganancia', async () => {
    perfilEnUso({ rol: 'empleado', permisos: ['reportes_ventas', 'reportes_generar'] });
    const { rep } = armar();
    const r = await rep.completarComparacion(rep.generarReporte('mensual'), { tipoDato: 'ventas', tipo: 'mensual' });
    assert.deepEqual(r.comparacion.filas.map(f => f.concepto), ['Ventas', 'Ingresos']);
});

test('Compras y Entradas y Salidas también se comparan', async () => {
    const { rep } = armar();
    const compras = await rep.completarComparacion(rep.pedidosManager.generarReporteCompras('mensual'), { tipoDato: 'compras', tipo: 'mensual' });
    assert.deepEqual(fila(compras, 'Total gastado'), [300, 200]);
    const uno = await rep.completarComparacion(rep.pedidosManager.generarReporteCompras('mensual', {}, 'p1'), { tipoDato: 'compras', tipo: 'mensual', proveedorId: 'p1' });
    assert.deepEqual(fila(uno, 'Total gastado'), [300, 0], 'respeta el proveedor elegido');
    const flujo = await rep.completarComparacion(rep.generarReporteFlujo('mensual'), { tipoDato: 'flujo', tipo: 'mensual' });
    assert.deepEqual(fila(flujo, 'Flujo neto (caja)'), [700, 450]);
    assert.equal(flujo.comparacion.sinCompras, false);
    const viejo = await rep.completarComparacion(rep.generarReporteFlujo('mensual'), { tipoDato: 'flujo', tipo: 'mensual', desde: '2025-01-01' });
    assert.equal(viejo.comparacion.sinCompras, true);
});

test('Productos sin movimiento: con existencias y sin ventas en el periodo, por dinero detenido', () => {
    const { rep } = armar();
    const mes = rep.productosSinMovimiento(rep.generarReporte('mensual'));
    assert.deepEqual(mes.items.map(i => [i.nombre, i.valor, i.agregado]), [['vela', 90, '2026-12-20'], ['leche', 24, null]]);
    assert.equal(mes.total, 114);
    assert.equal(mes.recortado, false);

    const anio = rep.productosSinMovimiento(rep.generarReporte('anual'));
    assert.deepEqual([anio.desde, anio.hasta, anio.recortado], ['2026-11-13', '2026-12-28', true]);
    assert.deepEqual(anio.items.map(i => i.nombre), ['vela']);

    const nov = rep.productosSinMovimiento(rep.generarReporte('mes-especifico', { mes: 10, año: 2026 }));
    assert.deepEqual(nov.items.map(i => i.nombre), ['pan'], 'la vela no existía en noviembre');
    assert.equal(rep.productosSinMovimiento(rep.generarReporte('diario')), null, 'un solo día no dice nada');
    assert.equal(rep.productosSinMovimiento(rep.generarReporte('mes-especifico', { mes: 1, año: 2026 })), null, 'sin detalle por producto');

    perfilEnUso({ rol: 'empleado', permisos: ['reportes_generar'] });
    assert.equal(rep.productosSinMovimiento(rep.generarReporte('mensual')).items[0].valor, 120, 'sin permiso de costos: precio de venta');
});
