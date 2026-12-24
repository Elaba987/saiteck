// limites.js - Cuánto se puede escribir en cada campo.
//
// Un solo lugar para los topes: los usan los módulos al validar (LIMITES) y las
// pantallas mientras se escribe (instalarLimites). firestore.rules repite los de
// texto con más holgura, por si alguien se salta la pantalla.

import { errorNegocio } from './util.js';

export const LIMITES = Object.freeze({
    // Textos (caracteres)
    nombreProducto:  80,
    nombreProveedor: 60,
    nombreUsuario:   40,
    nombreTerminal:  40,
    terminalId:      64,
    nombreLista:     40,
    telefono:        20,
    email:           100,
    busqueda:        80,
    textoGeneral:    100,
    // Números
    digitosClave: 15,           // un código de barras EAN usa 13 y un ITF-14 usa 14: queda holgura
    precio:       999999.99,
    cantidad:     999999        // piezas o kg
});

/** Lanza un error de negocio si el texto pasa del tope */
export function exigirLargo(texto, maximo, etiqueta) {
    if (String(texto ?? '').length > maximo) throw errorNegocio(`${etiqueta} no puede pasar de ${maximo} caracteres`);
}

/** Lanza un error de negocio si el número pasa del tope */
export function exigirTope(numero, maximo, etiqueta) {
    if (Number(numero) > maximo) throw errorNegocio(`${etiqueta} no puede ser mayor a ${maximo.toLocaleString('es-MX')}`);
}

// ─── CAMPOS DE LAS PANTALLAS ─────────────────────────────────────────────
// Por id o por data-campo. Texto: caracteres. Número: { enteros, decimales }.
// Lo que no aparece usa el tope de su tipo (POR_TIPO), así un campo nuevo nunca
// queda sin límite. Un maxlength escrito en el HTML siempre se respeta.

const CLAVE    = { enteros: LIMITES.digitosClave, decimales: 0 };
const DINERO   = { enteros: 6, decimales: 2 };
const CANTIDAD = { enteros: 6, decimales: 3 };

const CAMPOS = {
    clave: CLAVE, editClave: CLAVE,
    nombre: LIMITES.nombreProducto, editNombre: LIMITES.nombreProducto, altaRapidaNombre: LIMITES.nombreProducto,
    precioCompra: DINERO, precioVenta: DINERO, editPrecioCompra: DINERO, editPrecioVenta: DINERO,
    altaRapidaPrecio: DINERO, altaRapidaCosto: DINERO, costo: DINERO,
    stock: CANTIDAD, stockMinimo: CANTIDAD, editStock: CANTIDAD, editStockMinimo: CANTIDAD,
    altaRapidaStock: CANTIDAD, cantidad: CANTIDAD, bajaCantidad: CANTIDAD,
    cantidadVenta: { enteros: 4, decimales: 0 },
    granelPrecio: DINERO, granelGramos: CANTIDAD,
    pagoCliente: { enteros: 7, decimales: 2 }, gastoMonto: { enteros: 7, decimales: 2 },
    cajaFondo: { enteros: 7, decimales: 2 }, retiroMonto: { enteros: 7, decimales: 2 },
    abonoMonto: { enteros: 7, decimales: 2 }, cajaContado: { enteros: 8, decimales: 2 },
    inputMetaVentas: { enteros: 8, decimales: 2 },
    'añoMesEspecifico': { enteros: 4, decimales: 0 }, 'añoEspecifico': { enteros: 4, decimales: 0 },
    codigosCantidad: { enteros: 3, decimales: 0 },
    nombreProveedor: LIMITES.nombreProveedor, editNombreProveedor: LIMITES.nombreProveedor,
    pedidoCatalogoNombreLista: LIMITES.nombreLista,
    nombreUsuario: LIMITES.nombreUsuario,
    terminalNombre: LIMITES.nombreTerminal, terminalDeviceId: LIMITES.terminalId,
    paqueteClave: 30,
    paqAdminLista: 2000000      // lista completa de un paquete (el servidor acepta lo mismo)
};

const POR_TIPO = {
    text: LIMITES.textoGeneral, search: LIMITES.busqueda, tel: LIMITES.telefono,
    email: LIMITES.email, password: 128, textarea: 1000,
    number: CANTIDAD
};

/** Tope de un campo: caracteres (número) o { enteros, decimales }. null = no aplica */
export function limiteDe(campo) {
    const tipo = campo.tagName === 'TEXTAREA' ? 'textarea' : (campo.type || 'text');
    if (!(tipo in POR_TIPO)) return null;
    const propio = CAMPOS[campo.id] ?? CAMPOS[campo.dataset?.campo];
    const esNumero = tipo === 'number';
    // Un mismo nombre puede ser número en una pantalla y texto en otra (la clave de un paquete)
    if (propio === undefined) return POR_TIPO[tipo];
    if (esNumero) return typeof propio === 'object' ? propio : POR_TIPO.number;
    return typeof propio === 'object' ? propio.enteros : propio;
}

/** ¿El número escrito cabe en { enteros, decimales }? */
export function numeroCabe(texto, { enteros, decimales }) {
    const [entero, decimal = ''] = String(texto).replace(/^-/, '').split('.');
    return entero.replace(/^0+(?=\d)/, '').length <= enteros && decimal.length <= decimales;
}

/**
 * Aplica los topes a todos los campos, también a los que se dibujan después.
 * Los navegadores ignoran maxlength en type="number": ahí se rechaza la tecla
 * de más y se conserva lo que ya estaba.
 * @param {(mensaje: string) => void} [avisar]  aviso cuando algo ya no cabe
 */
export function instalarLimites(raiz = document, avisar = null) {
    const anteriores = new WeakMap();
    let ultimoAviso = 0;

    const preparar = (campo) => {
        const limite = limiteDe(campo);
        if (limite === null || campo.readOnly) return;
        if (typeof limite === 'number') {
            if (!campo.hasAttribute('maxlength')) campo.setAttribute('maxlength', String(limite));
        } else {
            anteriores.set(campo, campo.value);
        }
    };
    const esCampo = (el) => el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA';

    raiz.querySelectorAll('input, textarea').forEach(preparar);
    raiz.addEventListener('focusin', (e) => { if (esCampo(e.target)) preparar(e.target); });

    // «1e9», «+» y «-» son números válidos para el navegador, pero no para un precio
    raiz.addEventListener('beforeinput', (e) => {
        if (e.target.type === 'number' && e.data && /^[eE+-]$/.test(e.data)) e.preventDefault();
    });

    // En captura: corrige el valor antes de que lo lean los demás escuchas
    raiz.addEventListener('input', (e) => {
        const campo = e.target;
        if (!esCampo(campo) || campo.type !== 'number' || campo.value === '') return;
        const limite = limiteDe(campo);
        const previo = anteriores.get(campo) ?? '';
        // Un valor antiguo que ya se pasaba se puede ir recortando
        if (numeroCabe(campo.value, limite) || campo.value.length < previo.length) {
            anteriores.set(campo, campo.value);
            return;
        }
        campo.value = previo;
        if (avisar && Date.now() - ultimoAviso > 3000) {
            ultimoAviso = Date.now();
            avisar(limite.decimales
                ? `Este campo acepta hasta ${limite.enteros} dígitos y ${limite.decimales} decimales`
                : `Este campo acepta hasta ${limite.enteros} dígitos`);
        }
    }, true);
}
