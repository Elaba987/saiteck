// codigos.js - Códigos de barras EAN-13 propios de la tienda (UX-07)
//
//  · Genera códigos internos de 13 dígitos válidos (dígito verificador incluido)
//    para productos que no traen código de fábrica.
//  · Dibuja el código de barras como SVG, sin librerías externas.
//  · Arma una plantilla imprimible (hoja de etiquetas) con el código de barras
//    y su número, lista para imprimir o guardar como PDF desde el navegador.
//
// Hay dos series, cada una con su propio contador:
//   · Prefijo 2 → códigos que el sistema asigna solo al registrar un producto sin
//     clave. El rango 20-29 de EAN-13 está reservado para uso dentro de una
//     tienda, así que nunca chocan con un producto de fábrica.
//   · Prefijo 3 → códigos nuevos que el dueño crea para imprimir etiquetas antes
//     de registrar los productos.

import { escaparHTML as esc } from './util.js';

export const LONGITUD_CODIGO = 13;
export const PREFIJO_REGISTRO = '2';              // asignados al registrar un producto
export const PREFIJO_NUEVOS   = '3';              // creados con «Crear códigos nuevos»
const PREFIJOS_VALIDOS = [PREFIJO_REGISTRO, PREFIJO_NUEVOS];
const DIGITOS_SECUENCIA = 11;                      // 1 prefijo + 11 secuencia + 1 verificador = 13
export const MAXIMO_SECUENCIA = 10 ** DIGITOS_SECUENCIA - 1;

// Patrones de 7 módulos por dígito (1 = barra negra)
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
// Qué juego (L o G) usa cada uno de los 6 dígitos de la izquierda según el primer dígito
const PARIDAD = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** Dígito verificador de los primeros 12 dígitos */
export function digitoVerificadorEAN13(doce) {
    const texto = String(doce);
    if (!/^\d{12}$/.test(texto)) throw new Error('Se necesitan exactamente 12 dígitos');
    let suma = 0;
    for (let i = 0; i < 12; i++) suma += Number(texto[i]) * (i % 2 === 0 ? 1 : 3);
    return (10 - (suma % 10)) % 10;
}

/** ¿Es un EAN-13 completo y con verificador correcto? */
export function esEAN13Valido(codigo) {
    const texto = String(codigo ?? '');
    return /^\d{13}$/.test(texto) && digitoVerificadorEAN13(texto.slice(0, 12)) === Number(texto[12]);
}

/** Código interno nº `secuencia` (1, 2, 3…) de la serie `prefijo` → texto de 13 dígitos */
export function codigoInternoDesdeSecuencia(secuencia, prefijo = PREFIJO_REGISTRO) {
    const n = Number(secuencia);
    if (!Number.isInteger(n) || n < 1 || n > MAXIMO_SECUENCIA) {
        throw new Error('Secuencia de código fuera de rango');
    }
    if (!PREFIJOS_VALIDOS.includes(String(prefijo))) throw new Error('Serie de códigos no válida');
    const base = String(prefijo) + String(n).padStart(DIGITOS_SECUENCIA, '0');
    return base + digitoVerificadorEAN13(base);
}

/** Cadena de 95 módulos (0/1) del código de barras */
export function modulosEAN13(codigo) {
    if (!esEAN13Valido(codigo)) throw new Error('Código EAN-13 inválido');
    const d = String(codigo).split('').map(Number);
    const paridad = PARIDAD[d[0]];
    let bits = '101';
    for (let i = 0; i < 6; i++) bits += (paridad[i] === 'L' ? L : G)[d[i + 1]];
    bits += '01010';
    for (let i = 0; i < 6; i++) bits += R[d[i + 7]];
    return bits + '101';
}

/**
 * SVG del código de barras con su número debajo.
 * @param {string|number} codigo  EAN-13 válido
 * @param {{modulo?: number, altura?: number}} [opciones]  tamaño de un módulo y alto de las barras (px)
 */
export function svgEAN13(codigo, { modulo = 2, altura = 60 } = {}) {
    const texto = String(codigo);
    const bits  = modulosEAN13(texto);
    const margen = 9 * modulo;                       // zona de silencio
    const ancho  = bits.length * modulo + margen * 2;
    const alto   = altura + 16 * (modulo / 2) + 6;
    const tam    = 11 * (modulo / 2);

    let barras = '';
    for (let i = 0; i < bits.length;) {
        if (bits[i] !== '1') { i++; continue; }
        let j = i;
        while (j < bits.length && bits[j] === '1') j++;
        barras += `<rect x="${margen + i * modulo}" y="0" width="${(j - i) * modulo}" height="${altura}"/>`;
        i = j;
    }

    const y = altura + tam + 2;
    const izq  = texto.slice(1, 7).split('').join(' ');
    const der  = texto.slice(7).split('').join(' ');
    const xIzq = margen + 3 * modulo + 21 * modulo;  // centro de la mitad izquierda
    const xDer = margen + 50 * modulo + 21 * modulo; // centro de la mitad derecha
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ancho} ${alto}" width="${ancho}" height="${alto}" role="img" aria-label="Código de barras ${texto}">` +
        `<rect width="${ancho}" height="${alto}" fill="#fff"/>` +
        `<g fill="#000">${barras}</g>` +
        `<g font-family="monospace" font-size="${tam}" fill="#000" text-anchor="middle">` +
        `<text x="${margen - 4 * modulo}" y="${y}">${texto[0]}</text>` +
        `<text x="${xIzq}" y="${y}">${izq}</text>` +
        `<text x="${xDer}" y="${y}">${der}</text></g></svg>`;
}

/**
 * Hoja de etiquetas lista para imprimir (HTML autónomo). Cada etiqueta lleva el
 * código de barras, su número de 13 dígitos y, si se da, el nombre y el precio.
 * Los renglones sin un EAN-13 válido se omiten y se cuentan en `omitidos`.
 *
 * @param {Array<{codigo: string|number, nombre?: string, precio?: number}>} renglones
 * @param {{titulo?: string, columnas?: number}} [opciones]
 * @returns {{html: string, incluidos: number, omitidos: number}}
 */
export function generarPlantillaEtiquetas(renglones, { titulo = 'Etiquetas de códigos de barras', columnas = 3 } = {}) {
    const validos = renglones.filter(r => esEAN13Valido(r.codigo));
    const etiquetas = validos.map(r => `
        <div class="etiqueta">
            ${r.nombre ? `<div class="nombre">${esc(r.nombre)}</div>` : ''}
            ${svgEAN13(r.codigo, { modulo: 1.6, altura: 46 })}
            ${typeof r.precio === 'number' ? `<div class="precio">$${r.precio.toFixed(2)}</div>` : ''}
        </div>`).join('');

    const cols = Math.min(Math.max(Math.floor(columnas) || 3, 1), 5);
    const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>${esc(titulo)}</title>
<style>
    @page { size: A4; margin: 10mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, sans-serif; margin: 0; padding: 10mm; color: #000; }
    h1 { font-size: 14pt; margin: 0 0 4mm; }
    .nota { font-size: 9pt; color: #555; margin-bottom: 6mm; }
    .hoja { display: grid; grid-template-columns: repeat(${cols}, 1fr); gap: 3mm; }
    .etiqueta { border: 1px dashed #999; padding: 2mm; text-align: center; break-inside: avoid; }
    .etiqueta svg { width: 100%; height: auto; }
    .nombre { font-size: 9pt; font-weight: bold; margin-bottom: 1mm; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .precio { font-size: 11pt; font-weight: bold; }
    @media print { body { padding: 0; } .nota, h1 { display: none; } .etiqueta { border-color: #ccc; } }
</style>
</head>
<body>
<h1>${esc(titulo)}</h1>
<p class="nota">Imprime esta hoja (Ctrl+P), recorta por las líneas punteadas y pega cada etiqueta en su producto.</p>
<div class="hoja">${etiquetas}
</div>
</body>
</html>`;
    return { html, incluidos: validos.length, omitidos: renglones.length - validos.length };
}
