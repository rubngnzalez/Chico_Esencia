// Ajustes (solo admin): contacto, redes, SMTP, Redsys, envío, emails
// automáticos y notificaciones. Todo vive en la fila única de la tabla
// ajustes (una columna jsonb por sección). Los secretos (clave Redsys y
// contraseña SMTP) llegan enmascarados: campo vacío o máscara = conserva.
import { sb, mensajeError } from '../bd.js';
import { escapar, toast, abrirModal, abrirVistaPrevia } from '../api.js';
import { FACTURACION_DEFECTO } from './facturas.js';

const MASCARA = '••••••••';

// Zonas de envío gestionables desde el panel: cada una con su coste, su
// umbral de gratuidad y sus países (España va aparte). Qué productos se
// pueden enviar a cada zona se marca en cada producto: Productos → Editar
// (columna zonas_envio). Los valores por defecto son los acordados:
// España 5,90 € · Unión Europea 7,90 € · Latinoamérica 9,90 € · Resto 9,90 €.
const ZONAS_ENVIO = [
  { clave: 'espana', etiqueta: 'España', conPaises: false },
  { clave: 'unionEuropea', etiqueta: 'Unión Europea', conPaises: true },
  { clave: 'latinoamerica', etiqueta: 'Latinoamérica', conPaises: true },
  { clave: 'resto', etiqueta: 'Resto del mundo', conPaises: true },
];

const ZONAS_DEFECTO = {
  espana: { coste: 5.9, gratisDesde: 100 },
  unionEuropea: { coste: 7.9, gratisDesde: 0 },
  latinoamerica: { coste: 9.9, gratisDesde: 0 },
  resto: { coste: 9.9, gratisDesde: 0 },
};

const PAIS_ZONAS_DEFECTO = {
  unionEuropea: ['Portugal', 'Francia', 'Andorra', 'Alemania', 'Italia', 'Reino Unido', 'Países Bajos', 'Bélgica'],
  latinoamerica: ['México', 'Argentina', 'Colombia', 'Chile'],
  resto: ['Estados Unidos', 'Otro país'],
};

// Textos por defecto de los correos automáticos: se muestran rellenos en el
// formulario (editables) y la base de datos usa los suyos
// (oms_plantilla_seguimiento_defecto) si el ajuste se guarda vacío.
const PLANTILLAS_DEFECTO = {
  estadoPendiente: {
    asunto: 'Tu pedido {{pedido}} quedó registrado — SHADDAI · Esencia de Umbral',
    html: `<p>Hola, {{nombre}}:</p>
<p>Tu pedido <strong>{{pedido}}</strong> figura ahora como <strong>pendiente</strong> a la espera del pago o de su confirmación.</p>
<p>Detalle del pedido:</p>
{{articulos}}
<p style="margin:12px 0 0;font-size:1.05rem;"><strong>Total:</strong> {{total}}</p>
<p>En cuanto se confirme el pago te escribimos de nuevo con el siguiente paso.</p>
<p>Un saludo,<br>SHADDAI · Esencia de Umbral</p>`,
  },
  estadoPagado: {
    asunto: 'Pago confirmado: {{pedido}} está en preparación — SHADDAI · Esencia de Umbral',
    html: `<p>Hola, {{nombre}}:</p>
<p>Hemos recibido el pago de tu pedido <strong>{{pedido}}</strong>: ya está en preparación y te avisaremos en cuanto salga de nuestras manos.</p>
<p>Detalle del pedido:</p>
{{articulos}}
<p style="margin:12px 0 0;font-size:1.05rem;"><strong>Total:</strong> {{total}}</p>
<p>Gracias por confiar en SHADDAI · Esencia de Umbral.</p>`,
  },
  estadoPagadoProforma: {
    asunto: 'Transferencia recibida: {{pedido}} en preparación — SHADDAI',
    html: `<p>Hola, {{nombre}}:</p>
<p>Hemos recibido el importe de tu pedido <strong>{{pedido}}</strong> por transferencia. Ya está en preparación y te avisaremos cuando salga.</p>
<p>Detalle del pedido:</p>
{{articulos}}
<p style="margin:12px 0 0;font-size:1.05rem;"><strong>Total:</strong> {{total}}</p>
<p>Gracias por confiar en SHADDAI · Esencia de Umbral.</p>`,
  },
  estadoEntregado: {
    asunto: 'Tu pedido {{pedido}} ha sido entregado — SHADDAI · Esencia de Umbral',
    html: `<p>Hola, {{nombre}}:</p>
<p>Tu pedido <strong>{{pedido}}</strong> figura como <strong>entregado</strong>. Esperamos que la llegada haya ido sobre ruedas y que el momento de abrirlo haya estado a la altura.</p>
<p>Si algo no ha llegado como debía o tienes cualquier duda, responde a este correo y lo resolvemos enseguida.</p>
<p>Inhala el origen, exhala tu esencia.</p>
<p>Un abrazo,<br>SHADDAI · Esencia de Umbral</p>`,
  },
  estadoCancelado: {
    asunto: 'Tu pedido {{pedido}} ha sido cancelado — SHADDAI · Esencia de Umbral',
    html: `<p>Hola, {{nombre}}:</p>
<p>Tu pedido <strong>{{pedido}}</strong> ha quedado <strong>cancelado</strong> y no se enviará.</p>
<p>Si la cancelación no la esperabas, o quieres volver a hacer el pedido o cambiar cualquier dato, responde a este correo y lo retomamos contigo enseguida.</p>
<p>Si habías pagado por transferencia, te devolveremos el importe lo antes posible.</p>
<p>Gracias por tu tiempo,<br>SHADDAI · Esencia de Umbral</p>`,
  },
  seguimientoEnvio: {
    asunto: 'Tu pedido {{pedido}} ya va en camino 📦',
    html: `<p>Hola, {{nombre}}:</p>
<p>Tu paquete acaba de salir. Queremos que el trayecto sea tan fluido como esperas.</p>
{{bloqueSeguimiento}}
<p>Tiempo estimado de entrega: {{plazo}}.</p>
<p>Prepara un momento de calma para cuando lo recibas; nos hemos asegurado de cuidar cada detalle del embalaje.</p>
<p>Nos seguimos leyendo,<br>SHADDAI · Esencia de Umbral</p>`,
  },
  seguimientoCuidado: {
    asunto: '¿Cómo ha sido tu primer contacto con tu pedido?',
    html: `<p>Hola, {{nombre}}:</p>
<p>Hace unos días que tu pedido debió llegar a tus manos. Esperamos que la llegada haya ido sobre ruedas.</p>
<p>Para que le saques el máximo partido desde el primer momento, hemos preparado una breve guía con algunos consejos esenciales de uso y conservación:</p>
<ul>
<li><strong>Conservación:</strong> guarda tu esencia lejos de la luz solar directa y de fuentes de calor; así el aroma se mantiene intacto mucho más tiempo.</li>
<li><strong>Aplicación:</strong> aplícala sobre piel hidratada (muñecas, cuello o interior de los codos): la fragancia fija mejor y se desarrolla por capas.</li>
<li><strong>Truco:</strong> espera unos segundos tras aplicarla antes de acercarla a la nariz; las notas de salida se abren con la calidez de la piel.</li>
</ul>
<p>Si te ha surgido cualquier duda sobre cómo integrarlo en tu rutina, solo tienes que responder a este mensaje. Estamos aquí para ayudarte.</p>
<p>Con aprecio,<br>SHADDAI · Esencia de Umbral</p>`,
  },
  seguimientoOpinion: {
    asunto: 'Tu opinión nos importa (de verdad)',
    html: `<p>Hola, {{nombre}}:</p>
<p>Esperamos que estés disfrutando de tu pedido {{pedido}}.</p>
<p>Para nosotros, el trabajo no termina cuando entregamos un pedido; nos importa conocer el impacto real que tiene en quien lo recibe. Tu experiencia nos ayuda a seguir afinando cada fórmula y cada detalle.</p>
<p>¿Nos dedicarías 2 minutos para contarnos tus impresiones?</p>
<p style="text-align:center;margin:24px 0;"><a href="https://omshaddai.com/contacto.html" style="display:inline-block;background:#16261b;color:#f3eee2;font-family:Verdana,Arial,sans-serif;font-size:14px;padding:12px 22px;text-decoration:none;border-radius:4px;">Dejar mi valoración</a></p>
<p>Gracias por formar parte de esto.</p>
<p>Un abrazo,<br>SHADDAI · Esencia de Umbral</p>`,
  },
};

const PESTANAS = [
  { clave: 'contacto', texto: 'Contacto' },
  { clave: 'redes', texto: 'Redes sociales' },
  { clave: 'smtp', texto: 'SMTP' },
  { clave: 'redsys', texto: 'Pago (Redsys)' },
  { clave: 'envio', texto: 'Envío' },
  { clave: 'numeracion', texto: 'Pedidos' },
  { clave: 'facturacion', texto: 'Facturación' },
  { clave: 'emails_automaticos', texto: 'Emails automáticos' },
  { clave: 'notificaciones', texto: 'Notificaciones' },
  { clave: 'distribucion', texto: 'Distribución' },
  { clave: 'sistema', texto: 'Sistema (oculto)' },
];

// Inventario de todo lo que vive hardcodeado en el código (repo) y en los
// secretos de despliegue: se muestra en la pestaña Sistema para que la
// administración los vea y los edite (copia de consulta en la base de datos).
const VALORES_CODIGO = {
  supabaseUrl: 'https://zjzqbugpdpfuttdwagai.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpqenFidWdwZHBmdXR0ZHdhZ2FpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE1OTUxOTIsImV4cCI6MjA5NzE3MTE5Mn0.Z9yr-0aBTwQyyurC-V4-hJ01nRxpbhz-MTkW7pVDZDA',
  supabaseRef: 'zjzqbugpdpfuttdwagai',
  apiWorkerUrl: 'https://shaddai-panel.redes-301dpi.workers.dev',
  dominioWeb: 'omshaddai.com',
  d1Database: 'shaddai · 892de753-37a5-4361-bfa2-84d62b46689b',
  secretosWorker: 'SECRETO_SESION · RESEND_API_KEY (solo con «npx wrangler secret put …»)',
  redsysComercio: '372022558',
  redsysTerminal: '1',
  redsysMoneda: '978',
  redsysClave: 'sq7HjrUOBfKmC576ILgskD5srU870gJ7',
  redsysEntorno: 'test',
  redsysUrlTest: 'https://sis-t.redsys.es:25443/sis/realizarPago',
  redsysUrlProduccion: 'https://sis.redsys.es/sis/realizarPago',
  redsysFucPruebas: '999008889',
  redsysClavePruebas: 'sq7HjrUOBf2m7spUjazlA',
  githubRepo: 'https://github.com/rubngnzalez/Chico_Esencia',
  githubRama: 'main',
  despliegue: 'GitHub Pages (web + /admin) · Cloudflare Worker (API + /panel)',
  emailGeneral: 'info@omshaddai.com',
  emailPedidos: 'pedidos@omshaddai.com',
};

// Los dos valores de conexión reales están ya cargados en esta página:
// enseñamos siempre lo que de verdad está usando el panel ahora mismo.
if (window.SUPABASE_URL) VALORES_CODIGO.supabaseUrl = window.SUPABASE_URL;
if (window.SUPABASE_ANON_KEY) VALORES_CODIGO.supabaseAnonKey = window.SUPABASE_ANON_KEY;

let pestanaActual = 'contacto';
let ajustes = null;

export default async function (contenedor) {
  contenedor.innerHTML = '<p class="cargando">Cargando ajustes…</p>';
  try {
    ajustes = await (async () => {
      const { data, error } = await sb().from('oms_ajustes').select('*').eq('id', 'general').maybeSingle();
      if (error) throw new Error(mensajeError(error));
      if (!data) {
        const { error: errorInsert } = await sb().from('oms_ajustes').insert({ id: 'general' });
        if (errorInsert) throw new Error(mensajeError(errorInsert));
        const { data: creada } = await sb().from('oms_ajustes').select('*').eq('id', 'general').maybeSingle();
        return creada;
      }
      return data;
    })();
  } catch (error) {
    contenedor.innerHTML = `<p class="estado-vacio">No se pudieron cargar los ajustes: ${error.message}</p>`;
    return;
  }

  contenedor.innerHTML = `
    <div class="pestanas" role="tablist">
      ${PESTANAS.map((p) => `<button class="pestana ${p.clave === pestanaActual ? 'activa' : ''}" data-pestana="${p.clave}" type="button">${p.texto}</button>`).join('')}
    </div>
    <div id="zona-ajustes"></div>`;

  const zona = contenedor.querySelector('#zona-ajustes');

  const pintar = () => {
    if (pestanaActual === 'numeracion') {
      pintarNumeracion(zona);
      return;
    }
    if (pestanaActual === 'facturacion') {
      pintarFacturacion(zona);
      return;
    }
    const datos = ajustes[pestanaActual] || {};
    if (pestanaActual === 'contacto') pintarContacto(zona, datos);
    else if (pestanaActual === 'redes') pintarRedes(zona, datos);
    else if (pestanaActual === 'smtp') pintarSmtp(zona, datos);
    else if (pestanaActual === 'redsys') pintarRedsys(zona, datos);
    else if (pestanaActual === 'envio') pintarEnvio(zona, datos);
    else if (pestanaActual === 'emails_automaticos') pintarEmails(zona, datos);
    else if (pestanaActual === 'distribucion') pintarDistribucion(zona, datos);
    else if (pestanaActual === 'sistema') pintarSistema(zona, datos);
    else pintarNotificaciones(zona, datos);
  };

  // Las pestañas viven en `contenedor` (hermanas de #zona-ajustes): el
  // listener debe estar en `contenedor` o los clics nunca se detectan.
  contenedor.addEventListener('click', (evento) => {
    const boton = evento.target.closest('.pestana');
    if (!boton) return;
    pestanaActual = boton.dataset.pestana;
    contenedor.querySelectorAll('.pestana').forEach((p) => p.classList.toggle('activa', p.dataset.pestana === pestanaActual));
    pintar();
  });

  pintar();
}

// Guarda una sección: fusiona con lo guardado (los secretos vacíos conservan)
async function guardarSeccion(seccion, valores) {
  const actual = ajustes[seccion] || {};
  const fusion = { ...actual, ...valores };
  const error = (await sb().from('oms_ajustes').update({ [seccion]: fusion }).eq('id', 'general')).error;
  if (error) throw new Error(mensajeError(error));
  ajustes[seccion] = fusion;
  toast('Ajustes guardados.');
}

function formularioSimple(zona, campos, extra = '') {
  zona.innerHTML = `
    <form class="formulario ajustes-formulario">
      <div class="formulario-grid">${campos}</div>
      ${extra}
      <div class="modal-acciones"><button type="submit" class="boton boton-primario">Guardar ajustes</button></div>
    </form>`;
  return zona.querySelector('form');
}

function campoTexto(nombre, etiqueta, valor, tipo = 'text', marcador = '') {
  return `<div>
    <label>${etiqueta}</label>
    <input name="${nombre}" type="${tipo}" value="${escapar(valor ?? '')}" ${marcador ? `placeholder="${escapar(marcador)}"` : ''}>
  </div>`;
}

function campoInterruptor(nombre, etiqueta, marcado) {
  return `<div class="formulario-opciones">
    <label class="interruptor"><input type="checkbox" name="${nombre}" ${marcado ? 'checked' : ''}><span class="interruptor-pista"></span> ${etiqueta}</label>
  </div>`;
}

function pintarContacto(zona, datos) {
  const formulario = formularioSimple(zona,
    campoTexto('telefono', 'Teléfono', datos.telefono) +
    campoTexto('direccion', 'Dirección', datos.direccion) +
    campoTexto('horario', 'Horario', datos.horario),
    `<label>Emails de destino de contacto y avisos (uno por línea) *</label>
     <textarea name="emailsDestino" rows="3" required>${escapar((datos.emailsDestino || []).join('\n'))}</textarea>`);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    try {
      await guardarSeccion('contacto', {
        emailsDestino: campos.emailsDestino.value.split(/[\n,;]+/).map((e) => e.trim()).filter(Boolean),
        telefono: campos.telefono.value.trim(),
        direccion: campos.direccion.value.trim(),
        horario: campos.horario.value.trim(),
      });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

function pintarRedes(zona, datos) {
  const formulario = formularioSimple(zona,
    ['instagram', 'tiktok', 'pinterest', 'facebook', 'youtube', 'whatsapp']
      .map((red) => campoTexto(red, red.charAt(0).toUpperCase() + red.slice(1), datos[red], 'url', 'https://…'))
      .join(''));
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const envio = {};
    ['instagram', 'tiktok', 'pinterest', 'facebook', 'youtube', 'whatsapp'].forEach((red) => {
      envio[red] = campos[red].value.trim();
    });
    try {
      await guardarSeccion('redes', envio);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

function pintarSmtp(zona, datos) {
  const hayClave = Boolean(datos.contrasena);
  const formulario = formularioSimple(zona,
    campoTexto('host', 'Servidor (host)', datos.host, 'text', 'p. ej. smtp.gmail.com') +
    campoTexto('puerto', 'Puerto', datos.puerto ?? 587, 'number') +
    campoTexto('usuario', 'Usuario', datos.usuario) +
    campoTexto('contrasena', 'Contraseña', '', 'password', hayClave ? 'Hay una contraseña guardada: dejar vacío para conservarla' : 'Contraseña') +
    campoTexto('desde', 'Remitente (De:)', datos.desde, 'text', 'SHADDAI <info@omshaddai.com>') +
    campoInterruptor('activo', 'SMTP activo', datos.activo),
    `<p class="nota-secreto">${hayClave ? 'Hay una contraseña guardada. Escribe una nueva solo si quieres reemplazarla.' : 'Sin contraseña guardada.'}</p>
     <div class="ayuda-seccion">
       <p><strong>Sobre el envío real:</strong> hay dos caminos. (1) <strong>SMTP de esta sección</strong> (recomendado):
       con «SMTP activo», cada correo nuevo de la bandeja sale por este servidor (p. ej. smtp.gmail.com:587; Gmail exige
       una <em>contraseña de aplicación</em>, no la normal). Requiere la función <code>oms-correo-smtp</code> desplegada y
       el token <code>correo_smtp_token</code> en vault. (2) <strong>Resend</strong> (secreto <code>RESEND_API_KEY</code>),
       el envío clásico de las Edge Functions. Sin ninguno de los dos, cada correo queda en
       <em>Email marketing → Bandeja de salida</em> descargable como .eml y se puede reintentar desde la bandeja.</p>
     </div>`);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const contrasena = campos.contrasena.value;
    const valores = {
      host: campos.host.value.trim(),
      puerto: Number.parseInt(campos.puerto.value, 10) || 587,
      usuario: campos.usuario.value.trim(),
      desde: campos.desde.value.trim(),
      activo: campos.activo.checked,
    };
    if (contrasena && contrasena !== MASCARA) valores.contrasena = contrasena;
    try {
      await guardarSeccion('smtp', valores);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

function pintarRedsys(zona, datos) {
  const hayClave = Boolean(datos.clave);
  const formulario = formularioSimple(zona,
    campoTexto('fuc', 'Código FUC', datos.fuc) +
    campoTexto('terminal', 'Terminal', datos.terminal ?? '1') +
    campoTexto('moneda', 'Moneda (978 = EUR)', datos.moneda ?? '978') +
    `<div>
      <label>Entorno</label>
      <select name="entorno">
        <option value="test" ${datos.entorno !== 'produccion' ? 'selected' : ''}>Test (sis-t.redsys.es)</option>
        <option value="produccion" ${datos.entorno === 'produccion' ? 'selected' : ''}>Producción (sis.redsys.es)</option>
      </select>
    </div>` +
    campoTexto('clave', 'Clave secreta', '', 'password', hayClave ? 'Hay una clave guardada: dejar vacío para conservarla' : 'Clave secreta (clave de operación)') +
    campoTexto('nombreComercio', 'Nombre del comercio', datos.nombreComercio) +
    campoTexto('urlOk', 'URL de pago correcto', datos.urlOk) +
    campoTexto('urlKo', 'URL de pago cancelado', datos.urlKo) +
    campoTexto('urlNotificacion', 'URL de notificación', datos.urlNotificacion, 'text', 'https://TU_REF.supabase.co/functions/v1/redsys-notificacion') +
    campoInterruptor('metodoTarjeta', 'Permitir tarjeta', datos.metodoTarjeta !== false) +
    campoInterruptor('metodoBizum', 'Permitir Bizum', datos.metodoBizum !== false),
    `<p class="nota-secreto">${hayClave ? 'Hay una clave guardada (nunca se vuelve a mostrar). Deja el campo vacío para conservarla.' : 'Sin clave guardada: los pagos firmados en servidor no funcionarán hasta que la introduzcas.'}</p>
     <div class="ayuda-seccion">
       <p><strong>De test a producción:</strong> pide a tu banco el FUC definitivo y la clave de producción, cámbialos aquí junto al entorno «Producción» y guarda. Con funciones desplegadas (fase 2), pon en «URL de notificación» la dirección de la función <code>redsys-notificacion</code>.</p>
       <p><strong>Modo test sin funciones:</strong> mientras el entorno sea «test», la web pública puede firmar en cliente con la clave de pruebas de Redsys (la vista pública solo la expone en test). En producción, la clave real nunca sale de Supabase: despliega las funciones (fase 2) antes de cambiar de entorno.</p>
     </div>`);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const clave = campos.clave.value;
    const valores = {
      fuc: campos.fuc.value.trim(),
      terminal: campos.terminal.value.trim() || '1',
      moneda: campos.moneda.value.trim() || '978',
      entorno: campos.entorno.value,
      nombreComercio: campos.nombreComercio.value.trim(),
      urlOk: campos.urlOk.value.trim(),
      urlKo: campos.urlKo.value.trim(),
      urlNotificacion: campos.urlNotificacion.value.trim(),
      metodoTarjeta: campos.metodoTarjeta.checked,
      metodoBizum: campos.metodoBizum.checked,
    };
    if (clave && clave !== MASCARA) valores.clave = clave;
    try {
      await guardarSeccion('redsys', valores);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

async function pintarEnvio(zona, datos) {
  const configZona = (clave) => {
    const base = { ...(ZONAS_DEFECTO[clave] || {}), ...((datos.zonas || {})[clave] || {}) };
    if (!datos.zonas) {
      // Sin zonas guardadas: el formulario muestra los valores clásicos que
      // están realmente publicados (compatibilidad pre-migración)
      if (clave === 'espana') {
        if (datos.coste != null) base.coste = datos.coste;
        if (datos.gratisDesde != null) base.gratisDesde = datos.gratisDesde;
      }
      if (clave === 'unionEuropea' && datos.costeInternacional != null) {
        base.coste = datos.costeInternacional;
      }
    }
    return base;
  };
  const paisesDe = (clave) => {
    const guardados = (datos.paises || {})[clave];
    return Array.isArray(guardados) ? guardados : (PAIS_ZONAS_DEFECTO[clave] || []);
  };

  const campoZona = ({ clave, etiqueta, conPaises }) => {
    const cfg = configZona(clave);
    return `
      <fieldset class="plantilla-email">
        <legend>${escapar(etiqueta)}</legend>
        <div class="formulario-grid">
          <div>
            <label>Coste de envío (€)</label>
            <input name="coste__${clave}" type="number" step="0.01" min="0" value="${escapar(cfg.coste ?? 0)}">
          </div>
          <div>
            <label>Envío gratis desde (€, 0 = nunca)</label>
            <input name="gratis__${clave}" type="number" step="0.01" min="0" value="${escapar(cfg.gratisDesde ?? 0)}">
          </div>
        </div>
        ${conPaises ? `
        <label>Países de esta zona (uno por línea)</label>
        <textarea name="paises__${clave}" rows="3">${escapar(paisesDe(clave).join('\n'))}</textarea>` : ''}
      </fieldset>`;
  };

  zona.innerHTML = `
    <form class="formulario ajustes-formulario">
      <div class="ayuda-seccion">
        <p><strong>Gestión de envío por zonas.</strong> La zona se decide con el país del formulario de pago:
        España para envíos nacionales y las listas de países de cada zona para el resto. Los costes y países se
        guardan en <code>envio.zonas</code> y <code>envio.paises</code> y la web los lee al momento.
        <strong>Qué productos se pueden enviar a cada zona se marca en cada producto</strong>:
        Productos → Editar → Zonas de envío disponibles.</p>
      </div>
      <div class="barra-herramientas sin-borde">
        ${campoInterruptor('activo', 'Cobrar envío', datos.activo !== false)}
      </div>
      ${ZONAS_ENVIO.map(campoZona).join('')}
      <label>Plazos y texto de envío (se muestra en la web)</label>
      <textarea name="plazos" rows="3" maxlength="2000">${escapar(datos.plazos || '')}</textarea>
      <div class="modal-acciones"><button type="submit" class="boton boton-primario">Guardar ajustes</button></div>
    </form>`;

  const formulario = zona.querySelector('form');
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const numero = (valor) => Number(String(valor).replace(',', '.')) || 0;
    const zonas = {};
    ZONAS_ENVIO.forEach(({ clave }) => {
      zonas[clave] = {
        coste: numero(campos[`coste__${clave}`].value),
        gratisDesde: numero(campos[`gratis__${clave}`].value),
      };
    });
    const paises = {};
    ZONAS_ENVIO.filter((z) => z.conPaises).forEach(({ clave }) => {
      paises[clave] = campos[`paises__${clave}`].value.split(/[\n,;]+/).map((p) => p.trim()).filter(Boolean);
    });
    try {
      await guardarSeccion('envio', {
        activo: campos.activo.checked,
        plazos: campos.plazos.value.trim(),
        // compatibilidad con la vista pública anterior
        coste: zonas.espana.coste,
        gratisDesde: zonas.espana.gratisDesde,
        costeInternacional: zonas.unionEuropea.coste,
        gratisDesdeInternacional: zonas.unionEuropea.gratisDesde,
        zonas,
        paises,
      });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

// Pestaña Pedidos: numeración por lotes de los pedidos pagados. Vive en la
// tabla oms_numeracion (una fila): «lote» es el prefijo (SHAD01) y «ultimo»
// el último secuencial repartido. El número definitivo (SHAD01-00001) lo
// asigna la base de datos al verificarse el pago; aquí solo se cambia el
// lote (sin tocar el contador) y se consulta por dónde va la numeración.
function pintarNumeracion(zona) {
  zona.innerHTML = '<p class="cargando">Cargando numeración…</p>';
  let fila = null;

  const siguienteDe = () => {
    const lote = String(fila?.lote || 'SHAD01').toUpperCase();
    const ultimo = Number(fila?.ultimo) || 0;
    return `${lote}-${String(ultimo + 1).padStart(5, '0')}`;
  };

  const pintarFormulario = () => {
    const ultimo = Number(fila?.ultimo) || 0;
    zona.innerHTML = `
      <form class="formulario ajustes-formulario">
        <div class="ayuda-seccion">
          <p><strong>Numeración por lotes.</strong> Cada pedido recibe su número definitivo solo cuando la compra
          queda verificada con su pago (el TPV confirma vía Redsys): <code>LOTE-00001</code>, <code>LOTE-00002</code>…
          El número interno que viaja al TPV (columna «ref.» del listado de Pedidos) lo genera la pasarela y no se
          muestra al cliente. Al abrir un lote nuevo (p. ej. <code>SHAD02</code>) el contador sigue su curso; para
          reiniciarlo hay que hacerlo en la base de datos.</p>
        </div>
        <div class="formulario-grid">
          <div>
            <label>Número de lote actual</label>
            <input name="lote" maxlength="8" value="${escapar(fila?.lote || 'SHAD01')}" placeholder="SHAD01">
          </div>
          <div>
            <label>Último pedido numerado de este lote</label>
            <input type="text" value="${ultimo === 0 ? '—' : `${escapar(String(fila?.lote || 'SHAD01').toUpperCase())}-${String(ultimo).padStart(5, '0')}`}" readonly disabled>
          </div>
          <div>
            <label>Próximo número a asignar</label>
            <input type="text" value="${siguienteDe()}" readonly disabled>
          </div>
        </div>
        <div class="modal-acciones"><button type="submit" class="boton boton-primario">Guardar numeración</button></div>
      </form>`;

    zona.querySelector('form').addEventListener('submit', async (evento) => {
      evento.preventDefault();
      const lote = evento.target.elements.lote.value.trim().toUpperCase();
      if (!/^[A-Z0-9]{3,8}$/.test(lote)) {
        toast('El lote debe tener entre 3 y 8 letras o números (p. ej. SHAD01).', 'error');
        return;
      }
      const boton = evento.target.querySelector('button[type="submit"]');
      boton.disabled = true;
      try {
        const { error } = await sb()
          .from('oms_numeracion')
          .upsert({ id: 'unica', lote }, { onConflict: 'id' });
        if (error) throw new Error(mensajeError(error));
        fila = { ...(fila || {}), id: 'unica', lote };
        toast('Numeración guardada.');
        pintarFormulario();
      } catch (error) {
        toast(error.message, 'error');
        boton.disabled = false;
      }
    });
  };

  (async () => {
    try {
      const { data, error } = await sb().from('oms_numeracion').select('*').eq('id', 'unica').maybeSingle();
      if (error) throw new Error(mensajeError(error));
      fila = data;
    } catch (error) {
      zona.innerHTML = `<p class="estado-vacio">No se pudo cargar la numeración: ${error.message}</p>`;
      return;
    }
    pintarFormulario();
  })();
}

// Pestaña Facturación: datos fiscales del EMISOR (tu negocio) que se imprimen
// en cada factura, impuestos por defecto (IVA/IRPF), logotipo del encabezado,
// prefijo de sugerencia de numeración, notas y texto legal del pie.
// Todo vive en la columna jsonb «facturacion» de oms_ajustes. Son valores POR
// DEFECTO: cada factura guarda su copia al emitirse y ya no cambia.
function pintarFacturacion(zona) {
  const datos = { ...JSON.parse(JSON.stringify(FACTURACION_DEFECTO)), ...(ajustes.facturacion || {}) };
  const emisor = { ...FACTURACION_DEFECTO.emisor, ...(datos.emisor || {}) };

  const formulario = formularioSimple(zona,
    campoTexto('nombre', 'Nombre fiscal / Razón social', emisor.nombre) +
    campoTexto('nif', 'NIF / CIF', emisor.nif) +
    campoTexto('direccion', 'Dirección fiscal', emisor.direccion) +
    campoTexto('cp', 'Código postal', emisor.cp) +
    campoTexto('poblacion', 'Población', emisor.poblacion) +
    campoTexto('provincia', 'Provincia', emisor.provincia) +
    campoTexto('pais', 'País', emisor.pais) +
    campoTexto('telefono', 'Teléfono', emisor.telefono) +
    campoTexto('email', 'Email', emisor.email, 'email') +
    campoTexto('web', 'Web', emisor.web, 'text', 'https://…'),
    `
    <h3 class="detalle-subtitulo">Impuestos por defecto</h3>
    <div class="formulario-grid">
      <div>
        <label>IVA (%)</label>
        <input name="ivaPorcentaje" type="number" min="0" max="100" step="0.5" value="${escapar(datos.ivaPorcentaje ?? 21)}">
      </div>
      <div>
        <label>Retención IRPF (%) — 0 = sin retención</label>
        <input name="irpfPorcentaje" type="number" min="0" max="100" step="0.5" value="${escapar(datos.irpfPorcentaje ?? 0)}">
      </div>
      <div>
        <label>Recargo de equivalencia (%) — 0 = sin recargo</label>
        <input name="rePorcentaje" type="number" min="0" max="100" step="0.1" value="${escapar(datos.rePorcentaje ?? 0)}">
      </div>
    </div>
    <p class="texto-suave" style="margin:.4rem 0 0;">Recargo de equivalencia: solo para ventas a <strong>revendedores finales</strong> sin facturación propia (régimen de equivalencia); con IVA 21 % el recargo legal es 5,2 % sobre la base y se AÑADE al total. Se decide en cada factura al emitirla.</p>
    <div class="formulario-opciones">
      <label class="interruptor"><input type="checkbox" name="ivaIncluido" ${datos.ivaIncluido !== false ? 'checked' : ''}><span class="interruptor-pista"></span>
        Los precios de la tienda ya llevan el IVA dentro (venta a particular). Desmárcalo si facturas a empresas con precios sin IVA: entonces el IVA se suma al total.</label>
    </div>
    <h3 class="detalle-subtitulo">Encabezado y numeración</h3>
    <div class="formulario-grid">
      <div>
        <label>Logotipo del encabezado de la factura (URL)</label>
        <input name="logo" value="${escapar(datos.logo || FACTURACION_DEFECTO.logo)}">
      </div>
      <div>
        <label>Prefijo de sugerencia de número (opcional)</label>
        <input name="prefijo" maxlength="12" value="${escapar(datos.prefijo || '')}" placeholder="p. ej. 2026/ ó FAC-">
      </div>
    </div>
    <label>Notas que salen por defecto en cada factura</label>
    <textarea name="notas" rows="2" placeholder="p. ej. Pago por transferencia a la cuenta ES00…">${escapar(datos.notas || '')}</textarea>
    <label>Texto legal del pie de factura</label>
    <textarea name="pieLegal" rows="3" placeholder="Deja vacío para no imprimir pie legal">${escapar(datos.pieLegal || '')}</textarea>
    <div class="ayuda-seccion">
      <p><strong>Cómo funciona:</strong> con esto relleno, en <em>Pedidos → Ver → Generar factura</em> (o en la
      sección <em>Facturas</em>) eliges el pedido, tecleas el número de factura de tu serie y el panel imprime un
      A4 oficial con el logo, tus datos fiscales, los del cliente, las líneas, la base imponible y los impuestos.
      Cada factura guarda una copia de todos los datos al emitirse: reimprimir años después da siempre el mismo
      documento. Las facturas se anulan (nunca se borran) desde la sección <em>Facturas</em>.</p>
    </div>`);

  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    try {
      await guardarSeccion('facturacion', {
        emisor: {
          nombre: campos.nombre.value.trim(),
          nif: campos.nif.value.trim(),
          direccion: campos.direccion.value.trim(),
          cp: campos.cp.value.trim(),
          poblacion: campos.poblacion.value.trim(),
          provincia: campos.provincia.value.trim(),
          pais: campos.pais.value.trim() || 'España',
          telefono: campos.telefono.value.trim(),
          email: campos.email.value.trim(),
          web: campos.web.value.trim(),
        },
        ivaPorcentaje: Math.max(0, Number(String(campos.ivaPorcentaje.value).replace(',', '.')) || 0),
        irpfPorcentaje: Math.max(0, Number(String(campos.irpfPorcentaje.value).replace(',', '.')) || 0),
        rePorcentaje: Math.max(0, Number(String(campos.rePorcentaje.value).replace(',', '.')) || 0),
        ivaIncluido: campos.ivaIncluido.checked,
        logo: campos.logo.value.trim() || FACTURACION_DEFECTO.logo,
        prefijo: campos.prefijo.value.trim(),
        notas: campos.notas.value.trim(),
        pieLegal: campos.pieLegal.value.trim(),
      });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

function pintarEmails(zona, datos) {
  const plantilla = (nombre, titulo) => {
    const p = {
      activo: true, asunto: '', html: '',
      ...(PLANTILLAS_DEFECTO[nombre] || {}),
      ...(datos[nombre] || {}),
    };
    return `
      <fieldset class="plantilla-email">
        <legend>${titulo}</legend>
        ${campoInterruptor(`${nombre}.activo`, 'Enviar este correo', p.activo !== false)}
        <label>Asunto</label>
        <input name="${nombre}.asunto" value="${escapar(p.asunto || '')}" maxlength="300">
        <label>Contenido (HTML)</label>
        <textarea name="${nombre}.html" rows="8" class="campo-mono">${escapar(p.html || '')}</textarea>
      </fieldset>`;
  };
  const diasSeguimiento = datos.seguimiento || {};
  zona.innerHTML = `
    <form class="formulario ajustes-formulario">
      <div class="ayuda-seccion">
        <p><strong>Correos automáticos del pedido.</strong> Los de estado se envían AL MOMENTO de cambiar el estado
        en Pedidos, al email del cliente (o del socio, en pedidos de distribuidor): «Pendiente», «Pago confirmado»
        (transferencias, proformas y contrarrembolso; los pagos Redsys ya avisan con la confirmación de compra),
        «En camino» y «Entregado» — este último además programa los post-venta a los días indicados abajo
        (solo clientes web). «Cancelado» avisa de la cancelación. El envío real necesita la clave de Resend en
        vault (<code>resend_api_key</code>); sin ella los correos quedan en <em>Correo → Bandeja de salida</em> (.eml).
        Variables disponibles:
        <code>{{nombre}}</code> <code>{{pedido}}</code> <code>{{total}}</code> <code>{{articulos}}</code>
        <code>{{plazo}}</code> <code>{{seguimientoUrl}}</code> y <code>{{bloqueSeguimiento}}</code>
        (botón «Seguir mi envío» con el enlace, o texto alternativo si no hay enlace).</p>
      </div>
      ${plantilla('confirmacionCompra', 'Pago Redsys · Confirmación de compra (al autorizarse el pago)')}
      ${plantilla('agradecimiento', 'Pago Redsys · Agradecimiento (llega con la confirmación)')}
      ${plantilla('estadoPendiente', 'Estado «Pendiente» (al quedar el pedido pendiente)')}
      ${plantilla('estadoPagado', 'Estado «Pagado» · Pago confirmado (transferencias y contrarrembolso)')}
      ${plantilla('estadoPagadoProforma', 'Estado «Pagado» · Proforma de socio pagada (transferencia del distribuidor)')}
      ${plantilla('estadoEntregado', 'Estado «Entregado» (al confirmar la entrega)')}
      ${plantilla('estadoCancelado', 'Estado «Cancelado» (al cancelar el pedido)')}
      <div class="formulario-grid">
        <div>
          <label>Días tras la entrega → correo de consejos (3-5 recomendado)</label>
          <input name="seguimiento.diasCuidado" type="number" min="0" max="30" value="${escapar(diasSeguimiento.diasCuidado ?? 4)}">
        </div>
        <div>
          <label>Días tras la entrega → correo de opinión (10-14 recomendado)</label>
          <input name="seguimiento.diasOpinion" type="number" min="0" max="60" value="${escapar(diasSeguimiento.diasOpinion ?? 12)}">
        </div>
      </div>
      ${plantilla('seguimientoEnvio', 'Post-venta · En camino (al pasar el pedido a «En camino»)')}
      ${plantilla('seguimientoCuidado', 'Post-venta · Consejos de uso (días después de la entrega)')}
      ${plantilla('seguimientoOpinion', 'Post-venta · Petición de opinión (días después de la entrega)')}
      <div class="barra-herramientas sin-borde">
        <button type="button" class="boton boton-fantasma" data-vista-previa>Vista previa</button>
        <button type="button" class="boton boton-fantasma" data-vista-previa-seguimiento>Vista previa del seguimiento</button>
      </div>
      <div class="modal-acciones"><button type="submit" class="boton boton-primario">Guardar plantillas</button></div>
    </form>`;

  const formulario = zona.querySelector('form');
  zona.querySelector('[data-vista-previa]').addEventListener('click', () => {
    abrirVistaPrevia('Plantilla de correo', formulario.elements['confirmacionCompra.html'].value || '<p>(sin contenido)</p>');
  });
  zona.querySelector('[data-vista-previa-seguimiento]').addEventListener('click', () => {
    abrirVistaPrevia('Seguimiento post-venta', formulario.elements['seguimientoEnvio.html'].value || '<p>(sin contenido)</p>');
  });
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const construir = (nombre) => ({
      activo: formulario.elements[`${nombre}.activo`].checked,
      asunto: formulario.elements[`${nombre}.asunto`].value.trim(),
      html: formulario.elements[`${nombre}.html`].value,
    });
    try {
      await guardarSeccion('emails_automaticos', {
        confirmacionCompra: construir('confirmacionCompra'),
        agradecimiento: construir('agradecimiento'),
        estadoPendiente: construir('estadoPendiente'),
        estadoPagado: construir('estadoPagado'),
        estadoPagadoProforma: construir('estadoPagadoProforma'),
        estadoEntregado: construir('estadoEntregado'),
        estadoCancelado: construir('estadoCancelado'),
        seguimiento: {
          diasCuidado: Number.parseInt(formulario.elements['seguimiento.diasCuidado'].value, 10) || 4,
          diasOpinion: Number.parseInt(formulario.elements['seguimiento.diasOpinion'].value, 10) || 12,
        },
        seguimientoEnvio: construir('seguimientoEnvio'),
        seguimientoCuidado: construir('seguimientoCuidado'),
        seguimientoOpinion: construir('seguimientoOpinion'),
      });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

function pintarNotificaciones(zona, datos) {
  const formulario = formularioSimple(zona,
    campoTexto('email', 'Email para avisos internos', datos.email),
    `${campoInterruptor('nuevoPedido', 'Avisar de cada pedido pagado', datos.nuevoPedido !== false)}
     ${campoInterruptor('nuevoContacto', 'Avisar de cada mensaje de contacto', datos.nuevoContacto !== false)}
     ${campoInterruptor('nuevoMensaje', 'Avisar de mensajes nuevos en general', datos.nuevoMensaje !== false)}`);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    try {
      await guardarSeccion('notificaciones', {
        email: campos.email.value.trim(),
        nuevoPedido: campos.nuevoPedido.checked,
        nuevoContacto: campos.nuevoContacto.checked,
        nuevoMensaje: campos.nuevoMensaje.checked,
      });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

// ─── Distribución (programa de distribuidores) ─────────────────────────────

const PLANTILLAS_DISTRIBUCION = [
  ['verificacion', 'Verificación del correo (paso 1)', 'Variables: {{persona_contacto}} · {{enlace}} (dura 24 h) · {{empresa}}'],
  ['solicitudRecibida', 'Confirmación al interesado (solicitud completa)', 'Variables: {{persona_contacto}} · {{empresa}}'],
  ['avisoInterno', 'Aviso interno de nueva solicitud', 'Variables: {{empresa}} · {{persona_contacto}} · {{email}} · {{telefono}}'],
  ['aceptacion', 'Aceptación + activación de la zona VIP', 'Variables: {{persona_contacto}} · {{empresa}} · {{enlace}} (invitación de Supabase) · {{descuento}}'],
  ['rechazo', 'Rechazo de la solicitud (opcional)', 'Variables: {{persona_contacto}}'],
  ['proformaCreada', 'Proforma creada (transferencia)', 'Variables: {{persona_contacto}} · {{numero_pedido}} · {{articulos}} · {{descuento}} · {{total}} · {{transferencia}}'],
  ['proformaPagada', 'Transferencia recibida (pedido en preparación)', 'Variables: {{persona_contacto}} · {{numero_pedido}}'],
];

function pintarDistribucion(zona, datos) {
  const plantillasGuardadas = datos.plantillas || {};
  const textos = datos.textos || {};

  const campoPlantilla = ([clave, titulo, variables]) => {
    const p = plantillasGuardadas[clave] || {};
    return `
      <fieldset class="plantilla-email">
        <legend>${titulo}</legend>
        <p class="texto-suave" style="margin-bottom:.6rem;">${variables}</p>
        <label>Asunto</label>
        <input name="plantilla.${clave}.asunto" value="${escapar(p.asunto || '')}" maxlength="300">
        <label>Contenido (HTML, sin cabecera ni pie: el sobre de marca con el logo se añade solo)</label>
        <textarea name="plantilla.${clave}.html" rows="7" class="campo-mono">${escapar(p.html || '')}</textarea>
      </fieldset>`;
  };

  zona.innerHTML = `
    <form class="formulario ajustes-formulario">
      <div class="ayuda-seccion">
        <p><strong>Programa de distribuidores.</strong> Estos ajustes rigen la captación «Hazte distribuidor»
        (distribuidores.html), la zona VIP y las proformas por transferencia. Los correos se envían con
        <strong>cabecera de marca y logotipo</strong>; aquí defines el destino de los avisos, los datos de
        transferencia, el logotipo y los textos de cada correo.</p>
      </div>
      <label>Emails de destino de los avisos de distribución (uno por línea; si lo dejas vacío se usan los de Contacto)</label>
      <textarea name="emailsDestino" rows="3" placeholder="pedidos@omshaddai.com">${escapar((datos.emailsDestino || []).join('\n'))}</textarea>
      <div class="formulario-grid">
        <div>
          <label>IBAN / cuenta para las proformas</label>
          <input name="iban" value="${escapar(datos.iban || '')}" placeholder="ES00 0000 0000 0000 0000 0000">
        </div>
        <div>
          <label>Logotipo para las cabeceras de correo (URL)</label>
          <input name="logotipo" value="${escapar(datos.logotipo || 'https://omshaddai.com/img/shin-logo.png')}">
        </div>
      </div>
      <label>Información que acompaña a los datos de transferencia</label>
      <textarea name="transferenciaInfo" rows="2" placeholder="Indica el número de pedido en el concepto…">${escapar(datos.transferenciaInfo || '')}</textarea>
      <label>Texto legal del formulario (HTML público)</label>
      <textarea name="textos.legal" rows="5" class="campo-mono">${escapar(textos.legal || '')}</textarea>
      <label>Texto de protección de datos (HTML público)</label>
      <textarea name="textos.privacidad" rows="5" class="campo-mono">${escapar(textos.privacidad || '')}</textarea>
      <div class="formulario-grid">
        <div>
          <label>Versión de los textos legales (se registra con cada solicitud)</label>
          <input name="textosVersion" type="number" min="1" value="${escapar(Number(datos.textosVersion) || 1)}">
        </div>
      </div>
      ${PLANTILLAS_DISTRIBUCION.map(campoPlantilla).join('')}
      <div class="barra-herramientas sin-borde">
        <button type="button" class="boton boton-fantasma" data-vista-previa>Vista previa de una plantilla</button>
      </div>
      <div class="modal-acciones"><button type="submit" class="boton boton-primario">Guardar distribución</button></div>
    </form>`;

  const formulario = zona.querySelector('form');
  zona.querySelector('[data-vista-previa]').addEventListener('click', () => {
    abrirVistaPrevia('Plantilla de distribución', formulario.elements['plantilla.aceptacion.html'].value || '<p>(sin contenido)</p>');
  });
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const plantillas = {};
    PLANTILLAS_DISTRIBUCION.forEach(([clave]) => {
      plantillas[clave] = {
        asunto: campos[`plantilla.${clave}.asunto`].value.trim(),
        html: campos[`plantilla.${clave}.html`].value,
      };
    });
    try {
      await guardarSeccion('distribucion', {
        emailsDestino: campos.emailsDestino.value.split(/[\n,;]+/).map((e) => e.trim()).filter(Boolean),
        iban: campos.iban.value.trim(),
        logotipo: campos.logotipo.value.trim(),
        transferenciaInfo: campos.transferenciaInfo.value.trim(),
        textos: {
          legal: campos['textos.legal'].value,
          privacidad: campos['textos.privacidad'].value,
        },
        textosVersion: Number.parseInt(campos.textosVersion.value, 10) || 1,
        plantillas,
      });
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

// Pestaña Sistema (oculta: solo llega aquí la administración, porque toda la
// sección Ajustes es de rol admin). Muestra y permite editar TODO lo que hoy
// está hardcodeado en el repo y en los secretos de despliegue. Se guarda en la
// columna jsonb «sistema» de oms_ajustes (nunca sale por la vista pública).
function pintarSistema(zona, datos) {
  // Un campo vacío o sin guardar muestra siempre el valor real del código.
  const valor = (campo) => datos[campo] || VALORES_CODIGO[campo] || '';
  const bloque = (titulo, nota, campos) => `
    <fieldset class="plantilla-email">
      <legend>${titulo}</legend>
      <div class="formulario-grid">${campos}</div>
      <p class="nota-secreto">${nota}</p>
    </fieldset>`;

  zona.innerHTML = `
    <form class="formulario ajustes-formulario">
      <div class="ayuda-seccion">
        <p><strong>Sección oculta de administración.</strong> Inventario completo de la configuración
        que está hardcodeada en el código (Supabase, GitHub, Worker, Redsys, emails por defecto).
        Al guardar queda una copia editable en la tabla <code>oms_ajustes</code>, visible solo para
        administradores desde esta pestaña. Los ficheros indicados en cada bloque son la fuente real
        que usa la web: si cambias un valor aquí, sincroniza también su fichero (o pídemelo en el chat
        y lo actualizo).</p>
      </div>

      ${bloque('Supabase — web pública y panel /admin (GitHub Pages)', `
        Conexión de arranque de este panel y de la web: vive en <code>shaddai-web/js/config-supabase.js</code>
        (mostrada arriba tal y como está cargada ahora mismo). No puede venir de la base de datos:
        el panel la necesita para conectarse, así que el fichero es la fuente real.`,
        campoTexto('supabaseUrl', 'URL del proyecto', valor('supabaseUrl')) +
        campoTexto('supabaseAnonKey', 'Clave anon public (JWT)', valor('supabaseAnonKey')) +
        campoTexto('supabaseRef', 'Referencia del proyecto (ref)', valor('supabaseRef')))}

      ${bloque('API — Worker de Cloudflare', `
        El Worker (<code>worker/</code>, nombre «shaddai-panel») sirve la API y el panel clásico. La URL vive en
        <code>shaddai-web/js/config-api.js</code> (SHADDAI_API_BASE) y los secretos solo se cambian con la CLI:
        <code>npx wrangler secret put SECRETO_SESION</code> y <code>npx wrangler secret put RESEND_API_KEY</code>.`,
        campoTexto('apiWorkerUrl', 'URL del Worker (API)', valor('apiWorkerUrl')) +
        campoTexto('dominioWeb', 'Dominio de la web', valor('dominioWeb')) +
        campoTexto('d1Database', 'Base de datos D1', valor('d1Database')) +
        campoTexto('secretosWorker', 'Secretos del Worker', valor('secretosWorker')))}

      ${bloque('Redsys — valores de reserva en la web (js/pago.js)', `
        La web solo usa estos valores de <code>shaddai-web/js/pago.js</code> si la vista pública de ajustes
        no responde. Lo vigente del TPV se gestiona en la pestaña «Pago (Redsys)». La clave de pruebas
        <code>sq7HjrUOBf2m7spUjazlA</code> es pública en la documentación de Redsys.`,
        campoTexto('redsysComercio', 'FUC (código de comercio) de reserva', valor('redsysComercio')) +
        campoTexto('redsysTerminal', 'Terminal de reserva', valor('redsysTerminal')) +
        campoTexto('redsysMoneda', 'Moneda de reserva', valor('redsysMoneda')) +
        campoTexto('redsysEntorno', 'Entorno de reserva (test/produccion)', valor('redsysEntorno')) +
        campoTexto('redsysClave', 'Clave de reserva del fichero pago.js', valor('redsysClave')) +
        campoTexto('redsysUrlTest', 'URL del SIS · test', valor('redsysUrlTest')) +
        campoTexto('redsysUrlProduccion', 'URL del SIS · producción', valor('redsysUrlProduccion')) +
        campoTexto('redsysFucPruebas', 'FUC genérico de pruebas (ajustes por defecto)', valor('redsysFucPruebas')) +
        campoTexto('redsysClavePruebas', 'Clave de pruebas pública de Redsys', valor('redsysClavePruebas')))}

      ${bloque('GitHub — repositorio y despliegue', `
        La web y este panel /admin se publican en GitHub Pages al actualizar la rama indicada.
        El workflow <code>.github/workflows/news-seo.yml</code> regenera los stubs OG/sitemap del diario.`,
        campoTexto('githubRepo', 'Repositorio', valor('githubRepo')) +
        campoTexto('githubRama', 'Rama de publicación', valor('githubRama')) +
        campoTexto('despliegue', 'Dónde vive cada pieza', valor('despliegue')))}

      ${bloque('Emails por defecto del código', `
        Valores con los que el código se inicializa cuando los ajustes están vacíos
        (contacto y avisos internos por defecto).`,
        campoTexto('emailGeneral', 'Email general (hola@)', valor('emailGeneral')) +
        campoTexto('emailPedidos', 'Email de pedidos', valor('emailPedidos')))}

      <div class="modal-acciones"><button type="submit" class="boton boton-primario">Guardar sistema</button></div>
    </form>`;

  const formulario = zona.querySelector('form');
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const campos = formulario.elements;
    const envio = {};
    Object.keys(VALORES_CODIGO).forEach((campo) => {
      envio[campo] = campos[campo].value.trim();
    });
    try {
      await guardarSeccion('sistema', envio);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}
