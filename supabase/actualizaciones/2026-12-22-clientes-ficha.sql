-- ─────────────────────────────────────────────────────────────────────────────
-- 2026-12-22 · Ficha de clientes (agenda) para crear pedidos desde el panel
--
-- Hasta ahora los datos del cliente solo existían dentro de cada pedido
-- (columna jsonb «cliente» de oms_pedidos) y se tecleaban a mano en cada
-- «Nuevo pedido». Esta migración crea la agenda de clientes:
--
--   1. Tabla oms_clientes: nombre, apellidos, email, teléfono, dirección
--      completa, notas, activo y fechas. El email (cuando existe) es único.
--   2. RLS: el personal del panel (admin/editor) lee y gestiona; service_role
--      todo. Los clientes NO tienen cuenta: es una ficha interna.
--   3. updated_at automático (misma función que el resto de tablas OMS).
--   4. PRECARGA (solo si la tabla queda vacía): una ficha por cada email
--      distinto encontrado en oms_pedidos (los datos del pedido más reciente
--      de cada email). Después se corrigen/editan desde Panel → Clientes.
--
-- Los pedidos siguen guardando su copia del cliente (jsonb), así que editar
-- la ficha NUNCA altera pedidos ya creados.
--
-- Instalación: Supabase → SQL Editor → pegar TODO → Run (idempotente).
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1 · Tabla ──────────────────────────────────────────────────────────────

create table if not exists public.oms_clientes (
  id uuid primary key default gen_random_uuid(),
  nombre text not null default '',
  apellidos text not null default '',
  email text not null default '',
  telefono text not null default '',
  direccion text not null default '',
  cp text not null default '',
  poblacion text not null default '',
  provincia text not null default '',
  pais text not null default 'España',
  notas text not null default '',
  activo boolean not null default true,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

comment on table public.oms_clientes is
  'Agenda de clientes para pedidos manuales: ficha reutilizable (nombre, contacto y dirección). NO es una cuenta de acceso: la zona online de pedidos sigue auto-dándose de alta por correo (oms-cliente-acceso). Los pedidos guardan su propia copia de los datos al crearse.';

-- Email único cuando existe (se permite vacío; sin mayúsculas duplicadas)
create unique index if not exists oms_clientes_email_unico_idx
  on public.oms_clientes (lower(btrim(email)))
  where btrim(email) <> '';

create index if not exists oms_clientes_nombre_idx on public.oms_clientes (nombre);

-- ─── 2 · updated_at automático ──────────────────────────────────────────────

create or replace function public.oms_set_actualizado_en()
returns trigger
language plpgsql
as $$
begin
  new.actualizado_en = now();
  return new;
end $$;

drop trigger if exists oms_clientes_actualizado on public.oms_clientes;
create trigger oms_clientes_actualizado
  before update on public.oms_clientes
  for each row execute function public.oms_set_actualizado_en();

-- ─── 3 · RLS ────────────────────────────────────────────────────────────────

alter table public.oms_clientes enable row level security;

drop policy if exists "oms lectura gestion" on public.oms_clientes;
create policy "oms lectura gestion" on public.oms_clientes
  for select to authenticated
  using (public.oms_es_editor_o_mas());

drop policy if exists "oms escritura gestion" on public.oms_clientes;
create policy "oms escritura gestion" on public.oms_clientes
  for all to authenticated
  using (public.oms_es_editor_o_mas()) with check (public.oms_es_editor_o_mas());

grant all on public.oms_clientes to service_role;

-- ─── 4 · Precarga desde los pedidos existentes (solo si la agenda está vacía)
--     Un email = una ficha, con los datos del pedido más reciente de ese email.
--     Se omite si algún pedido no tiene email (no hay con quién asociarlo).

do $precarga$
begin
  if to_regclass('public.oms_pedidos') is null then
    return;
  end if;
  if exists (select 1 from public.oms_clientes) then
    raise notice 'Agenda ya con contenido: se omite la precarga (se puede re-ejecutar sin duplicar).';
    return;
  end if;

  insert into public.oms_clientes
    (nombre, apellidos, email, telefono, direccion, cp, poblacion, provincia, pais)
  select distinct on (lower(btrim(p.cliente ->> 'email')))
    coalesce(btrim(p.cliente ->> 'nombre'), '(sin nombre)'),
    coalesce(btrim(p.cliente ->> 'apellidos'), ''),
    lower(btrim(p.cliente ->> 'email')),
    coalesce(btrim(p.cliente ->> 'telefono'), ''),
    coalesce(btrim(p.cliente ->> 'direccion'), ''),
    coalesce(btrim(p.cliente ->> 'cp'), ''),
    coalesce(btrim(p.cliente ->> 'poblacion'), ''),
    coalesce(btrim(p.cliente ->> 'provincia'), ''),
    coalesce(nullif(btrim(p.cliente ->> 'pais'), ''), 'España')
  from public.oms_pedidos p
  where btrim(coalesce(p.cliente ->> 'email', '')) <> ''
  order by lower(btrim(p.cliente ->> 'email')), p.creado_en desc;

  raise notice 'Precarga completada: % fichas creadas desde pedidos.',
    (select count(*) from public.oms_clientes);
end $precarga$;

-- ─── 5 · Comprobaciones rápidas ─────────────────────────────────────────────
--  · Panel → Clientes: la agenda aparece con las fichas de los pedidos previos.
--  · Panel → Pedidos → «Nuevo pedido»: selector «Elegir cliente guardado».
--  · Editar una ficha no cambia los pedidos ya creados (cada pedido guarda su copia).
-- ─────────────────────────────────────────────────────────────────────────────
