// configuracion.js - Modulo para gestion de configuracion y colores
import { COLORES_DEFAULT, aplicarTema, normalizarTema } from './tema.js';
import { dialogos } from './dialogos.js';
import { mensajeDeError, codigoCompleto, conCodigo } from './errores.js';
import { VERSION, FECHA_VERSION } from './version.js';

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
    //   · Fiado a clientes (N-01): apagado por defecto; el dueño lo activa si lo usa.
    // =============================================

    /** ¿Se permite cobrar un producto sin existencias registradas? */
    permitirVentaSinExistencias() {
        return this.ventaSinExistencias;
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
                exigirCajaAbierta: this.exigirCaja
            }));
        } catch (_) { /* no crítico */ }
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
            const datos = doc.exists ? doc.data() : {};
            this.ventaSinExistencias = datos.permitirSinExistencias !== false;
            this.fiadoActivo         = datos.fiadoActivo === true;
            this.exigirCaja          = datos.exigirCajaAbierta === true;
            this._guardarAjustesLocal();
        } catch (error) {
            console.error('Error al cargar ajustes de venta:', error);
            // Sin lectura (p. ej. sin conexión): último valor conocido en este dispositivo
            try {
                const guardado = JSON.parse(localStorage.getItem(this._claveAjustes()) || 'null');
                // Formato anterior: solo un booleano de «sin existencias»
                const datos = (guardado && typeof guardado === 'object') ? guardado : { permitirSinExistencias: guardado };
                this.ventaSinExistencias = datos.permitirSinExistencias !== false;
                this.fiadoActivo         = datos.fiadoActivo === true;
                this.exigirCaja          = datos.exigirCajaAbierta === true;
            } catch (_) { this.ventaSinExistencias = true; this.fiadoActivo = false; this.exigirCaja = false; }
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
            btnConfigLogout.addEventListener('click', async () => {
                // C-06: avisar si hay ventas que aún no llegan al servidor
                const pendientes = window.appInstance?.ventasManager?.estadoSync?.pendientes || 0;
                const mensaje = pendientes > 0
                    ? `Hay ${pendientes} venta(s) sin enviar al servidor. Si cierras sesión ahora, se quedarán en este equipo hasta que la misma cuenta vuelva a entrar aquí. ¿Cerrar sesión de todos modos?`
                    : '¿Cerrar sesión?';
                if (await dialogos.confirmar(mensaje, { titulo: 'Cerrar sesión', textoAceptar: 'Cerrar sesión', tipo: pendientes > 0 ? 'advertencia' : 'pregunta' })) {
                    try {
                        await window.auth.signOut();
                    } catch (error) {
                        dialogos.error(mensajeDeError('SES-002', 'No se pudo cerrar la sesión. Revisa tu conexión e intenta de nuevo', error));
                    }
                }
            });
        }

        // ── Meta de ventas diaria ──
        const btnGuardarMeta = document.getElementById('btnGuardarMetaVentas');
        if (btnGuardarMeta) {
            btnGuardarMeta.addEventListener('click', async () => {
                const inputMeta = document.getElementById('inputMetaVentas');
                const valor     = parseFloat(inputMeta?.value) || 0;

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
        if (version) version.textContent = `SaiTeck ${VERSION} · ${FECHA_VERSION}`;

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