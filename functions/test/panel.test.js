// Panel SaiTeck (V 1.7): claves de licencia, fechas de pago y formulario público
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
