// ============================================================
// DATOS DE CONTACTO (también los usa Vanessa, en js/vanessa.js)
// WhatsApp: código de país + número, solo dígitos (52 + 10 dígitos).
// ============================================================
const CONTACTO = window.SAITECK_CONTACTO = {
    whatsapp: '525627744203',
    whatsappVisible: '56 2774 4203',
    correo:   'saiteck.contacto@gmail.com'
};

// Canales visibles en la sección de contacto
const channels = document.getElementById('contactChannels');
if (CONTACTO.whatsapp) {
    channels.insertAdjacentHTML('beforeend',
        `<a class="btn btn-whatsapp" target="_blank" rel="noopener" href="https://wa.me/${CONTACTO.whatsapp}?text=${encodeURIComponent('Hola, me interesa SaiTeck para mi negocio.')}">💬 WhatsApp ${CONTACTO.whatsappVisible}</a>`);
}
if (CONTACTO.correo) {
    channels.insertAdjacentHTML('beforeend',
        `<a class="btn btn-ghost" href="mailto:${CONTACTO.correo}">✉️ ${CONTACTO.correo}</a>`);
}
if (!CONTACTO.whatsapp) document.querySelector('[data-via="whatsapp"]').remove();

// Botones "Quiero el plan..." preseleccionan el plan en el formulario
document.querySelectorAll('[data-plan]').forEach(a => {
    a.addEventListener('click', () => { document.getElementById('cPlan').value = a.dataset.plan; });
});
document.querySelectorAll('[data-paquete]').forEach(a => {
    a.addEventListener('click', () => { document.getElementById('cPaquete').value = a.dataset.paquete; });
});

// Formulario: manda la solicitud al panel de SaiTeck (POST /api/solicitud).
// Si el servidor no responde bien, ofrece WhatsApp o correo para no perder al cliente.
const form = document.getElementById('contactForm');
const statusEl = document.getElementById('formStatus');
const CARGA = Date.now();
let solicitudId = null;

function textoSolicitud(d) {
    return [
        'Hola, me interesa SaiTeck.',
        `Nombre: ${d.nombre}`,
        d.negocio  && `Negocio: ${d.negocio}`,
        d.giro     && `Giro: ${d.giro}`,
        `Teléfono: ${d.telefono}`,
        d.correo   && `Correo: ${d.correo}`,
        `Plan de interés: ${d.plan}`,
        d.paquete  && `Paquete de productos: ${d.paquete}`,
        d.mensaje  && `Mensaje: ${d.mensaje}`
    ].filter(Boolean).join('\n');
}
const urlWhatsApp = (texto) => `https://wa.me/${CONTACTO.whatsapp}?text=${encodeURIComponent(texto)}`;
const urlCorreo = (texto) => `mailto:${CONTACTO.correo}?subject=${encodeURIComponent('Información sobre SaiTeck')}&body=${encodeURIComponent(texto)}`;

function estado(html, color) {
    statusEl.innerHTML = html;
    statusEl.style.color = color;
}
function respaldo(mensaje, texto) {
    estado(`${mensaje} Puedes enviarla por <a href="${urlWhatsApp(texto)}" target="_blank" rel="noopener" style="text-decoration:underline;">WhatsApp</a> o por <a href="${urlCorreo(texto)}" style="text-decoration:underline;">correo</a>.`, 'var(--c-peligro)');
}

form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const via = e.submitter?.dataset.via || 'panel';
    const d = Object.fromEntries(new FormData(form));
    const digitos = (d.telefono || '').replace(/\D/g, '');
    if (!d.nombre.trim() || !d.telefono.trim()) {
        estado('Escribe tu nombre y tu teléfono para poder contactarte.', 'var(--c-peligro)');
        return;
    }
    if (digitos.length < 10 || digitos.length > 15) {
        estado('Revisa tu teléfono: debe tener 10 dígitos (o hasta 15 con lada internacional).', 'var(--c-peligro)');
        return;
    }
    const texto = textoSolicitud(d);

    if (via === 'whatsapp' && CONTACTO.whatsapp) {
        window.open(urlWhatsApp(texto), '_blank', 'noopener');
        estado('¡Gracias! Termina de enviar tu mensaje en WhatsApp.', 'var(--c-exito)');
        return;
    }

    solicitudId = solicitudId || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
    const boton = form.querySelector('[data-via="panel"]');
    boton.disabled = true;
    estado('Enviando tu solicitud…', 'var(--ink-soft)');
    try {
        const r = await fetch('/api/solicitud', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id: solicitudId,
                nombre: d.nombre.trim().slice(0, 80),
                telefono: d.telefono.trim(),
                negocio: (d.negocio || '').trim().slice(0, 80),
                giro: (d.giro || '').slice(0, 60),
                correo: (d.correo || '').trim().slice(0, 120),
                plan: (d.plan || '').slice(0, 60),
                paquete: (d.paquete || '').slice(0, 60),
                mensaje: (d.mensaje || '').trim().slice(0, 1000),
                sitio: d.sitio || '',
                ms: Date.now() - CARGA
            })
        });
        let res = null;
        try { res = await r.json(); } catch (_) { res = null; }
        if (res && res.ok) {
            estado('¡Gracias! Recibimos tu solicitud y te contactaremos muy pronto.', 'var(--c-exito)');
            form.reset();
            solicitudId = null;
        } else if (res && res.codigo === 'datos') {
            estado(res.error || 'Revisa los datos del formulario.', 'var(--c-peligro)');
        } else {
            respaldo((res && res.error) || 'No pudimos enviar tu solicitud en este momento.', texto);
        }
    } catch (_) {
        respaldo('No pudimos enviar tu solicitud: revisa tu conexión.', texto);
    } finally {
        boton.disabled = false;
    }
});

// Menú móvil
const navToggle = document.getElementById('navToggle');
const navLinks = document.querySelector('.nav-links');
navToggle?.addEventListener('click', () => {
    const open = navLinks.style.display === 'flex';
    navLinks.style.display = open ? 'none' : 'flex';
    navLinks.style.cssText += open ? '' : 'position:absolute; top:96px; left:0; right:0; background:#fff; flex-direction:column; padding:24px 32px; border-bottom:1px solid #e3e6f2; gap:18px;';
});
navLinks.querySelectorAll('a').forEach(a => a.addEventListener('click', () => {
    if (getComputedStyle(navToggle).display !== 'none') navLinks.style.display = 'none';
}));

// Reveal on scroll
const revealEls = document.querySelectorAll('.reveal');
const io = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            entry.target.classList.add('in');
            io.unobserve(entry.target);
        }
    });
}, { threshold: 0.15 });
revealEls.forEach(el => io.observe(el));
