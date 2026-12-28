// avisos.js - Notificaciones al celular del dueño (V 1.10).
//
// Cada equipo que activa los avisos guarda un documento en avisosEquipos (solo
// servidor) con su suscripción del navegador, su zona horaria y a qué hora quiere
// cada aviso (null = no lo quiere). `proximo` es el momento del siguiente envío: la
// tarea de cada hora solo lee los equipos a los que ya les toca.
//
// Usa el estándar Web Push con una clave propia (VAPID) que se crea sola la primera
// vez y se guarda en avisosConfig/claves. Así no pide permisos, secretos ni variables.

const crypto = require('crypto');
const planes = require('./planes');

const HORA_MS = 3600 * 1000;
const RETRASO_MAXIMO_MS = 3 * HORA_MS;   // un aviso más atrasado que esto ya no sirve
const EQUIPOS_POR_CUENTA = 10;
const EQUIPOS_POR_LOTE = 200;
const EQUIPOS_A_LA_VEZ = 10;
const DIAS_ATRASO_VISITA = 30;           // igual que «Próximas visitas» del panel de inicio
const TIPOS = ['ventas', 'proveedores', 'semana'];
const CONTACTO = 'mailto:saikiteck.contacto@gmail.com';

// El servidor hace un POST a la dirección que manda el navegador: solo se aceptan
// los servicios de notificaciones de Chrome, Safari, Firefox y Edge.
const SERVICIOS_PUSH = [
    /^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/
];

// ─── Entrada ──────────────────────────────────────────────────────────────────

function endpointValido(endpoint) {
    if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
    try {
        const url = new URL(endpoint);
        return url.protocol === 'https:' && !url.port && SERVICIOS_PUSH.some(s => s.test(url.hostname));
    } catch (_) { return false; }
}

function zonaValida(zona) {
    if (typeof zona !== 'string' || !zona || zona.length > 60) return false;
    try { new Intl.DateTimeFormat('es-MX', { timeZone: zona }); return true; } catch (_) { return false; }
}

const esClave = (v, largo) => typeof v === 'string' && /^[A-Za-z0-9_-]+=*$/.test(v) && Buffer.from(v, 'base64url').length === largo;
const esHora = h => h === null || (Number.isInteger(h) && h >= 0 && h <= 23);

/** Valida el cuerpo de la petición. @returns {{ok: true, accion, ...} | {ok: false, error}} */
function validarAvisos(cuerpo) {
    const mal = error => ({ ok: false, codigo: 'datos', error });
    const c = cuerpo && typeof cuerpo === 'object' ? cuerpo : {};
    if (c.accion === 'clave') return { ok: true, accion: 'clave' };
    if (['leer', 'probar', 'quitar'].includes(c.accion)) {
        return endpointValido(c.endpoint) ? { ok: true, accion: c.accion, endpoint: c.endpoint } : mal('Equipo inválido');
    }
    if (c.accion !== 'guardar') return mal('Acción inválida');

    const { endpoint, keys } = c.suscripcion || {};
    if (!endpointValido(endpoint) || !esClave(keys?.p256dh, 65) || !esClave(keys?.auth, 16)) {
        return mal('Este navegador no entregó una dirección válida para las notificaciones');
    }
    if (!zonaValida(c.zona)) return mal('Zona horaria inválida');
    if (!TIPOS.every(t => esHora(c[t]))) return mal('Hora inválida');
    if (TIPOS.every(t => c[t] === null)) return mal('Elige al menos un aviso');
    return {
        ok: true, accion: 'guardar', zona: c.zona,
        ventas: c.ventas, proveedores: c.proveedores, semana: c.semana,
        suscripcion: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }
    };
}

// ─── Horario ──────────────────────────────────────────────────────────────────

/** Fecha y hora de un momento en una zona: { dia: 'YYYY-MM-DD', hora: 0-23 } */
function enZona(ms, zona) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: zona, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit'
    }).formatToParts(ms).map(x => [x.type, x.value]));
    return { dia: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour) };
}

function sumarDias(dia, n) {
    return new Date(Date.parse(`${dia}T00:00:00Z`) + n * 24 * HORA_MS).toISOString().slice(0, 10);
}

const esDomingo = dia => new Date(`${dia}T00:00:00Z`).getUTCDay() === 0;

/** Avisos que le tocan al equipo en la hora de `ms` */
function avisosDeLaHora(equipo, ms) {
    const { dia, hora } = enZona(ms, equipo.zona);
    return TIPOS.filter(t => equipo[t] === hora && (t !== 'semana' || esDomingo(dia)));
}

/** Primera hora en punto DESPUÉS de `ms` en la que le toca algún aviso */
function siguienteEnvio(equipo, ms) {
    let t = Math.floor(ms / HORA_MS) * HORA_MS;
    for (let i = 0; i < 8 * 24; i++) {
        t += HORA_MS;
        if (avisosDeLaHora(equipo, t).length) return t;
    }
    return null;
}

// ─── Cuentas ──────────────────────────────────────────────────────────────────
// Las mismas fórmulas de la app: util.js (redondearMoneda, costoItems) y la ganancia
// neta de reportes.js. pruebas/avisos.test.mjs falla si dejan de coincidir.

function redondear(n) {
    const centavos = Math.abs(n) * 100;
    const r = Math.sign(n) * Math.round(centavos + centavos * 1e-12) / 100;
    return r === 0 ? 0 : r;   // nunca -0
}
const numero = v => Number(v) || 0;

function costoItems(items) {
    return (Array.isArray(items) ? items : []).reduce((suma, item) => {
        const compra = numero(item.producto?.precioCompra);
        if (!item.esGranel) return suma + compra * numero(item.cantidad);
        return suma + (item.costoGranel != null ? numero(item.costoGranel) : compra * (numero(item.gramos) / 1000));
    }, 0);
}

/** Registros de una colección cuyo día (en la zona del equipo) cae entre desde y hasta, incluidos */
async function leerDias(base, coleccion, zona, desde, hasta) {
    // Un día de margen a cada lado: `fecha` está en UTC y el `dia` de una venta puede diferir un poco
    const snap = await base.collection(coleccion)
        .where('fecha', '>=', `${sumarDias(desde, -1)}T00:00:00.000Z`)
        .where('fecha', '<', `${sumarDias(hasta, 3)}T00:00:00.000Z`).get();
    const diaDe = r => {
        if (coleccion === 'ventas' && /^\d{4}-\d{2}-\d{2}$/.test(r.dia || '')) return r.dia;
        const ms = Date.parse(r.fecha);
        return Number.isNaN(ms) ? '' : enZona(ms, zona).dia;
    };
    return snap.docs.map(d => d.data()).map(r => ({ ...r, _dia: diaDe(r) })).filter(r => r._dia >= desde && r._dia <= hasta);
}

function resumir({ ventas, gastos, bajas }) {
    const r = { total: 0, tickets: 0, efectivo: 0, tarjeta: 0, fiado: 0, costo: 0, gastos: 0, mermas: 0 };
    for (const v of ventas) {
        const devolucion = v.tipo === 'devolucion';
        r.total += numero(v.total);
        if (['efectivo', 'tarjeta', 'fiado'].includes(v.metodoPago)) r[v.metodoPago] += numero(v.total);
        r.costo += (devolucion ? -1 : 1) * costoItems(v.items);
        if (!devolucion) r.tickets++;
    }
    for (const g of gastos) if (!g.anulado) r.gastos += numero(g.monto);
    for (const b of bajas) r.mermas += numero(b.costoPerdido);
    for (const k of Object.keys(r)) r[k] = redondear(r[k]);
    r.neta = redondear(r.total - r.costo - r.gastos - r.mermas);
    return { ...r, registros: ventas.length };
}

async function leerCuentas(base, zona, desde, hasta) {
    const [ventas, gastos, bajas] = await Promise.all(
        ['ventas', 'gastos', 'bajasInventario'].map(c => leerDias(base, c, zona, desde, hasta)));
    return { ventas, gastos, bajas };
}

const entre = (datos, desde, hasta) => Object.fromEntries(
    Object.entries(datos).map(([k, lista]) => [k, lista.filter(r => r._dia >= desde && r._dia <= hasta)]));

// ─── Textos ───────────────────────────────────────────────────────────────────

function dinero(n) {
    return `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const fechaCorta = dia => new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
    .format(new Date(`${dia}T00:00:00Z`));
const horaTexto = (ms, zona) => new Intl.DateTimeFormat('es-MX', { timeZone: zona, hour: 'numeric', minute: '2-digit', hour12: true }).format(ms);

async function avisoVentas(base, equipo, ms) {
    // Por la mañana todavía no hay nada que contar: va el día anterior completo
    const { dia: hoy, hora } = enZona(ms, equipo.zona);
    const dia = hora < 12 ? sumarDias(hoy, -1) : hoy;
    const cual = dia === hoy ? 'hoy' : 'ayer';
    const r = resumir(await leerCuentas(base, equipo.zona, dia, dia));
    const corte = dia === hoy ? ` Hasta las ${horaTexto(ms, equipo.zona)}.` : '';
    if (!r.registros) {
        return { titulo: `Sin ventas registradas ${cual}`, cuerpo: `No ha llegado ninguna venta de ${cual}.${corte}` };
    }
    return {
        titulo: `Venta de ${cual}: ${dinero(r.total)}`,
        cuerpo: `Ganancia neta ${dinero(r.neta)} en ${r.tickets} ticket${r.tickets === 1 ? '' : 's'}.\n`
            + `Efectivo ${dinero(r.efectivo)} · Tarjeta ${dinero(r.tarjeta)} · Fiado ${dinero(r.fiado)}.${corte}`
    };
}

async function avisoSemana(base, equipo, ms) {
    const { dia: hoy, hora } = enZona(ms, equipo.zona);
    const hasta = hora < 12 ? sumarDias(hoy, -1) : hoy;
    const desde = sumarDias(hasta, -6);
    const datos = await leerCuentas(base, equipo.zona, sumarDias(desde, -7), hasta);
    const r = resumir(entre(datos, desde, hasta));
    const antes = resumir(entre(datos, sumarDias(desde, -7), sumarDias(desde, -1)));
    const cambio = antes.total > 0 ? Math.round((r.total - antes.total) / antes.total * 100) : null;
    const comparado = cambio === null ? ''
        : cambio === 0 ? ' (igual que la semana anterior)'
        : ` (${Math.abs(cambio)}% ${cambio > 0 ? 'más' : 'menos'} que la semana anterior)`;
    return {
        titulo: `Ganancia neta de la semana: ${dinero(r.neta)}`,
        cuerpo: `Ventas ${dinero(r.total)}${comparado}.\nCosto ${dinero(r.costo)} · Gastos ${dinero(r.gastos)} · Mermas ${dinero(r.mermas)}.\n`
            + `Del ${fechaCorta(desde)} al ${fechaCorta(hasta)}.`
    };
}

/** Quién viene hoy (y sigue sin marcar) y quién viene mañana. null si no viene nadie. */
async function avisoProveedores(base, equipo, ms) {
    const { dia: hoy } = enZona(ms, equipo.zona);
    const manana = sumarDias(hoy, 1);
    const snap = await base.collection('proveedores')
        .where('fechaVisita', '>=', sumarDias(hoy, -DIAS_ATRASO_VISITA)).where('fechaVisita', '<=', manana).get();
    const pendientes = snap.docs.map(d => d.data()).filter(p => !p.visitaRealizada);
    const nombres = lista => {
        const n = lista.map(p => String(p.nombre || 'Sin nombre'));
        return n.slice(0, 5).join(', ') + (n.length > 5 ? ` y ${n.length - 5} más` : '');
    };
    const deHoy = pendientes.filter(p => p.fechaVisita === hoy);
    const deManana = pendientes.filter(p => p.fechaVisita === manana);
    if (!deHoy.length && !deManana.length) return null;
    const vienen = lista => (lista.length === 1 ? 'viene 1 proveedor' : `vienen ${lista.length} proveedores`);
    const atrasados = pendientes.filter(p => p.fechaVisita < hoy);
    return {
        titulo: deHoy.length ? `Hoy ${vienen(deHoy)}` : `Mañana ${vienen(deManana)}`,
        cuerpo: [
            deHoy.length && `Hoy: ${nombres(deHoy)}`,
            deManana.length && `Mañana: ${nombres(deManana)}`,
            atrasados.length && `Visitas sin marcar: ${nombres(atrasados)}`
        ].filter(Boolean).join('\n')
    };
}

const ARMAR = { ventas: avisoVentas, proveedores: avisoProveedores, semana: avisoSemana };

// ─── Envío ────────────────────────────────────────────────────────────────────

/** Claves VAPID del sistema. Se crean una sola vez: cambiarlas apagaría todos los avisos. */
async function clavesDe(db) {
    const ref = db.collection('avisosConfig').doc('claves');
    const snap = await ref.get();
    if (snap.exists) return snap.data();
    const { generateVAPIDKeys } = await import('web-push');
    const nuevas = generateVAPIDKeys();
    return db.runTransaction(async tx => {
        const actual = await tx.get(ref);
        if (actual.exists) return actual.data();
        tx.set(ref, nuevas);
        return nuevas;
    });
}

async function enviarPush(suscripcion, contenido, claves) {
    const { sendNotification } = await import('web-push');
    await sendNotification(suscripcion, JSON.stringify(contenido), {
        vapidDetails: { subject: CONTACTO, publicKey: claves.publicKey, privateKey: claves.privateKey },
        TTL: 12 * 3600, urgency: 'high', timeout: 15000
    });
}

/**
 * Arma y manda los `tipos` a un equipo. Los datos de la cuenta se comprueban al
 * enviar: pudo vencer, bajar de plan o quitarle al perfil el rol de administrador.
 * @returns {Promise<{enviados: number, baja?: boolean}>}
 */
async function enviarA({ db, enviar = enviarPush }, ref, equipo, tipos, ms) {
    const base = db.collection('users').doc(equipo.uid);
    const [cuenta, perfil] = await db.getAll(base, base.collection('perfiles').doc(equipo.perfilId));
    const p = perfil.exists ? perfil.data() : {};
    if (p.rol !== 'administrador' && p.esPrincipal !== true) { await ref.delete(); return { enviados: 0, baja: true }; }
    if (cuenta.get('suspendida') === true || planes.accesoVencido(cuenta.data(), ms)) return { enviados: 0 };

    const permitidos = tipos.filter(t => t !== 'proveedores' || planes.planDeDocumento(cuenta).permisos.includes('proveedores'));
    const claves = await clavesDe(db);
    let enviados = 0;
    for (const tipo of permitidos) {
        const aviso = await ARMAR[tipo](base, equipo, ms);
        if (!aviso) continue;
        try {
            await enviar(equipo.suscripcion, { ...aviso, tipo }, claves);
            enviados++;
        } catch (err) {
            // 404/410: el equipo quitó el permiso, cerró sesión o borró la app
            if (err?.statusCode !== 404 && err?.statusCode !== 410) throw err;
            await ref.delete();
            return { enviados, baja: true };
        }
    }
    return { enviados };
}

/** Tarea de cada hora: manda lo que ya toca y programa el siguiente envío de cada equipo */
async function enviarPendientes(deps, ahora = Date.now()) {
    const total = { equipos: 0, enviados: 0, fallidos: 0 };
    const atender = async doc => {
        const equipo = doc.data();
        // Se reprograma ANTES de enviar: si algo falla se pierde un aviso, no se repite
        try { await doc.ref.update({ proximo: siguienteEnvio(equipo, ahora) }, { lastUpdateTime: doc.updateTime }); }
        catch (_) { return; }   // el dueño lo acaba de cambiar o quitar
        if (ahora - equipo.proximo > RETRASO_MAXIMO_MS) return;
        total.equipos++;
        try {
            total.enviados += (await enviarA(deps, doc.ref, equipo, avisosDeLaHora(equipo, equipo.proximo), equipo.proximo)).enviados;
        } catch (err) {
            total.fallidos++;
            console.error('[enviarAvisos] No se pudo avisar a', equipo.uid, err?.statusCode || '', err?.message || err);
        }
    };
    let snap;
    do {
        snap = await deps.db.collection('avisosEquipos').where('proximo', '<=', ahora).orderBy('proximo').limit(EQUIPOS_POR_LOTE).get();
        for (let i = 0; i < snap.size; i += EQUIPOS_A_LA_VEZ) {
            await Promise.all(snap.docs.slice(i, i + EQUIPOS_A_LA_VEZ).map(atender));
        }
    } while (snap.size === EQUIPOS_POR_LOTE);
    return total;
}

// ─── Acciones de la pantalla ──────────────────────────────────────────────────

/** @param {object} s  resultado de validarAvisos  @param {object} token  sesión de la cuenta (claims del NIP) */
async function ejecutar(deps, s, token, ahora = Date.now()) {
    const { db } = deps;
    const equipos = db.collection('avisosEquipos');
    if (s.accion === 'clave') return { ok: true, clave: (await clavesDe(db)).publicKey };

    const endpoint = s.endpoint || s.suscripcion.endpoint;
    const ref = equipos.doc(crypto.createHash('sha256').update(endpoint).digest('hex'));

    if (s.accion === 'guardar') {
        const equipo = {
            uid: token.uid, perfilId: token.perfilId, zona: s.zona, suscripcion: s.suscripcion,
            ventas: s.ventas, proveedores: s.proveedores, semana: s.semana, guardadoEn: ahora
        };
        const suyos = await equipos.where('uid', '==', token.uid).get();
        if (suyos.docs.filter(d => d.id !== ref.id).length >= EQUIPOS_POR_CUENTA) {
            return { ok: false, codigo: 'limite', error: `Ya hay ${EQUIPOS_POR_CUENTA} equipos con avisos en esta cuenta. Desactívalos en uno que ya no uses.` };
        }
        await ref.set({ ...equipo, proximo: siguienteEnvio(equipo, ahora) });
        return { ok: true };
    }

    const snap = await ref.get();
    const equipo = snap.exists && snap.data().uid === token.uid ? snap.data() : null;
    if (s.accion === 'leer') {
        return { ok: true, avisos: equipo && { ventas: equipo.ventas, proveedores: equipo.proveedores, semana: equipo.semana } };
    }
    if (s.accion === 'quitar') {
        if (equipo) await ref.delete();
        return { ok: true };
    }
    // probar: manda ahora lo que el equipo tiene elegido
    if (!equipo) return { ok: false, codigo: 'sin-equipo', error: 'Este equipo no tiene los avisos activados' };
    const r = await enviarA(deps, ref, equipo, TIPOS.filter(t => equipo[t] !== null), ahora);
    if (r.baja) return { ok: false, codigo: 'sin-equipo', error: 'Este equipo ya no acepta avisos. Actívalos de nuevo.' };
    return { ok: true, enviados: r.enviados };
}

module.exports = {
    TIPOS, validarAvisos, enZona, avisosDeLaHora, siguienteEnvio, costoItems, resumir,
    avisoVentas, avisoSemana, avisoProveedores, enviarPendientes, ejecutar
};
