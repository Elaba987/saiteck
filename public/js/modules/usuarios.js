// usuarios.js - Módulo para gestión de usuarios y perfiles
//
// ALCANCE DE SEGURIDAD: los perfiles, NIP y permisos organizan quién usa la
// caja dentro de UNA misma cuenta de Firebase. Se verifican en el navegador,
// por lo que no protegen frente a alguien con la sesión de la cuenta abierta y
// conocimientos técnicos. La frontera real de seguridad son firestore.rules.

import { PERMISOS_BASICO, PERMISOS_PRO, planDeCuenta, perfilesHabilitados } from './planes.js';
import { mensajeDeError, conCodigo, codigoCompleto } from './errores.js';
import { LIMITES } from './limites.js';

// ─────────────────────────────────────────────────────────────
// PLANES (ver planes.js)
// Básico → Dashboard, Productos, Ventas, Reportes (tickets y reporte de
//          ventas), Configuración. 1 usuario adicional.
// Pro    → Todo el sistema. 3 usuarios adicionales.
// Licencia completa → Todo el sistema, pago único. 5 usuarios adicionales.
// ─────────────────────────────────────────────────────────────

// Id fijo: dos dispositivos que entran por primera vez crean el MISMO documento
const ID_ADMIN_PRINCIPAL = 'principal';

const ROLES              = ['administrador', 'empleado'];
const MAX_INTENTOS_NIP   = 5;
const CAMPOS_EDITABLES   = ['nombre', 'rol', 'permisos'];   // el NIP va por el servidor

// ─────────────────────────────────────────────────────────────
// K-05 · NIP verificado en el servidor
//
// El NIP ya NO se guarda ni se lee en el navegador: el hash (PBKDF2 + sal)
// vive en users/{uid}/seguridad/{perfilId}, cerrado por firestore.rules, y la
// Cloud Function `nipPerfil` es quien lo compara, aplica el bloqueo por
// intentos y emite en el token de la cuenta el rol y los permisos sensibles
// (claims) que las reglas exigen para borrar y cambiar precios.
//
// Sin conexión (caja): el perfil entra con un verificador LOCAL del
// dispositivo, creado la última vez que su NIP se validó con internet. Ese
// verificador solo sirve para operar la caja; las acciones sensibles
// (cambiar precios, borrar, gestionar usuarios) SIEMPRE pasan por el servidor.
// ─────────────────────────────────────────────────────────────
const URL_NIP_PERFIL    = 'https://us-central1-saiteck-pos-db907.cloudfunctions.net/nipPerfil';
const TIEMPO_SERVIDOR_MS = 15000;
// V-07: el verificador del NIP vive en este equipo y el NIP es de 4 dígitos
// (pocas combinaciones). Se sube el costo de cómputo para que probarlas todas
// tarde más, y la copia local caduca para que un hash robado no sirva para
// siempre ni sobreviva a un cambio de NIP hecho en otro equipo. (El arreglo de
// fondo es un NIP más largo; es una decisión de producto.)
const ITERACIONES_LOCAL = 500000;
const EDAD_MAXIMA_LOCAL_MS = 7 * 24 * 60 * 60 * 1000;
const BLOQUEO_BASE_MS   = 30000;
const BLOQUEO_MAXIMO_MS = 15 * 60 * 1000;

// Requisito de seguridad → permiso local + claim que exigen las reglas
const REQUISITOS = {
    editarProductos:     { permiso: 'productos_editar',     claim: 'pEditar' },
    eliminarProductos:   { permiso: 'productos_eliminar',   claim: 'pEliminar' },
    eliminarProveedores: { permiso: 'proveedores_eliminar', claim: 'pProveedores' },
    // Anular un gasto, abono o retiro: lo puede quien también puede eliminar productos
    anularRegistros:     { permiso: 'productos_eliminar',   claim: 'pEliminar' }
};

const hayRed = () => (typeof navigator === 'undefined') || navigator.onLine !== false;

const aHex = (buffer) =>
    [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');
const deHex = (hex) => Uint8Array.from(hex.match(/../g).map(x => parseInt(x, 16)));

async function derivarNIP(nip, sal, iteraciones = ITERACIONES_LOCAL) {
    const llave = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(String(nip)), 'PBKDF2', false, ['deriveBits']);
    return aHex(await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: iteraciones }, llave, 256));
}

function conLimite(promesa, ms, mensaje) {
    let temporizador;
    const limite = new Promise((_, rechazar) => {
        temporizador = setTimeout(() => rechazar(new Error(mensaje)), ms);
    });
    return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

/** Bloqueo escalonado: 5 fallos → 30 s, luego 60 s, 2 min… hasta 15 min */
function siguienteEstadoFallo(estado, ahora) {
    const fallos = (estado?.fallos || 0) + 1;
    const rondas = estado?.rondas || 0;
    if (fallos < MAX_INTENTOS_NIP) return { fallos, rondas, bloqueadoHasta: 0 };
    return {
        fallos: 0,
        rondas: rondas + 1,
        bloqueadoHasta: ahora + Math.min(BLOQUEO_BASE_MS * 2 ** rondas, BLOQUEO_MAXIMO_MS)
    };
}

export class UsuariosManager {
    constructor() {
        this.usuarios      = [];
        this.usuarioActual = null;
        this._intentosNIP  = new Map(); // usuarioId → { bloqueadoHasta } impuesto por el servidor
        this.nipPorMostrar = null;      // NIP recién generado, visible una sola vez
        this.pedirNIP      = null;      // async (usuario, accion) → NIP | null; lo conecta app.js
        this.ultimoResultadoNIP = null;
        this._guardando    = false;

        // Mapa descriptivo de permisos (para UI)
        this.permisos = {
            'dashboard':              'Ver Panel de Control',
            'productos':              'Acceder a Productos',
            'productos_crear':        'Crear Productos',
            'productos_editar':       'Editar Productos',
            'productos_eliminar':     'Eliminar Productos',
            'ventas':                 'Realizar Ventas',
            'ventas_devolver':        'Devolver Ventas (repone stock y resta del reporte)',
            'caja':                   'Caja: abrir y cerrar turno, retiros y gastos',
            'clientes':               'Clientes: vender a fiado y registrar abonos',
            'proveedores':            'Acceder a Proveedores',
            'proveedores_crear':      'Crear Proveedores',
            'proveedores_editar':     'Editar Proveedores',
            'proveedores_eliminar':   'Eliminar Proveedores',
            'reportes':               'Acceder a Reportes',
            'reportes_ventas':        'Ver Historial de Ventas y Tickets',
            'reportes_generar':       'Generar Reportes',
            'pedidos':                'Acceder a Pedidos a Proveedores',
            'pedidos_gestionar':      'Crear, Editar y Recibir Pedidos',
            'pedidos_reportes':       'Ver y Exportar Reportes de Compras',
            'configuracion':          'Acceder a Configuración',
            'configuracion_colores':  'Personalizar Colores'
        };

        // Mapa sección → sub-permisos que habilitan el acceso a esa sección
        this._seccionSubPermisos = {
            'dashboard':     ['dashboard'],
            'productos':     ['productos', 'productos_crear', 'productos_editar', 'productos_eliminar'],
            'ventas':        ['ventas'],
            'proveedores':   ['proveedores', 'proveedores_crear', 'proveedores_editar', 'proveedores_eliminar', 'pedidos', 'pedidos_gestionar', 'pedidos_reportes'],
            'reportes':      ['reportes', 'reportes_ventas', 'reportes_generar', 'pedidos_reportes'],
            'pedidos':       ['pedidos', 'pedidos_gestionar', 'pedidos_reportes'],
            'configuracion': ['configuracion', 'configuracion_colores']
        };
    }

    // ─────────────────────────────────────────────────────────
    // SUSCRIPCIÓN DE CUENTA
    // Devuelve los permisos máximos que permite el plan contratado.
    // window.cuentaAccesoTotal, cuentaLicenciaCompleta y cuentaUsuariosExtra los carga firebase-config.js
    // al autenticar. Se cambian en el Panel SaiTeck (o en Firestore, en users/{uid}):
    //   accesoTotal: true/false (Pro/Básico) · licenciaCompleta: true (Licencia completa)
    //   usuariosExtra: número de usuarios comprados aparte
    // ─────────────────────────────────────────────────────────
    _permisosMaximosCuenta() {
        return this.obtenerPlan().permisos;
    }

    /** Plan de la cuenta: PLANES.basico, PLANES.pro o PLANES.completa (ver planes.js) */
    obtenerPlan() {
        return planDeCuenta(window.cuentaAccesoTotal, window.cuentaLicenciaCompleta, window.cuentaUsuariosExtra);
    }

    /** ¿El plan contratado incluye este permiso? (para deshabilitarlo en pantalla) */
    permisoIncluidoEnPlan(permiso) {
        return this._permisosMaximosCuenta().includes(permiso);
    }

    // ─────────────────────────────────────────────────────────
    // PERMISOS EFECTIVOS DE UN PERFIL
    // Intersecta lo que el perfil tiene asignado con el techo de la cuenta.
    // Incluso el Administrador queda limitado por la suscripción.
    // ─────────────────────────────────────────────────────────
    _resolverPermisosEfectivos(usuario) {
        const techo = this._permisosMaximosCuenta();

        // Administrador / esPrincipal → recibe el techo completo de la cuenta
        if (usuario.rol === 'administrador' || usuario.esPrincipal) {
            return techo;
        }

        // Empleado: usa el array de permisos asignados, acotado al techo
        let permisosEmpleado = [];

        if (Array.isArray(usuario.permisos) && usuario.permisos.length > 0) {
            // Sistema actual: array granular de permisos
            permisosEmpleado = usuario.permisos;
        } else if (typeof usuario.accesoTotal === 'boolean') {
            // Compatibilidad con campo booleano legacy
            permisosEmpleado = usuario.accesoTotal ? PERMISOS_PRO : PERMISOS_BASICO;
        }

        // Intersección con el techo de la cuenta
        return permisosEmpleado.filter(p => techo.includes(p));
    }

    // ─────────────────────────────────────────────────────────
    // PANEL DE ADMINISTRACIÓN / AUDITORÍA
    // Es una función PREMIUM: solo visible para el administrador
    // (rol 'administrador' o esPrincipal) de una cuenta con plan Pro o
    // Licencia completa. Un empleado nunca lo ve, sin importar
    // sus permisos asignados, y un administrador de plan Básico tampoco.
    // ─────────────────────────────────────────────────────────
    puedeVerAdministracion() {
        return this.esAdministrador() && this.cuentaTieneAccesoTotal();
    }

    // ─────────────────────────────────────────────────────────
    // VERIFICAR PERMISO
    // Punto de entrada que usa toda la app para validar acceso.
    // ─────────────────────────────────────────────────────────
    tienePermiso(permiso) {
        if (!this.usuarioActual) return false;

        // Configuración siempre accesible (cambiar perfil / logout)
        if (permiso === 'configuracion') return true;

        // Panel de Administración / Auditoría: función premium,
        // solo admin + plan Pro (ver puedeVerAdministracion()).
        if (permiso === 'administracion') {
            return this.puedeVerAdministracion();
        }

        // Panel SaiTeck: solo un administrador de una cuenta que administra
        // SaiTeck (lo dice el servidor al entrar, y lo comprueba en cada acción)
        if (permiso === 'saiteck') {
            return Boolean(this.esAdministrador() && window.cuentaAdministraSaiTeck === true);
        }

        const efectivos = this._resolverPermisosEfectivos(this.usuarioActual);

        // Permiso directo
        if (efectivos.includes(permiso)) return true;

        // Auto-acceso a sección si tiene algún sub-permiso de esa sección
        if (this._seccionSubPermisos[permiso]) {
            return this._seccionSubPermisos[permiso].some(p => efectivos.includes(p));
        }

        return false;
    }

    // ─────────────────────────────────────────────────────────
    // HELPERS PARA LA UI
    // ─────────────────────────────────────────────────────────

    /**
     * Resumen del día (ventas por método, utilidad, caja, fiado): lo ve el
     * administrador de cualquier plan y quien tenga el permiso de generar reportes.
     */
    puedeVerResumenDelDia() {
        return this.esAdministrador() || this.tienePermiso('reportes_generar');
    }

    esAdministrador() {
        return this.usuarioActual && (
            this.usuarioActual.rol === 'administrador' ||
            this.usuarioActual.esPrincipal
        );
    }

    /**
     * Indica si el plan de la cuenta incluye acceso total.
     * Usado en app.js para deshabilitar la opción "Acceso Total"
     * en el modal de usuarios cuando la cuenta es básica.
     */
    cuentaTieneAccesoTotal() {
        return window.cuentaAccesoTotal === true;
    }

    /** Usuarios adicionales (además del principal) que incluye el plan: Básico 1, Pro 3, Licencia completa 5, más los comprados aparte */
    obtenerLimiteUsuarios() {
        return this.obtenerPlan().usuariosAdicionales;
    }

    /** Qué hacer al llegar al límite: solo a Básico le sirve subir a Pro */
    consejoLimiteUsuarios() {
        return this.obtenerPlan().id === 'basico' ? 'Actualiza a Pro o elimina otro usuario' : 'Elimina otro usuario';
    }

    /**
     * ¿El plan deja usar este perfil? Si la cuenta baja de Pro a Básico, los
     * usuarios más nuevos quedan pausados (no se borran). El servidor aplica la
     * misma regla al verificar el NIP.
     */
    perfilHabilitado(usuarioId) {
        return perfilesHabilitados(this.usuarios, this.obtenerPlan()).has(usuarioId);
    }

    /** Cuántos usuarios secundarios existen actualmente */
    contarUsuariosSecundarios() {
        return this.usuarios.filter(u => !u.esPrincipal).length;
    }

    /**
     * Indica si un perfil tiene acceso a módulos avanzados
     * (ya aplicando el techo de la cuenta).
     */
    perfilTieneAccesoTotal(usuario) {
        if (!usuario) return false;
        const efectivos = this._resolverPermisosEfectivos(usuario);
        return efectivos.some(p => ['proveedores', 'reportes', 'pedidos'].includes(p));
    }

    // ─────────────────────────────────────────────────────────
    // GESTIÓN DE NIP  (K-05)
    // ─────────────────────────────────────────────────────────
    generarNIPAleatorio() {
        const n = new Uint32Array(1);
        crypto.getRandomValues(n);
        return String(1000 + (n[0] % 9000));
    }

    /** Segundos que faltan para volver a intentar el NIP de este perfil (0 = libre) */
    segundosBloqueo(usuarioId) {
        const servidor = this._intentosNIP.get(usuarioId)?.bloqueadoHasta || 0;
        const local    = this._leerIntentosLocales(usuarioId).bloqueadoHasta || 0;
        return Math.max(0, Math.ceil((Math.max(servidor, local) - Date.now()) / 1000));
    }

    _claveLocal(prefijo, perfilId) {
        return `saiteck.${prefijo}.${window.currentUser?.uid || 'sin-cuenta'}.${perfilId}`;
    }

    _leerLocal(clave) {
        try { return JSON.parse(localStorage.getItem(clave)) || {}; } catch (_) { return {}; }
    }

    _escribirLocal(clave, valor) {
        try {
            if (valor === null) localStorage.removeItem(clave);
            else localStorage.setItem(clave, JSON.stringify(valor));
        } catch (_) { /* almacenamiento lleno o bloqueado: solo se pierde el modo sin conexión */ }
    }

    _leerIntentosLocales(perfilId) {
        return this._leerLocal(this._claveLocal('nipIntentos', perfilId));
    }

    /** Verificador del NIP en ESTE dispositivo (sal propia + PBKDF2); nunca el NIP */
    async _guardarVerificadorLocal(perfilId, nip) {
        try {
            const sal = crypto.getRandomValues(new Uint8Array(16));
            this._escribirLocal(this._claveLocal('nipLocal', perfilId), {
                sal: aHex(sal),
                iteraciones: ITERACIONES_LOCAL,
                guardadoEn: Date.now(),
                hash: await derivarNIP(nip, sal)
            });
        } catch (error) {
            console.warn('[NIP] No se pudo guardar el verificador local:', error);
        }
    }

    async _comprobarNIPLocal(perfilId, nip) {
        const v = this._leerLocal(this._claveLocal('nipLocal', perfilId));
        if (!v.hash || !v.sal) return null;                   // sin verificador en este equipo
        // V-07: la copia local caduca; pasado ese plazo se exige verificar en
        // línea (y así se renueva o se invalida si el NIP cambió en otro equipo).
        if (v.guardadoEn && Date.now() - v.guardadoEn > EDAD_MAXIMA_LOCAL_MS) {
            this._escribirLocal(this._claveLocal('nipLocal', perfilId), null);
            return null;
        }
        const hash = await derivarNIP(nip, deHex(v.sal), v.iteraciones || ITERACIONES_LOCAL);
        return hash === v.hash;
    }

    /** Llama a la Cloud Function nipPerfil. Lanza { sinConexion: true } si no hay red. */
    async _llamarServidorNIP(cuerpo) {
        if (!window.currentUser) throw new Error('No hay usuario autenticado');
        const idToken = await window.currentUser.getIdToken();
        const controlador = new AbortController();
        const temporizador = setTimeout(() => controlador.abort(), TIEMPO_SERVIDOR_MS);
        let respuesta;
        try {
            respuesta = await fetch(URL_NIP_PERFIL, {
                method:  'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
                body:    JSON.stringify(cuerpo),
                signal:  controlador.signal
            });
        } catch (_) {
            throw { sinConexion: true };
        } finally {
            clearTimeout(temporizador);
        }
        let datos = {};
        try { datos = await respuesta.json(); } catch (_) { /* cuerpo vacío */ }
        if (respuesta.status >= 500) throw { sinConexion: true, servidor: true };
        return datos;
    }

    /** Recuerda el bloqueo que impuso el servidor para que la pantalla de NIP lo muestre */
    _recordarResultadoServidor(perfilId, r) {
        if (r.ok) {
            this._intentosNIP.delete(perfilId);
            this._escribirLocal(this._claveLocal('nipIntentos', perfilId), null);
        } else if (r.codigo === 'bloqueado') {
            this._intentosNIP.set(perfilId, { bloqueadoHasta: Date.now() + (r.segundos || 0) * 1000 });
        }
    }

    /** Verifica en el servidor, emite claims y refresca el token. Sin respaldo local. */
    async _verificarEnServidor(perfilId, nip) {
        const r = await this._llamarServidorNIP({ accion: 'verificar', perfilId, nip: String(nip) });
        this._recordarResultadoServidor(perfilId, r);
        if (r.ok) {
            // Las cuentas que administran SaiTeck son Pro: el servidor lo acaba de activar si faltaba
            if (r.administraSaiTeck) window.cuentaAccesoTotal = true;
            await window.currentUser.getIdToken(true);       // el token ya trae rol y permisos
            await this._guardarVerificadorLocal(perfilId, nip);
        }
        return r;
    }

    /**
     * Entrada de perfil. Con red, decide el servidor; sin red, el verificador
     * local de este dispositivo.
     * @returns {{ok, codigo?, segundos?, restantes?, sinConexion?}}
     */
    async verificarNIPDetallado(usuarioId, nip) {
        if (!this.obtenerPorId(usuarioId)) return { ok: false, codigo: 'perfil-inexistente' };
        if (!this.perfilHabilitado(usuarioId)) return { ok: false, codigo: 'fuera-de-plan' };
        const espera = this.segundosBloqueo(usuarioId);
        if (espera > 0) return { ok: false, codigo: 'bloqueado', segundos: espera };
        if (!/^\d{4}$/.test(String(nip))) return { ok: false, codigo: 'nip-incorrecto' };

        if (hayRed()) {
            try {
                return await this._verificarEnServidor(usuarioId, nip);
            } catch (error) {
                if (!error?.sinConexion) throw error;
                // la red falló a medio camino: se continúa con el verificador local
            }
        }
        return this._verificarLocal(usuarioId, nip);
    }

    async _verificarLocal(usuarioId, nip) {
        const coincide = await this._comprobarNIPLocal(usuarioId, nip);
        if (coincide === null) return { ok: false, codigo: 'sin-verificador', sinConexion: true };

        const clave = this._claveLocal('nipIntentos', usuarioId);
        if (coincide) {
            this._escribirLocal(clave, null);
            return { ok: true, sinConexion: true };
        }
        const estado = siguienteEstadoFallo(this._leerLocal(clave), Date.now());
        this._escribirLocal(clave, estado);
        return estado.bloqueadoHasta > 0
            ? { ok: false, codigo: 'bloqueado', segundos: this.segundosBloqueo(usuarioId), sinConexion: true }
            : { ok: false, codigo: 'nip-incorrecto', restantes: MAX_INTENTOS_NIP - estado.fallos, sinConexion: true };
    }

    /** Compatibilidad: solo el sí/no */
    async verificarNIP(usuarioId, nip) {
        this.ultimoResultadoNIP = await this.verificarNIPDetallado(usuarioId, nip);
        return this.ultimoResultadoNIP.ok === true;
    }

    /** Texto para mostrar al usuario según el resultado de una verificación */
    mensajeResultadoNIP(r) {
        switch (r?.codigo) {
            case 'bloqueado':
                return `Demasiados intentos. Espera ${r.segundos || 30} segundos.`;
            case 'nip-incorrecto':
                return r.restantes ? `NIP incorrecto. Te quedan ${r.restantes} intentos.` : 'NIP incorrecto.';
            case 'sin-nip':
                return 'Este perfil aún no tiene NIP. Pide al administrador que se lo asigne.';
            case 'sin-verificador':
                return 'Sin internet: la primera vez que se usa un perfil en este dispositivo hay que ingresar con conexión.';
            case 'perfil-inexistente':
                return 'El perfil ya no existe.';
            case 'fuera-de-plan':
                return `Tu plan (${this.obtenerPlan().nombre}) incluye ${this.obtenerLimiteUsuarios()} usuario(s) adicional(es): este perfil está pausado. ${this.consejoLimiteUsuarios()}.`;
            default:
                return 'No se pudo verificar el NIP.';
        }
    }

    /**
     * Confirma, con el servidor, que el perfil en uso tiene vigente el permiso
     * que firestore.rules exigirá (claim). Si la sesión de seguridad caducó o
     * otro dispositivo verificó a otro perfil, pide el NIP otra vez
     * (this.pedirNIP lo conecta app.js).
     */
    async _exigirSesionServidor(accion, comprobarClaims) {
        if (!hayRed()) {
            return { ok: false, sinConexion: true,
                message: `Para ${accion} necesitas conexión a internet (se verifica en el servidor).` };
        }
        try {
            const leer = async () => {
                const { claims } = await window.currentUser.getIdTokenResult(true);
                const vigente = claims.perfilId === this.usuarioActual.id && Number(claims.perfilHasta) > Date.now();
                return vigente ? claims : null;
            };

            let claims = await leer();
            if (!claims || !comprobarClaims(claims)) {
                if (typeof this.pedirNIP !== 'function') {
                    return { ok: false, message: `Vuelve a elegir tu perfil e ingresa tu NIP para ${accion}.` };
                }
                const nip = await this.pedirNIP(this.usuarioActual, accion);
                if (nip === null || nip === undefined) return { ok: false, cancelado: true, message: 'Operación cancelada' };
                const r = await this._verificarEnServidor(this.usuarioActual.id, nip);
                if (!r.ok) return { ok: false, message: this.mensajeResultadoNIP(r) };
                claims = await leer();
                if (!claims || !comprobarClaims(claims)) {
                    return { ok: false, message: `Tu perfil no tiene permiso para ${accion}.` };
                }
            }
            return { ok: true };
        } catch (error) {
            if (error?.sinConexion) {
                return { ok: false, sinConexion: true,
                    message: conCodigo(`No se pudo contactar al servidor para ${accion}. Revisa tu conexión.`, codigoCompleto('PER-001', error)) };
            }
            return { ok: false, message: mensajeDeError('PER-001', `No se pudo validar la autorización para ${accion}.`, error) };
        }
    }

    /**
     * Autorización para acciones sensibles (cambiar precios, borrar…).
     * @param {'editarProductos'|'eliminarProductos'|'eliminarProveedores'} requisito
     * @param {string} accion  texto para los mensajes ("eliminar productos")
     */
    async asegurarAutorizacion(requisito, accion) {
        const regla = REQUISITOS[requisito];
        if (!regla)             return { ok: false, message: 'Autorización desconocida' };
        if (!this.usuarioActual) return { ok: false, message: 'Selecciona un perfil para continuar' };
        if (!this.tienePermiso(regla.permiso)) {
            return { ok: false, message: `Tu perfil no tiene permiso para ${accion}.` };
        }
        return this._exigirSesionServidor(accion, claims => claims[regla.claim] === true);
    }

    /** Gestionar perfiles: solo administrador con sesión vigente en el servidor */
    async _asegurarAdministrador(accion) {
        if (!this.esAdministrador()) {
            return { ok: false, message: 'Solo un administrador puede gestionar usuarios.' };
        }
        return this._exigirSesionServidor(accion, claims => claims.perfilRol === 'administrador');
    }

    /**
     * Acciones de administrador que valida el servidor (por ejemplo, conectar
     * Mercado Pago): si la sesión del perfil no está vigente en el token, pide
     * el NIP y la renueva. Una cuenta recién creada entra sin esa sesión.
     * @param {string} accion texto para los mensajes ("conectar Mercado Pago")
     */
    async asegurarAdministrador(accion) {
        if (!this.usuarioActual) return { ok: false, message: 'Selecciona un perfil para continuar' };
        if (!this.esAdministrador()) {
            return { ok: false, message: `Solo un administrador puede ${accion}.` };
        }
        return this._exigirSesionServidor(accion, claims => claims.perfilRol === 'administrador');
    }

    /** Crea o cambia el NIP en el servidor (hash + sal). */
    async _guardarNIPServidor(perfilId, nip, nipActual = null) {
        const r = await this._llamarServidorNIP({
            accion: 'guardar', perfilId, nip: String(nip), ...(nipActual ? { nipActual: String(nipActual) } : {})
        });
        if (r.ok) {
            const perfil = this.obtenerPorId(perfilId);
            if (perfil) perfil.nipConfigurado = true;
            // En este equipo el verificador local queda al día con el NIP nuevo
            if (this.usuarioActual?.id === perfilId) await this._guardarVerificadorLocal(perfilId, nip);
        }
        return r;
    }

    /**
     * Cambia el NIP de un perfil. El propio perfil debe dar su NIP actual;
     * un administrador puede restablecer el de un empleado sin conocerlo.
     */
    async actualizarNIP(usuarioId, nuevoNIP, nipActual = null) {
        if (!window.currentUser) return { success: false, message: 'No hay usuario autenticado' };
        if (!/^\d{4}$/.test(String(nuevoNIP))) {
            return { success: false, message: 'El NIP debe tener exactamente 4 dígitos' };
        }
        if (!hayRed()) return { success: false, message: 'Para cambiar un NIP necesitas conexión a internet.' };

        try {
            const r = await this._guardarNIPServidor(usuarioId, nuevoNIP, nipActual);
            if (r.ok) return { success: true };
            return { success: false, message: r.error || this.mensajeResultadoNIP(r) };
        } catch (error) {
            return { success: false, message: mensajeDeError('PER-002', error?.sinConexion
                ? 'No se pudo contactar al servidor. Revisa tu conexión.' : 'No se pudo actualizar el NIP', error) };
        }
    }

    /**
     * NIP generado que el usuario debe ver UNA sola vez (no se puede consultar
     * después). Devuelve { perfilId, nombre, nip } o null, y lo olvida.
     */
    consumirNIPGenerado() {
        const pendiente = this.nipPorMostrar;
        this.nipPorMostrar = null;
        return pendiente;
    }

    // ─────────────────────────────────────────────────────────
    // ENTRADA DIRECTA (UX-08)
    // ─────────────────────────────────────────────────────────

    /** ¿La cuenta solo tiene al administrador principal? (negocio de una sola persona) */
    soloAdministradorPrincipal() {
        return this.usuarios.length === 1 && this.usuarios[0].esPrincipal === true;
    }

    /**
     * Con un solo perfil no hay a quién elegir ni NIP que pedir al entrar: se
     * usa al administrador principal. El NIP queda para las acciones sensibles
     * (cambiar precios, borrar, gestionar usuarios), que lo piden en el momento
     * a través de asegurarAutorizacion().
     * @returns {boolean} true si se entró directo
     */
    entrarDirectoSiEsPerfilUnico() {
        if (!this.soloAdministradorPrincipal()) return false;
        this.establecerUsuarioActual(this.usuarios[0]);
        return true;
    }

    // ─────────────────────────────────────────────────────────
    // INICIALIZACIÓN
    // ─────────────────────────────────────────────────────────
    async inicializar() {
        if (!window.currentUser) return;
        await this.cargarUsuarios();
        if (this.usuarios.length === 0) {
            await this.crearAdministradorPrincipal();
        } else {
            await this._completarPrincipalSinNIP();
        }
        return true;
    }

    _coleccionPerfiles() {
        return window.db
            .collection('users').doc(window.currentUser.uid)
            .collection('perfiles');
    }

    /**
     * Los errores de lectura SE PROPAGAN: tratarlos como "no hay perfiles"
     * creaba un segundo administrador principal con otro NIP.
     *
     * El NIP (en cuentas antiguas aún en texto plano) se descarta aquí: la
     * pantalla solo sabe SI el perfil tiene NIP, nunca cuál es.
     */
    async cargarUsuarios() {
        if (!window.currentUser) return [];
        const snapshot = await this._coleccionPerfiles().get();
        this.usuarios = snapshot.docs.map(doc => {
            const { nip, ...datos } = doc.data();
            return {
                ...datos,
                id: doc.id,
                nipConfigurado: datos.nipConfigurado === true || (nip !== undefined && nip !== null)
            };
        });
        return this.usuarios;
    }

    async crearAdministradorPrincipal() {
        if (!window.currentUser) return;

        const adminPrincipal = {
            nombre:      'Administrador Principal',
            rol:         'administrador',
            email:       window.currentUser.email,
            accesoTotal: true,   // el admin del negocio ve todo lo que su plan permite
            esPrincipal: true,
            createdAt:   firebase.firestore.FieldValue.serverTimestamp()
        };

        try {
            const ref = this._coleccionPerfiles().doc(ID_ADMIN_PRINCIPAL);
            const existente = await window.db.runTransaction(async tx => {
                const snap = await tx.get(ref);
                if (snap.exists) return true;
                tx.set(ref, adminPrincipal);
                return false;
            });

            await this.cargarUsuarios();
            const usuario = this.obtenerPorId(ID_ADMIN_PRINCIPAL);
            // Si otro dispositivo lo creó primero, él se encarga del NIP
            if (!existente) await this._completarPrincipalSinNIP();
            return { success: true, usuario };
        } catch (error) {
            return { success: false, message: mensajeDeError('PER-003', 'No se pudo crear el administrador principal', error) };
        }
    }

    /**
     * El administrador principal nace sin NIP y se le asigna uno aleatorio en el
     * servidor. Se muestra UNA vez (consumirNIPGenerado). Si el alta se
     * interrumpió antes de asignarlo, se reintenta aquí en el siguiente arranque.
     */
    async _completarPrincipalSinNIP() {
        const principal = this.obtenerPorId(ID_ADMIN_PRINCIPAL);
        if (!principal || principal.nipConfigurado || !hayRed()) return;

        const nip = this.generarNIPAleatorio();
        try {
            const r = await this._guardarNIPServidor(ID_ADMIN_PRINCIPAL, nip);
            // 'sin-permiso': otro dispositivo se adelantó y ya lo configuró
            if (r.ok) this.nipPorMostrar = { perfilId: ID_ADMIN_PRINCIPAL, nombre: principal.nombre, nip };
        } catch (error) {
            console.warn('[NIP] No se pudo asignar el NIP del administrador principal:', error);
        }
    }

    // ─────────────────────────────────────────────────────────
    // CRUD DE PERFILES
    // ─────────────────────────────────────────────────────────
    obtenerTodos()         { return this.usuarios; }
    obtenerPorId(id)       { return this.usuarios.find(u => u.id === id); }
    obtenerUsuarioActual() { return this.usuarioActual; }

    establecerUsuarioActual(usuario) {
        const { nip: _nip, ...sinNIP } = usuario;
        this.usuarioActual = sinNIP;
        sessionStorage.setItem('usuarioActual', JSON.stringify(sinNIP));
    }

    cargarUsuarioActualDeSession() {
        const guardado = sessionStorage.getItem('usuarioActual');
        if (guardado) this.usuarioActual = JSON.parse(guardado);
        return this.usuarioActual;
    }

    _nombreRepetido(nombre, excluirId = null) {
        const buscado = nombre.toLowerCase();
        return this.usuarios.some(u =>
            u.id !== excluirId && String(u.nombre ?? '').trim().toLowerCase() === buscado);
    }

    /**
     * Crea un perfil. Requiere conexión y un administrador verificado.
     * Si no se da NIP se genera uno y se devuelve en `nipGenerado` (única vez
     * que existe en claro).
     */
    async crearUsuario(datos) {
        if (!window.currentUser) {
            return { success: false, message: 'No hay usuario autenticado' };
        }

        const secundarios = this.usuarios.filter(u => !u.esPrincipal);
        const limiteUsuarios = this.obtenerLimiteUsuarios();
        if (secundarios.length >= limiteUsuarios) {
            return { success: false, message: `Límite de ${limiteUsuarios} usuarios alcanzado para tu plan` };
        }

        const nombre = String(datos.nombre ?? '').trim();
        if (!nombre) return { success: false, message: 'Ingrese un nombre para el usuario' };
        if (nombre.length > LIMITES.nombreUsuario) return { success: false, message: `El nombre no puede pasar de ${LIMITES.nombreUsuario} caracteres` };
        if (this._nombreRepetido(nombre)) {
            return { success: false, message: 'Ya existe un usuario con ese nombre' };
        }
        const rol = datos.rol || 'empleado';
        if (!ROLES.includes(rol)) return { success: false, message: 'Rol no válido' };
        const nipElegido = datos.nip ? String(datos.nip) : '';
        if (nipElegido && !/^\d{4}$/.test(nipElegido)) {
            return { success: false, message: 'El NIP debe tener exactamente 4 dígitos' };
        }
        const nip = nipElegido || this.generarNIPAleatorio();

        // Respetar techo de cuenta: filtrar permisos que no estén en el plan
        const techo    = this._permisosMaximosCuenta();
        const permisos = Array.isArray(datos.permisos)
            ? datos.permisos.filter(p => techo.includes(p))
            : [];

        if (this._guardando) {
            return { success: false, enProceso: true, message: 'La operación ya se está procesando' };
        }
        this._guardando = true;
        let docRef = null;
        try {
            const autorizado = await this._asegurarAdministrador('crear usuarios');
            if (!autorizado.ok) return { success: false, message: autorizado.message };

            const nuevoUsuario = {
                nombre, rol, permisos,
                esPrincipal: false,
                createdAt:   firebase.firestore.FieldValue.serverTimestamp()
            };
            docRef = await conLimite(this._coleccionPerfiles().add(nuevoUsuario),
                TIEMPO_SERVIDOR_MS, 'El servidor no respondió');

            const r = await this._guardarNIPServidor(docRef.id, nip);
            if (!r.ok) {
                // Sin NIP el perfil no sirve: se deshace el alta
                await this._coleccionPerfiles().doc(docRef.id).delete().catch(() => {});
                return { success: false, message: r.error || 'No se pudo asignar el NIP' };
            }

            const usuario = { ...nuevoUsuario, id: docRef.id, nipConfigurado: true };
            this.usuarios.push(usuario);
            return { success: true, usuario, nipGenerado: nipElegido ? null : nip };
        } catch (error) {
            if (docRef) await this._coleccionPerfiles().doc(docRef.id).delete().catch(() => {});
            return { success: false, message: mensajeDeError('PER-004', error?.sinConexion ? 'No se pudo contactar al servidor. Revisa tu conexión.' : 'No se pudo crear el perfil', error) };
        } finally {
            this._guardando = false;
        }
    }

    /**
     * Actualiza nombre / rol / permisos y, si se da `nip`, lo cambia en el
     * servidor. Requiere conexión y un administrador verificado.
     */
    async actualizarUsuario(id, datos) {
        if (!window.currentUser) {
            return { success: false, message: 'No hay usuario autenticado' };
        }

        const usuario = this.obtenerPorId(id);
        if (!usuario)            return { success: false, message: 'Usuario no encontrado' };
        if (usuario.esPrincipal) return { success: false, message: 'No se puede modificar el administrador principal' };

        // Solo campos editables: nunca esPrincipal ni otros campos internos
        const datosActualizados = Object.fromEntries(
            CAMPOS_EDITABLES.filter(c => datos[c] !== undefined).map(c => [c, datos[c]]));
        const nuevoNIP = datos.nip ? String(datos.nip) : '';

        if (datosActualizados.nombre !== undefined) {
            datosActualizados.nombre = String(datosActualizados.nombre).trim();
            if (!datosActualizados.nombre) return { success: false, message: 'Ingrese un nombre para el usuario' };
            if (datosActualizados.nombre.length > LIMITES.nombreUsuario && datosActualizados.nombre !== usuario.nombre) {
                return { success: false, message: `El nombre no puede pasar de ${LIMITES.nombreUsuario} caracteres` };
            }
            if (this._nombreRepetido(datosActualizados.nombre, id)) {
                return { success: false, message: 'Ya existe un usuario con ese nombre' };
            }
        }
        if (datosActualizados.rol !== undefined && !ROLES.includes(datosActualizados.rol)) {
            return { success: false, message: 'Rol no válido' };
        }
        if (nuevoNIP && !/^\d{4}$/.test(nuevoNIP)) {
            return { success: false, message: 'El NIP debe tener exactamente 4 dígitos' };
        }

        // Filtrar permisos por techo de cuenta antes de guardar
        if (Array.isArray(datosActualizados.permisos)) {
            const techo = this._permisosMaximosCuenta();
            // C-04: el formulario solo manda las casillas que conoce. Se conservan
            // los permisos que el perfil ya tenía y que el formulario no puede
            // mostrar, para no borrarlos al editar sin querer.
            const conocidos = this._permisosConocidos();
            const preservar = (usuario.permisos || []).filter(p => !conocidos.has(p) && techo.includes(p));
            datosActualizados.permisos = [...new Set(
                [...datosActualizados.permisos.filter(p => techo.includes(p)), ...preservar])];
        }

        try {
            const autorizado = await this._asegurarAdministrador('editar usuarios');
            if (!autorizado.ok) return { success: false, message: autorizado.message };

            await conLimite(this._coleccionPerfiles().doc(id).update({
                ...datosActualizados,
                // Limpiar campo booleano legacy si aún existe
                accesoTotal: firebase.firestore.FieldValue.delete(),
                updatedAt:   firebase.firestore.FieldValue.serverTimestamp()
            }), TIEMPO_SERVIDOR_MS, 'El servidor no respondió');

            const index = this.usuarios.findIndex(u => u.id === id);
            if (index !== -1) {
                const { accesoTotal: _drop, ...resto } = this.usuarios[index];
                this.usuarios[index] = { ...resto, ...datosActualizados };
                // Si se editó el perfil en uso, sus permisos cambian de inmediato
                if (this.usuarioActual?.id === id) this.establecerUsuarioActual(this.usuarios[index]);
            }

            if (nuevoNIP) {
                const r = await this._guardarNIPServidor(id, nuevoNIP);
                if (!r.ok) {
                    return { success: false, message: `Se guardaron los datos, pero el NIP no cambió: ${r.error || this.mensajeResultadoNIP(r)}` };
                }
            }

            return { success: true };
        } catch (error) {
            return { success: false, message: mensajeDeError('PER-005', error?.sinConexion ? 'No se pudo contactar al servidor. Revisa tu conexión.' : 'No se pudo actualizar el perfil', error) };
        }
    }

    /** Borra el perfil y su hash en el servidor. Requiere administrador verificado. */
    async eliminarUsuario(id) {
        if (!window.currentUser) {
            return { success: false, message: 'No hay usuario autenticado' };
        }

        const usuario = this.obtenerPorId(id);
        if (!usuario)            return { success: false, message: 'Usuario no encontrado' };
        if (usuario.esPrincipal) return { success: false, message: 'No se puede eliminar el administrador principal' };

        try {
            const autorizado = await this._asegurarAdministrador('eliminar usuarios');
            if (!autorizado.ok) return { success: false, message: autorizado.message };

            const r = await this._llamarServidorNIP({ accion: 'eliminar', perfilId: id });
            if (!r.ok) return { success: false, message: r.error || 'No se pudo eliminar el usuario' };

            this._escribirLocal(this._claveLocal('nipLocal', id), null);
            this._escribirLocal(this._claveLocal('nipIntentos', id), null);
            this.usuarios = this.usuarios.filter(u => u.id !== id);
            return { success: true };
        } catch (error) {
            return { success: false, message: mensajeDeError('PER-006', error?.sinConexion ? 'No se pudo contactar al servidor. Revisa tu conexión.' : 'No se pudo eliminar el perfil', error) };
        }
    }

    // ─────────────────────────────────────────────────────────
    // HELPERS RETROCOMPATIBLES
    // ─────────────────────────────────────────────────────────
    obtenerPermisos() { return this.permisos; }

    /** Conjunto de permisos que el formulario agrupado puede mostrar (C-04) */
    _permisosConocidos() {
        return new Set(Object.values(this.obtenerPermisosAgrupados()).flatMap(g => Object.keys(g)));
    }

    obtenerPermisosAgrupados() {
        return {
            'General': {
                'dashboard': 'Ver Panel de Control'
            },
            'Productos / Inventario': {
                'productos':          'Acceder a Productos',
                'productos_crear':    'Crear Productos',
                'productos_editar':   'Editar Productos',
                'productos_eliminar': 'Eliminar Productos'
            },
            'Ventas': {
                'ventas':          'Realizar Ventas',
                'ventas_devolver': 'Devolver Ventas (repone stock y resta del reporte)',
                'caja':            'Caja: abrir y cerrar turno, retiros y gastos',
                'clientes':        'Clientes: vender a fiado y registrar abonos'
            },
            'Proveedores': {
                'proveedores':          'Acceder a Proveedores',
                'proveedores_crear':    'Crear Proveedores',
                'proveedores_editar':   'Editar Proveedores',
                'proveedores_eliminar': 'Eliminar Proveedores'
            },
            'Pedidos': {
                'pedidos':           'Acceder a Pedidos a Proveedores',
                'pedidos_gestionar': 'Crear, Editar y Recibir Pedidos',
                'pedidos_reportes':  'Ver y Exportar Reportes de Compras'
            },
            'Reportes': {
                'reportes':         'Acceder a Reportes',
                'reportes_ventas':  'Ver Historial de Ventas y Tickets',
                'reportes_generar': 'Generar Reportes'
            },
            'Configuración': {
                'configuracion':         'Acceder a Configuración',
                'configuracion_colores': 'Personalizar Colores'
            }
        };
    }

    // ─────────────────────────────────────────────────────────
    // CERRAR SESIÓN DE PERFIL (no cierra Firebase Auth)
    // ─────────────────────────────────────────────────────────
    cerrarSesionPerfil() {
        this.usuarioActual = null;
        sessionStorage.removeItem('usuarioActual');
    }
}