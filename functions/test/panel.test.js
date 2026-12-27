// Panel SaikiTeck (V 1.7): claves de licencia, fechas de pago y formulario público
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../panelDatos');
const paquetes = require('../paquetes');

test('las claves de licencia no se confunden con las de paquetes', () => {
    const c = p.generarClaveLicencia();
    assert.match(c, /^LIC-[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    const n = p.normalizarClaveLicencia(c);
    assert.equal(n.length, 16);
    assert.equal(p.normalizarClaveLicencia(c.toLowerCase().replaceAll('-', ' ')), n);
    assert.equal(paquetes.normalizarClave(c), null);                       // no sirve como paquete
    assert.equal(p.normalizarClaveLicencia(paquetes.generarClave()), null); // ni al revés
    assert.notEqual(p.huellaLicencia(n), paquetes.huellaClave(n));
});

test('la fecha de pago avanza respetando el día y los meses cortos', () => {
    assert.equal(p.sumarMeses('2027-01-31', 1), '2027-02-28');
    assert.equal(p.sumarMeses('2027-02-28', 1, 31), '2027-03-31');
    assert.equal(p.sumarMeses('2026-12-15', 1), '2027-01-15');
    assert.equal(p.sumarMeses('2028-02-29', 12), '2029-02-28');
    assert.equal(p.siguientePago({ periodo: 'mensual', proximoPago: '2026-12-05', diaPago: 5 }, '2026-12-20'), '2027-01-05');
    assert.equal(p.siguientePago({ periodo: 'anual', proximoPago: null }, '2026-12-20'), '2027-12-20');
    assert.equal(p.siguientePago({ periodo: 'ninguno', proximoPago: null }, '2026-12-20'), null);
    assert.equal(p.fechaValida('2026-02-30'), false);
    assert.equal(p.hoyMexico(new Date('2026-12-25T02:00:00Z')), '2026-12-24');
});

test('valida lo que llega al panel', () => {
    const v = p.validarPanel;
    assert.equal(v({ accion: 'x' }).ok, false);
    assert.equal(v(null).ok, false);
    assert.equal(v({ accion: 'guardarCliente' }).ok, false);
    assert.equal(v({ accion: 'guardarCliente', negocio: 'A', cuota: '-1' }).ok, false);
    assert.equal(v({ accion: 'guardarCliente', negocio: 'A', id: 'a/b' }).ok, false);
    assert.equal(v({ accion: 'guardarCliente', negocio: 'A', proximoPago: '2026-13-01' }).ok, false);
    const c = v({ accion: 'guardarCliente', negocio: ' A ', cuota: '379', proximoPago: '2027-01-05', correoCuenta: 'Ana@X.mx' });
    assert.equal(c.ficha.cuota, 379);
    assert.equal(c.ficha.correoCuenta, 'ana@x.mx');
    assert.equal(v({ accion: 'guardarCliente', negocio: 'A', periodo: 'ninguno', proximoPago: '2027-01-05' }).ficha.proximoPago, null);
    assert.equal(v({ accion: 'cambiarPlan', uid: 'u', plan: 'gratis' }).ok, false);
    assert.equal(v({ accion: 'cambiarPlan', uid: 'u', plan: 'pro', usuariosExtra: 51 }).ok, false);
    assert.equal(v({ accion: 'registrarPago', id: 'c', pagoId: 'p', monto: 0, fecha: '2026-12-24', metodo: 'efectivo' }).ok, false);
    assert.equal(v({ accion: 'generarLicencias', cantidad: 51 }).ok, false);
});

test('formulario público: valida, descarta bots y tiene tope diario', () => {
    const bueno = { nombre: 'Ana', telefono: '55 1234-5678', ms: 9000, sitio: '', id: '0b0f2a4e-1111-4222-8333-444455556666' };
    const r = p.validarFormulario(bueno);
    assert.equal(r.id, bueno.id);
    assert.equal(r.datos.nombre, 'Ana');
    assert.equal(p.validarFormulario({ ...bueno, sitio: 'http://spam' }).bot, true);
    assert.equal(p.validarFormulario({ ...bueno, ms: 200 }).bot, true);
    assert.equal(p.validarFormulario({ ...bueno, telefono: '123' }).ok, false);
    assert.equal(p.validarFormulario({ ...bueno, nombre: '  ' }).ok, false);
    assert.equal(p.validarFormulario({ ...bueno, mensaje: 'x'.repeat(5000) }).datos.mensaje.length, 1000);
    assert.notEqual(p.validarFormulario({ ...bueno, id: '../otra/coleccion' }).id, '../otra/coleccion');
    assert.equal(p.cabeSolicitud({}, 'a'), true);
    assert.equal(p.cabeSolicitud({ total: 8, conexiones: { a: p.MAX_POR_CONEXION } }, 'a'), false);
    assert.equal(p.cabeSolicitud({ total: 8, conexiones: { a: p.MAX_POR_CONEXION } }, 'b'), true);
    assert.equal(p.cabeSolicitud({ total: p.MAX_POR_DIA }, 'b'), false);
});

test('D-04: un pago nunca acorta el acceso que ya tenía la cuenta', () => {
    const cliente = { periodo: 'mensual', proximoPago: null, diaPago: null };
    const r = p.cubrirPago(cliente, '2026-12-27', { yaVence: true, accesoHasta: '2027-01-20', hoy: '2026-12-27' });
    assert.equal(r.proximoPago, '2027-02-20');
    const vieja = p.cubrirPago({ ...cliente, proximoPago: '2026-12-01', diaPago: 1 }, '2026-12-27', { yaVence: true, accesoHasta: '2027-01-20', hoy: '2026-12-27' });
    assert.ok(vieja.proximoPago > '2027-01-20');
});

test('D-05: anular dos pagos deja la fecha original en cualquier orden', () => {
    const p1 = { id: 'p1', fecha: '2026-12-01', periodo: 'mensual', proximoAnterior: '2026-12-10', diaAnterior: 10, proximoNuevo: '2027-01-10' };
    const p2 = { id: 'p2', fecha: '2026-12-02', periodo: 'mensual', proximoAnterior: '2027-01-10', diaAnterior: 10, proximoNuevo: '2027-02-10' };
    const r = p.rehacerPagos(p1, [p2], 'mensual');
    assert.equal(r.ultimo, '2027-02-10');
    assert.equal(r.final.proximoPago, '2027-01-10');
    assert.equal(r.cambios[0].proximoAnterior, '2026-12-10');
    assert.equal(p.rehacerPagos({ ...p2, ...r.cambios[0] }, [], 'mensual').final.proximoPago, '2026-12-10');
});

test('W-06: el tope por red no depende de lo que diga el visitante', () => {
    const req = (h) => ({ get: k => h[k.toLowerCase()], ip: '10.0.0.1' });
    const a = p.conexionesDe(req({ 'x-forwarded-for': '1.1.1.1, 8.8.8.8' }));
    const b = p.conexionesDe(req({ 'x-forwarded-for': '2.2.2.2, 8.8.8.8' }));
    assert.notEqual(a.visitante, b.visitante);
    assert.equal(a.red, b.red);
    assert.equal(p.cabeSolicitud({ total: 60, redes: { r: p.MAX_POR_RED } }, 'nuevo', 'r'), false);
});
