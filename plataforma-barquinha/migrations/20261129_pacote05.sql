-- Requer Pacote 04. A agenda é independente da abertura do expediente.
create table public.barquinha_attendance_calendar (
  service_date date primary key
);
create table public.barquinha_attendance_subguides (
  id uuid primary key default gen_random_uuid(),
  guide_id uuid not null references public.barquinha_attendance_guides(id),
  nome text not null check (length(btrim(nome)) between 2 and 120),
  especialidade text check (length(especialidade) between 1 and 180),
  staff_id uuid not null references public.barquinha_attendance_staff(id)
);
create unique index attendance_subguide_name on public.barquinha_attendance_subguides(guide_id,lower(btrim(nome)));
alter table public.barquinha_attendance_patients add column prioridade_cadastro text
  check (prioridade_cadastro in ('Normal','Idoso','Gestante','Deficiência','Outra'));
grant insert(prioridade_cadastro), update(prioridade_cadastro) on public.barquinha_attendance_patients to authenticated;
alter table public.barquinha_attendance_guides add column especialidade text check(length(especialidade) between 1 and 180);
grant insert(especialidade),update(especialidade) on public.barquinha_attendance_guides to authenticated;

do $$
declare tbl text;
begin
  foreach tbl in array array['barquinha_attendance_calendar','barquinha_attendance_subguides'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public, anon, authenticated',tbl);
    execute format('grant select,insert on public.%I to authenticated',tbl);
    execute format('create policy attendance_read on public.%I for select to authenticated using ((select private.barquinha_attendance_permitted(array[''recepcao'',''administrador'',''guia''])))',tbl);
    execute format('create policy attendance_write on public.%I for all to authenticated using ((select private.barquinha_attendance_permitted(array[''recepcao'',''administrador'']))) with check ((select private.barquinha_attendance_permitted(array[''recepcao'',''administrador''])))',tbl);
    execute format('create trigger attendance_touch_revision after insert or update or delete on public.%I for each statement execute function private.barquinha_touch_revision()',tbl);
  end loop;
end $$;
grant delete on public.barquinha_attendance_calendar to authenticated;
grant update(nome,especialidade,staff_id) on public.barquinha_attendance_subguides to authenticated;

create or replace function public.barquinha_attendance_route_triage(
 p_visit_id uuid,p_guide_id uuid
)
returns public.barquinha_attendance_visits
language plpgsql security definer set search_path=''
as $$
declare v public.barquinha_attendance_visits%rowtype;
        g public.barquinha_attendance_guides%rowtype;
        kind text;
        next_number integer;
begin
 if (select auth.uid()) is null or
    not (select private.barquinha_attendance_permitted(array['administrador','recepcao'])) then
  raise exception 'Acesso não autorizado para encaminhar a Triagem';
 end if;
 if p_visit_id is null or p_guide_id is null then
  raise exception 'Selecione um paciente da Triagem e um Guia';
 end if;
 select * into v from public.barquinha_attendance_visits
  where id=p_visit_id for update;
 if not found or v.guide_id is not null or v.status<>'Aguardando' then
  raise exception 'O atendimento não está mais aguardando na Triagem';
 end if;
 if v.service_date <> (pg_catalog.now() at time zone 'America/Fortaleza')::date
    or exists(select 1 from public.barquinha_attendance_closures c where c.service_date=v.service_date)
 then
  raise exception 'Atendimento já encerrado ou de outra data';
 end if;
 select * into g from public.barquinha_attendance_guides
  where id=p_guide_id and ativo for share;
 if not found then raise exception 'Selecione um Guia ativo'; end if;
 kind:=case when v.prioridade='Normal' then 'N' else 'P' end;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
  v.service_date::text || ':' || g.id::text || ':' || kind,0));
 select coalesce(max(x.ficha_numero),0)+1 into next_number
  from public.barquinha_attendance_visits x
  where x.service_date=v.service_date and x.guide_id=g.id and x.ficha_tipo=kind;
 update public.barquinha_attendance_visits
  set guide_id=g.id,ficha_tipo=kind,ficha_numero=next_number,guia_nome_registro=g.nome
  where id=v.id returning * into v;
 update public.barquinha_attendance_patients
  set guide_id=g.id where id=v.patient_id and guide_id is null;
 return v;
end
$$;

create or replace function public.barquinha_attendance_edit_visit(
 p_visit_id uuid,p_patient_id uuid,p_guide_id uuid,
 p_modalidade text,p_prioridade text,p_status text
)
returns public.barquinha_attendance_visits
language plpgsql security definer set search_path=''
as $$
declare v public.barquinha_attendance_visits%rowtype;
        old_visit public.barquinha_attendance_visits%rowtype;
        g public.barquinha_attendance_guides%rowtype;
        new_kind text;
        new_number integer;
        dob date;
begin
 if (select auth.uid()) is null or not (select private.barquinha_attendance_permitted(array['administrador','recepcao'])) then
  raise exception 'Sem permissão para corrigir atendimentos';
 end if;
 select * into v from public.barquinha_attendance_visits where id=p_visit_id for update;
 if not found or v.excluded_at is not null then raise exception 'Registro indisponível para edição'; end if;
 old_visit:=v;
 if v.service_date<>(now() at time zone 'America/Fortaleza')::date or
    exists(select 1 from public.barquinha_attendance_closures where service_date=v.service_date) or
    not exists(select 1 from public.barquinha_attendance_shifts sh
      where sh.service_date=v.service_date and sh.finished_at is null) then
   raise exception 'Somente registros do turno atual em andamento podem ser editados';
 end if;
 if p_modalidade not in('presencial','distancia','trabalhador') or
    p_prioridade not in('Normal','Idoso','Gestante','Deficiência','Outra') or
    p_status not in('Aguardando','Chamado','Em atendimento','Concluído','Não compareceu','Desistente') then
   raise exception 'Modalidade, prioridade ou situação inválida';
 end if;
 select nascimento into dob from public.barquinha_attendance_patients where id=p_patient_id;
 if not found then raise exception 'Paciente não encontrado'; end if;
 if dob is not null and age(v.service_date,dob)>=interval '60 years' and p_prioridade='Normal' then
   p_prioridade:='Idoso';
 end if;
 if p_guide_id is null then
   if p_status<>'Aguardando' then raise exception 'Triagem somente em situação Aguardando'; end if;
   if exists(select 1 from public.barquinha_attendance_visits x
       where x.patient_id=p_patient_id and x.id<>v.id and x.excluded_at is null) then
     raise exception 'Triagem restrita à primeira chegada';
   end if;
   new_kind:=null;new_number:=null;
 else
   select * into g from public.barquinha_attendance_guides where id=p_guide_id and ativo for share;
   if not found then raise exception 'Selecione um Guia ativo'; end if;
   new_kind:=case when p_prioridade='Normal' then 'N' else 'P' end;
   if v.guide_id is distinct from p_guide_id or v.ficha_tipo is distinct from new_kind then
     perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
       v.service_date::text||':'||p_guide_id::text||':'||new_kind,0));
     select coalesce(max(x.ficha_numero),0)+1 into new_number
       from public.barquinha_attendance_visits x
       where x.service_date=v.service_date and x.guide_id=p_guide_id and x.ficha_tipo=new_kind;
   else
     new_number:=v.ficha_numero;
   end if;
 end if;
 update public.barquinha_attendance_visits
 set patient_id=p_patient_id,guide_id=p_guide_id,modalidade=p_modalidade,
     prioridade=p_prioridade,status=p_status,ficha_tipo=new_kind,
     ficha_numero=new_number,guia_nome_registro=case when p_guide_id is null then null else g.nome end
 where id=v.id returning * into v;
 if p_guide_id is not null then
   update public.barquinha_attendance_patients set guide_id=p_guide_id where id=p_patient_id and guide_id is null;
 end if;
 insert into public.barquinha_attendance_visit_audit(
  visit_id,operation,previous_data,current_data,actor_id)
 values(v.id,'editar',to_jsonb(old_visit),to_jsonb(v),auth.uid());
 return v;
end
$$;
