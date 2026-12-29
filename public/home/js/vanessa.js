// vanessa.js - Asistente virtual de la página de ventas (sin IA externa)
//
// Cómo funciona:
//  · BASE: preguntas frecuentes (TEMAS) con palabras clave y respuestas.
//  · FICHAS: datos de cada plan, complemento y paquete. Si alguien pregunta
//    "¿cuánto cuesta?" o "¿cuántos usuarios trae?" sin decir de cuál, Vanessa
//    usa el último plan o paquete del que se habló.
//  · Entiende faltas de ortografía (distancia de edición), acentos y sinónimos.
//  · Si no entiende, lo dice y ofrece WhatsApp o correo. Nunca inventa.
//
// Para agregar o cambiar respuestas, edita TEMAS o FICHAS. Todo el texto
// visible está aquí; no hay que tocar el HTML.

(() => {
    // Los planes están en la página principal: si está abierta la tienda, primero regresa.
    function aPlanes(hacer) {
        if (location.hash !== '#tienda') return hacer();
        location.hash = '#planes'; setTimeout(hacer, 120);
    }
    const C = window.SAIKITECK_CONTACTO || { whatsapp: '', whatsappVisible: '', correo: '' };
    const WA_URL = C.whatsapp
        ? `https://wa.me/${C.whatsapp}?text=${encodeURIComponent('Hola, vengo de la página de SaikiTeck y tengo una pregunta.')}`
        : '';
    const CONTACTO_HTML = [
        C.whatsapp && `<a href="${WA_URL}" target="_blank" rel="noopener">WhatsApp ${C.whatsappVisible}</a>`,
        C.correo && `<a href="mailto:${C.correo}">${C.correo}</a>`
    ].filter(Boolean).join(' o ');

    // ------------------------------------------------------------------
    // Texto: normalizar, sinónimos y parecido entre palabras
    // ------------------------------------------------------------------
    const normalizar = (t) => t.toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9ñ$ ]+/g, ' ')
        .replace(/\s+/g, ' ').trim();

    // Palabra que escribe la gente -> palabra que buscamos
    const SINONIMOS = {
        sale: 'precio', cuesta: 'precio', cuestan: 'precio', costo: 'precio', costos: 'precio',
        precios: 'precio', cobran: 'precio', vale: 'precio', valen: 'precio', pago: 'pagar',
        mensualidad: 'precio', tarifa: 'precio', cotizacion: 'precio', cotizar: 'precio', barato: 'precio',
        basic: 'basico', basica: 'basico', sencillo: 'basico', economico: 'basico',
        profesional: 'pro', premium: 'pro', completo: 'completo',
        permanente: 'licencia', vitalicia: 'licencia', vitalicio: 'licencia', unico: 'licencia', perpetua: 'licencia',
        usuarios: 'usuario', empleados: 'usuario', empleado: 'usuario', cajeros: 'usuario', cajero: 'usuario',
        trabajadores: 'usuario', personas: 'usuario', perfiles: 'usuario', perfil: 'usuario', cuentas: 'usuario',
        tarjetas: 'tarjeta', terminal: 'tarjeta', terminales: 'tarjeta', point: 'tarjeta', mercadopago: 'tarjeta',
        debito: 'tarjeta', credito: 'tarjeta', datafono: 'tarjeta',
        paquetes: 'paquete', catalogo: 'paquete', listas: 'paquete', lista: 'paquete',
        productos: 'producto', articulos: 'producto', articulo: 'producto', mercancia: 'producto',
        celular: 'dispositivo', telefono: 'dispositivo', tablet: 'dispositivo', tableta: 'dispositivo',
        computadora: 'dispositivo', compu: 'dispositivo', laptop: 'dispositivo', pc: 'dispositivo', ipad: 'dispositivo',
        android: 'dispositivo', iphone: 'dispositivo', equipo: 'dispositivo', dispositivos: 'dispositivo',
        lector: 'escaner', pistola: 'escaner', escanear: 'escaner', scanner: 'escaner', codigo: 'escaner', barras: 'escaner',
        kilo: 'granel', kilos: 'granel', gramos: 'granel', peso: 'granel', bascula: 'bascula', basculas: 'bascula', pesar: 'granel',
        credito_cliente: 'fiado', fiar: 'fiado', deben: 'fiado', deudas: 'fiado', abonos: 'fiado', apuntar: 'fiado',
        proveedor: 'proveedores', surtir: 'proveedores', pedidos: 'proveedores', pedido: 'proveedores', surtido: 'proveedores',
        internet: 'internet', wifi: 'internet', conexion: 'internet', offline: 'internet', linea: 'internet',
        instalar: 'instalar', descargar: 'instalar', instalacion: 'instalar', app: 'instalar', aplicacion: 'instalar',
        whatsapp: 'contacto', wpp: 'contacto', whats: 'contacto', correo: 'contacto', email: 'contacto', mail: 'contacto',
        llamar: 'contacto', numero: 'contacto', hablar: 'contacto', asesor: 'contacto', humano: 'contacto', vendedor: 'contacto',
        factura: 'factura', facturan: 'factura', facturar: 'factura', cfdi: 'factura', iva: 'factura',
        prueba: 'prueba', gratis: 'prueba', demo: 'prueba', probar: 'prueba', trial: 'prueba',
        cancelar: 'cancelar', baja: 'cancelar', contrato: 'cancelar', plazo: 'cancelar', forzoso: 'cancelar',
        seguro: 'seguridad', segura: 'seguridad', datos: 'seguridad', respaldo: 'seguridad', privacidad: 'seguridad',
        robot: 'ia', bot: 'ia', chatbot: 'ia', ia: 'ia', persona: 'persona',
        cambiar: 'cambiar', subir: 'subir', bajar: 'bajar', plan: 'plan', planes: 'plan', donde: 'donde', consigo: 'consigo', conseguir: 'consigo',
        reporte: 'reportes', ganancia: 'reportes', ganancias: 'reportes', utilidad: 'reportes', estadisticas: 'reportes', graficas: 'reportes',
        mes: 'periodo', meses: 'periodo', semana: 'periodo', semanas: 'periodo', periodos: 'periodo', fechas: 'periodo', compras: 'reportes',
        corte: 'caja', cierre: 'caja', gastos: 'caja', efectivo: 'caja', cambio: 'caja',
        devolucion: 'devoluciones', devolver: 'devoluciones', regresar: 'devoluciones',
        diferencia: 'comparar', diferencias: 'comparar', comparar: 'comparar', comparativa: 'comparar', versus: 'comparar', vs: 'comparar',
        recomiendas: 'recomendar', recomienda: 'recomendar', conviene: 'recomendar', cual: 'cual', mejor: 'recomendar', elegir: 'recomendar',
        empezar: 'empezar', comenzar: 'empezar', contratar: 'empezar', comprar: 'empezar', adquirir: 'empezar', registrar: 'empezar', registro: 'empezar',
        soporte: 'soporte', ayuda: 'soporte', actualizaciones: 'soporte', actualizacion: 'soporte', versiones: 'soporte',
        renovacion: 'renovar', renovar: 'renovar', anual: 'anual', ano: 'anual', anio: 'anual',
        hola: 'saludo', buenas: 'saludo', buenos: 'saludo', hey: 'saludo', saludos: 'saludo', que_tal: 'saludo',
        auditoria: 'auditoria', auditar: 'auditoria', bitacora: 'auditoria', historial: 'auditoria', movimientos: 'auditoria', robo: 'auditoria', robos: 'auditoria', roban: 'auditoria', vigilar: 'auditoria', supervisar: 'auditoria',
        gracias: 'gracias', grax: 'gracias', thanks: 'gracias',
        incluye: 'incluye', trae: 'incluye', tiene: 'incluye', viene: 'incluye', ofrece: 'incluye', contiene: 'incluye',
        colores: 'personalizar', color: 'personalizar', logo: 'personalizar', personalizar: 'personalizar',
        inventario: 'inventario', stock: 'inventario', existencias: 'inventario', agotado: 'inventario', agotarse: 'inventario',
        ticket: 'ticket', tickets: 'ticket', recibo: 'ticket', nota: 'ticket', imprimir: 'impresora', impresora: 'impresora', impresoras: 'impresora', miniprinter: 'impresora',
        sucursales: 'sucursales', sucursal: 'sucursales', tiendas: 'sucursales', negocios: 'sucursales'
    };

    const ESPECIALES = { 'que tal': 'saludo', 'mercado pago': 'tarjeta', 'a credito': 'fiado', 'sin internet': 'internet',
        'usuario extra': 'extra', 'usuario adicional': 'extra', 'usuarios extra': 'extra', 'usuarios adicionales': 'extra',
        'mas usuarios': 'extra', 'pago unico': 'licencia', 'un solo pago': 'licencia', 'una sola vez': 'licencia',
        'plan anual': 'anual', 'codigo de barras': 'escaner', 'punto de venta': 'pos', 'inteligencia artificial': 'ia', 'quien hizo': 'auditoria',
        'sin inventario': 'sininventario', 'sin llevar inventario': 'sininventario', 'sin llevar el inventario': 'sininventario', 'no llevo inventario': 'sininventario', 'no manejo inventario': 'sininventario',
        'no quiero inventario': 'sininventario', 'no quiero llevar inventario': 'sininventario', 'apagar el inventario': 'sininventario', 'apagar inventario': 'sininventario', 'desactivar el inventario': 'sininventario', 'quitar el inventario': 'sininventario', 'sin stock': 'sininventario',
        'ganancia neta': 'neta', 'utilidad neta': 'neta', 'ganancia real': 'neta', 'sin movimiento': 'quieto', 'sin movimientos': 'quieto', 'no se venden': 'quieto', 'no se vende': 'quieto',
        'no se mueven': 'quieto', 'no se mueve': 'quieto', 'no se han vendido': 'quieto', 'dinero detenido': 'quieto', 'no estoy': 'auditoria' };

    function distancia(a, b) {
        if (Math.abs(a.length - b.length) > 2) return 9;
        const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
        for (let j = 1; j <= b.length; j++) d[0][j] = j;
        for (let i = 1; i <= a.length; i++) {
            for (let j = 1; j <= b.length; j++) {
                const c = a[i - 1] === b[j - 1] ? 0 : 1;
                d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
                if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
            }
        }
        return d[a.length][b.length];
    }

    const VOCABULARIO = new Set([...Object.keys(SINONIMOS), ...Object.values(SINONIMOS)]);

    // Corrige una palabra contra el vocabulario si se parece lo suficiente
    function corregir(p) {
        if (VOCABULARIO.has(p) || p.length < 5) return p;
        const tope = p.length >= 7 ? 2 : 1;
        let mejor = p, mejorD = tope + 1;
        for (const v of VOCABULARIO) {
            if (v.length < 4) continue;
            const dd = distancia(p, v);
            if (dd < mejorD) { mejor = v; mejorD = dd; }
        }
        return mejor;
    }

    function conceptos(texto) {
        let t = ' ' + normalizar(texto) + ' ';
        const set = new Set();
        for (const [frase, c] of Object.entries(ESPECIALES)) {
            if (t.includes(' ' + frase + ' ')) { set.add(c); t = t.replace(' ' + frase + ' ', ' '); }
        }
        for (const p of t.trim().split(' ')) {
            if (!p) continue;
            const w = corregir(p);
            set.add(SINONIMOS[w] || w);
            const num = p.match(/^\d+$/);
            if (num) set.add('#' + p);
        }
        return set;
    }

    // ------------------------------------------------------------------
    // FICHAS: planes, complementos y paquetes (solo datos publicados)
    // ------------------------------------------------------------------
    const FICHAS = {
        basico: {
            nombre: 'plan Básico',
            precio: 'El plan Básico cuesta <b>$169 al mes</b>, con IVA incluido. Si quieres cobrar con tarjeta, le agregas Mercado Pago Point por $89 al mes más.',
            usuarios: 'El plan Básico incluye al administrador y <b>1 usuario adicional</b>. Si necesitas más, cada usuario extra cuesta $49 al mes.',
            incluye: 'El <b>Básico ($169/mes)</b> trae ventas y caja, devoluciones, inventario con venta por pieza y a granel, clientes y fiado, el tablero del día, el reporte de ventas y tickets, y 1 usuario adicional. No incluye proveedores, pedidos ni reportes avanzados.',
            tarjeta: 'En el Básico el cobro con tarjeta es un complemento de <b>$89 al mes</b>. Con eso cobras en una terminal Mercado Pago Point desde SaikiTeck.',
            chips: ['¿Qué trae el Pro?', 'Cobrar con tarjeta', 'Quiero contratar']
        },
        pro: {
            nombre: 'plan Pro',
            precio: 'El plan Pro cuesta <b>$379 al mes</b>, con IVA incluido, y ya incluye el cobro con tarjeta con Mercado Pago Point.',
            usuarios: 'El plan Pro incluye al administrador y <b>3 usuarios adicionales</b>. Cada usuario extra cuesta $49 al mes.',
            incluye: 'El <b>Pro ($379/mes)</b> trae todo lo del Básico, más el cobro con tarjeta incluido, proveedores y agenda de visitas, pedidos a proveedores, reportes avanzados de ganancias, compras y flujo de dinero, auditoría de movimientos, y 3 usuarios adicionales.',
            tarjeta: 'Sí, el Pro ya incluye el cobro con tarjeta en terminales Mercado Pago Point, sin costo extra en SaikiTeck.',
            chips: ['¿Y la licencia permanente?', '¿Cuántos usuarios trae?', 'Quiero contratar']
        },
        licencia: {
            nombre: 'licencia permanente',
            precio: 'La licencia permanente cuesta <b>$6,990 en un solo pago</b>, con IVA incluido. No pagas mensualidades.',
            usuarios: 'La licencia incluye al administrador y <b>5 usuarios adicionales</b>: los 3 del Pro y 2 de regalo. Si necesitas más, cada usuario extra cuesta $490 en un solo pago.',
            incluye: 'La <b>licencia permanente ($6,990, pago único con IVA)</b> trae todo lo del Pro con Mercado Pago incluido, 5 usuarios adicionales, el paquete de productos Completo de 500 productos y soporte y actualizaciones durante el primer año. Después la renovación es opcional, de $650 al año, y sin ella sigues usando la versión que tienes. Es para un solo negocio.',
            tarjeta: 'Sí, la licencia permanente incluye el cobro con tarjeta con Mercado Pago Point.',
            chips: ['¿Qué pasa después del primer año?', '¿Qué es el paquete Completo?', 'Quiero contratar']
        },
        arranque: {
            nombre: 'paquete Arranque',
            precio: 'El paquete <b>Arranque</b> cuesta <b>$125 en un solo pago</b> y trae 100 productos.',
            incluye: 'El <b>Arranque</b> trae <b>100 productos</b> básicos de cualquier tienda, con código de barras y precio de venta sugerido, por $125 en un solo pago. Puedes editarlos antes de cargarlos.',
            chips: ['¿Y el paquete Tienda?', '¿Cómo se usa la clave?', 'Quiero contratar']
        },
        tienda: {
            nombre: 'paquete Tienda',
            precio: 'El paquete <b>Tienda</b> cuesta <b>$250 en un solo pago</b> y trae 250 productos.',
            incluye: 'El <b>Tienda</b> trae <b>250 productos</b>, un surtido amplio para tiendas de barrio, con código de barras y precio de venta sugerido, por $250 en un solo pago.',
            chips: ['¿Y el paquete Completo?', '¿Cómo se usa la clave?', 'Quiero contratar']
        },
        completo: {
            nombre: 'paquete Completo',
            precio: 'El paquete <b>Completo</b> cuesta <b>$350 en un solo pago</b> y trae 500 productos. Es gratis con la licencia permanente.',
            incluye: 'El <b>Completo</b> trae <b>500 productos</b> con código de barras y precio de venta sugerido, y te ayudamos con la configuración inicial de tu cuenta. Cuesta $350 en un solo pago y es gratis con la licencia permanente.',
            chips: ['¿Qué trae la licencia?', '¿Cómo se usa la clave?', 'Quiero contratar']
        },
        extra: {
            nombre: 'usuario adicional',
            precio: 'Cada <b>usuario adicional</b> cuesta <b>$49 al mes</b> en los planes Básico y Pro, y $490 en un solo pago con la licencia permanente.',
            incluye: 'Un <b>usuario adicional</b> es otra persona de tu equipo con su propio NIP y los permisos que tú le des. Cuesta $49 al mes en Básico o Pro, o $490 en un solo pago con la licencia.',
            chips: ['¿Cuántos usuarios trae cada plan?', 'Quiero contratar']
        },
        tarjeta: {
            nombre: 'cobro con tarjeta',
            precio: 'El cobro con tarjeta viene <b>incluido en el Pro y en la licencia</b>. En el Básico es un complemento de <b>$89 al mes</b>. La terminal Mercado Pago Point se compra aparte, y sus comisiones las cobra Mercado Pago.',
            incluye: 'Con el cobro con tarjeta, SaikiTeck manda el cobro a tu terminal <b>Mercado Pago Point</b> y ves en pantalla cuando se aprueba. El dinero llega directo a tu propia cuenta de Mercado Pago. Viene incluido en Pro y licencia; en Básico cuesta $89 al mes.',
            chips: ['¿Dónde consigo la terminal?', '¿Qué trae el Pro?']
        }
    };
    const ENTIDADES = ['arranque', 'tienda', 'completo', 'licencia', 'basico', 'pro', 'extra', 'tarjeta'];
    const ATRIBUTOS = { precio: 'precio', usuario: 'usuarios', incluye: 'incluye', tarjeta: 'tarjeta' };

    // ------------------------------------------------------------------
    // TEMAS: preguntas frecuentes. claves = conceptos que deben aparecer
    // (todos los de un grupo), peso = desempate.
    // ------------------------------------------------------------------
    const TEMAS = [
        { id: 'saludo', claves: [['saludo']], peso: 0.5, r: [
            '¡Hola! 😊 Soy Vanessa. Te ayudo con precios, planes, cobro con tarjeta, paquetes de productos o cómo empezar. ¿Qué te gustaría saber?',
            '¡Hola! ¿En qué te ayudo? Puedo contarte de los planes, la licencia permanente o los paquetes de productos.'],
          chips: ['¿Cuánto cuesta?', '¿Qué plan me conviene?', '¿Qué hace SaikiTeck?'] },
        { id: 'gracias', claves: [['gracias']], peso: 0.5, r: [
            '¡Con gusto! Si te queda alguna duda, aquí sigo. 😊',
            '¡A ti! Cuando quieras empezar, escríbenos y te ayudamos.'],
          chips: ['Quiero contratar', '¿Qué plan me conviene?'] },
        { id: 'precios', claves: [['precio']], peso: 1, r: [
            'Estos son los precios (planes y licencia con IVA incluido):<br>• <b>Básico:</b> $169 al mes<br>• <b>Pro:</b> $379 al mes (incluye cobro con tarjeta)<br>• <b>Licencia permanente:</b> $6,990 en un solo pago<br>Complementos: usuario extra $49 al mes y cobro con tarjeta para Básico $89 al mes.'],
          chips: ['¿Qué plan me conviene?', '¿Qué trae el Básico?', '¿Qué trae el Pro?'] },
        { id: 'comparar', claves: [['comparar'], ['basico', 'pro'], ['cual', 'plan']], peso: 1.2, r: [
            'La diferencia principal: el <b>Básico ($169/mes)</b> cubre ventas, caja, inventario, fiado y el reporte de ventas, con 1 usuario adicional. El <b>Pro ($379/mes)</b> suma cobro con tarjeta incluido, proveedores y pedidos, reportes avanzados de ganancias y 3 usuarios adicionales. La <b>licencia</b> es todo el Pro en un solo pago de $6,990, con 5 usuarios adicionales.'],
          chips: ['¿Qué plan me conviene?', 'Ver la comparativa'] },
        { id: 'recomendar', claves: [['recomendar'], ['cual', 'conviene']], peso: 1.3, accion: 'recomendar' },
        { id: 'que_es', claves: [['que', 'saikiteck'], ['pos'], ['que', 'hace'], ['para', 'que', 'sirve'], ['funciones'], ['como', 'funciona']], peso: 0.9, r: [
            'SaikiTeck es un punto de venta e inventario para tiendas pequeñas y medianas. Con él cobras rápido con lector o cámara, controlas tu inventario, llevas el fiado de tus clientes, haces tu corte de caja y ves cuánto ganaste, desde el celular, la tableta o la computadora.'],
          chips: ['¿Cuánto cuesta?', '¿Necesito instalar algo?', '¿Funciona con mi lector?'] },
        { id: 'empezar', claves: [['empezar'], ['quiero', 'contratar'], ['como', 'empiezo']], peso: 1.1, accion: 'contacto', r: [
            '¡Qué gusto! Empezar es fácil: 1) nos escribes, 2) activamos tu cuenta y 3) registras tus productos, a mano o con un paquete de productos. Escríbenos por {contacto} o llena el formulario de contacto.'] },
        { id: 'contacto', claves: [['contacto']], peso: 1, accion: 'contacto', r: [
            'Puedes escribirnos por {contacto}. También puedes dejar tus datos en el formulario de contacto y te respondemos.'] },
        { id: 'dispositivos', claves: [['dispositivo'], ['instalar']], peso: 1, r: [
            'No necesitas instalar nada ni comprar equipo especial. SaikiTeck se abre desde el navegador de tu celular, tableta o computadora, y si quieres lo puedes instalar como app en la pantalla de inicio.'],
          chips: ['¿Funciona con mi lector?', '¿Funciona sin internet?'] },
        { id: 'escaner', claves: [['escaner']], peso: 1, r: [
            'Sí. La pantalla de ventas recibe el código en cuanto lo escaneas con un lector de código de barras. Si no tienes lector, usa la cámara de tu celular o tableta: se queda abierta y va sumando un producto tras otro hasta que la cierras.'],
          chips: ['¿Puedo vender por kilo?', '¿Cuánto cuesta?'] },
        { id: 'impresora', claves: [['impresora']], peso: 1.3, r: [
            'La impresora de tickets todavía no está lista en SaikiTeck, la estamos preparando. Por ahora cada venta genera su ticket en pantalla y lo puedes consultar en el historial.'],
          chips: ['Ir a la tienda'] },
        { id: 'bascula', claves: [['bascula']], peso: 1.3, r: [
            'Puedes usar la báscula que ya tienes, no necesita conectarse. Pesas el producto, escribes los gramos en SaikiTeck y él calcula el importe. Si te falta una, está en la Tienda SaikiTeck.'],
          chips: ['Ir a la tienda'] },
        { id: 'granel', claves: [['granel']], peso: 1, r: [
            'Sí. Escribe los gramos o el importe que pide el cliente y SaikiTeck calcula el otro valor con el precio por kilo, descontando lo correcto de tu inventario.'] },
        { id: 'fiado', claves: [['fiado']], peso: 1, r: [
            'Sí, en todos los planes. Cada cliente tiene su cuenta con lo que se llevó, lo que abonó y lo que debe, sin libretas ni diferencias.'] },
        { id: 'caja', claves: [['caja']], peso: 0.9, r: [
            'SaikiTeck calcula el cambio al instante, tiene botón de "Pago exacto" y te deja hacer apertura y corte de caja con tus gastos registrados. Viene en todos los planes.'] },
        { id: 'devoluciones', claves: [['devoluciones']], peso: 1, r: [
            'Sí, las devoluciones se hacen en pocos pasos y el inventario se ajusta solo. Vienen en todos los planes.'] },
        { id: 'sin_inventario', claves: [['sininventario']], peso: 1.8, r: [
            'Sí, en <b>todos los planes</b>. El administrador apaga "Llevar inventario" en Configuración y vendes solo con tu lista de productos y precios. Tus ventas, caja y ganancias siguen igual; dejas de ver existencias, avisos de lo que falta y productos sin movimiento. Al encenderlo de nuevo eliges entre recuperar tus cantidades anteriores o empezar en ceros.'],
          chips: ['Inventario', '¿Qué plan me conviene?'] },
        { id: 'inventario', claves: [['inventario']], peso: 0.9, r: [
            'Das de alta tus productos con precio de compra y de venta, y el inventario se descuenta solo con cada venta. Además te avisa cuando algo está por agotarse.'],
          chips: ['¿Puedo vender sin inventario?', '¿Tengo que capturar todo a mano?', '¿Puedo vender por kilo?'] },
        { id: 'proveedores', claves: [['proveedores']], peso: 1, r: [
            'Los proveedores vienen en el <b>plan Pro</b> y en la licencia: catálogo de proveedores, agenda de visitas y pedidos desde tu lista frecuente. El Básico no los incluye.'],
          chips: ['¿Qué trae el Pro?', '¿Cuánto cuesta el Pro?'] },
        { id: 'reportes', claves: [['reportes']], peso: 1, r: [
            'Todos los planes traen el tablero del día, el reporte de ventas con tu ganancia neta y su comparación con otro periodo, los tickets y la descarga a Excel. El <b>Pro</b> y la licencia suman gráficas, los productos más vendidos, los que no se mueven, compras a proveedores, entradas y salidas de dinero y el resumen del día para mandarlo por WhatsApp.'],
          chips: ['¿Puedo comparar un mes con otro?', '¿Qué es la auditoría?', '¿Qué trae el Pro?'] },
        { id: 'periodos', claves: [['comparar', 'periodo'], ['comparar', 'reportes'], ['comparar', 'neta'], ['comparar', 'venta'], ['comparar', 'ventas']], peso: 1.3, r: [
            'Sí. En Reportes pones un día, una semana, un mes, un año o las fechas que elijas junto a otro periodo igual, y ves cuánto subiste o bajaste. La comparación de ventas viene en <b>todos los planes</b>; la de compras y la de entradas y salidas, en el <b>Pro</b> y la licencia.'],
          chips: ['¿Qué es la ganancia neta?', '¿Qué productos no se venden?'] },
        { id: 'neta', claves: [['neta']], peso: 1.3, r: [
            'La ganancia neta es lo que te queda después de restar a tus ventas el costo de lo vendido, los gastos y las mermas que registraste. Viene en <b>todos los planes</b> y solo la ve quien tiene permiso de ver costos.'],
          chips: ['¿Puedo comparar un mes con otro?', '¿Qué trae el Pro?'] },
        { id: 'quieto', claves: [['quieto']], peso: 1.6, r: [
            'SaikiTeck te muestra los productos con existencias que no vendiste en el periodo y cuánto dinero tienes detenido en cada uno. Revisa hasta 45 días atrás. Viene en el <b>Pro</b> y en la licencia.'],
          chips: ['¿Qué trae el Pro?', '¿Puedo comparar un mes con otro?'] },
        { id: 'auditoria', claves: [['auditoria']], peso: 1.3, r: [
            'La auditoría guarda quién hizo qué y a qué hora: ventas, devoluciones, cambios de precio, mermas, retiros, cortes de caja y entradas al sistema. Puedes buscar por fecha, persona o tipo de movimiento y descargarla para Excel. Viene en el <b>Pro</b> y en la licencia.'],
          chips: ['¿Qué trae el Pro?', '¿Cada empleado tiene su acceso?'] },
        { id: 'ticket', claves: [['ticket']], peso: 0.9, r: [
            'Cada venta genera su ticket con folio, productos, forma de pago y quién atendió, y puedes consultar el historial de tickets.'] },
        { id: 'seguridad', claves: [['seguridad']], peso: 1, r: [
            'Tu información se guarda en la nube: si se descompone tu equipo, entras desde otro y todo sigue ahí. La ven tú y las personas a las que des acceso, y cada empleado entra con su propio NIP y ve solo lo que tú le permites. El administrador de SaikiTeck tiene acceso técnico y solo lo usa para darte soporte cuando lo pides, corregir fallas o atender un problema de seguridad. Lee el <a href="aviso-de-privacidad.html">aviso de privacidad</a>.'] },
        { id: 'internet', claves: [['internet']], peso: 1, r: [
            'Sí, puedes <b>seguir vendiendo sin internet</b> en el equipo donde ya habías entrado: las ventas se guardan ahí y se sincronizan solas al volver la conexión. Necesitas internet para entrar por primera vez, ver los cambios de otros dispositivos y cobrar con tarjeta.'] },
        { id: 'usuarios_general', claves: [['usuario']], peso: 0.8, r: [
            'Cada persona entra con su propio NIP de 4 dígitos y tú decides qué puede ver, crear o borrar. Usuarios adicionales al administrador: Básico 1, Pro 3 y licencia 5. ¿Necesitas más? $49 al mes cada uno ($490 en pago único con la licencia).'],
          chips: ['¿Qué plan me conviene?'] },
        { id: 'paquetes', claves: [['paquete'], ['capturar'], ['mano']], peso: 1, r: [
            'Con un <b>paquete de productos</b> no capturas producto por producto: recibes una clave de un solo uso que carga productos comunes a tu SaikiTeck, con código de barras y precio sugerido. Hay tres:<br>• <b>Arranque:</b> 100 productos, $125<br>• <b>Tienda:</b> 250 productos, $250<br>• <b>Completo:</b> 500 productos, $350 (gratis con la licencia)<br>Todos son pago único.'],
          chips: ['¿Cómo se usa la clave?', '¿Puedo editar los productos?'] },
        { id: 'clave', claves: [['clave'], ['como', 'usa']], peso: 0.9, r: [
            'Es muy sencillo: compras tu paquete, recibes una clave de un solo uso, la escribes en SaikiTeck, revisas la lista y la cargas. Antes de cargarlos puedes ajustar los productos a tu tienda.'] },
        { id: 'editar', claves: [['editar'], ['modificar'], ['cambiar', 'precio']], peso: 0.8, r: [
            'Sí. Puedes revisar y ajustar los productos del paquete antes de cargarlos, y después editarlos cuando quieras desde tu inventario.'] },
        { id: 'renovar', claves: [['renovar'], ['despues', 'primer'], ['primer', 'anual']], peso: 1.1, r: [
            'La licencia incluye soporte y actualizaciones el primer año. Después puedes renovarlos por <b>$650 al año</b>, o no renovar y seguir usando tu sistema en la versión que tienes, sin funciones nuevas.'] },
        { id: 'soporte', claves: [['soporte']], peso: 0.9, r: [
            'Hablas directo con el equipo que desarrolla SaikiTeck. Escríbenos por {contacto} y te ayudamos.'] },
        { id: 'cambiar_plan', claves: [['cambiar', 'plan'], ['subir', 'plan'], ['bajar', 'plan']], peso: 1.1, r: [
            'Sí, puedes subir al Pro cuando lo necesites. Si regresas al Básico, tu información se conserva y los usuarios que pasen del límite solo quedan en pausa, no se borran.'] },
        { id: 'terminal', claves: [['donde', 'tarjeta'], ['empezar', 'tarjeta'], ['consigo']], peso: 1.2, r: [
            'La terminal Point Smart 2 la puedes pedir en la Tienda SaikiTeck, que la vende como representante independiente, o comprarla directamente con Mercado Pago. Después la vinculas a tu cuenta de Mercado Pago y SaikiTeck le manda los cobros. Las comisiones por cobro las cobra Mercado Pago.'] },
        { id: 'personalizar', claves: [['personalizar']], peso: 0.9, r: [
            'Puedes poner los colores de tu negocio en el sistema, y se ven igual en todos tus dispositivos.'] },
        { id: 'anual', claves: [['anual']], peso: 0.8, accion: 'contacto', r: [
            'Por ahora los planes Básico y Pro se pagan cada mes, sin plazo forzoso. Si prefieres pagar una sola vez, está la <b>licencia permanente</b>. Cualquier duda, escríbenos por {contacto}.'] },
        // Lo que no está confirmado públicamente: siempre a contacto, sin inventar
        { id: 'factura', claves: [['factura']], peso: 1, accion: 'contacto', r: [
            'Sobre facturación e IVA te contestamos directo para darte el dato exacto. Escríbenos por {contacto}. Por ahora te puedo decir que los precios de los planes y de la licencia ya incluyen IVA.'] },
        { id: 'prueba', claves: [['prueba']], peso: 1, accion: 'contacto', r: [
            'Tienes <b>15 días de prueba gratis</b>, sin tarjeta y sin cargos automáticos. Al terminar, eliges un plan para seguir. Escríbenos por {contacto} y te creamos tu cuenta.'] },
        { id: 'cancelar', claves: [['cancelar']], peso: 1, accion: 'contacto', r: [
            'No hay plazo forzoso: cancelas cuando quieras escribiéndonos por {contacto}. Si pides tu reembolso dentro de los 7 días siguientes a tu pago, te lo devolvemos completo. Lee los <a href="terminos-y-condiciones.html">términos y condiciones</a>.'] },
        { id: 'pagar', claves: [['pagar'], ['forma', 'pago'], ['metodo', 'pago']], peso: 0.8, accion: 'contacto', r: [
            'Para las formas de pago de tu plan escríbenos por {contacto} y te damos los datos.'] },
        { id: 'sucursales', claves: [['sucursales']], peso: 1, accion: 'contacto', r: [
            'Cada plan es para un negocio. Si tienes varias tiendas, escríbenos por {contacto} y vemos la mejor opción para ti.'] },
        { id: 'ia', claves: [['ia'], ['eres', 'persona']], peso: 1.2, r: [
            'Soy la asistente virtual de SaikiTeck: contesto las dudas más comunes al momento. Si quieres hablar con una persona, escríbenos por {contacto}.'] }
    ];

    // ------------------------------------------------------------------
    // Motor
    // ------------------------------------------------------------------
    const ctx = { entidad: null, ultimo: null, recomendando: null };
    const usadas = {};

    function elegir(id, lista) {
        if (lista.length === 1) return lista[0];
        const prev = usadas[id];
        let i; do { i = Math.floor(Math.random() * lista.length); } while (i === prev);
        usadas[id] = i; return lista[i];
    }
    const conContacto = (t) => t.replace('{contacto}', CONTACTO_HTML || 'el formulario de contacto');

    function puntuar(tema, cs) {
        let mejor = 0;
        for (const grupo of tema.claves) {
            if (grupo.every(k => cs.has(k))) mejor = Math.max(mejor, grupo.length);
        }
        return mejor ? mejor * tema.peso : 0;
    }

    function responder(texto) {
        const cs = conceptos(texto);

        // Flujo de recomendación en curso
        if (ctx.recomendando) {
            const r = pasoRecomendacion(texto, cs);
            if (r) return r;
        }

        const entidades = ENTIDADES.filter(e => cs.has(e));
        const atributo = Object.keys(ATRIBUTOS).find(a => cs.has(a));
        // Preguntas cortas de seguimiento ("¿y cuántos usuarios?", "¿cuánto cuesta?")
        const corta = normalizar(texto).split(' ').length <= 6;

        // Ficha: entidad explícita + atributo, o atributo con entidad del contexto
        let entidad = entidades.find(e => e !== 'tarjeta') || (entidades.length ? entidades[0] : null);
        if (entidad === 'tarjeta' && atributo === 'tarjeta') entidad = null;
        if (entidad && !atributo && !(cs.has('comparar'))) {
            if (entidades.length === 1 || cs.has('incluye')) {
                ctx.entidad = entidad;
                return ficha(entidad, 'incluye');
            }
        }
        if (entidad && atributo && entidades.length === 1) {
            ctx.entidad = entidad;
            return ficha(entidad, ATRIBUTOS[atributo]);
        }
        // Temas
        let mejor = null, puntos = 0;
        for (const t of TEMAS) {
            const p = puntuar(t, cs);
            if (p > puntos) { mejor = t; puntos = p; }
        }
        const temaGenerico = !mejor || ['precios', 'usuarios_general'].includes(mejor.id);
        const seguimiento = cs.has('y') || cs.has('ese') || cs.has('esa') || cs.has('eso');
        if (!entidad && atributo && atributo !== 'tarjeta' && ctx.entidad && corta && temaGenerico
            && (seguimiento || atributo !== 'precio')) {
            return ficha(ctx.entidad, ATRIBUTOS[atributo]);
        }
        if (!entidad && atributo === 'tarjeta' && (!mejor || mejor.id !== 'terminal')) {
            if (seguimiento && ctx.entidad && FICHAS[ctx.entidad].tarjeta) return ficha(ctx.entidad, 'tarjeta');
            ctx.entidad = 'tarjeta';
            return ficha('tarjeta', cs.has('precio') ? 'precio' : 'incluye');
        }
        if (mejor) {
            ctx.ultimo = mejor.id;
            if (mejor.accion === 'recomendar') return iniciarRecomendacion();
            return {
                html: conContacto(elegir(mejor.id, mejor.r)),
                chips: mejor.chips || (mejor.accion === 'contacto' ? [] : ['¿Cuánto cuesta?', '¿Qué plan me conviene?']),
                contacto: mejor.accion === 'contacto'
            };
        }
        return noEntendi();
    }

    function ficha(id, atributo) {
        const f = FICHAS[id];
        const html = f[atributo] || f.incluye || f.precio;
        return { html, chips: f.chips || [] };
    }

    let fallos = 0;
    function noEntendi() {
        fallos++;
        const base = fallos > 1
            ? 'Esa no me la sé todavía. Para no darte un dato equivocado, mejor escríbenos por {contacto} y te contesta una persona.'
            : 'Perdón, no entendí bien tu pregunta. ¿Me la escribes de otra forma? También puedo ayudarte con alguno de estos temas:';
        return { html: conContacto(base), chips: ['Precios', 'Planes', 'Cobrar con tarjeta', 'Paquetes de productos'], contacto: fallos > 1 };
    }

    // Recomendación de plan en 3 preguntas
    function iniciarRecomendacion() {
        ctx.recomendando = { paso: 1 };
        return { html: '¡Te ayudo a elegir! Primero: ¿cuántas personas, además de ti, van a cobrar o usar SaikiTeck?', chips: ['Solo yo', '1 persona', '2 o 3', 'Más de 3'] };
    }
    const SI = (t, cs) => cs.has('si') || cs.has('claro') || cs.has('obvio') || /\bsi\b/.test(normalizar(t));
    const NO = (cs) => cs.has('no') || cs.has('nel') || cs.has('nop');

    function pasoRecomendacion(texto, cs) {
        const r = ctx.recomendando;
        const t = normalizar(texto);
        if (r.paso === 1) {
            let n = null;
            if (/solo yo|nadie|ninguno|ninguna|^0$|^yo$/.test(t)) n = 0;
            else if (/mas de 3|mas de tres|muchos|varios/.test(t)) n = 4;
            else if (/2 o 3|dos o tres/.test(t)) n = 3;
            else { const m = t.match(/\d+/); if (m) n = +m[0]; else if (/\buna?\b|\buno\b/.test(t)) n = 1; else if (/\bdos\b/.test(t)) n = 2; else if (/\btres\b/.test(t)) n = 3; }
            if (n === null) return null;
            r.usuarios = n; r.paso = 2;
            return { html: 'Perfecto. ¿Quieres <b>cobrar con tarjeta</b> en tu negocio?', chips: ['Sí', 'No'] };
        }
        if (r.paso === 2) {
            if (!SI(texto, cs) && !NO(cs)) return null;
            r.tarjeta = SI(texto, cs); r.paso = 3;
            return { html: '¿Te interesa controlar a tus <b>proveedores</b>, sus visitas y tus pedidos, y ver reportes de ganancias?', chips: ['Sí', 'No'] };
        }
        if (r.paso === 3) {
            if (!SI(texto, cs) && !NO(cs)) return null;
            r.proveedores = SI(texto, cs);
            ctx.recomendando = null;
            return recomendacion(r);
        }
        return null;
    }

    function recomendacion(r) {
        let html, plan;
        if (r.proveedores || r.usuarios >= 2) {
            plan = 'pro';
            const extra = Math.max(0, r.usuarios - 3);
            html = `Te recomiendo el <b>plan Pro</b> ($379 al mes). Incluye cobro con tarjeta, proveedores, pedidos y reportes avanzados, y 3 usuarios adicionales.`;
            if (extra) html += ` Para tu equipo sumarías ${extra} usuario${extra > 1 ? 's' : ''} extra a $49 al mes cada uno.`;
            html += ' Si prefieres no pagar mensualidad, la <b>licencia permanente</b> trae todo eso por $6,990 en un solo pago, con 5 usuarios adicionales.';
        } else {
            plan = 'basico';
            html = r.tarjeta
                ? 'Te recomiendo el <b>plan Básico</b> con el complemento de cobro con tarjeta: $169 + $89 = <b>$258 al mes</b>. Trae ventas, caja, inventario, fiado y 1 usuario adicional.'
                : 'Te recomiendo el <b>plan Básico</b> ($169 al mes). Trae ventas, caja, devoluciones, inventario, fiado, el reporte de ventas y 1 usuario adicional.';
            if (r.usuarios > 1) html += ` Como son ${r.usuarios}, sumarías ${r.usuarios - 1} usuario extra a $49 al mes.`;
        }
        ctx.entidad = plan;
        const detail = { plan, usuarios: r.usuarios, tarjeta: r.tarjeta };
        aPlanes(() => window.dispatchEvent(new CustomEvent('saikiteck:recomendacion', { detail })));
        return { html: html + ' Ya te dejé el presupuesto armado en la página.', chips: ['Quiero contratar', plan === 'pro' ? '¿Qué trae la licencia?' : '¿Qué trae el Pro?'] };
    }

    // ------------------------------------------------------------------
    // Interfaz
    // ------------------------------------------------------------------
    const raiz = document.getElementById('vanessa');
    const toggle = document.getElementById('vanessaToggle');
    const cuerpo = document.getElementById('vanessaBody');
    const form = document.getElementById('vanessaForm');
    const input = document.getElementById('vanessaInput');
    if (!raiz || !cuerpo || !form) return;

    let iniciado = false;
    function abrir(abierto) {
        raiz.classList.toggle('open', abierto);
        toggle.setAttribute('aria-expanded', abierto);
        if (abierto) {
            if (!iniciado) {
                iniciado = true;
                agregarVanessa({
                    html: '¡Hola! Soy Vanessa, la asistente virtual de SaikiTeck. 😊 Pregúntame lo que quieras sobre precios, planes, cobro con tarjeta o paquetes de productos.',
                    chips: ['¿Cuánto cuesta?', '¿Qué plan me conviene?', '¿Qué hace SaikiTeck?']
                });
            }
            if (matchMedia('(pointer: fine)').matches) setTimeout(() => input.focus(), 250); // en celular no abre el teclado solo
        }
    }
    toggle.addEventListener('click', () => abrir(!raiz.classList.contains('open')));
    document.getElementById('vanessaClose').addEventListener('click', () => abrir(false));

    // Botones de la página que abren el chat
    document.getElementById('pideAyuda')?.addEventListener('click', () => { abrir(true); enviar('¿Qué plan me conviene?'); });
    document.getElementById('pregunta')?.addEventListener('click', () => abrir(true));
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && raiz.classList.contains('open')) { abrir(false); toggle.focus(); } });

    const bajar = () => { cuerpo.scrollTop = cuerpo.scrollHeight; };

    function agregarUsuario(texto) {
        const d = document.createElement('div');
        d.className = 'vanessa-msg yo';
        d.textContent = texto;
        cuerpo.appendChild(d); bajar();
    }

    function agregarVanessa(resp) {
        cuerpo.querySelectorAll('.vanessa-chips').forEach(c => c.remove());
        const d = document.createElement('div');
        d.className = 'vanessa-msg';
        d.innerHTML = resp.html;
        cuerpo.appendChild(d);
        if (resp.contacto && C.whatsapp) {
            const a = document.createElement('a');
            a.className = 'vanessa-wa'; a.href = WA_URL; a.target = '_blank'; a.rel = 'noopener';
            a.textContent = 'Escribir por WhatsApp';
            cuerpo.appendChild(a);
        }
        if (resp.chips && resp.chips.length) {
            const c = document.createElement('div');
            c.className = 'vanessa-chips';
            for (const t of resp.chips) {
                const b = document.createElement('button');
                b.type = 'button'; b.textContent = t;
                b.addEventListener('click', () => enviar(t));
                c.appendChild(b);
            }
            cuerpo.appendChild(c);
        }
        bajar();
    }

    // Botones con acción propia
    const ATAJOS = {
        'Ir a la tienda': () => { location.hash = '#tienda'; return { html: 'Ya estás en la Tienda SaikiTeck. Agrega lo que necesites y pídelo por WhatsApp.', chips: ['¿Qué plan me conviene?'] }; },
        'Ver la comparativa': () => { aPlanes(() => { const t = document.querySelector('.comparar'); if (t) { t.open = true; t.scrollIntoView({ behavior: 'smooth' }); } }); return { html: 'Te llevé a la tabla comparativa de los planes. 👇', chips: ['¿Qué plan me conviene?'] }; },
        'Quiero contratar': () => ({ html: conContacto('¡Excelente! Escríbenos por {contacto}, o deja tus datos en el formulario de contacto y te llamamos.'), chips: [], contacto: true }),
        'Precios': () => responder('precios'),
        'Planes': () => responder('diferencia entre planes'),
        'Paquetes de productos': () => responder('paquetes de productos')
    };

    // "Tienda" también es un paquete: aquí se distingue cuando preguntan por la tienda de equipo.
    const PIDE_TIENDA = /tienda saikiteck|^(ver |ir a )?(la )?tienda\W*$|accesorios|(vend|compr|consig)\w* .*(lector|esc[aá]ner|terminal|b[aá]scula|celular|tablet|laptop|computadora|pc|equipo)/i;
    const enTienda = () => ({ html: 'En la <b>Tienda SaikiTeck</b> encuentras lector de códigos, terminal y báscula, además de los planes y paquetes. No vendemos celulares ni computadoras: SaikiTeck funciona en los que ya tienes. Armas tu pedido y lo cierras por WhatsApp. Confirmamos precio y existencia antes de que pagues.', chips: ['Ir a la tienda', '¿Qué plan me conviene?'] });

    function enviar(texto) {
        texto = texto.trim();
        if (!texto) return;
        agregarUsuario(texto);
        const escribiendo = document.createElement('div');
        escribiendo.className = 'vanessa-msg escribiendo';
        escribiendo.innerHTML = '<span></span><span></span><span></span>';
        cuerpo.appendChild(escribiendo); bajar();
        const resp = ATAJOS[texto] ? ATAJOS[texto]() : PIDE_TIENDA.test(texto) ? enTienda() : responder(texto);
        if (!resp.contacto && resp.html.indexOf('no entendí') === -1) fallos = 0;
        setTimeout(() => { escribiendo.remove(); agregarVanessa(resp); }, 350);
    }

    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const t = input.value; input.value = '';
        enviar(t);
    });

    // Para pruebas desde la consola: SaikiTeckVanessa.responder('cuanto cuesta')
    window.SaikiTeckVanessa = { responder, conceptos, TEMAS, FICHAS };
})();
