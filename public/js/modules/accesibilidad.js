// accesibilidad.js - Comportamiento común de todas las ventanas (D-09).
//
// Las ventanas viven en index.html y cada módulo las abre y las cierra cambiando
// su estilo. Aquí se vigila ese cambio y se agrega lo que necesita quien usa
// teclado o lector de pantalla: que se anuncie como diálogo, que el foco entre, no
// se salga con Tab y regrese al cerrar, y que Escape la cierre. Además, un clic
// fuera (o Escape) no tira lo capturado sin preguntar.
//
// Los cuadros de dialogos.js ya traen su propio manejo y van siempre encima.

import { dialogos } from './dialogos.js';

const VENTANAS = '.modal-overlay[id], .nip-modal, .escaner-overlay, .mp-modal-overlay, .terminal-modal-overlay';
const BOTON_CERRAR = '.modal-close, .mp-modal-close, .escaner-close, [data-cerrar-modal]';
const ENFOCABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Escape no actúa aquí: el NIP ya lo atiende (a veces no se puede cancelar) y en el
// cobro con tarjeta cancelaría la orden de la terminal con una tecla accidental.
const SIN_ESCAPE = ['modalNIP', 'modalCobrarTarjeta'];

// Ventanas con captura que se cierran con un clic fuera de la tarjeta
const CIERRAN_CON_CLIC_FUERA = [
    'modalEditarProducto', 'modalEditarProveedor', 'modalSiguienteVisita', 'modalTerminal', 'modalDetalleProveedor',
    'modalPedidoCatalogo', 'modalRecepcionPedido', 'modalLlegada', 'modalDevolucion', 'modalCodigos', 'modalAltaRapida',
    'modalGasto', 'modalCaja', 'modalClientes', 'modalBaja', 'modalCierre'
];

const abiertas = [];                 // de la más antigua a la más reciente
const valoresIniciales = new WeakMap();   // campo → valor que tenía al empezar a escribir
const focoAnterior = new WeakMap();

const visible = el => !el.classList.contains('hidden') && el.style.display !== 'none';
const hayDialogoEncima = () => Boolean(document.querySelector('.dlg-overlay'));

/** Campos que la persona escribió y no se han guardado (los buscadores no cuentan) */
function capturaSinGuardar(ventana) {
    return [...ventana.querySelectorAll('input, select, textarea')].some(campo =>
        valoresIniciales.has(campo) && !/buscar/i.test(campo.id) && campo.type !== 'search'
        && campo.offsetParent !== null
        && valoresIniciales.get(campo) !== valorDe(campo));
}
const valorDe = campo => (['checkbox', 'radio'].includes(campo.type) ? String(campo.checked) : campo.value);

/** Cierra con el botón de la propia ventana, para que cada módulo haga su limpieza */
async function cerrarConCuidado(ventana) {
    const boton = ventana.querySelector(BOTON_CERRAR);
    if (!boton) return;
    if (capturaSinGuardar(ventana) && !await dialogos.confirmar('Lo que escribiste en esta ventana no se ha guardado.', {
        titulo: '¿Descartar los cambios?', textoAceptar: 'Descartar', textoCancelar: 'Seguir editando', tipo: 'advertencia'
    })) return;
    if (visible(ventana)) boton.click();
}

function alAbrir(ventana) {
    abiertas.push(ventana);
    focoAnterior.set(ventana, document.activeElement);
    ventana.querySelectorAll('input, select, textarea').forEach(c => valoresIniciales.delete(c));
    // El módulo que la abre puede enfocar su primer campo; si no lo hace, entra a la ventana
    requestAnimationFrame(() => {
        if (visible(ventana) && !hayDialogoEncima() && !ventana.contains(document.activeElement)) ventana.focus({ preventScroll: true });
    });
}

function alCerrar(ventana) {
    abiertas.splice(abiertas.indexOf(ventana), 1);
    const previo = focoAnterior.get(ventana);
    focoAnterior.delete(ventana);
    const foco = document.activeElement;
    // Solo se devuelve si nadie lo movió a otro lugar a propósito
    if (previo?.isConnected && previo.offsetParent !== null && (foco === document.body || ventana.contains(foco))) {
        previo.focus({ preventScroll: true });
    }
}

function preparar(ventana) {
    ventana.setAttribute('role', 'dialog');
    ventana.setAttribute('aria-modal', 'true');
    ventana.tabIndex = -1;
    const titulo = ventana.querySelector('h2, h3, .escaner-titulo');
    if (titulo) {
        titulo.id ||= `titulo_${ventana.id}`;
        ventana.setAttribute('aria-labelledby', titulo.id);
    }

    // Se recuerda el valor antes del primer cambio de cada campo
    ventana.addEventListener('focusin', (e) => {
        if (e.target.matches('input, select, textarea') && !valoresIniciales.has(e.target)) {
            valoresIniciales.set(e.target, valorDe(e.target));
        }
    });

    // Fase de captura: se decide antes que los cierres propios de cada módulo
    let presionadoFuera = false;
    ventana.addEventListener('pointerdown', (e) => { presionadoFuera = e.target === ventana; }, true);
    ventana.addEventListener('click', (e) => {
        if (e.target !== ventana) return;
        // Seleccionar texto y soltar fuera de la tarjeta no es querer cerrar
        if (presionadoFuera && !capturaSinGuardar(ventana)) return;
        e.stopImmediatePropagation();
        if (presionadoFuera && CIERRAN_CON_CLIC_FUERA.includes(ventana.id)) cerrarConCuidado(ventana);
    }, true);

    let estaba = visible(ventana);
    if (estaba) alAbrir(ventana);
    new MutationObserver(() => {
        const ahora = visible(ventana);
        if (ahora === estaba) return;
        estaba = ahora;
        if (ahora) alAbrir(ventana); else alCerrar(ventana);
    }).observe(ventana, { attributes: true, attributeFilter: ['class', 'style'] });
}

function alTeclear(e) {
    const ventana = abiertas.at(-1);
    if (!ventana || hayDialogoEncima()) return;

    if (e.key === 'Escape' && !SIN_ESCAPE.includes(ventana.id)) {
        e.preventDefault();
        cerrarConCuidado(ventana);
        return;
    }
    if (e.key !== 'Tab') return;
    const campos = [...ventana.querySelectorAll(ENFOCABLE)].filter(el => el.tabIndex >= 0 && el.offsetParent !== null);
    if (!campos.length) { e.preventDefault(); return; }
    const primero = campos[0], ultimo = campos.at(-1), foco = document.activeElement;
    const fuera = !ventana.contains(foco);
    if (e.shiftKey && (foco === primero || foco === ventana || fuera)) { e.preventDefault(); ultimo.focus(); }
    else if (!e.shiftKey && (foco === ultimo || fuera)) { e.preventDefault(); primero.focus(); }
}

export function instalarAccesibilidad() {
    document.querySelectorAll(VENTANAS).forEach(preparar);
    document.addEventListener('keydown', alTeclear);
}
