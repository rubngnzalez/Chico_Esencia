// Facturas oficiales: emisión desde Pedidos o desde esta sección, listado,
// reimpresión A4 y anulación. Cada factura guarda una COPIA FJA (snapshot) de
// cliente, emisor, líneas e impuestos en oms_facturas: reimprimir años después
// da siempre el mismo documento aunque cambien los ajustes o el pedido.
// El número de factura lo teclea la administración en el momento de generarla
// (la base de datos lo obliga a ser único). La anulación no borra nada: deja
// el registro con el estado «anulada», como pide la práctica contable.
// Requiere la migración 2026-12-23-facturas.sql (tabla oms_facturas y columna
// facturacion de oms_ajustes).
import { sb, asegurar, mensajeError } from '../bd.js';
import { escapar, euro, fechaCorta, toast, abrirModal, confirmar, badgeEstado, etiquetaVacia } from '../api.js';

const ESTADOS = ['emitida', 'anulada'];

// Valores que usa el sistema cuando la pestaña Ajustes → Facturación está
// vacía. La fuente editable vive en Ajustes → Facturación (solo admin).
export const FACTURACION_DEFECTO = {
  emisor: {
    nombre: '',
    nif: '',
    direccion: '',
    cp: '',
    poblacion: '',
    provincia: '',
    pais: 'España',
    telefono: '',
    email: '',
    web: '',
  },
  logo: 'https://omshaddai.com/img/shin-logo.png',
  ivaPorcentaje: 21,
  ivaIncluido: true,
  irpfPorcentaje: 0,
  rePorcentaje: 0,
  prefijo: '',
  notas: '',
  pieLegal: '',
};

// Lectura tolerante de los ajustes: si la migración aún no está aplicada, la
// sección sigue funcionando con los valores por defecto (sin romper nada).
export async function ajustesFacturacion() {
  const base = JSON.parse(JSON.stringify(FACTURACION_DEFECTO));
  try {
    const fila = await asegurar(sb().from('oms_ajustes').select('facturacion').eq('id', 'general').maybeSingle());
    const guardado = fila?.facturacion || {};
    return {
      ...base,
      ...guardado,
      emisor: { ...base.emisor, ...(guardado.emisor || {}) },
    };
  } catch {
    return base;
  }
}

const METODO_ETIQUETA = {
  tarjeta: 'Tarjeta (Redsys)',
  bizum: 'Bizum',
  transferencia: 'Transferencia bancaria',
  contrareembolso: 'Contrarrembolso',
};

const redondear = (valor) => Math.round((Number(valor) || 0) * 100) / 100;

// Totales de la factura a partir del pedido y de los impuestos elegidos en el
// formulario. Dos modos:
//  · IVA incluido (B2C): el total es el que pagó el cliente; la base se
//    despeja (total / (1 + IVA)) y el IVA es la diferencia.
//  · IVA añadido (B2B): la base es subtotal + envío y el IVA se suma al total.
// El recargo de equivalencia (5,2 % con IVA 21 %, solo revendedores finales)
// se calcula sobre la base y se AÑADE al total en ambos modos. La retención
// de IRPF (si se usa) se calcula sobre la base y reduce el total.
export function calcularTotales(pedido, { ivaPorcentaje, ivaIncluido, irpfPorcentaje, rePorcentaje }) {
  const iva = Math.max(0, Number(ivaPorcentaje) || 0);
  const irpf = Math.max(0, Number(irpfPorcentaje) || 0);
  const re = Math.max(0, Number(rePorcentaje) || 0);
  const subtotal = redondear(pedido.subtotal);
  const envio = redondear(pedido.envio);
  const totalPagado = redondear(pedido.total);
  let baseImponible;
  let ivaImporte;
  let total;
  if (ivaIncluido) {
    total = totalPagado;
    baseImponible = redondear(total / (1 + iva / 100));
    ivaImporte = redondear(total - baseImponible);
  } else {
    baseImponible = redondear(subtotal + envio);
    ivaImporte = redondear((baseImponible * iva) / 100);
    total = redondear(baseImponible + ivaImporte);
  }
  const reImporte = re > 0 ? redondear((baseImponible * re) / 100) : 0;
  const irpfImporte = irpf > 0 ? redondear((baseImponible * irpf) / 100) : 0;
  total = redondear(total + reImporte - irpfImporte);
  return { subtotal, envio, iva, ivaIncluido: Boolean(ivaIncluido), baseImponible, ivaImporte, re, reImporte, irpf, irpfImporte, total };
}

export default async function (contenedor, contexto) {
  const esAdmin = contexto.usuario.rol === 'admin';

  contenedor.innerHTML = `
    <div class="barra-herramientas">
      <label class="texto-suave" for="filtro-estado-facturas">Estado:</label>
      <select id="filtro-estado-facturas" class="selector-filtro">
        <option value="">Todos</option>
        ${ESTADOS.map((e) => `<option value="${e}" ${e === 'emitida' ? 'selected' : ''}>${e.charAt(0).toUpperCase() + e.slice(1)}</option>`).join('')}
      </select>
      <span class="texto-suave">El número de factura se teclea al generar cada una.</span>
      ${esAdmin ? '<button id="boton-nueva-factura" class="boton boton-primario boton-pequeno" type="button" style="margin-left:auto;">+ Nueva factura</button>' : ''}
    </div>
    <div id="zona-facturas" class="zona-tabla"><p class="cargando">Cargando facturas…</p></div>`;

  const zona = contenedor.querySelector('#zona-facturas');
  let filtroEstado = 'emitida';
  let facturas = [];

  async function cargar() {
    zona.innerHTML = '<p class="cargando">Cargando facturas…</p>';
    try {
      let consulta = sb().from('oms_facturas').select('*').order('creado_en', { ascending: false }).limit(300);
      if (filtroEstado) consulta = consulta.eq('estado', filtroEstado);
      facturas = (await asegurar(consulta)) || [];
      pintar();
    } catch (error) {
      zona.innerHTML = etiquetaVacia(`No se pudieron cargar las facturas: ${error.message}. ¿Falta aplicar la migración 2026-12-23-facturas.sql?`);
    }
  }

  function nombreCliente(factura) {
    const cliente = factura.cliente || {};
    return [cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || cliente.email || '—';
  }

  function pintar() {
    if (!facturas.length) {
      zona.innerHTML = etiquetaVacia('No hay facturas con este filtro. Se generan desde Pedidos (botón «Generar factura») o con «+ Nueva factura» (desde un pedido o manual, sin pedido).');
      return;
    }
    zona.innerHTML = `
      <table class="tabla">
        <thead><tr><th>Número</th><th>Fecha</th><th>Cliente</th><th>Total</th><th>Estado</th><th class="alineado-derecha">Acciones</th></tr></thead>
        <tbody>
          ${facturas.map((f) => `
          <tr data-id="${escapar(f.id)}">
            <td><strong>${escapar(f.numero)}</strong></td>
            <td class="texto-suave">${fechaCorta(f.fecha)}</td>
            <td>${escapar(nombreCliente(f))}<br><span class="texto-suave">${escapar(f.cliente?.email || '')}</span></td>
            <td><strong>${euro(f.total)}</strong></td>
            <td>${badgeEstado(f.estado)}</td>
            <td class="alineado-derecha">
              <button class="boton boton-fantasma boton-pequeno" data-accion="ver" type="button">Ver / Imprimir</button>
              ${esAdmin && f.estado === 'emitida' ? '<button class="boton boton-fantasma boton-pequeno" data-accion="editar" type="button">Editar</button>' : ''}
              ${esAdmin && f.estado === 'emitida' ? '<button class="boton boton-fantasma boton-pequeno" data-accion="enviar" type="button">Enviar por email</button>' : ''}
              ${esAdmin && f.estado === 'emitida' ? '<button class="boton boton-fantasma boton-pequeno" data-accion="anular" type="button">Anular</button>' : ''}
            </td>
          </tr>`).join('')}
        </tbody>
      </table>`;
  }

  zona.addEventListener('change', (evento) => {
    if (evento.target.id !== 'filtro-estado-facturas') return;
    filtroEstado = evento.target.value;
    cargar();
  });

  zona.addEventListener('click', async (evento) => {
    const boton = evento.target.closest('button[data-accion]');
    if (!boton) return;
    const factura = facturas.find((f) => f.id === boton.closest('tr').dataset.id);
    if (!factura) return;
    if (boton.dataset.accion === 'ver') {
      imprimirFactura(factura);
    } else if (boton.dataset.accion === 'editar') {
      abrirEditarFactura(factura, { alGuardar: cargar });
    } else if (boton.dataset.accion === 'enviar') {
      abrirEnviarFactura(factura, { alGuardar: cargar });
    } else if (boton.dataset.accion === 'anular') {
      await anular(factura);
    }
  });

  async function anular(factura) {
    const seguro = await confirmar(
      'Anular factura',
      `La factura ${factura.numero} quedará marcada como ANULADA (no se borra: queda trazada) y ya no podrá reimprimirse como válida. ¿Continuar?`,
      'Anular factura'
    );
    if (!seguro) return;
    try {
      const error = (await sb().from('oms_facturas').update({ estado: 'anulada' }).eq('id', factura.id)).error;
      if (error) throw new Error(mensajeError(error));
      toast(`Factura ${factura.numero} anulada.`);
      await cargar();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  const botonNueva = contenedor.querySelector('#boton-nueva-factura');
  if (botonNueva) {
    botonNueva.addEventListener('click', () => {
      const eleccion = abrirModal('Nueva factura', `
        <div style="display:flex; flex-direction:column; gap:.7rem;">
          <button type="button" class="boton boton-primario" data-desde-pedido>Desde un pedido existente</button>
          <button type="button" class="boton boton-fantasma" data-manual>Factura manual (sin pedido)</button>
          <p class="texto-suave" style="margin:.2rem 0 0;">«Manual» es para ventas que no pasaron por la web (en persona, en el taller…): escribes cliente y líneas a mano y la factura se guarda igualmente en el historial.</p>
        </div>`, '30rem');

      eleccion.cuerpo.querySelector('[data-desde-pedido]').addEventListener('click', async () => {
        eleccion.cerrar();
        try {
          const pedido = await elegirPedido();
          if (!pedido) return;
          const lineas = (await asegurar(sb().from('oms_pedidos_lineas').select('*').eq('pedido', pedido.id).order('creado_en'))) || [];
          abrirGenerarFactura({ pedido, lineas, alGuardar: cargar });
        } catch (error) {
          toast(error.message, 'error');
        }
      });

      eleccion.cuerpo.querySelector('[data-manual]').addEventListener('click', () => {
        eleccion.cerrar();
        abrirFacturaManual({ alGuardar: cargar });
      });
    });
  }

  await cargar();
}

// Selector de pedido para «+ Nueva factura»: pagados primero, se ocultan los
// cancelados y los que ya tienen una factura viva.
async function elegirPedido() {
  const pedidos = (await asegurar(
    sb().from('oms_pedidos').select('id, numero, numero_publico, cliente, subtotal, envio, total, estado, metodo, creado_en').order('creado_en', { ascending: false }).limit(200)
  )) || [];
  const facturados = new Set(
    ((await asegurar(sb().from('oms_facturas').select('pedido').eq('estado', 'emitida').not('pedido', 'is', null))) || []).map((f) => f.pedido)
  );
  const orden = { pagado: 0, enviado: 1, entregado: 2, pendiente: 3 };
  const disponibles = pedidos
    .filter((p) => p.estado !== 'cancelado' && !facturados.has(p.id))
    .sort((a, b) => (orden[a.estado] ?? 9) - (orden[b.estado] ?? 9));
  if (!disponibles.length) {
    toast('No hay pedidos pendientes de facturar (los cancelados y los ya facturados no aparecen).', 'error');
    return null;
  }
  const nombreDe = (p) => {
    const c = p.cliente || {};
    return [c.nombre, c.apellidos].filter(Boolean).join(' ') || c.email || '—';
  };
  const numeroDe = (p) => p.numero_publico || p.numero;

  return new Promise((resolver) => {
    const modal = abrirModal('Nueva factura · elige el pedido', `
      <form class="formulario">
        <label>Pedido a facturar</label>
        <select name="pedido" size="${Math.min(10, disponibles.length)}" style="width:100%;">
          ${disponibles.map((p) => `<option value="${escapar(p.id)}">${escapar(numeroDe(p))} · ${escapar(fechaCorta(p.creado_en))} · ${escapar(nombreDe(p))} · ${euro(p.total)} · ${escapar(p.estado)}</option>`).join('')}
        </select>
        <p class="texto-suave">Los pedidos ya facturados y los cancelados no aparecen en la lista.</p>
        <div class="modal-acciones">
          <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
          <button type="submit" class="boton boton-primario">Continuar</button>
        </div>
      </form>`, '36rem');

    modal.cuerpo.querySelector('[data-cancelar]').addEventListener('click', () => { modal.cerrar(); resolver(null); });
    modal.cuerpo.querySelector('form').addEventListener('submit', (evento) => {
      evento.preventDefault();
      const pedido = disponibles.find((p) => p.id === evento.target.elements.pedido.value);
      modal.cerrar();
      resolver(pedido || null);
    });
  });
}

// ─── Generación de la factura (compartido con Pedidos) ─────────────────────

// Último número de factura emitido, para sugerir el siguiente si el prefijo
// coincide (el número SIEMPRE lo teclea la administración: la sugerencia es
// solo orientativa y editable).
async function sugerirNumero(prefijo) {
  try {
    const ultima = (await asegurar(
      sb().from('oms_facturas').select('numero').order('creado_en', { ascending: false }).limit(1)
    ))?.[0]?.numero || '';
    const digitos = (ultima.match(/(\d+)[^\d]*$/) || [])[1];
    if (!digitos) return '';
    const siguiente = String(Number.parseInt(digitos, 10) + 1).padStart(digitos.length, '0');
    const cuerpoUltima = ultima.slice(0, ultima.length - digitos.length);
    const cuerpoPrefijo = String(prefijo || '').trim();
    return cuerpoPrefijo && cuerpoUltima === cuerpoPrefijo ? cuerpoPrefijo + siguiente : siguiente;
  } catch {
    return '';
  }
}

const hoyIso = () => new Date().toISOString().slice(0, 10);

// Diálogo de emisión: pide número (manual), fecha e impuestos, calcula
// totales, guarda el snapshot y abre la factura lista para imprimir/PDF.
export function abrirGenerarFactura({ pedido, lineas = [], alGuardar = null }) {
  const cliente = pedido.cliente || {};

  (async () => {
    const ajustes = await ajustesFacturacion();
    const prefijo = String(ajustes.prefijo || '').trim();
    const sugerencia = await sugerirNumero(prefijo);
    const nombrePedido = pedido.numero_publico || pedido.numero;

    const modal = abrirModal(`Generar factura del pedido ${nombrePedido}`, `
      <form class="formulario">
        <p class="texto-suave">Cliente: <strong>${escapar([cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || cliente.email || '—')}</strong>
          · Total pedido: <strong>${euro(pedido.total)}</strong> · ${lineas.length} línea(s)</p>
        <div class="formulario-grid">
          <div>
            <label>Número de factura *</label>
            <input name="numero" required maxlength="30" placeholder="p. ej. ${escapar(prefijo ? prefijo + '001' : '2026/001')}" value="${escapar(sugerencia)}">
            <p class="texto-suave" style="margin:.3rem 0 0;">Teclea el número de tu serie oficial. No puede repetirse.</p>
          </div>
          <div>
            <label>Fecha de la factura</label>
            <input name="fecha" type="date" value="${hoyIso()}" required>
          </div>
          <div>
            <label>IVA (%)</label>
            <input name="iva" type="number" min="0" max="100" step="0.5" value="${escapar(ajustes.ivaPorcentaje ?? 21)}">
          </div>
          <div>
            <label>Retención IRPF (%) — 0 = sin retención</label>
            <input name="irpf" type="number" min="0" max="100" step="0.5" value="${escapar(ajustes.irpfPorcentaje ?? 0)}">
          </div>
          <div>
            <label>Recargo de equivalencia (%) — 0 = sin recargo</label>
            <input name="re" type="number" min="0" max="100" step="0.1" value="${escapar(ajustes.rePorcentaje ?? 0)}">
          </div>
        </div>
        <label class="interruptor"><input type="checkbox" name="ivaIncluido" ${ajustes.ivaIncluido !== false ? 'checked' : ''}><span class="interruptor-pista"></span>
          Los precios del pedido ya incluyen IVA (habitual en venta a particular)</label>
        <p class="totales-pedido" data-resumen>—</p>
        <label>Notas visibles en la factura</label>
        <textarea name="notas" rows="2" placeholder="p. ej. Pago recibido por transferencia el …">${escapar(ajustes.notas || '')}</textarea>
        <label>Texto legal del pie</label>
        <textarea name="pieLegal" rows="3" placeholder="Deja vacío para no añadir pie legal">${escapar(ajustes.pieLegal || '')}</textarea>
        <div class="modal-acciones">
          <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
          <button type="submit" class="boton boton-primario">Emitir e imprimir</button>
        </div>
      </form>`, '38rem');

    const cuerpo = modal.cuerpo;
    const resumen = cuerpo.querySelector('[data-resumen]');
    const recalcular = () => {
      const totales = calcularTotales(pedido, {
        ivaPorcentaje: cuerpo.querySelector('input[name="iva"]').value,
        ivaIncluido: cuerpo.querySelector('input[name="ivaIncluido"]').checked,
        irpfPorcentaje: cuerpo.querySelector('input[name="irpf"]').value,
        rePorcentaje: cuerpo.querySelector('input[name="re"]').value,
      });
      resumen.innerHTML = `Base imponible: <strong>${euro(totales.baseImponible)}</strong>
        · IVA (${escapar(totales.iva)}%): <strong>${euro(totales.ivaImporte)}</strong>
        ${totales.reImporte > 0 ? `· Recargo equiv. (${escapar(totales.re)}%): <strong>${euro(totales.reImporte)}</strong>` : ''}
        ${totales.irpfImporte > 0 ? `· Retención IRPF (${escapar(totales.irpf)}%): <strong>−${euro(totales.irpfImporte)}</strong>` : ''}
        · <strong>Total factura: ${euro(totales.total)}</strong>`;
    };
    cuerpo.addEventListener('input', recalcular);
    cuerpo.addEventListener('change', recalcular);
    recalcular();

    cuerpo.querySelector('[data-cancelar]').addEventListener('click', modal.cerrar);
    cuerpo.querySelector('form').addEventListener('submit', async (evento) => {
      evento.preventDefault();
      const campos = evento.target.elements;
      const numero = campos.numero.value.trim();
      if (!numero) {
        toast('Escribe el número de factura.', 'error');
        return;
      }
      const botonEmitir = evento.target.querySelector('button[type="submit"]');
      botonEmitir.disabled = true;
      try {
        const duplicado = (await sb().from('oms_facturas').select('id').eq('numero', numero).maybeSingle()).data;
        if (duplicado) throw new Error(`Ya existe una factura con el número «${numero}». Usa otro número.`);
        const totales = calcularTotales(pedido, {
          ivaPorcentaje: campos.iva.value,
          ivaIncluido: campos.ivaIncluido.checked,
          irpfPorcentaje: campos.irpf.value,
          rePorcentaje: campos.re.value,
        });
        const factura = {
          numero,
          pedido: pedido.id,
          cliente: { ...cliente },
          emisor: { ...ajustes.emisor },
          lineas: lineas.map((l) => ({
            codigo: l.codigo || '',
            nombre: l.nombre || '',
            cantidad: l.cantidad || 0,
            precio_unitario: Number(l.precio_unitario) || 0,
          })),
          fecha: campos.fecha.value || hoyIso(),
          subtotal: totales.subtotal,
          envio: totales.envio,
          iva_porcentaje: totales.iva,
          iva_incluido: totales.ivaIncluido,
          iva_importe: totales.ivaImporte,
          base_imponible: totales.baseImponible,
          irpf_porcentaje: totales.irpf,
          irpf_importe: totales.irpfImporte,
          re_porcentaje: totales.re,
          re_importe: totales.reImporte,
          total: totales.total,
          metodo: METODO_ETIQUETA[pedido.metodo] || pedido.metodo || '',
          notas: campos.notas.value.trim(),
          pie_legal: campos.pieLegal.value.trim(),
          logo: ajustes.logo || FACTURACION_DEFECTO.logo,
          estado: 'emitida',
        };
        const { data: creada, error } = await sb().from('oms_facturas').insert(factura).select('*').single();
        if (error) {
          throw new Error(error.code === '23505'
            ? `El número «${numero}» ya está usado por otra factura (la base de datos lo confirma).`
            : mensajeError(error));
        }
        modal.cerrar();
        toast(`Factura ${creada.numero} emitida.`);
        imprimirFactura(creada);
        if (alGuardar) await alGuardar();
      } catch (error) {
        toast(error.message, 'error');
        botonEmitir.disabled = false;
      }
    });
  })();
}

// ─── Factura manual (sin pedido) ────────────────────────────────────────────

// Emisión libre para ventas que no pasaron por la web (en persona, en el
// taller…): el cliente y las líneas se escriben a mano y la factura se guarda
// con pedido = NULL en oms_facturas, igual de válida y reimprimible. Los
// totales usan la MISMA lógica que los pedidos: si «IVA incluido», los
// precios de las líneas ya lo llevan y la base se despeja del total; si no,
// el IVA se añade sobre la base. RE se añade y IRPF se descuenta.
export async function abrirFacturaManual({ alGuardar = null } = {}) {
  const ajustes = await ajustesFacturacion();
  const prefijo = String(ajustes.prefijo || '').trim();
  const sugerencia = await sugerirNumero(prefijo);

  const modal = abrirModal('Factura manual (sin pedido)', `
    <form class="formulario">
      <h4 style="margin:0 0 .6rem;">Cliente</h4>
      <div class="formulario-grid">
        <div><label>Nombre o razón social *</label><input name="nombre" required></div>
        <div><label>Apellidos (si son persona física)</label><input name="apellidos"></div>
        <div><label>NIF / DNI</label><input name="nif"></div>
        <div><label>Correo electrónico</label><input name="email" type="email"></div>
        <div style="grid-column:1/-1;"><label>Dirección</label><input name="direccion"></div>
        <div><label>Código postal</label><input name="cp"></div>
        <div><label>Población</label><input name="poblacion"></div>
        <div><label>Provincia</label><input name="provincia"></div>
        <div><label>País</label><input name="pais" value="${escapar(ajustes.emisor?.pais || 'España')}"></div>
      </div>

      <h4 style="margin:1.2rem 0 .6rem;">Líneas</h4>
      <div data-lineas></div>
      <button type="button" class="boton boton-fantasma boton-pequeno" data-anyadir>+ Añadir línea</button>

      <div class="formulario-grid" style="margin-top:1.1rem;">
        <div><label>Envío (€)</label><input name="envio" type="number" min="0" step="0.01" value="0"></div>
        <div><label>Método de pago</label><input name="metodo" placeholder="p. ej. Efectivo, Bizum…"></div>
        <div><label>Número de factura *</label>
          <input name="numero" required maxlength="30" placeholder="p. ej. ${escapar(prefijo ? prefijo + '001' : '2026/001')}" value="${escapar(sugerencia)}">
          <p class="texto-suave" style="margin:.3rem 0 0;">Teclea el número de tu serie oficial. No puede repetirse.</p>
        </div>
        <div><label>Fecha de la factura</label><input name="fecha" type="date" value="${hoyIso()}" required></div>
        <div><label>IVA (%)</label><input name="iva" type="number" min="0" max="100" step="0.5" value="${escapar(ajustes.ivaPorcentaje ?? 21)}"></div>
        <div><label>Retención IRPF (%) — 0 = sin retención</label><input name="irpf" type="number" min="0" max="100" step="0.5" value="${escapar(ajustes.irpfPorcentaje ?? 0)}"></div>
        <div><label>Recargo de equivalencia (%) — 0 = sin recargo</label><input name="re" type="number" min="0" max="100" step="0.1" value="${escapar(ajustes.rePorcentaje ?? 0)}"></div>
      </div>
      <label class="interruptor"><input type="checkbox" name="ivaIncluido" ${ajustes.ivaIncluido !== false ? 'checked' : ''}><span class="interruptor-pista"></span>
        Los precios de las líneas ya incluyen IVA (habitual en venta a particular)</label>
      <p class="totales-pedido" data-resumen>—</p>
      <label>Notas visibles en la factura</label>
      <textarea name="notas" rows="2" placeholder="p. ej. Venta directa en el taller. Pago en efectivo.">${escapar(ajustes.notas || '')}</textarea>
      <label>Texto legal del pie</label>
      <textarea name="pieLegal" rows="3" placeholder="Deja vacío para no añadir pie legal">${escapar(ajustes.pieLegal || '')}</textarea>
      <div class="modal-acciones">
        <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
        <button type="submit" class="boton boton-primario">Emitir e imprimir</button>
      </div>
    </form>`, '42rem');

  const cuerpo = modal.cuerpo;
  const formulario = cuerpo.querySelector('form');
  const zonaLineas = cuerpo.querySelector('[data-lineas]');
  const resumen = cuerpo.querySelector('[data-resumen]');

  const lineaHtml = () => `
    <div class="factura-linea-manual" style="display:grid; grid-template-columns: 1fr 4.2rem 5.6rem 2rem; gap:.5rem; margin-bottom:.5rem;">
      <input name="l_nombre" placeholder="Concepto (p. ej. Esencia de Umbral 50 ml)">
      <input name="l_cantidad" type="number" min="0" step="1" value="1" aria-label="Cantidad" placeholder="Cant.">
      <input name="l_precio" type="number" min="0" step="0.01" placeholder="0.00" aria-label="Precio unitario (€)">
      <button type="button" class="boton boton-fantasma boton-pequeno" data-quitar title="Quitar línea">✕</button>
    </div>`;
  zonaLineas.innerHTML = lineaHtml();

  cuerpo.querySelector('[data-anyadir]').addEventListener('click', () => {
    zonaLineas.insertAdjacentHTML('beforeend', lineaHtml());
    zonaLineas.lastElementChild.querySelector('input[name="l_nombre"]').focus();
  });
  zonaLineas.addEventListener('click', (evento) => {
    const boton = evento.target.closest('[data-quitar]');
    if (!boton) return;
    if (zonaLineas.children.length > 1) boton.closest('.factura-linea-manual').remove();
    else toast('La factura necesita al menos una línea.', 'error');
  });

  function leerLineas() {
    const lineas = [...zonaLineas.querySelectorAll('.factura-linea-manual')].map((fila) => ({
      nombre: fila.querySelector('input[name="l_nombre"]').value.trim(),
      cantidad: Number(fila.querySelector('input[name="l_cantidad"]').value) || 0,
      precio: Number(fila.querySelector('input[name="l_precio"]').value) || 0,
    })).filter((l) => l.nombre);
    const subtotal = redondear(lineas.reduce((suma, l) => suma + l.cantidad * l.precio, 0));
    const envio = redondear(formulario.elements.envio.value);
    return { lineas, subtotal, envio };
  }

  function recalcular() {
    const { lineas, subtotal, envio } = leerLineas();
    const pedidoManual = { subtotal, envio, total: redondear(subtotal + envio) };
    const totales = calcularTotales(pedidoManual, {
      ivaPorcentaje: formulario.elements.iva.value,
      ivaIncluido: formulario.elements.ivaIncluido.checked,
      irpfPorcentaje: formulario.elements.irpf.value,
      rePorcentaje: formulario.elements.re.value,
    });
    resumen.innerHTML = `Subtotal líneas: <strong>${euro(subtotal)}</strong>
      · Base imponible: <strong>${euro(totales.baseImponible)}</strong>
      · IVA (${escapar(totales.iva)}%): <strong>${euro(totales.ivaImporte)}</strong>
      ${totales.reImporte > 0 ? `· Recargo equiv. (${escapar(totales.re)}%): <strong>${euro(totales.reImporte)}</strong>` : ''}
      ${totales.irpfImporte > 0 ? `· Retención IRPF (${escapar(totales.irpf)}%): <strong>−${euro(totales.irpfImporte)}</strong>` : ''}
      · <strong>Total factura: ${euro(totales.total)}</strong>`;
    return { lineas, subtotal, envio, totales };
  }
  cuerpo.addEventListener('input', recalcular);
  cuerpo.addEventListener('change', recalcular);
  recalcular();

  cuerpo.querySelector('[data-cancelar]').addEventListener('click', modal.cerrar);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const numero = campos.numero.value.trim();
    if (!numero) {
      toast('Escribe el número de factura.', 'error');
      return;
    }
    const botonEmitir = formulario.querySelector('button[type="submit"]');
    botonEmitir.disabled = true;
    try {
      const duplicado = (await sb().from('oms_facturas').select('id').eq('numero', numero).maybeSingle()).data;
      if (duplicado) throw new Error(`Ya existe una factura con el número «${numero}». Usa otro número.`);
      const { lineas, subtotal, envio, totales } = recalcular();
      if (!lineas.length) throw new Error('Añade al menos una línea con concepto.');
      const factura = {
        numero,
        pedido: null,
        cliente: {
          nombre: campos.nombre.value.trim(),
          apellidos: campos.apellidos.value.trim(),
          nif: campos.nif.value.trim(),
          email: campos.email.value.trim(),
          direccion: campos.direccion.value.trim(),
          cp: campos.cp.value.trim(),
          poblacion: campos.poblacion.value.trim(),
          provincia: campos.provincia.value.trim(),
          pais: campos.pais.value.trim(),
        },
        emisor: { ...ajustes.emisor },
        lineas: lineas.map((l) => ({
          codigo: '',
          nombre: l.nombre,
          cantidad: l.cantidad,
          precio_unitario: l.precio,
        })),
        fecha: campos.fecha.value || hoyIso(),
        subtotal,
        envio,
        iva_porcentaje: totales.iva,
        iva_incluido: totales.ivaIncluido,
        iva_importe: totales.ivaImporte,
        base_imponible: totales.baseImponible,
        irpf_porcentaje: totales.irpf,
        irpf_importe: totales.irpfImporte,
        re_porcentaje: totales.re,
        re_importe: totales.reImporte,
        total: totales.total,
        metodo: campos.metodo.value.trim(),
        notas: campos.notas.value.trim(),
        pie_legal: campos.pieLegal.value.trim(),
        logo: ajustes.logo || FACTURACION_DEFECTO.logo,
        estado: 'emitida',
      };
      const { data: creada, error } = await sb().from('oms_facturas').insert(factura).select('*').single();
      if (error) {
        throw new Error(error.code === '23505'
          ? `El número «${numero}» ya está usado por otra factura (la base de datos lo confirma).`
          : mensajeError(error));
      }
      modal.cerrar();
      toast(`Factura ${creada.numero} emitida.`);
      imprimirFactura(creada);
      if (alGuardar) await alGuardar();
    } catch (error) {
      toast(error.message, 'error');
      botonEmitir.disabled = false;
    }
  });
}

// ─── Edición de una factura ya emitida ─────────────────────────────────────

// La factura es una COPIA FJA de sus datos: editarla reescribe esa copia
// (cliente, líneas, fecha, número, impuestos, notas…) y recalcula los
// totales con la misma lógica que la emisión. Solo administración (además
// lo obliga la política RLS de escritura). Las anuladas no se pueden editar.
export function abrirEditarFactura(factura, { alGuardar = null } = {}) {
  const cliente = factura.cliente || {};
  const lineasGuardadas = (factura.lineas || []).filter((l) => l.nombre);

  const modal = abrirModal(`Editar factura ${factura.numero}`, `
    <form class="formulario">
      <h4 style="margin:0 0 .6rem;">Cliente</h4>
      <div class="formulario-grid">
        <div><label>Nombre o razón social</label><input name="nombre" value="${escapar(cliente.nombre || '')}"></div>
        <div><label>Apellidos</label><input name="apellidos" value="${escapar(cliente.apellidos || '')}"></div>
        <div><label>NIF / DNI</label><input name="nif" value="${escapar(cliente.nif || '')}"></div>
        <div><label>Correo electrónico</label><input name="email" type="email" value="${escapar(cliente.email || '')}"></div>
        <div style="grid-column:1/-1;"><label>Dirección</label><input name="direccion" value="${escapar(cliente.direccion || '')}"></div>
        <div><label>Código postal</label><input name="cp" value="${escapar(cliente.cp || '')}"></div>
        <div><label>Población</label><input name="poblacion" value="${escapar(cliente.poblacion || '')}"></div>
        <div><label>Provincia</label><input name="provincia" value="${escapar(cliente.provincia || '')}"></div>
        <div><label>País</label><input name="pais" value="${escapar(cliente.pais || '')}"></div>
      </div>

      <h4 style="margin:1.2rem 0 .6rem;">Líneas</h4>
      <div data-lineas></div>
      <button type="button" class="boton boton-fantasma boton-pequeno" data-anyadir>+ Añadir línea</button>

      <div class="formulario-grid" style="margin-top:1.1rem;">
        <div><label>Envío (€)</label><input name="envio" type="number" min="0" step="0.01" value="${escapar(redondear(factura.envio) || 0)}"></div>
        <div><label>Método de pago</label><input name="metodo" value="${escapar(factura.metodo || '')}"></div>
        <div><label>Número de factura *</label>
          <input name="numero" required maxlength="30" value="${escapar(factura.numero || '')}">
          <p class="texto-suave" style="margin:.3rem 0 0;">Si lo cambias, no puede coincidir con otra factura.</p>
        </div>
        <div><label>Fecha de la factura</label><input name="fecha" type="date" value="${escapar(factura.fecha || hoyIso())}" required></div>
        <div><label>IVA (%)</label><input name="iva" type="number" min="0" max="100" step="0.5" value="${escapar(factura.iva_porcentaje ?? 21)}"></div>
        <div><label>Retención IRPF (%) — 0 = sin retención</label><input name="irpf" type="number" min="0" max="100" step="0.5" value="${escapar(factura.irpf_porcentaje ?? 0)}"></div>
        <div><label>Recargo de equivalencia (%) — 0 = sin recargo</label><input name="re" type="number" min="0" max="100" step="0.1" value="${escapar(factura.re_porcentaje ?? 0)}"></div>
      </div>
      <label class="interruptor"><input type="checkbox" name="ivaIncluido" ${factura.iva_incluido !== false ? 'checked' : ''}><span class="interruptor-pista"></span>
        Los precios de las líneas ya incluyen IVA</label>
      <p class="totales-pedido" data-resumen>—</p>
      <label>Notas visibles en la factura</label>
      <textarea name="notas" rows="2">${escapar(factura.notas || '')}</textarea>
      <label>Texto legal del pie</label>
      <textarea name="pieLegal" rows="3">${escapar(factura.pie_legal || '')}</textarea>
      <div class="modal-acciones">
        <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
        <button type="submit" class="boton boton-primario">Guardar cambios</button>
      </div>
    </form>`, '42rem');

  const cuerpo = modal.cuerpo;
  const formulario = cuerpo.querySelector('form');
  const zonaLineas = cuerpo.querySelector('[data-lineas]');
  const resumen = cuerpo.querySelector('[data-resumen]');

  const lineaHtml = (linea = {}) => `
    <div class="factura-linea-manual" style="display:grid; grid-template-columns: 1fr 4.2rem 5.6rem 2rem; gap:.5rem; margin-bottom:.5rem;">
      <input name="l_nombre" placeholder="Concepto (p. ej. Esencia de Umbral 50 ml)" value="${escapar(linea.nombre || '')}">
      <input name="l_cantidad" type="number" min="0" step="1" value="${escapar(linea.cantidad ?? 1)}" aria-label="Cantidad" placeholder="Cant.">
      <input name="l_precio" type="number" min="0" step="0.01" value="${escapar(linea.precio_unitario ?? '')}" aria-label="Precio unitario (€)" placeholder="0.00">
      <button type="button" class="boton boton-fantasma boton-pequeno" data-quitar title="Quitar línea">✕</button>
    </div>`;
  zonaLineas.innerHTML = (lineasGuardadas.length ? lineasGuardadas : [{}]).map((l) => lineaHtml(l)).join('');

  cuerpo.querySelector('[data-anyadir]').addEventListener('click', () => {
    zonaLineas.insertAdjacentHTML('beforeend', lineaHtml());
    zonaLineas.lastElementChild.querySelector('input[name="l_nombre"]').focus();
  });
  zonaLineas.addEventListener('click', (evento) => {
    const boton = evento.target.closest('[data-quitar]');
    if (!boton) return;
    if (zonaLineas.children.length > 1) boton.closest('.factura-linea-manual').remove();
    else toast('La factura necesita al menos una línea.', 'error');
  });

  function leerLineas() {
    const lineas = [...zonaLineas.querySelectorAll('.factura-linea-manual')].map((fila, indice) => ({
      codigo: lineasGuardadas[indice]?.codigo || '',
      nombre: fila.querySelector('input[name="l_nombre"]').value.trim(),
      cantidad: Number(fila.querySelector('input[name="l_cantidad"]').value) || 0,
      precio: Number(fila.querySelector('input[name="l_precio"]').value) || 0,
    })).filter((l) => l.nombre);
    const subtotal = redondear(lineas.reduce((suma, l) => suma + l.cantidad * l.precio, 0));
    const envio = redondear(formulario.elements.envio.value);
    return { lineas, subtotal, envio };
  }

  function recalcular() {
    const { lineas, subtotal, envio } = leerLineas();
    const pedidoManual = { subtotal, envio, total: redondear(subtotal + envio) };
    const totales = calcularTotales(pedidoManual, {
      ivaPorcentaje: formulario.elements.iva.value,
      ivaIncluido: formulario.elements.ivaIncluido.checked,
      irpfPorcentaje: formulario.elements.irpf.value,
      rePorcentaje: formulario.elements.re.value,
    });
    resumen.innerHTML = `Subtotal líneas: <strong>${euro(subtotal)}</strong>
      · Base imponible: <strong>${euro(totales.baseImponible)}</strong>
      · IVA (${escapar(totales.iva)}%): <strong>${euro(totales.ivaImporte)}</strong>
      ${totales.reImporte > 0 ? `· Recargo equiv. (${escapar(totales.re)}%): <strong>${euro(totales.reImporte)}</strong>` : ''}
      ${totales.irpfImporte > 0 ? `· Retención IRPF (${escapar(totales.irpf)}%): <strong>−${euro(totales.irpfImporte)}</strong>` : ''}
      · <strong>Total factura: ${euro(totales.total)}</strong>`;
    return { lineas, subtotal, envio, totales };
  }
  cuerpo.addEventListener('input', recalcular);
  cuerpo.addEventListener('change', recalcular);
  recalcular();

  cuerpo.querySelector('[data-cancelar]').addEventListener('click', modal.cerrar);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const numero = campos.numero.value.trim();
    if (!numero) {
      toast('Escribe el número de factura.', 'error');
      return;
    }
    const botonGuardar = formulario.querySelector('button[type="submit"]');
    botonGuardar.disabled = true;
    try {
      if (numero !== factura.numero) {
        const duplicado = (await sb().from('oms_facturas').select('id').eq('numero', numero).neq('id', factura.id).maybeSingle()).data;
        if (duplicado) throw new Error(`Ya existe otra factura con el número «${numero}». Usa otro número.`);
      }
      const { lineas, subtotal, envio, totales } = recalcular();
      if (!lineas.length) throw new Error('La factura necesita al menos una línea con concepto.');
      const cambios = {
        numero,
        cliente: {
          nombre: campos.nombre.value.trim(),
          apellidos: campos.apellidos.value.trim(),
          nif: campos.nif.value.trim(),
          email: campos.email.value.trim(),
          direccion: campos.direccion.value.trim(),
          cp: campos.cp.value.trim(),
          poblacion: campos.poblacion.value.trim(),
          provincia: campos.provincia.value.trim(),
          pais: campos.pais.value.trim(),
        },
        lineas: lineas.map((l) => ({
          codigo: l.codigo,
          nombre: l.nombre,
          cantidad: l.cantidad,
          precio_unitario: l.precio,
        })),
        fecha: campos.fecha.value || hoyIso(),
        subtotal,
        envio,
        iva_porcentaje: totales.iva,
        iva_incluido: totales.ivaIncluido,
        iva_importe: totales.ivaImporte,
        base_imponible: totales.baseImponible,
        irpf_porcentaje: totales.irpf,
        irpf_importe: totales.irpfImporte,
        re_porcentaje: totales.re,
        re_importe: totales.reImporte,
        total: totales.total,
        metodo: campos.metodo.value.trim(),
        notas: campos.notas.value.trim(),
        pie_legal: campos.pieLegal.value.trim(),
      };
      const { data: actualizada, error } = await sb().from('oms_facturas').update(cambios).eq('id', factura.id).select('*').single();
      if (error) {
        throw new Error(error.code === '23505'
          ? `El número «${numero}» ya está usado por otra factura (la base de datos lo confirma).`
          : mensajeError(error));
      }
      modal.cerrar();
      toast(`Factura ${actualizada.numero} actualizada.`);
      if (alGuardar) await alGuardar();
    } catch (error) {
      toast(error.message, 'error');
      botonGuardar.disabled = false;
    }
  });
}

// ─── Envío de la factura por email ─────────────────────────────────────────

// La factura viaja en el CUERPO del correo (HTML con estilos inline, seguro
// para Gmail/Outlook) como copia del documento guardado. El envío entra en la
// Bandeja de salida (oms_outbox, estado «pendiente») y el puente SMTP lo
// envía DE VERDAD con el remitente registrado en Ajustes → SMTP
// (info@omshaddai.com): sin SMTP activo queda pendiente en la Bandeja.
function cuerpoCorreoFactura(factura, mensaje = '') {
  const emisor = factura.emisor || {};
  const cliente = factura.cliente || {};
  const lineas = factura.lineas || [];
  const anulada = factura.estado === 'anulada';

  const filaTotal = (etiqueta, valor, fuerte = false) => `
    <tr>
      <td style="padding:4px 0; font-size:13px; color:#2b332c;${fuerte ? ' font-weight:bold;' : ''}">${etiqueta}</td>
      <td style="padding:4px 0; font-size:13px; color:#2b332c; text-align:right;${fuerte ? ' font-weight:bold;' : ''}">${valor}</td>
    </tr>`;

  const totales = [
    Number(factura.subtotal) > 0 ? filaTotal('Subtotal', euro(factura.subtotal)) : '',
    Number(factura.envio) > 0 ? filaTotal('Envío', euro(factura.envio)) : '',
    filaTotal('<strong>Base imponible</strong>', `<strong>${euro(factura.base_imponible)}</strong>`),
    filaTotal(
      `IVA ${Number(factura.iva_porcentaje) || 0}%${factura.iva_incluido !== false ? ' (incluido)' : ''}`,
      euro(factura.iva_importe)
    ),
    Number(factura.re_importe) > 0
      ? filaTotal(`Recargo de equivalencia ${Number(factura.re_porcentaje) || 0}%`, euro(factura.re_importe))
      : '',
    Number(factura.irpf_importe) > 0
      ? filaTotal(`Retención IRPF ${Number(factura.irpf_porcentaje) || 0}%`, `−${euro(factura.irpf_importe)}`)
      : '',
    `<tr><td colspan="2" style="border-top:2px solid #16261b; font-size:2px; line-height:2px;">&nbsp;</td></tr>
     <tr>
       <td style="padding:6px 0 0; font-size:17px; font-weight:bold; color:#16261b;">TOTAL</td>
       <td style="padding:6px 0 0; font-size:17px; font-weight:bold; color:#16261b; text-align:right;">${euro(factura.total)}</td>
     </tr>`,
  ].join('');

  const bloque = (titulo, nombre, filas) => `
    <td style="width:50%; vertical-align:top; padding:0;">
      <div style="font-family:Verdana,Arial,sans-serif; font-size:9px; letter-spacing:2px; text-transform:uppercase; color:#8a6d3b; border-bottom:1px solid #c9a45f; padding-bottom:6px; margin-bottom:8px;">${titulo}</div>
      <div style="font-size:14px; font-weight:bold; color:#1c231e; margin-bottom:4px;">${escapar(nombre || '—')}</div>
      ${filas.map((f) => `<div style="font-size:12px; color:#2b332c; line-height:1.6;">${escapar(f)}</div>`).join('')}
    </td>`;

  const emisorFilas = [
    emisor.nif ? `NIF: ${emisor.nif}` : '',
    emisor.direccion || '',
    [emisor.cp, emisor.poblacion].filter(Boolean).join(' '),
    [emisor.provincia, emisor.pais].filter(Boolean).join(', '),
    [emisor.telefono, emisor.email].filter(Boolean).join(' · '),
    emisor.web || '',
  ].filter(Boolean);

  const clienteFilas = [
    cliente.nif ? `NIF/DNI: ${cliente.nif}` : '',
    cliente.direccion || '',
    [cliente.cp, cliente.poblacion].filter(Boolean).join(' '),
    [cliente.provincia, cliente.pais].filter(Boolean).join(', '),
    cliente.email || '',
  ].filter(Boolean);

  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0; padding:24px 12px; background:#f4f1e8;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px; margin:0 auto; background:#ffffff; border:1px solid #e4e0d3;">
    <tr><td style="padding:28px 32px 22px; border-bottom:2px solid #c9a45f;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:top;">${factura.logo ? `<img src="${escapar(factura.logo)}" alt="SHADDAI" style="max-height:56px; max-width:180px;">` : ''}
          <div style="font-family:Georgia,serif; font-size:20px; letter-spacing:6px; color:#16261b; margin-top:6px;">SHADDAI</div></td>
        <td style="vertical-align:top; text-align:right;">
          <div style="font-family:Georgia,serif; font-size:26px; letter-spacing:4px; text-transform:uppercase; color:#16261b;">Factura</div>
          <div style="font-size:14px; color:#8a6d3b; letter-spacing:1px; margin-top:4px;">${escapar(factura.numero)}</div>
          <div style="font-size:12px; color:#4a554e; margin-top:2px;">${fechaLarga(factura.fecha)}</div>
        </td>
      </tr></table>
      ${anulada ? '<div style="margin-top:16px; padding:8px 12px; border:1.5px solid #a33b2e; color:#a33b2e; font-family:Verdana,Arial,sans-serif; font-size:11px; letter-spacing:2px; text-transform:uppercase; text-align:center; font-weight:bold;">FACTURA ANULADA — sin validez fiscal</div>' : ''}
    </td></tr>
    <tr><td style="padding:24px 32px 8px; font-size:14px; color:#2b332c; line-height:1.7;">
      ${mensaje ? `<div style="margin-bottom:18px; padding:12px 14px; background:#f7f4ec; border-left:3px solid #c9a45f;">${escapar(mensaje).replace(/\n/g, '<br>')}</div>` : ''}
      Estimado/a ${escapar([cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || cliente.email || 'cliente')}: le hacemos llegar su factura. Una copia idéntica queda guardada y puede reimprimirse sin cambios.
    </td></tr>
    <tr><td style="padding:16px 32px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        ${bloque('Datos del emisor', emisor.nombre, emisorFilas)}
        ${bloque('Facturar a', [cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || cliente.email, clienteFilas)}
      </tr></table>
    </td></tr>
    <tr><td style="padding:8px 32px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr style="border-bottom:1px solid #16261b;">
          <th style="text-align:left; font-family:Verdana,Arial,sans-serif; font-size:10px; letter-spacing:1px; text-transform:uppercase; color:#16261b; border-bottom:1.5px solid #16261b; padding:8px 4px;">Concepto</th>
          <th style="text-align:center; font-family:Verdana,Arial,sans-serif; font-size:10px; letter-spacing:1px; text-transform:uppercase; color:#16261b; border-bottom:1.5px solid #16261b; padding:8px 4px;">Cantidad</th>
          <th style="text-align:right; font-family:Verdana,Arial,sans-serif; font-size:10px; letter-spacing:1px; text-transform:uppercase; color:#16261b; border-bottom:1.5px solid #16261b; padding:8px 4px;">Precio</th>
          <th style="text-align:right; font-family:Verdana,Arial,sans-serif; font-size:10px; letter-spacing:1px; text-transform:uppercase; color:#16261b; border-bottom:1.5px solid #16261b; padding:8px 4px;">Importe</th>
        </tr>
        ${lineas.map((l) => `
        <tr>
          <td style="padding:10px 4px; font-size:13px; color:#2b332c; border-bottom:1px solid #e4e0d3;">${escapar(l.nombre || '—')}${l.codigo ? ` <span style="color:#7a857d; font-size:11px;">(${escapar(l.codigo)})</span>` : ''}</td>
          <td style="padding:10px 4px; font-size:13px; color:#2b332c; text-align:center; border-bottom:1px solid #e4e0d3;">${escapar(l.cantidad ?? 0)}</td>
          <td style="padding:10px 4px; font-size:13px; color:#2b332c; text-align:right; border-bottom:1px solid #e4e0d3;">${euro(l.precio_unitario)}</td>
          <td style="padding:10px 4px; font-size:13px; color:#2b332c; text-align:right; border-bottom:1px solid #e4e0d3;">${euro((l.precio_unitario || 0) * (l.cantidad || 0))}</td>
        </tr>`).join('')}
      </table>
    </td></tr>
    <tr><td style="padding:14px 32px 0;">
      <table role="presentation" width="280" cellpadding="0" cellspacing="0" align="right" style="width:280px;">${totales}</table>
    </td></tr>
    <tr><td style="padding:20px 32px 26px; border-top:1px solid #c9a45f; margin-top:10px;">
      ${factura.metodo ? `<div style="font-size:12px; color:#3c463f; margin-top:12px;"><strong>Método de pago:</strong> ${escapar(factura.metodo)}</div>` : ''}
      ${factura.notas ? `<div style="font-size:12px; color:#3c463f; margin-top:8px;">${escapar(factura.notas).replace(/\n/g, '<br>')}</div>` : ''}
      ${factura.pie_legal ? `<div style="font-size:11px; color:#6b756e; margin-top:10px;">${escapar(factura.pie_legal).replace(/\n/g, '<br>')}</div>` : ''}
      <div style="font-size:11px; color:#8a8578; margin-top:18px; letter-spacing:1px;">SHADDAI · Esencia de Umbral — Inhala · Exhala&trade;</div>
    </td></tr>
  </table>
</body></html>`;
}

// Diálogo de envío: destinatario (por defecto el email del cliente), asunto y
// mensaje opcional. Inserta en oms_outbox y el puente SMTP (remitente
// registrado, p. ej. info@omshaddai.com) lo envía y lo marca «enviado».
export function abrirEnviarFactura(factura, { alGuardar = null } = {}) {
  const cliente = factura.cliente || {};
  const nombreCliente = [cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || cliente.email || '';

  const modal = abrirModal(`Enviar factura ${factura.numero} por email`, `
    <form class="formulario">
      <div>
        <label>Destinatario *</label>
        <input name="para" type="email" required value="${escapar(cliente.email || '')}" placeholder="correo@destino.com">
        <p class="texto-suave" style="margin:.3rem 0 0;">El correo sale desde el remitente registrado en Ajustes → SMTP
        (p. ej. <strong>info@omshaddai.com</strong>). Si el SMTP no está activo, el correo queda en la
        <em>Bandeja de entrada</em> como pendiente.</p>
      </div>
      <div style="margin-top:1rem;">
        <label>Asunto</label>
        <input name="asunto" value="Factura ${escapar(factura.numero)} · SHADDAI · Esencia de Umbral">
      </div>
      <div style="margin-top:1rem;">
        <label>Mensaje personal (opcional, va encima de la factura)</label>
        <textarea name="mensaje" rows="3" placeholder="p. ej. Gracias por tu compra. Adjuntamos tu factura."></textarea>
      </div>
      <p class="texto-suave" style="margin:1rem 0 0;">La factura va incrustada en el cuerpo del correo tal cual está guardada
      (${euro(factura.total)}, ${escapar(factura.numero)}). Puedes previsualizarla con «Ver / Imprimir».</p>
      <div class="modal-acciones">
        <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
        <button type="submit" class="boton boton-primario">Enviar factura</button>
      </div>
    </form>`, '36rem');

  const cuerpo = modal.cuerpo;
  const formulario = cuerpo.querySelector('form');

  cuerpo.querySelector('[data-cancelar]').addEventListener('click', modal.cerrar);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const para = campos.para.value.trim();
    if (!para) {
      toast('Escribe el correo del destinatario.', 'error');
      return;
    }
    const botonEnviar = formulario.querySelector('button[type="submit"]');
    botonEnviar.disabled = true;
    try {
      const asunto = campos.asunto.value.trim() || `Factura ${factura.numero} · SHADDAI`;
      const html = cuerpoCorreoFactura(factura, campos.mensaje.value.trim());
      // Se encola con la RPC segura (la RLS de oms_outbox no permite INSERT
      // directo al personal): security definer + check de rol dentro.
      const { data: idCorreo, error } = await sb().rpc('oms_encolar_correo', {
        p_para: para,
        p_asunto: asunto,
        p_html: html,
      });
      if (error) {
        const faltaMigracion = error.code === '42883' || /oms_encolar_correo/i.test(error.message || '');
        throw new Error(faltaMigracion
          ? 'Falta aplicar la migración 2026-12-28-correo-encolar.sql en Supabase (SQL Editor → pegar → Run).'
          : mensajeError(error));
      }
      modal.cerrar();
      toast(`Factura ${factura.numero} en la Bandeja de salida: se envía por SMTP en unos segundos.`);
      if (alGuardar) await alGuardar();
      // Comprobación amable: si a los 6 segundos ya está «enviado», lo decimos
      setTimeout(async () => {
        try {
          const fila = (await asegurar(sb().from('oms_outbox').select('estado').eq('id', idCorreo).maybeSingle()));
          if (fila?.estado === 'enviado') toast(`Factura ${factura.numero} enviada a ${para}.`);
          else toast(`La factura sigue pendiente en la Bandeja: revisa Ajustes → SMTP si no llega.`, 'error');
        } catch { /* silencioso: la bandeja es la fuente de verdad */ }
      }, 6000);
    } catch (error) {
      toast(error.message, 'error');
      botonEnviar.disabled = false;
    }
  });
}

// ─── Impresión A4 (abre ventana propia → Guardar como PDF o papel) ─────────

const fechaLarga = (valor) => {
  const fecha = new Date(String(valor || '').length === 10 ? `${valor}T00:00:00` : valor);
  return Number.isNaN(fecha.getTime())
    ? escapar(valor || '—')
    : fecha.toLocaleDateString('es-ES', { day: '2-digit', month: 'long', year: 'numeric' });
};

const bloqueDatos = (titulo, filas) => `
  <div class="fc-bloque">
    <div class="fc-rotulo">${escapar(titulo)}</div>
    ${filas.filter(Boolean).map((fila) => `<div class="fc-linea${fila.fuerte ? ' fc-fuerte' : ''}">${escapar(fila.texto)}</div>`).join('')}
  </div>`;

export function cuerpoFactura(factura) {
  const emisor = factura.emisor || {};
  const cliente = factura.cliente || {};
  const lineas = factura.lineas || [];
  const anulada = factura.estado === 'anulada';
  const emisorFilas = [
    { texto: emisor.nombre || '', fuerte: true },
    emisor.nif ? { texto: `NIF: ${emisor.nif}` } : null,
    emisor.direccion || null,
    [emisor.cp, emisor.poblacion].filter(Boolean).join(' ') || null,
    [emisor.provincia, emisor.pais].filter(Boolean).join(', ') || null,
    [emisor.telefono, emisor.email].filter(Boolean).join(' · ') || null,
    emisor.web || null,
  ];
  const clienteFilas = [
    { texto: [cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || cliente.email || '—', fuerte: true },
    cliente.nif ? { texto: `NIF/DNI: ${cliente.nif}` } : null,
    cliente.direccion || null,
    [cliente.cp, cliente.poblacion].filter(Boolean).join(' ') || null,
    [cliente.provincia, cliente.pais].filter(Boolean).join(', ') || null,
    cliente.email ? { texto: cliente.email } : null,
  ];

  const filasTotales = [
    { etiqueta: 'Subtotal', valor: euro(factura.subtotal), mostrar: factura.subtotal > 0 },
    { etiqueta: 'Envío', valor: euro(factura.envio), mostrar: factura.envio > 0 },
    { etiqueta: 'Base imponible', valor: euro(factura.base_imponible), mostrar: true, fuerte: true },
    {
      etiqueta: `IVA ${Number(factura.iva_porcentaje) || 0}%`,
      valor: euro(factura.iva_importe),
      mostrar: true,
      nota: factura.iva_incluido ? '(incluido)' : '',
    },
    {
      etiqueta: `Recargo de equivalencia ${Number(factura.re_porcentaje) || 0}%`,
      valor: euro(factura.re_importe),
      mostrar: Number(factura.re_importe) > 0,
    },
    {
      etiqueta: `Retención IRPF ${Number(factura.irpf_porcentaje) || 0}%`,
      valor: `−${euro(factura.irpf_importe)}`,
      mostrar: Number(factura.irpf_importe) > 0,
    },
    { etiqueta: 'TOTAL', valor: euro(factura.total), mostrar: true, total: true },
  ];

  return `
    <header class="fc-cabecera">
      <div class="fc-logo">${factura.logo ? `<img src="${escapar(factura.logo)}" alt="Logotipo">` : ''}</div>
      <div class="fc-titulo">
        <h1>Factura</h1>
        <p class="fc-numero">${escapar(factura.numero)}</p>
        <p class="fc-fecha">Fecha: ${fechaLarga(factura.fecha)}</p>
      </div>
    </header>
    ${anulada ? '<div class="fc-anulada">FACTURA ANULADA — documento conservado por trazabilidad, sin validez fiscal</div>' : ''}
    <section class="fc-partes">
      ${bloqueDatos('Datos del emisor', emisorFilas)}
      ${bloqueDatos('Facturar a', clienteFilas)}
    </section>
    <table class="fc-lineas">
      <thead><tr><th>Concepto</th><th class="fc-centrado">Cantidad</th><th class="fc-derecha">Precio</th><th class="fc-derecha">Importe</th></tr></thead>
      <tbody>
        ${lineas.map((l) => `
        <tr>
          <td>${escapar(l.nombre || '—')}${l.codigo ? ` <span class="fc-suave">(${escapar(l.codigo)})</span>` : ''}</td>
          <td class="fc-centrado">${l.cantidad}</td>
          <td class="fc-derecha">${euro(l.precio_unitario)}</td>
          <td class="fc-derecha">${euro((l.precio_unitario || 0) * (l.cantidad || 0))}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <section class="fc-totales">
      ${filasTotales.filter((f) => f.mostrar).map((f) => `
      <div class="fc-total-fila${f.total ? ' fc-total-final' : ''}${f.fuerte ? ' fc-fuerte' : ''}">
        <span>${escapar(f.etiqueta)}${f.nota ? ` <span class="fc-suave">${escapar(f.nota)}</span>` : ''}</span>
        <span>${f.valor}</span>
      </div>`).join('')}
    </section>
    <section class="fc-pie">
      ${factura.metodo ? `<p><strong>Método de pago:</strong> ${escapar(factura.metodo)}</p>` : ''}
      ${factura.notas ? `<p>${escapar(factura.notas)}</p>` : ''}
      ${factura.pie_legal ? `<p class="fc-legal">${escapar(factura.pie_legal)}</p>` : ''}
    </section>`;
}

// Abre la ventana de impresión (A4 vertical); desde ahí: Imprimir o Guardar
// como PDF. Se imprime sola al abrir.
export function imprimirFactura(factura) {
  const documento = `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8">
<title>Factura ${escapar(factura.numero)}</title>
<style>
  @page { size: A4 portrait; margin: 14mm 12mm 16mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #1c231e;
    font-family: 'Cormorant Garamond', Georgia, 'Times New Roman', serif; font-size: 11.5pt; line-height: 1.5; }
  .factura { max-width: 186mm; margin: 0 auto; }
  .fc-cabecera { display: flex; justify-content: space-between; align-items: flex-start;
    border-bottom: 2px solid #c9a45f; padding-bottom: 6mm; gap: 8mm; }
  .fc-logo img { max-height: 22mm; max-width: 60mm; }
  .fc-titulo { text-align: right; }
  .fc-titulo h1 { margin: 0; font-size: 26pt; font-weight: 500; letter-spacing: .14em;
    text-transform: uppercase; color: #16261b; }
  .fc-numero { margin: 1mm 0 0; font-size: 13pt; color: #8a6d3b; letter-spacing: .06em; }
  .fc-fecha { margin: 1mm 0 0; font-size: 10.5pt; color: #4a554e; }
  .fc-anulada { margin-top: 5mm; padding: 2.5mm 4mm; border: 1.5px solid #a33b2e; color: #a33b2e;
    font-family: Verdana, Arial, sans-serif; font-size: 10pt; letter-spacing: .12em;
    text-transform: uppercase; text-align: center; font-weight: bold; }
  .fc-partes { display: flex; justify-content: space-between; gap: 10mm; margin: 7mm 0 6mm; }
  .fc-bloque { min-width: 42%; }
  .fc-rotulo { font-family: Verdana, Arial, sans-serif; font-size: 7.5pt; letter-spacing: .18em;
    text-transform: uppercase; color: #8a6d3b; border-bottom: 1px solid #c9a45f;
    padding-bottom: 1.5mm; margin-bottom: 2mm; }
  .fc-linea { font-size: 10.5pt; color: #2b332c; }
  .fc-fuerte { font-weight: bold; }
  .fc-suave { color: #7a857d; font-size: .85em; }
  .fc-lineas { width: 100%; border-collapse: collapse; margin: 2mm 0 4mm; }
  .fc-lineas th { font-family: Verdana, Arial, sans-serif; font-size: 8pt; letter-spacing: .12em;
    text-transform: uppercase; color: #16261b; border-bottom: 1.5px solid #16261b;
    padding: 2mm 1mm; text-align: left; }
  .fc-lineas td { border-bottom: 1px solid #e4e0d3; padding: 2.5mm 1mm; font-size: 10.5pt; }
  .fc-centrado { text-align: center; }
  .fc-derecha { text-align: right; }
  .fc-totales { margin-left: auto; width: 78mm; margin-top: 4mm; }
  .fc-total-fila { display: flex; justify-content: space-between; padding: 1.2mm 0;
    font-size: 10.5pt; border-bottom: 1px dotted #cfcabb; }
  .fc-total-final { border-bottom: 2px solid #16261b; border-top: none; margin-top: 2mm;
    padding-top: 2.5mm; font-size: 14pt; font-weight: bold; color: #16261b; }
  .fc-pie { margin-top: 10mm; padding-top: 3mm; border-top: 1px solid #c9a45f;
    font-size: 9.5pt; color: #3c463f; }
  .fc-pie p { margin: 0 0 1.5mm; }
  .fc-legal { font-size: 8.5pt; color: #6b756e; }
  .no-imprimir { text-align: center; margin: 8mm 0 0; font-family: Verdana, Arial, sans-serif;
    font-size: 9pt; color: #444; }
  .no-imprimir button { font-size: 10pt; padding: 2mm 6mm; cursor: pointer; }
  @media print { .no-imprimir { display: none; } }
</style></head>
<body>
  <div class="factura">${cuerpoFactura(factura)}</div>
  <p class="no-imprimir"><button type="button" onclick="window.print()">Imprimir / Guardar como PDF</button>
  — papel A4 · se imprime sola al abrir</p>
  <script>window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 450); });<\/script>
</body></html>`;

  const ventana = window.open('', '_blank', 'width=880,height=1000');
  if (!ventana) {
    toast('El navegador bloqueó la ventana de la factura. Permite las ventanas emergentes para este sitio.', 'error');
    return;
  }
  ventana.document.open();
  ventana.document.write(documento);
  ventana.document.close();
}
