// reglas.test.mjs - firestore.rules contra el emulador.
// Cada bloque "Hallazgo …" prueba una protección que el informe de auditoría
// pide; con las reglas anteriores a la auditoría esas pruebas FALLAN.

import { test, before, after } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo } from './entorno.mjs';

let entorno;
before(async () => { entorno = await crearEntorno(); });
after(async () => { await entorno?.cleanup(); });

const marca = () => firebase.firestore.FieldValue.serverTimestamp();
/** Lo que lleva toda venta: la hora del equipo y la del servidor */
const ahora = () => ({ fecha: new Date().toISOString(), createdAt: marca() });
const diasAtras = (n) => new Date(Date.now() - n * 864e5).toISOString();
const empleado = () => claimsDe({ perfilId: 'emp1', rol: 'empleado', editar: false, eliminar: false, proveedores: false,
    anular: false, crear: false, recibir: false, provCrear: false, provEditar: false, pedidos: false, colores: false });
/** Un empleado con solo los permisos dados */
const empleadoCon = (permisos) => ({ ...empleado(), ...permisos });

// ─── Aislamiento entre cuentas ───────────────────────────────────────────
test('una cuenta no puede leer ni escribir los datos de otra', async () => {
    const a = uidNuevo('a'), b = uidNuevo('b');
    await sembrar(entorno, db => db.doc(`users/${a}/productos/p1`).set({ nombre: 'Leche', stock: 5 }));
    const dbB = usarCuenta(entorno, b);
    await assertFails(dbB.doc(`users/${a}/productos/p1`).get());
    await assertFails(dbB.doc(`users/${a}/ventas/v1`).set({ total: 1 }));
    const anon = entorno.unauthenticatedContext().firestore();
    await assertFails(anon.doc(`users/${a}/productos/p1`).get());
});

// ─── Plan de la cuenta ───────────────────────────────────────────────────
test('la app solo crea la cuenta como Básico y no puede subirse a Pro', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid);
    await assertFails(db.doc(`users/${uid}`).set({ accesoTotal: true }));
    await assertFails(db.doc(`users/${uid}`).set({ accesoTotal: false, licenciaCompleta: true }));
    await assertFails(db.doc(`users/${uid}`).set({ accesoTotal: false, usuariosExtra: 5 }));
    await assertSucceeds(db.doc(`users/${uid}`).set({ accesoTotal: false, creadoEn: marca() }));
    await assertFails(db.doc(`users/${uid}`).update({ accesoTotal: true }));
    await assertFails(db.doc(`users/${uid}`).update({ licenciaCompleta: true }));
    await assertFails(db.doc(`users/${uid}`).update({ usuariosExtra: 5 }));
    await assertFails(db.doc(`users/${uid}`).delete());
});

// ─── Historial: ventas y auditoría solo se agregan ────────────────────────
test('ventas y auditoría: se crean, nunca se modifican ni se borran', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, claimsDe());
    const venta = db.doc(`users/${uid}/ventas/v1`);
    await assertSucceeds(venta.set({ ...ahora(), total: 10, metodoPago: 'efectivo', pago: 10, cambio: 0, items: [{ clave: '1', cantidad: 1 }] }));
    // V-02: una venta sin productos (items vacío) se rechaza
    await assertFails(db.doc(`users/${uid}/ventas/vacia`).set({ ...ahora(), total: 10, metodoPago: 'efectivo', pago: 10, cambio: 0, items: [] }));
    await assertFails(venta.update({ total: 1 }));
    await assertFails(venta.delete());
    const aud = db.doc(`users/${uid}/auditoria/a1`);
    await assertSucceeds(aud.set({ tipo: 'X', usuario: { id: 'principal' }, createdAt: marca() }));
    await assertFails(aud.update({ tipo: 'Y' }));
    await assertFails(aud.delete());
});

// ─── Productos ───────────────────────────────────────────────────────────
test('productos: cualquier perfil mueve stock; precios y borrar exigen el permiso verificado', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}/productos/p1`).set({ nombre: 'Pan', stock: 5, precioVenta: 10, precioCompra: 6 }));
    const emp = usarCuenta(entorno, uid, empleado());
    await assertSucceeds(emp.doc(`users/${uid}/productos/p1`).update({ stock: 4 }));
    await assertFails(emp.doc(`users/${uid}/productos/p1`).update({ precioVenta: 1 }));
    await assertFails(emp.doc(`users/${uid}/productos/p1`).delete());
    const sinClaims = usarCuenta(entorno, uid);
    await assertFails(sinClaims.doc(`users/${uid}/productos/p1`).update({ precioCompra: 1 }));
    const admin = usarCuenta(entorno, uid, claimsDe());
    await assertSucceeds(admin.doc(`users/${uid}/productos/p1`).update({ precioVenta: 12 }));
    const vencido = usarCuenta(entorno, uid, claimsDe({ horas: -1 }));
    await assertFails(vencido.doc(`users/${uid}/productos/p1`).update({ precioVenta: 13 }));
    await assertSucceeds(admin.doc(`users/${uid}/productos/p1`).delete());
});

// ─── Perfiles y NIP ──────────────────────────────────────────────────────
test('perfiles: el principal se crea una vez; el NIP nunca se guarda ni se lee', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid);
    await assertFails(db.doc(`users/${uid}/perfiles/principal`).set({ nombre: 'Yo', nip: '1234' }));
    await assertSucceeds(db.doc(`users/${uid}/perfiles/principal`).set({ nombre: 'Yo', esPrincipal: true, rol: 'administrador' }));
    await assertFails(db.doc(`users/${uid}/perfiles/principal`).set({ nombre: 'Otra vez' }));
    await assertFails(db.doc(`users/${uid}/perfiles/emp1`).set({ nombre: 'Empleado', rol: 'administrador' }));
    const emp = usarCuenta(entorno, uid, empleado());
    await assertFails(emp.doc(`users/${uid}/perfiles/principal`).update({ rol: 'empleado' }));
    await assertFails(emp.doc(`users/${uid}/seguridad/principal`).get());
    const admin = usarCuenta(entorno, uid, claimsDe());
    await assertFails(admin.doc(`users/${uid}/seguridad/principal`).get());
    await assertFails(admin.doc(`users/${uid}/perfiles/principal`).update({ esPrincipal: false }));
    await assertFails(admin.doc(`users/${uid}/perfiles/principal`).delete());
});

// ─── Gastos, abonos y retiros: solo se anulan ────────────────────────────
test('gastos: se anulan con el permiso verificado; no se editan ni se borran', async () => {
    const uid = uidNuevo();
    const emp = usarCuenta(entorno, uid, empleado());
    const g = emp.doc(`users/${uid}/gastos/g1`);
    await assertSucceeds(g.set({ monto: 50, concepto: 'Luz', anulado: false }));
    await assertFails(g.update({ monto: 5 }));
    await assertFails(g.update({ anulado: true, anuladoEn: 'x' }));
    await assertFails(g.delete());
    const admin = usarCuenta(entorno, uid, claimsDe());
    await assertFails(admin.doc(`users/${uid}/gastos/g1`).update({ anulado: true, monto: 0 }));
    await assertSucceeds(admin.doc(`users/${uid}/gastos/g1`).update({ anulado: true, anuladoEn: 'x', anuladoPor: { id: 'principal' } }));
    await assertFails(admin.doc(`users/${uid}/gastos/g1`).update({ anulado: false, anuladoEn: 'y' }));
});

// ─── Totales diarios ─────────────────────────────────────────────────────
test('totales diarios: se crean con su día; corregirlos es del administrador', async () => {
    const uid = uidNuevo();
    const emp = usarCuenta(entorno, uid, empleado());
    await assertFails(emp.doc(`users/${uid}/totalesDiarios/2026-01-01`).set({ dia: '2026-01-02' }));
    await assertSucceeds(emp.doc(`users/${uid}/totalesDiarios/2026-01-01`).set({ dia: '2026-01-01', totalVentas: 10 }));
    await assertFails(emp.doc(`users/${uid}/totalesDiarios/2026-01-01`).set({ dia: '2026-01-01', totalVentas: 0 }));
    const admin = usarCuenta(entorno, uid, claimsDe());
    await assertSucceeds(admin.doc(`users/${uid}/totalesDiarios/2026-01-01`).set({ dia: '2026-01-01', totalVentas: 11 }));
});

test('Licencia completa: crea pedidos y proveedores aunque accesoTotal sea false', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, d => d.doc(`users/${uid}`).set({ accesoTotal: false, licenciaCompleta: true }));
    const db = usarCuenta(entorno, uid, claimsDe());
    await assertSucceeds(db.doc(`users/${uid}/pedidos/x`).set({ completado: false }));
    await assertSucceeds(db.doc(`users/${uid}/proveedores/p`).set({ nombre: 'Bimbo' }));
    await sembrar(entorno, d => d.doc(`users/${uid}`).set({ accesoTotal: false, licenciaCompleta: false }));
    await assertFails(db.doc(`users/${uid}/pedidos/y`).set({ completado: false }));
});

// ─── Pedidos ─────────────────────────────────────────────────────────────
test('pedidos: Básico no crea; uno recibido ya no se modifica', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}`).set({ accesoTotal: false }));
    const db = usarCuenta(entorno, uid, claimsDe());
    await assertFails(db.doc(`users/${uid}/pedidos/x`).set({ completado: false }));
    await sembrar(entorno, d => d.doc(`users/${uid}`).set({ accesoTotal: true }));
    await assertSucceeds(db.doc(`users/${uid}/pedidos/x`).set({ completado: false }));
    await assertSucceeds(db.doc(`users/${uid}/pedidos/x`).update({ completado: true }));
    await assertFails(db.doc(`users/${uid}/pedidos/x`).update({ total: 0 }));
    await assertFails(db.doc(`users/${uid}/pedidos/x`).delete());
});

// ─── Mercado Pago: lo escribe solo el servidor ───────────────────────────
test('Mercado Pago: tokens cerrados; cada quien lee solo sus órdenes', async () => {
    const a = uidNuevo('a'), b = uidNuevo('b');
    await sembrar(entorno, db => db.doc('mpOrdenes/o1').set({ uid: a, status: 'processed' }));
    await assertSucceeds(usarCuenta(entorno, a).doc('mpOrdenes/o1').get());
    await assertFails(usarCuenta(entorno, b).doc('mpOrdenes/o1').get());
    await assertFails(usarCuenta(entorno, a).doc('mpOrdenes/o1').update({ status: 'x' }));
    await assertFails(usarCuenta(entorno, a).doc(`mpConexiones/${a}`).get());
    await assertFails(usarCuenta(entorno, a).doc(`users/${a}/mercadoPago/conexion`).set({ x: 1 }));
    const db = usarCuenta(entorno, a);
    await assertSucceeds(db.collection(`users/${a}/mpRegistro`).add({ en: 1, etapa: 'x', nivel: 'info', mensaje: 'ok', origen: 'app' }));
    await assertFails(db.collection(`users/${a}/mpRegistro`).add({ en: 1, nivel: 'info', mensaje: 'x', origen: 'servidor' }));
});

// ═══ Hallazgos de la auditoría (fallan con las reglas anteriores) ═════════

test('Hallazgo A-03: un corte de caja cerrado no se modifica ni se borra', async () => {
    const uid = uidNuevo();
    const emp = usarCuenta(entorno, uid, empleado());
    const t = emp.doc(`users/${uid}/turnosCaja/t1`);
    await assertFails(t.set({ estado: 'cerrado', fondo: 0 }));                 // no nace cerrado
    await assertSucceeds(t.set({ estado: 'abierto', fondo: 500 }));
    await assertSucceeds(t.update({ estado: 'cerrado', contado: 480, esperado: 500, diferencia: -20 }));
    await assertFails(t.update({ diferencia: 0, contado: 500 }));              // maquillar el faltante
    await assertFails(t.update({ estado: 'abierto' }));
    await assertFails(t.delete());
});

test('Hallazgo A-04: el contador de tickets no puede retroceder ni borrarse', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, empleado());
    const c = db.doc(`users/${uid}/contadores/ventas`);
    await assertSucceeds(c.set({ ultimoTicket: 10 }, { merge: true }));
    await assertSucceeds(c.set({ ultimoTicket: 11 }, { merge: true }));
    await assertFails(c.set({ ultimoTicket: 1 }, { merge: true }));
    await assertFails(c.delete());
    const cod = db.doc(`users/${uid}/contadores/codigosInternos`);
    await assertSucceeds(cod.set({ siguiente: 5 }));
    await assertFails(cod.set({ siguiente: 2 }));
});

test('Hallazgo A-05: una devolución no puede superar lo vendido ni inventarse', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}/ventas/v1`).set({ total: 100, metodoPago: 'efectivo', items: [] }));
    const db = usarCuenta(entorno, uid, empleado());
    const dev = (id, total, totalDevuelto, ventaOriginalId = 'v1') => {
        const lote = db.batch();
        lote.set(db.doc(`users/${uid}/ventas/${id}`), { ...ahora(), tipo: 'devolucion', ventaOriginalId, total, metodoPago: 'efectivo' });
        lote.set(db.doc(`users/${uid}/devolucionesVenta/${ventaOriginalId}`), { ventaOriginalId, devuelto: {}, totalDevuelto, ultimaDevolucionId: id });
        return lote.commit();
    };
    await assertFails(dev('d0', -50, 50, 'no-existe'));     // venta inexistente
    await assertFails(dev('d1', -150, 150));                // más de lo vendido
    await assertSucceeds(dev('d2', -60, 60));
    await assertFails(dev('d3', -60, 60));                  // el control no sube: se repetiría la misma devolución
    await assertFails(dev('d4', -50, 120));                 // supera lo vendido en total
    await assertSucceeds(dev('d5', -40, 100));
    await assertFails(db.doc(`users/${uid}/devolucionesVenta/v1`).delete());
    await assertFails(db.doc(`users/${uid}/devolucionesVenta/v1`).set({ ventaOriginalId: 'v1', devuelto: {}, totalDevuelto: 0 }));
    // Una devolución suelta, sin su registro de control, tampoco
    await assertFails(db.doc(`users/${uid}/ventas/d6`).set({ ...ahora(), tipo: 'devolucion', ventaOriginalId: 'v1', total: -1 }));
});

test('Hallazgo A-06: eliminar un cliente exige el permiso verificado (NIP)', async () => {
    const uid = uidNuevo();
    const emp = usarCuenta(entorno, uid, empleado());
    await assertSucceeds(emp.doc(`users/${uid}/clientes/c1`).set({ nombre: 'Ana' }));
    await assertSucceeds(emp.doc(`users/${uid}/clientes/c1`).update({ telefono: '555' }));
    await assertFails(emp.doc(`users/${uid}/clientes/c1`).delete());
    const admin = usarCuenta(entorno, uid, claimsDe());
    await assertSucceeds(admin.doc(`users/${uid}/clientes/c1`).delete());
});

test('Hallazgo A-08: una venta no puede restar dinero (total, pago o cambio inflado)', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, empleado());
    const v = (id, datos) => db.doc(`users/${uid}/ventas/${id}`).set({ ...ahora(), items: [{ clave: '1', cantidad: 1 }], ...datos });
    await assertSucceeds(v('ok1', { total: 80, metodoPago: 'efectivo', pago: 100, cambio: 20 }));
    await assertSucceeds(v('ok2', { total: 80, metodoPago: 'tarjeta', pago: 80, cambio: 0 }));
    await assertSucceeds(v('ok3', { total: 80, metodoPago: 'fiado', pago: 0, cambio: 0 }));
    await assertFails(v('m1', { total: -500, metodoPago: 'efectivo', pago: -500, cambio: 0 }));
    await assertFails(v('m2', { total: 10, metodoPago: 'efectivo', pago: 100, cambio: 900 }));
    await assertFails(v('m3', { total: 10, metodoPago: 'tarjeta', pago: 10, cambio: 5 }));
    await assertFails(v('m4', { total: '10', metodoPago: 'efectivo' }));
});

// ─── Permisos de empleados (V 1.7.4) ─────────────────────────────────────
test('P-05: anular y eliminar clientes es un permiso propio, distinto de eliminar productos', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}/gastos/g1`).set({ monto: 50, anulado: false });
        await db.doc(`users/${uid}/clientes/c1`).set({ nombre: 'Ana' });
        await db.doc(`users/${uid}/productos/p1`).set({ nombre: 'Pan' });
    });
    const anular = { anulado: true, anuladoEn: 'x' };
    const soloElimina = usarCuenta(entorno, uid, empleadoCon({ pEliminar: true }));
    await assertFails(soloElimina.doc(`users/${uid}/gastos/g1`).update(anular));
    await assertFails(soloElimina.doc(`users/${uid}/clientes/c1`).delete());
    const soloAnula = usarCuenta(entorno, uid, empleadoCon({ pAnular: true }));
    await assertSucceeds(soloAnula.doc(`users/${uid}/gastos/g1`).update(anular));
    await assertSucceeds(soloAnula.doc(`users/${uid}/clientes/c1`).delete());
    await assertFails(soloAnula.doc(`users/${uid}/productos/p1`).delete());
});

test('P-10: crear productos, recibir mercancía y las terminales exigen su permiso', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}/productos/p1`).set({ nombre: 'Pan', stock: 5, precioVenta: 10, precioCompra: 6 }));
    const emp = usarCuenta(entorno, uid, empleado());
    await assertFails(emp.doc(`users/${uid}/productos/p2`).set({ nombre: 'Nuevo' }));
    await assertFails(emp.doc(`users/${uid}/terminales/t1`).set({ nombre: 'Point' }));
    await assertFails(emp.doc(`users/${uid}/configuracion/colores`).set({ primario: '#fff' }));
    const crea = usarCuenta(entorno, uid, empleadoCon({ pCrear: true, pColores: true }));
    await assertSucceeds(crea.doc(`users/${uid}/productos/p2`).set({ nombre: 'Nuevo' }));
    await assertSucceeds(crea.doc(`users/${uid}/configuracion/colores`).set({ primario: '#fff' }));
    // Quien recibe mercancía corrige el costo, no el precio de venta
    const recibe = usarCuenta(entorno, uid, empleadoCon({ pRecibir: true }));
    await assertSucceeds(recibe.doc(`users/${uid}/productos/p1`).update({ stock: 9, precioCompra: 7 }));
    await assertFails(recibe.doc(`users/${uid}/productos/p1`).update({ precioCompra: 7.5, precioVenta: 1 }));
    const admin = usarCuenta(entorno, uid, claimsDe());
    await assertSucceeds(admin.doc(`users/${uid}/terminales/t1`).set({ nombre: 'Point' }));
    await assertSucceeds(emp.doc(`users/${uid}/terminales/t1`).get());
});

test('P-10: proveedores y pedidos exigen su permiso; cada perfil toca solo lo suyo', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}`).set({ accesoTotal: true });
        await db.doc(`users/${uid}/proveedores/v1`).set({ nombre: 'Bimbo' });
        await db.doc(`users/${uid}/pedidos/o1`).set({ completado: false, items: [] });
    });
    const prov = db => db.doc(`users/${uid}/proveedores/v1`);
    const pedido = db => db.doc(`users/${uid}/pedidos/o1`);
    const emp = usarCuenta(entorno, uid, empleado());
    await assertFails(emp.doc(`users/${uid}/proveedores/v2`).set({ nombre: 'X' }));
    await assertFails(prov(emp).update({ nombre: 'X' }));
    await assertFails(emp.doc(`users/${uid}/pedidos/o2`).set({ completado: false }));
    await assertFails(pedido(emp).update({ items: [1] }));
    await assertFails(emp.doc(`users/${uid}/visitasProveedor/w1`).set({ proveedorId: 'v1' }));

    const pide = usarCuenta(entorno, uid, empleadoCon({ pPedidos: true }));
    await assertSucceeds(pide.doc(`users/${uid}/pedidos/o2`).set({ completado: false }));
    await assertSucceeds(prov(pide).update({ ultimoPedidoEn: marca() }));
    await assertSucceeds(prov(pide).update({ listasFrecuentes: [] }));
    await assertFails(prov(pide).update({ telefono: '1' }));
    await assertFails(prov(pide).update({ productosAsociados: [] }));

    const editaProductos = usarCuenta(entorno, uid, empleadoCon({ pEditar: true }));
    await assertSucceeds(prov(editaProductos).update({ productosAsociados: [], listasFrecuentes: [] }));
    await assertSucceeds(pedido(editaProductos).update({ items: [1] }));
    await assertFails(pedido(editaProductos).update({ completado: true }));

    const editaProv = usarCuenta(entorno, uid, empleadoCon({ pProvEditar: true, pProvCrear: true }));
    await assertSucceeds(prov(editaProv).update({ telefono: '1', productosAsociados: [] }));
    await assertSucceeds(editaProv.doc(`users/${uid}/visitasProveedor/w1`).set({ proveedorId: 'v1' }));
    await assertSucceeds(editaProv.doc(`users/${uid}/proveedores/v2`).set({ nombre: 'X' }));

    const recibe = usarCuenta(entorno, uid, empleadoCon({ pRecibir: true }));
    await assertFails(pedido(recibe).delete());
    await assertSucceeds(pedido(recibe).update({ completado: true }));
});

test('vender sin internet: la venta, la caja y el gasto se aceptan con la sesión de NIP caducada', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}/productos/p1`).set({ nombre: 'Pan', stock: 5 }));
    const db = usarCuenta(entorno, uid, claimsDe({ horas: -1 }));
    await assertSucceeds(db.doc(`users/${uid}/ventas/v1`).set({ ...ahora(), total: 10, pago: 10, cambio: 0, items: [{ clave: '1', cantidad: 1 }] }));
    await assertSucceeds(db.doc(`users/${uid}/productos/p1`).update({ stock: 4 }));
    await assertSucceeds(db.doc(`users/${uid}/turnosCaja/t1`).set({ estado: 'abierto' }));
    await assertSucceeds(db.doc(`users/${uid}/gastos/g1`).set({ monto: 5 }));
    await assertSucceeds(db.doc(`users/${uid}/abonosCliente/a1`).set({ monto: 5 }));
});

test('la cuenta no puede activarse sola el cobro con tarjeta', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, claimsDe());
    await assertFails(db.doc(`users/${uid}`).set({ accesoTotal: false, complementoTarjeta: true }));
    await assertSucceeds(db.doc(`users/${uid}`).set({ accesoTotal: false }));
    await assertFails(db.doc(`users/${uid}`).update({ complementoTarjeta: true }));
});

// ═══ Auditoría de la V 1.8 ═══════════════════════════════════════════════

test('D-03: un producto no puede quedar con precio o existencias que no sean número', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}/productos/p1`).set({ nombre: 'Pan', stock: 5, precioVenta: 10, precioCompra: 6 });
        await db.doc(`users/${uid}/productos/danado`).set({ nombre: 'Viejo', stock: 5, precioVenta: null, precioCompra: 6 });
    });
    const db = usarCuenta(entorno, uid, claimsDe());
    const p1 = db.doc(`users/${uid}/productos/p1`);
    for (const malo of [null, '10', NaN]) await assertFails(p1.update({ precioVenta: malo }));
    await assertFails(p1.update({ stock: 'mucho' }));
    await assertFails(db.doc(`users/${uid}/productos/p2`).set({ nombre: 'X', stock: 1, precioVenta: null }));
    await assertSucceeds(p1.update({ stock: -2 }));                                                // vendido sin existencias
    // El que ya estaba dañado se puede seguir vendiendo (stock) y se puede reparar
    await assertSucceeds(db.doc(`users/${uid}/productos/danado`).update({ stock: 4 }));
    await assertSucceeds(db.doc(`users/${uid}/productos/danado`).update({ precioVenta: 12 }));
});

test('W-03: solo el perfil principal puede llamarse principal', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}`).set({ accesoTotal: true }));
    const admin = usarCuenta(entorno, uid, claimsDe());
    await assertFails(admin.doc(`users/${uid}/perfiles/otro`).set({ nombre: 'Otro', rol: 'administrador', esPrincipal: true }));
});

test('W-04: un resumen diario solo existe para días fuera de la ventana de 45', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, claimsDe());
    const total = (dias, datos = {}) => {
        const dia = diasAtras(dias).slice(0, 10);
        return db.doc(`users/${uid}/totalesDiarios/${dia}`).set({ dia, totalVentas: 10, ...datos });
    };
    await assertFails(total(0));
    await assertFails(total(30));
    await assertFails(total(60, { totalVentas: 'mil' }));
    await assertFails(total(60, { otraCosa: 1 }));
    await assertSucceeds(total(60));
});

test('W-05: una venta lleva la hora del servidor y una fecha cercana', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, empleado());
    const v = (id, datos) => db.doc(`users/${uid}/ventas/${id}`).set({
        ...ahora(), total: 10, metodoPago: 'efectivo', pago: 10, cambio: 0, items: [{ clave: '1', cantidad: 1 }], ...datos });
    await assertFails(v('a', { createdAt: new Date('2020-01-01') }));
    await assertFails(v('b', { fecha: '2020-01-01T10:00:00.000Z' }));
    await assertFails(v('c', { fecha: diasAtras(-10) }));
    await assertFails(v('d', { fecha: null }));
    await assertSucceeds(v('e', { fecha: diasAtras(40) }));           // equipo que estuvo semanas sin internet
});

test('W-05: la auditoría no acepta registros con fecha inventada ni campos ajenos', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, empleado());
    const a = (datos) => db.collection(`users/${uid}/auditoria`).add({ tipo: 'X', usuario: { id: 'emp1' }, createdAt: marca(), ...datos });
    await assertSucceeds(a({}));
    await assertFails(a({ createdAt: new Date('2020-01-01') }));
    await assertFails(a({ relleno: 'x' }));
});

test('W-05: cerrar la caja no permite cambiar el fondo ni la apertura', async () => {
    const uid = uidNuevo();
    const t = usarCuenta(entorno, uid, empleado()).doc(`users/${uid}/turnosCaja/t1`);
    await assertSucceeds(t.set({ estado: 'abierto', fondo: 500, apertura: 'x' }));
    await assertFails(t.update({ fondo: 100 }));
    await assertFails(t.update({ estado: 'cerrado', contado: 100, fondo: 100 }));
    await assertFails(t.update({ estado: 'cerrado', contado: 'cien' }));
    await assertSucceeds(t.update({ estado: 'cerrado', contado: 500 }));
});

test('V-03 y W-05: el control de devoluciones solo se mueve con su devolución', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}/ventas/v1`).set({ total: 100, metodoPago: 'efectivo', items: [] }));
    const db = usarCuenta(entorno, uid, empleado());
    const control = db.doc(`users/${uid}/devolucionesVenta/v1`);
    await assertFails(control.set({ ventaOriginalId: 'v1', totalDevuelto: 100, ultimaDevolucionId: 'nada' }));
    // Dos devoluciones de $60 que comparten un solo aumento de $60
    const lote = db.batch();
    for (const id of ['r1', 'r2']) lote.set(db.doc(`users/${uid}/ventas/${id}`), { ...ahora(), tipo: 'devolucion', ventaOriginalId: 'v1', total: -60, metodoPago: 'efectivo' });
    lote.set(control, { ventaOriginalId: 'v1', totalDevuelto: 60, ultimaDevolucionId: 'r2' });
    await assertFails(lote.commit());
});

test('W-05: no se pueden crear colecciones que la app no usa', async () => {
    const uid = uidNuevo();
    const db = usarCuenta(entorno, uid, claimsDe());
    await assertFails(db.doc(`users/${uid}/inventada/x`).set({ a: 1 }));
    await assertSucceeds(db.doc(`users/${uid}/clavesProducto/123`).set({ productoId: 'p1' }));
});

test('W-07: una cuenta suspendida deja de leer y escribir al momento', async () => {
    const uid = uidNuevo();
    await sembrar(entorno, db => db.doc(`users/${uid}`).set({ accesoTotal: true, suspendida: true }));
    const db = usarCuenta(entorno, uid, claimsDe());
    await assertFails(db.collection(`users/${uid}/productos`).get());
    await assertFails(db.doc(`users/${uid}/gastos/g`).set({ monto: 1 }));
    await assertSucceeds(db.doc(`users/${uid}`).get());
});
