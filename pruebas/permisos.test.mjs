// permisos.test.mjs - Permisos de empleados (V 1.7.4): dependencias entre casillas,
// secciones que se abren y cambios que llegan con la sesión abierta.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { instalarGlobales, modulo } from './entorno.mjs';

let UsuariosManager, ajustarDependencias;
before(async () => {
    instalarGlobales();
    globalThis.sessionStorage ??= globalThis.localStorage;
    ({ UsuariosManager, ajustarDependencias } = await modulo('usuarios.js'));
});

const empleado = (permisos, extra = {}) => ({ id: 'e1', nombre: 'Eva', rol: 'empleado', permisosV: 2, permisos, ...extra });
const dueno = { id: 'principal', nombre: 'Dueño', rol: 'administrador', esPrincipal: true };
function gestor(perfil, { pro = true, tarjeta = false } = {}) {
    globalThis.cuentaAccesoTotal = pro;
    globalThis.cuentaLicenciaCompleta = false;
    globalThis.cuentaComplementoTarjeta = tarjeta;
    const um = new UsuariosManager();
    um.usuarios = [dueno, perfil].filter((u, i, a) => a.indexOf(u) === i);
    um.usuarioActual = perfil;
    return um;
}

test('P-12: marcar un permiso marca lo que necesita; quitarlo quita lo que ya no sirve', () => {
    const marcar = ajustarDependencias(['pedidos_gestionar'], 'pedidos_gestionar');
    assert.deepEqual([...marcar.marcados].sort(), ['pedidos', 'pedidos_gestionar', 'proveedores']);
    const quitar = ajustarDependencias(['pedidos', 'pedidos_gestionar', 'ventas'], 'proveedores');
    assert.deepEqual([...quitar.marcados], ['ventas']);
    // Con una de las dos alternativas basta
    assert.deepEqual(ajustarDependencias(['reportes_ventas', 'ventas_devolver'], 'ventas_devolver').agregados, []);
    assert.deepEqual(ajustarDependencias(['dashboard', 'caja'], 'ventas').quitados, []);
});

test('una sección se abre solo si el perfil puede hacer algo en ella', () => {
    assert.equal(gestor(empleado(['ventas', 'caja'])).tienePermiso('productos'), false);
    assert.equal(gestor(empleado(['mercancia_recibir'])).tienePermiso('productos'), true);
    const compras = gestor(empleado(['pedidos_reportes']));
    assert.equal(compras.tienePermiso('reportes'), true);
    assert.equal(compras.tienePermiso('proveedores'), false);
});

test('P-01: los costos solo los ve el administrador o quien tiene el permiso', () => {
    assert.equal(gestor(dueno, { pro: false }).puedeVerCostos(), true);
    assert.equal(gestor(empleado(['dashboard', 'reportes_ventas'])).puedeVerCostos(), false);
    assert.equal(gestor(empleado(['costos'])).puedeVerCostos(), true);
});

test('el cobro con tarjeta en Básico depende del complemento', () => {
    assert.equal(gestor(dueno, { pro: false }).puedeCobrarConTarjeta(), false);
    assert.equal(gestor(dueno, { pro: false, tarjeta: true }).puedeCobrarConTarjeta(), true);
    assert.equal(gestor(dueno, { pro: true }).puedeCobrarConTarjeta(), true);
});

test('P-04: un cambio de otro equipo se aplica, y un perfil eliminado pierde el acceso', () => {
    const um = gestor(empleado(['ventas', 'caja']));
    const cambios = [];
    const llega = usuarios => { um.usuarios = usuarios; um._compararPerfilEnUso(c => cambios.push(c)); return cambios.at(-1); };
    assert.equal(llega([dueno, empleado(['ventas', 'caja'])]).tipo, 'lista');
    const quitado = llega([dueno, empleado(['ventas'])]);
    assert.deepEqual([quitado.tipo, quitado.perdidos], ['permisos', ['caja']]);
    assert.equal(um.tienePermiso('caja'), false);
    assert.deepEqual(llega([dueno]), { tipo: 'sin-acceso', motivo: 'eliminado' });
});

test('P-04: el equipo que perdió su perfil no entra solo como administrador', async () => {
    globalThis.currentUser = { uid: 'exigir-nip' };
    const um = gestor(dueno);
    assert.equal(um.entrarDirectoSiEsPerfilUnico(), true);
    um.exigirNIPEnEsteEquipo();
    assert.equal(um.entrarDirectoSiEsPerfilUnico(), false);
    um.verificarNIPDetallado = async () => ({ ok: true });
    await um.verificarNIP('principal', '1234');
    assert.equal(um.entrarDirectoSiEsPerfilUnico(), true);
});
