// Manual del panel (adaptado a Supabase): documentación en español con
// estilos de impresión.
import { escapar } from '../api.js';

const SECCIONES_MANUAL = [
  {
    id: 'primeros-pasos', titulo: '1 · Primeros pasos',
    contenido: `
      <h3>¿Dónde viven las cosas?</h3>
      <p>Este panel es una página estática dentro de la propia web (omshaddai.com/admin/) que habla
      directamente con <strong>Supabase</strong>: la base de datos, las cuentas de usuario (Authentication),
      el almacenamiento de imágenes (bucket <code>recursos</code>) y, en fase 2, las funciones de pago y
      de correo. No hay servidores propios que mantener.</p>
      <h3>Entrar por primera vez</h3>
      <p>La cuenta se crea desde el dashboard de Supabase: <strong>Authentication → Users → Add user</strong>
      (marca «Auto Confirm User»). El primer usuario del proyecto queda automáticamente como
      <strong>administración</strong>; los siguientes entran como <strong>lector</strong> y pueden promocionarse
      desde la sección Usuarios de este panel.</p>
      <h3>Roles</h3>
      <ul>
        <li><strong>admin</strong>: todo — ajustes, usuarios, pedidos y todo lo del editor.</li>
        <li><strong>editor</strong>: productos, categorías, ofertas, testimonios, blog, campañas, suscriptores y bandeja de entrada.</li>
        <li><strong>lector</strong>: solo lectura (productos, pedidos, artículos) y gestionar la bandeja de entrada.</li>
      </ul>
      <p>El menú lateral oculta automáticamente las secciones que tu rol no puede usar, y la propia base de
      datos (RLS) lo verifica: un lector no puede escribir aunque manipule la página.</p>`,
  },
  {
    id: 'panel', titulo: '2 · Panel (resumen)',
    contenido: `
      <p>La pantalla inicial resume la actividad real de la tienda: pedidos pendientes, mensajes sin leer,
      suscriptores del boletín, productos activos, el último pedido recibido y las últimas campañas de email.
      Usa los accesos directos para saltar a cada sección.</p>`,
  },
  {
    id: 'productos', titulo: '3 · Productos e imágenes',
    contenido: `
      <p>Cada producto tiene nombre, slug (su dirección en la web, se rellena solo desde el nombre), código de
      referencia, descripción corta, historia, precio, precio de oferta opcional, stock, categoría, imágenes,
      «destacado» y el interruptor «activo».</p>
      <ul>
        <li><strong>Buscar</strong>: el cuadro de búsqueda filtra por nombre, código o slug mientras escribes.</li>
        <li><strong>Activar/desactivar</strong>: el interruptor de la columna «Activo». Un producto desactivado
        desaparece de la tienda pública al momento, sin borrar nada.</li>
        <li><strong>Imágenes</strong>: elige los archivos (JPEG, PNG o WebP, máximo 5 MB). Se suben al bucket
        <strong>recursos</strong> de Supabase (Storage) y se guardan como URL pública completa, así que la web
        las muestra sin tocar nada más. La primera imagen es la principal.</li>
        <li><strong>Eliminar</strong> pide confirmación y no se puede deshacer.</li>
        <li><strong>Zonas de envío</strong>: al editar o crear un producto se marcan las zonas a las que se
        puede enviar (España, Unión Europea, Latinoamérica, Resto del mundo); todas marcadas = sin restricción.
        En el checkout la web avisa y bloquea los productos no disponibles para el destino elegido, y en la
        tienda cada ficha muestra a qué zonas se envía. Los costes y los países de cada zona están en
        Ajustes → Envío.</li>
      </ul>`,
  },
  {
    id: 'categorias-ofertas', titulo: '4 · Categorías y ofertas',
    contenido: `
      <h3>Categorías</h3>
      <p>Organizan el catálogo (por ejemplo «Esencias»). El número de <strong>orden</strong> decide qué categoría
      aparece primero; las flechas ↑ y ↓ de la tabla intercambian el orden de dos categorías de un clic.</p>
      <h3>Ofertas</h3>
      <p>Una oferta se aplica a un producto concreto con dos formatos: <strong>precio fijo</strong> (el precio
      final, por ejemplo 75 €) o <strong>porcentaje</strong> (por ejemplo −10 %). Puedes limitarla con fecha de
      inicio y/o fin. La tabla muestra siempre el <strong>precio efectivo resultante</strong>: la web cobra
      siempre el más bajo entre el precio de oferta del producto y sus ofertas activas, y ese mismo cálculo es
      el que firma el pago (la vista <code>productos_publicos</code> lo calcula idéntico en la base de datos).</p>`,
  },
  {
    id: 'testimonios', titulo: '5 · Testimonios',
    contenido: `
      <p>Recoge las palabras de clientas y clientes: nombre, ciudad, producto, texto y las <strong>estrellas</strong>
      con el selector visual de 1 a 5. Un testimonio solo se publica en la web cuando está <strong>aprobado</strong>
      (interruptor en la tabla): la web pública solo lee los aprobados, así que desactivar el interruptor los
      retira al instante, sin borrarlos.</p>`,
  },
  {
    id: 'blog', titulo: '6 · Blog: escribir y publicar',
    contenido: `
      <p>Pulsa «+ Nuevo artículo». El editor incluye título con slug automático, extracto, contenido en HTML con
      <strong>vista previa</strong>, imagen de portada (se sube al bucket recursos) y estado.</p>
      <h3>¿Qué hace «Publicar»?</h3>
      <p>Los artículos viven en la tabla <code>articulos</code>. Al marcarlos <strong>publicado</strong> aparecen
      al momento en <code>omshaddai.com/blog/</code> (índice) y su página es
      <code>omshaddai.com/blog/articulo.html?slug=…</code>, con el diseño de la marca. Los <strong>programados</strong>
      se publican solos cuando llega su hora (la web solo ve publicados y programados ya vencidos — lo garantiza
      la RLS). «Despublicar» devuelve el artículo a borrador y desaparece del blog público.</p>`,
  },
  {
    id: 'email', titulo: '7 · Email marketing',
    contenido: `
      <h3>Suscriptores</h3>
      <p>La lista de personas apuntadas al Boletín del Umbral (la web pública las añade con su formulario).
      Puedes <strong>exportar un CSV</strong> y eliminar suscriptores.</p>
      <h3>Campañas</h3>
      <p>Crea una campaña con asunto, contenido HTML (con vista previa) y destinatarios: «todos» o un
      <strong>segmento</strong> por etiqueta. Al pulsar <strong>«Enviar»</strong>:</p>
      <ul>
        <li>Si la función <code>enviar-campana</code> está desplegada (fase 2) y hay <code>RESEND_API_KEY</code>,
        se envía de verdad por lotes y verás estadísticas (enviados/fallidos).</li>
        <li>Si no, la campaña queda <strong>pendiente</strong> y los correos se guardan en la
        <strong>Bandeja de salida</strong>, descargables como archivos .eml (se abren con cualquier gestor de
        correo y pueden reenviarse a mano).</li>
      </ul>
      <h3>Seguimiento post-venta</h3>
      <p>Pestaña con los <strong>correos automáticos de post-venta</strong> de cada pedido: el aviso de
      «En camino» y los de consejos y opinión. Muestra para qué pedido y fecha está programado cada uno;
      puedes <strong>cancelar</strong> uno concreto o forzar el envío con <strong>«Procesar pendientes
      ahora»</strong> (útil si el cron de Supabase no está activo: sin envío real los correos van a la
      Bandeja de salida como .eml). Se programan solos al cambiar el estado de un pedido; los textos y los
      días se editan en <em>Ajustes → Emails automáticos</em>.</p>`,
  },
  {
    id: 'bandeja', titulo: '8 · Bandeja de entrada',
    contenido: `
      <p>Aquí llegan los mensajes del formulario de contacto de la web. Los <strong>no leídos se ven en
      negrita</strong> y el número aparece junto a «Bandeja de entrada» en el menú. Desde el detalle puedes:</p>
      <ul>
        <li>Marcar leído / no leído, y archivar (pestaña «Archivados»).</li>
        <li><strong>Responder</strong>: abre tu programa de correo con el destinatario, el asunto y el mensaje original ya rellenados.</li>
        <li>Guardar una nota interna con el contexto del trato.</li>
        <li>Eliminar (solo administración, con confirmación).</li>
      </ul>
      <p>El formulario lleva un <strong>honeypot</strong> (campo «web» invisible): los robots que lo rellenan son
      rechazados por la base de datos sin guardar nada.</p>`,
  },
  {
    id: 'pedidos', titulo: '9 · Pedidos y el flujo de compra',
    contenido: `
      <p>Cuando alguien paga en la web, el pedido se crea con estado <strong>pendiente</strong> (lo crea la función
      de firma con el importe calculado en servidor). La notificación de Redsys lo marca <strong>pagado</strong>
      automáticamente — o cancelado si el pago no se autoriza — mediante la función
      <code>redsys-notificacion</code> (fase 2).</p>
      <p>La tabla muestra número, fecha, cliente, número de artículos, total y estado. La administración cambia
      el estado con el desplegable: pendiente → pagado → enviado → entregado (o cancelado). El botón «Ver» abre
      el detalle con las líneas del pedido, precios, envío, la respuesta de Redsys y los <strong>correos del
      pedido</strong> (confirmación, agradecimiento y aviso interno) con botón de descarga .eml.</p>
      <h3>Emails automáticos</h3>
      <p>Al confirmarse un pago, la función envía al cliente la <strong>confirmación de compra</strong> y el
      <strong>agradecimiento</strong> con las plantillas de <em>Ajustes → Emails automáticos</em> (variables
      <code>{{nombre}}</code>, <code>{{pedido}}</code>, <code>{{total}}</code>, <code>{{articulos}}</code>).
      Si no hay envío real, todo queda en la Bandeja de salida (.eml). El equipo recibe un aviso interno si
      <em>Ajustes → Notificaciones</em> lo tiene activado.</p>
      <h3>Seguimiento post-venta automático</h3>
      <p>El cliente recibe hasta 4 correos en todo el viaje de su pedido, sin que tengas que hacer nada más
      que mantener el estado al día:</p>
      <ol>
        <li><strong>Confirmación</strong> — sale sola al confirmarse el pago.</li>
        <li><strong>«En camino»</strong> — al marcar el pedido <em>En camino</em> el panel pide el
        <strong>enlace de seguimiento</strong> del transporte y el plazo estimado; el correo sale enseguida con
        un botón «Seguir mi envío».</li>
        <li><strong>Consejos de uso</strong> — al marcar <em>Entregado</em> se programa a los días indicados en
        Ajustes (por defecto 4).</li>
        <li><strong>Petición de opinión</strong> — se programa a los días indicados en Ajustes (por defecto 12).</li>
      </ol>
      <p>Los correos se procesan cada hora (cron de Supabase) o con el botón «Procesar pendientes ahora» de
      <em>Email marketing → Seguimiento post-venta</em>, donde también pueden cancelarse. El detalle de cada
      pedido muestra los correos programados. Si el pedido se cancela, sus correos pendientes se cancelan
      solos.</p>`,
  },
  {
    id: 'distribuidores', titulo: '10 · Distribuidores y zona VIP',
    contenido: `
      <p>El programa <strong>«Hazte distribuidor»</strong> capta interesados en la web
      (<code>distribuidores.html</code>), los verifica por email y concentra aquí la revisión y la aceptación.
      Todo vive en la sección <em>Distribuidores</em>.</p>
      <ul>
        <li><strong>Solicitudes</strong>: estados reales — «Email sin verificar», «Verificado · formulario pendiente»,
        «Pendiente de aceptación», «Aceptado», «Rechazado», «Descartado». El botón <em>Ver</em> muestra el
        cuestionario completo, la traza legal (aceptaciones, versión de textos, IP) y las notas internas.</li>
        <li><strong>Aceptar</strong>: fija el % de descuento y los territorios; el sistema crea la cuenta de la
        zona VIP y envía el correo de marca con el enlace para definir la contraseña (vigente una sola vez).</li>
        <li><strong>Banco de emails</strong>: interesados que nunca verificaron su correo, con
        <em>reenviar enlace</em> (↻) y <em>eliminar</em> (🗑).</li>
        <li><strong>Aceptados</strong>: edita descuento y territorios (✎), autoriza las <strong>carpetas de
        material</strong> que ve cada uno (▤), <strong>deshabilita el acceso puntualmente</strong> (⏸ — no podrán
        entrar ni pedir) y reenvía el correo de activación (✉).</li>
        <li><strong>Recursos</strong>: sube logos, pósters, fichas PDF, hojas de intención y ventas reales
        (PDF/PNG/JPG/WebP/ZIP, máx. 20 MB) a carpetas (zonas) en minúsculas. El bucket es PRIVADO: solo lo
        descargan los distribuidores con esa carpeta autorizada.</li>
        <li><strong>Proformas</strong>: los pedidos por transferencia de la zona VIP llegan a <em>Pedidos</em>
        con método «Transferencia». Cuando llegue el dinero, marca el estado «Pagado» (el stock se descuenta
        solo) y pulsa el aviso de correo para que el distribuidor sepa que está en preparación.</li>
        <li><strong>Ajustes → Distribución</strong>: emails de destino de los avisos, IBAN y texto de
        transferencia, logotipo de los correos, textos legales del formulario (con versión) y las plantillas
        de todos los correos del programa. Los correos SIEMPRE llevan la cabecera con el logo de la marca.</li>
      </ul>
      <p><strong>Zona VIP</strong> (<code>zona-distribuidor.html</code>): tienda privada con el precio de
      distribuidor ya descontado, pago con Redsys o proforma por transferencia, material comercial y sus
      pedidos. El importe se recalcula siempre en el servidor: si cambias el % de descuento, el siguiente
      pedido ya sale con el nuevo.</p>`,
  },
  {
    id: 'redsys', titulo: '11 · Pago (Redsys): test y producción',
    contenido: `
      <p>En <em>Ajustes → Pago (Redsys)</em> se guardan el <strong>FUC</strong>, el <strong>terminal</strong>, la
      moneda (978 = euros), el <strong>entorno</strong> y la <strong>clave secreta</strong> de firma.</p>
      <ul>
        <li><strong>Modo test</strong>: FUC de pruebas 999008889, terminal 1 y clave de test de Redsys
        (<code>sq7HjrUOBf2m7spUjazlA</code>, pública en su documentación). La web envía a <code>sis-t.redsys.es</code>.</li>
        <li><strong>Cadena de firma de la web</strong>: 1º Edge Function <code>pagos-firma</code> (fase 2) →
        2º Worker antiguo si sigue desplegado → 3º firma en cliente con la clave de test (solo posible mientras
        el entorno sea test; la base de datos nunca expone la clave en producción).</li>
        <li><strong>Pasar a producción</strong>: FUC y clave definitivos, entorno «Producción», guardar, y
        desplegar las funciones de fase 2 con la URL de notificación en <code>redsys.urlNotificacion</code>.</li>
        <li><strong>La clave nunca se muestra</strong>: se guarda y a partir de entonces solo indica «hay una
        clave guardada». Deja el campo vacío para conservarla.</li>
      </ul>`,
  },
  {
    id: 'ajustes', titulo: '12 · Resto de ajustes',
    contenido: `
      <ul>
        <li><strong>Contacto</strong>: los emails de destino (uno por línea) reciben los avisos internos; también
        teléfono, dirección y horario que muestra la web.</li>
        <li><strong>Redes sociales</strong>: URLs completas de Instagram, TikTok, Pinterest, Facebook, YouTube y
        WhatsApp (se pintan en el pie de la web).</li>
        <li><strong>Envío</strong>: gestión por zonas — España, Unión Europea, Latinoamérica y Resto del mundo.
        Cada zona tiene su coste, su umbral de gratuidad («gratis desde», 0 = nunca) y su lista de países
        (editable, uno por línea). La zona se decide con el país del formulario de pago en el checkout.
        <strong>Qué productos se pueden enviar a cada zona se marca en cada producto</strong>
        (Productos → Editar → Zonas de envío disponibles). Valores acordados: España 5,90 € · Unión Europea
        7,90 € · Latinoamérica 9,90 € · Resto del mundo 9,90 €. La web, el Worker y la Edge Function usan
        estos valores.</li>
        <li><strong>Notificaciones</strong>: email interno y qué avisos se generan (pedido pagado, nuevo contacto…).</li>
        <li><strong>SMTP</strong>: se guarda el remitente (De:) y, de momento, los datos de referencia. El envío
        real de la fase 2 usa Resend (<code>RESEND_API_KEY</code>).</li>
      </ul>`,
  },
  {
    id: 'usuarios', titulo: '13 · Usuarios',
    contenido: `
      <p>Solo la administración ve esta sección. Puedes <strong>dar de alta cuentas nuevas</strong> desde el propio
      panel («+ Nuevo usuario»: genera una contraseña segura que se muestra una sola vez) o desde el dashboard de
      Supabase (Authentication → Users → Add user, auto-confirmando; el trigger les crea el perfil como
      <strong>lector</strong>).</p>
      <p>Desde la tabla puedes cambiar nombre y rol («Editar»), desactivar el acceso con el interruptor (sin borrar
      la cuenta), generar una <strong>contraseña nueva</strong> («Contraseña»: la actual deja de funcionar) y
      <strong>eliminar</strong> definitivamente una cuenta (nunca la tuya, y siempre queda al menos una
      administración activa). La columna «Último acceso» muestra la última vez que cada persona entró al panel.</p>
      <p><strong>Contraseñas:</strong> se autogestionan en Supabase — «Send password recovery» en
      Authentication → Users envía el correo para fijar una nueva. Desde la esquina inferior del panel
      cualquier persona puede cambiar su propia contraseña.</p>`,
  },
  {
    id: 'datos', titulo: '14 · Dónde viven los datos y copias de seguridad',
    contenido: `
      <p>Todo vive en tu proyecto de Supabase (tablas del esquema <code>public</code> + bucket <code>recursos</code>
      + Authentication).</p>
      <h3>Copia de seguridad</h3>
      <ol>
        <li><strong>Tablas</strong>: Table Editor → abre la tabla → menú «⋮» → <em>Export CSV</em> (o desde el SQL
        Editor: <code>select * from productos;</code> → Download CSV). Repite con productos, pedidos, mensajes,
        ajustes…</li>
        <li><strong>Todo el SQL</strong>: Project Settings → Database → Backups (plan Pro) o <code>pg_dump</code>
        con la Connection string de Settings → Database.</li>
        <li><strong>Imágenes</strong>: Storage → recursos (se pueden descargar carpetas enteras desde el dashboard).</li>
      </ol>
      <p>La instalación completa de un proyecto nuevo está documentada paso a paso en
      <code>supabase/LEEME-INSTALACION.md</code> (esquema idempotente: ejecutar una vez en el SQL Editor).</p>`,
  },
  {
    id: 'facturas', titulo: '15 · Facturas',
    contenido: `
      <p>El panel emite <strong>facturas A4 oficiales</strong> (imprimibles y guardables como PDF) sobre cualquier
      pedido. Todo vive en la sección <em>Facturas</em> y en el botón <em>«Generar factura»</em> del detalle de
      cada pedido (solo administración).</p>
      <h3>Antes de emitir: Ajustes → Facturación</h3>
      <p>Rellena <strong>tus datos de facturación</strong> una sola vez: nombre fiscal / razón social, NIF,
      dirección fiscal y contacto; los <strong>impuestos por defecto</strong> (IVA % y, si te hace falta,
      retención de IRPF %); el <strong>logotipo</strong> del encabezado (por defecto, el de la web);
      un prefijo opcional para sugerir números («2026/», «FAC-»…) y el texto legal del pie.</p>
      <h3>Emitir una factura</h3>
      <ol>
        <li>Desde <em>Pedidos → Ver → Generar factura</em>, o desde <em>Facturas → + Nueva factura</em>
        (elige el pedido de la lista: los ya facturados y los cancelados no aparecen).</li>
        <li><strong>Teclea el número de factura</strong> de tu serie oficial (p. ej. <code>2026/001</code>).
        No puede repetirse: la base de datos lo impide. Si el anterior sigue tu serie, el panel sugiere el
        siguiente, pero tú mandas.</li>
        <li>Revisa fecha, IVA e IRPF (vienen de Ajustes y se pueden ajustar en cada factura) y marca si los
        precios ya incluyen IVA (venta a particular: el total no cambia y la base se despeja) o no (el IVA se
        suma al total). Si facturas a un <strong>revendedor final en régimen de equivalencia</strong>, pon su
        <strong>recargo de equivalencia</strong> (5,2 % con IVA 21 %): se calcula sobre la base y se añade al
        total, en línea propia de la factura.</li>
        <li>«Emitir e imprimir»: se guarda la factura y se abre lista para imprimir o guardar como PDF.</li>
      </ol>
      <h3>Factura manual (sin pedido)</h3>
      <p>Para ventas que no pasaron por la web (en persona, en el taller…): <em>Facturas → + Nueva factura →
      Factura manual (sin pedido)</em>. Escribes el cliente y las líneas a mano (concepto, cantidad y precio,
      con botón «+ Añadir línea»), el envío y el método de pago; los totales se calculan solos con la misma
      lógica de impuestos que los pedidos (IVA incluido o añadido, IRPF, recargo de equivalencia). Se guarda
      con número propio en el mismo historial y es reimprimible y anulable como cualquier otra.</p>
      <h3>Enviar la factura por email</h3>
      <p>En <em>Facturas</em>, cada factura emitida tiene el botón <strong>«Enviar por email»</strong>: eliges
      destinatario (por defecto, el email del cliente), asunto y un mensaje personal opcional; la factura viaja
      incrustada en el cuerpo del correo, idéntica a la guardada. El envío sale por el SMTP configurado en
      <em>Ajustes → SMTP</em> (el remitente registrado, p. ej. <code>info@omshaddai.com</code>): si el SMTP está
      activo se envía al momento y queda «enviado» en la <em>Bandeja de entrada</em>; si no, queda pendiente y
      puedes reenviarlo con «Reintentar (SMTP)».</p>
      <h3>Gestión</h3>
      <p>Cada factura guarda una <strong>copia fija</strong> de sus datos (cliente, emisor, líneas, impuestos):
      reimprimir años después da siempre el mismo documento aunque cambien los ajustes. Desde la sección
      <em>Facturas</em> puedes reimprimir cualquier factura, <strong>editar</strong> las emitidas
      (botón «Editar»: corrige cliente, líneas, fecha, número, impuestos, notas… y los totales se recalculan
      solos; cuidado si la factura ya se ha entregado al cliente o a Hacienda) y <strong>anular</strong> las
      que se retiren: la anulación no borra nada, deja el número con la marca «FACTURA ANULADA» visible, como
      exige la práctica contable. Un pedido solo puede tener una factura viva a la vez.</p>
      <p><strong>Instalación</strong>: requiere las migraciones
      <code>supabase/actualizaciones/2026-12-23-facturas.sql</code> y
      <code>supabase/actualizaciones/2026-12-28-correo-encolar.sql</code> (la segunda permite encolar correos
      desde el panel: sin ella, «Enviar por email» avisa de que falta) — SQL Editor → Run.</p>`,
  },
];

export default async function (contenedor) {
  contenedor.innerHTML = `
    <div class="barra-herramientas">
      <p class="texto-suave">Manual de uso del panel. También puedes imprimirlo o guardarlo en PDF.</p>
      <button id="boton-imprimir" class="boton boton-primario" type="button">Imprimir / Guardar PDF</button>
    </div>
    <article class="manual">
      <header class="manual-cabecera">
        <h2>Manual del panel · SHADDAI · Esencia de Umbral</h2>
        <p>Guía completa, sección a sección, escrita en español claro. Panel estático + Supabase.</p>
      </header>
      ${SECCIONES_MANUAL.map((s) => `
        <section class="manual-seccion" id="${escapar(s.id)}">
          <h3>${escapar(s.titulo)}</h3>
          ${s.contenido}
        </section>`).join('')}
      <footer class="manual-pie">SHADDAI · Esencia de Umbral — panel de gestión interno. Instalación y despliegue: <code>supabase/LEEME-INSTALACION.md</code>.</footer>
    </article>`;

  contenedor.querySelector('#boton-imprimir').addEventListener('click', () => window.print());
}
