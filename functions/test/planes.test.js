// Planes Básico / Pro / Licencia completa: el servidor y el navegador deben tener las mismas listas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const planes = require('../planes');
const nip = require('../nip');

const RUTA_NAVEGADOR = path.join(__dirname, '..', '..', 'public', 'js', 'modules', 'planes.js');

/** Lee una lista literal `export const NOMBRE = [ 'a', 'b', ...OTRA ]` del módulo del navegador */
function listaDelNavegador(nombre, texto, conocidas = {}) {
    const m = texto.match(new RegExp(`export const ${nombre} = \\[([\\s\\S]*?)\\];`));
    assert.ok(m, `No se encontró ${nombre} en public/js/modules/planes.js`);
    return m[1].split(',').map(s => s.trim()).filter(Boolean).flatMap(s => {
        if (s.startsWith('...')) return conocidas[s.slice(3)];
        return [s.replace(/^'|'$/g, '')];
    });
}

test('las listas de permisos coinciden con public/js/modules/planes.js', () => {
    const texto = fs.readFileSync(RUTA_NAVEGADOR, 'utf8');
    const basico = listaDelNavegador('PERMISOS_BASICO', texto);
    const pro = listaDelNavegador('PERMISOS_PRO', texto, { PERMISOS_BASICO: basico });
    assert.deepEqual(basico, planes.PERMISOS_BASICO);
    assert.deepEqual(pro, planes.PERMISOS_PRO);
    for (const id of ['basico', 'pro', 'completa']) {
        const m = texto.match(new RegExp(`${id}: \\{[\\s\\S]*?usuariosAdicionales: (\\d+)`));
        assert.equal(Number(m[1]), planes.PLANES[id].usuariosAdicionales, `usuariosAdicionales de ${id}`);
    }
});

test('Básico: tickets y reporte de ventas, sin proveedores, pedidos ni reportes avanzados', () => {
    const b = planes.PLANES.basico;
    assert.equal(b.usuariosAdicionales, 1);
    for (const p of ['dashboard', 'productos', 'ventas', 'reportes', 'reportes_ventas', 'configuracion']) {
        assert.ok(b.permisos.includes(p), p);
    }
    for (const p of ['proveedores', 'pedidos', 'reportes_generar', 'pedidos_reportes']) {
        assert.ok(!b.permisos.includes(p), p);
    }
});

test('Pro: todo y 3 usuarios adicionales', () => {
    const p = planes.PLANES.pro;
    assert.equal(p.usuariosAdicionales, 3);
    for (const x of planes.PERMISOS_BASICO) assert.ok(p.permisos.includes(x));
    assert.ok(p.permisos.includes('proveedores_eliminar'));
    assert.equal(planes.planDeCuenta(true), p);
    assert.equal(planes.planDeCuenta(false), planes.PLANES.basico);
    assert.equal(planes.planDeCuenta(undefined), planes.PLANES.basico);
});

test('Licencia completa: lo mismo que Pro y 5 usuarios adicionales', () => {
    const c = planes.PLANES.completa;
    assert.equal(c.usuariosAdicionales, 5);
    assert.deepEqual(c.permisos, planes.PERMISOS_PRO);
    // licenciaCompleta basta por sí sola; solo cuenta el booleano true
    assert.equal(planes.planDeCuenta(false, true), c);
    assert.equal(planes.planDeCuenta(true, true), c);
    assert.equal(planes.planDeCuenta(true, false), planes.PLANES.pro);
    assert.equal(planes.planDeCuenta(false, 'true'), planes.PLANES.basico);

    const doc = datos => ({ exists: !!datos, data: () => datos });
    assert.equal(planes.planDeDocumento(doc({ accesoTotal: false, licenciaCompleta: true })), c);
    assert.equal(planes.planDeDocumento(doc({ accesoTotal: true })), planes.PLANES.pro);
    assert.equal(planes.planDeDocumento(doc(null)), planes.PLANES.basico);

    const perfiles = [{ id: 'principal', esPrincipal: true },
        ...[1, 2, 3, 4, 5, 6].map(n => ({ id: `u${n}`, createdAt: n }))];
    const activos = planes.perfilesHabilitados(perfiles, c);
    assert.equal(activos.size, 6);
    assert.ok(activos.has('u5') && !activos.has('u6'));
});

test('usuariosExtra se suma al plan y tolera valores mal capturados', () => {
    const limite = (...a) => planes.planDeCuenta(...a).usuariosAdicionales;
    assert.equal(limite(false, false, 2), 3);
    assert.equal(limite(true, false, 2), 5);
    assert.equal(limite(false, true, 2), 7);
    assert.equal(limite(true, false, '2'), 5);
    for (const malo of [undefined, null, 0, -4, 0.9, NaN, 'dos', '', true, {}]) assert.equal(limite(true, false, malo), 3, String(malo));
    assert.equal(limite(true, false, 9999), 3 + planes.USUARIOS_EXTRA_MAXIMO);
    // No altera el plan compartido ni sus permisos
    assert.equal(planes.PLANES.pro.usuariosAdicionales, 3);
    assert.deepEqual(planes.planDeCuenta(false, false, 2).permisos, planes.PERMISOS_BASICO);
    assert.equal(planes.planDeDocumento({ exists: true, data: () => ({ accesoTotal: true, usuariosExtra: 1 }) }).usuariosAdicionales, 4);
});

test('perfilesHabilitados: principal + los primeros por fecha de alta', () => {
    const ts = ms => ({ toMillis: () => ms });
    const perfiles = [
        { id: 'principal', esPrincipal: true },
        { id: 'c', createdAt: ts(300) },
        { id: 'a', createdAt: ts(100) },
        { id: 'b', createdAt: ts(200) },
        { id: 'd', createdAt: ts(400) }
    ];
    assert.deepEqual([...planes.perfilesHabilitados(perfiles, planes.PLANES.basico)].sort(), ['a', 'principal']);
    assert.deepEqual([...planes.perfilesHabilitados(perfiles, planes.PLANES.pro)].sort(), ['a', 'b', 'c', 'principal']);
});

test('claims: un administrador Básico no recibe el permiso de borrar proveedores', () => {
    const admin = { rol: 'administrador' };
    assert.equal(nip.calcularClaims('principal', admin, planes.PLANES.basico, 0).pProveedores, false);
    assert.equal(nip.calcularClaims('principal', admin, planes.PLANES.pro, 0).pProveedores, true);
    assert.equal(nip.calcularClaims('principal', admin, planes.PLANES.completa, 0).pProveedores, true);
    assert.equal(nip.calcularClaims('principal', admin, planes.PLANES.basico, 0).pEditar, true);
});
