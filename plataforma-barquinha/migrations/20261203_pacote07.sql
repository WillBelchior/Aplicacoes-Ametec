-- Conservar os identificadores usados nas escalas e nos vínculos com Guias.
alter table public.barquinha_attendance_staff drop constraint attendance_staff_one_source;
lock table public.barquinha_attendance_staff in share row exclusive mode;
alter table public.barquinha_attendance_patients disable trigger attendance_register_patient_staff;
do $$
declare w record; p uuid;
begin
 for w in select * from public.barquinha_attendance_staff where patient_id is null loop
  insert into public.barquinha_attendance_patients(nome,cadastro_modalidade,created_by,created_at)
   values(w.nome,'trabalhador',coalesce(w.created_by,w.member_user_id),w.created_at) returning id into p;
  update public.barquinha_attendance_staff set patient_id=p where id=w.id;
 end loop;
end $$;
alter table public.barquinha_attendance_patients enable trigger attendance_register_patient_staff;
alter table public.barquinha_attendance_guides add column funcao_vinculo text not null default 'chefe_conga'
 check(funcao_vinculo in ('chefe_conga','doutrinador','assistente','aparelho','recepcionista','auxiliar_recepcao','auxiliar_cromoterapia'));
grant insert(funcao_vinculo),update(funcao_vinculo) on public.barquinha_attendance_guides to authenticated;
create or replace function private.barquinha_chief_history() returns trigger language plpgsql security definer set search_path='' as $$
declare d date := (now() at time zone 'America/Fortaleza')::date;
begin
 if tg_op='UPDATE' and (old.chefe_conga_staff_id,old.funcao_vinculo) is not distinct from (new.chefe_conga_staff_id,new.funcao_vinculo) then return new; end if;
 if tg_op='UPDATE' and old.chefe_conga_staff_id is not null then
 perform private.barquinha_record_assignment(d,old.funcao_vinculo,new.id,old.chefe_conga_staff_id,'Vínculo encerrado',null); end if;
 if new.chefe_conga_staff_id is not null then
 perform private.barquinha_record_assignment(d,new.funcao_vinculo,new.id,new.chefe_conga_staff_id,'Vínculo definido',null); end if;
 return new;
end $$;
drop trigger attendance_chief_history on public.barquinha_attendance_guides;
create trigger attendance_chief_history after insert or update of chefe_conga_staff_id,funcao_vinculo on public.barquinha_attendance_guides
 for each row execute function private.barquinha_chief_history();
alter table public.barquinha_attendance_bookings
 add column guide_id uuid references public.barquinha_attendance_guides,
 add column modalidade text check(modalidade in ('presencial','distancia','trabalhador')),
 add column prioridade text check(private.barquinha_valid_priority(prioridade));
grant insert(guide_id,modalidade,prioridade) on public.barquinha_attendance_bookings to authenticated;
alter table public.barquinha_attendance_visits add column booking_id uuid references public.barquinha_attendance_bookings on delete set null;
create unique index attendance_booking_one_arrival on public.barquinha_attendance_visits(booking_id) where excluded_at is null;
grant insert(booking_id) on public.barquinha_attendance_visits to authenticated;
create function private.barquinha_check_booking_arrival() returns trigger language plpgsql set search_path='' as $$
begin
 if not exists(select from public.barquinha_attendance_bookings b where b.id=new.booking_id and b.patient_id=new.patient_id and b.service_date=new.service_date)
 then raise exception 'Agendamento incompatível com o paciente ou a data'; end if;
 return new;
end $$;
create trigger attendance_booking_arrival before insert on public.barquinha_attendance_visits
 for each row when(new.booking_id is not null) execute function private.barquinha_check_booking_arrival();
