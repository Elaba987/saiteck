// Pruebas de las piezas puras de Mercado Pago: node --test (desde functions/)
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const firma = require('../firma');
const cifrado = require('../cifrado');
const oauth = require('../oauth');
const ordenes = require('../ordenesMP');
const { validarSolicitud, orderIdDePath, leerUidsPermitidos } = require('../validacion');

test('firma: acepta una notificación firmada correctamente', () => {
    const secreto = 'clave-de-prueba';
    const ts = '1742505638683';
    const manifiesto = 'id:ord01jq4s4ky8hwq6na5pxb65b3d3;request-id:2066ca19-c6f1-498a-be75-1923005edd06;ts:1742505638683;';
    assert.equal(firma.construirManifiesto({
        dataId: 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3', requestId: '2066ca19-c6f1-498a-be75-1923005edd06', ts
    }), manifiesto);
    const v1 = crypto.createHmac('sha256', secreto).update(manifiesto).digest('hex');
    const r = firma.validarFirma({
        xSignature: `ts=${ts},v1=${v1}`, xRequestId: '2066ca19-c6f1-498a-be75-1923005edd06',
        dataId: 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3', secreto
    });
    assert.deepEqual(r, { ok: true });
});

test('firma: rechaza firma alterada, header vacío y sin secreto', () => {
    const base = { xRequestId: 'x', dataId: '1', secreto: 's' };
    assert.equal(firma.validarFirma({ ...base, xSignature: `ts=1,v1=${'0'.repeat(64)}` }).motivo, 'firma-incorrecta');
    assert.equal(firma.validarFirma({ ...base, xSignature: '' }).motivo, 'header-invalido');
    assert.equal(firma.validarFirma({ ...base, secreto: '', xSignature: 'ts=1,v1=a' }).motivo, 'sin-secreto');
});

test('firma: omite del manifiesto lo que no llega y respeta la tolerancia', () => {
    assert.equal(firma.construirManifiesto({ ts: '5' }), 'ts:5;');
    const v1 = firma.calcularFirma('ts:1781009491;', 's');
    const ok = firma.validarFirma({ xSignature: `ts=1781009491,v1=${v1}`, secreto: 's' });
    assert.equal(ok.ok, true);
    const tarde = firma.validarFirma({ xSignature: `ts=1781009491,v1=${v1}`, secreto: 's',
        ahora: 1781009491000 + 3600000, toleranciaMs: 600000 });
    assert.equal(tarde.motivo, 'fuera-de-tiempo');
    assert.equal(firma.tsEnMs('1781009491'), 1781009491000);
});

test('cifrado: ida y vuelta, y detecta manipulación', () => {
    const llave = cifrado.leerLlave(crypto.randomBytes(32).toString('base64'));
    const paquete = cifrado.cifrar('APP_USR-123', llave);
    assert.equal(cifrado.descifrar(paquete, llave), 'APP_USR-123');
    const partes = paquete.split(':');
    partes[3] = Buffer.from('otro texto').toString('base64');
    assert.throws(() => cifrado.descifrar(partes.join(':'), llave));
    assert.throws(() => cifrado.leerLlave('corta'));
    assert.equal(cifrado.leerLlave('ab'.repeat(32)).length, 32);
});

test('oauth: PKCE S256 y URL de autorización', () => {
    const { verifier, challenge } = oauth.generarPkce();
    assert.ok(verifier.length >= 43 && verifier.length <= 128);
    const esperado = crypto.createHash('sha256').update(verifier).digest('base64url');
    assert.equal(challenge, esperado);
    const url = new URL(oauth.urlAutorizacion({ clientId: '123', redirectUri: 'https://x.web.app/mp/oauth/callback', state: 's'.repeat(30), challenge }));
    assert.equal(url.origin + url.pathname, 'https://auth.mercadopago.com/authorization');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('platform_id'), 'mp');
    assert.equal(url.searchParams.get('response_type'), 'code');
});

test('oauth: respuesta de token y retorno', () => {
    const r = oauth.leerRespuestaToken({ access_token: 'APP_USR-1', refresh_token: 'TG-1', user_id: 99, expires_in: 100, live_mode: true }, 0);
    assert.deepEqual([r.ok, r.mpUserId, r.venceEn, r.liveMode], [true, '99', 100000, true]);
    assert.equal(oauth.leerRespuestaToken({ message: 'invalid_grant' }).ok, false);
    assert.equal(oauth.validarRetorno({ error: 'access_denied' }).motivo, 'rechazada');
    assert.equal(oauth.validarRetorno({ code: 'TG-x', state: 'corto' }).motivo, 'state-invalido');
    assert.equal(oauth.validarRetorno({ code: 'TG-x', state: 'a'.repeat(43) }).ok, true);
    assert.equal(oauth.cuerpoCanje({ clientId: 'c', clientSecret: 's', code: 'k', redirectUri: 'r', verifier: 'v', testToken: true }).test_token, 'true');
    assert.equal(oauth.necesitaRenovar(Date.now() + 10 * 86400000), true);
    assert.equal(oauth.necesitaRenovar(Date.now() + 90 * 86400000), false);
});

test('notificaciones: order y mp-connect', () => {
    const order = ordenes.leerNotificacion({ action: 'order.processed', type: 'order', id: '123', user_id: 2025701502, data: { id: 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3' } });
    assert.deepEqual([order.ok, order.tipo, order.mpUserId, order.dataId], [true, 'order', '2025701502', 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3']);
    const conn = ordenes.leerNotificacion({ action: 'application.deauthorized', type: 'mp-connect', id: 100000000000, user_id: 123456789, data: { id: '123456789' } });
    assert.equal(conn.accion, 'application.deauthorized');
    assert.equal(ordenes.idDeNotificacion(conn), 'mp-connect_100000000000');
    assert.equal(ordenes.leerNotificacion({ type: 'order', data: { id: '../x' } }).ok, false);
});

test('órdenes: no retroceder de estado ni de versión', () => {
    assert.equal(ordenes.esMasReciente({ version: 3, status: 'processed' }, { version: 2, status: 'at_terminal' }), true);
    assert.equal(ordenes.esMasReciente({ version: 2, status: 'at_terminal' }, { version: 3, status: 'processed' }), false);
    assert.equal(ordenes.esMasReciente({ version: 0, status: 'at_terminal' }, { version: 0, status: 'processed' }), false);
    const r = ordenes.resumirOrden({ id: 'ORD1', status: 'processed', version: 4, external_reference: 'SAIKITECK_1',
        config: { point: { terminal_id: 'T1' } }, transactions: { payments: [{ id: 'PAY1', amount: '24.00', status: 'processed' }] } });
    assert.deepEqual([r.status, r.version, r.terminalId, r.paymentId, r.monto], ['processed', 4, 'T1', 'PAY1', '24.00']);
});

test('validación del proxy', () => {
    assert.equal(orderIdDePath('/v1/orders/ORD01ABC/cancel'), 'ORD01ABC');
    assert.equal(orderIdDePath('/v1/orders'), null);
    assert.equal(validarSolicitud({ method: 'GET', path: '/v1/payments' }).ok, false);
    assert.equal(validarSolicitud({ method: 'POST', path: '/v1/orders', body: {} }).ok, true);
    assert.equal(leerUidsPermitidos(''), null);
});

test('registro: oculta secretos y recorta textos', () => {
    const { limpiarDetalle, construirEntrada } = require('../registroMP');
    const d = limpiarDetalle({ accessToken: 'APP_USR-1', refresh_token: 'TG', orderId: 'ORD1', nota: 'x'.repeat(600), anidado: { client_secret: 's' } });
    assert.equal(d.accessToken, '[oculto]');
    assert.equal(d.refresh_token, '[oculto]');
    assert.equal(d.anidado.client_secret, '[oculto]');
    assert.equal(d.orderId, 'ORD1');
    assert.ok(d.nota.length <= 501);
    const e = construirEntrada('api', 'raro', 'hola', null, 0);
    assert.equal(e.nivel, 'info');
    assert.equal(e.origen, 'servidor');
});
