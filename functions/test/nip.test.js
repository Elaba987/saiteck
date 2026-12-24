// Sesión por dispositivo (A-07) y topes de los paquetes
const test = require('node:test');
const assert = require('node:assert/strict');
const nip = require('../nip');
const p = require('../paquetes');

const authFalso = ({ falla = false, previos = null } = {}) => {
    const llamadas = [];
    return {
        llamadas,
        createCustomToken: async (uid, claims) => {
            if (falla) throw new Error('signBlob denegado');
            llamadas.push(['token', uid, claims]);
            return 'TOKEN';
        },
        setCustomUserClaims: async (uid, claims) => { llamadas.push(['cuenta', uid, claims]); },
        getUser: async () => ({ customClaims: previos })
    };
};
const claims = { perfilId: 'emp1', perfilRol: 'empleado' };

test('A-07: los permisos van en la sesión del dispositivo, no en la cuenta', async () => {
    const auth = authFalso();
    assert.equal(await nip.emitirSesionPerfil(auth, 'u1', claims), 'TOKEN');
    assert.deepEqual(auth.llamadas, [['token', 'u1', claims]]);
});

test('A-07: borra los permisos que la versión anterior dejó en la cuenta', async () => {
    const auth = authFalso({ previos: { perfilRol: 'administrador' } });
    await nip.emitirSesionPerfil(auth, 'u1', claims);
    assert.deepEqual(auth.llamadas.at(-1), ['cuenta', 'u1', null]);
});

test('A-07: sin permiso para firmar usa el modo anterior y lo deja en el log', async () => {
    const auth = authFalso({ falla: true });
    const log = [];
    assert.equal(await nip.emitirSesionPerfil(auth, 'u1', claims, (...a) => log.push(a)), null);
    assert.deepEqual(auth.llamadas, [['cuenta', 'u1', claims]]);
    assert.match(log[0][0], /A-07/);
});

test('un paquete con nombres o precios fuera de tope se rechaza al leer la lista', () => {
    const r = p.parsearLista(`nombre,precio de venta\n${'x'.repeat(81)},10\nPan,1000000\nBolillo,3`);
    assert.equal(r.errores.length, 2);
    assert.deepEqual(r.productos.map(x => x.nombre), ['Bolillo']);
});
