(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const quieto = matchMedia('(prefers-reduced-motion: reduce)');
  const limite = (v, a, b) => Math.min(b, Math.max(a, v));
  const pesos = (n, c = 2) => '$' + n.toLocaleString('es-MX', { minimumFractionDigits: c, maximumFractionDigits: c });
  const wa = t => `https://wa.me/${CONTACTO.whatsapp}?text=${encodeURIComponent(t)}`;

  // Cifras que ruedan como contador: una columna 0-9 por dígito.
  function ruleta(el, texto, etiqueta = 'i') {
    const firma = texto.replace(/\d/g, '0');
    if (el.dataset.firma !== firma) {
      el.dataset.firma = firma;
      el.innerHTML = [...texto].map(c => /\d/.test(c) ? `<span data-d>${[...'0123456789'].map(n => `<${etiqueta}>${n}</${etiqueta}>`).join('')}</span>` : `<span>${c}</span>`).join('');
      el.offsetWidth;
    }
    const cifras = texto.match(/\d/g) || [];
    el.querySelectorAll('[data-d]').forEach((s, i) => { s.style.transform = `translateY(${-cifras[i] * 10}%)`; });
  }

  // ---------- menú ----------
  const menu = $('menu'), abre = $('abreMenu');
  const ponMenu = v => { menu.classList.toggle('abierto', v); abre.setAttribute('aria-expanded', v); };
  abre.addEventListener('click', () => ponMenu(!menu.classList.contains('abierto')));
  menu.addEventListener('click', () => ponMenu(false));
  addEventListener('pointerdown', e => { if (!e.target.closest('.nav')) ponMenu(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape') ponMenu(false); });

  // ---------- mostrador: profundidad con el mouse ----------
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    const capas = [...document.querySelectorAll('[data-prof]')];
    let meta = 0, x = 0, corre = false;
    const paso = () => {
      x += (meta - x) * .08;
      capas.forEach(c => { c.style.transform = `translate3d(${(x * c.dataset.prof).toFixed(2)}px,0,0)`; });
      corre = Math.abs(meta - x) > .002;
      if (corre) requestAnimationFrame(paso);
    };
    $('inicio').addEventListener('pointermove', e => {
      if (quieto.matches) return;
      meta = 1 - 2 * e.clientX / innerWidth;
      if (!corre) { corre = true; requestAnimationFrame(paso); }
    });
  }

  // ---------- la cortina baja al llegar al final ----------
  const cierre = $('cierre'), cortina = $('cortina');
  const foto = $('foto'), fotoImg = foto.querySelector('img');
  let pedido = false;
  function pinta() {
    pedido = false;
    if ($('pagina').hidden) { $('vanessa').classList.remove('guardada'); return; }
    const c = limite(-cierre.getBoundingClientRect().top / (cierre.offsetHeight - innerHeight) * 1.35, 0, 1);
    cortina.style.transform = quieto.matches ? 'none' : `translateY(${(c - 1) * 100}%)`;
    cortina.style.visibility = c < .02 ? 'hidden' : 'visible';
    $('vanessa').classList.toggle('guardada', c > .02);
    const r = foto.getBoundingClientRect();
    if (!quieto.matches && r.top < innerHeight && r.bottom > 0) fotoImg.style.transform = `translateY(${limite(r.top / innerHeight, -1, 1) * 5 - 5}%)`;
  }
  const pide = () => { if (!pedido) { pedido = true; requestAnimationFrame(pinta); } };
  addEventListener('scroll', pide, { passive: true });
  addEventListener('resize', pide);
  pinta();

  // ---------- las tarjetas aparecen una sola vez ----------
  const ojo = new IntersectionObserver(l => l.filter(e => e.isIntersecting).forEach((e, i) => {
    e.target.style.transitionDelay = [0, 70, 120][i] + 'ms'; e.target.classList.add('ya'); ojo.unobserve(e.target);
  }), { rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('.aparece').forEach(e => ojo.observe(e));

  // ---------- reportes ----------
  const repMenu = $('repMenu'), repHoja = $('repHoja');
  repMenu.innerHTML = REPORTES.map((q, i) => `<button role="tab" id="rt${i}" data-i="${i}" aria-controls="rp${i}">${q.nombre}</button>`).join('');
  repHoja.innerHTML = REPORTES.map((q, i) => `<div role="tabpanel" id="rp${i}" aria-labelledby="rt${i}"><picture>${q.movil ? `<source media="(max-width:700px)" srcset="img/${q.img}-m.webp">` : ''}<img src="img/${q.img}.webp" alt="${q.alt}" loading="lazy" width="${q.w}" height="${q.h}"></picture></div>`).join('');
  function ponReporte(i, foco) {
    [...repMenu.children].forEach((b, k) => { b.setAttribute('aria-selected', k === i); b.tabIndex = k === i ? 0 : -1; });
    [...repHoja.children].forEach((p, k) => { p.classList.toggle('va', k === i); });
    if (foco) repMenu.children[i].focus();
  }
  repMenu.addEventListener('click', e => { const b = e.target.closest('button'); if (b) ponReporte(+b.dataset.i); });
  repMenu.addEventListener('keydown', e => {
    const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key], i = +document.activeElement.dataset.i;
    if (d && !isNaN(i)) { e.preventDefault(); ponReporte((i + d + REPORTES.length) % REPORTES.length, true); }
  });
  ponReporte(0);

  // ---------- venta de prueba ----------
  const zona = $('lector'), ticket = $('ticket'), carrito = new Map(), existencia = {};
  PRODUCTOS.forEach(p => { existencia[p.id] = p.hay; });
  $('productos').innerHTML = PRODUCTOS.map(p => `<button class="prod" data-id="${p.id}" aria-label="Agregar ${p.nombre}, ${p.precio} pesos"><img src="img/p-${p.id}.webp" alt="" width="${p.w}" height="${p.h}" draggable="false">$${p.precio}</button>`).join('');

  let audio = null;
  $('sonido').addEventListener('click', e => {
    const v = !audio;
    if (v) { audio = new (window.AudioContext || window.webkitAudioContext)(); bip(); } else { audio.close(); audio = null; }
    e.currentTarget.setAttribute('aria-pressed', v);
    e.currentTarget.textContent = v ? 'Quitar sonido' : 'Activar sonido';
  });
  function bip() {
    if (!audio) return;
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
    o.frequency.value = 1760; o.type = 'square'; g.gain.setValueAtTime(.05, t); g.gain.exponentialRampToValueAtTime(.0001, t + .11);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .12);
  }

  let pagado = false, apaga;
  const total = () => PRODUCTOS.reduce((s, p) => s + p.precio * (carrito.get(p.id) || 0), 0);
  function escanea(id) {
    if (pagado) { carrito.clear(); pagado = false; }
    if ((carrito.get(id) || 0) >= existencia[id]) return;
    carrito.set(id, (carrito.get(id) || 0) + 1);
    zona.classList.add('bip'); clearTimeout(apaga); apaga = setTimeout(() => zona.classList.remove('bip'), 130);
    bip(); pintaTicket();
  }
  function pintaTicket() {
    if (!carrito.size) { ticket.innerHTML = '<p class="vacio">Tu ticket aparece aquí en cuanto escanees algo.</p>'; return; }
    if (!ticket.querySelector('ul')) ticket.innerHTML = `<ul></ul><div class="total">Total<b></b></div><div class="pagos">${[50, 100, 200, 500].map(n => `<button data-pago="${n}">$${n}</button>`).join('')}<button data-pago="0">Exacto</button></div>`;
    const ul = ticket.querySelector('ul');
    for (const [id, n] of carrito) {
      const p = PRODUCTOS.find(q => q.id === id);
      let li = ul.querySelector(`[data-l="${id}"]`);
      if (!li) { li = document.createElement('li'); li.dataset.l = id; ul.append(li); }
      li.innerHTML = `<span>${n} × ${p.nombre}</span><b>${pesos(p.precio * n)}</b>`;
    }
    ticket.querySelector('.total b').textContent = pesos(total());
    ticket.querySelectorAll('[data-pago]').forEach(b => { b.disabled = +b.dataset.pago && +b.dataset.pago < total(); });
  }
  ticket.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.nueva !== undefined) { carrito.clear(); pagado = false; pintaTicket(); return; }
    const t = total(), pago = +b.dataset.pago || t;
    let gana = 0;
    const quedan = [...carrito].map(([id, n]) => { const p = PRODUCTOS.find(q => q.id === id); gana += (p.precio - p.costo) * n; existencia[id] -= n; return `${existencia[id]} de ${p.nombre}`; });
    pagado = true;
    ticket.innerHTML = `<div class="pagado"><p>Cambio</p><p class="cambio">${pesos(pago - t)}</p><p class="gana">Ganaste ${pesos(gana)} en esta venta</p><p class="queda">Quedan ${quedan.join(', ')}.</p><button class="btn" data-nueva>Nueva venta</button></div>`;
  });
  pintaTicket();

  // Cada producto es un resorte: sigue el dedo 1 a 1, conserva la velocidad y se puede atrapar en el aire.
  document.querySelectorAll('.prod').forEach(el => {
    const id = el.dataset.id;
    let x = 0, y = 0, vx = 0, vy = 0, mx = 0, my = 0, fase = 'casa', cuadro = 0, antes = 0;
    let toma = null, movio = false, dentro = false, hist = [];
    const pon = () => { el.style.transform = x || y ? `translate3d(${x}px,${y}px,0) rotate(${limite(vx / 160, -9, 9)}deg)` : ''; };
    const haciaLector = () => {
      const a = el.getBoundingClientRect(), z = zona.getBoundingClientRect();
      return [z.left + z.width * .5 - (a.left + a.width / 2 - x), z.top + z.height * .36 - (a.top + a.height / 2 - y)];
    };
    function paso(t) {
      const dt = Math.min(.032, (t - antes) / 1000 || .016); antes = t;
      const k = fase === 'va' ? 190 : 150, c = fase === 'va' ? 24 : 22;
      for (let i = 0; i < 2; i++) { const h = dt / 2; vx += (-k * (x - mx) - c * vx) * h; vy += (-k * (y - my) - c * vy) * h; x += vx * h; y += vy * h; }
      if (fase === 'va' && Math.hypot(x - mx, y - my) < 26) { escanea(id); fase = 'casa'; mx = my = 0; }
      if (fase === 'casa' && Math.hypot(x, y) < .4 && Math.hypot(vx, vy) < 6) { x = y = vx = vy = 0; pon(); el.classList.remove('vuela'); cuadro = 0; return; }
      pon(); cuadro = requestAnimationFrame(paso);
    }
    const anda = () => { el.classList.add('vuela'); if (!cuadro) { antes = performance.now(); cuadro = requestAnimationFrame(paso); } };
    const vuela = () => { if (quieto.matches) return escanea(id); [mx, my] = haciaLector(); fase = 'va'; anda(); };

    el.addEventListener('pointerdown', e => {
      if (e.button || toma) return;
      cancelAnimationFrame(cuadro); cuadro = 0;
      toma = { id: e.pointerId, px: e.clientX - x, py: e.clientY - y, ix: e.clientX, iy: e.clientY };
      movio = dentro = false; hist = [[e.clientX, e.clientY, e.timeStamp]];
      el.setPointerCapture(e.pointerId); el.classList.add('vuela');
    });
    el.addEventListener('pointermove', e => {
      if (!toma || e.pointerId !== toma.id) return;
      if (!movio && Math.hypot(e.clientX - toma.ix, e.clientY - toma.iy) < 8) return;
      movio = true;
      x = e.clientX - toma.px; y = e.clientY - toma.py;
      hist.push([e.clientX, e.clientY, e.timeStamp]); if (hist.length > 5) hist.shift();
      const [zx, zy] = haciaLector(), cerca = Math.hypot(x - zx, y - zy) < zona.offsetWidth * .42;
      if (cerca && !dentro) escanea(id);
      dentro = cerca; pon();
    });
    const suelta = e => {
      if (!toma || e.pointerId !== toma.id) return;
      toma = null;
      if (e.type === 'pointercancel') { fase = 'casa'; mx = my = 0; return anda(); }
      if (!movio) return vuela();
      const a = hist[0], b = hist[hist.length - 1], s = Math.max(1, b[2] - a[2]) / 1000;
      const fresco = e.timeStamp - b[2] < 80;
      vx = fresco ? (b[0] - a[0]) / s : 0; vy = fresco ? (b[1] - a[1]) / s : 0;
      const [zx, zy] = haciaLector(), lanza = !dentro && Math.hypot(x + vx * .16 - zx, y + vy * .16 - zy) < zona.offsetWidth * .5;
      if (lanza) { [mx, my] = [zx, zy]; fase = 'va'; } else { fase = 'casa'; mx = my = 0; }
      anda();
    };
    el.addEventListener('pointerup', suelta); el.addEventListener('pointercancel', suelta);
    el.addEventListener('click', e => { if (e.detail === 0) escanea(id); }); // teclado: sin vuelo
  });

  // ---------- planes ----------
  const sel = window.SAIKITECK_SEL = { plan: 'basico', personas: 2, tarjeta: false, paquete: '' };
  let resumen = '';
  $('tarjetas').innerHTML = Object.entries(PLANES).map(([k, p]) => `<button class="plan" role="radio" data-k="${k}"><img src="img/${p.img}.webp" alt="" loading="lazy" width="900" height="619"><span class="n">${p.nombre}</span><span class="p">${pesos(p.precio, 0)}<small>${p.periodo}</small></span><span>${p.texto}</span></button>`).join('');
  $('paquetes').innerHTML = PAQUETES.map(p => `<button class="extra pack" data-q="${p.id}"><img src="img/${p.img}.webp" alt="" loading="lazy" width="800" height="800"><b>${p.nombre}</b><span>${p.id}, <i>$${p.precio}</i></span></button>`).join('');
  $('tabla').innerHTML = TABLA.map(f => `<tr>${f.map(c => `<td>${c}</td>`).join('')}</tr>`).join('');
  function monto(el, n, etiqueta) {
    if (!n) { el.innerHTML = ''; return; }
    if (!el.firstChild) el.innerHTML = '<b></b><small></small>';
    ruleta(el.firstChild, pesos(n, 0)); el.firstChild.setAttribute('aria-label', pesos(n, 0)); el.lastChild.textContent = etiqueta;
  }
  function pintaPlan() {
    const p = PLANES[sel.plan], extras = Math.max(0, sel.personas - 1 - p.incluidos), lineas = [[p.nombre, p.precio, p.unico]];
    const paquete = PAQUETES.find(q => q.id === (p.unico ? 'Completo' : sel.paquete)), conTarjeta = !p.tarjeta || sel.tarjeta;
    if (extras) lineas.push([`${extras} ${extras > 1 ? 'usuarios extra' : 'usuario extra'}`, extras * p.extra, p.unico]);
    if (p.tarjeta && sel.tarjeta) lineas.push(['Cobro con tarjeta', p.tarjeta, false]);
    if (!p.unico && paquete) lineas.push([`Paquete ${paquete.id}`, paquete.precio, true]);
    const suma = u => lineas.reduce((s, l) => s + (!!l[2] === u ? l[1] : 0), 0);
    monto($('mensual'), suma(false), 'al mes'); monto($('unico'), suma(true), 'una sola vez');
    $('desglose').innerHTML = lineas.map(l => `<li><span>${l[0]}</span><span>${pesos(l[1], 0)}</span></li>`).join('');
    [...$('tarjetas').children].forEach(b => { const si = b.dataset.k === sel.plan; b.setAttribute('aria-checked', si); b.tabIndex = si ? 0 : -1; });
    $('nUsuarios').textContent = sel.personas; $('menos').disabled = sel.personas <= 1; $('masU').disabled = sel.personas >= 15;
    $('tUsuarios').textContent = `${p.incluidos + 1} incluidas. Extra, $${p.extra}${p.unico ? ' una vez' : ' al mes'}.`;
    $('tarjeta').setAttribute('aria-checked', conTarjeta); $('tarjeta').disabled = !p.tarjeta;
    $('tTarjeta').textContent = p.tarjeta ? `$${p.tarjeta} al mes.` : 'Ya incluido.';
    [...$('paquetes').children].forEach((b, i) => {
      b.setAttribute('aria-pressed', !!paquete && b.dataset.q === paquete.id); b.disabled = !!p.unico && b.dataset.q !== 'Completo';
      b.querySelector('i').textContent = p.unico && b.dataset.q === 'Completo' ? 'incluido' : '$' + PAQUETES[i].precio;
    });
    const m = suma(false), u = suma(true);
    resumen = `Me interesa SaikiTeck ${p.nombre} para ${sel.personas} ${sel.personas > 1 ? 'personas' : 'persona'}${conTarjeta ? ', con cobro con tarjeta' : ''}${paquete ? `, con el paquete ${paquete.id}` : ''}. Total en la página: ${[m && `${pesos(m, 0)} al mes`, u && `${pesos(u, 0)} una sola vez`].filter(Boolean).join(' y ')}.`;
    $('pedir').href = wa('Hola. ' + resumen);
  }
  const cambia = o => { Object.assign(sel, o); pintaPlan(); };
  $('tarjetas').addEventListener('click', e => { const b = e.target.closest('.plan'); if (b) cambia({ plan: b.dataset.k }); });
  $('tarjetas').addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
    e.preventDefault(); const k = Object.keys(PLANES); cambia({ plan: k[(k.indexOf(sel.plan) + d + k.length) % k.length] });
    $('tarjetas').querySelector('[aria-checked=true]').focus();
  });
  $('menos').addEventListener('click', () => cambia({ personas: sel.personas - 1 }));
  $('masU').addEventListener('click', () => cambia({ personas: sel.personas + 1 }));
  $('tarjeta').addEventListener('click', () => cambia({ tarjeta: !sel.tarjeta }));
  $('paquetes').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !PLANES[sel.plan].unico) cambia({ paquete: sel.paquete === b.dataset.q ? '' : b.dataset.q }); });
  pintaPlan();
  // Vanessa termina sus tres preguntas y deja armado el plan
  addEventListener('saikiteck:recomendacion', e => {
    cambia({ plan: e.detail.plan, personas: e.detail.usuarios + 1, tarjeta: !!e.detail.tarjeta });
    document.querySelector('.armar').scrollIntoView({ behavior: quieto.matches ? 'auto' : 'smooth', block: 'center' });
  });

  // ---------- preguntas ----------
  $('faq').innerHTML = FAQ.map(f => `<details><summary>${f[0]}</summary><p>${f[1]}</p></details>`).join('');

  // ---------- contacto: mismo servicio que la landing publicada (/api/solicitud) ----------
  const forma = $('forma'), estado = $('estado'), carga = Date.now();
  let folio = null;
  const di = (t, mal) => { estado.textContent = t; estado.style.color = mal ? '#b3261e' : '#0d6b3f'; };
  forma.addEventListener('submit', async e => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(forma)), tel = d.telefono.replace(/\D/g, '');
    if (!d.nombre.trim()) { di('Escribe tu nombre.', true); return $('cNombre').focus(); }
    if (tel.length < 10 || tel.length > 15) { di('Revisa tu teléfono: debe tener 10 dígitos.', true); return $('cTelefono').focus(); }
    const boton = forma.querySelector('[type=submit]');
    folio = folio || (crypto.randomUUID ? crypto.randomUUID() : Date.now() + Math.random().toString(16).slice(2));
    boton.disabled = true; di('Enviando tu solicitud…');
    let r = null;
    try {
      const q = await fetch('/api/solicitud', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: folio, nombre: d.nombre.trim().slice(0, 80), telefono: d.telefono.trim(), negocio: d.negocio.trim().slice(0, 80), giro: '', correo: '', plan: PLANES[sel.plan].nombre, paquete: PLANES[sel.plan].unico ? 'Completo' : sel.paquete, mensaje: d.mensaje.trim().slice(0, 1000), sitio: d.sitio || '', ms: Date.now() - carga }) });
      r = await q.json();
    } catch (_) { r = null; }
    boton.disabled = false;
    if (r && r.ok) { di('Recibimos tu solicitud. Te contactaremos muy pronto.'); forma.reset(); folio = null; return; }
    di((r && r.error) || 'No pudimos enviar tu solicitud desde aquí. ', true);
    const a = document.createElement('a');
    a.href = wa(`Hola, soy ${d.nombre.trim()}${d.negocio.trim() ? ` de ${d.negocio.trim()}` : ''}. Mi teléfono es ${d.telefono.trim()}. ${d.mensaje.trim() || 'Me interesa SaikiTeck para mi negocio.'}`);
    a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Enviarla por WhatsApp';
    estado.append(' ', a);
  });
})();
