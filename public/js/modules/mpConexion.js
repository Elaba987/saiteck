// mpConexion.js - Conexión de la cuenta de Mercado Pago del negocio (OAuth).
//
// El servidor guarda el estado en users/{uid}/mercadoPago/conexion (solo lectura
// para la app):
//   { estado: 'conectada' | 'desconectada' | 'vencida', mpUserId, liveMode,
//     venceEn, motivo }
// motivo: 'usuario' (la desconectó un administrador en SaiTeck),
//         'revocada-en-mp' (Webhook mp-connect: se quitó el permiso desde Mercado Pago),
//         'renovacion-rechazada' | 'token-rechazado' (hay que volver a conectar).
//
// Flujo de conexión:
//   conectar() → el servidor devuelve la URL de Mercado Pago → el dueño autoriza
//   → Mercado Pago vuelve a SaiTeck con ?mp=conectada o ?mp=error&motivo=...
//   → leerRetornoOAuth() lo interpreta y limpia la URL.

import { StorageManager } from './storage.js';

const MENSAJES_ERROR = {
    'rechazada':         'Cancelaste la autorización en Mercado Pago.',
    'state-invalido':    'El enlace de regreso de Mercado Pago no es válido. Intenta conectar de nuevo.',
    'state-desconocido': 'Ese intento de conexión ya se usó o no existe. Intenta conectar de nuevo.',
    'state-vencido':     'Pasaron más de 10 minutos desde que iniciaste la conexión. Intenta de nuevo.',
    'sin-code':          'Mercado Pago no envió el código de autorización. Intenta de nuevo.',
    'canje-rechazado':   'Mercado Pago rechazó la autorización. Revisa la configuración de la aplicación e intenta de nuevo.',
    'cuenta-en-uso':     'Esa cuenta de Mercado Pago ya está conectada a otro negocio en SaiTeck.',
    'interno':           'Ocurrió un error en el servidor al conectar la cuenta. Intenta de nuevo.'
};

export class ConexionMPManager {
    /** @param {import('./mercadopago.js').MercadoPagoManager} mpManager */
    constructor(mpManager) {
        this._mp = mpManager;
        this._datos = null;
        this._cargado = false;
        this._detener = null;
        this._auditoria = null;
    }

    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    // ─── ESTADO ───────────────────────────────────────────────────────────────

    /**
     * Escucha el estado de la conexión. `callback(resumen, anterior)` se llama en
     * cada cambio; `anterior` permite detectar una desconexión hecha en Mercado Pago.
     */
    iniciarEscucha(callback) {
        this.detenerEscucha();
        this._detener = StorageManager.escucharDocumento('mercadoPago', 'conexion', (datos) => {
            const anterior = this._cargado ? this.resumen() : null;
            this._datos = datos;
            this._cargado = true;
            const actual = this.resumen();
            this._auditarRevocacion(anterior, actual);
            callback?.(actual, anterior);
        }, () => {
            this._cargado = true;
            callback?.(this.resumen(), null);
        });
    }

    detenerEscucha() {
        if (this._detener) this._detener();
        this._detener = null;
        this._datos = null;
        this._cargado = false;
    }

    estaCargada()   { return this._cargado; }
    estaConectada() { return this._datos?.estado === 'conectada'; }

    /** @returns {{estado, mpUserId, liveMode, venceEn, motivo, texto}} */
    resumen() {
        const d = this._datos || {};
        const estado = d.estado || 'sin-conectar';
        return {
            estado,
            mpUserId: d.mpUserId || null,
            liveMode: d.liveMode === true,
            venceEn:  Number(d.venceEn) || null,
            motivo:   d.motivo || null,
            texto:    this._texto(estado, d.motivo)
        };
    }

    _texto(estado, motivo) {
        if (estado === 'conectada')   return 'Cuenta de Mercado Pago conectada';
        if (estado === 'vencida')     return 'La autorización venció o fue rechazada: vuelve a conectar la cuenta';
        if (estado === 'desconectada') {
            return motivo === 'revocada-en-mp'
                ? 'Se quitó el permiso a SaiTeck desde Mercado Pago: vuelve a conectar la cuenta para cobrar con terminal'
                : 'Cuenta de Mercado Pago desconectada';
        }
        return 'Aún no conectas tu cuenta de Mercado Pago';
    }

    /** Una revocación hecha desde Mercado Pago queda en la auditoría del negocio */
    _auditarRevocacion(anterior, actual) {
        if (anterior?.estado === 'conectada' && actual.estado === 'desconectada' && actual.motivo === 'revocada-en-mp') {
            this._auditoria?.registrar('MP_CUENTA_REVOCADA', { cuentaMP: anterior.mpUserId || '-' });
        }
    }

    // ─── ACCIONES ─────────────────────────────────────────────────────────────

    /** Lleva al usuario a la página de autorización de Mercado Pago */
    async conectar() {
        try {
            const url = await this._mp.obtenerUrlConexion();
            window.location.assign(url);
            return { success: true };
        } catch (err) {
            console.error('[ConexionMP] No se pudo iniciar la conexión:', err);
            this._mp._log('oauth', 'error', 'No se pudo iniciar la conexión desde la app', { http: err.status || null, codigo: err.codigo || null, error: err.message });
            return { success: false, mensaje: this._mp._mensajeAmigable(err) };
        }
    }

    async desconectar() {
        const cuenta = this._datos?.mpUserId || '-';
        const resultado = await this._mp.desconectarCuenta();
        if (resultado.success) this._auditoria?.registrar('MP_CUENTA_DESCONECTADA', { cuentaMP: cuenta });
        return resultado;
    }

    /**
     * Interpreta el regreso desde Mercado Pago (?mp=conectada | ?mp=error&motivo=)
     * y lo quita de la URL para que no se repita al recargar.
     * @returns {null | {exito: boolean, mensaje: string}}
     */
    static leerRetornoOAuth() {
        const params = new URLSearchParams(window.location.search);
        const mp = params.get('mp');
        if (!mp) return null;
        const motivo = params.get('motivo') || '';

        params.delete('mp');
        params.delete('motivo');
        const resto = params.toString();
        window.history.replaceState(null, '', `${window.location.pathname}${resto ? `?${resto}` : ''}${window.location.hash}`);

        if (mp === 'conectada') {
            return { exito: true, mensaje: 'Tu cuenta de Mercado Pago quedó conectada. Ya puedes listar tus terminales y cobrar.' };
        }
        return { exito: false, mensaje: MENSAJES_ERROR[motivo] || 'No se pudo conectar la cuenta de Mercado Pago.' };
    }
}
