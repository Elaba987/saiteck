// configuracion.js - Modulo para gestion de configuracion y colores
import { COLORES_DEFAULT, aplicarTema, normalizarTema } from './tema.js';
import { dialogos } from './dialogos.js';
import { mensajeDeError, codigoCompleto, conCodigo } from './errores.js';
import { VERSION, FECHA_VERSION } from './version.js';
import { leerNumero, errorNegocio } from './util.js';
import { StorageManager, STORAGE_KEYS } from './storage.js';

// C-12: sin red, una escritura de Firestore no resuelve su promesa hasta
// reconectar. Se corta la espera para no dejar el botón en «Guardando...».
const TIEMPO_GUARDADO_MS = 8000;
function conLimite(promesa, ms = TIEMPO_GUARDADO_MS, mensaje = 'Sin respuesta del servidor') {
    let temporizador;
    const limite = new Promise((_, rechazar) => {
        temporizador = setTimeout(() => rechazar(new Error(mensaje)), ms);
    });
    return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

/** Productos por transacción al poner las existencias en ceros (Firestore admite 500 escrituras) */
const TANDA_CEROS = 400;

// Cada color configurable y el id de su selector (el texto hex usa id + "Text")
const SELECTORES_COLOR = Object.freeze({
    primario:      'colorPrimario',
    secundario:    'colorSecundario',
    sidebar:       'colorSidebar',
    exito:         'colorExito',
    peligro:       'colorPeligro',
    advertencia:   'colorAdvertencia',
    paneles:       'colorPaneles',
    panelesOscuro: 'colorPanelesOscuro'
});

export class ConfiguracionManager {
    constructor() {
        this.coloresDefault = { ...COLORES_DEFAULT };

        // Apariencia aplicada en este momento (colores + modo oscuro)
        this.temaActual = normalizarTema();

        // Meta de ventas diaria en memoria (se carga desde Firestore)
        this.metaVentasDiaria = 0;

        // Vender aunque el sistema marque 0 existencias (K-02). Activo por
        // defecto: el cajero no debe detener la fila por un dato desactualizado.
        this.ventaSinExistencias = true;

        // Vender a fiado (N-01). Apagado hasta que el administrador lo active.
        this.fiadoActivo = false;

        // Exigir caja abierta para cobrar. Apagado por defecto: el dueño lo
        // activa si quiere que ninguna venta quede fuera de un corte de caja.
        this.exigirCaja = false;

        // Llevar inventario. Activo por defecto; apagado, la tienda vende con su lista
        // de productos y las existencias quedan congeladas como estaban.
        this.llevarInventario = true;
        // Un «poner en ceros» que se interrumpió: ya no se pueden traer las cantidades anteriores
        this.cerosPendiente = false;

        // Referencia al manager de auditoría (se inyecta desde app.js)
        this._auditoria = null;

        // Hacer instancia global
        window.configuracionManager = this;
    }

    // === GESTIÓN DE COLORES EN FIRESTORE ===
    async cargarColoresDesdeFirestore() {
        if (!window.currentUser) {
            this.aplicarColores(this.coloresDefault);
            return;
        }

        try {
            const doc = await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('colores')
                .get();

            if (doc.exists) {
                // Completa con predeterminados si el documento está incompleto
                const colores = normalizarTema(doc.data());
                this.aplicarColores(colores);
                this.actualizarInputsColores(colores);
            } else {
                this.aplicarColores(this.coloresDefault);
                this.actualizarInputsColores(this.coloresDefault);
            }
        } catch (error) {
            console.error('Error al cargar colores:', error);
            this.aplicarColores(this.coloresDefault);
        }
    }

    aplicarColores(colores) {
        // El fondo, el vidrio y los botones se resuelven en CSS a partir de
        // estas variables; ya no se escriben estilos directos sobre el body.
        this.temaActual = aplicarTema(colores);
        this.actualizarInterruptorModo();
    }

    actualizarInterruptorModo() {
        const interruptor = document.getElementById('toggleModoOscuro');
        if (interruptor) interruptor.checked = this.temaActual.modoOscuro;
    }

    // === MODO OSCURO ===
    // Se aplica y se guarda al instante, sin tocar los colores: `merge` conserva
    // el resto del documento y no guarda selectores que no se hayan aplicado.
    async cambiarModoOscuro(activo) {
        if (!window.currentUser) {
            dialogos.error('No hay usuario autenticado');
            return false;
        }

        const anterior = this.temaActual;
        this.aplicarColores({ ...anterior, modoOscuro: activo });

        try {
            await conLimite(window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('colores')
                .set({
                    modoOscuro: activo,
                    updatedAt:  firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true }));

            this._auditoria?.registrar('CONFIG_MODO_OSCURO', {
                accion: activo ? 'Modo oscuro activado' : 'Modo oscuro desactivado'
            });
            return true;
        } catch (error) {
            this.aplicarColores(anterior);
            dialogos.error(mensajeDeError('CFG-003', 'No se pudo guardar el modo oscuro. Revisa tu conexión', error));
            return false;
        }
    }

    /**
     * Permiso «Personalizar Colores», verificado también por firestore.rules (P-10).
     * Avisa y devuelve false si el perfil no puede.
     */
    async _puedeCambiarApariencia() {
        const auth = await window.appInstance?.usuariosManager?.asegurarAutorizacion?.('cambiarColores', 'cambiar la apariencia');
        if (!auth || auth.ok) return true;
        if (!auth.cancelado) dialogos.advertencia(auth.message);
        return false;
    }

    actualizarInputsColores(colores) {
        setTimeout(() => {
            for (const [nombre, id] of Object.entries(SELECTORES_COLOR)) {
                const input = document.getElementById(id);
                if (input) input.value = colores[nombre];
            }

            this.actualizarTextosColores();
        }, 100);
    }

    async guardarColoresEnFirestore(colores) {
        if (!window.currentUser) {
            dialogos.error('No hay usuario autenticado');
            return false;
        }

        try {
            await conLimite(window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('colores')
                .set({
                    ...colores,
                    // set() reemplaza el documento: hay que conservar el modo
                    modoOscuro: this.temaActual.modoOscuro,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                }));

            this.aplicarColores({ ...colores, modoOscuro: this.temaActual.modoOscuro });

            // ── Auditoría ──
            this._auditoria?.registrar('CONFIG_COLORES', {
                primario:   colores.primario,
                secundario: colores.secundario,
                sidebar:    colores.sidebar,
                paneles:    this.temaActual.modoOscuro ? colores.panelesOscuro : colores.paneles
            });

            return true;
        } catch (error) {
            dialogos.error(mensajeDeError('CFG-003', 'No se pudieron guardar los colores. Revisa tu conexión', error));
            return false;
        }
    }

    async restablecerColores() {
        const success = await this.guardarColoresEnFirestore(this.coloresDefault);
        if (success) {
            this.actualizarInputsColores(this.coloresDefault);

            // ── Auditoría ──
            this._auditoria?.registrar('CONFIG_COLORES_RESET', {
                accion: 'Colores restablecidos a valores predeterminados'
            });

            return true;
        }
        return false;
    }

    actualizarTextosColores() {
        for (const id of Object.values(SELECTORES_COLOR)) {
            const textElement  = document.getElementById(`${id}Text`);
            const inputElement = document.getElementById(id);
            if (textElement && inputElement) {
                textElement.textContent = inputElement.value;
            }
        }
    }

    // =============================================
    // META DE VENTAS DIARIA
    // =============================================

    async cargarMetaVentasDiaria() {
        if (!window.currentUser) return 0;
        try {
            const doc = await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('metas')
                .get();

            this.metaVentasDiaria = doc.exists ? (doc.data().metaDiaria || 0) : 0;
        } catch (error) {
            console.error('Error al cargar meta de ventas:', error);
            this.metaVentasDiaria = 0;
        }
        return this.metaVentasDiaria;
    }

    async guardarMetaVentasDiaria(meta) {
        if (!window.currentUser) return false;
        this._motivoUltimoError = null;
        const valor = parseFloat(meta) || 0;
        if (valor < 0 || valor > 99999999) return false;
        // P-07: la meta es del dueño (firestore.rules también exige un administrador con NIP vigente)
        const auth = await window.appInstance?.usuariosManager?.asegurarAdministrador?.('cambiar la meta de ventas');
        if (auth && !auth.ok) { this._motivoUltimoError = auth.message; return false; }

        try {
            await conLimite(window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('metas')
                .set({
                    metaDiaria: valor,
                    updatedAt:  firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true }));

            this.metaVentasDiaria = valor;

            // ── Auditoría ──
            this._auditoria?.registrar('CONFIG_META_VENTAS', {
                meta:    `$${valor.toFixed(2)}`,
                accion:  valor > 0 ? 'Meta actualizada' : 'Meta desactivada'
            });

            return true;
        } catch (error) {
            this._codigoUltimoError = codigoCompleto('CFG-002', error);
            console.error(`[${this._codigoUltimoError}] No se pudo guardar la meta de ventas`, error);
            return false;
        }
    }

    obtenerMetaVentasDiaria() {
        return this.metaVentasDiaria;
    }

    // =============================================
    // AJUSTES DE VENTA (solo los cambia un administrador)
    //   · Vender sin existencias (K-02): activo por defecto.
    //   · Llevar inventario: activo por defecto.
    //   · Fiado a clientes (N-01): apagado por defecto; el dueño lo activa si lo usa.
    // =============================================

    /** ¿Se permite cobrar un producto sin existencias registradas? */
    permitirVentaSinExistencias() {
        return this.ventaSinExistencias;
    }

    /** ¿La tienda lleva inventario? */
    llevaInventario() {
        return this.llevarInventario;
    }

    /** ¿Está activada la venta a fiado? */
    permitirFiado() {
        return this.fiadoActivo;
    }

    /** ¿Se exige que el perfil tenga su caja abierta para cobrar? */
    exigirCajaAbierta() {
        return this.exigirCaja;
    }

    _claveAjustes() { return `saiteck.ajustesVenta.${window.currentUser?.uid}`; }

    _esAdministrador() {
        const usuarios = window.appInstance?.usuariosManager;
        return usuarios ? usuarios.esAdministrador() === true : true;   // sin gestor de perfiles (pruebas)
    }

    _guardarAjustesLocal() {
        try {
            localStorage.setItem(this._claveAjustes(), JSON.stringify({
                permitirSinExistencias: this.ventaSinExistencias, fiadoActivo: this.fiadoActivo,
                exigirCajaAbierta: this.exigirCaja, llevarInventario: this.llevarInventario,
                cerosPendiente: this.cerosPendiente
            }));
        } catch (_) { /* no crítico */ }
    }

    _aplicarAjustes(datos) {
        this.ventaSinExistencias = datos.permitirSinExistencias !== false;
        this.fiadoActivo         = datos.fiadoActivo === true;
        this.exigirCaja          = datos.exigirCajaAbierta === true;
        this.llevarInventario    = datos.llevarInventario !== false;
        this.cerosPendiente      = datos.cerosPendiente === true;
    }

    /**
     * Sigue los ajustes de venta mientras la app está abierta: si el administrador
     * los cambia en otro equipo, aquí se aplican sin recargar.
     */
    iniciarEscuchaAjustes() {
        this.detenerEscuchaAjustes();
        this._detenerAjustes = StorageManager.escucharDocumento('configuracion', 'ventas', datos => {
            // null: nunca se guardó un ajuste, o sin red no hay copia. El documento no se puede borrar.
            if (!datos) return;
            const { llevarInventario, fiadoActivo } = this;
            this._aplicarAjustes(datos);
            this._guardarAjustesLocal();
            this.actualizarInputsAjustesVenta();
            if (llevarInventario !== this.llevarInventario) window.appInstance?.alCambiarInventario?.();
            if (fiadoActivo !== this.fiadoActivo) window.appInstance?.alCambiarAjusteFiado?.();
        });
    }

    detenerEscuchaAjustes() {
        this._detenerAjustes?.();
        this._detenerAjustes = null;
    }

    async cargarAjustesVenta() {
        if (!window.currentUser) return this.ventaSinExistencias;
        try {
            const doc = await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('ventas')
                .get();
            // Sin documento = nunca se cambió: se vende sin existencias y el fiado está apagado
            this._aplicarAjustes(doc.exists ? doc.data() : {});
            this._guardarAjustesLocal();
        } catch (error) {
            console.error('Error al cargar ajustes de venta:', error);
            // Sin lectura (p. ej. sin conexión): último valor conocido en este dispositivo
            try {
                const guardado = JSON.parse(localStorage.getItem(this._claveAjustes()) || 'null');
                // Formato anterior: solo un booleano de «sin existencias»
                this._aplicarAjustes((guardado && typeof guardado === 'object') ? guardado : { permitirSinExistencias: guardado });
            } catch (_) { this._aplicarAjustes({}); }
        }
        this.actualizarInputsAjustesVenta();
        return this.ventaSinExistencias;
    }

    /**
     * Guarda un ajuste de venta y su registro de auditoría en la misma
     * escritura. firestore.rules exige un administrador con NIP vigente (B-02):
     * si su sesión caducó, se le pide el NIP.
     */
    async _guardarAjusteVenta(campo, valor, tipoAuditoria, accion) {
        this._motivoUltimoError = null;
        if (!window.currentUser) return false;
        if (!this._esAdministrador()) return false;
        const auth = await window.appInstance?.usuariosManager?.asegurarAdministrador?.('cambiar los ajustes de venta');
        if (auth && !auth.ok) { this._motivoUltimoError = auth.message; return false; }
        try {
            const lote = window.db.batch();
            lote.set(window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('ventas'),
            { [campo]: valor, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
            this._auditoria?.registrarEn(lote, tipoAuditoria, { accion });
            await conLimite(lote.commit());
            return true;
        } catch (error) {
            this._codigoUltimoError = codigoCompleto('CFG-001', error);
            console.error(`[${this._codigoUltimoError}] No se pudo guardar el ajuste ${campo}`, error);
            return false;
        }
    }

    async guardarPermitirVentaSinExistencias(permitir) {
        const valor = permitir === true;
        if (!await this._guardarAjusteVenta('permitirSinExistencias', valor, 'CONFIG_VENTA_SIN_EXISTENCIAS',
            valor ? 'Se permite vender sin existencias' : 'Se bloquea vender sin existencias')) return false;
        this.ventaSinExistencias = valor;
        this._guardarAjustesLocal();
        return true;
    }

    async guardarFiadoActivo(activo) {
        const valor = activo === true;
        if (!await this._guardarAjusteVenta('fiadoActivo', valor, 'CONFIG_FIADO',
            valor ? 'Se activó la venta a fiado' : 'Se desactivó la venta a fiado')) return false;
        this.fiadoActivo = valor;
        this._guardarAjustesLocal();
        window.appInstance?.alCambiarAjusteFiado?.();
        return true;
    }

    async guardarExigirCajaAbierta(exigir) {
        const valor = exigir === true;
        if (!await this._guardarAjusteVenta('exigirCajaAbierta', valor, 'CONFIG_EXIGIR_CAJA',
            valor ? 'Se exige caja abierta para cobrar' : 'Se permite cobrar sin caja abierta')) return false;
        this.exigirCaja = valor;
        this._guardarAjustesLocal();
        return true;
    }

    /** Apaga el inventario: las existencias quedan congeladas, no se borra nada */
    apagarInventario() {
        return this._cambiarInventario('apagar el inventario', {}, () => StorageManager.runTransaction(async tx => {
            const ref = await this._leerAjusteInventario(tx, true);
            tx.set(ref, { llevarInventario: false, updatedAt: StorageManager.marcaServidor() }, { merge: true });
            this._auditoria?.registrarEn(tx, 'CONFIG_INVENTARIO', { accion: 'Se apagó el inventario. Las existencias quedaron congeladas' });
        }), false);
    }

    /** Vuelve a llevar inventario con las cantidades que tenía al apagarlo */
    encenderConAnteriores() {
        return this._cambiarInventario('encender el inventario', {}, () => StorageManager.runTransaction(async tx => {
            const ref = await this._leerAjusteInventario(tx, false, datos => {
                if (datos.cerosPendiente === true) {
                    throw errorNegocio('Se empezó a poner todo en ceros y no terminó: ya no se pueden traer las cantidades anteriores. Elige «Poner todo en ceros».');
                }
            });
            tx.set(ref, { llevarInventario: true, updatedAt: StorageManager.marcaServidor() }, { merge: true });
            this._auditoria?.registrarEn(tx, 'CONFIG_INVENTARIO', { accion: 'Se encendió el inventario con las cantidades anteriores' });
        }), true);
    }

    /**
     * Vuelve a llevar inventario con todas las existencias en 0. Siempre pide el NIP.
     * Va por tandas; el inventario se enciende junto con la última. Si se corta antes,
     * sigue apagado y `cerosPendiente` obliga a terminar (repetirlo es seguro).
     */
    encenderEnCeros() {
        return this._cambiarInventario('poner todas las existencias en ceros', { siempreNIP: true }, async () => {
            const lista = await StorageManager.getUserCollection(STORAGE_KEYS.PRODUCTOS).get({ source: 'server' });
            const refs = lista.docs.filter(d => d.data().stock !== 0).map(d => d.ref);
            let hechos = 0;
            do {
                const tanda = refs.slice(hechos, hechos + TANDA_CEROS);
                const ultima = hechos + tanda.length >= refs.length;
                await StorageManager.runTransaction(async tx => {
                    const ref = await this._leerAjusteInventario(tx, false);
                    tanda.forEach(r => tx.update(r, { stock: 0, updatedAt: StorageManager.marcaServidor() }));
                    tx.set(ref, { ...(ultima && { llevarInventario: true }), cerosPendiente: !ultima, updatedAt: StorageManager.marcaServidor() }, { merge: true });
                    if (ultima) {
                        this._auditoria?.registrarEn(tx, 'CONFIG_INVENTARIO', { accion: 'Se encendió el inventario con todas las existencias en ceros' });
                    }
                });
                hechos += tanda.length;
            } while (hechos < refs.length);
        }, true);
    }

    /** Lee el ajuste en la transacción y comprueba que nadie lo haya cambiado ya */
    async _leerAjusteInventario(tx, encendido, revisar = null) {
        const ref = StorageManager.getDocRef('configuracion', 'ventas');
        const datos = (await tx.get(ref)).data() || {};
        if ((datos.llevarInventario !== false) !== encendido) {
            throw errorNegocio(`El inventario ya estaba ${encendido ? 'apagado' : 'encendido'}.`);
        }
        revisar?.(datos);
        return ref;
    }

    /** Autoriza (administrador), guarda y actualiza la pantalla. Requiere internet. */
    async _cambiarInventario(accion, opciones, guardar, encendido) {
        this._motivoUltimoError = this._codigoUltimoError = null;
        if (!window.currentUser || this._cambiandoInventario) return false;
        this._cambiandoInventario = true;
        try {
            if (!this._esAdministrador()) throw errorNegocio(`Solo un administrador puede ${accion}.`);
            const auth = await window.appInstance?.usuariosManager?.asegurarAdministrador?.(accion, opciones);
            if (auth && !auth.ok) throw errorNegocio(auth.message);
            await guardar();
        } catch (error) {
            if (error.esNegocio) this._motivoUltimoError = error.message;
            else {
                this._codigoUltimoError = codigoCompleto('CFG-004', error);
                console.error(`[${this._codigoUltimoError}] No se pudo ${accion}`, error);
            }
            return false;
        } finally {
            this._cambiandoInventario = false;
        }
        this.llevarInventario = encendido;
        this.cerosPendiente = false;
        this._guardarAjustesLocal();
        this.actualizarInputsAjustesVenta();
        window.appInstance?.alCambiarInventario?.();
        return true;
    }

    /** Casilla «Llevar inventario»: avisa, pregunta y guarda */
    async _alTocarInventario(encender) {
        let respuesta;
        if (!encender) {
            respuesta = await dialogos.mostrar({
                tipo: 'advertencia',
                titulo: '¿Dejar de llevar inventario?',
                mensaje: 'Vas a vender solo con tu lista de productos y precios. Tus cantidades de hoy se guardan congeladas y no cambian con las ventas.',
                detalles: [
                    { etiqueta: 'No estarán disponibles', texto: true, valor: 'Existencias de cada producto · Por pedir y pedidos con cantidades sugeridas · Stock mínimo · Por conciliar · Tope para no vender de más · Valor del inventario · Productos sin movimiento · Promediar costos al recibir' },
                    { etiqueta: 'Funcionarán distinto', texto: true, valor: 'Mermas, Llegó mercancía, pedidos recibidos y devoluciones se registran, pero no mueven existencias. Auditoría no guarda cantidades de stock.' },
                    { etiqueta: 'Siguen igual', texto: true, valor: 'Ventas, caja, gastos, fiado, tickets y los demás reportes. La ganancia necesita el costo de cada producto.' }
                ],
                nota: 'El sistema no podrá decirte si falta mercancía por robo o descuido. Antes de seguir, revisa que tus otros equipos tengan internet y no tengan ventas por sincronizar.',
                botones: [
                    { id: 'no', texto: 'Seguir llevando inventario', variante: 'secondary', cancelar: true, predeterminado: true },
                    { id: 'apagar', texto: 'Dejar de llevarlo', variante: 'primary' }
                ]
            });
        } else {
            respuesta = await dialogos.mostrar({
                tipo: 'pregunta',
                titulo: '¿Con qué cantidades empiezas?',
                mensaje: this.cerosPendiente
                    ? 'Se empezó a poner todo en ceros y no terminó. Falta completarlo para volver a llevar inventario.'
                    : 'Lo que vendiste, recibiste o diste de baja mientras estuvo apagado no se descontó ni se sumó.',
                detalles: [
                    ...(this.cerosPendiente ? [] : [{ etiqueta: 'Cantidades anteriores', texto: true, valor: 'Cada producto vuelve con lo que tenía al apagarlo. Corrige lo que haya cambiado.' }]),
                    { etiqueta: 'Todo en ceros', texto: true, valor: 'Todas las existencias quedan en 0 para contar de nuevo. Te pedirá tu NIP.' }
                ],
                nota: 'Antes de seguir, revisa que tus otros equipos tengan internet y no tengan ventas por sincronizar.',
                botones: [
                    { id: 'no', texto: 'Cancelar', variante: 'secondary', cancelar: true, predeterminado: true },
                    ...(this.cerosPendiente ? [] : [{ id: 'anteriores', texto: 'Traer las anteriores', variante: 'primary' }]),
                    { id: 'ceros', texto: 'Poner todo en ceros', variante: 'danger' }
                ]
            });
            if (respuesta.id === 'ceros') respuesta = await this._confirmarCeros();
        }
        if (respuesta.id === 'no') return;
        const [guardar, mensaje] = {
            apagar:     [() => this.apagarInventario(), 'Listo: ya vendes sin llevar inventario. Tus cantidades quedaron guardadas.'],
            anteriores: [() => this.encenderConAnteriores(), 'Inventario encendido con las cantidades anteriores. Revísalas contra lo que tienes en la tienda.'],
            ceros:      [() => this.encenderEnCeros(), 'Inventario encendido con todo en ceros. Cuenta tus productos y escribe sus existencias.']
        }[respuesta.id];
        if (await guardar()) dialogos.exito(mensaje);
        else if (this._motivoUltimoError) dialogos.advertencia(this._motivoUltimoError);
        else dialogos.error(conCodigo('No se pudo cambiar el inventario. Revisa tu conexión e intenta de nuevo', this._codigoUltimoError || 'CFG-004-E'));
    }

    async _confirmarCeros() {
        for (;;) {
            const r = await dialogos.mostrar({
                tipo: 'peligro',
                titulo: 'Poner todo en ceros',
                mensaje: 'Las cantidades anteriores de todos tus productos se borran y no se pueden recuperar. Productos, precios, costos y ventas no cambian.',
                nota: 'Puedes descargar antes una copia de las cantidades anteriores.',
                botones: [
                    { id: 'no', texto: 'Cancelar', variante: 'secondary', cancelar: true, predeterminado: true },
                    { id: 'copia', texto: 'Descargar copia', variante: 'primary' },
                    { id: 'ceros', texto: 'Poner en ceros', variante: 'danger' }
                ]
            });
            if (r.id !== 'copia') return r;
            window.appInstance?.productosManager?.descargarInventarioCSV(true);
        }
    }

    /** Pinta las casillas; solo el administrador puede cambiarlas */
    actualizarInputsAjustesVenta() {
        const esAdmin = this._esAdministrador();
        const poner = (id, marcada) => {
            const casilla = document.getElementById(id);
            if (!casilla) return;
            casilla.checked  = marcada;
            casilla.disabled = !esAdmin;
        };
        poner('chkPermitirSinExistencias', this.ventaSinExistencias);
        poner('chkLlevarInventario', this.llevarInventario);
        poner('chkActivarFiado', this.fiadoActivo);
        poner('chkExigirCajaAbierta', this.exigirCaja);
    }

    // =============================================
    // INICIALIZACIÓN DE LA UI DE CONFIGURACIÓN
    // =============================================

    /**
     * @param {AuditoriaManager} [auditoriaManager] - Opcional, se inyecta desde app.js
     */
    inicializar(auditoriaManager = null) {
        if (auditoriaManager) this._auditoria = auditoriaManager;

        // Event listeners para cambio de colores en tiempo real
        Object.values(SELECTORES_COLOR).forEach(inputId => {
            const input = document.getElementById(inputId);
            if (input) {
                input.addEventListener('input', () => {
                    this.actualizarTextosColores();
                });
            }
        });

        // Interruptor de modo oscuro (mismo permiso que los colores)
        const toggleModo = document.getElementById('toggleModoOscuro');
        if (toggleModo) {
            this.actualizarInterruptorModo();
            toggleModo.addEventListener('change', async () => {
                if (!await this._puedeCambiarApariencia()) { this.actualizarInterruptorModo(); return; }

                toggleModo.disabled = true;
                await this.cambiarModoOscuro(toggleModo.checked);
                toggleModo.disabled = false;
            });
        }

        // Botón aplicar colores
        const btnAplicar = document.getElementById('btnAplicarColores');
        if (btnAplicar) {
            btnAplicar.addEventListener('click', async () => {
                if (!await this._puedeCambiarApariencia()) return;

                const colores = Object.fromEntries(
                    Object.entries(SELECTORES_COLOR)
                        .map(([nombre, id]) => [nombre, document.getElementById(id).value])
                );

                btnAplicar.disabled     = true;
                btnAplicar.textContent  = 'Guardando...';

                const success = await this.guardarColoresEnFirestore(colores);

                btnAplicar.disabled    = false;
                btnAplicar.textContent = 'Aplicar Colores';

                if (success) {
                    dialogos.exito('Colores aplicados y guardados correctamente.\nSe sincronizarán en todos tus dispositivos.');
                }
            });
        }

        // Botón restablecer colores
        const btnReset = document.getElementById('btnResetColores');
        if (btnReset) {
            btnReset.addEventListener('click', async () => {
                if (!await this._puedeCambiarApariencia()) return;
                if (await dialogos.confirmar('¿Restablecer los colores predeterminados?', {
                    titulo: 'Restablecer colores', textoAceptar: 'Restablecer'
                })) {
                    btnReset.disabled    = true;
                    btnReset.textContent = 'Restableciendo...';

                    const success = await this.restablecerColores();

                    btnReset.disabled    = false;
                    btnReset.textContent = 'Restablecer Predeterminados';

                    if (success) dialogos.exito('Colores restablecidos correctamente');
                }
            });
        }

        // Botón cerrar sesión en configuración
        const btnConfigLogout = document.getElementById('btnConfigLogout');
        if (btnConfigLogout) {
            btnConfigLogout.addEventListener('click', () => window.pedirCierreDeSesion());
        }

        // ── Meta de ventas diaria ──
        const btnGuardarMeta = document.getElementById('btnGuardarMetaVentas');
        if (btnGuardarMeta) {
            btnGuardarMeta.addEventListener('click', async () => {
                const inputMeta = document.getElementById('inputMetaVentas');
                const valor     = leerNumero(inputMeta?.value);
                if (!(valor >= 0)) {
                    dialogos.advertencia('Escribe la meta diaria con un número de 0 o más (0 = sin meta).');
                    inputMeta?.focus();
                    return;
                }

                btnGuardarMeta.disabled    = true;
                btnGuardarMeta.textContent = 'Guardando...';

                const ok = await this.guardarMetaVentasDiaria(valor);

                btnGuardarMeta.disabled    = false;
                btnGuardarMeta.textContent = 'Guardar Meta';

                if (ok) {
                    dialogos.exito(`Meta diaria de $${valor.toFixed(2)} guardada correctamente.`);
                    if (window.appInstance) window.appInstance.actualizarDashboard();
                } else if (this._motivoUltimoError) {
                    dialogos.advertencia(this._motivoUltimoError);
                } else {
                    dialogos.error(conCodigo('No se pudo guardar la meta. Revisa tu conexión e intenta de nuevo', this._codigoUltimoError || 'CFG-002-E'));
                }
            });
        }

        // ── Ajustes de venta: solo el administrador los cambia ──
        const enlazarAjuste = (id, guardar, valorActual, mensajeSi, mensajeNo) => {
            const casilla = document.getElementById(id);
            if (!casilla) return;
            casilla.addEventListener('change', async () => {
                const deseado = casilla.checked;
                this._codigoUltimoError = null;
                const ok = await guardar(deseado);
                if (!ok) {
                    casilla.checked = valorActual();      // se deshace en pantalla
                    if (this._motivoUltimoError) { dialogos.advertencia(this._motivoUltimoError); return; }
                    const texto = 'No se pudo guardar el ajuste. Solo un administrador con conexión puede cambiarlo.';
                    dialogos.error(this._codigoUltimoError ? conCodigo(texto, this._codigoUltimoError) : texto);
                    return;
                }
                dialogos.exito(deseado ? mensajeSi : mensajeNo);
            });
        };
        const chkInventario = document.getElementById('chkLlevarInventario');
        chkInventario?.addEventListener('change', async () => {
            const encender = chkInventario.checked;
            chkInventario.checked = this.llevarInventario;   // no cambia hasta que se confirme y se guarde
            chkInventario.disabled = true;
            try { await this._alTocarInventario(encender); } finally { this.actualizarInputsAjustesVenta(); }
        });
        enlazarAjuste('chkPermitirSinExistencias',
            v => this.guardarPermitirVentaSinExistencias(v), () => this.ventaSinExistencias,
            'Ahora se puede vender un producto aunque el sistema marque 0 existencias. Quedará "por conciliar" en el tablero.',
            'Ahora no se podrá vender más de lo que marca el inventario.');
        enlazarAjuste('chkActivarFiado',
            v => this.guardarFiadoActivo(v), () => this.fiadoActivo,
            'Fiado activado: ya se puede cobrar a fiado y llevar clientes.',
            'Fiado desactivado. Los saldos que ya existen se conservan.');
        enlazarAjuste('chkExigirCajaAbierta',
            v => this.guardarExigirCajaAbierta(v), () => this.exigirCaja,
            'Listo: para cobrar, cada perfil (también los administradores) debe tener su caja abierta.',
            'Ya se puede cobrar sin caja abierta.');

        // Nota de la versión publicada (el nombre del commit)
        const version = document.getElementById('notaVersion');
        if (version) version.textContent = `SaikiTeck ${VERSION} · ${FECHA_VERSION}`;

        // Actualizar email del usuario en configuración
        if (window.currentUser) {
            const configEmail = document.getElementById('configUserEmail');
            if (configEmail) configEmail.textContent = window.currentUser.email;
        }
    }

    actualizarEmailUsuario() {
        if (window.currentUser) {
            const configEmail = document.getElementById('configUserEmail');
            if (configEmail) configEmail.textContent = window.currentUser.email;
        }
    }

    actualizarInputMeta() {
        const input = document.getElementById('inputMetaVentas');
        if (input) {
            input.value = this.metaVentasDiaria > 0 ? this.metaVentasDiaria : '';
        }
        document.getElementById('seccionMetaVentas')?.classList.toggle('hidden', !this._esAdministrador());
    }
}