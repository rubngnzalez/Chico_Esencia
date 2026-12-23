// Pedidos: tabla con estados, cambio de estado (admin) y detalle con líneas.
// Los pedidos se crean desde la Edge Function «pagos-firma» (o el Worker);
// aquí solo se leen y se cambia el estado (solo admin, vía RLS).
// Numeración por lotes: al verificarse el pago (estado «pagado») el trigger
// de la base de datos asigna el número definitivo SHAD01-00001 (columna
// numero_publico); «numero» queda como referencia de pago de Redsys.
// Sincronía de stock: el mismo trigger descuenta el stock de los productos
// al quedar el pedido «pagado» y lo devuelve si se cancela un pedido ya
// pagado; el detalle muestra cada movimiento («Stock sincronizado») y la
// sección Productos refleja el stock resultante.
// Al cambiar el estado, la base de datos programa el correo del estado al
// email del cliente (o del socio, en pedidos de distribuidor) y lo envía al
// momento: pendiente, pagado (transferencias/proformas; los pagos Redsys ya
// avisan con la confirmación de compra), «En camino» al pasar a «enviado»
// (con enlace y plazo de seguimiento) y «entregado» confirma la entrega y
// programa los correos post-venta (solo clientes web). Sin clave de Resend
// en vault quedan en Correo → Bandeja de salida (.eml).
import { sb, asegurar, mensajeError } from '../bd.js';
import { escapar, euro, fechaHora, toast, abrirModal, confirmar, badgeEstado, etiquetaVacia, descargarEml } from '../api.js';
import { imprimirEtiqueta, remitenteActual } from './etiquetas.js';
import { abrirGenerarFactura, imprimirFactura } from './facturas.js';

const ESTADOS = ['pendiente', 'pagado', 'enviado', 'entregado', 'cancelado'];

const ETIQUETAS_SEGUIMIENTO = {
  pendiente: 'Estado pendiente',
  pagado: 'Pago confirmado',
  envio: 'En camino',
  entregado: 'Entregado',
  cuidado: 'Consejos de uso',
  opinion: 'Petición de opinión',
  cancelado: 'Pedido cancelado',
};

// Número que ve el equipo y el cliente: el de lote (SHAD01-00001) cuando el
// pago está verificado; antes de eso, la referencia de pago de Redsys.
const numeroDe = (pedido) => pedido.numero_publico || pedido.numero;

let filtroEstado = '';

export default async function (contenedor, contexto) {
  const esAdmin = contexto.usuario.rol === 'admin';

  contenedor.innerHTML = `
    <div class="barra-herramientas">
      <label class="texto-suave" for="filtro-estado">Estado:</label>
      <select id="filtro-estado" class="selector-filtro">
        <option value="">Todos</option>
        ${ESTADOS.map((e) => `<option value="${e}" ${filtroEstado === e ? 'selected' : ''}>${e.charAt(0).toUpperCase() + e.slice(1)}</option>`).join('')}
      </select>
      ${esAdmin ? '<span class="texto-suave">El cambio de estado es inmediato.</span>' : '<span class="texto-suave">Solo la administración puede cambiar el estado.</span>'}
      ${esAdmin ? '<button id="boton-nuevo-pedido" class="boton boton-primario boton-pequeno" type="button" style="margin-left:auto;">+ Nuevo pedido</button>' : ''}
    </div>
    <div id="zona-pedidos" class="zona-tabla"><p class="cargando">Cargando pedidos…</p></div>`;

  const zona = contenedor.querySelector('#zona-pedidos');
  let pedidos = [];
  const lineasPorPedido = new Map();
  const unidadesPorPedido = new Map();

  async function cargar() {
    zona.innerHTML = '<p class="cargando">Cargando pedidos…</p>';
    try {
      let consulta = sb().from('oms_pedidos').select('*').order('creado_en', { ascending: false }).limit(300);
      if (filtroEstado) consulta = consulta.eq('estado', filtroEstado);
      pedidos = (await asegurar(consulta)) || [];
      await contarUnidades();
      pintar();
    } catch (error) {
      zona.innerHTML = etiquetaVacia(`No se pudieron cargar los pedidos: ${error.message}`);
    }
  }

  // Unidades por pedido (columna «Artículos») con una sola lectura de líneas
  async function contarUnidades() {
    unidadesPorPedido.clear();
    if (!pedidos.length) return;
    try {
      const lineas = (await asegurar(
        sb().from('oms_pedidos_lineas').select('pedido, cantidad').in('pedido', pedidos.map((p) => p.id))
      )) || [];
      for (const linea of lineas) {
        unidadesPorPedido.set(linea.pedido, (unidadesPorPedido.get(linea.pedido) || 0) + (linea.cantidad || 0));
      }
    } catch {}
  }

  const unidadesDe = (pedido) => unidadesPorPedido.get(pedido.id) || 0;

  async function lineasDe(pedido) {
    if (lineasPorPedido.has(pedido.id)) return lineasPorPedido.get(pedido.id);
    const lineas = (await asegurar(sb().from('oms_pedidos_lineas').select('*').eq('pedido', pedido.id).order('creado_en'))) || [];
    lineasPorPedido.set(pedido.id, lineas);
    return lineas;
  }

  // Correos automáticos asociados al pedido (outbox): descargables como .eml
  async function correosDe(pedido) {
    try {
      return (await asegurar(
        sb().from('oms_outbox').select('id, asunto, estado, creado_en, eml').eq('ref_pedido', pedido.numero).order('creado_en')
      )) || [];
    } catch {
      return [];
    }
  }

  // Correos post-venta programados para este pedido (seguimiento)
  async function seguimientosDe(pedido) {
    try {
      return (await asegurar(
        sb().from('oms_seguimientos').select('*').eq('pedido', pedido.id).order('creado_en')
      )) || [];
    } catch {
      return [];
    }
  }

  // Movimientos de stock de este pedido (salidas al pagarse, entradas al
  // cancelarse): los escribe el trigger de la base de datos. Si la migración
  // de stock no está aplicada todavía, la sección sale vacía sin romper nada.
  async function movimientosStockDe(pedido) {
    try {
      return (await asegurar(
        sb().from('oms_stock_movimientos').select('*').eq('pedido', pedido.id).order('creado_en')
      )) || [];
    } catch {
      return [];
    }
  }

  function nombreCliente(pedido) {
    const cliente = pedido.cliente || {};
    return [cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || cliente.email || '—';
  }

  function pintar() {
    if (!pedidos.length) {
      zona.innerHTML = etiquetaVacia('No hay pedidos con este filtro. Se crean solos cuando la web firma un pago.');
      return;
    }
    zona.innerHTML = `
      <table class="tabla">
        <thead><tr><th>Número</th><th>Fecha</th><th>Cliente</th><th>Artículos</th><th>Total</th><th>Estado</th><th class="alineado-derecha">Detalle</th></tr></thead>
        <tbody>
          ${pedidos.map((p) => `
          <tr data-id="${escapar(p.id)}">
            <td><strong>${escapar(numeroDe(p))}</strong>${p.numero_publico ? `<br><span class="texto-suave">ref. ${escapar(p.numero)}</span>` : ''}</td>
            <td class="texto-suave">${fechaHora(p.creado_en)}</td>
            <td>${escapar(nombreCliente(p))}<br><span class="texto-suave">${escapar(p.cliente?.email || '')}</span></td>
            <td class="texto-suave">${unidadesDe(p)}</td>
            <td><strong>${euro(p.total)}</strong></td>
            <td>
              ${esAdmin
                ? `<select class="selector-estado" data-accion="estado">
                    ${ESTADOS.map((e) => `<option value="${e}" ${p.estado === e ? 'selected' : ''}>${e.charAt(0).toUpperCase() + e.slice(1)}</option>`).join('')}
                   </select>`
                : badgeEstado(p.estado)}
            </td>
            <td class="alineado-derecha"><button class="boton boton-fantasma boton-pequeno" data-accion="detalle" type="button">Ver</button></td>
          </tr>`).join('')}
        </tbody>
      </table>`;
  }

  // Guarda el estado (y las columnas de seguimiento que lleguen) y avisa.
  // El stock se sincroniza solo en la base de datos (trigger oms_stock_de_pedido):
  // aquí solo lo comunicamos para que se sepa que Productos ya lo refleja.
  // El correo del estado lo gestiona la base de datos (oms_seguimientos):
  // se programa y se envía al momento al email del cliente o socio.
  async function guardarEstado(pedido, estado, camposExtra = {}) {
    const estadoPrevio = pedido.estado;
    const error = (await sb().from('oms_pedidos').update({ estado, ...camposExtra }).eq('id', pedido.id)).error;
    if (error) throw new Error(mensajeError(error));
    Object.assign(pedido, { estado, ...camposExtra });
    const notaStock =
      estado === 'pagado' && estadoPrevio !== 'pagado'
        ? ' Stock descontado automáticamente.'
        : estado === 'cancelado' && ['pagado', 'enviado', 'entregado'].includes(estadoPrevio)
          ? ' Stock devuelto automáticamente.'
          : '';
    toast(`Pedido ${numeroDe(pedido)}: estado «${estado}».${notaStock} El cliente recibirá el correo del estado.`);
  }

  // Estado «enviado»: pide enlace de seguimiento y plazo antes de guardar
  function flujoEnviado(pedido) {
    return new Promise((resolver) => {
      const modal = abrirModal(`Pedido ${numeroDe(pedido)} · En camino`, `
        <form class="formulario">
          <p class="texto-suave">Al guardar se programa el correo «Tu pedido ya va en camino» con estos datos.
          Cuando lo marques como <strong>entregado</strong> se programarán los correos de consejos y de opinión.</p>
          <label>Enlace de seguimiento del transporte (opcional)</label>
          <input name="seguimientoUrl" type="url" placeholder="https://…" value="${escapar(pedido.seguimiento_url || '')}">
          <label>Tiempo estimado de entrega (texto libre)</label>
          <input name="plazoEntrega" maxlength="80" placeholder="p. ej. 2-3 días" value="${escapar(pedido.plazo_entrega || '')}">
          <div class="modal-acciones">
            <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
            <button type="submit" class="boton boton-primario">Guardar y marcar enviado</button>
          </div>
        </form>`, '30rem');

      const cerrar = (valor) => { modal.cerrar(); resolver(valor); };
      modal.cuerpo.querySelector('[data-cancelar]').addEventListener('click', () => cerrar(false));
      const formulario = modal.cuerpo.querySelector('form');
      formulario.addEventListener('submit', async (evento) => {
        evento.preventDefault();
        try {
          await guardarEstado(pedido, 'enviado', {
            seguimiento_url: formulario.elements.seguimientoUrl.value.trim(),
            plazo_entrega: formulario.elements.plazoEntrega.value.trim(),
          });
          pintar();
          cerrar(true);
        } catch (error) {
          toast(error.message, 'error');
        }
      });
    });
  }

  // Estado «entregado»: avisa de los correos que se van a programar
  async function flujoEntregado(pedido) {
    const seguro = await confirmar(
      'Marcar entregado',
      `Pedido ${numeroDe(pedido)}: al confirmar se programan los correos de «consejos de uso» y de «opinión» (los días de espera se configuran en Ajustes → Emails automáticos).`,
      'Marcar entregado'
    );
    if (!seguro) return;
    await guardarEstado(pedido, 'entregado', {});
    pintar();
  }

  zona.addEventListener('change', async (evento) => {
    const selector = evento.target.closest('select[data-accion="estado"]');
    if (!selector) return;
    const pedido = pedidos.find((p) => p.id === selector.closest('tr').dataset.id);
    if (!pedido) return;
    const nuevoEstado = selector.value;
    selector.value = pedido.estado; // se restaura hasta que el flujo confirme
    try {
      if (nuevoEstado === 'enviado') {
        await flujoEnviado(pedido);
      } else if (nuevoEstado === 'entregado') {
        await flujoEntregado(pedido);
      } else {
        await guardarEstado(pedido, nuevoEstado, {});
        if (nuevoEstado === 'cancelado') pintar();
      }
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  zona.addEventListener('click', async (evento) => {
    const boton = evento.target.closest('button[data-accion="detalle"]');
    if (!boton) return;
    const pedido = pedidos.find((p) => p.id === boton.closest('tr').dataset.id);
    if (!pedido) return;
    const [lineas, correos, seguimientos, movimientos] = await Promise.all([
      lineasDe(pedido), correosDe(pedido), seguimientosDe(pedido), movimientosStockDe(pedido),
    ]);
    abrirDetalle(pedido, lineas, correos, seguimientos, esAdmin, movimientos);
  });

  contenedor.querySelector('#filtro-estado').addEventListener('change', (evento) => {
    filtroEstado = evento.target.value;
    cargar();
  });

  const botonNuevo = contenedor.querySelector('#boton-nuevo-pedido');
  if (botonNuevo) {
    botonNuevo.addEventListener('click', async () => {
      try {
        const productos = (await asegurar(
          sb().from('oms_productos').select('id, nombre, codigo, precio, precio_oferta, stock').order('nombre')
        )) || [];
        // Agenda de clientes (migración 2026-12-22-clientes-ficha.sql): si la
        // tabla aún no existe, el formulario sigue funcionando tecleando a mano.
        let clientesAgenda = [];
        try {
          clientesAgenda = (await asegurar(
            sb().from('oms_clientes').select('*').eq('activo', true).order('nombre')
          )) || [];
        } catch {}
        abrirNuevoPedido(productos, cargar, clientesAgenda);
      } catch (error) {
        toast(`No se pudieron cargar los datos: ${error.message}`, 'error');
      }
    });
  }

  await cargar();
}

function abrirDetalle(pedido, lineas, correos = [], seguimientos = [], esAdmin = false, movimientosStock = []) {
  const cliente = pedido.cliente || {};
  const direccion = [cliente.direccion, cliente.cp, cliente.poblacion, cliente.provincia,
    cliente.pais && cliente.pais !== 'España' ? cliente.pais : null].filter(Boolean).join(', ');
  const respuesta = pedido.respuesta_redsys;
  const modal = abrirModal(`Pedido ${numeroDe(pedido)}`, `
    <article class="detalle-pedido">
      <p class="texto-suave">Creado el ${fechaHora(pedido.creado_en)} · ${badgeEstado(pedido.estado)} · Método: ${escapar(pedido.metodo || '—')}</p>
      <dl class="detalle-datos">
        <div><dt>Cliente</dt><dd>${escapar([cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || '—')}</dd></div>
        <div><dt>Email</dt><dd>${escapar(cliente.email || '—')}</dd></div>
        ${pedido.numero_publico ? `<div><dt>Referencia de pago (Redsys)</dt><dd>${escapar(pedido.numero)}</dd></div>` : ''}
        ${cliente.telefono ? `<div><dt>Teléfono</dt><dd>${escapar(cliente.telefono)}</dd></div>` : ''}
        ${direccion ? `<div><dt>Envío</dt><dd>${escapar(direccion)}</dd></div>` : ''}
        ${pedido.pagado_en ? `<div><dt>Pagado el</dt><dd>${fechaHora(pedido.pagado_en)}</dd></div>` : ''}
        ${pedido.enviado_en ? `<div><dt>Enviado el</dt><dd>${fechaHora(pedido.enviado_en)}</dd></div>` : ''}
        ${pedido.entregado_en ? `<div><dt>Entregado el</dt><dd>${fechaHora(pedido.entregado_en)}</dd></div>` : ''}
        ${pedido.seguimiento_url ? `<div><dt>Seguimiento</dt><dd><a href="${escapar(pedido.seguimiento_url)}" target="_blank" rel="noopener">Ver envío</a></dd></div>` : ''}
        ${respuesta ? `<div><dt>Redsys</dt><dd>respuesta ${escapar(String(respuesta.respuesta ?? '—'))} · autorización ${escapar(String(respuesta.autorizacion ?? '—'))}</dd></div>` : ''}
      </dl>
      <table class="tabla tabla-compacta">
        <thead><tr><th>Artículo</th><th>Cantidad</th><th>Precio</th><th>Importe</th></tr></thead>
        <tbody>
          ${lineas.map((a) => `
          <tr>
            <td>${escapar(a.nombre)}${a.codigo ? ` <span class="texto-suave">(${escapar(a.codigo)})</span>` : ''}</td>
            <td>${a.cantidad}</td>
            <td>${euro(a.precio_unitario)}</td>
            <td>${euro((a.precio_unitario || 0) * (a.cantidad || 0))}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      <p class="totales-pedido">
        Subtotal: ${euro(pedido.subtotal)} · Envío: ${euro(pedido.envio)} · <strong>Total: ${euro(pedido.total)}</strong>
      </p>
      ${movimientosStock.length ? `
      <h3 class="detalle-subtitulo">Stock sincronizado</h3>
      <table class="tabla tabla-compacta">
        <thead><tr><th>Movimiento</th><th>Artículo</th><th>Unidades</th><th>Stock resultante</th><th>Fecha</th></tr></thead>
        <tbody>
          ${movimientosStock.map((m) => `
          <tr>
            <td><span class="badge ${m.tipo === 'salida' ? 'badge-rojo' : 'badge-verde'}">${m.tipo === 'salida' ? '− Salida' : '+ Devolución'}</span></td>
            <td>${escapar(m.nombre)}${m.codigo ? ` <span class="texto-suave">(${escapar(m.codigo)})</span>` : ''}</td>
            <td>${m.cantidad}</td>
            <td>${m.stock_resultante ?? '—'}</td>
            <td class="texto-suave">${fechaHora(m.creado_en)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      <p class="texto-suave">El stock se descuenta al confirmarse el pago y se devuelve si el pedido se cancela; la sección Productos siempre muestra el resultado.</p>` : ''}
      <div class="modal-acciones">
        <button class="boton boton-primario" data-etiqueta type="button">Imprimir etiqueta de envío</button>
        ${esAdmin ? '<button class="boton boton-fantasma" data-factura type="button">Generar factura</button>' : ''}
      </div>
      <div id="zona-seguimientos"></div>
      ${correos.length ? `
      <h3 class="detalle-subtitulo">Correos de este pedido</h3>
      ${correos.map((o) => `
      <div class="barra-herramientas sin-borde" style="justify-content:space-between;">
        <span>${escapar(o.asunto || '(sin asunto)')} · ${badgeEstado(o.estado)} <span class="texto-suave">${fechaHora(o.creado_en)}</span></span>
        <button class="boton boton-fantasma boton-pequeno" data-eml="${escapar(o.id)}" type="button">Descargar .eml</button>
      </div>`).join('')}` : ''}
    </article>`, '36rem');

  // Seguimiento post-venta programado (se re-dibuja al cancelar uno)
  const zonaSeguimientos = modal.cuerpo.querySelector('#zona-seguimientos');
  const pintarSeguimientos = () => {
    if (!seguimientos.length) {
      zonaSeguimientos.innerHTML = '';
      return;
    }
    zonaSeguimientos.innerHTML = `
      <h3 class="detalle-subtitulo">Seguimiento post-venta</h3>
      ${seguimientos.map((s) => `
      <div class="barra-herramientas sin-borde" style="justify-content:space-between;">
        <span>${escapar(ETIQUETAS_SEGUIMIENTO[s.tipo] || s.tipo)} · ${badgeEstado(s.estado)}
          <span class="texto-suave">${s.estado === 'pendiente' ? `se envía el ${fechaHora(s.enviar_desde)}` : s.procesado_en ? `procesado el ${fechaHora(s.procesado_en)}` : ''}</span>
        </span>
        ${esAdmin && s.estado === 'pendiente' ? `<button class="boton boton-fantasma boton-pequeno" data-cancelar-seguimiento="${escapar(s.id)}" type="button">Cancelar</button>` : ''}
      </div>`).join('')}`;
  };
  pintarSeguimientos();

  zonaSeguimientos.addEventListener('click', async (evento) => {
    const boton = evento.target.closest('button[data-cancelar-seguimiento]');
    if (!boton) return;
    const fila = seguimientos.find((s) => s.id === boton.dataset.cancelarSeguimiento);
    if (!fila) return;
    const seguro = await confirmar('Cancelar correo', `¿Cancelar el correo «${ETIQUETAS_SEGUIMIENTO[fila.tipo] || fila.tipo}» de este pedido?`, 'Sí, cancelar');
    if (!seguro) return;
    try {
      const error = (await sb().from('oms_seguimientos').update({ estado: 'cancelado' }).eq('id', fila.id)).error;
      if (error) throw new Error(mensajeError(error));
      fila.estado = 'cancelado';
      pintarSeguimientos();
      toast('Correo programado cancelado.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  modal.cuerpo.querySelectorAll('button[data-eml]').forEach((boton) => {
    boton.addEventListener('click', () => {
      const correo = correos.find((o) => o.id === boton.dataset.eml);
      if (!correo) return;
      descargarEml(`pedido-${numeroDe(pedido)}-${(correo.asunto || 'shaddai').slice(0, 40).replace(/[^\w-]+/g, '-')}.eml`, correo.eml);
    });
  });

  // El remitente se pide al abrir el detalle: así la función queda en caché
  // y la impresión no depende de la red en el momento del clic.
  const promesaRemitente = remitenteActual();

  const botonEtiqueta = modal.cuerpo.querySelector('[data-etiqueta]');
  if (botonEtiqueta) {
    botonEtiqueta.addEventListener('click', async () => {
      const rem = await promesaRemitente;
      imprimirEtiqueta(pedido, lineas, rem);
    });
  }

  // Factura del pedido: si ya tiene una viva se ofrece reimprimirla; si no,
  // se abre el diálogo de emisión (número manual, fecha e impuestos).
  const botonFactura = modal.cuerpo.querySelector('[data-factura]');
  if (botonFactura) {
    botonFactura.addEventListener('click', async () => {
      try {
        const existente = (await sb().from('oms_facturas')
          .select('*')
          .eq('pedido', pedido.id)
          .eq('estado', 'emitida')
          .maybeSingle()).data;
        if (existente) {
          const reimprimir = await confirmar(
            'Pedido ya facturado',
            `Este pedido ya tiene la factura ${existente.numero}. ¿Quieres imprimirla de nuevo?`,
            'Imprimir de nuevo',
            false
          );
          if (reimprimir) imprimirFactura(existente);
          return;
        }
        abrirGenerarFactura({ pedido, lineas });
      } catch (error) {
        toast(error.message, 'error');
      }
    });
  }
}

// Muestra el SQL exacto que falta aplicar cuando la base de datos rechaza el
// alta (RLS 42501): el panel no puede concederse el permiso a sí mismo.
function mostrarAvisoPermiso() {
  const sql = [
    'drop policy if exists "oms alta manual admin" on public.oms_pedidos;',
    'create policy "oms alta manual admin" on public.oms_pedidos',
    '  for insert to authenticated',
    '  with check (public.oms_es_admin());',
  ].join('\n');
  const { cerrar, cuerpo } = abrirModal('Falta un permiso en la base de datos', `
    <p>El formulario está listo, pero la base de datos aún no permite crear pedidos
    desde el panel (por diseño, solo los creaba el pago con tarjeta). Copia este SQL y
    pégalo en <strong>Supabase → SQL Editor → Run</strong> (proyecto
    <code>zjzqbugpdpfuttdwagai</code>). Es una sola vez:</p>
    <textarea readonly rows="4" style="width:100%;font-family:Consolas,monospace;font-size:.8rem;white-space:pre;">${escapar(sql)}</textarea>
    <p class="texto-suave" style="margin:.6rem 0 0;">Después, recarga el panel y crea el pedido: la base de datos le asignará el número de lote y descontará el stock sola.</p>
    <div class="modal-acciones">
      <button type="button" class="boton boton-fantasma" data-cerrar>Cerrar</button>
      <button type="button" class="boton boton-primario" data-copiar>Copiar SQL</button>
    </div>`, '34rem');

  cuerpo.querySelector('[data-cerrar]').addEventListener('click', cerrar);
  cuerpo.querySelector('[data-copiar]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(sql);
      toast('SQL copiado. Pégalo en Supabase → SQL Editor → Run.');
    } catch {
      toast('No se pudo copiar solo: selecciónalo en el recuadro y cópialo a mano.', 'error');
    }
  });
}

// Alta manual de pedidos (solo admin): cliente tecleado a mano, líneas del
// catálogo o libres, y estado inicial. El pedido se crea «pendiente» y, si se
// pide un estado posterior, recorre el mismo camino que un pago web
// (pendiente → pagado → enviado → entregado) para que la base de datos le
// asigne el número de lote (oms_numerar_pedido) y sincronice el stock
// (oms_stock_de_pedido), que solo actúan en las transiciones de estado.
// Cliente: se puede elegir una ficha de la agenda (oms_clientes) y los datos
// se rellenan solos, o teclear uno nuevo a mano; en ese caso se ofrece
// guardarlo en la agenda para la próxima vez (los pedidos guardan su copia).
function abrirNuevoPedido(productos, alGuardar, clientesAgenda = []) {
  const opciones = productos.map((p) => {
    const precio = Number(p.precio_oferta) > 0 ? Number(p.precio_oferta) : Number(p.precio || 0);
    return `<option value="${escapar(p.id)}" data-nombre="${escapar(p.nombre)}" data-codigo="${escapar(p.codigo || '')}" data-precio="${precio}">${escapar(p.nombre)}${p.codigo ? ` · ${escapar(p.codigo)}` : ''}${Number(p.stock) > 0 ? ` · stock ${p.stock}` : ' · agotado'}</option>`;
  }).join('');

  const opcionesClientes = clientesAgenda.map((c) => {
    const etiqueta = [c.nombre, c.apellidos].filter(Boolean).join(' ') || c.email || '(sin nombre)';
    const detalle = c.email ? ` · ${c.email}` : '';
    return `<option value="${escapar(c.id)}" data-cliente='${escapar(JSON.stringify(c))}'>${escapar(etiqueta)}${escapar(detalle)}</option>`;
  }).join('');

  const modal = abrirModal('Nuevo pedido manual', `
    <form class="formulario" data-formulario>
      <h3 class="detalle-subtitulo">Cliente</h3>
      ${clientesAgenda.length ? `
      <label>Cliente guardado</label>
      <select name="clienteGuardado" data-cliente-guardado>
        <option value="">— Teclear un cliente nuevo (y guardar en la agenda si quieres) —</option>
        ${opcionesClientes}
      </select>` : ''}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:.6rem;">
        <div><label>Nombre *</label><input name="nombre" required></div>
        <div><label>Apellidos</label><input name="apellidos"></div>
        <div><label>Email</label><input name="email" type="email"></div>
        <div><label>Teléfono</label><input name="telefono"></div>
        <div><label>Dirección *</label><input name="direccion" required></div>
        <div><label>Código postal *</label><input name="cp" required></div>
        <div><label>Población *</label><input name="poblacion" required></div>
        <div><label>Provincia</label><input name="provincia"></div>
        <div><label>País</label><input name="pais" value="España"></div>
      </div>
      <label class="interruptor"><input type="checkbox" name="guardarEnAgenda" checked><span class="interruptor-pista"></span> Guardar este cliente en la agenda (si no vino de ella)</label>
      <h3 class="detalle-subtitulo">Líneas</h3>
      <div data-lineas></div>
      <button type="button" class="boton boton-fantasma boton-pequeno" data-anadir>+ Añadir línea</button>
      <h3 class="detalle-subtitulo">Totales y estado</h3>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:.6rem;">
        <div><label>Envío (€)</label><input name="envio" type="number" step="0.01" min="0" value="0"></div>
        <div><label>Método</label>
          <select name="metodo">
            <option value="tarjeta">Tarjeta</option>
            <option value="bizum">Bizum</option>
            <option value="transferencia">Transferencia</option>
            <option value="contrareembolso">Contrarrembolso</option>
          </select>
        </div>
        <div><label>Estado inicial</label>
          <select name="estado">
            <option value="pendiente">Pendiente</option>
            <option value="pagado">Pagado</option>
            <option value="enviado">Enviado</option>
            <option value="entregado">Entregado</option>
          </select>
        </div>
      </div>
      <p class="totales-pedido">Subtotal: <strong data-subtotal>${euro(0)}</strong> · Total: <strong data-total>${euro(0)}</strong></p>
      <p class="texto-suave">Si eliges «pagado», «enviado» o «entregado», el pedido recorre el mismo camino que un pago web: la base de datos le asigna el número de lote, descuenta el stock y avisa al cliente por correo según el estado.</p>
      <div class="modal-acciones">
        <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
        <button type="submit" class="boton boton-primario">Crear pedido</button>
      </div>
    </form>`, '40rem');

  const cuerpo = modal.cuerpo;
  const zonaLineas = cuerpo.querySelector('[data-lineas]');

  // Al elegir una ficha de la agenda se rellenan los datos del cliente
  const selectorCliente = cuerpo.querySelector('[data-cliente-guardado]');
  if (selectorCliente) {
    selectorCliente.addEventListener('change', () => {
      const opcion = selectorCliente.selectedOptions[0];
      const chequearAgenda = cuerpo.querySelector('input[name="guardarEnAgenda"]');
      if (!opcion || !opcion.value) {
        if (chequearAgenda) chequearAgenda.closest('label').hidden = false;
        return;
      }
      if (chequearAgenda) chequearAgenda.closest('label').hidden = true;
      const ficha = JSON.parse(opcion.dataset.cliente);
      cuerpo.querySelector('input[name="nombre"]').value = ficha.nombre || '';
      cuerpo.querySelector('input[name="apellidos"]').value = ficha.apellidos || '';
      cuerpo.querySelector('input[name="email"]').value = ficha.email || '';
      cuerpo.querySelector('input[name="telefono"]').value = ficha.telefono || '';
      cuerpo.querySelector('input[name="direccion"]').value = ficha.direccion || '';
      cuerpo.querySelector('input[name="cp"]').value = ficha.cp || '';
      cuerpo.querySelector('input[name="poblacion"]').value = ficha.poblacion || '';
      cuerpo.querySelector('input[name="provincia"]').value = ficha.provincia || '';
      cuerpo.querySelector('input[name="pais"]').value = ficha.pais || 'España';
    });
  }

  function anadirLinea() {
    const fila = document.createElement('div');
    fila.className = 'linea-nueva';
    fila.innerHTML = `
      <select name="producto">
        <option value="">— Línea libre —</option>
        ${opciones}
      </select>
      <input name="nombreLibre" placeholder="Concepto" hidden>
      <input name="cantidad" type="number" min="1" step="1" value="1" title="Cantidad">
      <input name="precio" type="number" min="0" step="0.01" placeholder="Precio €" title="Precio unitario">
      <button type="button" class="boton boton-fantasma boton-pequeno" data-quitar title="Quitar línea">×</button>`;
    zonaLineas.appendChild(fila);
  }

  anadirLinea();

  function lineasDelFormulario() {
    return [...zonaLineas.querySelectorAll('.linea-nueva')]
      .map((fila) => {
        const selector = fila.querySelector('select[name="producto"]');
        const cantidad = Math.max(0, Number.parseInt(fila.querySelector('input[name="cantidad"]').value, 10) || 0);
        const precio = Math.max(0, Number(String(fila.querySelector('input[name="precio"]').value).replace(',', '.')) || 0);
        if (!cantidad || precio <= 0) return null;
        if (selector.value) {
          const opcion = selector.selectedOptions[0];
          return { codigo: opcion.dataset.codigo || '', nombre: opcion.dataset.nombre || '', cantidad, precio_unitario: precio };
        }
        const nombre = fila.querySelector('input[name="nombreLibre"]').value.trim();
        if (!nombre) return null;
        return { codigo: '', nombre, cantidad, precio_unitario: precio };
      })
      .filter(Boolean);
  }

  function recalcular() {
    const subtotal = lineasDelFormulario().reduce((suma, l) => suma + l.cantidad * l.precio_unitario, 0);
    const envio = Number(String(cuerpo.querySelector('input[name="envio"]').value).replace(',', '.')) || 0;
    cuerpo.querySelector('[data-subtotal]').textContent = euro(subtotal);
    cuerpo.querySelector('[data-total]').textContent = euro(subtotal + envio);
  }

  zonaLineas.addEventListener('change', (evento) => {
    const fila = evento.target.closest('.linea-nueva');
    if (!fila) return;
    const selector = evento.target.closest('select[name="producto"]');
    if (selector) {
      const libre = fila.querySelector('input[name="nombreLibre"]');
      if (selector.value) {
        libre.hidden = true;
        libre.value = '';
        fila.querySelector('input[name="precio"]').value = selector.selectedOptions[0].dataset.precio || '0';
      } else {
        libre.hidden = false;
        fila.querySelector('input[name="precio"]').value = '';
      }
    }
    recalcular();
  });

  zonaLineas.addEventListener('input', (evento) => {
    if (evento.target.matches('input')) recalcular();
  });

  zonaLineas.addEventListener('click', (evento) => {
    const boton = evento.target.closest('button[data-quitar]');
    if (!boton) return;
    boton.closest('.linea-nueva').remove();
    if (!zonaLineas.querySelector('.linea-nueva')) anadirLinea();
    recalcular();
  });

  cuerpo.querySelector('[data-anadir]').addEventListener('click', anadirLinea);
  cuerpo.querySelector('input[name="envio"]').addEventListener('input', recalcular);
  cuerpo.querySelector('[data-cancelar]').addEventListener('click', modal.cerrar);

  cuerpo.querySelector('[data-formulario]').addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = evento.target.elements;
    const lineas = lineasDelFormulario();
    if (!lineas.length) {
      toast('Añade al menos una línea con cantidad y precio.', 'error');
      return;
    }
    const botonCrear = evento.target.querySelector('button[type="submit"]');
    botonCrear.disabled = true;
    try {
      const envio = Math.max(0, Number(String(campos.envio.value).replace(',', '.')) || 0);
      const redondear = (valor) => Math.round(valor * 100) / 100;
      const subtotal = redondear(lineas.reduce((suma, l) => suma + l.cantidad * l.precio_unitario, 0));
      const { data: pedidoCreado, error } = await sb().from('oms_pedidos')
        .insert({
          numero: `MANUAL-${Date.now()}`,
          cliente: {
            nombre: campos.nombre.value.trim(),
            apellidos: campos.apellidos.value.trim(),
            email: campos.email.value.trim(),
            telefono: campos.telefono.value.trim(),
            direccion: campos.direccion.value.trim(),
            cp: campos.cp.value.trim(),
            poblacion: campos.poblacion.value.trim(),
            provincia: campos.provincia.value.trim(),
            pais: campos.pais.value.trim() || 'España',
          },
          subtotal,
          envio,
          total: redondear(subtotal + envio),
          metodo: campos.metodo.value,
          estado: 'pendiente',
        })
        .select('id')
        .single();
      if (error) throw new Error(mensajeError(error));

      const errorLineas = (await sb().from('oms_pedidos_lineas')
        .insert(lineas.map((l) => ({ ...l, pedido: pedidoCreado.id })))).error;
      if (errorLineas) throw new Error(mensajeError(errorLineas));

      // Cliente tecleado a mano: se guarda en la agenda para la próxima vez
      // (si vino de una ficha, el selector lo indica y no se duplica)
      const vinoDeAgenda = Boolean(selectorCliente && selectorCliente.value);
      const guardarEnAgenda = Boolean(campos.guardarEnAgenda && campos.guardarEnAgenda.checked);
      if (!vinoDeAgenda && guardarEnAgenda && (campos.email.value.trim() || campos.nombre.value.trim())) {
        try {
          const errorAgenda = (await sb().from('oms_clientes').insert({
            nombre: campos.nombre.value.trim(),
            apellidos: campos.apellidos.value.trim(),
            email: campos.email.value.trim().toLowerCase(),
            telefono: campos.telefono.value.trim(),
            direccion: campos.direccion.value.trim(),
            cp: campos.cp.value.trim(),
            poblacion: campos.poblacion.value.trim(),
            provincia: campos.provincia.value.trim(),
            pais: campos.pais.value.trim() || 'España',
          })).error;
          if (errorAgenda) throw new Error(mensajeError(errorAgenda));
          toast('Cliente añadido también a la agenda.');
        } catch (errorAgenda) {
          // Duplicado u otro fallo de agenda: no bloquea la creación del pedido
          toast(errorAgenda.message.includes('duplicate') || errorAgenda.message.includes('unique')
            ? 'Ya había una ficha con ese email en la agenda.'
            : `No se pudo guardar en la agenda: ${errorAgenda.message}`, 'error');
        }
      }

      const estadoDeseado = campos.estado.value;
      const camino = {
        pendiente: [],
        pagado: ['pagado'],
        enviado: ['pagado', 'enviado'],
        entregado: ['pagado', 'enviado', 'entregado'],
      }[estadoDeseado] || [];
      let parado = false;
      for (const estado of camino) {
        const extra = estado === 'pagado' ? { pagado_en: new Date().toISOString() } : {};
        const errorEstado = (await sb().from('oms_pedidos').update({ estado, ...extra }).eq('id', pedidoCreado.id)).error;
        if (errorEstado) {
          toast(`Pedido creado, pero no se pudo marcar «${estado}»: ${mensajeError(errorEstado)}. Cámbiale el estado a mano.`, 'error');
          parado = true;
          break;
        }
      }

      let referencia = `MANUAL-${Date.now()}`;
      try {
        const final = (await asegurar(sb().from('oms_pedidos').select('numero, numero_publico').eq('id', pedidoCreado.id).single()));
        referencia = final?.numero_publico || final?.numero || referencia;
      } catch {}
      toast(`Pedido manual creado${parado ? '' : `: ${referencia}`}.`);
      modal.cerrar();
      if (alGuardar) await alGuardar();
    } catch (error) {
      if (error.message.includes('Tu rol no tiene permiso')) {
        mostrarAvisoPermiso();
      } else {
        toast(error.message, 'error');
      }
      botonCrear.disabled = false;
    }
  });
}
