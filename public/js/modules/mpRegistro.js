// mpRegistro.js - Registro de diagnóstico de Mercado Pago (V b.1.9.2).
//
// Muestra en Configuración → Terminales todo el proceso: conexión OAuth,
// llamadas a la API, Webhooks recibidos, renovación de la autorización y
// los pasos de cada cobro en esta pantalla.
//
//   users/{uid}/mpRegistro/{id}  { en, etapa, nivel, mensaje, detalle, origen, expiraEn }
//
// El servidor escribe sus entradas (origen 'servidor'); la app agrega las
// suyas (origen 'app'). Nunca se registran tokens ni datos de tarjeta.

import { StorageManager } from './storage.js';

const LIMITE = 100;
const DIAS_RETENCION = 30;

const ICONOS = { info: 'ℹ️', ok: '✅', aviso: '⚠️', error: '❌' };

export class RegistroMPManager {
    constructor() {
        this._entradas = [];
        this._detener = null;
    }

    /** Escucha las últimas entradas (más recientes primero) */
    iniciarEscucha(callback) {
        this.detenerEscucha();
        this._detener = StorageManager.onSnapshot('mpRegistro', (docs) => {
            this._entradas = docs;
            callback?.(docs);
        }, { orden: ['en', 'desc'], limite: LIMITE });
    }

    detenerEscucha() {
        if (this._detener) this._detener();
        this._detener = null;
        this._entradas = [];
    }

    obtenerEntradas() { return this._entradas; }

    /**
     * Agrega una entrada desde la app. Nunca lanza ni espera al servidor: un
     * fallo del registro no debe detener un cobro.
     */
    registrar(etapa, nivel, mensaje, detalle = null) {
        try {
            const entrada = {
                en:       StorageManager.marcaServidor(),
                etapa:    String(etapa || 'general').slice(0, 30),
                nivel:    ICONOS[nivel] ? nivel : 'info',
                mensaje:  String(mensaje || '').slice(0, 300),
                detalle:  detalle ? JSON.parse(JSON.stringify(detalle)) : null,
                origen:   'app',
                expiraEn: new Date(Date.now() + DIAS_RETENCION * 24 * 60 * 60 * 1000)
            };
            StorageManager.getUserCollection('mpRegistro').add(entrada)
                .catch(err => console.warn('[mpRegistro] No se pudo guardar:', err));
        } catch (err) {
            console.warn('[mpRegistro] No se pudo registrar:', err);
        }
        const linea = `[mpRegistro] ${etapa} ${nivel}: ${mensaje}`;
        if (nivel === 'error') console.error(linea, detalle || '');
        else console.log(linea, detalle || '');
    }

    // ─── PRESENTACIÓN ─────────────────────────────────────────────────────────

    icono(nivel) { return ICONOS[nivel] || ICONOS.info; }

    fecha(entrada) {
        const f = entrada?.en?.toDate ? entrada.en.toDate() : null;
        if (!f) return 'ahora';
        return f.toLocaleString('es-MX', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    /** Detalle en una línea legible */
    detalleTexto(entrada) {
        const d = entrada?.detalle;
        if (!d || typeof d !== 'object') return d ? String(d) : '';
        return Object.entries(d)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
            .join(' · ');
    }

    /** Todo el registro como texto, para copiarlo y enviarlo a soporte */
    aTexto() {
        return this._entradas.map(e => {
            const det = this.detalleTexto(e);
            return `${this.fecha(e)} [${e.origen || '-'}] ${e.etapa} ${e.nivel}: ${e.mensaje}${det ? ` (${det})` : ''}`;
        }).join('\n');
    }
}
