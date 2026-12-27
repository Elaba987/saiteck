// bienvenida.js - Primer ingreso de una cuenta (D-18).
//
// Los Términos dicen que la contraseña que entrega SaikiTeck es temporal (4.1) y que
// se conserva la fecha y la versión aceptada por cada cuenta (2.3). Aquí se cumple:
//  · Cuenta nueva: no llega a los perfiles hasta elegir su contraseña y aceptar.
//  · Cuenta anterior: se le pide aceptar al administrador; puede dejarlo para después.
// Lo guarda el servidor en users/{uid}.claveTemporal y users/{uid}.terminos.

import { llamarFuncion } from './servidor.js';
import { mensajeDeError } from './errores.js';
import { VERSION_TERMINOS } from './version.js';
import { dialogos } from './dialogos.js';

const LARGO_MINIMO = 8;
const PAGINA_TERMINOS = '/home/terminos-y-condiciones.html';
const $ = id => document.getElementById(id);

/** Qué falta en el formulario, o '' si está bien */
export function revisarContrasena(clave, repetida) {
    if (clave.length < LARGO_MINIMO) return `La contraseña debe tener al menos ${LARGO_MINIMO} caracteres.`;
    if (clave !== repetida) return 'Las dos contraseñas no son iguales.';
    return '';
}

const registrar = (claveCambiada) =>
    llamarFuncion('panelSaiTeck', { accion: 'aceptarTerminos', version: VERSION_TERMINOS, claveCambiada }, 'SES-005');

export class Bienvenida {
    /** @param {object} ui  UIManager */
    constructor(ui) {
        this.ui = ui;
        this._claveLista = false;   // ya se cambió, falta avisar al servidor
        this._recordado = false;
    }

    inicializar() {
        $('formBienvenida')?.addEventListener('submit', (e) => { e.preventDefault(); this._guardar(); });
        $('btnBienvenidaSalir')?.addEventListener('click', () => window.pedirCierreDeSesion());
    }

    /** ¿Puede seguir a los perfiles? Si no, deja puesta la pantalla de primer ingreso. */
    async completa() {
        if (window.cuentaIngreso?.claveTemporal !== true) return true;
        $('bienvenidaCorreo').value = window.currentUser?.email || '';
        for (const id of ['authContainer', 'profileContainer', 'appContainer']) $(id).classList.add('hidden');
        $('bienvenidaContainer').classList.remove('hidden');
        $('bienvenidaClave').focus();
        return false;
    }

    async _guardar() {
        const error = $('bienvenidaError');
        const boton = $('btnBienvenida');
        const clave = $('bienvenidaClave').value;
        error.textContent = revisarContrasena(clave, $('bienvenidaClave2').value);
        if (error.textContent || boton.disabled) return;

        boton.disabled = true;
        try {
            if (!this._claveLista) {
                await window.auth.currentUser.updatePassword(clave);
                this._claveLista = true;
            }
            const r = await registrar(true);
            if (!r.ok) { error.textContent = r.error; return; }
            window.cuentaIngreso = { claveTemporal: false, terminos: VERSION_TERMINOS };
            $('formBienvenida').reset();
            $('bienvenidaContainer').classList.add('hidden');
            window.mostrarSeleccionPerfil();
        } catch (e) {
            const textos = {
                'auth/weak-password': 'Esa contraseña es muy fácil de adivinar. Elige otra.',
                'auth/requires-recent-login': 'Por seguridad, cierra sesión y vuelve a entrar con la contraseña temporal.'
            };
            error.textContent = textos[e?.code] || mensajeDeError('SES-005', 'No se pudo guardar. Revisa tu conexión e intenta de nuevo.', e);
        } finally {
            boton.disabled = false;
        }
    }

    async _pedirAceptacion() {
        for (;;) {
            const { id } = await dialogos.mostrar({
                tipo: 'info', titulo: 'Términos y Condiciones',
                mensaje: 'Para dejar constancia en tu cuenta, confirma que leíste y aceptas los Términos y Condiciones y el Aviso de Privacidad de SaikiTeck.',
                botones: [
                    { id: 'despues', texto: 'Más tarde', variante: 'secondary', cancelar: true },
                    { id: 'leer', texto: 'Leerlos', variante: 'secondary' },
                    { id: 'aceptar', texto: 'Acepto', variante: 'primary', predeterminado: true }
                ]
            });
            if (id !== 'leer') return id === 'aceptar';
            window.open(PAGINA_TERMINOS, '_blank', 'noopener');
        }
    }

    /** Cuentas que ya existían, o una versión nueva de los Términos: se recuerda una vez por apertura */
    async recordarTerminos() {
        const ingreso = window.cuentaIngreso;
        if (this._recordado || !ingreso || ingreso.terminos >= VERSION_TERMINOS || navigator.onLine === false) return;
        if (window.appInstance?.usuariosManager?.esAdministrador?.() !== true) return;
        this._recordado = true;
        if (!await this._pedirAceptacion()) return;
        const r = await registrar(false);
        if (r.ok) window.cuentaIngreso = { ...ingreso, terminos: VERSION_TERMINOS };
        else this.ui.error(r.error);
    }
}
