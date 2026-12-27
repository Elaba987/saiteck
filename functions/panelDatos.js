// panelDatos.js - Reglas y validación del Panel SaikiTeck (V 1.7). Sin Firebase,
// para poder probarlas por separado. Quien lee y escribe es panel.js.
//
//   clientesSaiTeck/{id}         ficha del cliente: contacto, cuota y próxima fecha de pago
//   clientesSaiTeck/{id}/pagos   pagos registrados a mano
//   clavesLicencia/{huella}      claves de licencia permanente, de un solo uso
//   solicitudesLanding/{id}      formularios enviados desde la página de ventas
//   bitacoraSaiTeck/{id}         historial: quién cambió planes, cuentas, pagos y claves
//   solicitudesLimite/{día}      cuántas solicitudes entraron ese día (freno de spam)
//
// El plan NO se guarda en la ficha: vive en users/{uid}, que es lo que obedece la app.

const crypto = require('crypto');
const paquetes = require('./paquetes');
const { USUARIOS_EXTRA_MAXIMO, DIAS_PRUEBA } = require('./planes');

const PREFIJO_LICENCIA = 'LIC';
const MAX_LICENCIAS_POR_LOTE = 50;
const PERIODOS = ['mensual', 'anual', 'ninguno'];
const METODOS_PAGO = ['transferencia', 'efectivo', 'tarjeta', 'otro'];
const ESTADOS_SOLICITUD = ['nueva', 'contactada', 'cliente', 'descartada'];
const PLANES_VALIDOS = ['basico', 'pro', 'completa'];
const TIPOS_ACCESO = ['prueba', 'suscripcion', 'libre'];

// ─── Claves de licencia ────────────────────────────────────────────────────

/** Clave nueva, p. ej. LIC-7KQ2-M9XD-4TRB-HZ3N */
function generarClaveLicencia() {
    return PREFIJO_LICENCIA + paquetes.generarClave().slice(3);
}

/** Lo que escribió el cliente → los 16 caracteres de la clave, o null */
function normalizarClaveLicencia(texto) {
    const s = String(texto ?? '').toUpperCase().replace(/[\s\-_.]/g, '');
    if (!s.startsWith(PREFIJO_LICENCIA) || s.length !== paquetes.LARGO_CLAVE + PREFIJO_LICENCIA.length) return null;
    return paquetes.normalizarClave(s.slice(PREFIJO_LICENCIA.length));
}

/** Huella con la que se guarda: distinta de la de un paquete con los mismos caracteres */
function huellaLicencia(normalizada) {
    return crypto.createHash('sha256').update(`saiteck-licencia:${normalizada}`).digest('hex');
}

/** Contraseña temporal legible, p. ej. 7KQ2-M9XD-4TRB (60 bits) */
function generarContrasena() {
    return paquetes.generarClave().slice(4, 18);
}

// ─── Fechas (siempre 'YYYY-MM-DD') ─────────────────────────────────────────

function fechaValida(texto) {
    if (typeof texto !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(texto)) return false;
    const d = new Date(`${texto}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === texto;
}

/** Hoy en la hora del centro de México */
function hoyMexico(ahora = new Date()) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(ahora);
}

/**
 * Suma meses respetando el día de pago: quien paga los días 31 paga el 28 de
 * febrero y vuelve al 31 en marzo.
 */
function sumarMeses(fecha, meses, diaPago = Number(fecha.slice(8))) {
    const [a, m] = fecha.split('-').map(Number);
    const indice = a * 12 + (m - 1) + meses;
    const anio = Math.floor(indice / 12), mes = indice % 12;
    const ultimo = new Date(Date.UTC(anio, mes + 1, 0)).getUTCDate();
    return `${anio}-${String(mes + 1).padStart(2, '0')}-${String(Math.min(diaPago, ultimo)).padStart(2, '0')}`;
}

/** 'YYYY-MM-DD' ± n días */
function sumarDias(fecha, dias) {
    return new Date(Date.parse(`${fecha}T00:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);
}

/** Próxima fecha tras un pago. Sin cobro periódico no hay próxima fecha. */
function siguientePago({ periodo, proximoPago, diaPago }, fechaDelPago) {
    if (periodo !== 'mensual' && periodo !== 'anual') return proximoPago || null;
    const base = proximoPago || fechaDelPago;
    return sumarMeses(base, periodo === 'anual' ? 12 : 1, diaPago || Number(base.slice(8)));
}

/**
 * Qué cubre un pago: { proximoPago, diaPago }.
 * Con vencimiento automático, quien pagó ya vencido estuvo sin servicio: su periodo
 * empieza el día en que pagó. Sin él se respeta su día de pago, salvo que al
 * activarle el vencimiento la fecha resultara ya pasada.
 * D-04: un pago nunca acorta el acceso. Si la cuenta tiene acceso más allá de la
 * fecha de su ficha (o la ficha no tiene fecha), el periodo se suma a ese día.
 * @param {object} opciones { yaVence, activar, hoy, accesoHasta }
 */
function cubrirPago(cliente, fechaDelPago, { yaVence = false, activar = false, hoy = hoyMexico(), accesoHasta = null } = {}) {
    const periodico = cliente.periodo === 'mensual' || cliente.periodo === 'anual';
    if (periodico && yaVence && accesoHasta && accesoHasta > (cliente.proximoPago || '')) {
        cliente = { ...cliente, proximoPago: accesoHasta, diaPago: Number(accesoHasta.slice(8)) };
    }
    const siguiente = siguientePago(cliente, fechaDelPago);
    const atrasado = cliente.proximoPago && siguiente !== cliente.proximoPago && cliente.proximoPago < fechaDelPago;
    if (atrasado && (yaVence || (activar && siguiente < hoy))) {
        return { proximoPago: siguientePago({ periodo: cliente.periodo }, fechaDelPago), diaPago: Number(fechaDelPago.slice(8)) };
    }
    return { proximoPago: siguiente, diaPago: cliente.diaPago || (siguiente ? Number(siguiente.slice(8)) : null) };
}

/**
 * D-05: al anular un pago, los que siguen se vuelven a calcular desde la fecha que
 * había antes de él. Así el orden en que se anulan no cambia el resultado.
 * @param {object} anulado  el pago que se anula
 * @param {object[]} vivos  pagos sin anular, cada uno con su `id`
 * @param {string} periodo  de la ficha, para pagos que no guardaron el suyo
 * @returns {{ultimo: string, final: {proximoPago, diaPago}, cambios: object[]}} `ultimo`: hasta dónde
 *          llegaba la cadena; `cambios`: { id, ...campos } de los pagos que siguen
 */
function rehacerPagos(anulado, vivos, periodo) {
    let fecha = anulado.proximoAnterior ?? null, dia = anulado.diaAnterior ?? null;
    let acceso = anulado.accesoAnterior ?? null, ultimo = anulado.proximoNuevo;
    const cambios = [], pendientes = vivos.filter(v => v.proximoNuevo !== v.proximoAnterior);
    for (;;) {
        const i = pendientes.findIndex(v => (v.proximoAnterior ?? null) === ultimo);
        if (i < 0) break;
        const [v] = pendientes.splice(i, 1);
        ultimo = v.proximoNuevo;
        const cubre = cubrirPago({ periodo: v.periodo || periodo, proximoPago: fecha, diaPago: dia }, v.fecha,
            { yaVence: Boolean(v.accesoAnterior), hoy: v.fecha });
        const cambio = { id: v.id, proximoAnterior: fecha, diaAnterior: dia, proximoNuevo: cubre.proximoPago };
        if (v.accesoAnterior && acceso) cambio.accesoAnterior = acceso;
        cambios.push(cambio);
        fecha = cubre.proximoPago;
        dia = cubre.diaPago;
        if (v.accesoAnterior) acceso = { accesoHasta: fecha, enPrueba: false, configurado: true };
    }
    return { ultimo, final: { proximoPago: fecha, diaPago: dia, acceso }, cambios };
}

// ─── Solicitudes del panel ─────────────────────────────────────────────────

const ACCIONES_CLIENTE = ['canjearLicencia', 'aceptarTerminos'];
const ACCIONES_ADMIN = [
    'listarClientes', 'guardarCliente', 'archivarCliente', 'cambiarPlan', 'cambiarComplemento', 'crearCuenta', 'suspenderCuenta', 'cambiarAcceso',
    'registrarPago', 'listarPagos', 'anularPago',
    'generarLicencias', 'listarLicencias', 'anularLicencia',
    'listarSolicitudes', 'estadoSolicitud', 'eliminarSolicitud', 'listarBitacora'
];

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const mal = (error, codigo = 'datos') => ({ ok: false, codigo, error });

/** Texto de una línea, recortado; undefined/null → '' */
function linea(valor, maximo) {
    if (valor === undefined || valor === null) return '';
    return String(valor).replace(/\s+/g, ' ').trim().slice(0, maximo);
}
function parrafo(valor, maximo) {
    if (valor === undefined || valor === null) return '';
    return String(valor).replace(/\r\n/g, '\n').trim().slice(0, maximo);
}
function monto(valor) {
    const n = Number(valor);
    return valor !== '' && valor !== null && Number.isFinite(n) && n >= 0 && n <= 999999.99
        ? Math.round(n * 100) / 100 : null;
}

/**
 * Hasta cuándo puede entrar una cuenta. No acepta fechas pasadas: bloquear en el
 * momento es suspender.
 * @returns {{error:string} | {tipo:'prueba'|'suscripcion'|'libre', hasta:string|null}}
 */
function leerAcceso(tipo, hasta, hoy = hoyMexico()) {
    if (!TIPOS_ACCESO.includes(tipo)) return { error: 'Tipo de acceso no válido' };
    if (tipo === 'libre') return { tipo, hasta: null };
    const fecha = hasta || (tipo === 'prueba' ? sumarDias(hoy, DIAS_PRUEBA) : null);
    if (!fechaValida(fecha)) return { error: 'Escribe hasta qué día tiene acceso' };
    if (fecha < hoy) return { error: 'Esa fecha ya pasó. Para bloquear la cuenta hoy usa «Suspender».' };
    return { tipo, hasta: fecha };
}

function validarPanel(datos) {
    const d = datos && typeof datos === 'object' && !Array.isArray(datos) ? datos : {};
    const accion = d.accion;
    if (![...ACCIONES_CLIENTE, ...ACCIONES_ADMIN].includes(accion)) return mal('Acción no válida');
    const s = { ok: true, accion };

    const exigirId = (campo) => {
        if (typeof d[campo] !== 'string' || !ID.test(d[campo])) return false;
        s[campo] = d[campo];
        return true;
    };

    switch (accion) {
        case 'canjearLicencia':
            s.clave = normalizarClaveLicencia(d.clave);
            if (!s.clave) return mal('La clave no tiene el formato correcto (LIC-XXXX-XXXX-XXXX-XXXX)', 'clave-formato');
            break;

        case 'aceptarTerminos':
            // La versión es la fecha de «Última actualización» de los Términos
            if (!fechaValida(d.version)) return mal('Versión de los términos no válida');
            s.version = d.version;
            s.claveCambiada = d.claveCambiada === true;
            break;

        case 'guardarCliente': {
            if (d.id && !exigirId('id')) return mal('Cliente no válido');
            if (d.solicitudId && !exigirId('solicitudId')) return mal('Solicitud no válida');
            const f = {
                negocio: linea(d.negocio, 80), contacto: linea(d.contacto, 80),
                telefono: linea(d.telefono, 20), correo: linea(d.correo, 120),
                notas: parrafo(d.notas, 1000), correoCuenta: linea(d.correoCuenta, 120).toLowerCase(),
                periodo: d.periodo || 'mensual'
            };
            if (!f.negocio && !f.contacto) return mal('Escribe el nombre del negocio o del contacto');
            if (f.correo && !CORREO.test(f.correo)) return mal('El correo de contacto no es válido');
            if (f.correoCuenta && !CORREO.test(f.correoCuenta)) return mal('El correo de la cuenta no es válido');
            if (!PERIODOS.includes(f.periodo)) return mal('Tipo de cobro no válido');
            f.cuota = d.cuota === undefined || d.cuota === '' ? 0 : monto(d.cuota);
            if (f.cuota === null) return mal('La cuota no es válida');
            f.proximoPago = d.proximoPago || null;
            if (f.proximoPago !== null && !fechaValida(f.proximoPago)) return mal('La fecha del próximo pago no es válida');
            if (f.periodo === 'ninguno') f.proximoPago = null;
            s.ficha = f;
            break;
        }

        case 'archivarCliente':
            if (!exigirId('id')) return mal('Cliente no válido');
            s.archivado = d.archivado === true;
            break;

        case 'suspenderCuenta':
            if (!exigirId('uid')) return mal('Cuenta no válida');
            s.suspender = d.suspender === true;
            break;

        case 'crearCuenta':
        case 'cambiarPlan':
            if (accion === 'cambiarPlan' && !exigirId('uid')) return mal('Cuenta no válida');
            if (accion === 'crearCuenta') {
                if (!exigirId('id')) return mal('Cliente no válido');
                s.correo = linea(d.correo, 120).toLowerCase();
                if (!CORREO.test(s.correo)) return mal('Escribe un correo válido para la cuenta');
            }
            if (!PLANES_VALIDOS.includes(d.plan)) return mal('Plan no válido');
            s.plan = d.plan;
            s.usuariosExtra = Number(d.usuariosExtra ?? 0);
            if (!Number.isInteger(s.usuariosExtra) || s.usuariosExtra < 0 || s.usuariosExtra > USUARIOS_EXTRA_MAXIMO) {
                return mal(`Los usuarios extra van de 0 a ${USUARIOS_EXTRA_MAXIMO}`);
            }
            // El Pro y la licencia ya incluyen el cobro con tarjeta: el complemento es del Básico
            s.complementoTarjeta = s.plan === 'basico' && d.complementoTarjeta === true;
            if (accion === 'crearCuenta' && d.acceso !== undefined) {
                s.acceso = leerAcceso(s.plan === 'completa' ? 'libre' : d.acceso, d.hasta);
                if (s.acceso.error) return mal(s.acceso.error);
            }
            break;

        case 'cambiarAcceso':
            if (!exigirId('uid')) return mal('Cuenta no válida');
            s.acceso = leerAcceso(d.acceso, d.hasta);
            if (s.acceso.error) return mal(s.acceso.error);
            break;

        case 'cambiarComplemento':
            if (!exigirId('uid')) return mal('Cuenta no válida');
            s.activo = d.activo === true;
            break;

        case 'registrarPago':
            if (!exigirId('id')) return mal('Cliente no válido');
            // Lo genera el navegador: reintentar el mismo pago no lo registra dos veces
            if (!exigirId('pagoId')) return mal('Pago no válido');
            s.monto = monto(d.monto);
            if (!s.monto) return mal('Escribe cuánto pagó');
            if (!fechaValida(d.fecha)) return mal('La fecha del pago no es válida');
            s.fecha = d.fecha;
            if (!METODOS_PAGO.includes(d.metodo)) return mal('Forma de pago no válida');
            s.metodo = d.metodo;
            s.nota = linea(d.nota, 120);
            s.avanzar = d.avanzar !== false;
            s.activarVencimiento = d.activarVencimiento === true;
            break;

        case 'listarPagos':
            if (!exigirId('id')) return mal('Cliente no válido');
            break;
        case 'anularPago':
            if (!exigirId('id') || !exigirId('pagoId')) return mal('Pago no válido');
            break;

        case 'generarLicencias':
            s.cantidad = Number(d.cantidad);
            if (!Number.isInteger(s.cantidad) || s.cantidad < 1 || s.cantidad > MAX_LICENCIAS_POR_LOTE) {
                return mal(`Pide entre 1 y ${MAX_LICENCIAS_POR_LOTE} claves`);
            }
            s.nota = linea(d.nota, 120);
            break;
        case 'anularLicencia':
            if (typeof d.id !== 'string' || !/^[a-f0-9]{64}$/.test(d.id)) return mal('Clave no válida');
            s.id = d.id;
            break;

        case 'estadoSolicitud':
            if (!exigirId('id')) return mal('Solicitud no válida');
            if (!ESTADOS_SOLICITUD.includes(d.estado)) return mal('Estado no válido');
            s.estado = d.estado;
            break;
        case 'eliminarSolicitud':
            if (!exigirId('id')) return mal('Solicitud no válida');
            break;
        default: // listas: sin datos
    }
    return s;
}

// ─── Formulario público de la página de ventas ─────────────────────────────

const MS_MINIMO_HUMANO = 3000;
const MAX_POR_CONEXION = 8;      // por día; varias personas pueden compartir la misma red móvil
const MAX_POR_RED = 60;           // solicitudes por día desde la dirección que agrega Google
const MAX_POR_DIA = 300;         // tope general: frena un ataque aunque cambie de conexión

/**
 * @returns {{ok:true, bot:true} | {ok:true, id, datos} | {ok:false, codigo, error}}
 */
function validarFormulario(cuerpo) {
    const d = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? cuerpo : {};
    // Campo trampa lleno o envío instantáneo: es un programa, no una persona
    if (linea(d.sitio, 10) !== '') return { ok: true, bot: true };
    if (d.ms !== undefined && !(Number(d.ms) >= MS_MINIMO_HUMANO)) return { ok: true, bot: true };

    const datos = {
        nombre: linea(d.nombre, 80), telefono: linea(d.telefono, 25), negocio: linea(d.negocio, 80),
        giro: linea(d.giro, 60), correo: linea(d.correo, 120), plan: linea(d.plan, 60),
        paquete: linea(d.paquete, 60), mensaje: parrafo(d.mensaje, 1000)
    };
    if (!datos.nombre) return mal('Escribe tu nombre.');
    const digitos = datos.telefono.replace(/\D/g, '');
    if (digitos.length < 10 || digitos.length > 15 || !/^[\d\s()+.-]+$/.test(datos.telefono)) {
        return mal('Escribe un teléfono de 10 dígitos.');
    }
    if (datos.correo && !CORREO.test(datos.correo)) return mal('El correo no parece válido.');
    const id = typeof d.id === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(d.id) ? d.id : crypto.randomUUID();
    return { ok: true, id, datos };
}

/**
 * De dónde viene una solicitud (W-06). `visitante` la declara la petición y se
 * puede falsificar llamando directo a la función; `red` es la última dirección de
 * x-forwarded-for, la que agrega Google, y no se puede fingir. Detrás del hosting
 * `red` es de un servidor compartido por muchos visitantes: por eso su tope es mayor.
 */
function conexionesDe(req) {
    const saltos = String(req.get('x-forwarded-for') || '').split(',').map(x => x.trim()).filter(Boolean);
    return {
        visitante: String(req.get('fastly-client-ip') || saltos[0] || req.ip || '').trim(),
        red: saltos[saltos.length - 1] || String(req.ip || '')
    };
}

/** Identifica la conexión sin guardar la IP; cambia cada día */
function huellaConexion(ip, dia) {
    return crypto.createHash('sha256').update(`saikiteck-solicitud:${dia}:${ip || 'sin-ip'}`).digest('hex').slice(0, 24);
}

/** ¿Cabe otra solicitud hoy? registro = { total, conexiones: { huella: n }, redes: { huella: n } } */
function cabeSolicitud(registro, conexion, red = null) {
    return (Number(registro?.total) || 0) < MAX_POR_DIA
        && (Number(registro?.conexiones?.[conexion]) || 0) < MAX_POR_CONEXION
        && (red === null || (Number(registro?.redes?.[red]) || 0) < MAX_POR_RED);
}

module.exports = {
    MAX_LICENCIAS_POR_LOTE, MAX_POR_CONEXION, MAX_POR_RED, MAX_POR_DIA, ACCIONES_ADMIN,
    generarClaveLicencia, normalizarClaveLicencia, huellaLicencia, generarContrasena,
    fechaValida, hoyMexico, sumarMeses, sumarDias, siguientePago, cubrirPago, rehacerPagos, leerAcceso,
    validarPanel, validarFormulario, conexionesDe, huellaConexion, cabeSolicitud
};
