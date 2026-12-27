// NIP temporal: el que asigna otra persona se reemplaza al entrar por primera vez
const test = require('node:test');
const assert = require('node:assert/strict');
const nip = require('../nip');

test('solo es temporal el NIP que asigna otra persona', () => {
    const admin = { perfilId: 'principal', perfilRol: 'administrador' };
    assert.equal(nip.asignadoPorOtro('empleado1', admin), true);
    assert.equal(nip.asignadoPorOtro('empleado1', { perfilId: 'empleado1' }), false);
    assert.equal(nip.asignadoPorOtro('principal', admin), false);
    assert.equal(nip.asignadoPorOtro('principal', {}), false);               // alta de la cuenta
    assert.equal(nip.asignadoPorOtro('admin2', { perfilId: 'admin2', perfilRol: 'administrador' }), false);
});
