// panel.js - Panel SaiTeck (V 1.7): lo que hace cada acción en Firestore.
// Recibe { db, auth } del Admin SDK; index.js comprueba antes quién llama.

const { FieldValue } = require('firebase-admin/firestore');
const paquetes = require('./paquetes');
const p = require('./panelDatos');
const { planDeDocumento } = require('./planes');

const MAX_CUENTAS = 5000;
const marca = FieldValue.serverTimestamp;
const milis = f => (f && typeof f.toMillis === 'function' ? f.toMillis() : null);
const fallo = (error, codigo = 'datos') => ({ ok: false, codigo, error });

// ─── Clientes ──────────────────────────────────────────────────────────────

/** Todas las cuentas de acceso, salvo las de la administración */
async function leerCuentas({ db, auth }, admins) {
    const usuarios = [];
    let pagina;
    do {
        const r = await auth.listUsers(1000, pagina);
        usuarios.push(...r.users.filter(u => !admins.has(u.uid)));
        pagina = r.pageToken;
    } while (pagina && usuarios.length < MAX_CUENTAS);
    if (usuarios.length === 0) return new Map();
    const docs = await db.getAll(...usuarios.map(u => db.collection('users').doc(u.uid)),
        { fieldMask: ['accesoTotal', 'licenciaCompleta', 'usuariosExtra'] });
    return new Map(usuarios.map((u, i) => {
        const plan = planDeDocumento(docs[i]);
        return [u.uid, {
            uid: u.uid, correo: u.email || '', plan: plan.id, usuariosExtra: plan.usuariosExtra || 0,
            creadaEn: Date.parse(u.metadata?.creationTime) || null,
            ultimoAcceso: Date.parse(u.metadata?.lastRefreshTime || u.metadata?.lastSignInTime) || null
        }];
    }));
}

async function listarClientes(ctx, _s, { admins }) {
    const [cuentas, fichas] = await Promise.all([leerCuentas(ctx, admins), ctx.db.collection('clientesSaiTeck').get()]);
    const clientes = fichas.docs.map(d => {
        const { creadoEn, creadoPor, actualizadoEn, ...x } = d.data();
        return { ...x, id: d.id, cuenta: (x.uid && cuentas.get(x.uid)) || null };
    });
    const conFicha = new Set(clientes.map(c => c.uid).filter(Boolean));
    return {
        ok: true, hoy: p.hoyMexico(), clientes,
        cuentasSinFicha: [...cuentas.values()].filter(c => !conFicha.has(c.uid))
    };
}

async function guardarCliente({ db, auth }, s, { uid: autor, admins }) {
    const { correoCuenta, ...ficha } = s.ficha;
    ficha.uid = null;
    if (correoCuenta) {
        try {
            ficha.uid = (await auth.getUserByEmail(correoCuenta)).uid;
        } catch (err) {
            if (err.code !== 'auth/user-not-found') throw err;
            return fallo(`No existe ninguna cuenta de SaiTeck con el correo ${correoCuenta}`, 'cuenta-inexistente');
        }
        if (admins.has(ficha.uid)) return fallo('Esa cuenta es de la administración de SaiTeck');
    }
    ficha.diaPago = ficha.proximoPago ? Number(ficha.proximoPago.slice(8)) : null;

    const col = db.collection('clientesSaiTeck');
    const ref = s.id ? col.doc(s.id) : col.doc();
    const solicitudRef = s.solicitudId ? db.collection('solicitudesLanding').doc(s.solicitudId) : null;
    return db.runTransaction(async tx => {
        const actual = await tx.get(ref);
        if (s.id && !actual.exists) return fallo('El cliente ya no existe', 'no-existe');
        const solicitud = solicitudRef ? await tx.get(solicitudRef) : null;
        if (ficha.uid) {
            const otras = await tx.get(col.where('uid', '==', ficha.uid));
            const otra = otras.docs.find(d => d.id !== ref.id);
            if (otra) return fallo(`Esa cuenta ya está ligada a ${otra.data().negocio || otra.data().contacto}`, 'cuenta-ligada');
        }
        // Un día 31 que hoy cae en 28 (febrero) no debe perderse por guardar la ficha sin tocar la fecha
        if (actual.exists && actual.data().proximoPago === ficha.proximoPago) ficha.diaPago = actual.data().diaPago ?? ficha.diaPago;
        if (actual.exists) tx.update(ref, { ...ficha, actualizadoEn: marca() });
        else tx.set(ref, { ...ficha, archivado: false, creadoEn: marca(), creadoPor: autor });
        if (solicitud?.exists) tx.update(solicitudRef, { estado: 'cliente', clienteId: ref.id });
        return { ok: true, id: ref.id };
    });
}

async function archivarCliente({ db }, s) {
    const ref = db.collection('clientesSaiTeck').doc(s.id);
    if (!(await ref.get()).exists) return fallo('El cliente ya no existe', 'no-existe');
    await ref.update({ archivado: s.archivado, actualizadoEn: marca() });
    return { ok: true };
}

async function cambiarPlan({ db, auth }, s) {
    try {
        await auth.getUser(s.uid);
    } catch (err) {
        if (err.code !== 'auth/user-not-found') throw err;
        return fallo('La cuenta ya no existe', 'no-existe');
    }
    await db.collection('users').doc(s.uid).set({
        accesoTotal: s.plan !== 'basico',
        licenciaCompleta: s.plan === 'completa',
        usuariosExtra: s.usuariosExtra,
        planCambiadoEn: marca()
    }, { merge: true });
    return { ok: true };
}

// ─── Pagos ─────────────────────────────────────────────────────────────────

async function registrarPago({ db }, s, { uid: autor }) {
    const ref = db.collection('clientesSaiTeck').doc(s.id);
    const pagoRef = ref.collection('pagos').doc(s.pagoId);
    return db.runTransaction(async tx => {
        const [cliente, pago] = await tx.getAll(ref, pagoRef);
        if (!cliente.exists) return fallo('El cliente ya no existe', 'no-existe');
        if (pago.exists) return { ok: true, repetido: true, proximoPago: cliente.data().proximoPago || null };
        const c = cliente.data();
        const anterior = c.proximoPago || null;
        const nuevo = s.avanzar ? p.siguientePago(c, s.fecha) : anterior;
        tx.set(pagoRef, {
            monto: s.monto, fecha: s.fecha, metodo: s.metodo, nota: s.nota, anulado: false,
            proximoAnterior: anterior, proximoNuevo: nuevo, creadoEn: marca(), creadoPor: autor
        });
        if (nuevo !== anterior) {
            tx.update(ref, { proximoPago: nuevo, diaPago: c.diaPago || Number(nuevo.slice(8)), actualizadoEn: marca() });
        }
        return { ok: true, proximoPago: nuevo };
    });
}

async function listarPagos({ db }, s) {
    const snap = await db.collection('clientesSaiTeck').doc(s.id).collection('pagos').orderBy('creadoEn', 'desc').limit(100).get();
    return {
        ok: true,
        pagos: snap.docs.map(d => {
            const x = d.data();
            return { id: d.id, monto: x.monto, fecha: x.fecha, metodo: x.metodo, nota: x.nota || '', anulado: x.anulado === true };
        })
    };
}

/** Anula un pago mal capturado. Regresa la fecha solo si nadie la movió después. */
async function anularPago({ db }, s, { uid: autor }) {
    const ref = db.collection('clientesSaiTeck').doc(s.id);
    const pagoRef = ref.collection('pagos').doc(s.pagoId);
    return db.runTransaction(async tx => {
        const [cliente, pago] = await tx.getAll(ref, pagoRef);
        if (!cliente.exists || !pago.exists) return fallo('El pago ya no existe', 'no-existe');
        const x = pago.data();
        const actual = cliente.data().proximoPago || null;
        if (x.anulado) return { ok: true, proximoPago: actual, fechaRegresada: false };
        const regresar = x.proximoNuevo !== x.proximoAnterior && actual === x.proximoNuevo;
        tx.update(pagoRef, { anulado: true, anuladoEn: marca(), anuladoPor: autor });
        if (regresar) tx.update(ref, { proximoPago: x.proximoAnterior, actualizadoEn: marca() });
        return { ok: true, proximoPago: regresar ? x.proximoAnterior : actual, fechaRegresada: regresar };
    });
}

// ─── Licencias permanentes ─────────────────────────────────────────────────

async function generarLicencias({ db }, s, { uid: autor }) {
    const lote = db.batch();
    const claves = [];
    for (let i = 0; i < s.cantidad; i++) {
        const clave = p.generarClaveLicencia();
        const norm = p.normalizarClaveLicencia(clave);
        // create() falla si la huella ya existiera: nunca se pisa una clave
        lote.create(db.collection('clavesLicencia').doc(p.huellaLicencia(norm)), {
            sufijo: paquetes.sufijoClave(norm), estado: 'disponible', nota: s.nota, creadaPor: autor, creadaEn: marca()
        });
        claves.push(clave);
    }
    await lote.commit();
    return { ok: true, claves };
}

async function listarLicencias({ db, auth }) {
    const snap = await db.collection('clavesLicencia').orderBy('creadaEn', 'desc').limit(500).get();
    const uids = [...new Set(snap.docs.map(d => d.data().canjeadaPor).filter(Boolean))];
    const correos = new Map();
    for (let i = 0; i < uids.length; i += 100) {
        const r = await auth.getUsers(uids.slice(i, i + 100).map(uid => ({ uid })));
        r.users.forEach(u => correos.set(u.uid, u.email || ''));
    }
    return {
        ok: true,
        licencias: snap.docs.map(d => {
            const x = d.data();
            return { id: d.id, sufijo: x.sufijo, estado: x.estado, nota: x.nota || '',
                     creadaEn: milis(x.creadaEn), canjeadaEn: milis(x.canjeadaEn),
                     cuenta: x.canjeadaPor ? (correos.get(x.canjeadaPor) || 'Cuenta eliminada') : '' };
        })
    };
}

async function anularLicencia({ db }, s) {
    const ref = db.collection('clavesLicencia').doc(s.id);
    return db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) return fallo('Clave no encontrada', 'no-existe');
        if (snap.data().estado !== 'disponible') return fallo('Solo se anulan claves sin usar');
        tx.update(ref, { estado: 'anulada', anuladaEn: marca() });
        return { ok: true };
    });
}

/** El cliente activa su licencia. Comparte con los paquetes el freno a quien prueba claves. */
async function canjearLicencia({ db }, s, { uid }) {
    const claveRef = db.collection('clavesLicencia').doc(p.huellaLicencia(s.clave));
    const intentosRef = db.collection('canjeIntentos').doc(uid);
    const cuentaRef = db.collection('users').doc(uid);
    return db.runTransaction(async tx => {
        const ahora = Date.now();
        const [clave, intentosSnap, cuenta] = await tx.getAll(claveRef, intentosRef, cuentaRef);
        const intentos = intentosSnap.exists ? intentosSnap.data() : null;
        const bloqueo = paquetes.bloqueoCanje(intentos, ahora);
        if (bloqueo.bloqueado) return fallo(`Demasiadas claves incorrectas. Intenta de nuevo en ${bloqueo.minutos} min.`, 'bloqueado');
        const incorrecta = (codigo, error) => {
            tx.set(intentosRef, paquetes.registrarFalloCanje(intentos, ahora));
            return fallo(error, codigo);
        };
        if (!clave.exists) return incorrecta('clave-inexistente', 'La clave no existe. Revisa que esté bien escrita.');
        const c = clave.data();
        if (c.estado === 'anulada') return incorrecta('clave-anulada', 'Esta clave fue cancelada. Contacta a SaiTeck.');
        const yaTiene = cuenta.exists && cuenta.data().licenciaCompleta === true;
        if (c.estado !== 'disponible') {
            if (c.canjeadaPor === uid && yaTiene) return { ok: true, repetido: true };
            return incorrecta('clave-usada', 'Esta clave ya se usó.');
        }
        // La clave no se gasta: puede servir para otra cuenta
        if (yaTiene) return fallo('Tu cuenta ya tiene la licencia permanente. Tu clave sigue sin usarse.', 'ya-tiene');
        tx.update(claveRef, { estado: 'canjeada', canjeadaPor: uid, canjeadaEn: marca() });
        tx.set(cuentaRef, { licenciaCompleta: true, licenciaDesde: marca() }, { merge: true });
        if (intentosSnap.exists) tx.delete(intentosRef);
        return { ok: true, repetido: false };
    });
}

// ─── Solicitudes de la página de ventas ────────────────────────────────────

async function recibirSolicitud({ db }, { id, datos }, ip) {
    const dia = p.hoyMexico();
    const conexion = p.huellaConexion(ip, dia);
    const ref = db.collection('solicitudesLanding').doc(id);
    const limiteRef = db.collection('solicitudesLimite').doc(dia);
    return db.runTransaction(async tx => {
        const [previa, limite] = await tx.getAll(ref, limiteRef);
        if (previa.exists) return { ok: true };              // reintento del mismo envío
        const registro = limite.exists ? limite.data() : {};
        if (!p.cabeSolicitud(registro, conexion)) {
            return fallo('Recibimos muchas solicitudes. Escríbenos por WhatsApp o correo.', 'limite');
        }
        tx.set(ref, { ...datos, estado: 'nueva', recibidaEn: marca() });
        tx.set(limiteRef, {
            total: (registro.total || 0) + 1,
            conexiones: { [conexion]: (registro.conexiones?.[conexion] || 0) + 1 }
        }, { merge: true });
        return { ok: true };
    });
}

async function listarSolicitudes({ db }) {
    const snap = await db.collection('solicitudesLanding').orderBy('recibidaEn', 'desc').limit(300).get();
    return { ok: true, solicitudes: snap.docs.map(d => ({ ...d.data(), id: d.id, recibidaEn: milis(d.data().recibidaEn) })) };
}

async function estadoSolicitud({ db }, s) {
    const ref = db.collection('solicitudesLanding').doc(s.id);
    if (!(await ref.get()).exists) return fallo('La solicitud ya no existe', 'no-existe');
    await ref.update({ estado: s.estado });
    return { ok: true };
}

async function eliminarSolicitud({ db }, s) {
    await db.collection('solicitudesLanding').doc(s.id).delete();
    return { ok: true };
}

/** Solo el número: se muestra junto al menú al entrar */
async function contarSolicitudesNuevas(db) {
    const r = await db.collection('solicitudesLanding').where('estado', '==', 'nueva').count().get();
    return r.data().count;
}

const MANEJADORES = {
    listarClientes, guardarCliente, archivarCliente, cambiarPlan,
    registrarPago, listarPagos, anularPago,
    generarLicencias, listarLicencias, anularLicencia, canjearLicencia,
    listarSolicitudes, estadoSolicitud, eliminarSolicitud
};

/** Ejecuta una solicitud ya validada (panelDatos.validarPanel) y ya autorizada */
function ejecutar(ctx, solicitud, quien) {
    return MANEJADORES[solicitud.accion](ctx, solicitud, quien);
}

module.exports = { ejecutar, recibirSolicitud, contarSolicitudesNuevas };
