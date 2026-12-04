create function private.barquinha_normalize_contacts() returns trigger
language plpgsql set search_path='' as $$
begin
 new.telefone=nullif(regexp_replace(new.telefone,'[^0-9]','','g'),'');
 new.cpf=nullif(regexp_replace(new.cpf,'[^0-9]','','g'),'');
 return new;
end $$;
create trigger attendance_normalize_contacts before insert or update of telefone,cpf
 on public.barquinha_attendance_patients for each row execute function private.barquinha_normalize_contacts();
update public.barquinha_attendance_patients
 set telefone=nullif(regexp_replace(telefone,'[^0-9]','','g'),'')
 where telefone ~ '[^0-9]' or telefone='';
alter table public.barquinha_attendance_patients add constraint attendance_telefone_numerico
 check(telefone is null or telefone ~ '^[0-9]+$');
