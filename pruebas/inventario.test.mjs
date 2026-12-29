// inventario.test.mjs - V 1.9.2: vender sin llevar inventario (Configuración → Llevar inventario).

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo, perfilEnUso, modulo } from './entorno.mjs';

let entorno, m;
before(async () => {
    entorno = await crearEntorno();
    globalThis.document ||= { getElementById: () => null };
    m = Object.assign({}, ...await Promise.all(['storage.js', 'configuracion.js', 'ventas.js', 'productos.js', 'pedidos.js',
        'reportes.js', 'dashboard.js', 'cierre.js', 'auditoria.js'].map(modulo)));
});
after(async () => { await entorno?.cleanup(); });
beforeEach(() => { globalThis.localStorage.clear(); delete globalThis.configuracionManager; perfilEnUso(); });

const LECHE = { clave: 1, nombre: 'Leche', precioCompra: 18, precioVenta: 25, stock: 10, stockMinimo: 20, esGranel: false };
const QUESO = { clave: 2, nombre: 'Queso', precioCompra: 120, precioVenta: 200, precioKilo: 200, stock: 2.5, esGranel: true };
const AGOTADO = { clave: 3, nombre: 'Pan', precioCompra: 5, precioVenta: 8, stock: -4, esGranel: false };
const PRODUCTOS = { leche: LECHE, queso: QUESO, pan: AGOTADO };

async function tienda({ productos = PRODUCTOS, ajustes = null, claims = claimsDe() } = {}) {
    const uid = uidNuevo('inv');
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}`).set({ accesoTotal: true });
        await db.doc(`users/${uid}/proveedores/prov`).set({ nombre: 'Lala' });
        for (let i = 0, lista = Object.entries(productos); i < lista.length; i += 400) {
            const lote = db.batch();
            lista.slice(i, i + 400).forEach(([id, p]) => lote.set(db.doc(`users/${uid}/productos/${id}`), p));
            await lote.commit();
        }
        if (ajustes) await db.doc(`users/${uid}/configuracion/ventas`).set(ajustes);
    });
    const db = usarCuenta(entorno, uid, claims);
    const aud = new m.AuditoriaManager();
    const conf = new m.ConfiguracionManager();
    conf._auditoria = aud;
    await conf.cargarAjustesVenta();
    const pm = new m.ProductosManager();
    pm.setAuditoriaManager(aud);
    const vm = new m.VentasManager();
    vm.setAuditoriaManager(aud);
    vm.setProductosManager(pm);
    const pedidos = new m.PedidosManager();
    pedidos.setAuditoriaManager(aud);
    pedidos.setProductosManager(pm);
    const t = {
        uid, db, conf, pm, vm, pedidos,
        doc: async ruta => (await db.doc(`users/${uid}/${ruta}`).get()).data(),
        lista: async col => (await db.collection(`users/${uid}/${col}`).get()).docs.map(d => ({ ...d.data(), id: d.id })),
        refrescar: async () => { pm.productos = await t.lista('productos'); },
        stocks: async () => Object.fromEntries((await t.lista('productos')).map(p => [p.id, p.stock])),
        vender: async (id, cantidad) => {
            const p = pm.obtenerPorId(id);
            const a = p.esGranel ? vm.agregarItemGranel(p, cantidad, p.precioVenta * cantidad / 1000) : vm.agregarConValidacion(p, { cantidad });
            assert.equal(a.success, true, a.message);
            const r = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 5000 });
            assert.equal(r.success, true, r.message);
            return r.venta;
        }
    };
    await t.refrescar();
    return t;
}
const bien = r => { assert.equal(r.success, true, r.message); return r; };
const STOCKS = { leche: 10, queso: 2.5, pan: -4 };

/** El mismo día de trabajo: ventas, granel, devolución, mercancía, pedido y merma */
async function jornada(t) {
    const venta = await t.vender('leche', 3);
    await t.vender('queso', 500);
    bien(await t.vm.devolverVenta(venta.id, [{ indice: 0, cantidad: 1 }]));
    bien(await t.pm.registrarBaja({ productoId: 'leche', cantidad: 2, motivo: 'caducado' }));
    bien(await t.pm.registrarLlegada([{ productoId: 'queso', cantidad: 1, costo: 130, actualizarCosto: true }]));
    await t.refrescar();
    await t.vender('queso', 1000);
    const pedido = bien(await t.pedidos.crearPedido('prov', 'Lala', [{ productoId: 'leche', productoClave: 1, productoNombre: 'Leche', precioCompra: 20, cantidad: 5 }])).pedido;
    t.pedidos.pedidos = await t.lista('pedidos');
    bien(await t.pedidos.completarPedido(pedido.id, null, { actualizarCosto: 'ultimo' }));
    await t.refrescar();
    const ventas = await t.lista('ventas');
    const bajas = await t.lista('bajasInventario');
    const rep = new m.ReportesManager(t.vm, t.pedidos);
    const r = rep.crearReporte('x', ventas);
    return {
        ventas: r.totalVentas, costos: r.totalCostos, ganancia: r.ganancia, tickets: r.cantidadVentas, devoluciones: r.totalDevoluciones,
        mermas: bajas.reduce((s, b) => s + b.costoPerdido, 0), compras: (await t.lista('pedidos')).filter(p => p.completado).reduce((s, p) => s + p.total, 0),
        costosFinales: Object.fromEntries(t.pm.productos.map(p => [p.id, p.precioCompra])),
        ranking: rep.ordenarProductosPorVentas(ventas).map(p => [p.nombre, p.cantidadVendida, p.ganancia])
    };
}

test('El mismo día de trabajo da los mismos números de dinero con y sin inventario', async () => {
    const con = await tienda();
    const numerosCon = await jornada(con);
    assert.deepEqual(await con.stocks(), { leche: 11, queso: 2, pan: -4 }, 'con inventario las existencias sí se mueven');

    const sin = await tienda();
    assert.equal(await sin.conf.apagarInventario(), true);
    const numerosSin = await jornada(sin);
    assert.deepEqual(numerosSin, numerosCon);
    assert.equal(numerosSin.ventas, 350);
    assert.equal(numerosSin.mermas, 36);
    assert.deepEqual(await sin.stocks(), STOCKS, 'sin inventario quedan congeladas');
    const auditoria = (await sin.lista('auditoria')).map(a => a.tipo);
    for (const tipo of ['CONFIG_INVENTARIO', 'VENTA_CREAR', 'VENTA_DEVOLUCION', 'BAJA_INVENTARIO', 'MERCANCIA_ENTRADA', 'PEDIDO_COMPLETAR']) assert.ok(auditoria.includes(tipo), tipo);
    assert.ok(!auditoria.includes('PRODUCTO_STOCK_POR_CONCILIAR'));
});

test('Sin inventario se vende y se da de baja lo agotado aunque «vender sin existencias» esté apagado', async () => {
    const t = await tienda({ ajustes: { llevarInventario: false, permitirSinExistencias: false } });
    await t.vender('pan', 6);
    bien(await t.pm.registrarBaja({ productoId: 'pan', cantidad: 2, motivo: 'danado' }));
    t.vm.agregarConValidacion(t.pm.obtenerPorId('pan'), { cantidad: 9 });
    bien(await t.vm.verificarDisponibilidad());
    assert.deepEqual(await t.stocks(), STOCKS);
});

test('Altas y ediciones sin inventario no tocan las existencias congeladas', async () => {
    const t = await tienda({ ajustes: { llevarInventario: false } });
    const alta = bien(await t.pm.agregar({ nombre: 'Nuevo', precioVenta: 10, stock: 50, stockMinimo: 5 }));
    bien(await t.pm.importarLote([{ accion: 'crear', nombre: 'De paquete', precioVenta: 10, stock: 30 }]));
    bien(await t.pm.actualizar('pan', { nombre: 'Pan dulce', precioVenta: 9, stock: 77, stockMinimo: 8, esGranel: false }));
    await t.refrescar();
    const pan = await t.doc('productos/pan');
    assert.deepEqual([pan.nombre, pan.precioVenta, pan.stock, pan.stockMinimo], ['Pan dulce', 9, -4, undefined]);
    assert.equal((await t.doc(`productos/${alta.id}`)).stock, 0);
    assert.equal(t.pm.productos.find(p => p.nombre === 'De paquete').stock, 0);
    // De kilos a piezas, 2.5 ya no significa nada
    bien(await t.pm.actualizar('queso', { esGranel: false }));
    assert.equal((await t.doc('productos/queso')).stock, 0);
});

test('Lo que depende de las existencias se oculta y vuelve al reactivar', async () => {
    const t = await tienda({ ajustes: { llevarInventario: false } });
    const dash = new m.DashboardManager(t.vm, t.pm, { obtenerTodos: () => [], obtenerProveedoresHoy: () => [] });
    dash.productosManager = t.pm; dash.ventasManager = t.vm; dash.proveedoresManager = { obtenerTodos: () => [], obtenerProveedoresHoy: () => [] };
    const rep = new m.ReportesManager(t.vm, t.pedidos);
    rep.setProductosManager(t.pm);
    const reporte = rep.generarReporte('mensual');
    const cierre = () => new m.CierreManager({ ventas: t.vm, productos: t.pm, dashboard: dash }).generar(new Date());
    assert.equal(dash.obtenerPorPedir().total, 0);
    assert.equal(t.pm.obtenerPorConciliar().length, 0);
    assert.equal(rep.productosSinMovimiento(reporte), null);
    assert.equal(cierre().porPedir, null);
    assert.equal(t.pm.generarCSVInventario().replace(/^\uFEFF/, '').split('\r\n')[0], 'Clave,Nombre,Tipo,Costo,Precio de venta,Margen %');
    assert.match(t.pm.generarCSVInventario(true), /Existencias/, 'la copia antes de los ceros sí las lleva');
    assert.doesNotMatch(t.pm.generarArchivoAlmacen(), /stock|inventario/i);

    assert.equal(await t.conf.encenderConAnteriores(), true);
    assert.equal(dash.obtenerPorPedir().total, 1);
    assert.equal(t.pm.obtenerPorConciliar().length, 1);
    assert.equal(cierre().porPedir.total, 1);
    assert.match(t.pm.generarArchivoAlmacen(), /Valor de inventario/);
});

test('Traer las cantidades anteriores: vuelven tal cual y se descuentan de nuevo', async () => {
    const t = await tienda();
    await t.conf.apagarInventario();
    const venta = await t.vender('leche', 4);
    assert.equal(await t.conf.encenderConAnteriores(), true);
    assert.deepEqual(await t.stocks(), STOCKS);
    assert.equal(await t.conf.encenderConAnteriores(), false, 'dos veces no');
    assert.match(t.conf._motivoUltimoError, /ya estaba encendido/);
    await t.vender('leche', 2);
    bien(await t.vm.devolverVenta(venta.id, [{ indice: 0, cantidad: 1 }]));
    assert.equal((await t.stocks()).leche, 9);
});

test('Poner en ceros: pide el NIP siempre y, si se corta, solo queda terminar', async () => {
    const muchos = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`p${i}`, { clave: i + 1, nombre: `P${i}`, precioCompra: 1, precioVenta: 2, stock: i % 3 ? i : 0, esGranel: false }]));
    const t = await tienda({ productos: muchos, ajustes: { llevarInventario: false } });
    const pedidos = [];
    globalThis.appInstance.usuariosManager.asegurarAdministrador = async (accion, o) => { pedidos.push(o?.siempreNIP === true); return { ok: true }; };
    const original = m.StorageManager.runTransaction;
    let llamadas = 0;
    m.StorageManager.runTransaction = fn => (++llamadas === 2 ? Promise.reject(new Error('se fue la red')) : original.call(m.StorageManager, fn));
    try { assert.equal(await t.conf.encenderEnCeros(), false); } finally { m.StorageManager.runTransaction = original; }
    let ajuste = await t.doc('configuracion/ventas');
    assert.deepEqual([ajuste.llevarInventario, ajuste.cerosPendiente], [false, true], 'sigue apagado');
    const quedan = Object.values(await t.stocks()).filter(s => s !== 0).length;
    assert.ok(quedan > 0 && quedan < 600);
    await t.conf.cargarAjustesVenta();
    assert.equal(t.conf.cerosPendiente, true);
    assert.equal(await t.conf.encenderConAnteriores(), false);
    assert.match(t.conf._motivoUltimoError, /ya no se pueden traer/);

    assert.equal(await t.conf.encenderEnCeros(), true);
    ajuste = await t.doc('configuracion/ventas');
    assert.deepEqual([ajuste.llevarInventario, ajuste.cerosPendiente], [true, false]);
    assert.ok(Object.values(await t.stocks()).every(s => s === 0));
    assert.deepEqual(pedidos, [true, false, true]);
    assert.equal((await t.doc('productos/p5')).precioVenta, 2);
});

test('Una tienda sin productos también puede volver a encenderlo en ceros', async () => {
    const t = await tienda({ productos: {}, ajustes: { llevarInventario: false } });
    assert.equal(await t.conf.encenderEnCeros(), true);
    assert.equal((await t.doc('configuracion/ventas')).llevarInventario, true);
});

test('Solo un administrador con NIP vigente lo cambia', async () => {
    const t = await tienda({ claims: claimsDe({ perfilId: 'e', rol: 'empleado' }) });
    assert.equal(await t.conf.apagarInventario(), false, 'lo frenan las reglas');
    assert.match(t.conf._codigoUltimoError, /^CFG-004/);
    perfilEnUso({ id: 'e', rol: 'empleado' });
    assert.equal(await t.conf.apagarInventario(), false);
    assert.match(t.conf._motivoUltimoError, /Solo un administrador/);
    assert.equal((await t.doc('configuracion/ventas'))?.llevarInventario, undefined);
    assert.equal(t.conf.llevaInventario(), true);
});

test('Otro equipo: respeta el ajuste aunque no se haya enterado, y se entera sin recargar', async () => {
    const t = await tienda();
    await sembrar(entorno, db => db.doc(`users/${t.uid}/configuracion/ventas`).set({ llevarInventario: false }));
    assert.equal(t.conf.llevaInventario(), true, 'este equipo todavía no lo sabe');
    await t.vender('leche', 3);
    assert.deepEqual(await t.stocks(), STOCKS);
    let avisos = 0;
    globalThis.appInstance.alCambiarInventario = () => avisos++;
    t.conf.iniciarEscuchaAjustes();
    for (let i = 0; i < 50 && t.conf.llevaInventario(); i++) await new Promise(r => setTimeout(r, 50));
    t.conf.detenerEscuchaAjustes();
    assert.equal(t.conf.llevaInventario(), false);
    assert.equal(avisos, 1);
});

test('Venta sin internet: con el inventario apagado no descuenta al sincronizar', async () => {
    const red = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    for (const [llevar, esperado] of [[true, 8], [false, 10]]) {
        const t = await tienda({ ajustes: { llevarInventario: llevar } });
        Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
        try { assert.equal((await t.vender('leche', 2)).sinConexion, true); } finally { Object.defineProperty(globalThis, 'navigator', red); }
        for (let i = 0; i < 50 && (await t.lista('ventas')).length === 0; i++) await new Promise(r => setTimeout(r, 50));
        await t.db.waitForPendingWrites();
        assert.equal((await t.stocks()).leche, esperado);
    }
});
