// panel.js - Panel SaikiTeck (V 1.7): lo que hace cada acción en Firestore.
// Recibe { db, auth } del Admin SDK; index.js comprueba antes quién llama.

const { FieldValue } = require('firebase-admin/firestore');
const paquetes = require('./paquetes');
const p = require('./panelDatos');
const { planDeDocumento, incluyeCobroConTarjeta, accesoVencido } = require('./planes');

const MAX_CUENTAS = 5000;
const DIAS_AVISO = 5;            // igual que en public/js/modules/panelSaikiTeck.js
const NOMBRES_PLAN = { basico: 'Básico', pro: 'Pro', completa: 'Licencia permanente' };
const marca = FieldValue.serverTimestamp;
const milis = f => (f && typeof f.toMillis === 'function' ? f.toMillis() : null);
const pesos = n => `$${Number(n).toFixed(2)}`;
const nombreDe = c => c.negocio || c.contacto || 'Cliente';
/** Respuesta correcta que además deja una línea en el historial (ver ejecutar) */
const hecho = (bitacora, datos = {}) => ({ ok: true, ...datos, bitacora });
const describirPlan = (plan, extra, tarjeta) => NOMBRES_PLAN[plan] + (extra ? ` + ${extra} usuario(s) extra` : '')
    + (plan === 'basico' && tarjeta ? ' + cobro con tarjeta' : '');
/** Campos de users/{uid} para un acceso ya validado (panelDatos.leerAcceso) */
const camposDeAcceso = a => ({ accesoHasta: a.hasta, enPrueba: a.tipo === 'prueba' });
const describirAcceso = a => a.tipo === 'libre' ? 'sin vencimiento'
    : `${a.tipo === 'prueba' ? 'prueba gratis' : 'acceso'} hasta el ${a.hasta}`;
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
        { fieldMask: ['accesoTotal', 'licenciaCompleta', 'usuariosExtra', 'complementoTarjeta', 'accesoHasta', 'enPrueba'] });
    return new Map(usuarios.map((u, i) => {
        const plan = planDeDocumento(docs[i]);
        const raiz = docs[i].data() || {};
        return [u.uid, {
            uid: u.uid, correo: u.email || '', suspendida: u.disabled === true, plan: plan.id, usuariosExtra: plan.usuariosExtra || 0,
            cobroTarjeta: incluyeCobroConTarjeta(plan, raiz.complementoTarjeta),
            // sinVencimiento: se decidió que no venza; sin fecha y sin eso, nadie lo ha configurado
            accesoHasta: raiz.accesoHasta || null, sinVencimiento: raiz.accesoHasta === null,
            enPrueba: raiz.enPrueba === true, vencida: accesoVencido(raiz, Date.now()),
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
            return fallo(`No existe ninguna cuenta de SaikiTeck con el correo ${correoCuenta}`, 'cuenta-inexistente');
        }
        if (admins.has(ficha.uid)) return fallo('Esa cuenta es de la administración de SaikiTeck');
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
        // Si la cuenta vence, su acceso sigue a la fecha de pago que se acaba de cambiar
        const antes = actual.exists ? actual.data() : {};
        const cuentaRef = ficha.uid ? db.collection('users').doc(ficha.uid) : null;
        const raiz = cuentaRef ? (await tx.get(cuentaRef)).data() : null;
        const moverAcceso = raiz?.accesoHasta && raiz.licenciaCompleta !== true && ficha.proximoPago
            && ficha.proximoPago !== raiz.accesoHasta
            && (antes.uid !== ficha.uid || antes.proximoPago !== ficha.proximoPago);
        // Un día 31 que hoy cae en 28 (febrero) no debe perderse por guardar la ficha sin tocar la fecha
        if (actual.exists && actual.data().proximoPago === ficha.proximoPago) ficha.diaPago = actual.data().diaPago ?? ficha.diaPago;
        if (actual.exists) tx.update(ref, { ...ficha, actualizadoEn: marca() });
        else tx.set(ref, { ...ficha, archivado: false, creadoEn: marca(), creadoPor: autor });
        if (solicitud?.exists) tx.update(solicitudRef, { estado: 'cliente', clienteId: ref.id });
        if (!moverAcceso) return { ok: true, id: ref.id };
        tx.update(cuentaRef, { accesoHasta: ficha.proximoPago });
        return hecho(`Cambió el acceso de ${nombreDe(ficha)}: hasta el ${ficha.proximoPago}`, { id: ref.id });
    });
}

async function archivarCliente({ db }, s) {
    const ref = db.collection('clientesSaiTeck').doc(s.id);
    if (!(await ref.get()).exists) return fallo('El cliente ya no existe', 'no-existe');
    await ref.update({ archivado: s.archivado, actualizadoEn: marca() });
    return { ok: true };
}

/** La cuenta de acceso, o null si ya no existe */
async function buscarCuenta(auth, uid) {
    try {
        return await auth.getUser(uid);
    } catch (err) {
        if (err.code !== 'auth/user-not-found') throw err;
        return null;
    }
}

const camposDePlan = s => ({
    accesoTotal: s.plan !== 'basico', licenciaCompleta: s.plan === 'completa', usuariosExtra: s.usuariosExtra,
    complementoTarjeta: s.complementoTarjeta
});

async function cambiarPlan({ db, auth }, s) {
    const cuenta = await buscarCuenta(auth, s.uid);
    if (!cuenta) return fallo('La cuenta ya no existe', 'no-existe');
    const ref = db.collection('users').doc(s.uid);
    const raiz = await ref.get();
    const antes = planDeDocumento(raiz);
    // La licencia permanente no vence, y si después se le quita no revive una fecha vieja
    const acceso = s.plan === 'completa' ? camposDeAcceso({ tipo: 'libre', hasta: null }) : {};
    await ref.set({ ...camposDePlan(s), ...acceso, planCambiadoEn: marca() }, { merge: true });
    return hecho(`Cambió el plan de ${cuenta.email}: ${describirPlan(antes.id, antes.usuariosExtra, raiz.data()?.complementoTarjeta === true)} → ${describirPlan(s.plan, s.usuariosExtra, s.complementoTarjeta)}`);
}

/** Activa o quita el cobro con tarjeta de una cuenta en Básico, sin tocar lo demás de su plan */
async function cambiarComplemento({ db, auth }, s) {
    const cuenta = await buscarCuenta(auth, s.uid);
    if (!cuenta) return fallo('La cuenta ya no existe', 'no-existe');
    const ref = db.collection('users').doc(s.uid);
    const raiz = await ref.get();
    if (planDeDocumento(raiz).id !== 'basico') return fallo('Su plan ya incluye el cobro con tarjeta');
    if ((raiz.data()?.complementoTarjeta === true) === s.activo) return { ok: true };
    await ref.set({ complementoTarjeta: s.activo, planCambiadoEn: marca() }, { merge: true });
    return hecho(`${s.activo ? 'Activó' : 'Quitó'} el cobro con tarjeta de ${cuenta.email}`);
}

/** Una ficha con cobro periódico tiene como próximo pago el último día de acceso */
const fechaEnFicha = (ficha, acceso) => (acceso?.hasta && ficha.periodo !== 'ninguno'
    ? { proximoPago: acceso.hasta, diaPago: Number(acceso.hasta.slice(8)) } : {});

/** Da una prueba gratis, fija hasta cuándo tiene acceso o quita el vencimiento */
async function cambiarAcceso({ db, auth }, s, { admins }) {
    if (admins.has(s.uid)) return fallo('La cuenta de la administración no vence');
    const cuenta = await buscarCuenta(auth, s.uid);
    if (!cuenta) return fallo('La cuenta ya no existe', 'no-existe');
    const ref = db.collection('users').doc(s.uid);
    return db.runTransaction(async tx => {
        const raiz = await tx.get(ref);
        const fichas = await tx.get(db.collection('clientesSaiTeck').where('uid', '==', s.uid));
        if (planDeDocumento(raiz).id === 'completa') return fallo('La licencia permanente no vence');
        tx.set(ref, camposDeAcceso(s.acceso), { merge: true });
        fichas.forEach(f => tx.update(f.ref, { ...fechaEnFicha(f.data(), s.acceso), actualizadoEn: marca() }));
        return hecho(`Cambió el acceso de ${cuenta.email}: ${describirAcceso(s.acceso)}`, { accesoHasta: s.acceso.hasta });
    });
}

/**
 * Crea el acceso de un cliente que ya tiene ficha y lo deja ligado. La
 * contraseña temporal se devuelve una sola vez y no se guarda.
 */
async function crearCuenta({ db, auth }, s) {
    const ref = db.collection('clientesSaiTeck').doc(s.id);
    const ficha = await ref.get();
    if (!ficha.exists) return fallo('El cliente ya no existe', 'no-existe');
    if (ficha.data().uid && await buscarCuenta(auth, ficha.data().uid)) return fallo('Este cliente ya tiene una cuenta ligada', 'cuenta-ligada');
    const contrasena = p.generarContrasena();
    let cuenta;
    try {
        cuenta = await auth.createUser({ email: s.correo, password: contrasena });
    } catch (err) {
        if (err.code !== 'auth/email-already-exists') throw err;
        return fallo('Ya existe una cuenta con ese correo. Lígala desde «Editar».', 'cuenta-existente');
    }
    const lote = db.batch();
    lote.set(db.collection('users').doc(cuenta.uid), { ...camposDePlan(s), ...(s.acceso ? camposDeAcceso(s.acceso) : {}), claveTemporal: true, creadoEn: marca() }, { merge: true });
    lote.update(ref, { uid: cuenta.uid, ...fechaEnFicha(ficha.data(), s.acceso), actualizadoEn: marca() });
    await lote.commit();
    return hecho(`Creó la cuenta ${s.correo} para ${nombreDe(ficha.data())} (${describirPlan(s.plan, s.usuariosExtra, s.complementoTarjeta)}${s.acceso ? `, ${describirAcceso(s.acceso)}` : ''})`,
        { correo: s.correo, contrasena, pruebaHasta: s.acceso?.tipo === 'prueba' ? s.acceso.hasta : null });
}

/**
 * Suspender = deshabilitar el acceso en Firebase Auth; los datos no se tocan.
 * W-07: la marca `suspendida` corta además en las reglas a una sesión ya abierta,
 * cuyo token seguiría sirviendo hasta una hora.
 */
async function suspenderCuenta({ db, auth }, s, { admins }) {
    if (admins.has(s.uid)) return fallo('La cuenta de la administración no se puede suspender');
    const cuenta = await buscarCuenta(auth, s.uid);
    if (!cuenta) return fallo('La cuenta ya no existe', 'no-existe');
    const ref = db.collection('users').doc(s.uid);
    if (s.suspender || (await ref.get()).exists) await ref.set({ suspendida: s.suspender }, { merge: true });
    if ((cuenta.disabled === true) === s.suspender) return { ok: true };
    await auth.updateUser(s.uid, { disabled: s.suspender });
    return hecho(`${s.suspender ? 'Suspendió' : 'Reactivó'} la cuenta ${cuenta.email}`);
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
        // Lo que ya vence se extiende con el pago; lo demás, solo si se pidió activarlo
        const cuentaRef = c.uid ? db.collection('users').doc(c.uid) : null;
        const cuenta = cuentaRef ? await tx.get(cuentaRef) : null;
        const raiz = cuenta?.data() || {};
        const yaVence = Boolean(raiz.accesoHasta) && raiz.licenciaCompleta !== true;
        const activar = s.activarVencimiento && cuenta?.exists === true && raiz.licenciaCompleta !== true;
        const cubre = s.avanzar ? p.cubrirPago(c, s.fecha, { yaVence, activar, accesoHasta: raiz.accesoHasta || null }) : null;
        const nuevo = cubre ? cubre.proximoPago : anterior;
        const moverAcceso = nuevo !== anterior && (yaVence || activar);
        tx.set(pagoRef, {
            monto: s.monto, fecha: s.fecha, metodo: s.metodo, nota: s.nota, anulado: false,
            proximoAnterior: anterior, proximoNuevo: nuevo, periodo: c.periodo || 'ninguno', creadoEn: marca(), creadoPor: autor,
            // Para dejar todo como estaba si el pago se anula
            diaAnterior: c.diaPago ?? null,
            ...(moverAcceso ? { accesoAnterior: { accesoHasta: raiz.accesoHasta ?? null, enPrueba: raiz.enPrueba === true, configurado: 'accesoHasta' in raiz } } : {})
        });
        if (nuevo !== anterior) {
            tx.update(ref, { proximoPago: nuevo, diaPago: cubre.diaPago, actualizadoEn: marca() });
        }
        if (moverAcceso) tx.update(cuentaRef, { accesoHasta: nuevo, enPrueba: false });
        return hecho(`Registró un pago de ${pesos(s.monto)} de ${nombreDe(c)}${moverAcceso ? `: acceso hasta el ${nuevo}` : ''}`,
            { proximoPago: nuevo, accesoHasta: moverAcceso ? nuevo : null,
                // Sin cobro periódico no hay cuánto extender: el panel lo avisa
                sinExtender: yaVence && s.avanzar && !moverAcceso ? raiz.accesoHasta : null });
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

/** Anula un pago mal capturado y recalcula los que siguen. No toca una fecha que alguien movió a mano. */
async function anularPago({ db }, s, { uid: autor }) {
    const ref = db.collection('clientesSaiTeck').doc(s.id);
    const pagoRef = ref.collection('pagos').doc(s.pagoId);
    return db.runTransaction(async tx => {
        const [cliente, pago] = await tx.getAll(ref, pagoRef);
        if (!cliente.exists || !pago.exists) return fallo('El pago ya no existe', 'no-existe');
        const x = pago.data();
        const actual = cliente.data().proximoPago || null;
        if (x.anulado) return { ok: true, proximoPago: actual, fechaRegresada: false };
        const vivos = (await tx.get(ref.collection('pagos').where('anulado', '==', false)))
            .docs.filter(d => d.id !== s.pagoId).map(d => ({ ...d.data(), id: d.id }));
        const { ultimo, final, cambios } = p.rehacerPagos(x, vivos, cliente.data().periodo);
        // Si alguien movió la fecha a mano después de los pagos, esa fecha manda
        const regresar = x.proximoNuevo !== x.proximoAnterior && actual === ultimo;
        const uid = cliente.data().uid;
        const cuentaRef = regresar && final.acceso && uid ? db.collection('users').doc(uid) : null;
        // Tampoco se toca el acceso si alguien lo cambió después de este pago
        const regresarAcceso = cuentaRef !== null && (await tx.get(cuentaRef)).data()?.accesoHasta === ultimo;
        tx.update(pagoRef, { anulado: true, anuladoEn: marca(), anuladoPor: autor });
        if (regresar) {
            for (const { id, ...campos } of cambios) tx.update(ref.collection('pagos').doc(id), campos);
            tx.update(ref, { proximoPago: final.proximoPago, actualizadoEn: marca(),
                ...(x.diaAnterior !== undefined ? { diaPago: final.diaPago } : {}) });
        }
        if (regresarAcceso) {
            const { accesoHasta, enPrueba, configurado } = final.acceso;
            tx.update(cuentaRef, { accesoHasta: configurado ? accesoHasta : FieldValue.delete(), enPrueba });
        }
        return hecho(`Anuló un pago de ${pesos(x.monto)} de ${nombreDe(cliente.data())}`,
            { proximoPago: regresar ? final.proximoPago : actual, fechaRegresada: regresar });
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
    return hecho(`Generó ${s.cantidad} clave(s) de licencia${s.nota ? ` (${s.nota})` : ''}`, { claves });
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
        return hecho(`Anuló la clave de licencia LIC-…-${snap.data().sufijo}`);
    });
}

/**
 * D-18: deja constancia de la versión de los Términos que aceptó la cuenta y de
 * cuándo (cláusula 2.3) y, en el primer ingreso, de que ya cambió la contraseña
 * temporal (4.1). Una versión ya registrada conserva su fecha original.
 */
async function aceptarTerminos({ db }, s, { uid }) {
    const ref = db.collection('users').doc(uid);
    return db.runTransaction(async tx => {
        const cuenta = await tx.get(ref);
        const actual = cuenta.data()?.terminos?.version;
        const cambios = {
            ...(!actual || s.version > actual ? { terminos: { version: s.version, aceptadosEn: marca() } } : {}),
            ...(s.claveCambiada && cuenta.data()?.claveTemporal === true ? { claveTemporal: false } : {})
        };
        if (Object.keys(cambios).length) tx.set(ref, cambios, { merge: true });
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
        if (c.estado === 'anulada') return incorrecta('clave-anulada', 'Esta clave fue cancelada. Contacta a SaikiTeck.');
        const yaTiene = cuenta.exists && cuenta.data().licenciaCompleta === true;
        if (c.estado !== 'disponible') {
            if (c.canjeadaPor === uid && yaTiene) return { ok: true, repetido: true };
            return incorrecta('clave-usada', 'Esta clave ya se usó.');
        }
        // La clave no se gasta: puede servir para otra cuenta
        if (yaTiene) return fallo('Tu cuenta ya tiene la licencia permanente. Tu clave sigue sin usarse.', 'ya-tiene');
        tx.update(claveRef, { estado: 'canjeada', canjeadaPor: uid, canjeadaEn: marca() });
        tx.set(cuentaRef, { licenciaCompleta: true, licenciaDesde: marca(), accesoHasta: null, enPrueba: false }, { merge: true });
        if (intentosSnap.exists) tx.delete(intentosRef);
        return hecho(`Activó su licencia permanente con la clave LIC-…-${c.sufijo}`, { repetido: false });
    });
}

// ─── Solicitudes de la página de ventas ────────────────────────────────────

async function recibirSolicitud({ db }, { id, datos }, { visitante, red }) {
    const dia = p.hoyMexico();
    const conexion = p.huellaConexion(visitante, dia);
    const huellaRed = p.huellaConexion(red, dia);
    const ref = db.collection('solicitudesLanding').doc(id);
    const limiteRef = db.collection('solicitudesLimite').doc(dia);
    return db.runTransaction(async tx => {
        const [previa, limite] = await tx.getAll(ref, limiteRef);
        if (previa.exists) return { ok: true };              // reintento del mismo envío
        const registro = limite.exists ? limite.data() : {};
        if (!p.cabeSolicitud(registro, conexion, huellaRed)) {
            return fallo('Recibimos muchas solicitudes. Escríbenos por WhatsApp o correo.', 'limite');
        }
        tx.set(ref, { ...datos, estado: 'nueva', recibidaEn: marca() });
        tx.set(limiteRef, {
            total: (registro.total || 0) + 1,
            conexiones: { [conexion]: (registro.conexiones?.[conexion] || 0) + 1 },
            redes: { [huellaRed]: (registro.redes?.[huellaRed] || 0) + 1 }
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

// ─── Avisos e historial ────────────────────────────────────────────────────

/** Lo pendiente, solo en números: se muestra al entrar y junto al menú */
async function pendientes(db) {
    const hoy = p.hoyMexico();
    const [nuevas, porCobrar] = await Promise.all([
        db.collection('solicitudesLanding').where('estado', '==', 'nueva').count().get(),
        db.collection('clientesSaiTeck').where('proximoPago', '<=', p.sumarDias(hoy, DIAS_AVISO)).get()
    ]);
    const clientes = porCobrar.docs.map(d => d.data()).filter(c => !c.archivado);
    // Con licencia permanente la mensualidad ya no corre
    const conCuenta = clientes.filter(c => c.uid && c.periodo === 'mensual');
    const cuentas = conCuenta.length ? await db.getAll(...conCuenta.map(c => db.collection('users').doc(c.uid))) : [];
    const licencias = new Set(cuentas.filter(d => planDeDocumento(d).id === 'completa').map(d => d.id));
    const cobrar = clientes.filter(c => !(c.periodo === 'mensual' && licencias.has(c.uid)));
    const vencidos = cobrar.filter(c => c.proximoPago < hoy).length;
    return { solicitudesNuevas: nuevas.data().count, pagosVencidos: vencidos, pagosPorVencer: cobrar.length - vencidos };
}

/**
 * Línea del historial. La acción ya se hizo: si esto falla se deja en los logs
 * y no se le dice al usuario que su acción falló.
 */
async function anotar(db, usuario, texto) {
    try {
        const perfilId = usuario.perfilId || 'principal';
        const perfil = await db.collection('users').doc(usuario.uid).collection('perfiles').doc(perfilId).get();
        await db.collection('bitacoraSaiTeck').add({
            texto, uid: usuario.uid, correo: usuario.email || '', perfil: perfil.data()?.nombre || '', en: marca()
        });
    } catch (err) {
        console.error('[bitacoraSaiTeck] No se pudo anotar:', texto, err);
    }
}

async function listarBitacora({ db }) {
    const snap = await db.collection('bitacoraSaiTeck').orderBy('en', 'desc').limit(200).get();
    return { ok: true, movimientos: snap.docs.map(d => {
        const x = d.data();
        return { texto: x.texto, quien: [x.perfil, x.correo].filter(Boolean).join(' · '), en: milis(x.en) };
    }) };
}

const MANEJADORES = {
    aceptarTerminos, listarClientes, guardarCliente, archivarCliente, cambiarPlan, cambiarComplemento, crearCuenta, suspenderCuenta, cambiarAcceso,
    registrarPago, listarPagos, anularPago,
    generarLicencias, listarLicencias, anularLicencia, canjearLicencia,
    listarSolicitudes, estadoSolicitud, eliminarSolicitud, listarBitacora
};

/**
 * Ejecuta una solicitud ya validada (panelDatos.validarPanel) y ya autorizada.
 * @param {object} usuario  token verificado (uid, email, perfilId)
 * @param {Set<string>} admins  cuentas que administran SaikiTeck
 */
async function ejecutar(ctx, solicitud, usuario, admins) {
    const { bitacora, ...respuesta } = await MANEJADORES[solicitud.accion](ctx, solicitud, { uid: usuario.uid, admins });
    if (bitacora) await anotar(ctx.db, usuario, bitacora);
    return respuesta;
}

module.exports = { ejecutar, recibirSolicitud, pendientes, anotar };
