// tema.js - Motor de tema: convierte los colores del usuario en variables CSS
//
// El estilo glassmorphism necesita, además de cada color, su versión en canales
// RGB (para las transparencias del vidrio) y un color de texto legible. Todo se
// deriva de los colores configurables y del interruptor de modo oscuro, así que
// el usuario conserva el control total de la apariencia.
//
// El color del texto NO depende del modo sino del color real de los paneles:
// si el usuario elige paneles oscuros en modo claro, las letras se aclaran.

export const COLORES_DEFAULT = Object.freeze({
    primario:    '#667eea',
    secundario:  '#764ba2',
    sidebar:     '#2d3748',
    exito:       '#48bb78',
    peligro:     '#f56565',
    advertencia: '#ed8936',
    // Paneles: tarjetas, paneles desplegables, ventanas emergentes y listas.
    // Cada modo guarda el suyo para no perder la elección al alternar.
    paneles:       '#ffffff',
    panelesOscuro: '#1e2133'
});

// Colores de texto sobre los paneles, según sean claros u oscuros
const TINTA_OSCURA = '#23213a';
const TINTA_CLARA  = '#eef0fa';
// Base casi negra con la que se atenúa el fondo en modo oscuro
const FONDO_NOCHE  = '#0a0b14';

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

/** Colores válidos más el estado del modo oscuro (apagado si no se ha elegido). */
export function normalizarTema(datos = {}) {
    return { ...normalizarColores(datos), modoOscuro: datos?.modoOscuro === true };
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

/** Relación de contraste WCAG entre dos colores (1 a 21). */
export function contraste(a, b) {
    const [clara, oscura] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
    return (clara + 0.05) / (oscura + 0.05);
}

/** ¿Sobre este fondo se lee mejor el texto claro que el oscuro? */
export function esFondoOscuro(fondo) {
    return contraste(fondo, TINTA_CLARA) > contraste(fondo, TINTA_OSCURA);
}

/**
 * Versión del color que se lee como texto sobre los paneles: se oscurece sobre
 * paneles claros y se aclara sobre paneles oscuros, solo lo necesario.
 */
export function tintaLegible(hex, fondo = '#ffffff', contrasteObjetivo = 4.5) {
    const destino = esFondoOscuro(fondo) ? '#ffffff' : '#000000';
    let color = hex;
    for (let paso = 1; paso <= 20 && contraste(color, fondo) < contrasteObjetivo; paso++) {
        color = mezclar(hex, destino, paso * 0.05);
    }
    return color;
}

/** Variables de superficie y texto que se derivan del color de los paneles. */
function aplicarPaneles(raiz, panel) {
    const oscuro = esFondoOscuro(panel);
    let tinta = oscuro ? TINTA_CLARA : TINTA_OSCURA;
    // Con paneles de tono medio se usa blanco o negro puros y menos transparencia
    const tonoMedio = contraste(panel, tinta) < 7;
    if (tonoMedio) tinta = oscuro ? '#ffffff' : '#000000';

    const [suave, tenue] = tonoMedio ? [0.94, 0.86] : oscuro ? [0.8, 0.66] : [0.74, 0.58];
    const tintaRgb = hexARgb(tinta).join(', ');
    // Capa elevada (subpaneles, campos, filas): un poco más clara que el panel
    const elevado = mezclar(panel, '#ffffff', oscuro ? 0.09 : 0.5);

    raiz.setProperty('--panel', panel);
    raiz.setProperty('--panel-rgb', hexARgb(panel).join(', '));
    raiz.setProperty('--elev-rgb', hexARgb(elevado).join(', '));
    raiz.setProperty('--ink', tinta);
    raiz.setProperty('--ink-rgb', tintaRgb);
    raiz.setProperty('--ink-soft', `rgba(${tintaRgb}, ${suave})`);
    raiz.setProperty('--ink-mute', `rgba(${tintaRgb}, ${tenue})`);
    // Controles nativos (listas de selección, barras de desplazamiento, fechas)
    raiz.setProperty('color-scheme', oscuro ? 'dark' : 'light');
    document.documentElement.dataset.panel = oscuro ? 'oscuro' : 'claro';
}

/** Escribe en :root todas las variables derivadas de la configuración del usuario. */
export function aplicarTema(datos) {
    const tema = normalizarTema(datos);
    const raiz = document.documentElement.style;
    const panel = tema.modoOscuro ? tema.panelesOscuro : tema.paneles;

    aplicarPaneles(raiz, panel);

    const { modoOscuro, paneles, panelesOscuro, ...acentos } = tema;
    for (const [nombre, valor] of Object.entries(acentos)) {
        raiz.setProperty(`--color-${nombre}`, valor);
        raiz.setProperty(`--color-${nombre}-rgb`, hexARgb(valor).join(', '));
        raiz.setProperty(`--color-on-${nombre}`, textoSobre(valor));
        raiz.setProperty(`--color-${nombre}-ink`, tintaLegible(valor, panel));
    }

    // Fondo de la página: el degradado del usuario, atenuado en modo oscuro
    const atenuar = color => (modoOscuro ? mezclar(color, FONDO_NOCHE, 0.74) : color);
    raiz.setProperty('--fondo-a', atenuar(tema.primario));
    raiz.setProperty('--fondo-b', atenuar(tema.secundario));
    document.documentElement.dataset.modo = modoOscuro ? 'oscuro' : 'claro';

    raiz.setProperty('--color-on-brand', textoSobre(tema.primario, tema.secundario));
    // Canales del texto del sidebar: permiten sus fondos translúcidos tanto con
    // un sidebar oscuro como con uno claro elegido por el usuario.
    raiz.setProperty('--color-on-sidebar-rgb', hexARgb(textoSobre(tema.sidebar)).join(', '));

    // El nombre del logo va en claro sobre fondos oscuros y a color sobre claros
    for (const [selector, fondo] of [['.sidebar-logo', tema.sidebar], ['.auth-logo, .profile-logo', panel]]) {
        const archivo = `img/logo_saikiteck${esFondoOscuro(fondo) ? '_claro' : ''}.png`;
        document.querySelectorAll(selector).forEach(img => { img.src = archivo; });
    }

    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', atenuar(tema.primario));

    return tema;
}

/** Lee una variable CSS del tema (usado por los gráficos en canvas). */
export function leerColor(variable, porDefecto) {
    return getComputedStyle(document.documentElement).getPropertyValue(variable).trim() || porDefecto;
}
