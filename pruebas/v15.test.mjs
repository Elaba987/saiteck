// v15.test.mjs - Correcciones de la V 1.5: hallazgos B-01…B-06 y A-11…A-15 de
// las auditorías, y las observaciones de uso (límites, granel, clave repetida).

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
    crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo, perfilEnUso, modulo, RAIZ, MODULOS
} from './entorno.mjs';

let entorno, m;
before(async () => {
    entorno = await crearEntorno();
    m = Object.assign({}, ...await Promise.all(['ventas.js', 'auditoria.js', 'caja.js', 'clientes.js', 'productos.js',
        'pedidos.js', 'proveedores.js', 'terminales.js', 'paquetes.js', 'mercadopago.js', 'storage.js', 'limites.js',
        'version.js', 'cierre.js'].map(modulo)));
});
after(async () => { await entorno?.cleanup(); });
beforeEach(() => {
    globalThis.localStorage.clear();
    delete globalThis.configuracionManager;
    perfilEnUso();
});

const marca = () => firebase.firestore.FieldValue.serverTimestamp();
const espera = (ms) => new Promise(r => setTimeout(r, ms));
async function hasta(condicion, ms = 8000) {
    const fin = Date.now() + ms;
    while (Date.now() < fin) { if (condicion()) return true; await espera(50); }
    return false;
}
const empleado = () => claimsDe({ perfilId: 'emp1', rol: 'empleado', editar: false, eliminar: false, proveedores: false });

async function cuenta(datos = {}, claims = claimsDe()) {
    const uid = uidNuevo('v15');
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}`).set({ accesoTotal: true });
        for (const [ruta, d] of Object.entries(datos)) await db.doc(`users/${uid}/${ruta}`).set(d);
    });
    const db = usarCuenta(entorno, uid, claims);
    const leer = async ruta => (await db.doc(`users/${uid}/${ruta}`).get()).data();
    const lista = async col => (await db.collection(`users/${uid}/${col}`).get()).docs.map(d => ({ ...d.data(), id: d.id }));
    return { uid, db, leer, lista, doc: ruta => db.doc(`users/${uid}/${ruta}`) };
}
const auditado = (mgr) => { mgr.setAuditoriaManager?.(new m.AuditoriaManager()); return mgr; };
function ventasCon(...productos) {
    const vm = auditado(new m.VentasManager());
    vm.setProductosManager({
        obtenerPorId: id => productos.find(p => p.id === id) || null,
        obtenerPorClave: c => productos.find(p => p.clave === Number(c)) || null,
        buscarSugerencias: () => []
    });
    return vm;
}
const QUESO = { id: 'queso', clave: 7502, nombre: 'Queso', precioVenta: 200, precioCompra: 120, stock: 2, esGranel: true };
const LECHE = { id: 'leche', clave: 7501, nombre: 'Leche', precioVenta: 25, precioCompra: 18, stock: 10, esGranel: false };

// ─── Observaciones de uso ────────────────────────────────────────────────
test('granel: el mismo producto se agrupa y descuenta la suma; otro precio va aparte', async () => {
    const { leer } = await cuenta({ 'productos/queso': QUESO });
    const vm = ventasCon(QUESO);
    assert.equal(vm.agregarItemGranel(QUESO, 250, 50).agrupado, false);
    assert.equal(vm.agregarItemGranel(QUESO, 100, 20).agrupado, true);
    const [item, ...otros] = vm.obtenerVentaActual();
    assert.equal(otros.length, 0);
    assert.equal(item.gramos, 350);
    assert.equal(item.subtotal, 70);
    assert.equal(item.costoGranel, 42);
    const r = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 100 });
    assert.equal(r.success, true, r.message);
    assert.equal((await leer('productos/queso')).stock, 1.65);

    vm.agregarItemGranel(QUESO, 100, 20);
    vm.agregarItemGranel({ ...QUESO, precioVenta: 220 }, 100, 22);
    assert.equal(vm.obtenerVentaActual().length, 2);
});

test('granel: agrupado sigue respetando las existencias', async () => {
    await cuenta();
    globalThis.configuracionManager = { permitirVentaSinExistencias: () => false };
    const vm = ventasCon(QUESO);
    assert.equal(vm.agregarConValidacion(QUESO, { gramos: 1000 }).success, true);
    assert.equal(vm.agregarConValidacion(QUESO, { gramos: 500 }).agrupado, true);
    assert.equal(vm.agregarConValidacion(QUESO, { gramos: 600 }).success, false);
    assert.equal(vm.obtenerVentaActual()[0].gramos, 1500);
});

test('registrar una clave en uso responde con el producto que la tiene', async () => {
    const { lista } = await cuenta();
    const pm = auditado(new m.ProductosManager());
    const nuevo = { clave: '750100', nombre: 'Pan', precioVenta: '5', precioCompra: '3', stock: '1' };
    assert.equal((await pm.agregar(nuevo)).success, true);
    pm.productos = [];   // aún no llega a la lista: lo detecta la reserva de la clave
    const r = await pm.agregar({ ...nuevo, nombre: 'Café' });
    assert.equal(r.success, false);
    assert.equal(r.claveEnUso, true);
    pm.productos = await lista('productos');
    const r2 = await pm.agregar({ ...nuevo, nombre: 'Café' });
    assert.equal(r2.claveEnUso, true);
    assert.match(r2.message, /Pan/);
    assert.equal((await lista('productos')).length, 1);
});

test('límites: los módulos rechazan textos y números de más', async () => {
    const { lista } = await cuenta();
    const pm = auditado(new m.ProductosManager());
    const base = { clave: '1', nombre: 'Pan', precioVenta: '5', precioCompra: '3', stock: '1' };
    for (const mal of [{ nombre: 'x'.repeat(81) }, { clave: '1'.repeat(16) }, { precioVenta: '1000000' }, { stock: '1000000' }]) {
        assert.equal((await pm.agregar({ ...base, ...mal })).success, false, JSON.stringify(mal));
    }
    assert.equal((await pm.agregar({ ...base, nombre: 'x'.repeat(80), clave: '9'.repeat(15) })).success, true);
    const prov = auditado(new m.ProveedoresManager());
    const p = { nombre: 'Bimbo', telefono: '', email: '', tipoReparto: 'manual', diasReparto: [1], fechaVisita: '2099-01-15' };
    // C-22: un alta VÁLIDA debe funcionar. Si el módulo estuviera roto (p. ej. sin
    // importar exigirLargo/LIMITES, la regresión C-01), toda alta fallaría y antes
    // la prueba lo tapaba porque solo comprobaba success===false.
    assert.equal((await prov.agregar({ ...p })).success, true);
    // Y el rechazo debe venir de la validación de largo (con su mensaje), no de un crash.
    const rNom = await prov.agregar({ ...p, nombre: 'x'.repeat(61) });
    assert.equal(rNom.success, false);
    assert.match(rNom.message, /no puede pasar de 60/);
    const rTel = await prov.agregar({ ...p, telefono: '5'.repeat(21) });
    assert.equal(rTel.success, false);
    assert.match(rTel.message, /no puede pasar de 20/);
    const term = auditado(new m.TerminalesManager());
    assert.equal((await term.agregar({ nombre: 'x'.repeat(41), terminalId: 'A' })).success, false);
    assert.equal((await lista('productos')).length, 1);
});

test('límites: tope por campo y números que caben', () => {
    const campo = (id, type, extra = {}) => ({ tagName: 'INPUT', id, type, dataset: {}, ...extra });
    assert.deepEqual(m.limiteDe(campo('clave', 'number')), { enteros: 15, decimales: 0 });
    assert.equal(m.limiteDe(campo('nombre', 'text')), 80);
    assert.equal(m.limiteDe(campo('inventado', 'text')), 100);
    assert.equal(m.limiteDe(campo('esGranel', 'checkbox')), null);
    assert.equal(m.numeroCabe('999999.99', { enteros: 6, decimales: 2 }), true);
    assert.equal(m.numeroCabe('1000000', { enteros: 6, decimales: 2 }), false);
    assert.equal(m.numeroCabe('1.234', { enteros: 6, decimales: 2 }), false);
});

test('límites: las reglas frenan textos enormes y no estorban a registros antiguos', async () => {
    const { doc } = await cuenta({ 'productos/viejo': { nombre: 'v'.repeat(300), stock: 3, precioVenta: 1, precioCompra: 1 } });
    await assertFails(doc('productos/p').set({ nombre: 'x'.repeat(121) }));
    await assertFails(doc('clientes/c').set({ nombre: 'x'.repeat(121) }));
    await assertFails(doc('proveedores/p').set({ nombre: 'ok', telefono: '1'.repeat(41) }));
    await assertSucceeds(doc('productos/viejo').update({ stock: 2 }));
    await assertFails(doc('productos/viejo').update({ nombre: 'w'.repeat(200) }));
});

test('la versión publicada y el modo sin conexión incluyen todos los módulos', () => {
    assert.match(m.VERSION, /^V \d+\.\d+/);
    const sw = fs.readFileSync(path.join(RAIZ, 'public', 'sw.js'), 'utf8');
    for (const f of fs.readdirSync(MODULOS)) assert.ok(sw.includes(`js/modules/${f}`), `falta ${f} en sw.js`);
    const log = fs.readFileSync(path.join(RAIZ, 'Log de Actualización - SAIKITECK.txt'), 'utf8');
    assert.ok(log.includes(`${m.VERSION} - `), 'el log tiene la versión publicada');
});

// ─── Reglas ──────────────────────────────────────────────────────────────
test('B-01: nadie marca como borrado algo que existe, ni sin permiso', async () => {
    const { uid, db, doc } = await cuenta({ 'productos/p1': LECHE });
    const borrado = (id) => ({ coleccion: 'productos', docId: id, updatedAt: marca() });
    await assertFails(doc('eliminados/productos__p1').set(borrado('p1')));
    const emp = usarCuenta(entorno, uid, empleado());
    await assertFails(emp.doc(`users/${uid}/eliminados/productos__p9`).set(borrado('p9')));
    const lote = db.batch();
    lote.delete(doc('productos/p1'));
    lote.set(doc('eliminados/productos__p1'), borrado('p1'));
    await assertSucceeds(lote.commit());
});

test('B-01: una marca falsa que ya existía no oculta un producto vivo', async () => {
    const { uid, db } = await cuenta({ 'clientes/c1': { nombre: 'Ana', updatedAt: marca() }, 'clientes/c2': { nombre: 'Beto', updatedAt: marca() } });
    const s1 = m.StorageManager.escuchar('clientes', () => {}, { incremental: 'clientes', borrables: true });
    await s1.primera;
    await hasta(() => [...localStorage._m.keys()].some(k => k.endsWith(':clientes')));
    const fijar = ['c1', 'c2'].map(id => db.doc(`users/${uid}/clientes/${id}`).onSnapshot(() => {}));
    await espera(200);
    s1.detener();
    await sembrar(entorno, otro => otro.doc(`users/${uid}/eliminados/clientes__c1`).set({ coleccion: 'clientes', docId: 'c1', updatedAt: marca() }));
    let docs = [];
    const s2 = m.StorageManager.escuchar('clientes', d => { docs = d; }, { incremental: 'clientes', borrables: true });
    await s2.primera;
    await espera(800);
    assert.ok(await hasta(() => docs.length === 2, 3000), `debe verse c1 (vio ${docs.map(d => d.id)})`);
    s2.detener(); fijar.forEach(f => f());
});

test('B-02: los ajustes de venta solo los cambia un administrador con NIP vigente', async () => {
    const { uid, doc } = await cuenta();
    await assertSucceeds(doc('configuracion/ventas').set({ exigirCajaAbierta: true }));
    await assertFails(doc('configuracion/ventas').delete());
    for (const claims of [empleado(), claimsDe({ horas: -1 }), undefined]) {
        const otro = usarCuenta(entorno, uid, claims);
        await assertFails(otro.doc(`users/${uid}/configuracion/ventas`).set({ exigirCajaAbierta: false }));
        await assertSucceeds(otro.doc(`users/${uid}/configuracion/ventas`).get());
        // P-07: la meta diaria también es del administrador; P-10: los colores piden su permiso
        await assertFails(otro.doc(`users/${uid}/configuracion/metas`).set({ metaVentasDiaria: 1 }));
    }
});

test('B-04: el paquete no vuelve a pendiente y cargarlo dos veces no duplica', async () => {
    const canje = { estado: 'pendiente', productos: [
        { nombre: 'Arroz', precioVenta: 30, precioCompra: 20, stock: 5 }, { nombre: 'Frijol', clave: 555, precioVenta: 40, precioCompra: 30, stock: 2 }] };
    const { uid, doc, lista } = await cuenta({ 'paquetesCanjeados/abcdefgh123': canje });
    const pm = auditado(new m.ProductosManager());
    const pq = new m.PaquetesManager(pm, { asegurarAdministrador: async () => ({ ok: true }) }, new m.AuditoriaManager());
    const c = { ...canje, id: 'abcdefgh123' };
    const renglones = pq.revisar(c);
    const r = await pq.importar(c.id, renglones);
    assert.equal(r.success, true, r.message);
    assert.equal((await lista('productos')).length, 2);
    // La misma revisión enviada otra vez (doble toque, dos equipos)
    await pq.importar(c.id, renglones);
    assert.equal((await lista('productos')).length, 2);
    // Renombrado y vuelto a revisar: se reconoce por su renglón
    pm.productos = (await lista('productos')).map(p => ({ ...p, nombre: `${p.nombre} 1 kg` }));
    const otra = pq.revisar({ ...c, estado: 'importado' });
    assert.ok(otra.every(x => x.existente && x.accion === 'omitir'));

    await assertFails(doc('paquetesCanjeados/abcdefgh123').update({ estado: 'pendiente' }));
    const emp = usarCuenta(entorno, uid, empleado());
    await assertFails(emp.doc(`users/${uid}/paquetesCanjeados/abcdefgh123`).update({ estado: 'importado' }));
});

// ─── Caja y cobro ────────────────────────────────────────────────────────
test('B-03: con «exigir caja abierta» no se guarda la venta, salvo un pago ya cobrado', async () => {
    const { lista } = await cuenta({ 'productos/leche': LECHE });
    globalThis.configuracionManager = { permitirVentaSinExistencias: () => true, exigirCajaAbierta: () => true };
    let turno = null;
    globalThis.appInstance.cajaManager = { turnoAbiertoActual: () => turno };
    const vm = ventasCon(LECHE);
    vm.agregarItemVenta(LECHE, 1);
    const r = await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 25 });
    assert.equal(r.success, false);
    assert.equal(r.cajaCerrada, true);
    assert.equal((await lista('ventas')).length, 0);
    const tarjeta = await vm.finalizarVenta({ metodoPago: 'tarjeta', cobroConfirmado: true });
    assert.equal(tarjeta.success, true, tarjeta.message);
    turno = { id: 't' };
    vm.agregarItemVenta(LECHE, 1);
    assert.equal((await vm.finalizarVenta({ metodoPago: 'efectivo', pago: 25 })).success, true);
});

test('A-11: no se abre un segundo turno y los repetidos se cierran en un solo corte', async () => {
    const hace = min => new Date(Date.now() - min * 60000).toISOString();
    const t = (min, fondo) => ({ estado: 'abierto', usuario: { id: 'principal', nombre: 'Dueño' }, apertura: hace(min), fondo });
    const { lista, leer } = await cuenta({ 'turnosCaja/a': t(120, 500), 'turnosCaja/b': t(60, 500) });
    const caja = auditado(new m.CajaManager());
    const vm = ventasCon(); caja.setVentasManager(vm);
    caja.setGastosManager({ obtenerTodos: () => [], gastos: [], efectivoEntre: () => 0 });
    caja.setClientesManager(auditado(new m.ClientesManager()));

    const abrir = await caja.abrir({ fondo: 100 });   // este equipo aún no los ve: pregunta al servidor
    assert.equal(abrir.success, false, 'el servidor ya tiene una caja abierta');
    assert.equal((await lista('turnosCaja')).length, 2);

    caja.turnos = await lista('turnosCaja');
    assert.equal(caja.turnoAbiertoDe('principal').id, 'a');
    assert.equal(caja.turnosAbiertos().length, 1);
    vm.ventas = [{ id: 'v1', fecha: hace(30), total: 80, pago: 100, cambio: 20, metodoPago: 'efectivo', items: [], usuario: { id: 'principal' } }];
    caja.retiros = [{ id: 'r1', turnoId: 'b', monto: 50, fecha: hace(20) }];
    const r = await caja.cerrar('a', 530);
    assert.equal(r.success, true, r.message);
    assert.equal(r.corte.esperado, 530);
    const b = await leer('turnosCaja/b');
    assert.equal(b.estado, 'cerrado');
    assert.equal(b.duplicadoDe, 'a');
    caja.turnos = await lista('turnosCaja');
    assert.equal(caja.cortesRecientes().length, 1);
    assert.equal(caja.resumenDelDia().cerradosHoy, 1);
    assert.equal(caja.retirosDe('a').length, 1);
});

test('A-13: reintentar el mismo cobro sin respuesta repite la misma solicitud', async () => {
    const mp = new m.MercadoPagoManager();
    const enviados = [];
    let respuesta = () => { throw new TypeError('Failed to fetch'); };
    mp._mp = async (metodo, ruta, body, clave) => { enviados.push({ clave, ref: body.external_reference }); return respuesta(); };
    const cobrar = (monto = 50, referencia = 'v1') => mp.crearOrder('T1', monto, 'Venta', { referencia });
    assert.equal((await cobrar()).success, false);
    respuesta = () => { const e = new Error('x'); e.status = 502; throw e; };
    await cobrar();
    assert.deepEqual(enviados[1], enviados[0]);
    respuesta = () => ({ id: 'ORD1', status: 'created' });
    assert.equal((await cobrar()).orderId, 'ORD1');
    assert.deepEqual(enviados[2], enviados[0]);
    await cobrar();                                     // ya respondió: es un cobro nuevo
    assert.notEqual(enviados[3].clave, enviados[0].clave);
    respuesta = () => { throw new TypeError('Failed to fetch'); };
    await cobrar(); await cobrar(60); await cobrar(60, 'v2');
    assert.equal(new Set(enviados.slice(4).map(e => e.clave)).size, 3, 'otro importe u otra venta no reutiliza la llave');
    respuesta = () => { const e = new Error('x'); e.status = 400; throw e; };
    await cobrar(60, 'v2'); await cobrar(60, 'v2');
    assert.notEqual(enviados.at(-1).clave, enviados.at(-2).clave, 'un rechazo claro no se repite');
});

test('A-13: la referencia dura lo que dura el carrito', async () => {
    await cuenta();
    const vm = ventasCon(LECHE);
    vm.agregarItemVenta(LECHE, 1);
    const ref = vm.referenciaCobro();
    assert.equal(vm.referenciaCobro(), ref);
    vm.limpiarVenta?.();
    vm.ventaActual = []; vm._persistirCarrito();
    assert.notEqual(vm.referenciaCobro(), ref);
});

// ─── Clientes ────────────────────────────────────────────────────────────
test('A-14 y A-15: la deuda de un cliente borrado se ve y se abona; el excedente queda a favor', async () => {
    const { lista } = await cuenta();
    const vm = ventasCon();
    const cl = auditado(new m.ClientesManager()); cl.setVentasManager(vm);
    const fiado = (id, nombre, total) => ({ id: `v${id}`, metodoPago: 'fiado', total, fecha: new Date().toISOString(), cliente: { id, nombre }, items: [] });
    vm.ventasFiado = [fiado('ana', 'Ana', 100), fiado('beto', 'Beto', 40)];
    cl.clientes = [{ id: 'ana', nombre: 'Ana' }];
    assert.equal(cl.totalPorCobrar(), 140);
    const beto = cl.obtenerConSaldo().find(c => c.id === 'beto');
    assert.equal(beto.eliminado, true);
    assert.match(beto.nombre, /Beto.*eliminado/);
    const r = await cl.registrarAbono('beto', 40);
    assert.equal(r.success, true, r.message);
    cl.abonos = await lista('abonosCliente');
    assert.equal(cl.obtenerConCuenta('beto'), null, 'al liquidar deja de aparecer');

    // Dos equipos abonaron $100 a la vez
    cl.abonos = [1, 2].map(i => ({ id: `a${i}`, clienteId: 'ana', monto: 100, fecha: new Date().toISOString() }));
    assert.equal(cl.saldoDe('ana'), -100);
    assert.equal(cl.totalPorCobrar(), 40, 'el saldo a favor de una persona no reduce lo que deben otras');
});

// ─── V 1.7.7: semana de siete días completos y auditoría legible ──────────
test('"De la Semana" coincide entre Ventas y Entradas y Salidas, y Auditoría usa los mismos días', async () => {
    const { ReportesManager } = await modulo('reportes.js');
    const { Reloj } = await modulo('reloj.js');
    const real = Reloj.ahora;
    const ahora = new Date();
    ahora.setHours(15, 0, 0, 0);
    Reloj.ahora = () => new Date(ahora);
    try {
        const dia = (dias, h, min = 0) => new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - dias, h, min).toISOString();
        const fechas = [dia(7, 18), dia(7, 23, 59), dia(6, 0), dia(6, 9), dia(0, 14)];
        const ventas = fechas.map((fecha, i) => ({ fecha, total: 10 ** i, pago: 10 ** i, cambio: 0, metodoPago: 'efectivo', items: [] }));
        const vm = new m.VentasManager();
        vm.ventas = ventas;
        const rep = new ReportesManager(vm);
        const semana = rep.generarReporte('semanal');
        assert.equal(semana.totalVentas, 11100); // hace 6 días desde las 0:00, sin nada de hace 7
        assert.equal(rep.generarReporteFlujo('semanal').totalVentas, semana.totalVentas);

        const aud = new m.AuditoriaManager();
        aud.registros = fechas.map(fecha => ({ fecha }));
        assert.equal(aud.filtrar({ periodo: 'semana' }).length, 3);
    } finally { Reloj.ahora = real; }
});

test('Los detalles de auditoría se muestran sin nombres internos', () => {
    const texto = d => m.detallesLegibles(d).map(x => `${x.etiqueta}: ${x.valor}`).join(' | ');
    assert.equal(texto({ metodoPago: 'Efectivo', saldoAntes: '$10.00', vacio: '' }), 'Forma de pago: Efectivo | Saldo antes: $10.00');
    assert.equal(texto({ stockMinimoAntes: 'undefined', stockMinimoDespues: '5' }), 'Mínimo antes: Sin definir | Mínimo después: 5');
    assert.equal(texto({ esGranelAntes: 'false', esGranelDespues: 'true' }), 'A granel antes: No | A granel después: Sí');
    assert.equal(texto({ tipo: 'manual', camposEditados: 'telefono, diasReparto' }), 'Tipo: Fecha fija | Datos modificados: teléfono, días de reparto');
    assert.equal(texto({ origen: 'paquete:ab12cd34' }), 'Origen: Paquete de productos');
    assert.equal(texto({ datoSinEtiqueta: 1 }), 'Dato sin etiqueta: 1');
    assert.deepEqual(m.detallesLegibles(undefined), []);
});
