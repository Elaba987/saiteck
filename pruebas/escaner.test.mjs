// escaner.test.mjs - V 1.9.1: la cámara sigue abierta y no repite el código que sigue a la vista.

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { instalarGlobales, modulo } from './entorno.mjs';

test('Escaneo continuo: registra cada producto una vez, y otra pieza igual al volver a pasarla', async () => {
    instalarGlobales();
    globalThis.document ??= { getElementById: () => null };
    const { EscanerManager } = await modulo('escaner.js');
    const escaner = new EscanerManager();
    escaner._iniciarCamara = async () => { escaner.isScanning = true; };
    const leidos = [];
    await escaner.abrir((codigo) => { leidos.push(codigo); return { ok: true, texto: codigo }; }, { continuo: true });

    mock.timers.enable({ apis: ['Date'] });
    const ver = (codigo, ms = 500) => { mock.timers.tick(ms); escaner._alEscanear(codigo); };
    for (let i = 0; i < 10; i++) ver('111');            // sostenido 5 s frente a la cámara
    assert.deepEqual(leidos, ['111']);
    ver('222'); ver('111'); ver('ABC');                 // otro producto pasa junto; letras se ignoran
    assert.deepEqual(leidos, ['111', '222']);
    ver('111', 1500);                                   // se retiró y se volvió a pasar
    assert.deepEqual(leidos, ['111', '222', '111']);
    escaner.isScanning = false;
    ver('333');
    assert.equal(leidos.length, 3);
    mock.timers.reset();
});
