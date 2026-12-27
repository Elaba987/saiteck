// Prueba gratis y periodo pagado (V 1.8): cuándo vence una cuenta, qué hace el
// panel al dar acceso, cobrar y anular, y cómo lo aplican las reglas.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { RAIZ, crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo, modulo } from './entorno.mjs';

const requerir = createRequire(path.join(RAIZ, 'functions', 'index.js'));
const { initializeApp, deleteApp } = requerir('firebase-admin/app');
const { getFirestore } = requerir('firebase-admin/firestore');
const panel = requerir('./panel');
const datos = requerir('./panelDatos');
const servidor = requerir('./planes');

const ADMIN = 'admin-acceso';
const usuarios = new Map([[ADMIN, 'admin@x.mx']]);
const auth = {
    async listUsers() { return { users: [...usuarios].map(([uid, email]) => ({ uid, email, metadata: {} })) }; },
    async getUser(uid) {
        if (!usuarios.has(uid)) throw Object.assign(new Error('no existe'), { code: 'auth/user-not-found' });
        return { uid, email: usuarios.get(uid) };
    },
    async getUserByEmail(correo) { return { uid: [...usuarios].find(([, e]) => e === correo)[0] }; },
    async createUser({ email }) { const uid = uidNuevo('nueva'); usuarios.set(uid, email); return { uid }; }
};

let entorno, app, db;
const hacer = (cuerpo, uid = ADMIN) => {
    const s = datos.validarPanel(cuerpo);
    assert.ok(s.ok, s.error);
    return panel.ejecutar({ db, auth }, s, { uid, email: usuarios.get(uid) }, new Set([ADMIN]));
};
const hoy = datos.hoyMexico();
const dia = n => datos.sumarDias(hoy, n);
const raiz = async uid => (await db.doc(`users/${uid}`).get()).data();
const ficha = async id => (await db.doc(`clientesSaiTeck/${id}`).get()).data();
let n = 0;
const pagar = (id, fecha = hoy, extra = {}) => hacer({ accion: 'registrarPago', id, pagoId: `pago-${++n}`, monto: 169, fecha, metodo: 'efectivo', ...extra });
/** Cliente con cuenta creada desde el panel */
async function conCuenta(cuenta, cliente = {}) {
    const { id } = await hacer({ accion: 'guardarCliente', negocio: 'Tienda', cuota: 169, ...cliente });
    const r = await hacer({ accion: 'crearCuenta', id, correo: `${uidNuevo('c')}@x.mx`, plan: 'basico', ...cuenta });
    return { id, uid: (await ficha(id)).uid, r };
}
/** Cuenta que ya existía, sin ningún campo de vencimiento */
async function antigua(proximoPago) {
    const uid = uidNuevo('vieja');
    usuarios.set(uid, `${uid}@x.mx`);
    await db.doc(`users/${uid}`).set({ accesoTotal: true });
    const { id } = await hacer({ accion: 'guardarCliente', negocio: 'Vieja', cuota: 379, proximoPago, correoCuenta: `${uid}@x.mx` });
    return { id, uid };
}

before(async () => {
    entorno = await crearEntorno();
    app = initializeApp({ projectId: 'demo-saikiteck' }, 'acceso');
    db = getFirestore(app);
});
after(async () => { await deleteApp(app); await entorno.cleanup(); });

test('servidor y navegador calculan lo mismo: se bloquea a las 4:00 a. m. del día siguiente', async () => {
    const navegador = await modulo('planes.js');
    assert.equal(navegador.DIAS_PRUEBA, 15);
    assert.equal(servidor.DIAS_CONSERVACION, navegador.DIAS_CONSERVACION);
    const corte = Date.parse('2027-01-11T04:00:00-06:00');
    for (const m of [servidor, navegador]) {
        assert.equal(m.accesoVencido({ accesoHasta: '2027-01-10' }, corte - 1), false);
        assert.equal(m.accesoVencido({ accesoHasta: '2027-01-10' }, corte), true);
        assert.equal(m.accesoVencido({ accesoHasta: '2027-01-10', licenciaCompleta: true }, corte), false);
        for (const sin of [undefined, {}, { accesoHasta: null }, { accesoHasta: 'mañana' }]) assert.equal(m.accesoVencido(sin, corte), false);
    }
});

test('aviso al administrador: la prueba siempre, el periodo pagado desde 5 días antes', async () => {
    const { textoAviso } = await modulo('acceso.js');
    assert.match(textoAviso({ accesoHasta: '2027-01-10', enPrueba: true }, '2026-12-27'), /prueba gratis termina en 14 días, el 10 de enero de 2027/);
    assert.match(textoAviso({ accesoHasta: '2027-01-10' }, '2027-01-09'), /termina mañana/);
    assert.match(textoAviso({ accesoHasta: '2027-01-10' }, '2027-01-11'), /termina hoy/);     // madrugada antes del corte
    assert.equal(textoAviso({ accesoHasta: '2027-01-10' }, '2027-01-04'), '');
    assert.equal(textoAviso({}, '2027-01-04'), '');
    assert.equal(textoAviso({ accesoHasta: '2027-01-10', licenciaCompleta: true }, '2027-01-09'), '');
});

test('prueba gratis: 15 días, y al pagar antes no se pierden los que quedaban', async () => {
    const { id, uid, r } = await conCuenta({ acceso: 'prueba' });
    assert.equal(r.pruebaHasta, dia(15));
    assert.deepEqual([(await raiz(uid)).accesoHasta, (await raiz(uid)).enPrueba], [dia(15), true]);
    assert.equal((await ficha(id)).proximoPago, dia(15));

    const pago = await pagar(id);
    assert.equal(pago.accesoHasta, datos.sumarMeses(dia(15), 1));
    assert.deepEqual([(await raiz(uid)).accesoHasta, (await raiz(uid)).enPrueba], [pago.accesoHasta, false]);

    // Anular el pago la regresa a la prueba tal como estaba
    assert.equal((await hacer({ accion: 'anularPago', id, pagoId: `pago-${n}` })).fechaRegresada, true);
    assert.deepEqual([(await raiz(uid)).accesoHasta, (await raiz(uid)).enPrueba], [dia(15), true]);
});

test('quien paga ya vencido recibe su periodo completo desde el día en que paga', async () => {
    const { id, uid } = await conCuenta({ acceso: 'prueba' });
    await db.doc(`users/${uid}`).update({ accesoHasta: dia(-40) });
    await db.doc(`clientesSaiTeck/${id}`).update({ proximoPago: dia(-40) });
    const ver = async () => (await hacer({ accion: 'listarClientes' })).clientes.find(c => c.id === id).cuenta;
    assert.equal((await ver()).vencida, true);
    const antes = await ficha(id);
    const r = await pagar(id);
    assert.equal(r.accesoHasta, datos.sumarMeses(hoy, 1));
    assert.equal((await ficha(id)).diaPago, Number(hoy.slice(8)));
    assert.equal((await ver()).vencida, false);
    await hacer({ accion: 'anularPago', id, pagoId: `pago-${n}` });
    assert.equal((await ver()).vencida, true);
    assert.equal((await ficha(id)).diaPago, antes.diaPago);
});

test('las cuentas que ya existían no vencen hasta que se active al registrar un pago', async () => {
    const { id, uid } = await antigua(dia(-3));
    let cuenta = (await hacer({ accion: 'listarClientes' })).clientes.find(c => c.id === id).cuenta;
    assert.deepEqual([cuenta.accesoHasta, cuenta.sinVencimiento, cuenta.vencida], [null, false, false]);
    assert.equal((await pagar(id)).accesoHasta, null);
    assert.equal('accesoHasta' in await raiz(uid), false);
    const antes = (await ficha(id)).proximoPago;
    const r = await pagar(id, hoy, { activarVencimiento: true });
    assert.equal(r.accesoHasta, datos.sumarMeses(antes, 1, (await ficha(id)).diaPago));
    await hacer({ accion: 'anularPago', id, pagoId: `pago-${n}` });
    assert.equal('accesoHasta' in await raiz(uid), false);

    // Fecha muy atrasada: activar el vencimiento no bloquea a quien acaba de pagar
    const otra = await antigua(dia(-90));
    assert.equal((await pagar(otra.id, hoy, { activarVencimiento: true })).accesoHasta, datos.sumarMeses(hoy, 1));
});

test('cambiar el próximo pago mueve el acceso; el panel puede alargar o quitar el vencimiento', async () => {
    const { id, uid } = await conCuenta({ acceso: 'suscripcion', hasta: dia(20) });
    const correoCuenta = usuarios.get(uid);
    await hacer({ accion: 'guardarCliente', id, negocio: 'Tienda', proximoPago: dia(25), correoCuenta });
    assert.equal((await raiz(uid)).accesoHasta, dia(25));
    // Guardar sin tocar la fecha no pisa el acceso
    await db.doc(`users/${uid}`).update({ accesoHasta: dia(30) });
    await hacer({ accion: 'guardarCliente', id, negocio: 'Otro nombre', proximoPago: dia(25), correoCuenta });
    assert.equal((await raiz(uid)).accesoHasta, dia(30));

    await hacer({ accion: 'cambiarAcceso', uid, acceso: 'prueba', hasta: dia(8) });
    assert.deepEqual([(await raiz(uid)).accesoHasta, (await raiz(uid)).enPrueba, (await ficha(id)).proximoPago], [dia(8), true, dia(8)]);
    await hacer({ accion: 'cambiarAcceso', uid, acceso: 'libre' });
    assert.deepEqual([(await raiz(uid)).accesoHasta, (await raiz(uid)).enPrueba], [null, false]);

    assert.equal(datos.validarPanel({ accion: 'cambiarAcceso', uid, acceso: 'suscripcion', hasta: dia(-1) }).ok, false);
    assert.equal(datos.validarPanel({ accion: 'cambiarAcceso', uid, acceso: 'suscripcion' }).ok, false);
    assert.equal(datos.validarPanel({ accion: 'cambiarAcceso', uid, acceso: 'otro' }).ok, false);
    assert.equal((await hacer({ accion: 'cambiarAcceso', uid: ADMIN, acceso: 'prueba' })).ok, false);
});

test('la licencia permanente quita el vencimiento y no revive una fecha vieja', async () => {
    const { uid } = await conCuenta({ acceso: 'prueba' });
    await db.doc(`users/${uid}`).update({ accesoHasta: dia(-5) });
    const { claves: [clave] } = await hacer({ accion: 'generarLicencias', cantidad: 1 });
    assert.equal((await hacer({ accion: 'canjearLicencia', clave }, uid)).ok, true);
    assert.equal((await raiz(uid)).accesoHasta, null);
    assert.equal((await hacer({ accion: 'cambiarAcceso', uid, acceso: 'prueba' })).ok, false);
    await hacer({ accion: 'cambiarPlan', uid, plan: 'basico' });
    assert.equal(servidor.accesoVencido(await raiz(uid), Date.now()), false);
});

// ─── Reglas ──────────────────────────────────────────────────────────────
const marca = () => firebase.firestore.FieldValue.serverTimestamp();
const ahora = () => ({ fecha: new Date().toISOString(), createdAt: marca() });
const venta = { total: 10, metodoPago: 'efectivo', pago: 10, cambio: 0, items: [{ clave: '1', cantidad: 1 }] };

test('reglas: una cuenta vencida no lee ni escribe pasado el margen de 7 días', async () => {
    const casos = [[{ accesoHasta: dia(3) }, true], [{ accesoHasta: dia(-3) }, true], [{ accesoHasta: dia(-12) }, false],
        [{ accesoHasta: dia(-12), licenciaCompleta: true }, true], [{ accesoHasta: null }, true], [{}, true]];
    for (const [campos, entra] of casos) {
        const uid = uidNuevo('r');
        await sembrar(entorno, d => d.doc(`users/${uid}`).set({ accesoTotal: true, ...campos }));
        const propia = usarCuenta(entorno, uid, claimsDe());
        const comprobar = entra ? assertSucceeds : assertFails;
        await comprobar(propia.collection(`users/${uid}/productos`).get());
        await comprobar(propia.doc(`users/${uid}/ventas/v1`).set({ ...venta, ...ahora() }));
        await comprobar(propia.doc(`users/${uid}/productos/p`).set({ nombre: 'Pan', stock: 1 }));
        await comprobar(propia.doc(`users/${uid}/clavesProducto/k`).set({ x: 1 }));
        await assertSucceeds(propia.doc(`users/${uid}`).get());                       // siempre sabe su estado
        await assertFails(propia.doc(`users/${uid}`).update({ accesoHasta: dia(900) }));
        await assertFails(propia.doc(`users/${uid}`).update({ enPrueba: true }));
    }
    const nueva = uidNuevo('alta');
    await assertFails(usarCuenta(entorno, nueva).doc(`users/${nueva}`).set({ accesoTotal: false, accesoHasta: dia(900) }));
});

test('reglas: leer el vencimiento no topa con el límite de consultas en lotes grandes', async () => {
    const uid = uidNuevo('lote');
    await sembrar(entorno, d => d.doc(`users/${uid}`).set({ accesoTotal: true, accesoHasta: dia(3) }));
    const propia = usarCuenta(entorno, uid, claimsDe());
    const lote = propia.batch();
    for (let i = 0; i < 400; i++) lote.set(propia.doc(`users/${uid}/productos/p${i}`), { nombre: `P${i}`, stock: 1 });
    await assertSucceeds(lote.commit());
    // Venta con devolución en la misma cuenta: la regla que más documentos consulta
    await assertSucceeds(propia.doc(`users/${uid}/ventas/v1`).set({ ...venta, ...ahora() }));
    const dev = propia.batch();
    dev.set(propia.doc(`users/${uid}/ventas/d1`), { tipo: 'devolucion', ventaOriginalId: 'v1', total: -10, metodoPago: 'efectivo', items: venta.items, ...ahora() });
    dev.set(propia.doc(`users/${uid}/devolucionesVenta/v1`), { ventaOriginalId: 'v1', totalDevuelto: 10, ultimaDevolucionId: 'd1' });
    for (let i = 0; i < 50; i++) dev.update(propia.doc(`users/${uid}/productos/p${i}`), { stock: 2 });
    await assertSucceeds(dev.commit());
});
