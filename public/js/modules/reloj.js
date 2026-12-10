// reloj.js - La hora del servidor, para que el día de una venta no dependa de
// un reloj mal puesto (T-02).
//
// Firestore pone la marca de tiempo del servidor al GUARDAR, pero la app
// necesita saber la fecha de la venta al momento de cobrar (a veces sin
// internet). Por eso se mide una vez cuánto se desfasa el reloj de este
// equipo respecto al del servidor y se corrige con ese desfase. El desfase se
// recuerda en el equipo: sirve también sin conexión.

import { StorageManager } from './storage.js';
import { aFechaISOLocal } from './util.js';

const CLAVE = 'saiteck_reloj';
const REVISAR_CADA_MS = 6 * 60 * 60 * 1000;   // vuelve a medir cada 6 h
const MAX_DESFASE_MS  = 366 * 24 * 60 * 60 * 1000; // más que esto no se cree

function leer() {
    try { return JSON.parse(localStorage.getItem(CLAVE)) || {}; } catch (_) { return {}; }
}

export const Reloj = {
    _desfase: null,

    /** Milisegundos que hay que SUMAR al reloj del equipo para igualar al servidor */
    desfaseMs() {
        if (this._desfase === null) {
            const d = Number(leer().desfaseMs);
            this._desfase = Number.isFinite(d) && Math.abs(d) < MAX_DESFASE_MS ? d : 0;
        }
        return this._desfase;
    },

    /** La hora actual según el servidor (o la del equipo si nunca se pudo medir) */
    ahora() { return new Date(Date.now() + this.desfaseMs()); },

    /** El día de hoy según el servidor, 'YYYY-MM-DD' en hora local */
    dia() { return aFechaISOLocal(this.ahora()); },

    /** ¿El reloj de este equipo está desfasado más de `toleranciaMin` minutos? */
    estaDesfasado(toleranciaMin = 3) {
        return Math.abs(this.desfaseMs()) > toleranciaMin * 60 * 1000;
    },

    /**
     * Mide el desfase contra el servidor: escribe una marca de tiempo del
     * servidor y la vuelve a leer del servidor. No bloquea: sin conexión, o si
     * falla, se queda con la última medición.
     * @returns {Promise<{ok: boolean, desfaseMs: number}>}
     */
    async sincronizar({ forzar = false } = {}) {
        const previo = leer();
        if (!forzar && Date.now() - Number(previo.medidoEn || 0) < REVISAR_CADA_MS) {
            return { ok: true, desfaseMs: this.desfaseMs(), reutilizado: true };
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            return { ok: false, desfaseMs: this.desfaseMs() };
        }
        try {
            const ref = StorageManager.getDocRef('relojServidor', 'ultimo');
            const antes = Date.now();
            await Promise.race([
                ref.set({ marca: StorageManager.marcaServidor() }),
                new Promise((_, rechazar) => setTimeout(() => rechazar(new Error('tiempo de espera')), 6000))
            ]);
            const snap = await ref.get({ source: 'server' });
            const despues = Date.now();
            const marca = snap.data()?.marca;
            const servidorMs = typeof marca?.toMillis === 'function' ? marca.toMillis() : null;
            if (servidorMs === null) return { ok: false, desfaseMs: this.desfaseMs() };

            // La marca se fijó en algún punto entre `antes` y `despues`: se toma el medio
            const desfase = Math.round(servidorMs - (antes + despues) / 2);
            if (Math.abs(desfase) >= MAX_DESFASE_MS) return { ok: false, desfaseMs: this.desfaseMs() };
            this._desfase = desfase;
            try { localStorage.setItem(CLAVE, JSON.stringify({ desfaseMs: desfase, medidoEn: Date.now() })); } catch (_) { /* sin almacenamiento */ }
            return { ok: true, desfaseMs: desfase };
        } catch (error) {
            console.warn('No se pudo medir el reloj del servidor:', error?.message || error);
            return { ok: false, desfaseMs: this.desfaseMs() };
        }
    }
};
