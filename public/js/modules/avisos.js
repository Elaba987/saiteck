// avisos.js - Notificaciones de este equipo (V 1.10): qué avisos quiere el dueño y a
// qué hora. El navegador entrega una «suscripción» y el servidor (functions/avisos.js)
// la guarda y manda los avisos aunque la app esté cerrada.

import { llamarFuncion } from './servidor.js';
import { mensajeDeError } from './errores.js';

const TIPOS = { ventas: 'avisoVentas', proveedores: 'avisoProveedores', semana: 'avisoSemana' };
const HORA_INICIAL = 21;
const $ = id => document.getElementById(id);

/** ¿iPhone o iPad? (el iPad se anuncia como Mac, pero con pantalla táctil) */
export function esIOS(nav = navigator) {
    return /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}

/** 'instalar' (iPhone desde Safari), 'no-disponible' o 'listo' */
export function situacionDelEquipo(ventana = window) {
    const nav = ventana.navigator;
    if ('serviceWorker' in nav && 'PushManager' in ventana && 'Notification' in ventana) return 'listo';
    return esIOS(nav) && !nav.standalone ? 'instalar' : 'no-disponible';
}

export class AvisosManager {
    constructor(usuarios, ui) {
        this.usuarios = usuarios;
        this.ui = ui;
        this._ocupado = false;
    }

    inicializar() {
        const horas = Array.from({ length: 24 }, (_, h) =>
            `<option value="${h}">${h % 12 || 12}:00 ${h < 12 ? 'a. m.' : 'p. m.'}</option>`).join('');
        for (const id of Object.values(TIPOS)) {
            $(`${id}Hora`).innerHTML = horas;
            $(`${id}Hora`).value = HORA_INICIAL;
        }
        $('btnAvisosGuardar').addEventListener('click', () => this._una(() => this._guardar()));
        $('btnAvisosProbar').addEventListener('click', () => this._una(() => this._probar()));
        $('btnAvisosQuitar').addEventListener('click', () => this._una(() => this._quitar()));
    }

    /** Al entrar a Configuración */
    async abrir() {
        const admin = this.usuarios.esAdministrador();
        $('seccionAvisos').classList.toggle('hidden', !admin);
        if (!admin) return;
        const situacion = situacionDelEquipo();
        $('avisosIphone').classList.toggle('hidden', situacion !== 'instalar');
        $('avisosNoDisponible').classList.toggle('hidden', situacion !== 'no-disponible');
        $('avisosOpciones').classList.toggle('hidden', situacion !== 'listo');
        if (situacion !== 'listo') return;

        $('avisoProveedoresFila').classList.toggle('hidden', !this._conProveedores());
        const suscripcion = await this._suscripcion().catch(() => null);
        if (!suscripcion || Notification.permission !== 'granted') { this._pintar(false); return; }
        const r = await llamarFuncion('avisosEquipo', { accion: 'leer', endpoint: suscripcion.endpoint }, 'CFG-004');
        if (!r.ok) { $('avisosEstado').textContent = r.error; return; }
        if (r.avisos) {
            for (const [tipo, id] of Object.entries(TIPOS)) {
                $(id).checked = r.avisos[tipo] !== null;
                if (r.avisos[tipo] !== null) $(`${id}Hora`).value = r.avisos[tipo];
            }
        }
        this._pintar(Boolean(r.avisos));
    }

    _conProveedores() { return this.usuarios.obtenerPlan().id !== 'basico'; }

    _pintar(activos) {
        $('avisosEstado').textContent = activos ? '✅ Avisos activos en este equipo.' : 'Avisos apagados en este equipo.';
        $('btnAvisosGuardar').textContent = activos ? 'Guardar cambios' : 'Activar avisos';
        $('btnAvisosProbar').classList.toggle('hidden', !activos);
        $('btnAvisosQuitar').classList.toggle('hidden', !activos);
    }

    async _suscripcion() {
        return (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;
    }

    async _una(tarea) {
        if (this._ocupado) return;
        this._ocupado = true;
        const botones = document.querySelectorAll('#avisosOpciones button');
        botones.forEach(b => { b.disabled = true; });
        try { await tarea(); }
        catch (error) { this.ui.error(mensajeDeError('CFG-004', 'No se pudieron cambiar los avisos de este equipo. Intenta de nuevo', error)); }
        finally {
            this._ocupado = false;
            botones.forEach(b => { b.disabled = false; });
        }
    }

    async _llamar(cuerpo) {
        const auth = await this.usuarios.asegurarAdministrador('recibir avisos del negocio');
        if (!auth.ok) { if (!auth.cancelado) this.ui.advertencia(auth.message); return null; }
        const r = await llamarFuncion('avisosEquipo', cuerpo, 'CFG-004');
        if (r.ok) return r;
        this.ui.error(r.error);
        if (r.codigo === 'sin-equipo') this._pintar(false);
        return null;
    }

    async _guardar() {
        const elegidos = {};
        for (const [tipo, id] of Object.entries(TIPOS)) {
            const quiere = $(id).checked && (tipo !== 'proveedores' || this._conProveedores());
            elegidos[tipo] = quiere ? Number($(`${id}Hora`).value) : null;
        }
        if (Object.values(elegidos).every(h => h === null)) {
            this.ui.advertencia('Elige al menos un aviso, o usa «Desactivar» si ya no quieres recibirlos.');
            return;
        }
        // Lo primero tras el toque: Safari solo pregunta si viene directo de un botón
        if (await Notification.requestPermission() !== 'granted') {
            this.ui.advertencia('Las notificaciones están bloqueadas para SaikiTeck. Permítelas en los ajustes del navegador o del teléfono y vuelve a intentarlo.');
            return;
        }
        const registro = await navigator.serviceWorker.getRegistration();
        if (!registro) { this.ui.advertencia('La app todavía se está preparando en este equipo. Recarga la página e intenta de nuevo.'); return; }
        const claves = await this._llamar({ accion: 'clave' });
        if (!claves) return;
        const suscripcion = await registro.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claves.clave });
        const r = await this._llamar({
            accion: 'guardar', suscripcion: suscripcion.toJSON(),
            zona: Intl.DateTimeFormat().resolvedOptions().timeZone, ...elegidos
        });
        if (!r) return;
        this._pintar(true);
        this.ui.exito('Avisos guardados. Usa «Enviar prueba ahora» para ver cómo llegan.');
    }

    async _probar() {
        const suscripcion = await this._suscripcion();
        const r = suscripcion && await this._llamar({ accion: 'probar', endpoint: suscripcion.endpoint });
        if (!r) return;
        if (r.enviados) this.ui.exito('Prueba enviada con lo último que guardaste. Llega en unos segundos.');
        else this.ui.info('No había nada que avisar: no hay proveedores programados para ese día.');
    }

    async _quitar() {
        const suscripcion = await this._suscripcion();
        if (suscripcion) {
            // Sin suscripción el navegador ya no recibe nada, aunque el servidor no conteste
            const endpoint = suscripcion.endpoint;
            await suscripcion.unsubscribe();
            await llamarFuncion('avisosEquipo', { accion: 'quitar', endpoint }, 'CFG-004');
        }
        this._pintar(false);
        this.ui.exito('Este equipo ya no recibirá avisos.');
    }
}
