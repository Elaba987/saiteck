// Tienda SaikiTeck: catálogo, pedido y envío por WhatsApp. Los productos están en datos.js.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const pesos = n => '$' + n.toLocaleString('es-MX');
  const CLAVE = 'saikiteck-landing-pedido';

  const catalogo = [
    ...Object.entries(PLANES).map(([k, p]) => ({ id: 'plan-' + k, grupo: 'saikiteck', familia: 'plan', nombre: p.unico ? p.nombre : 'Plan ' + p.nombre, img: p.img, foto: true, texto: p.unico ? 'Todo el sistema, un solo pago.' : k === 'pro' ? 'Tu negocio, completo.' : 'Lo esencial del mostrador.', precio: p.precio, mensual: !p.unico })),
    { id: 'usuario', grupo: 'saikiteck', varios: true, nombre: 'Usuario adicional', img: 'addon-usuario', foto: true, texto: 'Con su propio NIP y permisos.' },
    { id: 'tarjeta', grupo: 'saikiteck', nombre: 'Cobro con tarjeta', img: 'addon-mercado-pago', foto: true, texto: 'Para el plan Básico.' },
    ...PAQUETES.map(p => ({ id: 'paquete-' + p.id, grupo: 'saikiteck', familia: 'paquete', nombre: `Paquete ${p.id}`, img: p.img, foto: true, texto: `${p.nombre} listos para vender.`, precio: p.precio })),
    ...EQUIPO.map(e => ({ ...e, varios: true }))
  ];
  const GRUPOS = [['saikiteck', 'SaikiTeck'], ['cobrar', 'Para cobrar']];
  const imagen = (p, extra = '') => p.img ? `<img src="img/${p.img}.webp" alt=""${extra}>` : '<span class="sinFoto" aria-hidden="true">Point Smart 2</span>';
  const busca = id => catalogo.find(p => p.id === id.split(':')[0]);

  let pedido = new Map();
  try { pedido = new Map(JSON.parse(localStorage.getItem(CLAVE) || '[]').filter(l => busca(l[0]))); } catch (_) {}

  // Qué cuesta una línea según lo demás que lleva el pedido.
  function linea(id) {
    const p = busca(id), o = p.opciones && p.opciones[+id.split(':')[1] || 0];
    const lic = pedido.has('plan-licencia'), pro = pedido.has('plan-pro');
    let precio = o ? o.precio : p.precio, mensual = !!p.mensual;
    if (id === 'usuario') { precio = lic ? PLANES.licencia.extra : PLANES.basico.extra; mensual = !lic; }
    if (id === 'tarjeta') { precio = lic || pro ? 0 : PLANES.basico.tarjeta; mensual = true; }
    if (id === 'paquete-Completo' && lic) precio = 0;
    return { nombre: p.nombre + (o ? `, ${o.nombre.toLowerCase()}` : ''), modelo: o ? o.modelo : p.modelo, precio, mensual, img: p.img, varios: p.varios };
  }

  // ---------- anaqueles ----------
  const tarjeta = p => {
    const l = p.pronto ? null : linea(p.id);
    return `<article class="articulo" data-id="${p.id}"><div class="foto2${p.foto ? ' llena' : ''}">${imagen(p, ' loading="lazy"')}</div><h3>${p.nombre}</h3><p>${p.texto}</p>${l && l.modelo ? `<p class="modelo">${l.modelo}</p>` : ''}${p.opciones ? `<div class="sel" role="group" aria-label="Tipo">${p.opciones.map((o, i) => `<button data-o="${i}" aria-pressed="${!i}">${o.nombre}</button>`).join('')}</div>` : ''}<div class="compra">${p.pronto ? '<b>Próximamente</b>' : `<b>${l.modelo ? '<small>Aprox.</small> ' : ''}<span class="v"></span></b><button class="btn chico" data-mas></button>`}</div></article>`;
  };
  $('filtros').innerHTML = [['', 'Todo'], ...GRUPOS].map(([k, n]) => `<button data-g="${k}" aria-pressed="${!k}">${n}</button>`).join('');
  $('anaqueles').innerHTML = GRUPOS.map(([k, n]) => `<section class="anaquel" data-g="${k}"><h2>${n}</h2><div class="articulos">${catalogo.filter(p => p.grupo === k).map(tarjeta).join('')}</div></section>`).join('');
  $('filtros').addEventListener('click', e => {
    const g = e.target.dataset.g; if (g === undefined) return;
    [...$('filtros').children].forEach(b => b.setAttribute('aria-pressed', b === e.target));
    [...$('anaqueles').children].forEach(s => { s.hidden = !!g && s.dataset.g !== g; });
  });
  const elegido = a => { const o = a.querySelector('[data-o][aria-pressed=true]'); return a.dataset.id + (o ? ':' + o.dataset.o : ''); };
  $('anaqueles').addEventListener('click', e => {
    const a = e.target.closest('.articulo'); if (!a) return;
    if (e.target.dataset.o !== undefined) { a.querySelectorAll('[data-o]').forEach(b => b.setAttribute('aria-pressed', b === e.target)); return pinta(); }
    if (e.target.dataset.mas === undefined) return;
    const id = elegido(a);
    if (pedido.has(id)) return abre();
    agrega(id); pinta();
  });

  // ---------- pedido ----------
  function agrega(id, n = 1) {
    const p = busca(id);
    if (p.familia) catalogo.filter(q => q.familia === p.familia).forEach(q => pedido.delete(q.id)); // un solo plan y un solo paquete
    pedido.set(id, n);
  }
  const cuesta = l => l.precio === undefined ? 'Por cotizar' : l.precio ? pesos(l.precio) + (l.mensual ? ' al mes' : '') : 'Incluido';
  function pinta() {
    document.querySelectorAll('.articulo').forEach(a => {
      const v = a.querySelector('.v'); if (!v) return;
      const id = elegido(a), l = linea(id), b = a.querySelector('[data-mas]'), ya = pedido.has(id);
      v.textContent = cuesta(l);
      const m = a.querySelector('.modelo'); if (m) m.textContent = l.modelo;
      b.textContent = ya ? 'En tu pedido' : 'Agregar'; b.classList.toggle('puesto', ya);
      b.setAttribute('aria-label', `${ya ? 'Ver en tu pedido' : 'Agregar'}: ${l.nombre}`);
    });
    const ls = [...pedido].map(([id, n]) => ({ id, n, ...linea(id) }));
    const suma = m => ls.reduce((s, l) => s + (l.mensual === m ? (l.precio || 0) * l.n : 0), 0);
    const mes = suma(true), una = suma(false), total = [mes && `${pesos(mes)} al mes`, una && `${pesos(una)} una sola vez`].filter(Boolean), porCotizar = ls.some(l => l.precio === undefined);
    $('lineas').innerHTML = ls.map(l => `<li data-id="${l.id}">${imagen(l)}<div><b>${l.nombre}</b><span>${cuesta(l)}</span></div>${l.varios ? `<div class="paso"><button data-d="-1" aria-label="Quitar uno: ${l.nombre}">−</button><output>${l.n}</output><button data-d="1" aria-label="Agregar uno: ${l.nombre}">+</button></div>` : `<button class="quita" data-d="-1" aria-label="Quitar ${l.nombre}">Quitar</button>`}</li>`).join('') || '<li class="nada">Todavía no agregas nada.</li>';
    $('totales').innerHTML = total.map(t => { const [a, ...b] = t.split(' '); return `<p><b>${a}</b> ${b.join(' ')}</p>`; }).join('') + (porCotizar ? `<p>${total.length ? 'Más el' : 'El'} equipo, que te cotizamos por WhatsApp.</p>` : '');
    $('enviaPedido').hidden = !ls.length;
    $('enviaPedido').href = `https://wa.me/${CONTACTO.whatsapp}?text=${encodeURIComponent(`Hola. Quiero pedir en la Tienda SaikiTeck:\n${ls.map(l => `${l.n} × ${l.nombre}${l.modelo ? ` (${l.modelo})` : ''}: ${cuesta(l)}`).join('\n')}${total.length ? `\nTotal en la página: ${total.join(' y ')}.` : ''}`)}`;
    const piezas = ls.reduce((s, l) => s + l.n, 0);
    $('verPedido').textContent = `Ver pedido (${piezas})`;
    $('verPedido').hidden = $('local').hidden || !piezas;
    try { localStorage.setItem(CLAVE, JSON.stringify([...pedido])); } catch (_) {}
  }
  const caja = $('pedido'), abre = () => { if (!caja.open) caja.showModal(); };
  $('verPedido').addEventListener('click', abre);
  $('cierraPedido').addEventListener('click', () => caja.close());
  caja.addEventListener('click', e => { if (e.target === caja) caja.close(); });
  $('lineas').addEventListener('click', e => {
    const d = +e.target.dataset.d; if (!d) return;
    const id = e.target.closest('li').dataset.id, n = pedido.get(id) + d;
    if (n < 1) pedido.delete(id); else pedido.set(id, Math.min(n, 20));
    pinta();
    const b = $('lineas').querySelector(`[data-id="${id}"] [data-d="${d}"]`) || $('cierraPedido'); b.focus();
  });

  // Desde el armador: el plan elegido entra al pedido.
  $('aTienda').addEventListener('click', () => {
    const s = window.SAIKITECK_SEL, p = PLANES[s.plan], extra = Math.max(0, s.personas - 1 - p.incluidos);
    ['usuario', 'tarjeta', ...PAQUETES.map(q => 'paquete-' + q.id)].forEach(k => pedido.delete(k));
    agrega('plan-' + s.plan);
    if (extra) agrega('usuario', extra);
    if (p.tarjeta && s.tarjeta) agrega('tarjeta');
    if (!p.unico && s.paquete) agrega('paquete-' + s.paquete);
    pinta();
  });

  // ---------- la página y la tienda comparten documento: #tienda cambia de una a otra ----------
  function ruta() {
    const ver = location.hash === '#tienda', cambio = $('local').hidden === ver;
    $('local').hidden = !ver; $('pagina').hidden = ver;
    document.body.classList.toggle('en-tienda', ver);
    if (caja.open) caja.close();
    pinta();
    if (!cambio) return;
    const destino = !ver && location.hash.length > 1 && document.getElementById(location.hash.slice(1));
    if (destino) destino.scrollIntoView({ behavior: 'instant' }); else scrollTo({ top: 0, behavior: 'instant' });
    dispatchEvent(new Event('scroll'));
  }
  addEventListener('hashchange', ruta);
  ruta();
})();
