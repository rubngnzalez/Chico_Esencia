// Clientes (solo admin): agenda de fichas para crear pedidos sin teclear
// los datos cada vez. NO son cuentas de acceso (eso es oms_usuarios, ámbito
// «cliente») ni distribuidores (su página es Distribuidores). La ficha solo
// alimenta el formulario de «Nuevo pedido»; cada pedido guarda su copia.
import { sb, asegurar, invocarFuncion, mensajeError } from '../bd.js';
import { escapar, fechaHora, toast, confirmar, abrirModal, etiquetaVacia } from '../api.js';

let filtroTexto = '';

export default async function (contenedor) {
  contenedor.innerHTML = `
    <div class="barra-herramientas">
      <input id="buscar-cliente" type="search" placeholder="Buscar por nombre o email…" class="selector-filtro" style="min-width:16rem;">
      <span class="texto-suave" id="contador-clientes"></span>
      <button id="boton-nuevo-cliente" class="boton boton-primario boton-pequeno" type="button" style="margin-left:auto;">+ Nuevo cliente</button>
    </div>
    <div class="barra-herramientas sin-borde">
      <p class="texto-suave">Agenda de clientes para crear pedidos sin teclear datos («Invitar a su zona» les envía el correo para entrar en zona-cliente.html y ver SUS pedidos; no es una cuenta de staff ni de distribuidor).</p>
    </div>
    <div id="zona-clientes" class="zona-tabla"><p class="cargando">Cargando clientes…</p></div>`;

  const zona = contenedor.querySelector('#zona-clientes');
  const buscador = contenedor.querySelector('#buscar-cliente');
  const contador = contenedor.querySelector('#contador-clientes');
  let clientes = [];

  async function cargar() {
    zona.innerHTML = '<p class="cargando">Cargando clientes…</p>';
    try {
      clientes = (await asegurar(
        sb().from('oms_clientes').select('*').order('nombre')
      )) || [];
      pintar();
    } catch (error) {
      zona.innerHTML = etiquetaVacia(`No se pudieron cargar los clientes: ${error.message}`);
    }
  }

  function visible(cliente) {
    const texto = filtroTexto.trim().toLowerCase();
    if (!texto) return true;
    return [cliente.nombre, cliente.apellidos, cliente.email, cliente.telefono, cliente.poblacion]
      .some((campo) => String(campo || '').toLowerCase().includes(texto));
  }

  function nombreCompleto(cliente) {
    return [cliente.nombre, cliente.apellidos].filter(Boolean).join(' ') || '(sin nombre)';
  }

  // Icono (avatar) del cliente en la lista: iniciales con un color fijo por
  // email/nombre, para reconocer a cada cliente de un vistazo en la tabla.
  const COLORES_AVATAR = ['#16261b', '#4a5d50', '#8a6d3b', '#6b7a6e', '#3e5c76', '#7d5a3c', '#556b2f', '#6e4b3a'];
  function inicialesDe(cliente) {
    const palabras = String(cliente.nombre || '').trim().split(/\s+/).filter(Boolean);
    if (palabras.length) {
      const iniciales = palabras.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
      if (iniciales) return iniciales;
    }
    const email = String(cliente.email || '').trim();
    return email ? email.slice(0, 2).toUpperCase() : '?';
  }
  function colorDe(cliente) {
    const base = String(cliente.email || cliente.nombre || cliente.id || '');
    let suma = 0;
    for (let i = 0; i < base.length; i++) suma = (suma * 31 + base.charCodeAt(i)) >>> 0;
    return COLORES_AVATAR[suma % COLORES_AVATAR.length];
  }
  function avatarCliente(cliente) {
    return `<span aria-hidden="true" style="display:inline-flex;align-items:center;justify-content:center;flex:none;width:34px;height:34px;border-radius:50%;background:${colorDe(cliente)};color:#f3eee2;font-size:.72rem;font-weight:600;letter-spacing:.03em;">${escapar(inicialesDe(cliente))}</span>`;
  }

  function pintar() {
    const lista = clientes.filter(visible);
    contador.textContent = `${lista.length} de ${clientes.length} clientes`;
    if (!lista.length) {
      zona.innerHTML = etiquetaVacia(filtroTexto
        ? 'Ningún cliente coincide con la búsqueda.'
        : 'Todavía no hay fichas de clientes. Créalas aquí o deja que Pedidos precargue con los pedidos existentes.');
      return;
    }
    zona.innerHTML = `
      <table class="tabla">
        <thead><tr><th>Nombre</th><th>Email</th><th>Teléfono</th><th>Población</th><th>Alta</th><th>Activo</th><th class="alineado-derecha">Acciones</th></tr></thead>
        <tbody>
          ${lista.map((c) => `
          <tr data-id="${escapar(c.id)}">
            <td><div style="display:flex;align-items:center;gap:.55rem;">${avatarCliente(c)}<div><strong>${escapar(nombreCompleto(c))}</strong>${c.notas ? `<br><span class="texto-suave">${escapar(c.notas)}</span>` : ''}</div></div></td>
            <td class="texto-suave">${escapar(c.email || '—')}</td>
            <td class="texto-suave">${escapar(c.telefono || '—')}</td>
            <td class="texto-suave">${escapar([c.cp, c.poblacion].filter(Boolean).join(' ') || '—')}</td>
            <td class="texto-suave">${fechaHora(c.creado_en)}</td>
            <td><label class="interruptor"><input type="checkbox" data-accion="activo" ${c.activo !== false ? 'checked' : ''}><span class="interruptor-pista"></span></label></td>
            <td class="alineado-derecha">
              <button class="boton boton-fantasma boton-pequeno" data-accion="pedidos" type="button" ${c.email ? '' : 'disabled title="Sin email no se pueden localizar sus pedidos"'}>Pedidos</button>
              <button class="boton boton-fantasma boton-pequeno" data-accion="invitar" type="button" ${c.email ? '' : 'disabled title="Sin email no se puede invitar"'}>Invitar a su zona</button>
              <button class="boton boton-fantasma boton-pequeno" data-accion="editar" type="button">Editar</button>
              <button class="boton boton-fantasma boton-pequeno" data-accion="borrar" type="button">Borrar</button>
            </td>
          </tr>`).join('')}
        </tbody>
      </table>`;
  }

  buscador.addEventListener('input', () => {
    filtroTexto = buscador.value;
    pintar();
  });

  // ─── Formulario de ficha (alta y edición) ────────────────────────────────
  function abrirFicha(cliente = null) {
    const esNueva = !cliente;
    const datos = cliente || { nombre: '', apellidos: '', email: '', telefono: '', direccion: '', cp: '', poblacion: '', provincia: '', pais: 'España', notas: '' };
    const modal = abrirModal(esNueva ? 'Nuevo cliente' : `Editar a ${nombreCompleto(datos)}`, `
      <form class="formulario">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:.6rem;">
          <div><label>Nombre *</label><input name="nombre" required value="${escapar(datos.nombre || '')}"></div>
          <div><label>Apellidos</label><input name="apellidos" value="${escapar(datos.apellidos || '')}"></div>
          <div><label>Email</label><input name="email" type="email" value="${escapar(datos.email || '')}"></div>
          <div><label>Teléfono</label><input name="telefono" value="${escapar(datos.telefono || '')}"></div>
          <div style="grid-column:1/-1;"><label>Dirección</label><input name="direccion" value="${escapar(datos.direccion || '')}"></div>
          <div><label>Código postal</label><input name="cp" value="${escapar(datos.cp || '')}"></div>
          <div><label>Población</label><input name="poblacion" value="${escapar(datos.poblacion || '')}"></div>
          <div><label>Provincia</label><input name="provincia" value="${escapar(datos.provincia || '')}"></div>
          <div><label>País</label><input name="pais" value="${escapar(datos.pais || 'España')}"></div>
        </div>
        <label>Notas internas (no salen en los correos)</label>
        <textarea name="notas" rows="2">${escapar(datos.notas || '')}</textarea>
        <div class="modal-acciones">
          <button type="button" class="boton boton-fantasma" data-cancelar>Cancelar</button>
          <button type="submit" class="boton boton-primario">${esNueva ? 'Crear ficha' : 'Guardar cambios'}</button>
        </div>
      </form>`, '34rem');

    modal.cuerpo.querySelector('[data-cancelar]').addEventListener('click', modal.cerrar);
    modal.cuerpo.querySelector('form').addEventListener('submit', async (evento) => {
      evento.preventDefault();
      const campos = evento.target.elements;
      const ficha = {
        nombre: campos.nombre.value.trim(),
        apellidos: campos.apellidos.value.trim(),
        email: campos.email.value.trim().toLowerCase(),
        telefono: campos.telefono.value.trim(),
        direccion: campos.direccion.value.trim(),
        cp: campos.cp.value.trim(),
        poblacion: campos.poblacion.value.trim(),
        provincia: campos.provincia.value.trim(),
        pais: campos.pais.value.trim() || 'España',
        notas: campos.notas.value.trim(),
      };
      if (!ficha.nombre) {
        toast('El nombre es obligatorio.', 'error');
        return;
      }
      if (ficha.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ficha.email)) {
        toast('El email no parece válido.', 'error');
        return;
      }
      const boton = evento.target.querySelector('button[type="submit"]');
      boton.disabled = true;
      try {
        let error;
        if (esNueva) {
          ({ error } = await sb().from('oms_clientes').insert(ficha));
        } else {
          ({ error } = await sb().from('oms_clientes').update(ficha).eq('id', cliente.id));
        }
        if (error) throw new Error(mensajeError(error));
        toast(esNueva ? `Cliente «${ficha.nombre}» creado: ya lo verás al crear un pedido.` : 'Ficha guardada.');
        modal.cerrar();
        await cargar();
      } catch (error) {
        boton.disabled = false;
        toast(error.message.includes('duplicate') || error.message.includes('unique')
          ? 'Ya existe una ficha con ese email.'
          : error.message, 'error');
      }
    });
  }

  // ─── Pedidos de la ficha ─────────────────────────────────────────────────
  async function abrirPedidos(cliente) {
    const modal = abrirModal(`Pedidos de ${nombreCompleto(cliente)}`, '<p class="cargando">Cargando pedidos…</p>', '32rem');
    try {
      const pedidos = (await asegurar(
        sb().from('oms_pedidos')
          .select('id, numero, numero_publico, estado, total, metodo, creado_en')
          .eq('cliente->>email', cliente.email)
          .order('creado_en', { ascending: false })
          .limit(100)
      )) || [];
      if (!pedidos.length) {
        modal.cuerpo.innerHTML = '<p class="texto-suave">Este cliente todavía no tiene pedidos con este email.</p>';
        return;
      }
      const referencia = (p) => p.numero_publico || p.numero;
      modal.cuerpo.innerHTML = `
        <table class="tabla tabla-compacta">
          <thead><tr><th>Número</th><th>Fecha</th><th>Método</th><th>Total</th><th>Estado</th></tr></thead>
          <tbody>
            ${pedidos.map((p) => `
            <tr>
              <td><strong>${escapar(referencia(p))}</strong></td>
              <td class="texto-suave">${fechaHora(p.creado_en)}</td>
              <td class="texto-suave">${escapar(p.metodo || '—')}</td>
              <td>${Number(p.total || 0).toFixed(2).replace('.', ',')} €</td>
              <td>${escapar(p.estado || '—')}</td>
            </tr>`).join('')}
          </tbody>
        </table>`;
    } catch (error) {
      modal.cuerpo.innerHTML = `<p class="texto-suave">No se pudieron cargar: ${escapar(error.message)}</p>`;
    }
  }

  // ─── Invitación a la zona de pedidos (zona-cliente.html) ─────────────────
  // Reutiliza «oms-cliente-acceso»: envía el correo de marca con un enlace
  // mágico (1 h). Si el cliente aún no tiene cuenta, la función la crea sola;
  // al entrar, la RLS solo le enseña los pedidos hechos con su email.
  async function invitarZona(cliente, boton) {
    const seguro = await confirmar(
      'Invitar a su zona de pedidos',
      `Se enviará a «${cliente.email}» el correo de acceso con un enlace para entrar en zona-cliente.html y ver SUS pedidos. ¿Continuar?`,
      'Enviar invitación'
    );
    if (!seguro) return;
    boton.disabled = true;
    try {
      const respuesta = await invocarFuncion('oms-cliente-acceso', { email: cliente.email });
      toast(respuesta?.mensaje || `Invitación enviada a «${cliente.email}».`);
    } catch (error) {
      toast(`No se pudo enviar la invitación: ${error.message}`, 'error');
    } finally {
      boton.disabled = false;
    }
  }

  zona.addEventListener('change', async (evento) => {
    const interruptor = evento.target.closest('input[data-accion="activo"]');
    if (!interruptor) return;
    const cliente = clientes.find((c) => c.id === interruptor.closest('tr').dataset.id);
    if (!cliente) return;
    try {
      const error = (await sb().from('oms_clientes').update({ activo: interruptor.checked }).eq('id', cliente.id)).error;
      if (error) throw new Error(mensajeError(error));
      cliente.activo = interruptor.checked;
      toast(interruptor.checked
        ? `«${nombreCompleto(cliente)}» activo (sale al crear pedidos).`
        : `«${nombreCompleto(cliente)}» archivado (no sale al crear pedidos).`);
    } catch (error) {
      interruptor.checked = !interruptor.checked;
      toast(error.message, 'error');
    }
  });

  zona.addEventListener('click', async (evento) => {
    const boton = evento.target.closest('button[data-accion]');
    if (!boton) return;
    const cliente = clientes.find((c) => c.id === boton.closest('tr').dataset.id);
    if (!cliente) return;

    if (boton.dataset.accion === 'editar') abrirFicha(cliente);
    if (boton.dataset.accion === 'pedidos') abrirPedidos(cliente);
    if (boton.dataset.accion === 'invitar') invitarZona(cliente, boton);
    if (boton.dataset.accion === 'borrar') {
      const seguro = await confirmar(
        'Borrar ficha',
        `¿Borrar a «${nombreCompleto(cliente)}» de la agenda? Sus pedidos NO se tocan (cada pedido guardó su copia de los datos).`,
        'Borrar'
      );
      if (!seguro) return;
      try {
        const error = (await sb().from('oms_clientes').delete().eq('id', cliente.id)).error;
        if (error) throw new Error(mensajeError(error));
        toast('Ficha borrada de la agenda.');
        await cargar();
      } catch (error) {
        toast(error.message, 'error');
      }
    }
  });

  contenedor.querySelector('#boton-nuevo-cliente').addEventListener('click', () => abrirFicha());

  await cargar();
}
