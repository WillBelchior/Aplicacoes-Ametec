-- Conferência comum à fila, à ficha do paciente e à edição do atendimento.
create function private.barquinha_worker_call_order() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.excluded_at is not null or new.guide_id is null or
    not (new.modalidade='trabalhador' or exists(
      select from public.barquinha_attendance_patients where id=new.patient_id and cadastro_modalidade='trabalhador'
    )) then return new; end if;
 if exists(
   select from public.barquinha_attendance_visits v
   join public.barquinha_attendance_patients p on p.id=v.patient_id
   where v.service_date=new.service_date and v.guide_id=new.guide_id and v.id<>new.id
     and v.status='Aguardando' and v.excluded_at is null and (
       (v.modalidade<>'trabalhador' and p.cadastro_modalidade is distinct from 'trabalhador')
       or (case when v.ficha_tipo='P' then 0 else 1 end,coalesce(v.ficha_numero,v.ordem),v.ordem)
           < (case when new.ficha_tipo='P' then 0 else 1 end,coalesce(new.ficha_numero,new.ordem),new.ordem)
     )
 ) then raise exception 'Há pessoas aguardando antes deste trabalhador na fila do Guia. Atualize a fila e confira a próxima chamada.'; end if;
 return new;
end $$;
revoke all on function private.barquinha_worker_call_order() from public,anon,authenticated;
create trigger attendance_worker_call_order before update on public.barquinha_attendance_visits
 for each row when(old.status not in ('Chamado','Em atendimento') and new.status in ('Chamado','Em atendimento'))
 execute function private.barquinha_worker_call_order();
