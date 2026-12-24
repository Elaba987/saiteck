// Paquetes de productos con clave de un solo uso (V 1.1)
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../paquetes');

test('genera claves con formato SAI-XXXX-XXXX-XXXX-XXXX que se normalizan', () => {
    const vistas = new Set();
    for (let i = 0; i < 200; i++) {
        const c = p.generarClave();
        assert.match(c, /^SAI-[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
        const n = p.normalizarClave(c);
        assert.equal(n.length, 16);
        vistas.add(n);
    }
    assert.equal(vistas.size, 200);
});

test('normaliza lo que escribe el cliente', () => {
    const n = 'ABCD0123EFGH4567';
    assert.equal(p.normalizarClave('SAI-ABCD-0123-EFGH-4567'), n);
    assert.equal(p.normalizarClave(' sai abcd 0123 efgh 4567 '), n);
    assert.equal(p.normalizarClave('abcdO123efgh4567'), n);         // O → 0
    assert.equal(p.normalizarClave('ABCD-0I23-EFGH-4567'), 'ABCD0123EFGH4567'.replace('01', '01')); // I → 1
    assert.equal(p.normalizarClave('ABCD'), null);
    assert.equal(p.normalizarClave('SAI-ABCD-0123-EFGH-456#'), null);
    assert.equal(p.huellaClave(n), p.huellaClave(p.normalizarClave('sai-abcd-0123-efgh-4567')));
    assert.match(p.huellaClave(n), /^[a-f0-9]{64}$/);
    assert.equal(p.sufijoClave(n), '4567');
});

test('lee la lista con encabezados en el orden pedido y separador |', () => {
    const r = p.parsearLista([
        '| Clave | Nombre producto | Precio de venta | Precio de compra | Stock |',
        '|---|---|---|---|---|',
        '| 7501055363057 | Coca-Cola 600 ml | 18 | 13.50 | 24 |',
        '| | Bolillo | $2.50 | | |'
    ].join('\n'));
    assert.deepEqual(r.errores, []);
    assert.deepEqual(r.productos, [
        { nombre: 'Coca-Cola 600 ml', clave: 7501055363057, esGranel: false, precioVenta: 18, precioCompra: 13.5, stock: 24 },
        { nombre: 'Bolillo', esGranel: false, precioVenta: 2.5, precioCompra: 0, stock: 0 }
    ]);
});

test('sin encabezados usa Clave, Nombre, Compra, Venta, Stock, Granel (pegado de Excel)', () => {
    const r = p.parsearLista('123\tFrijol negro\t28\t36\t10.5\tkg\n456\tJabón\t10\t15\t3\t');
    assert.deepEqual(r.errores, []);
    assert.equal(r.productos[0].esGranel, true);
    assert.equal(r.productos[0].stock, 10.5);
    assert.equal(r.productos[0].precioCompra, 28);
    assert.equal(r.productos[1].esGranel, false);
});

test('CSV con comillas y punto y coma con coma decimal', () => {
    const csv = p.parsearLista('nombre,precio de venta\n"Galletas ""María""",12.5');
    assert.equal(csv.productos[0].nombre, 'Galletas "María"');
    const pc = p.parsearLista('nombre;precio de venta;stock\nQueso;120,50;2');
    assert.equal(pc.productos[0].precioVenta, 120.5);
});

test('reporta errores por fila: nombre, precio, stock, clave repetida', () => {
    const r = p.parsearLista([
        'Clave|Nombre|Precio de compra|Precio de venta|Stock',
        '1|A|5|10|1',
        '1|B|5|10|1',
        '2||5|10|1',
        '3|C|5|abc|1',
        '4|D|5|10|1.5',
        'x|E|5|10|1',
        '5|F|12|10|1'
    ].join('\n'));
    assert.equal(r.productos.length, 2);
    assert.equal(r.errores.length, 5);
    assert.match(r.errores[0], /se repite/);
    assert.match(r.avisos[0], /mayor que el de venta/);
});

test('valida las solicitudes', () => {
    assert.equal(p.validarSolicitud({ accion: 'x' }).ok, false);
    assert.equal(p.validarSolicitud({ accion: 'canjear', clave: 'mal' }).ok, false);
    assert.equal(p.validarSolicitud({ accion: 'canjear', clave: 'SAI-ABCD-0123-EFGH-4567' }).clave, 'ABCD0123EFGH4567');
    assert.equal(p.validarSolicitud({ accion: 'generarClaves', paqueteId: 'abc', cantidad: 0 }).ok, false);
    assert.equal(p.validarSolicitud({ accion: 'generarClaves', paqueteId: 'abc', cantidad: 5 }).ok, true);
    assert.equal(p.validarSolicitud({ accion: 'crearPaquete', lista: 'a', nombre: '' }).ok, false);
    assert.equal(p.validarSolicitud({ accion: 'anularClave', id: 'zz' }).ok, false);
});

test('frena a quien prueba claves al azar', () => {
    let reg = null;
    const t0 = 1_000_000;
    for (let i = 0; i < p.FALLOS_PERMITIDOS; i++) {
        assert.equal(p.bloqueoCanje(reg, t0).bloqueado, false);
        reg = p.registrarFalloCanje(reg, t0);
    }
    assert.equal(p.bloqueoCanje(reg, t0 + 1000).bloqueado, true);
    assert.equal(p.bloqueoCanje(reg, t0 + 61 * 60 * 1000).bloqueado, false);
    assert.deepEqual([...p.leerAdmins(' a, b  c ')], ['a', 'b', 'c']);
});

test('un paquete con nombres o precios fuera de tope se rechaza al leer la lista', () => {
    const r = p.parsearLista(`nombre,precio de venta\n${'x'.repeat(81)},10\nPan,1000000\nBolillo,3`);
    assert.equal(r.errores.length, 2);
    assert.deepEqual(r.productos.map(x => x.nombre), ['Bolillo']);
});
