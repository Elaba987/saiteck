// tema.js - Motor de tema: convierte los colores del usuario en variables CSS
//
// El estilo glassmorphism necesita, además de cada color, su versión en canales
// RGB (para las transparencias del vidrio) y un color de texto legible. Todo se
// deriva de los 6 colores configurables, así que el usuario conserva el control
// total de la apariencia sin tener que elegir nada adicional.

export const COLORES_DEFAULT = Object.freeze({
    primario:    '#667eea',
    secundario:  '#764ba2',
    sidebar:     '#2d3748',
    exito:       '#48bb78',
    peligro:     '#f56565',
    advertencia: '#ed8936'
});

const TEXTO_CLARO  = '#ffffff';
const TEXTO_OSCURO = '#1c232f';
const HEX_VALIDO   = /^#[0-9a-f]{6}$/i;

// Por debajo de este contraste el texto blanco deja de leerse y se usa texto
// oscuro. Con los colores predeterminados el texto se mantiene blanco.
const CONTRASTE_MINIMO_BLANCO = 2.2;

/** Completa con los predeterminados cualquier color ausente o inválido. */
export function normalizarColores(colores = {}) {
    return Object.fromEntries(
        Object.entries(COLORES_DEFAULT).map(([nombre, porDefecto]) => {
            const valor = colores?.[nombre];
            return [nombre, HEX_VALIDO.test(valor || '') ? valor.toLowerCase() : porDefecto];
        })
    );
}

export function hexARgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbAHex(rgb) {
    return '#' + rgb.map(c => Math.round(c).toString(16).padStart(2, '0')).join('');
}

/** Mezcla dos colores. peso = 0 devuelve `a`; peso = 1 devuelve `b`. */
export function mezclar(a, b, peso) {
    const [x, y] = [hexARgb(a), hexARgb(b)];
    return rgbAHex(x.map((c, i) => c + (y[i] - c) * peso));
}

function luminancia(hex) {
    const [r, g, b] = hexARgb(hex).map(c => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrasteConBlanco = hex => 1.05 / (luminancia(hex) + 0.05);

/** Color de texto a usar ENCIMA de un fondo (o de un degradado de varios colores). */
export function textoSobre(...fondos) {
    const promedio = fondos.reduce((s, f) => s + contrasteConBlanco(f), 0) / fondos.length;
    return promedio >= CONTRASTE_MINIMO_BLANCO ? TEXTO_CLARO : TEXTO_OSCURO;
}

/** Versión del color oscurecida lo necesario para leerse como texto sobre vidrio claro. */
export function tintaLegible(hex, contrasteObjetivo = 4.5) {
    let color = hex;
    for (let paso = 1; paso <= 20 && contrasteConBlanco(color) < contrasteObjetivo; paso++) {
        color = mezclar(hex, '#000000', paso * 0.05);
    }
    return color;
}

/** Escribe en :root todas las variables derivadas de los colores del usuario. */
export function aplicarTema(colores) {
    const tema = normalizarColores(colores);
    const raiz = document.documentElement.style;

    for (const [nombre, valor] of Object.entries(tema)) {
        raiz.setProperty(`--color-${nombre}`, valor);
        raiz.setProperty(`--color-${nombre}-rgb`, hexARgb(valor).join(', '));
        raiz.setProperty(`--color-on-${nombre}`, textoSobre(valor));
        raiz.setProperty(`--color-${nombre}-ink`, tintaLegible(valor));
    }

    raiz.setProperty('--color-on-brand', textoSobre(tema.primario, tema.secundario));
    // Canales del texto del sidebar: permiten sus fondos translúcidos tanto con
    // un sidebar oscuro como con uno claro elegido por el usuario.
    raiz.setProperty('--color-on-sidebar-rgb', hexARgb(textoSobre(tema.sidebar)).join(', '));

    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', tema.primario);

    return tema;
}

/** Lee una variable CSS del tema (usado por los gráficos en canvas). */
export function leerColor(variable, porDefecto) {
    return getComputedStyle(document.documentElement).getPropertyValue(variable).trim() || porDefecto;
}
