// avisos.test.mjs - V 1.10: notificaciones al celular. Horario, cuentas y envío del
// servidor contra el emulador; el servicio de notificaciones se simula.
// Necesita las dependencias de functions/ (cd functions && npm install).

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { RAIZ, crearEntorno, uidNuevo, modulo } from './entorno.mjs';

const requerir = createRequire(path.join(RAIZ, 'functions', 'index.js'));
const { initializeApp, deleteApp } = requerir('firebase-admin/app');
const { getFirestore } = requerir('firebase-admin/firestore');
const avisos = requerir('./avisos');

const ZONA = 'America/Mexico_City';              // UTC-6 todo el año
const en = (dia, hora, min = 0) => Date.parse(`${dia}T00:00:00Z`) + ((hora + 6) * 60 + min) * 60000;
const DOMINGO = '2026-12-27', LUNES = '2026-12-28';
const b64 = n => crypto.randomBytes(n).toString('base64url');
const suscripcionNueva = () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${b64(20)}`, keys: { p256dh: b64(65), auth: b64(16) } });

let entorno, app, db, recibidos, falla;
const deps = () => ({ db, enviar: async (s, aviso) => {
    if (falla) throw Object.assign(new Error('rechazado'), { statusCode: falla });
    recibidos.push({ endpoint: s.endpoint, ...aviso });
} });
before(async () => {
    entorno = await crearEntorno();
    app = initializeApp({ projectId: 'demo-saikiteck' }, 'avisos');
    db = getFirestore(app);
});
after(async () => { await deleteApp(app); await entorno.cleanup(); });
test.beforeEach(async () => {
    recibidos = []; falla = null;
    await db.recursiveDelete(db.collection('avisosEquipos'));
});

async function cuenta(datos = { accesoTotal: true }) {
    const uid = uidNuevo('avisos');
    const base = db.collection('users').doc(uid);
    await base.set(datos);
    await base.collection('perfiles').doc('principal').set({ nombre: 'Dueño', rol: 'administrador', esPrincipal: true });
    return { uid, base, token: { uid, perfilId: 'principal' } };
}
async function activar(c, horas, ahora, suscripcion = suscripcionNueva()) {
    const s = avisos.validarAvisos({ accion: 'guardar', zona: ZONA, ventas: null, proveedores: null, semana: null, ...horas, suscripcion });
    assert.ok(s.ok, s.error);
    const r = await avisos.ejecutar(deps(), s, c.token, ahora);
    return { ...r, endpoint: suscripcion.endpoint };
}
const venta = (dia, hora, total, costo, extra = {}) => ({
    dia, fecha: new Date(en(dia, hora)).toISOString(), total, metodoPago: 'efectivo',
    items: [{ cantidad: 1, producto: { precioCompra: costo } }], ...extra
});

test('solo se aceptan servicios de notificaciones conocidos y horas válidas', () => {
    const base = { accion: 'guardar', zona: ZONA, ventas: 21, proveedores: null, semana: null };
    const con = endpoint => avisos.validarAvisos({ ...base, suscripcion: { ...suscripcionNueva(), endpoint } }).ok;
    assert.ok(con('https://web.push.apple.com/abc'));
    assert.ok(con('https://updates.push.services.mozilla.com/wpush/v2/abc'));
    for (const malo of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/x', 'https://fcm.googleapis.com.malo.mx/x',
        'https://malo.mx/fcm.googleapis.com', 'https://fcm.googleapis.com:8443/x', null]) assert.ok(!con(malo), String(malo));
    const s = suscripcionNueva();
    for (const cambio of [{ ventas: 24 }, { ventas: '21' }, { ventas: undefined }, { ventas: null }, { zona: 'Marte/Uno' }]) {
        assert.equal(avisos.validarAvisos({ ...base, suscripcion: s, ...cambio }).ok, false, JSON.stringify(cambio));
    }
    assert.equal(avisos.validarAvisos(null).ok, false);
});

test('el siguiente envío respeta la hora, la zona y que la semana sea en domingo', () => {
    const e = { zona: ZONA, ventas: 21, proveedores: null, semana: null };
    assert.equal(avisos.siguienteEnvio(e, en(LUNES, 20, 59)), en(LUNES, 21));
    assert.equal(avisos.siguienteEnvio(e, en(LUNES, 21)), en('2026-12-29', 21));
    assert.equal(avisos.siguienteEnvio({ ...e, ventas: null, semana: 0 }, en(LUNES, 9)), en('2027-01-03', 0));
    assert.equal(avisos.siguienteEnvio({ ...e, ventas: null }, en(LUNES, 9)), null);
    assert.equal(avisos.siguienteEnvio({ ...e, zona: 'America/Tijuana' }, en(LUNES, 20)), en(LUNES, 23));   // 2 h antes que el centro
    assert.deepEqual(avisos.avisosDeLaHora({ ...e, semana: 21 }, en(DOMINGO, 21)), ['ventas', 'semana']);
    assert.deepEqual(avisos.avisosDeLaHora({ ...e, semana: 21 }, en(LUNES, 21)), ['ventas']);
});

test('el servidor calcula el costo igual que la app', async () => {
    const { costoItems, redondearMoneda } = await modulo('util.js');
    const items = [
        { cantidad: 3, producto: { precioCompra: 12.35 } }, { cantidad: 2 },
        { esGranel: true, gramos: 750, producto: { precioCompra: 41.5 } },
        { esGranel: true, gramos: 750, costoGranel: 0, producto: { precioCompra: 41.5 } }
    ];
    assert.equal(avisos.costoItems(items), costoItems(items));
    const r = avisos.resumir({ gastos: [], bajas: [], ventas: [{ total: 1.005, items }] });
    assert.equal(r.total, redondearMoneda(1.005));
    assert.equal(r.costo, redondearMoneda(costoItems(items)));
});

test('venta del día: resta costo, gastos y mermas; devoluciones y gastos anulados', async () => {
    const c = await cuenta();
    const v = c.base.collection('ventas');
    await v.add(venta(LUNES, 9, 1000, 600));
    await v.add(venta(LUNES, 20, 500, 300, { metodoPago: 'tarjeta' }));        // ya es martes en UTC
    await v.add(venta(LUNES, 20, -100, 60, { tipo: 'devolucion' }));
    await v.add(venta(DOMINGO, 20, 9999, 1));                                    // lunes en UTC, domingo en la tienda
    const fecha = new Date(en(LUNES, 12)).toISOString();
    await c.base.collection('gastos').add({ fecha, monto: 50 });
    await c.base.collection('gastos').add({ fecha, monto: 7000, anulado: true });
    await c.base.collection('bajasInventario').add({ fecha, costoPerdido: 10 });

    const noche = await avisos.avisoVentas(c.base, { zona: ZONA }, en(LUNES, 21));
    assert.equal(noche.titulo, 'Venta de hoy: $1,400.00');
    assert.match(noche.cuerpo, /Ganancia neta \$500\.00 en 2 tickets/);          // 1400 − 840 − 50 − 10
    assert.match(noche.cuerpo, /Efectivo \$900\.00 · Tarjeta \$500\.00 · Fiado \$0\.00/);
    assert.match(noche.cuerpo, /Hasta las 9:00/);
    const manana = await avisos.avisoVentas(c.base, { zona: ZONA }, en(LUNES, 8));
    assert.equal(manana.titulo, 'Venta de ayer: $9,999.00');
    assert.match((await avisos.avisoVentas(c.base, { zona: ZONA }, en('2026-12-30', 21))).titulo, /Sin ventas/);
});

test('semana: siete días contra los siete anteriores', async () => {
    const c = await cuenta();
    const v = c.base.collection('ventas');
    await v.add(venta(DOMINGO, 20, 700, 400));
    await v.add(venta('2026-12-21', 10, 500, 300));
    await v.add(venta('2026-12-20', 23, 1000, 100));
    await v.add(venta('2026-12-13', 12, 5000, 100));
    const a = await avisos.avisoSemana(c.base, { zona: ZONA }, en(DOMINGO, 21));
    assert.equal(a.titulo, 'Ganancia neta de la semana: $500.00');
    assert.match(a.cuerpo, /Ventas \$1,200\.00 \(20% más que la semana anterior\)/);
    assert.match(a.cuerpo, /21.*27/);
});

test('proveedores: los de hoy sin marcar y los de mañana, a cualquier hora', async () => {
    const c = await cuenta();
    const p = c.base.collection('proveedores');
    const a = (dia, hora) => avisos.avisoProveedores(c.base, { zona: ZONA }, en(dia, hora));
    await p.add({ nombre: 'Refrescos', fechaVisita: LUNES, visitaRealizada: false });
    for (const hora of [0, 8, 15, 23]) assert.deepEqual(await a(LUNES, hora), { titulo: 'Hoy viene 1 proveedor', cuerpo: 'Hoy: Refrescos' });
    await p.add({ nombre: 'Panadería', fechaVisita: '2026-12-29', visitaRealizada: false });
    await p.add({ nombre: 'Lácteos', fechaVisita: '2026-12-20', visitaRealizada: false });
    await p.add({ nombre: 'Ya vino', fechaVisita: LUNES, visitaRealizada: true });
    assert.equal((await a(LUNES, 15)).cuerpo, 'Hoy: Refrescos\nMañana: Panadería\nVisitas sin marcar: Lácteos');
    assert.equal((await a('2026-12-26', 8)), null);
    assert.equal((await a(DOMINGO, 21)).titulo, 'Mañana viene 1 proveedor');
    assert.equal(await a('2026-12-30', 21), null);
});

test('la tarea manda una sola vez, a su hora, y reprograma', async () => {
    const c = await cuenta();
    const { ok, endpoint } = await activar(c, { ventas: 21, semana: 21 }, en(LUNES, 10));
    assert.ok(ok);
    assert.equal((await avisos.enviarPendientes(deps(), en(LUNES, 20))).enviados, 0);
    // Dos corridas a la vez no lo repiten
    await Promise.all([avisos.enviarPendientes(deps(), en(LUNES, 21, 1)), avisos.enviarPendientes(deps(), en(LUNES, 21, 1))]);
    assert.deepEqual(recibidos.map(r => [r.endpoint, r.tipo]), [[endpoint, 'ventas']]);
    const [doc] = (await db.collection('avisosEquipos').get()).docs;
    assert.equal(doc.data().proximo, en('2026-12-29', 21));
    // Tras una caída larga no manda avisos viejos, pero sigue programado
    assert.equal((await avisos.enviarPendientes(deps(), en('2026-12-30', 9))).enviados, 0);
    assert.equal((await doc.ref.get()).data().proximo, en('2026-12-30', 21));
});

test('cuenta suspendida, vencida, sin plan o perfil sin rol no reciben; equipo dado de baja se borra', async () => {
    const cuantos = async () => (await db.collection('avisosEquipos').get()).size;
    for (const datos of [{ accesoTotal: true, suspendida: true }, { accesoTotal: true, accesoHasta: '2026-12-01' }]) {
        await activar(await cuenta(datos), { ventas: 21 }, en(LUNES, 10));
    }
    const basico = await cuenta({ accesoTotal: false });
    await basico.base.collection('proveedores').add({ nombre: 'X', fechaVisita: '2026-12-29' });
    await activar(basico, { proveedores: 21 }, en(LUNES, 10));
    assert.equal((await avisos.enviarPendientes(deps(), en(LUNES, 21))).enviados, 0);
    assert.equal(await cuantos(), 3);

    await db.recursiveDelete(db.collection('avisosEquipos'));
    const c = await cuenta();
    await activar(c, { ventas: 21 }, en(LUNES, 10));
    falla = 500;
    assert.equal((await avisos.enviarPendientes(deps(), en(LUNES, 21))).fallidos, 1);
    assert.equal(await cuantos(), 1);
    falla = 410;
    await avisos.enviarPendientes(deps(), en('2026-12-29', 21));
    assert.equal(await cuantos(), 0);

    falla = null;
    await activar(c, { ventas: 21 }, en(LUNES, 10));
    await c.base.collection('perfiles').doc('principal').set({ rol: 'empleado' });
    assert.equal((await avisos.enviarPendientes(deps(), en(LUNES, 21))).enviados, 0);
    assert.equal(await cuantos(), 0);
});

test('leer, probar y quitar solo sirven a la cuenta dueña del equipo; tope de equipos', async () => {
    const c = await cuenta(), otra = await cuenta();
    const { endpoint } = await activar(c, { ventas: 21 }, en(LUNES, 10));
    const hacer = (accion, token) => avisos.ejecutar(deps(), avisos.validarAvisos({ accion, endpoint }), token, en(LUNES, 11));
    assert.deepEqual((await hacer('leer', c.token)).avisos, { ventas: 21, proveedores: null, semana: null });
    assert.equal((await hacer('leer', otra.token)).avisos, null);
    assert.equal((await hacer('probar', otra.token)).ok, false);
    await hacer('quitar', otra.token);
    assert.equal((await hacer('probar', c.token)).enviados, 1);
    await hacer('quitar', c.token);
    assert.equal((await hacer('leer', c.token)).avisos, null);
    for (let i = 0; i < 10; i++) assert.ok((await activar(c, { ventas: 21 }, en(LUNES, 10))).ok);
    assert.equal((await activar(c, { ventas: 21 }, en(LUNES, 10))).codigo, 'limite');
});

test('la clave se crea una sola vez y la app no puede leer nada de esto', async () => {
    await db.collection('avisosConfig').doc('claves').delete();
    const clave = () => avisos.ejecutar(deps(), { accion: 'clave' }, { uid: 'x' }).then(r => r.clave);
    const [a, b] = await Promise.all([clave(), clave()]);
    assert.equal(a, b);
    assert.equal(Buffer.from(a, 'base64url').length, 65);
    const cliente = entorno.authenticatedContext('x').firestore();
    await assert.rejects(cliente.doc('avisosConfig/claves').get());
    await assert.rejects(cliente.collection('avisosEquipos').where('uid', '==', 'x').get());
});

test('el aviso de instalación sale solo en iPhone sin la app instalada', async () => {
    const { situacionDelEquipo, ayudaPermiso } = await modulo('avisos.js');
    const edge = { navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0' } };
    assert.match(ayudaPermiso('default', edge), /campana tachada.*izquierda/);
    assert.match(ayudaPermiso('denied', edge), /candado/);
    const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', serviceWorker: {} };
    const push = { PushManager: 1, Notification: 1 };
    assert.equal(situacionDelEquipo({ navigator: iphone }), 'instalar');
    assert.equal(situacionDelEquipo({ navigator: { ...iphone, standalone: true }, ...push }), 'listo');
    assert.equal(situacionDelEquipo({ navigator: { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5, serviceWorker: {} } }), 'instalar');
    assert.equal(situacionDelEquipo({ navigator: { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0, serviceWorker: {} } }), 'no-disponible');
    assert.equal(situacionDelEquipo({ navigator: { userAgent: 'Android', serviceWorker: {} }, ...push }), 'listo');
});
