// dialogos.js - Diálogos y avisos propios del sistema.
//
// Sustituyen a window.alert / window.confirm / window.prompt (los recuadros de
// "esta página dice") con piezas dentro de la propia página y con su diseño:
//
//   · Avisos (toast)  → NO bloquean: aparecen en una esquina y se van solos.
//                       Para resultados, errores de validación, permisos, etc.
//   · Diálogos        → bloquean hasta que la persona responde: confirmaciones,
//                       preguntas con campo de texto y resúmenes importantes.
//
// Los diálogos devuelven una Promise (a diferencia de confirm/prompt, que son
// síncronos), así que quien los llame debe usar `await`.
//
// Todo texto se inserta con textContent: los mensajes llevan nombres de
// productos, proveedores y usuarios capturados por personas, y nunca deben
// interpretarse como HTML.

const TIPOS = Object.freeze({
    info:        { icono: 'i', titulo: 'Aviso' },
    exito:       { icono: '✓', titulo: 'Listo' },
    advertencia: { icono: '!', titulo: 'Atención' },
    error:       { icono: '✕', titulo: 'No se pudo completar' },
    peligro:     { icono: '!', titulo: 'Confirmar acción' },
    pregunta:    { icono: '?', titulo: 'Confirmar' }
});

// Los mensajes del sistema suelen empezar con un emoji ("❌ No tienes permiso…").
// Se usa para deducir el tipo y se quita del texto: el aviso ya trae su ícono.
const PREFIJOS_TIPO = [
    [/^\s*(?:❌|✖|⛔|\u{1F6AB})️?\s*/u, 'error'],
    [/^\s*⚠️?\s*/u,                              'advertencia'],
    [/^\s*(?:✅|✔|✓|⭐|\u{1F389})️?\s*/u, 'exito'],
    [/^\s*(?:ℹ|\u{1F4A1})️?\s*/u,                'info']
];

const MAX_AVISOS_VISIBLES = 4;
const DURACION_BASE = Object.freeze({ info: 4000, exito: 3500, advertencia: 6000, error: 7000 });
const SALIDA_MS = 220;

const SELECTOR_ENFOCABLE =
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), ' +
    'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const VARIANTE_BOTON = Object.freeze({
    primary:   'btn btn-primary',
    secondary: 'btn btn-secondary',
    danger:    'btn btn-danger',
    success:   'btn btn-success'
});

/** Quita el emoji inicial y devuelve { tipo, texto } */
function interpretarMensaje(mensaje, tipoExplicito) {
    let texto = String(mensaje ?? '');
    let tipoInferido = null;
    for (const [patron, tipo] of PREFIJOS_TIPO) {
        if (patron.test(texto)) {
            tipoInferido = tipo;
            texto = texto.replace(patron, '');
            break;
        }
    }
    const tipo = TIPOS[tipoExplicito] ? tipoExplicito : (tipoInferido || 'info');
    return { tipo, texto: texto.trim() };
}

function crear(etiqueta, clase, texto) {
    const el = document.createElement(etiqueta);
    if (clase) el.className = clase;
    if (texto !== undefined && texto !== null) el.textContent = texto;
    return el;
}

export class DialogosManager {
    constructor() {
        this._contadorId   = 0;
        this._cola         = [];      // diálogos esperando su turno
        this._activo       = null;    // diálogo en pantalla
        this._raizDialogo  = null;
        this._raizAvisos   = null;
        this._avisos       = new Set();
    }

    // ═══════════════════════════════════════════════════════════════
    // AVISOS (no bloquean)
    // ═══════════════════════════════════════════════════════════════

    /**
     * Muestra un aviso temporal en la esquina de la pantalla.
     * @param {string} mensaje
     * @param {object} [opciones]
     * @param {'info'|'exito'|'advertencia'|'error'} [opciones.tipo] por omisión se deduce del emoji inicial
     * @param {string}  [opciones.titulo]
     * @param {number}  [opciones.duracion]   milisegundos; por omisión depende del tipo y del largo del texto
     * @param {boolean} [opciones.persistente] no se cierra solo
     * @returns {{ cerrar: () => void }}
     */
    notificar(mensaje, opciones = {}) {
        const { tipo, texto } = interpretarMensaje(mensaje, opciones.tipo);
        const tipoAviso = tipo === 'peligro' ? 'error' : (tipo === 'pregunta' ? 'info' : tipo);
        if (!texto) return { cerrar() {} };

        const raiz = this._asegurarRaizAvisos();
        if (!raiz) return { cerrar() {} };

        // Un mismo aviso repetido (p. ej. "Stock insuficiente" al escanear varias
        // veces) no se apila: se reinicia el que ya está visible.
        const clave = `${tipoAviso}|${opciones.titulo || ''}|${texto}`;
        for (const existente of this._avisos) {
            if (existente.clave === clave && !existente.cerrando) {
                existente.reiniciar();
                existente.el.classList.remove('is-repetido');
                void existente.el.offsetWidth; // reinicia la animación
                existente.el.classList.add('is-repetido');
                return { cerrar: existente.cerrar };
            }
        }

        while (this._avisos.size >= MAX_AVISOS_VISIBLES) {
            this._avisos.values().next().value.cerrar();
        }

        const el = crear('div', `toast is-${tipoAviso}`);
        el.setAttribute('role', tipoAviso === 'error' || tipoAviso === 'advertencia' ? 'alert' : 'status');

        el.appendChild(crear('span', 'toast-icono', TIPOS[tipoAviso].icono)).setAttribute('aria-hidden', 'true');

        const cuerpo = crear('div', 'toast-cuerpo');
        if (opciones.titulo) cuerpo.appendChild(crear('strong', 'toast-titulo', opciones.titulo));
        cuerpo.appendChild(crear('p', 'toast-texto', texto));
        el.appendChild(cuerpo);

        const botonCerrar = crear('button', 'toast-cerrar', '×');
        botonCerrar.type = 'button';
        botonCerrar.setAttribute('aria-label', 'Cerrar aviso');
        el.appendChild(botonCerrar);

        const persistente = !!opciones.persistente;
        const duracion = persistente ? 0 : this._duracionAviso(tipoAviso, texto, opciones.duracion);
        if (!persistente) {
            const barra = crear('span', 'toast-barra');
            barra.setAttribute('aria-hidden', 'true');
            el.appendChild(barra);
        }

        const aviso = {
            el, clave, cerrando: false,
            temporizador: null, restante: duracion, inicio: 0,
            cerrar: null, reiniciar: null
        };

        const programar = () => {
            if (!duracion) return;
            aviso.inicio = Date.now();
            clearTimeout(aviso.temporizador);
            aviso.temporizador = setTimeout(aviso.cerrar, aviso.restante);
        };
        const pausar = () => {
            if (!duracion || aviso.cerrando) return;
            clearTimeout(aviso.temporizador);
            aviso.restante = Math.max(600, aviso.restante - (Date.now() - aviso.inicio));
            el.classList.add('is-pausado');
        };
        const reanudar = () => {
            if (!duracion || aviso.cerrando) return;
            el.classList.remove('is-pausado');
            programar();
        };

        aviso.cerrar = () => {
            if (aviso.cerrando) return;
            aviso.cerrando = true;
            clearTimeout(aviso.temporizador);
            this._avisos.delete(aviso);
            el.classList.add('is-saliendo');
            setTimeout(() => el.remove(), SALIDA_MS);
        };
        aviso.reiniciar = () => {
            aviso.restante = duracion;
            el.classList.remove('is-pausado');
            const barra = el.querySelector('.toast-barra');
            if (barra) { barra.style.animation = 'none'; void barra.offsetWidth; barra.style.animation = ''; }
            programar();
        };

        botonCerrar.addEventListener('click', aviso.cerrar);
        el.addEventListener('mouseenter', pausar);
        el.addEventListener('mouseleave', reanudar);
        el.addEventListener('focusin', pausar);
        el.addEventListener('focusout', reanudar);

        el.style.setProperty('--toast-duracion', `${duracion}ms`);
        raiz.appendChild(el);
        this._avisos.add(aviso);
        programar();

        return { cerrar: aviso.cerrar };
    }

    info(mensaje, opciones = {})        { return this.notificar(mensaje, { ...opciones, tipo: 'info' }); }
    exito(mensaje, opciones = {})       { return this.notificar(mensaje, { ...opciones, tipo: 'exito' }); }
    advertencia(mensaje, opciones = {}) { return this.notificar(mensaje, { ...opciones, tipo: 'advertencia' }); }
    error(mensaje, opciones = {})       { return this.notificar(mensaje, { ...opciones, tipo: 'error' }); }

    /** Quita todos los avisos en pantalla (p. ej. al cambiar de perfil) */
    cerrarAvisos() {
        [...this._avisos].forEach(a => a.cerrar());
    }

    _duracionAviso(tipo, texto, personalizada) {
        if (Number.isFinite(personalizada) && personalizada > 0) return personalizada;
        // Más texto = más tiempo de lectura (aprox. 45 ms por carácter pasado de 60)
        const extra = Math.max(0, texto.length - 60) * 45;
        return Math.min(DURACION_BASE[tipo] + extra, 14000);
    }

    _asegurarRaizAvisos() {
        if (this._raizAvisos?.isConnected) return this._raizAvisos;
        if (!document.body) return null;
        const raiz = crear('div', 'toast-contenedor');
        raiz.setAttribute('aria-live', 'polite');
        raiz.setAttribute('aria-atomic', 'false');
        document.body.appendChild(raiz);
        this._raizAvisos = raiz;
        return raiz;
    }

    // ═══════════════════════════════════════════════════════════════
    // DIÁLOGOS (bloquean hasta que la persona responde)
    // ═══════════════════════════════════════════════════════════════

    /**
     * Diálogo general.
     * @param {object} config
     * @param {'info'|'exito'|'advertencia'|'error'|'peligro'|'pregunta'} [config.tipo='info']
     * @param {string} [config.titulo]
     * @param {string} [config.mensaje]
     * @param {Array<{etiqueta:string, valor:string, destacado?:boolean, texto?:boolean}>} [config.detalles] filas etiqueta/valor (`texto`: valor largo, debajo de su etiqueta)
     * @param {string} [config.nota] bloque de advertencia al pie del contenido
     * @param {{valor?:string, etiqueta?:string, placeholder?:string, maxLength?:number, requerido?:boolean}} [config.campo]
     * @param {Array<{id:string, texto:string, variante?:string, predeterminado?:boolean, cancelar?:boolean}>} [config.botones]
     * @param {boolean} [config.cerrarAlClickFuera=false]
     * @returns {Promise<{ id: string, valor: string|null }>}
     *          `id` es el botón pulsado (con Esc responde el botón `cancelar`).
     */
    mostrar(config = {}) {
        return new Promise((resolver) => {
            this._cola.push({ config, resolver });
            if (!this._activo) this._siguiente();
        });
    }

    /**
     * Equivalente a window.confirm. Resuelve true al aceptar, false al cancelar.
     * @param {string} mensaje
     * @param {object} [opciones] titulo, tipo ('pregunta'|'peligro'|…), textoAceptar, textoCancelar, detalles, nota
     * @returns {Promise<boolean>}
     */
    async confirmar(mensaje, opciones = {}) {
        const { tipo, texto } = interpretarMensaje(mensaje, opciones.tipo || 'pregunta');
        const peligro = tipo === 'peligro';
        const resultado = await this.mostrar({
            ...opciones,
            tipo,
            mensaje: texto,
            botones: [
                { id: 'cancelar', texto: opciones.textoCancelar || 'Cancelar', variante: 'secondary', cancelar: true },
                { id: 'aceptar',  texto: opciones.textoAceptar  || 'Aceptar',
                  variante: peligro ? 'danger' : 'primary', predeterminado: true }
            ]
        });
        return resultado.id === 'aceptar';
    }

    /**
     * Equivalente a window.prompt. Resuelve el texto escrito o null si se cancela.
     * @param {string} mensaje
     * @param {string} [valorDefault]
     * @param {object} [opciones] titulo, etiqueta, placeholder, maxLength, requerido, textoAceptar, textoCancelar
     * @returns {Promise<string|null>}
     */
    async preguntar(mensaje, valorDefault = '', opciones = {}) {
        const { tipo, texto } = interpretarMensaje(mensaje, opciones.tipo || 'pregunta');
        const resultado = await this.mostrar({
            ...opciones,
            tipo,
            mensaje: texto,
            campo: {
                valor:       valorDefault,
                etiqueta:    opciones.etiqueta,
                placeholder: opciones.placeholder,
                maxLength:   opciones.maxLength,
                requerido:   opciones.requerido
            },
            botones: [
                { id: 'cancelar', texto: opciones.textoCancelar || 'Cancelar', variante: 'secondary', cancelar: true },
                { id: 'aceptar',  texto: opciones.textoAceptar  || 'Aceptar', variante: 'primary', predeterminado: true }
            ]
        });
        return resultado.id === 'aceptar' ? resultado.valor : null;
    }

    /**
     * Mensaje que exige un "Entendido". Úsalo solo cuando la información debe
     * leerse sí o sí; para el resto, usa los avisos (no bloquean).
     * @returns {Promise<void>}
     */
    async alerta(mensaje, opciones = {}) {
        const { tipo, texto } = interpretarMensaje(mensaje, opciones.tipo);
        await this.mostrar({
            ...opciones,
            tipo,
            mensaje: texto,
            botones: [{
                id: 'ok', texto: opciones.textoAceptar || 'Entendido',
                variante: tipo === 'error' ? 'danger' : (tipo === 'exito' ? 'success' : 'primary'),
                predeterminado: true, cancelar: true
            }]
        });
    }

    // ── Cola y ciclo de vida ───────────────────────────────────────

    _siguiente() {
        const proximo = this._cola.shift();
        if (!proximo) return;
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', () => this._abrir(proximo), { once: true });
            return;
        }
        this._abrir(proximo);
    }

    _abrir({ config, resolver }) {
        const id = ++this._contadorId;
        const tipo = TIPOS[config.tipo] ? config.tipo : 'info';
        const botones = (config.botones && config.botones.length)
            ? config.botones
            : [{ id: 'ok', texto: 'Aceptar', variante: 'primary', predeterminado: true, cancelar: true }];

        const overlay = crear('div', 'dlg-overlay');
        const tarjeta = crear('div', `dlg-card is-${tipo}`);
        tarjeta.setAttribute('role', botones.length > 1 || config.campo ? 'dialog' : 'alertdialog');
        tarjeta.setAttribute('aria-modal', 'true');
        tarjeta.tabIndex = -1;

        const idTitulo  = `dlgTitulo${id}`;
        const idMensaje = `dlgMensaje${id}`;

        // Cabecera
        const cabecera = crear('div', 'dlg-cabecera');
        const icono = crear('span', 'dlg-icono', TIPOS[tipo].icono);
        icono.setAttribute('aria-hidden', 'true');
        const titulo = crear('h3', 'dlg-titulo', config.titulo || TIPOS[tipo].titulo);
        titulo.id = idTitulo;
        cabecera.append(icono, titulo);
        tarjeta.appendChild(cabecera);
        tarjeta.setAttribute('aria-labelledby', idTitulo);

        // Cuerpo
        const cuerpo = crear('div', 'dlg-cuerpo');
        if (config.mensaje) {
            const mensaje = crear('p', 'dlg-mensaje', config.mensaje);
            mensaje.id = idMensaje;
            cuerpo.appendChild(mensaje);
            tarjeta.setAttribute('aria-describedby', idMensaje);
        }

        if (Array.isArray(config.detalles) && config.detalles.length) {
            const lista = crear('dl', 'dlg-detalles');
            for (const d of config.detalles) {
                const fila = crear('div', `dlg-detalle${d.destacado ? ' is-destacado' : ''}${d.texto ? ' is-texto' : ''}`);
                fila.append(crear('dt', '', d.etiqueta), crear('dd', '', d.valor));
                lista.appendChild(fila);
            }
            cuerpo.appendChild(lista);
        }

        if (config.nota) cuerpo.appendChild(crear('p', 'dlg-nota', config.nota));

        let input = null;
        let errorCampo = null;
        if (config.campo) {
            const idCampo = `dlgCampo${id}`;
            const grupo = crear('div', 'dlg-campo');
            if (config.campo.etiqueta) {
                const etiqueta = crear('label', '', config.campo.etiqueta);
                etiqueta.htmlFor = idCampo;
                grupo.appendChild(etiqueta);
            }
            input = crear('input', 'field');
            input.id = idCampo;
            input.type = 'text';
            input.autocomplete = 'off';
            input.value = config.campo.valor ?? '';
            if (config.campo.placeholder) input.placeholder = config.campo.placeholder;
            if (config.campo.maxLength) input.maxLength = config.campo.maxLength;
            if (!config.campo.etiqueta && config.mensaje) input.setAttribute('aria-describedby', idMensaje);
            errorCampo = crear('small', 'dlg-campo-error');
            errorCampo.setAttribute('role', 'alert');
            grupo.append(input, errorCampo);
            cuerpo.appendChild(grupo);
        }
        tarjeta.appendChild(cuerpo);

        // Acciones
        const acciones = crear('div', 'dlg-acciones');
        const elementosBoton = new Map();
        for (const b of botones) {
            const el = crear('button', VARIANTE_BOTON[b.variante] || VARIANTE_BOTON.secondary, b.texto);
            el.type = 'button';
            elementosBoton.set(b.id, el);
            acciones.appendChild(el);
        }
        tarjeta.appendChild(acciones);
        overlay.appendChild(tarjeta);

        const botonCancelar    = botones.find(b => b.cancelar);
        const botonPredet      = botones.find(b => b.predeterminado) || botones[botones.length - 1];

        const activo = {
            overlay, tarjeta, resolver,
            previo: document.activeElement,
            fondo: this._bloquearFondo(overlay),
            cerrado: false
        };
        this._activo = activo;

        const cerrar = (idBoton) => {
            if (activo.cerrado) return;
            const boton = botones.find(b => b.id === idBoton);
            // Un campo obligatorio vacío no se acepta: se avisa dentro del propio cuadro
            if (input && config.campo?.requerido && boton && !boton.cancelar && !input.value.trim()) {
                errorCampo.textContent = 'Este campo es obligatorio.';
                input.setAttribute('aria-invalid', 'true');
                input.focus();
                return;
            }
            activo.cerrado = true;
            const valor = input ? input.value : null;
            tarjeta.classList.add('is-saliendo');
            overlay.classList.add('is-saliendo');
            document.removeEventListener('keydown', alTeclear, true);
            setTimeout(() => {
                overlay.remove();
                this._restaurarFondo(activo.fondo);
                document.body.classList.remove('dlg-abierto');
                if (activo.previo?.isConnected && typeof activo.previo.focus === 'function') {
                    try { activo.previo.focus({ preventScroll: true }); } catch { /* sin foco */ }
                }
                this._activo = null;
                resolver({ id: idBoton, valor });
                this._siguiente();
            }, SALIDA_MS);
        };

        for (const [idBoton, el] of elementosBoton) el.addEventListener('click', () => cerrar(idBoton));

        if (input) {
            input.addEventListener('input', () => {
                errorCampo.textContent = '';
                input.removeAttribute('aria-invalid');
            });
        }

        if (config.cerrarAlClickFuera && botonCancelar) {
            overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) cerrar(botonCancelar.id); });
        }

        // El teclado se atiende en captura para que ningún atajo de la página
        // (escáner, NIP, modales) reaccione a una tecla dirigida a este cuadro.
        const alTeclear = (e) => {
            if (this._activo !== activo || activo.cerrado) return;

            if (e.key === 'Escape') {
                e.preventDefault(); e.stopPropagation();
                if (botonCancelar) cerrar(botonCancelar.id);
                return;
            }
            if (e.key === 'Enter' && input && e.target === input) {
                e.preventDefault(); e.stopPropagation();
                if (botonPredet) cerrar(botonPredet.id);
                return;
            }
            if (e.key === 'Tab') {
                const enfocables = [...tarjeta.querySelectorAll(SELECTOR_ENFOCABLE)];
                if (enfocables.length === 0) { e.preventDefault(); return; }
                const primero = enfocables[0];
                const ultimo  = enfocables[enfocables.length - 1];
                const dentro  = tarjeta.contains(document.activeElement);
                if (e.shiftKey && (document.activeElement === primero || !dentro)) {
                    e.preventDefault(); ultimo.focus();
                } else if (!e.shiftKey && (document.activeElement === ultimo || !dentro)) {
                    e.preventDefault(); primero.focus();
                }
                return;
            }
            // Cualquier otra tecla se queda en el cuadro (escáner de códigos, atajos…)
            if (!tarjeta.contains(e.target)) e.stopPropagation();
        };
        document.addEventListener('keydown', alTeclear, true);
        // Las teclas dirigidas a elementos del cuadro no suben a los listeners de la página
        overlay.addEventListener('keydown', (e) => e.stopPropagation());

        document.body.appendChild(overlay);
        // Los estilos usan esta marca para que los avisos no tapen el diálogo (móvil)
        document.body.classList.add('dlg-abierto');

        // Foco inicial: el campo; en acciones destructivas, "Cancelar" (que un
        // Enter perdido —p. ej. de un lector de códigos— no borre nada).
        let inicial = null;
        if (input) inicial = input;
        else if (tipo === 'peligro' && botonCancelar) inicial = elementosBoton.get(botonCancelar.id);
        else if (botonPredet) inicial = elementosBoton.get(botonPredet.id);
        requestAnimationFrame(() => {
            (inicial || tarjeta).focus({ preventScroll: true });
            if (input) input.select();
        });
    }

    // El resto de la página queda inerte mientras hay un diálogo abierto: no se
    // puede hacer clic ni tabular hacia ella (igual que con los nativos).
    _bloquearFondo(overlay) {
        const bloqueados = [];
        for (const hijo of document.body.children) {
            if (hijo === overlay || hijo === this._raizAvisos) continue;
            if (['SCRIPT', 'STYLE', 'LINK'].includes(hijo.tagName)) continue;
            if (hijo.inert) continue;
            hijo.inert = true;
            bloqueados.push(hijo);
        }
        return bloqueados;
    }

    _restaurarFondo(bloqueados) {
        bloqueados.forEach(el => { el.inert = false; });
    }
}

// Instancia única: la usan UIManager, ConfiguracionManager y firebase-config.js
export const dialogos = new DialogosManager();
window.dialogos = dialogos;
