// modulos.test.mjs - Los módulos REALES del navegador (public/js/modules)
// contra el emulador de Firestore con las reglas reales. Comprueban que cada
// proceso deja la base consistente (venta + stock + ticket + auditoría juntos)
// y que las reglas endurecidas por la auditoría no rompen los flujos normales.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo, perfilEnUso, modulo
} from './entorno.mjs';

let entorno, VentasManager, AuditoriaManager, CajaManager, ClientesManager, GastosManager,
    ProductosManager, resumirVentas;

before(async () => {
    entorno = await crearEntorno();
    ({ VentasManager } = await modulo('ventas.js'));
    ({ AuditoriaManager } = await modulo('auditoria.js'));
    ({ CajaManager } = await modulo('caja.js'));
    ({ ClientesManager } = await modulo('clientes.js'));
    ({ GastosManager } = await modulo('gastos.js'));
    ({ ProductosManager } = await modulo('productos.js'));
    ({ resumirVentas } = await modulo('totales.js'));
});
after(async () => { await entorno?.cleanup(); });
beforeEach(() => {
    globalThis.localStorage.clear();
    globalThis.__avisos = [];
    delete globalThis.configuracionManager;
    perfilEnUso();
});

/** Productos de prueba en el servidor y un catálogo local equivalente */
async function prepararCuenta({ claims = claimsDe(), productos = {} } = {}) {
    const uid = uidNuevo();
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}`).set({ accesoTotal: true });
        for (const [id, p] of Object.entries(productos)) await db.doc(`users/${uid}/productos/${id}`).set(p);
    });
    const db = usarCuenta(entorno, uid, claims);
    const catalogo = Object.entries(productos).map(([id, p]) => ({ ...p, id }));
    const productosLocal = {
        obtenerPorId: id => catalogo.find(p => p.id === id) || null,
        obtenerPorClave: clave => catalogo.find(p => p.clave === Number(clave)) || null,
        buscarSugerencias: () => []
    };
    return { uid, db, catalogo, productosLocal };
}

function ventasDe(productosLocal) {
    const vm = new VentasManager();
    const aud = new AuditoriaManager();
    vm.setAuditoriaManager(aud);
    vm.setProductosManager(productosLocal);
    return vm;
}

const leer = async (db, ruta) => (await db.doc(ruta).get()).data();
const contar = async (db, ruta) => (await db.collection(ruta).get()).size;

const LECHE = { clave: 7501, nombre: 'Leche', precioVenta: 25, precioCompra: 18, stock: 10, esGranel: false };
const QUESO = { clave: 7502, nombre: 'Queso', precioVenta: 200, precioCompra: 120, stock: 2, esGranel: true };

// ─── Venta en línea ──────────────────────────────────────────────────────
test('venta en efectivo: guarda venta, descuenta stock, numera ticket y audita en una sola operación', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({ productos: { leche: LECHE, queso: QUESO } });
    const vm = ventasDe(productosLocal);
    assert.equal(vm.agregarItemVenta(catalogo[0], 3).success, true);
    assert.equal(vm.agregarItemGranel(catalogo[1], 250, 50).success, true);
    assert.equal(vm.calcularTotal(), 125);

    const r = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 200 });
    assert.equal(r.success, true, r.message);
    assert.equal(r.ticket, '1');
    assert.equal(r.venta.cambio, 75);

    const venta = await leer(db, `users/${uid}/ventas/${r.venta.id}`);
    assert.equal(venta.total, 125);
    assert.equal(venta.numeroTicket, 1);
    assert.equal((await leer(db, `users/${uid}/productos/leche`)).stock, 7);
    assert.equal((await leer(db, `users/${uid}/productos/queso`)).stock, 1.75);
    assert.equal((await leer(db, `users/${uid}/contadores/ventas`)).ultimoTicket, 1);
    assert.equal(await contar(db, `users/${uid}/auditoria`), 1);
    assert.equal(vm.obtenerVentaActual().length, 0, 'el carrito se vacía');
});

test('reintentar el mismo cobro (corte de red) no duplica la venta ni descuenta dos veces', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({ productos: { leche: LECHE } });
    const vm = ventasDe(productosLocal);
    vm.agregarItemVenta(catalogo[0], 2);
    const idReservado = vm.nuevoIdOperacion();
    vm._ventaPendienteId = idReservado;
    const items = vm.obtenerVentaActual().map(i => ({ ...i, producto: { ...i.producto } }));

    const primera = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 50 });
    assert.equal(primera.success, true);
    // Mismo carrito y mismo id: lo que pasaría si la respuesta se perdió y el cajero reintenta
    vm.ventaActual = items;
    vm._ventaPendienteId = idReservado;
    const segunda = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 50 });
    assert.equal(segunda.success, true);
    assert.equal(segunda.venta.id, primera.venta.id);
    assert.equal(await contar(db, `users/${uid}/ventas`), 1);
    assert.equal((await leer(db, `users/${uid}/productos/leche`)).stock, 8);
});

test('sin existencias y con «vender sin existencias» apagado: no se escribe nada', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({ productos: { leche: { ...LECHE, stock: 1 } } });
    globalThis.configuracionManager = { permitirVentaSinExistencias: () => false };
    const vm = ventasDe(productosLocal);
    vm.ventaActual = [{ producto: { ...catalogo[0] }, cantidad: 3, subtotal: 75, esGranel: false }];
    const r = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 100 });
    assert.equal(r.success, false);
    assert.match(r.message, /Stock insuficiente/);
    assert.equal(await contar(db, `users/${uid}/ventas`), 0);
    assert.equal(await contar(db, `users/${uid}/auditoria`), 0);
    assert.equal((await leer(db, `users/${uid}/productos/leche`)).stock, 1);
    assert.equal(vm.obtenerVentaActual().length, 1, 'el carrito se conserva');
});

test('pago insuficiente y fiado sin cliente se rechazan antes de tocar la base', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({ productos: { leche: LECHE } });
    const vm = ventasDe(productosLocal);
    vm.agregarItemVenta(catalogo[0], 2);
    assert.equal((await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 10 })).success, false);
    assert.equal((await vm.finalizarVenta({ metodoPago: 'fiado' })).success, false);
    assert.equal((await vm.finalizarVenta({ metodoPago: 'cheque' })).success, false);
    assert.equal(await contar(db, `users/${uid}/ventas`), 0);
});

// ─── Devoluciones (con la regla A-05 activa) ─────────────────────────────
test('devolución parcial: repone stock, numera ticket y no permite devolver de más', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({
        claims: claimsDe({ perfilId: 'emp1', rol: 'empleado', editar: false, eliminar: false }),
        productos: { leche: LECHE }
    });
    perfilEnUso({ id: 'emp1', nombre: 'Cajero', rol: 'empleado' });
    const vm = ventasDe(productosLocal);
    vm.agregarItemVenta(catalogo[0], 4);
    const venta = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 100 });
    assert.equal(venta.success, true);

    const d1 = await vm.devolverVenta(venta.venta.id, [{ indice: 0, cantidad: 3 }], { idOperacion: vm.nuevoIdOperacion() });
    assert.equal(d1.success, true, d1.message);
    assert.equal(d1.devolucion.total, -75);
    assert.equal((await leer(db, `users/${uid}/productos/leche`)).stock, 9);
    assert.equal((await leer(db, `users/${uid}/devolucionesVenta/${venta.venta.id}`)).totalDevuelto, 75);

    const d2 = await vm.devolverVenta(venta.venta.id, [{ indice: 0, cantidad: 2 }], { idOperacion: vm.nuevoIdOperacion() });
    assert.equal(d2.success, false);
    assert.match(d2.message, /solo se pueden devolver 1/);

    const d3 = await vm.devolverVenta(venta.venta.id, [{ indice: 0, cantidad: 1 }], { idOperacion: vm.nuevoIdOperacion() });
    assert.equal(d3.success, true, d3.message);
    assert.equal((await leer(db, `users/${uid}/devolucionesVenta/${venta.venta.id}`)).totalDevuelto, 100);
    assert.equal((await leer(db, `users/${uid}/contadores/ventas`)).ultimoTicket, 3);
});

test('repetir la misma devolución (mismo id de operación) no la duplica', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({ productos: { leche: LECHE } });
    const vm = ventasDe(productosLocal);
    vm.agregarItemVenta(catalogo[0], 2);
    const venta = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 50 });
    const idOp = vm.nuevoIdOperacion();
    const a = await vm.devolverVenta(venta.venta.id, [{ indice: 0, cantidad: 1 }], { idOperacion: idOp });
    const b = await vm.devolverVenta(venta.venta.id, [{ indice: 0, cantidad: 1 }], { idOperacion: idOp });
    assert.equal(a.success, true);
    assert.equal(b.success, true);
    assert.equal(await contar(db, `users/${uid}/ventas`), 2);
    assert.equal((await leer(db, `users/${uid}/productos/leche`)).stock, 9);
});

// ─── Caja (con la regla A-03 activa) ─────────────────────────────────────
test('corte de caja: esperado = fondo + efectivo − cambio − devoluciones − gastos − retiros + abonos', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({
        claims: claimsDe({ perfilId: 'emp1', rol: 'empleado', editar: false, eliminar: false }),
        productos: { leche: LECHE }
    });
    perfilEnUso({ id: 'emp1', nombre: 'Cajero', rol: 'empleado' });
    const vm = ventasDe(productosLocal);
    const aud = vm._auditoria;
    const gastos = new GastosManager(); gastos.setAuditoriaManager(aud);
    const clientes = new ClientesManager(); clientes.setAuditoriaManager(aud); clientes.setVentasManager(vm);
    const caja = new CajaManager();
    caja.setAuditoriaManager(aud); caja.setVentasManager(vm); caja.setGastosManager(gastos); caja.setClientesManager(clientes);

    const abierta = await caja.abrir({ fondo: 500 });
    assert.equal(abierta.success, true, abierta.message);
    caja.turnos = [{ ...(await leer(db, `users/${uid}/turnosCaja/${abierta.id}`)), id: abierta.id }];
    const apertura = new Date(caja.turnos[0].apertura);

    vm.agregarItemVenta(catalogo[0], 4);                                   // $100
    const venta = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 200 });
    const dev = await vm.devolverVenta(venta.venta.id, [{ indice: 0, cantidad: 1 }], { idOperacion: vm.nuevoIdOperacion() });
    assert.equal(dev.success, true, dev.message);
    assert.equal((await gastos.agregar({ monto: 30, concepto: 'Hielo' })).success, true);

    const despues = new Date(apertura.getTime() + 1);
    const enFecha = (v) => ({ ...v, fecha: despues.toISOString() });
    vm.ventas = [enFecha({ ...venta.venta }), enFecha({ ...dev.devolucion })];
    gastos.gastos = (await db.collection(`users/${uid}/gastos`).get()).docs.map(d => enFecha({ ...d.data(), id: d.id }));

    const retiro = await caja.registrarRetiro(abierta.id, 100, 'Depósito');
    assert.equal(retiro.success, true, retiro.message);
    caja.retiros = (await db.collection(`users/${uid}/retirosCaja`).get()).docs.map(d => enFecha({ ...d.data(), id: d.id }));

    // 500 + 200 − 100 (cambio) − 25 (devolución) − 30 (gasto) − 100 (retiro) = 445
    const cierre = await caja.cerrar(abierta.id, 440);
    assert.equal(cierre.success, true, cierre.message);
    assert.equal(cierre.corte.esperado, 445);
    assert.equal(cierre.corte.diferencia, -5);
    const guardado = await leer(db, `users/${uid}/turnosCaja/${abierta.id}`);
    assert.equal(guardado.estado, 'cerrado');
    assert.equal(guardado.diferencia, -5);

    // El corte cerrado ya no se puede maquillar (A-03)
    await assert.rejects(db.doc(`users/${uid}/turnosCaja/${abierta.id}`).update({ diferencia: 0 }));
});

// ─── Clientes y fiado ────────────────────────────────────────────────────
test('fiado y abonos: el saldo sale de los registros y no admite abonos de más', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({ productos: { leche: LECHE } });
    const vm = ventasDe(productosLocal);
    const clientes = new ClientesManager(); clientes.setAuditoriaManager(vm._auditoria); clientes.setVentasManager(vm);
    const alta = await clientes.crear({ nombre: 'Doña Rosa' });
    assert.equal(alta.success, true);
    clientes.clientes = [{ ...alta.cliente }];
    assert.equal((await clientes.crear({ nombre: 'doña rosa' })).duplicado, true);

    vm.agregarItemVenta(catalogo[0], 2);
    const fiado = await vm.finalizarVenta({ metodoPago: 'fiado', cliente: alta.cliente });
    assert.equal(fiado.success, true, fiado.message);
    vm.ventasFiado = [{ ...fiado.venta }];
    assert.equal(clientes.saldoDe(alta.cliente.id), 50);

    assert.equal((await clientes.registrarAbono(alta.cliente.id, 80)).success, false);
    const abono = await clientes.registrarAbono(alta.cliente.id, 20);
    assert.equal(abono.success, true);
    clientes.abonos = (await db.collection(`users/${uid}/abonosCliente`).get()).docs.map(d => ({ ...d.data(), id: d.id }));
    assert.equal(clientes.saldoDe(alta.cliente.id), 30);
    const borrar = await clientes.eliminar(alta.cliente.id);
    assert.equal(borrar.success, false, 'no se borra un cliente que debe');
});

// ─── Inventario: códigos y contadores (regla A-04 activa) ────────────────
test('alta de productos con código automático: el contador avanza y no repite claves', async () => {
    const { uid, db } = await prepararCuenta();
    const pm = new ProductosManager();
    pm.setAuditoriaManager?.(new AuditoriaManager());
    const a = await pm.agregar({ nombre: 'Pan', precioVenta: '5', precioCompra: '3', stock: '10' });
    const b = await pm.agregar({ nombre: 'Café', precioVenta: '50', precioCompra: '30', stock: '4' });
    assert.equal(a.success, true, a.message);
    assert.equal(b.success, true, b.message);
    assert.notEqual(a.clave, b.clave);
    assert.equal((await leer(db, `users/${uid}/clavesProducto/${b.clave}`)).productoId, b.id);
    const codigos = await pm.reservarCodigos(3);
    assert.equal(codigos.success, true, codigos.message);
    assert.equal(new Set(codigos.codigos).size, 3);
});

// ─── A-02: venta sin conexión rechazada al sincronizar ───────────────────
test('A-02: una venta sin conexión que el servidor rechaza conserva su detalle y vuelve al carrito', async () => {
    // El producto existe en el catálogo del dispositivo pero ya se borró en el servidor
    const { uid, db, productosLocal } = await prepararCuenta();
    const fantasma = { ...LECHE, id: 'borrado' };
    productosLocal.obtenerPorId = id => (id === 'borrado' ? fantasma : null);
    productosLocal.obtenerPorClave = () => fantasma;
    const vm = ventasDe(productosLocal);
    vm.agregarItemVenta(fantasma, 2);

    const red = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    let r;
    try { r = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 50 }); }
    finally { Object.defineProperty(globalThis, 'navigator', { value: red, configurable: true }); }
    assert.equal(r.success, true);
    assert.equal(r.sinConexion, true);

    // Esperar a que el lote llegue al servidor y sea rechazado
    for (let i = 0; i < 50 && globalThis.__avisos.length === 0; i++) await new Promise(res => setTimeout(res, 100));
    assert.equal(globalThis.__avisos.length, 1, 'se avisa una vez');
    const [pendiente] = globalThis.__avisos[0];
    assert.equal(pendiente.venta.items.length, 1, 'el aviso trae el detalle de la venta');
    assert.equal(pendiente.total, 50);
    assert.equal(await contar(db, `users/${uid}/ventas`), 0, 'la venta no llegó (lote atómico)');

    assert.equal(vm.obtenerVentasRechazadas().length, 1);
    const devuelta = vm.restaurarVentaRechazada(pendiente.id);
    assert.equal(devuelta.success, true, devuelta.message);
    assert.equal(devuelta.destino, 'carrito');
    assert.equal(vm.obtenerVentaActual()[0].cantidad, 2);
    assert.equal(vm.obtenerVentasRechazadas().length, 0);
});

// ─── A-01: cobro con tarjeta en curso sobrevive a la recarga ─────────────
test('A-01: el cobro con tarjeta en curso se guarda con el carrito y lo bloquea al recargar', async () => {
    const { catalogo, productosLocal } = await prepararCuenta({ productos: { leche: LECHE } });
    const vm = ventasDe(productosLocal);
    vm.agregarItemVenta(catalogo[0], 2);
    vm.bloquearPorCobro(true);
    vm.registrarCobroTarjeta({ orderId: 'ORD123', terminal: { id: 't1', terminalId: 'PAX_1', nombre: 'Caja 1' }, total: 50 });

    // "Recarga": un gestor nuevo lee lo guardado en el dispositivo
    const otra = ventasDe(productosLocal);
    assert.equal(otra.restaurarCarrito(), 1);
    assert.equal(otra.cobroTarjetaPendiente().orderId, 'ORD123');
    assert.equal(otra.carritoBloqueado(), true, 'no se puede cambiar lo que la terminal puede estar cobrando');
    assert.equal(otra.agregarItemVenta(catalogo[0], 1).success, false);

    otra.olvidarCobroTarjeta();
    otra.bloquearPorCobro(false);
    const tercera = ventasDe(productosLocal);
    tercera.restaurarCarrito();
    assert.equal(tercera.cobroTarjetaPendiente(), null);
    assert.equal(tercera.carritoBloqueado(), false);
});

test('A-01: tras recargar, registrar el pago aprobado no duplica la venta si ya se había guardado', async () => {
    const { uid, db, catalogo, productosLocal } = await prepararCuenta({ productos: { leche: LECHE } });
    const vm = ventasDe(productosLocal);
    vm.agregarItemVenta(catalogo[0], 2);
    vm.registrarCobroTarjeta({ orderId: 'ORD9', terminal: { terminalId: 'PAX' }, total: 50 });
    const items = vm.obtenerVentaActual().map(i => ({ ...i, producto: { ...i.producto } }));
    vm._ventaPendienteId = vm.nuevoIdOperacion();
    const id = vm._ventaPendienteId;
    const opciones = { metodoPago: 'tarjeta', cobroConfirmado: true, infoTarjeta: { orderId: 'ORD9', montoCobrado: 50, terminalNombre: 'Caja' } };
    assert.equal((await vm.finalizarVenta(opciones)).success, true);
    assert.equal(vm.cobroTarjetaPendiente(), null, 'guardar la venta olvida el cobro');

    // El navegador se cerró antes de vaciar el carrito: se repite con el mismo id
    vm.ventaActual = items; vm._ventaPendienteId = id;
    assert.equal((await vm.finalizarVenta(opciones)).success, true);
    assert.equal(await contar(db, `users/${uid}/ventas`), 1);
    assert.equal((await leer(db, `users/${uid}/productos/leche`)).stock, 8);
});

// ─── Totales diarios ─────────────────────────────────────────────────────
test('resumen diario: devoluciones restan, el fiado no es dinero y el cambio sale aparte', () => {
    const r = resumirVentas([
        { total: 100, metodoPago: 'efectivo', pago: 200, cambio: 100, items: [{ producto: { precioCompra: 6 }, cantidad: 10 }] },
        { total: 50, metodoPago: 'tarjeta', items: [] },
        { total: 30, metodoPago: 'fiado', items: [] },
        { tipo: 'devolucion', total: -20, metodoPago: 'efectivo', pago: -20, cambio: 0, items: [{ producto: { precioCompra: 6 }, cantidad: 2 }] }
    ]);
    assert.equal(r.tickets, 3);
    assert.equal(r.devoluciones, 1);
    assert.equal(r.totalVentas, 160);
    assert.equal(r.totalDevoluciones, 20);
    assert.equal(r.totalFiado, 30);
    assert.equal(r.totalCostos, 48);
    assert.equal(r.entradasVentas, 230);
    assert.equal(r.salidasCambio, 100);
});

// ─── A-09: editar un producto a granel antiguo sin permiso de precios ────
test('A-09: un perfil sin permiso de precios puede renombrar un producto a granel antiguo', async () => {
    const antiguo = { ...QUESO, precioKilo: 180 };   // precioKilo desfasado de precioVenta (datos viejos)
    const { uid, db } = await prepararCuenta({
        claims: claimsDe({ perfilId: 'emp1', rol: 'empleado', editar: false, eliminar: false }),
        productos: { queso: antiguo }
    });
    perfilEnUso({ id: 'emp1', nombre: 'Cajero', rol: 'empleado' });
    const pm = new ProductosManager();
    pm.setAuditoriaManager(new AuditoriaManager());
    const r = await pm.actualizar('queso', { nombre: 'Queso añejo' }, { ...antiguo, id: 'queso' });
    assert.equal(r.success, true, r.message);
    const guardado = await leer(db, `users/${uid}/productos/queso`);
    assert.equal(guardado.nombre, 'Queso añejo');
    assert.equal(guardado.precioKilo, 180, 'no se tocó ningún precio');
});

// ─── CFG-001: los ajustes de venta auditables tienen su tipo en el catálogo ──
// Activar "Fiado a clientes" o "Exigir caja abierta" llamaba a la auditoría con
// un tipo (CONFIG_FIADO / CONFIG_EXIGIR_CAJA) que no estaba en TIPOS_OPERACION:
// prepararRegistro lanzaba y el guardado fallaba con CFG-001-E.
test('CFG-001: los tipos de auditoría de fiado y exigir caja existen', () => {
    const aud = new AuditoriaManager();
    for (const tipo of ['CONFIG_FIADO', 'CONFIG_EXIGIR_CAJA', 'CONFIG_VENTA_SIN_EXISTENCIAS']) {
        const r = aud.prepararRegistro(tipo, { accion: 'prueba' });
        assert.equal(r.tipo, tipo);
        assert.equal(r.categoria, 'Configuración');
        assert.ok(r.label && r.label.length > 0, `falta label de ${tipo}`);
    }
    // El guardia sigue rechazando un tipo inventado.
    assert.throws(() => aud.prepararRegistro('TIPO_INVENTADO'), /desconocido/);
});

// ─── V 1.4: editar granel en la venta, saldo tras fiar y códigos de error ──
test('V 1.4: los gramos o el precio de un granel se corrigen sin quitarlo de la venta', async () => {
    const { catalogo, productosLocal } = await prepararCuenta({ productos: { queso: QUESO } });
    globalThis.configuracionManager = { permitirVentaSinExistencias: () => false };
    const vm = ventasDe(productosLocal);
    assert.equal(vm.agregarConValidacion(catalogo[0], { gramos: 500 }).success, true);
    assert.equal(vm.calcularTotal(), 100);

    let r = vm.editarItemGranel(0, { gramos: 250 });
    assert.equal(r.success, true, r.message);
    assert.equal(vm.obtenerVentaActual()[0].gramos, 250);
    assert.equal(vm.calcularTotal(), 50);
    assert.equal(vm.obtenerVentaActual()[0].costoGranel, 30);

    r = vm.editarItemGranel(0, { precio: 80 });          // solo precio: los gramos se calculan
    assert.equal(r.success, true, r.message);
    assert.equal(vm.obtenerVentaActual()[0].gramos, 400);
    assert.equal(vm.calcularTotal(), 80);

    r = vm.editarItemGranel(0, { gramos: 3000 });        // hay 2 kg
    assert.equal(r.success, false);
    assert.equal(vm.obtenerVentaActual()[0].gramos, 400, 'el renglón no cambia si no alcanza');
    assert.equal(vm.obtenerVentaActual().length, 1);
});

test('V 1.4: el aviso tras fiar a un cliente nuevo muestra lo que acaba de deber, sin contarlo dos veces', async () => {
    const lista = [];
    const cm = new ClientesManager();
    cm.setVentasManager({ obtenerFiado: () => lista, obtenerTodas: () => lista });
    const venta = { id: 'v1', total: 35.5, metodoPago: 'fiado', cliente: { id: 'c1', nombre: 'Ana' } };
    assert.equal(cm.saldoTrasVenta('c1', venta), 35.5, 'la escucha todavía no trae la venta');
    lista.push(venta);
    assert.equal(cm.saldoTrasVenta('c1', venta), 35.5, 'ya llegó: no se suma de nuevo');
    lista.push({ id: 'v0', total: 100, metodoPago: 'fiado', cliente: { id: 'c1' } });
    assert.equal(cm.saldoTrasVenta('c1', venta), 135.5, 'saldo anterior + nueva venta');
});

test('V 1.4: los errores técnicos salen con código de operación y causa', async () => {
    const { codigoCompleto, conCodigo, CODIGOS, CAUSAS } = await modulo('errores.js');
    assert.equal(codigoCompleto('CAJ-001', { code: 'unavailable' }), 'CAJ-001-R');
    assert.equal(codigoCompleto('PRD-002', { code: 'permission-denied' }), 'PRD-002-P');
    assert.equal(codigoCompleto('MP-500', { status: 502 }), 'MP-500-S');
    assert.equal(codigoCompleto('NO-EXISTE', new Error('x')), 'GEN-002-E');
    assert.equal(conCodigo('No se pudo abrir la caja', 'CAJ-001-R'), 'No se pudo abrir la caja. (Código CAJ-001-R)');
    assert.ok(Object.keys(CODIGOS).every(c => /^[A-Z]{2,3}-\d{3}$/.test(c)));
    assert.ok(Object.keys(CAUSAS).every(c => /^[A-Z]$/.test(c)));
    const { CajaManager: Caja } = await modulo('caja.js');
    assert.ok(Caja, 'los módulos que usan errores.js cargan');
});
