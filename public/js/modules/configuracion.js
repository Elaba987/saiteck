// configuracion.js - Modulo para gestion de configuracion y colores
import { COLORES_DEFAULT, aplicarTema, normalizarTema } from './tema.js';
import { dialogos } from './dialogos.js';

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
            await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('colores')
                .set({
                    modoOscuro: activo,
                    updatedAt:  firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

            this._auditoria?.registrar('CONFIG_MODO_OSCURO', {
                accion: activo ? 'Modo oscuro activado' : 'Modo oscuro desactivado'
            });
            return true;
        } catch (error) {
            console.error('Error al guardar el modo oscuro:', error);
            this.aplicarColores(anterior);
            dialogos.error('No se pudo guardar el modo oscuro');
            return false;
        }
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
            await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('colores')
                .set({
                    ...colores,
                    // set() reemplaza el documento: hay que conservar el modo
                    modoOscuro: this.temaActual.modoOscuro,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                });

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
            console.error('Error al guardar colores:', error);
            dialogos.error('Error al guardar los colores');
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
        const valor = parseFloat(meta) || 0;
        if (valor < 0) return false;

        try {
            await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('metas')
                .set({
                    metaDiaria: valor,
                    updatedAt:  firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

            this.metaVentasDiaria = valor;

            // ── Auditoría ──
            this._auditoria?.registrar('CONFIG_META_VENTAS', {
                meta:    `$${valor.toFixed(2)}`,
                accion:  valor > 0 ? 'Meta actualizada' : 'Meta desactivada'
            });

            return true;
        } catch (error) {
            console.error('Error al guardar meta de ventas:', error);
            return false;
        }
    }

    obtenerMetaVentasDiaria() {
        return this.metaVentasDiaria;
    }

    // =============================================
    // AJUSTES DE VENTA (K-02): VENDER SIN EXISTENCIAS
    // =============================================

    /** ¿Se permite cobrar un producto sin existencias registradas? */
    permitirVentaSinExistencias() {
        return this.ventaSinExistencias;
    }

    async cargarAjustesVenta() {
        const clave = `saiteck.ajustesVenta.${window.currentUser?.uid}`;
        if (!window.currentUser) return this.ventaSinExistencias;
        try {
            const doc = await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('ventas')
                .get();
            // Sin documento = nunca se cambió = activo
            this.ventaSinExistencias = doc.exists ? doc.data().permitirSinExistencias !== false : true;
            try { localStorage.setItem(clave, JSON.stringify(this.ventaSinExistencias)); } catch (_) { /* no crítico */ }
        } catch (error) {
            console.error('Error al cargar ajustes de venta:', error);
            // Sin lectura (p. ej. sin conexión): último valor conocido en este dispositivo
            try {
                const guardado = JSON.parse(localStorage.getItem(clave) || 'null');
                this.ventaSinExistencias = guardado !== false;
            } catch (_) { this.ventaSinExistencias = true; }
        }
        this.actualizarInputsAjustesVenta();
        return this.ventaSinExistencias;
    }

    async guardarPermitirVentaSinExistencias(permitir) {
        if (!window.currentUser) return false;
        const rol = window.appInstance?.usuariosManager?.obtenerUsuarioActual?.()?.rol;
        if (rol && rol !== 'administrador') return false;

        const valor = permitir === true;
        try {
            await window.db
                .collection('users')
                .doc(window.currentUser.uid)
                .collection('configuracion')
                .doc('ventas')
                .set({
                    permitirSinExistencias: valor,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

            this.ventaSinExistencias = valor;
            try { localStorage.setItem(`saiteck.ajustesVenta.${window.currentUser.uid}`, JSON.stringify(valor)); } catch (_) { /* no crítico */ }

            this._auditoria?.registrar('CONFIG_VENTA_SIN_EXISTENCIAS', {
                accion: valor ? 'Se permite vender sin existencias' : 'Se bloquea vender sin existencias'
            });
            return true;
        } catch (error) {
            console.error('Error al guardar ajuste de venta sin existencias:', error);
            return false;
        }
    }

    actualizarInputsAjustesVenta() {
        const casilla = document.getElementById('chkPermitirSinExistencias');
        if (casilla) casilla.checked = this.ventaSinExistencias;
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
                if (window.appInstance && !window.appInstance.usuariosManager.tienePermiso('configuracion_colores')) {
                    dialogos.advertencia('No tienes permiso para modificar la apariencia');
                    this.actualizarInterruptorModo();
                    return;
                }

                toggleModo.disabled = true;
                await this.cambiarModoOscuro(toggleModo.checked);
                toggleModo.disabled = false;
            });
        }

        // Botón aplicar colores
        const btnAplicar = document.getElementById('btnAplicarColores');
        if (btnAplicar) {
            btnAplicar.addEventListener('click', async () => {
                if (window.appInstance && !window.appInstance.usuariosManager.tienePermiso('configuracion_colores')) {
                    dialogos.advertencia('No tienes permiso para modificar colores');
                    return;
                }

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
                if (await dialogos.confirmar('¿Cerrar sesión?', { titulo: 'Cerrar sesión', textoAceptar: 'Cerrar sesión' })) {
                    try {
                        await window.auth.signOut();
                    } catch (error) {
                        console.error('Error al cerrar sesión:', error);
                        dialogos.error('Error al cerrar sesión');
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
                } else {
                    dialogos.error('Error al guardar la meta.');
                }
            });
        }

        // ── Vender sin existencias (K-02) ──
        const casillaSinExistencias = document.getElementById('chkPermitirSinExistencias');
        if (casillaSinExistencias) {
            casillaSinExistencias.addEventListener('change', async () => {
                const deseado = casillaSinExistencias.checked;
                const ok = await this.guardarPermitirVentaSinExistencias(deseado);
                if (!ok) {
                    casillaSinExistencias.checked = this.ventaSinExistencias; // se deshace en pantalla
                    dialogos.error('No se pudo guardar el ajuste. Solo un administrador con conexión puede cambiarlo.');
                    return;
                }
                dialogos.exito(deseado
                    ? 'Ahora se puede vender un producto aunque el sistema marque 0 existencias. Quedará "por conciliar" en el tablero.'
                    : 'Ahora no se podrá vender más de lo que marca el inventario.');
            });
        }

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
    }
}