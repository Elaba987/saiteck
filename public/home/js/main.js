// ============================================================
// DATOS DE CONTACTO — PENDIENTE: escribe aquí tu WhatsApp y tu correo.
// WhatsApp: código de país + número, solo dígitos (ej. 52 + 10 dígitos).
// ============================================================
const CONTACTO = {
    whatsapp: '',   // ej. '5215512345678'
    correo:   ''    // ej. 'contacto@tudominio.mx'
};

// Canales visibles en la sección de contacto
const channels = document.getElementById('contactChannels');
if (CONTACTO.whatsapp) {
    channels.insertAdjacentHTML('beforeend',
        `<a class="btn btn-whatsapp" target="_blank" rel="noopener" href="https://wa.me/${CONTACTO.whatsapp}?text=${encodeURIComponent('Hola, me interesa SaiTeck para mi negocio.')}">💬 WhatsApp</a>`);
}
if (CONTACTO.correo) {
    channels.insertAdjacentHTML('beforeend',
        `<a class="btn btn-ghost" href="mailto:${CONTACTO.correo}">✉️ ${CONTACTO.correo}</a>`);
}
if (!CONTACTO.whatsapp && !CONTACTO.correo) {
    document.querySelector('[data-via="whatsapp"]').remove();
    document.querySelector('[data-via="correo"]').textContent = 'Enviar solicitud';
} else {
    if (!CONTACTO.whatsapp) document.querySelector('[data-via="whatsapp"]').remove();
    if (!CONTACTO.correo)   document.querySelector('[data-via="correo"]').remove();
}

// Botones "Quiero el plan..." preseleccionan el plan en el formulario
document.querySelectorAll('[data-plan]').forEach(a => {
    a.addEventListener('click', () => { document.getElementById('cPlan').value = a.dataset.plan; });
});
document.querySelectorAll('[data-paquete]').forEach(a => {
    a.addEventListener('click', () => { document.getElementById('cPaquete').value = a.dataset.paquete; });
});

// Formulario: arma el mensaje y lo abre en WhatsApp o en el correo
const form = document.getElementById('contactForm');
const statusEl = document.getElementById('formStatus');
form.addEventListener('submit', (e) => {
    e.preventDefault();
    const via = e.submitter?.dataset.via || (CONTACTO.whatsapp ? 'whatsapp' : 'correo');
    const d = Object.fromEntries(new FormData(form));
    if (!d.nombre.trim() || !d.telefono.trim()) {
        statusEl.textContent = 'Escribe tu nombre y tu teléfono para poder contactarte.';
        statusEl.style.color = 'var(--c-peligro)';
        return;
    }
    const texto = [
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

    if (via === 'whatsapp' && CONTACTO.whatsapp) {
        window.open(`https://wa.me/${CONTACTO.whatsapp}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
    } else if (CONTACTO.correo) {
        location.href = `mailto:${CONTACTO.correo}?subject=${encodeURIComponent('Información sobre SaiTeck')}&body=${encodeURIComponent(texto)}`;
    } else {
        statusEl.textContent = 'Muy pronto podrás enviarnos tu mensaje desde aquí.';
        statusEl.style.color = 'var(--ink-soft)';
        return;
    }
    statusEl.textContent = '¡Gracias! Termina de enviar tu mensaje en la ventana que se abrió.';
    statusEl.style.color = 'var(--c-exito)';
});

// Asistente virtual (solo visual)
const vanessa = document.getElementById('vanessa');
const vanessaToggle = document.getElementById('vanessaToggle');
vanessaToggle.addEventListener('click', () => {
    const open = vanessa.classList.toggle('open');
    vanessaToggle.setAttribute('aria-expanded', open);
});
document.getElementById('vanessaClose').addEventListener('click', () => {
    vanessa.classList.remove('open');
    vanessaToggle.setAttribute('aria-expanded', false);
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
