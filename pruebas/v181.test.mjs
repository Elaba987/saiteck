// v181.test.mjs - Correcciones de la V 1.8.1: hallazgos D, W e I de la auditoría
// de la V 1.8 que viven en los módulos. Los de reglas están en reglas.test.mjs.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo, perfilEnUso, modulo, RAIZ, MODULOS } from './entorno.mjs';

let entorno, m;
before(async () => {
    entorno = await crearEntorno();
    m = Object.assign({}, ...await Promise.all(['util.js', 'totales.js', 'productos.js', 'proveedores.js', 'cierre.js', 'ventas.js',
        'auditoria.js', 'storage.js', 'version.js', 'errores.js'].map(modulo)));
});
after(async () => { await entorno?.cleanup(); });
beforeEach(() => { globalThis.localStorage.clear(); perfilEnUso(); });

const leer = (...ruta) => fs.readFileSync(path.join(RAIZ, ...ruta), 'utf8');

test('D-16: el medio centavo sube, y una devolución redondea igual que su venta', () => {
    const casos = [[10.075, 10.08], [1.005, 1.01], [2.675, 2.68], [1.1 + 2.2, 3.3], [35.5 * 0.33, 11.72], [99999.995, 100000], [0, 0], [10.074, 10.07]];
    for (const [entra, sale] of casos) {
        assert.equal(m.redondearMoneda(entra), sale);
        assert.equal(m.redondearMoneda(-entra), sale === 0 ? 0 : -sale);
    }
    assert.ok(Object.is(m.redondearMoneda(-0.001), 0));
    assert.ok(Number.isNaN(m.redondearMoneda(NaN)));
});

test('D-20: un campo numérico solo acepta números escritos como los escribe una persona', () => {
    for (const malo of ['1e5', '0x1F', '12abc', '', ' ', '--1', '.', 'Infinity']) assert.ok(Number.isNaN(m.leerNumero(malo)), malo);
    for (const [t, n] of [['12', 12], [' 3.50 ', 3.5], ['.5', 0.5], ['-2', -2], ['5.', 5]]) assert.equal(m.leerNumero(t), n);
});

test('D-02: un resumen suelto y reciente no hace creer que todo lo anterior ya se compactó', () => {
    const seguidos = ['2026-10-05', '2026-10-04', '2026-10-03'];
    assert.equal(m.ultimoSinHueco(seguidos), '2026-10-05');
    assert.equal(m.ultimoSinHueco(['2026-10-20', ...seguidos]), '2026-10-05');
    assert.equal(m.ultimoSinHueco([]), null);
});

test('D-03: un producto dañado se muestra con 0 y dice qué dato revisar', () => {
    const p = m.repararProducto({ nombre: 'Pan', precioCompra: 5, precioVenta: null, stock: 'x' });
    assert.equal(p.precioVenta, 0);
    assert.equal(p.stock, 0);
    assert.deepEqual(p.datosDanados, ['precio de venta', 'stock']);
    const sano = { nombre: 'Pan', precioCompra: 5, precioVenta: 8, stock: -1 };
    assert.equal(m.repararProducto(sano), sano);
    const vm = new m.VentasManager();
    vm.setProductosManager({ obtenerPorId: () => p, obtenerPorClave: () => p });
    const r = vm.agregarConValidacion({ ...p, id: 'p' }, 1);
    assert.equal(r.success, false);
    assert.match(r.message, /precio válido/);
});

test('D-10: buscar productos y proveedores no exige acentos', () => {
    const pm = new m.ProductosManager();
    pm.productos = [{ nombre: 'Jamón de pavo', clave: 101 }, { nombre: 'Azúcar', clave: 202 }];
    assert.deepEqual(pm.buscar('jamon').map(p => p.clave), [101]);
    assert.deepEqual(pm.buscar('AZÚCAR').map(p => p.clave), [202]);
    assert.equal(pm.buscar('').length, 2);
    const pv = new m.ProveedoresManager();
    pv.proveedores = [{ nombre: 'Lácteos Peña' }];
    assert.equal(pv.buscar('lacteos pena').length, 1);
});

test('D-06: el resumen del día incluye la caja abierta la noche anterior', () => {
    const hoy = new Date();
    const alas = (dias, h) => new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + dias, h).toISOString();
    const turnos = [
        { id: 'noche', usuario: { nombre: 'Ana' }, apertura: alas(-1, 22), cierre: alas(0, 0), estado: 'cerrado', esperado: 1, contado: 1, diferencia: 0 },
        { id: 'abierto', usuario: { nombre: 'Beto' }, apertura: alas(-1, 21), estado: 'abierto', fondo: 0 },
        { id: 'viejo', usuario: { nombre: 'Caro' }, apertura: alas(-3, 9), cierre: alas(-3, 20), estado: 'cerrado', esperado: 1, contado: 1, diferencia: 0 }
    ];
    const ventas = new m.VentasManager();
    const caja = { turnos, retiros: [], calcular: () => ({ esperado: 0 }), turnosAbiertos: () => turnos.filter(t => t.estado === 'abierto') };
    const r = new m.CierreManager({ ventas, caja }).generar(hoy);
    const nombres = JSON.stringify(r);
    assert.match(nombres, /Ana/);
    assert.match(nombres, /Beto/);
    assert.doesNotMatch(nombres, /Caro/);
});

test('D-07: la auditoría de un periodo anterior se pide al servidor y se avisa si no cabe', async () => {
    const uid = uidNuevo('aud');
    const hace = d => new Date(Date.now() - d * 864e5);
    await sembrar(entorno, async db => {
        for (const d of [1, 100, 101, 400]) await db.doc(`users/${uid}/auditoria/a${d}`).set({ tipo: 'X', createdAt: hace(d), usuario: { id: 'principal' } });
    });
    usarCuenta(entorno, uid, claimsDe());
    const am = new m.AuditoriaManager();
    const { registros, truncado } = await am.consultarHistorial({ inicio: hace(200), fin: hace(50) });
    assert.deepEqual(registros.map(r => r.id), ['a100', 'a101']);
    assert.equal(truncado, false);
    assert.equal((await am.consultarHistorial()).registros.length, 4);
    const f = am.rangoDeFiltros({ periodo: 'rango', fechaInicio: '2026-01-31', fechaFin: '2026-02-01' });
    assert.equal(f.inicio.getDate(), 31);
    assert.equal(f.fin.getDate(), 2);                       // el día final cuenta completo
});

test('D-08: las ventas se escuchan en dos partes sin perder orden, pendientes ni marcas', async () => {
    const uid = uidNuevo('partes');
    const venta = (id, dias) => ({ id, total: 10, metodoPago: 'efectivo', items: [], fecha: new Date(Date.now() - dias * 864e5).toISOString(),
        createdAt: firebase.firestore.FieldValue.serverTimestamp(), updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    await sembrar(entorno, async db => {
        for (const [id, d] of [['hoy', 0], ['ayer', 0.9], ['semana', 7], ['mes', 30], ['vieja', 60]]) await db.doc(`users/${uid}/ventas/${id}`).set(venta(id, d));
    });
    const db = usarCuenta(entorno, uid, claimsDe());
    const vm = new m.VentasManager();
    const avisos = [];
    await vm.iniciarEscucha((v, e) => avisos.push([v.map(x => x.id), e]));
    assert.deepEqual(vm.obtenerTodas().map(v => v.id), ['hoy', 'ayer', 'semana', 'mes']);
    assert.ok(avisos.every(([ids]) => ids.length === 0 || ids.length >= 4), 'nunca se entrega media lista');
    await db.doc(`users/${uid}/ventas/nueva`).set({ ...venta('nueva', 0), pago: 10, cambio: 0, items: [{ clave: '1', cantidad: 1 }], fecha: new Date().toISOString() });
    assert.equal(vm.obtenerTodas()[0].id, 'nueva');
    vm.detenerEscucha();
    // Al actualizar desde la V 1.8 no se vuelve a descargar todo
    const clave = k => `saiteck:sync:v1:${uid}:${k}`;
    localStorage.clear();
    localStorage.setItem(clave('ventas:ventana45'), JSON.stringify({ v: 1, s: 5, n: 0, testigo: 'hoy', completa: Date.now() }));
    m.StorageManager.heredarMarca('ventas:ventana45', ['ventas:recientes']);
    assert.equal(JSON.parse(localStorage.getItem(clave('ventas:recientes'))).testigo, 'hoy');
});

test('D-17, I-03 y W-09: publicación sin HTML disfrazado de código ni acciones en línea', () => {
    const { hosting } = JSON.parse(leer('firebase.json'));
    const ultima = hosting.rewrites.at(-1);
    const captura = ruta => new RegExp(ultima.regex).test(ruta);
    assert.ok(captura('/'));
    assert.ok(captura('/reportes'));
    assert.ok(!captura('/js/modules/no-existe.js'));
    const csp = hosting.headers.flatMap(h => h.headers).find(h => h.key === 'Content-Security-Policy').value;
    const scripts = csp.match(/script-src ([^;]*)/)[1];
    assert.equal(scripts.trim(), "'self'");
    // Con esa política, un script o un onclick escrito en la página no funcionaría
    const enLinea = /<script(?![^>]*\bsrc=)[^>]*>|\son(click|change|input|submit|load|error)\s*=\s*["']/i;
    const paginas = ['public/index.html', 'public/home/index.html', 'public/home/terminos-y-condiciones.html', 'public/home/aviso-de-privacidad.html', 'public/js/app.js'];
    for (const f of [...paginas, ...fs.readdirSync(MODULOS).map(x => `public/js/modules/${x}`)]) assert.doesNotMatch(leer(...f.split('/')), enLinea, f);
});

test('D-09: cada campo de la página tiene nombre y cada botón de cerrar se anuncia', () => {
    const html = leer('public', 'index.html');
    const conFor = new Set([...html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map(x => x[1]));
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]));
    for (const id of conFor) assert.ok(ids.has(id), `la etiqueta apunta a ${id}, que no existe`);
    for (const [boton] of html.matchAll(/<button[^>]*(?:modal-close|escaner-close)[^>]*>/g)) assert.match(boton, /aria-label=/);
});

test('D-18: la versión de los términos que se pide aceptar es la publicada', () => {
    const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    const [a, mes, d] = m.VERSION_TERMINOS.split('-').map(Number);
    assert.ok(leer('public', 'home', 'terminos-y-condiciones.html').includes(`${d} de ${MESES[mes - 1]} de ${a}`));
});
