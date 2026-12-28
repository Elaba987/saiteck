// avisos.js - Notificaciones de este equipo (V 1.10): qué avisos quiere el dueño y a
// qué hora. El navegador entrega una «suscripción» y el servidor (functions/avisos.js)
// la guarda y manda los avisos aunque la app esté cerrada.

import { llamarFuncion } from './servidor.js';
import { mensajeDeError } from './errores.js';

const TIPOS = { ventas: 'avisoVentas', proveedores: 'avisoProveedores', semana: 'avisoSemana' };
const HORA_INICIAL = 21;
const CLAVE_INVITACION = 'saikiteck_avisos_invitacion';   // 'no' = tocó «Ahora no» en este equipo
const ESPERA_AYUDA_MS = 1500;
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

/**
 * Dónde tocar cuando el navegador no preguntó o ya tenía el permiso bloqueado. Edge
 * esconde la pregunta detrás de una campana de forma predeterminada, y una vez
 * bloqueado ningún navegador vuelve a preguntar.
 * @param {'default'|'denied'} permiso
 */
export function ayudaPermiso(permiso, ventana = window) {
    const nav = ventana.navigator;
    if (permiso !== 'denied') {
        return /Edg\//.test(nav.userAgent)
            ? 'Falta un toque: Edge esconde la pregunta. Toca la campana 🔔 en la barra de direcciones, arriba, y elige «Permitir».'
            : 'Falta un toque: elige «Permitir» en la pregunta del navegador. Si no la ves, toca la campana 🔔 en la barra de direcciones.';
    }
    if (esIOS(nav)) return 'Están bloqueadas. Abre Ajustes del iPhone, entra a Notificaciones, elige SaikiTeck y actívalas.';
    if (ventana.matchMedia?.('(display-mode: standalone)').matches) {
        return 'Están bloqueadas. Abre los ajustes de notificaciones de tu equipo, busca SaikiTeck y permítelas.';
    }
    if (/Android/.test(nav.userAgent)) {
        return 'Están bloqueadas. Toca el ícono a la izquierda de la dirección, arriba, entra a Permisos y permite las notificaciones.';
    }
    return 'Están bloqueadas. Haz clic en el candado (o ícono) a la izquierda de la dirección, arriba, y en «Notificaciones» elige «Permitir».';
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
        $('btnAvisosGuardar').addEventListener('click', () => this._activar());
        $('btnInvitacionActivar').addEventListener('click', () => this._activar());
        $('btnInvitacionCerrar').addEventListener('click', () => {
            localStorage.setItem(CLAVE_INVITACION, 'no');
            $('avisosInvitacion').classList.add('hidden');
        });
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

    /** En el Inicio: ofrece activarlos con un toque a un administrador que aún no los tiene */
    async invitar() {
        const situacion = situacionDelEquipo();
        const suscripcion = situacion === 'listo' ? await this._suscripcion().catch(() => null) : null;
        const ofrecer = this.usuarios.esAdministrador() && localStorage.getItem(CLAVE_INVITACION) !== 'no'
            && (situacion === 'instalar' || (situacion === 'listo' && !suscripcion));
        $('avisosInvitacion').classList.toggle('hidden', !ofrecer);
        $('btnInvitacionActivar').classList.toggle('hidden', situacion !== 'listo');
        $('avisosInvitacionTexto').textContent = situacion === 'instalar'
            ? 'Recibe cada noche tu venta y ganancia en este iPhone. Primero instala la app: toca Compartir, elige «Agregar a inicio» y abre SaikiTeck desde el ícono nuevo.'
            : 'Recibe cada noche tu venta y ganancia, aunque SaikiTeck esté cerrado. Actívalo solo en tu equipo, no en el del mostrador.';
    }

    /** Pide el permiso al navegador y, en cuanto lo den, activa los avisos sin otro toque */
    async _activar() {
        if (Object.values(this._elegidos()).every(h => h === null)) {
            this.ui.advertencia('Elige al menos un aviso, o usa «Desactivar» si ya no quieres recibirlos.');
            return;
        }
        // Lo primero tras el toque: Safari solo pregunta si viene directo de un botón.
        // Si nadie contesta pronto, quizá el navegador escondió la pregunta.
        const espera = setTimeout(() => this._ayuda(Notification.permission), ESPERA_AYUDA_MS);
        const permiso = await Notification.requestPermission();
        clearTimeout(espera);
        if (permiso === 'granted') { this._ayuda(null); await this._una(() => this._guardar()); return; }
        this._ayuda(permiso);
        this._esperarPermiso();
    }

    _ayuda(permiso) {
        for (const id of ['avisosAyuda', 'avisosAyudaInicio']) {
            $(id).textContent = permiso ? ayudaPermiso(permiso) : '';
            $(id).classList.toggle('hidden', !permiso);
        }
    }

    /** Lo permitió después, desde la campana o el candado: se activa solo */
    async _esperarPermiso() {
        if (this._permiso) return;
        try { this._permiso = await navigator.permissions.query({ name: 'notifications' }); } catch (_) { return; }
        this._permiso.onchange = () => {
            if (this._permiso.state !== 'granted') return;
            this._permiso = null;
            this._ayuda(null);
            this._una(() => this._guardar());
        };
    }

    _elegidos() {
        return Object.fromEntries(Object.entries(TIPOS).map(([tipo, id]) => {
            const quiere = $(id).checked && (tipo !== 'proveedores' || this._conProveedores());
            return [tipo, quiere ? Number($(`${id}Hora`).value) : null];
        }));
    }

    _conProveedores() { return this.usuarios.obtenerPlan().id !== 'basico'; }

    _pintar(activos) {
        this._activos = activos;
        if (activos) $('avisosInvitacion').classList.add('hidden');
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
        const botones = document.querySelectorAll('#avisosOpciones button, #avisosInvitacion button');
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
        const registro = await navigator.serviceWorker.getRegistration();
        if (!registro) { this.ui.advertencia('La app todavía se está preparando en este equipo. Recarga la página e intenta de nuevo.'); return; }
        const claves = await this._llamar({ accion: 'clave' });
        if (!claves) return;
        const suscripcion = await registro.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: claves.clave });
        const r = await this._llamar({
            accion: 'guardar', suscripcion: suscripcion.toJSON(),
            zona: Intl.DateTimeFormat().resolvedOptions().timeZone, ...this._elegidos()
        });
        // Sin guardar en el servidor no sirve: se suelta para que la invitación vuelva a salir
        if (!r) { if (!this._activos) await suscripcion.unsubscribe(); return; }
        const primeraVez = !this._activos;
        this._pintar(true);
        if (primeraVez) await this._probar('Listo, avisos activos. Te mandamos el primero para que veas cómo llega.');
        else this.ui.exito('Avisos guardados.');
    }

    async _probar(mensaje = 'Prueba enviada con lo último que guardaste. Llega en unos segundos.') {
        const suscripcion = await this._suscripcion();
        const r = suscripcion && await this._llamar({ accion: 'probar', endpoint: suscripcion.endpoint });
        if (!r) return;
        if (r.enviados) this.ui.exito(mensaje);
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
