// Normalización de teléfonos para WhatsApp. Se usa en el navegador (window.LuboxPhone)
// y en las funciones de Vercel (require('../lib/phone')).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LuboxPhone = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // Devuelve solo dígitos con código de país (formato que pide WhatsApp: 549XXXXXXXXXX),
  // o '' si el número no se puede interpretar.
  function normalizePhone(raw) {
    const source = String(raw || '').trim();
    let digits = source.replace(/\D/g, '');
    if (!digits) return '';
    const international = source.startsWith('+') || digits.startsWith('00');
    if (digits.startsWith('00')) digits = digits.slice(2);

    // Número de otro país escrito con + o 00: se respeta tal cual.
    if (international && !digits.startsWith('54')) return digits.length >= 8 && digits.length <= 15 ? digits : '';

    // Ningún código de área argentino empieza con 5: un 54 inicial es el código de país.
    let national = digits;
    if (international || (digits.startsWith('54') && digits.length >= 12)) {
      national = digits.slice(2);
      if (national.startsWith('9')) national = national.slice(1);
    }
    national = national.replace(/^0+/, '');

    // Formato local con 15 (ej. 0379 15 4123456 o 11 15 4582 9031): se quita el 15
    // que va después del código de área (2, 3 o 4 dígitos).
    if (national.length === 12) {
      for (const areaLength of [2, 3, 4]) {
        if (national.slice(areaLength, areaLength + 2) === '15') {
          national = national.slice(0, areaLength) + national.slice(areaLength + 2);
          break;
        }
      }
    }
    // Ningún código de área empieza con 15: es un celular escrito sin la característica.
    if (national.startsWith('15')) return '';
    return national.length === 10 ? `549${national}` : '';
  }

  function formatPhone(digits) {
    const d = String(digits || '').replace(/\D/g, '');
    if (!d.startsWith('549') || d.length !== 13) return d ? `+${d}` : '';
    const national = d.slice(3);
    if (national.startsWith('11')) return `+54 9 11 ${national.slice(2, 6)} ${national.slice(6)}`;
    return `+54 9 ${national.slice(0, 4)} ${national.slice(4)}`;
  }

  return { normalizePhone, formatPhone };
});
