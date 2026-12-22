// Edge Function «oms-correo-smtp» — envía correos de la Bandeja de salida
// (oms_outbox) usando el SMTP configurado en Ajustes → SMTP del panel
// (p. ej. smtp.gmail.com:587 con contraseña de aplicación de Gmail).
//
// Es el puente que hace REAL el envío sin Resend:
//   · Un trigger en oms_outbox (migración 2026-12-22-correo-smtp-webhook.sql)
//     llama a esta función cada vez que se inserta un correo «pendiente».
//   · El botón «Reintentar (SMTP)» de la bandeja también la llama.
// La función solo acepta peticiones con el token compartido guardado en el
// secreto CORREO_SMTP_TOKEN (el mismo que lee el trigger desde vault), para
// que nadie externo pueda reenviar correos de la bandeja.
//
// Requisitos: «SMTP activo» en Ajustes → SMTP (Gmail exige una CONTRASEÑA DE
// APLICACIÓN, no la normal) y el secreto CORREO_SMTP_TOKEN del proyecto.
// Despliegue: npx supabase functions deploy oms-correo-smtp
//   (o Dashboard → Edge Functions → Deploy from editor, pegando este fichero)

import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

const respuesta = (cuerpo: Record<string, unknown>, estado = 200): Response =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: CORS });

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (request.method !== 'POST') return respuesta({ error: 'Método no permitido.' }, 405);

  const urlSupabase = Deno.env.get('SUPABASE_URL');
  const claveServicio = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const token = Deno.env.get('CORREO_SMTP_TOKEN');
  if (!urlSupabase || !claveServicio) {
    return respuesta({ error: 'La función no está configurada (faltan secretos del proyecto).' }, 500);
  }

  // Solo el trigger/bandeja (que conocen el token compartido) puede llamarla
  const autorizacion = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token || autorizacion !== token) {
    return respuesta({ error: 'Token de envío no válido.' }, 401);
  }

  let cuerpo: { id?: unknown };
  try {
    cuerpo = await request.json();
  } catch {
    return respuesta({ error: 'El cuerpo de la petición no es JSON válido.' }, 400);
  }
  const id = String(cuerpo.id || '');
  if (!id) return respuesta({ error: 'Falta el id del correo de la bandeja.' }, 400);

  const db = createClient(urlSupabase, claveServicio, { auth: { persistSession: false } });

  const { data: fila, error: errorFila } = await db
    .from('oms_outbox')
    .select('id, para, asunto, html, estado')
    .eq('id', id)
    .maybeSingle();
  if (errorFila) return respuesta({ error: `No se pudo leer el correo: ${errorFila.message}` }, 500);
  if (!fila) return respuesta({ error: 'Correo no encontrado en la bandeja.' }, 404);
  if (fila.estado !== 'pendiente') {
    return respuesta({ ok: true, mensaje: 'El correo ya estaba enviado: nada que hacer.' });
  }

  // SMTP del panel (Ajustes → SMTP); Gmail exige contraseña de aplicación
  const { data: ajustes } = await db
    .from('oms_ajustes')
    .select('smtp, contacto')
    .eq('id', 'general')
    .maybeSingle();
  const smtp = ((ajustes?.smtp || {}) as Record<string, unknown>);
  const contacto = ((ajustes?.contacto || {}) as Record<string, unknown>);
  const activo = smtp.activo === true;
  const host = String(smtp.host || '').trim();
  const puerto = Number(smtp.puerto) || 587;
  const usuario = String(smtp.usuario || '').trim();
  // El panel guarda la clave como «contrasena» (el backend antiguo usaba
  // «contraseña»): aceptamos ambas grafías
  const contrasena = String(smtp.contrasena ?? smtp.contraseña ?? '').trim();
  const desde = String(smtp.desde || '').trim();
  if (!activo || !host || !usuario || !contrasena || !desde) {
    return respuesta({
      error: 'SMTP no está activo o incompleto en Ajustes → SMTP (actívalo y revisa host, usuario, contraseña y remitente). El correo queda pendiente.',
    }, 400);
  }

  // nodemailer se importa de forma dinámica: si el paquete no estuviera
  // disponible, el error queda claro en la respuesta y el correo sigue pendiente
  let transporter: { sendMail: (opciones: Record<string, unknown>) => Promise<{ messageId?: string }> };
  try {
    const nodemailer = (await import('npm:nodemailer@6.9.16')) as { default: { createTransport: (o: Record<string, unknown>) => typeof transporter } };
    transporter = nodemailer.default.createTransport({
      host,
      port: puerto,
      secure: puerto === 465,
      auth: { user: usuario, pass: contrasena },
    });
  } catch (error) {
    return respuesta({ error: `No se pudo preparar el envío SMTP: ${error instanceof Error ? error.message : String(error)}` }, 500);
  }

  const responderA = Array.isArray(contacto.emailsDestino) && contacto.emailsDestino.length
    ? String(contacto.emailsDestino[0])
    : undefined;

  try {
    await transporter.sendMail({
      from: desde,
      to: fila.para,
      subject: fila.asunto || '(sin asunto)',
      html: fila.html || '',
      ...(responderA ? { replyTo: responderA } : {}),
    });
  } catch (error) {
    const detalle = error instanceof Error ? error.message : String(error);
    return respuesta({
      error: `El SMTP rechazó el envío (${detalle}). El correo queda pendiente; revisa la contraseña de aplicación y el puerto.`,
    }, 502);
  }

  const { error: errorUpdate } = await db
    .from('oms_outbox')
    .update({ estado: 'enviado' })
    .eq('id', id);
  if (errorUpdate) {
    return respuesta({ ok: true, aviso: `Enviado, pero no se pudo marcar en la bandeja: ${errorUpdate.message}` });
  }
  return respuesta({ ok: true, mensaje: 'Correo enviado por SMTP y marcado como enviado.' });
});
