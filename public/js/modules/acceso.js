// acceso.js - Prueba gratis y periodo pagado (V 1.8), del lado del cliente.
//
// users/{uid}.accesoHasta es el último día con acceso. Al día siguiente, a las
// 4:00 a. m. del centro de México, la app se cambia por la pantalla de bloqueo y
// vuelve sola cuando SaikiTeck registra el pago. Los datos no se tocan, y las ventas
// que quedaron sin enviar se siguen enviando detrás de esa pantalla.
//
// Cuándo vence lo decide planes.js; firestore.rules lo hace cumplir en el servidor.

import { accesoVencido, DIAS_CONSERVACION } from './planes.js';
import { Reloj } from './reloj.js';
import { StorageManager } from './storage.js';
import { llamarFuncion } from './servidor.js';
import { enlaceWhatsApp, formatearLicenciaEscrita } from './panelSaikiTeck.js';
import { escaparHTML as esc, fechaLocalDesdeISO, sumarDiasISO } from './util.js';

const WHATSAPP_SAIKITECK = '5627744203';
const DIAS_AVISO = 5;             // un plan pagado avisa desde 5 días antes; la prueba, siempre
const CADA_CUANTO_REVISAR_MS = 60 * 1000;

const $ = id => document.getElementById(id);
const fechaLarga = iso => fechaLocalDesdeISO(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' });

/** Días completos que faltan de `hoy` a `hasta` (0 = hoy es el último) */
export function diasRestantes(hasta, hoy) {
    return Math.max(0, Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${hoy}T00:00:00Z`)) / 86400000));
}

/** Aviso para el administrador, o '' si no hay nada que avisar */
export function textoAviso(cuenta, hoy) {
    if (!cuenta?.accesoHasta || cuenta.licenciaCompleta === true) return '';
    const dias = diasRestantes(cuenta.accesoHasta, hoy);
    const cuando = dias === 0 ? 'termina hoy' : dias === 1 ? 'termina mañana' : `termina en ${dias} días, el ${fechaLarga(cuenta.accesoHasta)}`;
    if (cuenta.enPrueba) return `Tu prueba gratis ${cuando}. Contrata un plan para seguir usando SaikiTeck con todo lo que ya registraste.`;
    return dias > DIAS_AVISO ? '' : `Tu periodo pagado ${cuando}. Si tu pago no se registra a tiempo, el acceso se bloquea al día siguiente.`;
}

export class ControlAcceso {
    /** @param {object} ui  UIManager */
    constructor(ui) {
        this.ui = ui;
        this._bloqueado = false;
    }

    inicializar() {
        $('btnAccesoRevisar')?.addEventListener('click', () => this._volverARevisar());
        $('btnAccesoLicencia')?.addEventListener('click', () => this._activarLicencia());
        // El mismo cierre de sesión de la pantalla de perfiles: avisa si hay ventas sin enviar
        $('btnAccesoSalir')?.addEventListener('click', () => $('btnLogoutFromProfiles').click());
    }

    /**
     * Antes de mostrar los perfiles: ¿la cuenta tiene acceso? Si no, deja puesta la
     * pantalla de bloqueo. También empieza a vigilar cambios.
     */
    async permitido() {
        this._vigilar();
        await this._revisar();
        return !this._bloqueado;
    }

    _vigilar() {
        if (this._reloj) return;
        this._reloj = setInterval(() => this._revisar(), CADA_CUANTO_REVISAR_MS);
        // Un pago registrado (o una prueba nueva) llega aquí sin recargar la página
        window.db.collection('users').doc(window.currentUser.uid).onSnapshot(snap => {
            if (!snap.exists) return;
            const d = snap.data();
            window.cuentaAcceso = { accesoHasta: d.accesoHasta ?? null, enPrueba: d.enPrueba === true, licenciaCompleta: d.licenciaCompleta === true };
            this._revisar();
        }, error => console.warn('[SES-003] No se pudo vigilar el acceso de la cuenta', error));
    }

    async _revisar() {
        let vencido = accesoVencido(window.cuentaAcceso, Reloj.ahora().getTime());
        if (vencido && !this._bloqueado && StorageManager.hayRed()) {
            // Un equipo con la fecha adelantada no debe bloquear a quien sí pagó
            await Reloj.sincronizar({ forzar: true });
            vencido = accesoVencido(window.cuentaAcceso, Reloj.ahora().getTime());
        }
        if (vencido) this._bloquear();
        else if (this._bloqueado) await this._liberar();
        else this.pintarAviso();
    }

    _bloquear() {
        const { accesoHasta, enPrueba } = window.cuentaAcceso;
        $('accesoTitulo').textContent = enPrueba ? 'Tu prueba gratis terminó' : 'Tu periodo de uso terminó';
        $('accesoTexto').textContent = `${enPrueba ? 'Tu prueba' : 'Tu periodo pagado'} llegó hasta el ${fechaLarga(accesoHasta)}. `
            + `${enPrueba ? 'Contrata un plan' : 'Renueva tu plan'} y vuelves a entrar con todo lo que registraste.`;
        $('accesoDatos').textContent = `Tus datos se conservan hasta el ${fechaLarga(sumarDiasISO(accesoHasta, DIAS_CONSERVACION))}.`;
        $('accesoCuenta').textContent = window.currentUser?.email || '';
        $('btnAccesoWhatsApp').href = enlaceWhatsApp(WHATSAPP_SAIKITECK, enPrueba
            ? `Hola, terminó mi prueba de SaikiTeck y quiero contratar un plan. Mi cuenta es ${window.currentUser?.email || ''}.`
            : `Hola, quiero renovar mi plan de SaikiTeck. Mi cuenta es ${window.currentUser?.email || ''}.`);
        if (this._bloqueado) return;
        this._bloqueado = true;
        window.accesoBloqueado = true;           // mostrarApp() ya no abre la app
        document.body.classList.add('acceso-bloqueado');
        for (const id of ['authContainer', 'profileContainer', 'appContainer']) $(id).classList.add('hidden');
        $('accesoContainer').classList.remove('hidden');
    }

    async _liberar() {
        this._bloqueado = false;
        // Lo que faltaba por enviar sale antes de recargar
        try { await Promise.race([window.db.waitForPendingWrites(), new Promise(r => setTimeout(r, 5000))]); } catch (_) { /* se envía al volver */ }
        window.location.reload();
    }

    async _volverARevisar() {
        const boton = $('btnAccesoRevisar');
        boton.disabled = true;
        try {
            const snap = await window.db.collection('users').doc(window.currentUser.uid).get({ source: 'server' });
            const d = snap.data() || {};
            window.cuentaAcceso = { accesoHasta: d.accesoHasta ?? null, enPrueba: d.enPrueba === true, licenciaCompleta: d.licenciaCompleta === true };
            await Reloj.sincronizar({ forzar: true });
            await this._revisar();
            if (this._bloqueado) this.ui.info('Tu pago todavía no aparece registrado. Escríbenos por WhatsApp y lo revisamos.');
        } catch (_) {
            this.ui.error('Necesitas conexión a internet para revisar tu cuenta.');
        } finally {
            boton.disabled = false;
        }
    }

    /** Quien compró la licencia permanente la activa desde aquí: no puede llegar a Configuración */
    async _activarLicencia() {
        const escrita = await this.ui.prompt('Escribe la clave de tu licencia permanente. Es de un solo uso y queda ligada a esta cuenta.', '',
            { titulo: 'Activar licencia', etiqueta: 'Clave', placeholder: 'LIC-XXXX-XXXX-XXXX-XXXX', textoAceptar: 'Activar' });
        if (!escrita?.trim()) return;
        const r = await llamarFuncion('panelSaiTeck', { accion: 'canjearLicencia', clave: formatearLicenciaEscrita(escrita) }, 'LIC-001');
        if (!r.ok) this.ui.error(r.error);
        else await this._volverARevisar();
    }

    /** Franja sobre la app. Solo para el administrador: el cajero no contrata. */
    pintarAviso() {
        const caja = $('avisoAcceso');
        if (!caja) return;
        const admin = window.appInstance?.usuariosManager?.esAdministrador?.() === true;
        const texto = admin ? textoAviso(window.cuentaAcceso, Reloj.dia()) : '';
        caja.classList.toggle('hidden', !texto);
        if (!texto || caja.dataset.texto === texto) return;
        caja.dataset.texto = texto;
        const enPrueba = window.cuentaAcceso.enPrueba;
        const wa = enlaceWhatsApp(WHATSAPP_SAIKITECK, `Hola, quiero ${enPrueba ? 'contratar un plan' : 'renovar mi plan'} de SaikiTeck. Mi cuenta es ${window.currentUser?.email || ''}.`);
        caja.innerHTML = `<span>${esc(texto)}</span><a class="btn btn-success btn-sm" href="${esc(wa)}" target="_blank" rel="noopener">${enPrueba ? 'Contratar' : 'Renovar'}</a>`;
    }

    /** Línea para Configuración → Cuenta */
    textoVigencia() {
        const c = window.cuentaAcceso;
        if (!c?.accesoHasta || c.licenciaCompleta) return '';
        return `${c.enPrueba ? 'Prueba gratis' : 'Acceso'} hasta el ${fechaLarga(c.accesoHasta)}`;
    }
}
