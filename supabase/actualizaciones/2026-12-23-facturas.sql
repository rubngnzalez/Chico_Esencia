-- ───────────────────────────────────────────────────────────────────────────
-- 2026-12-23 · Facturas oficiales para clientes
--
-- El panel puede emitir facturas A4 (imprimibles / PDF) sobre cualquier
-- pedido, con número de factura tecleado a mano en el momento de generarla:
--
--   1. Columna jsonb «facturacion» en oms_ajustes: datos fiscales del emisor
--      (razón social, NIF, dirección…), impuestos por defecto (IVA %, modo
--      «IVA incluido» o «añadido», retención IRPF %), logotipo del encabezado
--      y texto legal del pie. Se edita en Ajustes → Facturación (solo admin).
--   2. Tabla oms_facturas: cada factura guarda UNA COPIA FJA (snapshot) de
--      todo lo imprimible — datos del cliente, del emisor, líneas, impuestos
--      y totales calculados — para que reimprimir años después dé siempre la
--      misma factura aunque cambien los ajustes o el pedido.
--   3. RLS: el personal del panel lee; SOLO la administración emite o anula.
--   4. Integridad: número de factura único (constraint) y un pedido solo puede
--      tener una factura NO anulada (índice parcial único).
--
-- Una factura «anulada» no se borra: queda con su número y el estado visible
-- (práctica contable normal: la serie es hueca y la anulación queda trazada).
--
-- Instalación: Supabase → SQL Editor → pegar TODO → Run (idempotente).
-- ───────────────────────────────────────────────────────────────────────────

-- ─── 1 · Ajustes de facturación (Ajustes → Facturación) ────────────────────

alter table public.oms_ajustes
  add column if not exists facturacion jsonb not null default '{}'::jsonb;

comment on column public.oms_ajustes.facturacion is
  'Datos del emisor para facturas (nombre fiscal, NIF, dirección, contacto), impuestos por defecto (ivaPorcentaje, ivaIncluido, irpfPorcentaje), logo del encabezado, prefijo de sugerencia de numeración, notas y texto legal del pie. Editable en Ajustes → Facturación.';

-- ─── 2 · Tabla de facturas ─────────────────────────────────────────────────

create table if not exists public.oms_facturas (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique,
  pedido uuid references public.oms_pedidos (id) on delete set null,
  cliente jsonb not null default '{}'::jsonb,
  emisor jsonb not null default '{}'::jsonb,
  lineas jsonb not null default '[]'::jsonb,
  fecha date not null default current_date,
  subtotal numeric(10, 2) not null default 0,
  envio numeric(10, 2) not null default 0,
  iva_porcentaje numeric(5, 2) not null default 0,
  iva_incluido boolean not null default true,
  iva_importe numeric(10, 2) not null default 0,
  base_imponible numeric(10, 2) not null default 0,
  irpf_porcentaje numeric(5, 2) not null default 0,
  irpf_importe numeric(10, 2) not null default 0,
  total numeric(10, 2) not null default 0,
  metodo text not null default '',
  notas text not null default '',
  pie_legal text not null default '',
  logo text not null default '',
  estado text not null default 'emitida'
    check (estado in ('emitida', 'anulada')),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

comment on table public.oms_facturas is
  'Facturas emitidas desde el panel. Guardan snapshot de cliente, emisor, líneas e impuestos: reimprimir da SIEMPRE el mismo documento. El número lo teclea la administración al generarla (único). «anulada» conserva el registro y lo marca como no válido.';
comment on column public.oms_facturas.base_imponible is
  'Base imponible (sin IVA) calculada al emitir: total / (1 + IVA) si iva_incluido, o subtotal + envío si el IVA se añade.';

create index if not exists oms_facturas_fecha_idx on public.oms_facturas (fecha desc);
create index if not exists oms_facturas_pedido_idx on public.oms_facturas (pedido);

-- Un pedido solo puede tener UNA factura viva (las anuladas no cuentan):
create unique index if not exists oms_facturas_pedido_viva_idx
  on public.oms_facturas (pedido)
  where pedido is not null and estado = 'emitida';

-- ─── 3 · updated_at automático ─────────────────────────────────────────────

-- La función oms_set_actualizado_en ya existe (clientes-ficha); si el proyecto
-- viniera de cero, se crea aquí de nuevo (create or replace, idempotente).
create or replace function public.oms_set_actualizado_en()
returns trigger
language plpgsql
as $$
begin
  new.actualizado_en = now();
  return new;
end $$;

drop trigger if exists oms_facturas_actualizado on public.oms_facturas;
create trigger oms_facturas_actualizado
  before update on public.oms_facturas
  for each row execute function public.oms_set_actualizado_en();

-- ─── 3b · Helper de lectura (por si faltara en la base de datos) ───────────
-- La policy de SELECT usa oms_es_personal() (cualquier miembro activo del
-- panel). En producción pudo no llegarse a aplicarse la migración que la
-- creaba, así que se asegura aquí (create or replace, idempotente y con la
-- definición canónica del esquema).
create or replace function public.oms_es_personal()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.oms_usuarios
     where id = auth.uid() and activo
  );
$$;

-- ─── 4 · RLS: lectura para el personal, escritura SOLO admin ───────────────

alter table public.oms_facturas enable row level security;

drop policy if exists "oms lectura gestion" on public.oms_facturas;
create policy "oms lectura gestion" on public.oms_facturas
  for select to authenticated
  using (public.oms_es_personal());

drop policy if exists "oms escritura solo admin" on public.oms_facturas;
create policy "oms escritura solo admin" on public.oms_facturas
  for all to authenticated
  using (public.oms_es_admin()) with check (public.oms_es_admin());

-- ─── 5 · Grant a service_role (coherente con el resto de tablas OMS) ───────

grant all on public.oms_facturas to service_role;
