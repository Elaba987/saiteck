// Panel SaikiTeck (V 1.7): acciones del servidor contra el emulador de Firestore,
// reglas de las colecciones nuevas y cálculos de la pantalla. Firebase Auth se simula.
// Necesita las dependencias de functions/ (cd functions && npm install).

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { RAIZ, crearEntorno, usarCuenta, claimsDe, uidNuevo, modulo } from './entorno.mjs';

const requerir = createRequire(path.join(RAIZ, 'functions', 'index.js'));
const { initializeApp, deleteApp } = requerir('firebase-admin/app');
const { getFirestore } = requerir('firebase-admin/firestore');
const panel = requerir('./panel');
const datos = requerir('./panelDatos');

const ADMIN = 'admin-saikiteck';
const usuarios = new Map([[ADMIN, 'rodrigo@saikiteck.mx']]);
const suspendidas = new Set();
const noExiste = () => Object.assign(new Error('no existe'), { code: 'auth/user-not-found' });
const auth = {
    async listUsers() { return { users: [...usuarios].map(([uid, email]) => ({ uid, email, disabled: suspendidas.has(uid), metadata: {} })) }; },
    async getUser(uid) { if (!usuarios.has(uid)) throw noExiste(); return { uid, email: usuarios.get(uid), disabled: suspendidas.has(uid) }; },
    async createUser({ email, password }) {
        if ([...usuarios.values()].includes(email)) throw Object.assign(new Error('existe'), { code: 'auth/email-already-exists' });
        assert.ok(password.length >= 12);
        const uid = uidNuevo('nueva'); usuarios.set(uid, email); return { uid };
    },
    async updateUser(uid, { disabled }) { if (disabled) suspendidas.add(uid); else suspendidas.delete(uid); },
    async getUserByEmail(correo) {
        const u = [...usuarios].find(([, e]) => e === correo);
        if (!u) throw noExiste();
        return { uid: u[0] };
    },
    async getUsers(ids) { return { users: ids.map(({ uid }) => ({ uid, email: usuarios.get(uid) })) }; }
};

let entorno, app, db;
const hacer = (cuerpo, uid = ADMIN) => {
    const s = datos.validarPanel(cuerpo);
    assert.ok(s.ok, s.error);
    return panel.ejecutar({ db, auth }, s, { uid, email: usuarios.get(uid) }, new Set([ADMIN]));
};
const cuentaNueva = () => { const uid = uidNuevo('cli'); usuarios.set(uid, `${uid}@x.mx`); return uid; };

before(async () => {
    entorno = await crearEntorno();
    app = initializeApp({ projectId: 'demo-saikiteck' }, 'panel');
    db = getFirestore(app);
});
after(async () => { await deleteApp(app); await entorno.cleanup(); });

test('ficha, cuenta ligada, plan y pagos de un cliente', async () => {
    const uid = cuentaNueva();
    let lista = await hacer({ accion: 'listarClientes' });
    assert.ok(lista.cuentasSinFicha.some(c => c.uid === uid && c.plan === 'basico'));
    assert.ok(!lista.cuentasSinFicha.some(c => c.uid === ADMIN));

    const ficha = { accion: 'guardarCliente', negocio: 'La Esquina', telefono: '5512345678', cuota: 379, proximoPago: '2027-01-31', correoCuenta: `${uid}@x.mx` };
    const { id } = await hacer(ficha);
    assert.equal((await hacer({ ...ficha, negocio: 'Otra' })).codigo, 'cuenta-ligada');
    assert.equal((await hacer({ ...ficha, correoCuenta: 'nadie@x.mx' })).codigo, 'cuenta-inexistente');

    await hacer({ accion: 'cambiarPlan', uid, plan: 'pro', usuariosExtra: 2 });
    assert.equal((await hacer({ accion: 'cambiarPlan', uid: 'no-hay', plan: 'pro' })).ok, false);
    lista = await hacer({ accion: 'listarClientes' });
    const cliente = lista.clientes.find(c => c.id === id);
    assert.equal(cliente.cuenta.plan, 'pro');
    assert.equal(cliente.cuenta.usuariosExtra, 2);

    const pago = { accion: 'registrarPago', id, pagoId: 'p1', monto: 379, fecha: '2027-01-30', metodo: 'transferencia' };
    assert.equal((await hacer(pago)).proximoPago, '2027-02-28');
    assert.equal((await hacer(pago)).repetido, true);                        // reintento: no se duplica
    // Editar la ficha con la fecha recortada a 28 no pierde el día 31
    await hacer({ ...ficha, id, proximoPago: '2027-02-28' });
    assert.equal((await hacer({ ...pago, pagoId: 'p2' })).proximoPago, '2027-03-31');
    // D-05: anular en cualquier orden deja la fecha como si esos pagos no existieran
    assert.equal((await hacer({ accion: 'anularPago', id, pagoId: 'p1' })).proximoPago, '2027-02-28');
    assert.equal((await hacer({ accion: 'anularPago', id, pagoId: 'p2' })).proximoPago, '2027-01-31');
    const { pagos } = await hacer({ accion: 'listarPagos', id });
    assert.equal(pagos.length, 2);
    assert.ok(pagos.every(p => p.anulado));
});

test('licencia: un solo uso, no se gasta de más y se puede anular', async () => {
    const [a, b] = [cuentaNueva(), cuentaNueva()];
    const { claves } = await hacer({ accion: 'generarLicencias', cantidad: 3, nota: 'Ana' });
    const canjear = (uid, clave) => hacer({ accion: 'canjearLicencia', clave }, uid);

    assert.deepEqual(await canjear(a, claves[0]), { ok: true, repetido: false });
    assert.equal((await db.doc(`users/${a}`).get()).data().licenciaCompleta, true);
    assert.equal((await canjear(a, claves[0])).repetido, true);
    assert.equal((await canjear(b, claves[0])).codigo, 'clave-usada');
    assert.equal((await canjear(a, claves[1])).codigo, 'ya-tiene');          // la clave sigue libre

    const { licencias } = await hacer({ accion: 'listarLicencias' });
    const usada = licencias.find(l => l.sufijo === claves[0].slice(-4) && l.estado === 'canjeada');
    assert.equal(usada.cuenta, `${a}@x.mx`);
    const libre = licencias.find(l => l.sufijo === claves[2].slice(-4) && l.estado === 'disponible');
    assert.equal((await hacer({ accion: 'anularLicencia', id: libre.id })).ok, true);
    assert.equal((await canjear(b, claves[2])).codigo, 'clave-anulada');
    assert.equal((await hacer({ accion: 'anularLicencia', id: usada.id })).ok, false);

    assert.equal((await canjear(b, claves[1])).ok, true);
    // Diez claves inventadas bloquean por una hora, aunque la siguiente sea buena
    const c = cuentaNueva();
    for (let i = 0; i < 10; i++) await canjear(c, 'LIC-0000-0000-0000-0000');
    assert.equal((await canjear(c, claves[1])).codigo, 'bloqueado');
});

test('solicitudes de la página de ventas: sin duplicar, con tope y convertibles en cliente', async () => {
    const enviar = (id, visitante = '1.1.1.1', red = '9.9.9.9') => panel.recibirSolicitud({ db },
        datos.validarFormulario({ id, nombre: 'Ana', telefono: '5512345678', ms: 9000 }), { visitante, red });
    const ids = Array.from({ length: 9 }, (_, i) => `solicitud-de-prueba-${i}`);
    assert.equal((await enviar(ids[0])).ok, true);
    assert.equal((await enviar(ids[0])).ok, true);
    assert.equal((await panel.pendientes(db)).solicitudesNuevas, 1);
    for (let i = 1; i < 8; i++) assert.equal((await enviar(ids[i])).ok, true);
    assert.equal((await enviar(ids[8])).codigo, 'limite');
    assert.equal((await enviar(ids[8], '2.2.2.2')).ok, true);

    const { id } = await hacer({ accion: 'guardarCliente', contacto: 'Ana', solicitudId: ids[0] });
    await hacer({ accion: 'estadoSolicitud', id: ids[1], estado: 'descartada' });
    await hacer({ accion: 'eliminarSolicitud', id: ids[2] });
    const { solicitudes } = await hacer({ accion: 'listarSolicitudes' });
    assert.equal(solicitudes.length, 8);
    assert.equal(solicitudes.find(s => s.id === ids[0]).clienteId, id);
    assert.equal((await panel.pendientes(db)).solicitudesNuevas, 6);
});

test('W-06: cambiar la dirección que dice el visitante no evade el tope de la red', async () => {
    const enviar = (i, red) => panel.recibirSolicitud({ db },
        datos.validarFormulario({ id: `solicitud-de-ataque-${red}-${i}`, nombre: 'Ana', telefono: '5512345678', ms: 9000 }), { visitante: `falsa-${i}`, red });
    let codigo;
    for (let i = 0; i < 61; i++) codigo = (await enviar(i, 'red-a')).codigo;
    assert.equal(codigo, 'limite');
    assert.equal((await enviar(0, 'red-b')).ok, true);
});

test('D-18: la aceptación de los términos guarda versión y fecha, una sola vez por versión', async () => {
    const uid = cuentaNueva();
    await db.doc(`users/${uid}`).set({ accesoTotal: true, claveTemporal: true });
    const leer = async () => (await db.doc(`users/${uid}`).get()).data();
    const aceptar = (version, claveCambiada = false) => hacer({ accion: 'aceptarTerminos', version, claveCambiada }, uid);
    assert.equal((await aceptar('2026-12-27')).ok, true);
    let c = await leer();
    assert.equal(c.claveTemporal, true);                       // aceptar no basta: falta cambiar la contraseña
    const primera = c.terminos.aceptadosEn;
    assert.equal(c.terminos.version, '2026-12-27');
    await aceptar('2026-12-27', true);
    c = await leer();
    assert.equal(c.claveTemporal, false);
    assert.ok(c.terminos.aceptadosEn.isEqual(primera));        // conserva cuándo aceptó
    await aceptar('2026-01-01');
    assert.equal((await leer()).terminos.version, '2026-12-27');
    assert.equal(datos.validarPanel({ accion: 'aceptarTerminos', version: 'x' }).ok, false);
});

test('cuenta nueva desde la ficha, suspensión e historial', async () => {
    const { id } = await hacer({ accion: 'guardarCliente', negocio: 'Nueva tienda' });
    const correo = `${uidNuevo('n')}@x.mx`;
    const r = await hacer({ accion: 'crearCuenta', id, correo, plan: 'pro', usuariosExtra: 1 });
    assert.match(r.contrasena, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    assert.equal(r.bitacora, undefined);
    assert.equal((await hacer({ accion: 'crearCuenta', id, correo: 'otro@x.mx', plan: 'pro' })).codigo, 'cuenta-ligada');
    const otra = await hacer({ accion: 'guardarCliente', negocio: 'Otra' });
    assert.equal((await hacer({ accion: 'crearCuenta', id: otra.id, correo, plan: 'pro' })).codigo, 'cuenta-existente');

    const ver = async () => (await hacer({ accion: 'listarClientes' })).clientes.find(c => c.id === id);
    const { uid, cuenta } = await ver();
    assert.equal(cuenta.plan, 'pro');
    await hacer({ accion: 'suspenderCuenta', uid, suspender: true });
    assert.equal((await ver()).cuenta.suspendida, true);
    await hacer({ accion: 'suspenderCuenta', uid, suspender: false });
    assert.equal((await ver()).cuenta.suspendida, false);
    assert.equal((await hacer({ accion: 'suspenderCuenta', uid: ADMIN, suspender: true })).ok, false);

    const { movimientos } = await hacer({ accion: 'listarBitacora' });
    const mios = movimientos.filter(m => m.texto.includes(correo)).map(m => m.texto);
    assert.equal(mios.length, 3);
    assert.match(mios[0], /^Reactivó/);
    assert.ok(!JSON.stringify(movimientos).includes(r.contrasena));   // la contraseña no queda guardada
    assert.match(movimientos[0].quien, /rodrigo@saikiteck\.mx/);
});

test('avisos: cuenta pagos vencidos y por vencer, sin archivados ni licencias', async () => {
    const antes = await panel.pendientes(db);
    const hoy = datos.hoyMexico();
    const con = (dias, extra = {}) => hacer({ accion: 'guardarCliente', negocio: 'A', proximoPago: datos.sumarDias(hoy, dias), ...extra });
    await con(-1); await con(0); await con(5); await con(6);
    const { id } = await con(-3);
    await hacer({ accion: 'archivarCliente', id, archivado: true });
    const uid = cuentaNueva();
    await hacer({ accion: 'cambiarPlan', uid, plan: 'completa' });
    await con(-3, { correoCuenta: `${uid}@x.mx` });
    const ahora = await panel.pendientes(db);
    assert.equal(ahora.pagosVencidos - antes.pagosVencidos, 1);
    assert.equal(ahora.pagosPorVencer - antes.pagosPorVencer, 2);
});

test('reglas: nadie lee ni escribe los datos del panel desde el navegador', async () => {
    const bd = usarCuenta(entorno, ADMIN, claimsDe());
    for (const ruta of ['clientesSaiTeck/a', 'clientesSaiTeck/a/pagos/b', 'clavesLicencia/a', 'solicitudesLanding/a', 'solicitudesLimite/a', 'bitacoraSaiTeck/a']) {
        await assert.rejects(bd.doc(ruta).get(), /permission|PERMISSION/, ruta);
        await assert.rejects(bd.doc(ruta).set({ x: 1 }), /permission|PERMISSION/, ruta);
    }
    // Una cuenta no se puede dar a sí misma el plan ni la licencia
    const uid = uidNuevo('plan');
    const propia = usarCuenta(entorno, uid, claimsDe());
    await propia.doc(`users/${uid}`).set({ accesoTotal: false });
    await assert.rejects(propia.doc(`users/${uid}`).update({ licenciaCompleta: true }), /permission|PERMISSION/);
});

test('pantalla: estado de pago, ingreso mensual, WhatsApp y clave escrita', async () => {
    const m = await modulo('panelSaikiTeck.js');
    const hoy = '2026-12-24';
    const c = (extra) => ({ periodo: 'mensual', cuota: 379, ...extra });
    assert.equal(m.estadoDePago(c({ proximoPago: '2026-12-23' }), hoy), 'vencido');
    assert.equal(m.estadoDePago(c({ proximoPago: '2026-12-24' }), hoy), 'porVencer');
    assert.equal(m.estadoDePago(c({ proximoPago: '2026-12-30' }), hoy), 'alCorriente');
    assert.equal(m.estadoDePago(c({ proximoPago: '2026-01-01', cuenta: { plan: 'completa' } }), hoy), 'licencia');
    assert.equal(m.estadoDePago({ periodo: 'anual', proximoPago: '2026-01-01', cuenta: { plan: 'completa' } }, hoy), 'vencido');
    assert.equal(m.ingresoMensual([c({}), { periodo: 'anual', cuota: 1200 }, c({ archivado: true }), { periodo: 'ninguno', cuota: 50 }], hoy), 479);
    assert.equal(m.enlaceWhatsApp('55 1234 5678'), 'https://wa.me/525512345678');
    assert.equal(m.enlaceWhatsApp('123'), '');
    assert.equal(m.formatearLicenciaEscrita('lic abcd1234efgh5678'), 'LIC-ABCD-1234-EFGH-5678');
});

test('complemento de cobro con tarjeta: se activa y se quita solo en Básico y queda en el historial', async () => {
    const uid = cuentaNueva();
    const cuenta = async () => (await hacer({ accion: 'listarClientes' })).cuentasSinFicha.find(c => c.uid === uid);
    assert.equal((await cuenta()).cobroTarjeta, false);
    assert.equal((await hacer({ accion: 'cambiarComplemento', uid, activo: true })).ok, true);
    assert.equal((await cuenta()).cobroTarjeta, true);
    assert.equal((await db.doc(`users/${uid}`).get()).data().complementoTarjeta, true);
    assert.equal((await hacer({ accion: 'cambiarComplemento', uid, activo: false })).ok, true);
    assert.equal((await cuenta()).cobroTarjeta, false);

    await hacer({ accion: 'cambiarPlan', uid, plan: 'basico', complementoTarjeta: true });
    assert.equal((await cuenta()).cobroTarjeta, true);
    await hacer({ accion: 'cambiarPlan', uid, plan: 'pro', complementoTarjeta: true });
    assert.equal((await cuenta()).cobroTarjeta, true);
    assert.equal((await hacer({ accion: 'cambiarComplemento', uid, activo: false })).ok, false);
    // Al volver a Básico no se queda activado por accidente
    await hacer({ accion: 'cambiarPlan', uid, plan: 'basico' });
    assert.equal((await cuenta()).cobroTarjeta, false);

    const correo = `${uid}@x.mx`;
    const lineas = (await hacer({ accion: 'listarBitacora' })).movimientos.map(r => JSON.stringify(r)).filter(t => t.includes(correo));
    assert.ok(lineas.some(t => t.includes('Activó el cobro con tarjeta')));
    assert.ok(lineas.some(t => t.includes('Quitó el cobro con tarjeta')));
});
