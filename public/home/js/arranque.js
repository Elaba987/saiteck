// arranque.js - Antes de pintar la página: marca que hay JavaScript y omite la
// cortina de entrada cuando se llega directo a una sección (#planes, #contacto…).
document.documentElement.classList.add('js');
if (location.hash) document.documentElement.classList.add('sin-cortina');
