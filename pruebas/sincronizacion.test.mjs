// sincronizacion.test.mjs - Sincronización incremental de storage.js (costos).
//
// Una colección que solo crece (gastos, ventas, abonos…) se lee completa la
// primera vez; después la app usa su caché y pide al servidor solo lo que
// cambió (`updatedAt` posterior a la marca guardada).
//
// El emulador corre sin caché persistente, así que para simular la caché del
// dispositivo entre "sesiones" se mantienen vivos listeners sobre cada
// documento ya leído (eso impide que el SDK los descarte de memoria).

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { crearEntorno, usarCuenta, sembrar, claimsDe, uidNuevo, perfilEnUso, modulo } from './entorno.mjs';

let entorno, StorageManager, decidirSincronizacion, DIAS_SINCRONIZACION_COMPLETA;

before(async () => {
    entorno = await crearEntorno();
    ({ StorageManager, decidirSincronizacion, DIAS_SINCRONIZACION_COMPLETA } = await modulo('storage.js'));
});
after(async () => { await entorno?.cleanup(); });
beforeEach(() => { globalThis.localStorage.clear(); perfilEnUso(); });

const espera = (ms) => new Promise(r => setTimeout(r, ms));
async function hasta(condicion, ms = 8000) {
    const fin = Date.now() + ms;
    while (Date.now() < fin) { if (condicion()) return true; await espera(50); }
    return false;
}

async function cuentaConGastos(n) {
    const uid = uidNuevo('sync');
    await sembrar(entorno, async db => {
        await db.doc(`users/${uid}`).set({ accesoTotal: true });
        for (let i = 0; i < n; i++) {
            await db.collection(`users/${uid}/gastos`).doc(`g${i}`).set({
                monto: 10 + i, concepto: `gasto ${i}`, fecha: new Date().toISOString(),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
        }
    });
    const db = usarCuenta(entorno, uid, claimsDe());
    return { uid, db };
}

/** Escritura desde "otro dispositivo" (otra instancia, sin reglas) */
const otroDispositivo = (uid, fn) => sembrar(entorno, db => fn(db.collection(`users/${uid}/gastos`)));

test('decidirSincronizacion: sin marca, sin persistencia o vencida = completa', () => {
    const ahora = Date.now();
    const bueno = { s: 100, n: 0, testigo: 'x', completa: ahora - 1000 };
    assert.equal(decidirSincronizacion(null), 'completa');
    assert.equal(decidirSincronizacion(bueno, { persistencia: false, ahora }), 'completa');
    assert.equal(decidirSincronizacion({ ...bueno, testigo: null }, { ahora }), 'completa');
    assert.equal(decidirSincronizacion({ ...bueno, completa: ahora - (DIAS_SINCRONIZACION_COMPLETA + 1) * 864e5 }, { ahora }), 'completa');
    assert.equal(decidirSincronizacion(bueno, { ahora }), 'incremental');
});

test('primera vez se lee todo y se guarda la marca; después solo llegan los cambios', async () => {
    const { uid, db } = await cuentaConGastos(3);

    // Sesión 1: completa
    let lista = [];
    const s1 = StorageManager.escuchar('gastos', docs => { lista = docs; }, { incremental: 'gastos' });
    assert.equal((await s1.primera).length, 3);
    assert.equal(StorageManager.modoSync.gastos, 'completa');
    assert.ok(await hasta(() => [...localStorage._m.keys()].some(k => k.includes(':gastos'))),
        'debe guardar la marca de sincronización');
    // "Caché del dispositivo": mantener los documentos leídos
    const fijar = ['g0', 'g1', 'g2'].map(id => db.collection(`users/${uid}/gastos`).doc(id).onSnapshot(() => {}));
    await espera(200);
    s1.detener();

    // Otro dispositivo agrega un gasto y anula otro mientras esta app está cerrada
    await otroDispositivo(uid, async col => {
        await col.doc('g9').set({ monto: 99, concepto: 'nuevo', fecha: new Date().toISOString(), updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
        await col.doc('g1').update({ anulado: true, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    });

    // Sesión 2: incremental (caché + cambios)
    lista = [];
    const s2 = StorageManager.escuchar('gastos', docs => { lista = docs; }, { incremental: 'gastos' });
    await s2.primera;
    assert.equal(StorageManager.modoSync.gastos, 'incremental');
    assert.ok(await hasta(() => lista.length === 4 && lista.find(g => g.id === 'g1')?.anulado === true),
        `debe ver los 4 gastos y la anulación (vio ${lista.map(g => g.id + (g.anulado ? '*' : '')).join(',')})`);

    // Y lo nuevo mientras está abierta también llega
    await otroDispositivo(uid, col => col.doc('g10').set({ monto: 5, concepto: 'otro', fecha: new Date().toISOString(), updatedAt: firebase.firestore.FieldValue.serverTimestamp() }));
    assert.ok(await hasta(() => lista.length === 5), 'debe recibir el gasto nuevo en vivo');

    // Lo que escribe este dispositivo aparece de inmediato (aunque no haya llegado al servidor)
    await db.collection(`users/${uid}/gastos`).doc('g11').set({ monto: 1, concepto: 'local', fecha: new Date().toISOString(), updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    assert.ok(await hasta(() => lista.some(g => g.id === 'g11')), 'debe mostrar la escritura local');

    s2.detener();
    fijar.forEach(f => f());
});

test('si el caché perdió el documento testigo se vuelve a leer todo', async () => {
    const { uid } = await cuentaConGastos(2);
    const s1 = StorageManager.escuchar('gastos', () => {}, { incremental: 'gastos' });
    await s1.primera;
    await espera(300);
    s1.detener();
    // Simula un caché borrado: el testigo apunta a un documento que el dispositivo no tiene
    const clave = [...localStorage._m.keys()].find(k => k.includes(':gastos'));
    assert.ok(clave, 'debe existir la marca');
    localStorage.setItem(clave, JSON.stringify({ ...JSON.parse(localStorage.getItem(clave)), testigo: 'no-esta-en-cache' }));

    let lista = [];
    const s2 = StorageManager.escuchar('gastos', docs => { lista = docs; }, { incremental: 'gastos' });
    assert.equal((await s2.primera).length, 2);
    assert.equal(StorageManager.modoSync.gastos, 'completa');
    assert.equal(lista.length, 2);
    s2.detener();
    void uid;
});
