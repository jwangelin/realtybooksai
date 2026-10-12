-- Review workflow. All money is stored as integer cents; posting and matching are atomic.
begin;
create table public.workspace_profiles (
 user_id uuid primary key references auth.users(id) on delete cascade,
 profession text not null default 'realtor' check(profession in ('realtor','loan_officer','both')),
 onboarding_complete boolean not null default false,
 updated_at timestamptz not null default now()
);
alter table public.workspace_profiles enable row level security;
create policy "owners manage profile" on public.workspace_profiles for all to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
create table public.documents (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 kind text not null check(kind in ('receipt','commission','statement')),
 file_path text not null, file_name text not null, mime_type text not null, file_hash text not null,
 status text not null default 'uploaded' check(status in ('uploaded','ready','approved')),
 extracted jsonb, created_at timestamptz not null default now(),
 unique(user_id,file_hash), check(file_path like user_id::text || '/%')
);
alter table public.documents enable row level security;
create policy "owners read documents" on public.documents for select to authenticated using(user_id=auth.uid());
create policy "owners upload documents" on public.documents for insert to authenticated with check(user_id=auth.uid() and status='uploaded' and extracted is null);
-- Only the server and the reviewed posting function can alter extraction or approval state.
alter table public.transactions add column commission_group_id uuid, add column document_id uuid references public.documents(id), add column business_purpose text not null default '';
alter table public.bank_transactions add column review_status text not null default 'active' check(review_status in ('active','ignored','removed')),
 add column needs_review boolean not null default false, add column review_note text not null default '', add column merchant_name text;
alter table public.plaid_connections add column last_synced_at timestamptz, add column last_sync_error text,
 add column sync_lock_until timestamptz, add column sync_lock_token uuid;
alter table public.reconciliations add column statement_document_id uuid references public.documents(id);
create table public.bookkeeping_audit (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 action text not null, detail jsonb not null, created_at timestamptz not null default now()
);
alter table public.bookkeeping_audit enable row level security;
create policy "owners read audit" on public.bookkeeping_audit for select to authenticated using(user_id=auth.uid());

create function public.match_bank_entries(p_bank_id uuid,p_entry_ids uuid[]) returns void
language plpgsql security definer set search_path=public as $$
declare b bank_transactions; total bigint; found_count integer;
begin
 select * into b from bank_transactions where id=p_bank_id and user_id=auth.uid() for update;
 if not found or b.review_status<>'active' or b.needs_review then raise exception 'Bank activity is unavailable or needs review'; end if;
 if coalesce(cardinality(p_entry_ids),0)=0 then raise exception 'Choose entries to match'; end if;
 perform 1 from transactions where id=any(p_entry_ids) order by id for update;
 select count(*),sum(case when kind in ('income','transfer_in') then amount_cents else -amount_cents end) into found_count,total from transactions where id=any(p_entry_ids) and user_id=auth.uid() and account_id=b.account_id;
 if found_count<>cardinality(p_entry_ids) or total<>b.amount_cents then raise exception 'Selected entries must belong to this account and equal the bank amount'; end if;
 if exists(select 1 from bank_matches where bank_transaction_id=b.id or transaction_id=any(p_entry_ids)) then raise exception 'An entry is already matched. Refresh and review it.'; end if;
 insert into bank_matches(bank_transaction_id,transaction_id,user_id) select b.id,unnest(p_entry_ids),auth.uid();
 insert into bookkeeping_audit(user_id,action,detail) values(auth.uid(),'match',jsonb_build_object('bank_id',b.id,'entries',p_entry_ids));
end $$;

create function public.record_bank_entry(p_bank_id uuid,p_category text,p_description text,p_property text default '',p_purpose text default '') returns uuid
language plpgsql security definer set search_path=public as $$
declare b bank_transactions; entry_id uuid;
begin
 select * into b from bank_transactions where id=p_bank_id and user_id=auth.uid() for update;
 if not found or b.review_status<>'active' or b.needs_review then raise exception 'Bank activity needs review'; end if;
 if exists(select 1 from bank_matches where bank_transaction_id=b.id) then raise exception 'This bank transaction is already recorded'; end if;
 if p_category='Commission income' then raise exception 'Use Record commission to include the split and fees'; end if;
 insert into transactions(user_id,account_id,occurred_on,kind,category,description,amount_cents,contact,property_address,business_purpose)
 values(auth.uid(),b.account_id,b.posted_on,case when b.amount_cents>0 then 'income' else 'expense' end,p_category,p_description,abs(b.amount_cents),b.description,p_property,p_purpose) returning id into entry_id;
 perform match_bank_entries(b.id,array[entry_id]);
 insert into bookkeeping_audit(user_id,action,detail) values(auth.uid(),'record_bank_entry',jsonb_build_object('entry_id',entry_id));
 return entry_id;
end $$;

create function public.approve_document(p_document_id uuid,p_data jsonb,p_existing_entry uuid default null,p_bank_id uuid default null) returns uuid[]
language plpgsql security definer set search_path=public as $$
declare d documents; ids uuid[]; entry_id uuid; group_id uuid=gen_random_uuid(); gross bigint; split bigint; fees bigint; acct uuid; dt date;
begin
 select * into d from documents where id=p_document_id and user_id=auth.uid() for update;
 if not found or d.status='approved' then raise exception 'This document is unavailable or already approved'; end if;
 if d.kind='statement' then raise exception 'Review statements in Accounts'; end if;
 acct=nullif(p_data->>'account_id','')::uuid; dt=(p_data->>'date')::date;
 if acct is null or not exists(select 1 from accounts where id=acct and user_id=auth.uid()) then raise exception 'Choose your account'; end if;
 if p_existing_entry is not null then
   if d.kind<>'receipt' then raise exception 'Only a receipt can attach to an existing expense'; end if;
   select id into entry_id from transactions where id=p_existing_entry and user_id=auth.uid() and account_id=acct and kind='expense' and amount_cents=(p_data->>'amount_cents')::bigint and attachment_path is null for update;
   if not found then raise exception 'Choose an expense with the same account and amount, without an existing receipt'; end if;
   update transactions set attachment_path=d.file_path,document_id=d.id,business_purpose=coalesce(p_data->>'business_purpose','') where id=entry_id;
   ids=array[entry_id];
 elsif d.kind='receipt' then
   if p_data->>'category'='Commission income' then raise exception 'Choose an expense category'; end if;
   insert into transactions(user_id,account_id,occurred_on,kind,category,description,amount_cents,contact,property_address,business_purpose,attachment_path,document_id)
   values(auth.uid(),acct,dt,'expense',p_data->>'category',p_data->>'description',(p_data->>'amount_cents')::bigint,coalesce(p_data->>'merchant',''),coalesce(p_data->>'property',''),coalesce(p_data->>'business_purpose',''),d.file_path,d.id) returning id into entry_id;
   ids=array[entry_id];
 else
   gross=(p_data->>'gross_cents')::bigint; split=(p_data->>'split_cents')::bigint; fees=(p_data->>'fees_cents')::bigint;
   if gross is null or split is null or fees is null or gross<=0 or split<0 or fees<0 or split+fees>gross then raise exception 'Check commission, split, and fees'; end if;
   if (p_data->>'net_cents')::bigint is distinct from gross-split-fees then raise exception 'Net deposit does not equal gross minus split and fees'; end if;
   insert into transactions(user_id,account_id,occurred_on,kind,category,description,amount_cents,property_address,attachment_path,document_id,commission_group_id)
   values(auth.uid(),acct,dt,'income','Commission income','Gross commission · '||coalesce(nullif(p_data->>'property',''),'Commission'),gross,coalesce(p_data->>'property',''),d.file_path,d.id,group_id) returning id into entry_id;
   ids=array[entry_id];
   if split>0 then
     insert into transactions(user_id,account_id,occurred_on,kind,category,description,amount_cents,property_address,document_id,commission_group_id)
     values(auth.uid(),acct,dt,'expense','Brokerage splits','Broker split · '||coalesce(p_data->>'property','Commission'),split,coalesce(p_data->>'property',''),d.id,group_id) returning id into entry_id; ids=array_append(ids,entry_id);
   end if;
   if fees>0 then
     insert into transactions(user_id,account_id,occurred_on,kind,category,description,amount_cents,property_address,document_id,commission_group_id)
     values(auth.uid(),acct,dt,'expense','Broker fees','Broker fees · '||coalesce(p_data->>'property','Commission'),fees,coalesce(p_data->>'property',''),d.id,group_id) returning id into entry_id; ids=array_append(ids,entry_id);
   end if;
 end if;
 if p_bank_id is not null then perform match_bank_entries(p_bank_id,ids); end if;
 update documents set status='approved' where id=d.id;
 insert into bookkeeping_audit(user_id,action,detail) values(auth.uid(),'approve_document',jsonb_build_object('document_id',d.id,'entry_ids',ids));
 return ids;
end $$;

create function public.finish_reconciliation(p_account_id uuid,p_start date,p_end date,p_beginning bigint,p_ending bigint,p_document_id uuid default null) returns uuid
language plpgsql security definer set search_path=public as $$
declare result uuid; cleared bigint; previous_end date; previous_balance bigint;
begin
 perform 1 from accounts where id=p_account_id and user_id=auth.uid() for update;
 if not found then raise exception 'Account unavailable'; end if;
 if p_start is null or p_end is null or p_beginning is null or p_ending is null or p_start>p_end then raise exception 'Enter valid statement dates and balances'; end if;
 if exists(select 1 from reconciliations where account_id=p_account_id and statement_start<=p_end and statement_end>=p_start) then raise exception 'This period overlaps a completed statement'; end if;
 select statement_end,ending_balance_cents into previous_end,previous_balance from reconciliations where account_id=p_account_id order by statement_end desc limit 1;
 if previous_end is not null and (p_start<>previous_end+1 or p_beginning<>previous_balance) then raise exception 'Continue from the last statement date and ending balance'; end if;
 if p_document_id is not null and not exists(select 1 from documents where id=p_document_id and user_id=auth.uid() and kind='statement') then raise exception 'Statement unavailable'; end if;
 if exists(select 1 from bank_transactions where account_id=p_account_id and posted_on between p_start and p_end and needs_review) then raise exception 'Review changed bank transactions before finishing'; end if;
 if exists(select 1 from bank_transactions b where b.account_id=p_account_id and b.posted_on between p_start and p_end and b.review_status='active' and b.amount_cents<>coalesce((select sum(case when t.kind in ('income','transfer_in') then t.amount_cents else -t.amount_cents end) from bank_matches m join transactions t on t.id=m.transaction_id where m.bank_transaction_id=b.id),0)) then raise exception 'Match all bank activity before finishing'; end if;
 select coalesce(sum(amount_cents),0) into cleared from bank_transactions where account_id=p_account_id and posted_on between p_start and p_end and review_status='active';
 if p_beginning+cleared<>p_ending then raise exception 'The statement is not balanced'; end if;
 insert into reconciliations(user_id,account_id,statement_start,statement_end,beginning_balance_cents,ending_balance_cents,statement_document_id) values(auth.uid(),p_account_id,p_start,p_end,p_beginning,p_ending,p_document_id) returning id into result;
 if p_document_id is not null then update documents set status='approved' where id=p_document_id; end if;
 insert into bookkeeping_audit(user_id,action,detail) values(auth.uid(),'reconcile',jsonb_build_object('reconciliation_id',result));return result;
end $$;
-- Force completion through the validated function; completed statements are read-only.
drop policy "owners manage reconciliations" on public.reconciliations;
create policy "owners read reconciliations" on public.reconciliations for select to authenticated using(user_id=auth.uid());

create function public.protect_reconciled_entries() returns trigger language plpgsql security definer set search_path=public as $$
declare target_id uuid;
begin
 target_id=old.id;
 if exists(select 1 from bank_matches m join bank_transactions b on b.id=m.bank_transaction_id join reconciliations r on r.account_id=b.account_id and b.posted_on between r.statement_start and r.statement_end where m.transaction_id=target_id) then
  if tg_op='DELETE' then raise exception 'This entry belongs to a completed statement'; end if;
  if new.account_id is distinct from old.account_id or new.amount_cents<>old.amount_cents or new.kind<>old.kind or new.occurred_on<>old.occurred_on then raise exception 'Amounts and dates in completed statements cannot be changed'; end if;
 end if;
 if tg_op='DELETE' then return old; end if;return new;
end $$;
create trigger protect_reconciled_entries before update or delete on transactions for each row execute function protect_reconciled_entries();
create function public.protect_reconciled_matches() returns trigger language plpgsql security definer set search_path=public as $$
declare b_id uuid;
begin
 b_id=case when tg_op='INSERT' then new.bank_transaction_id else old.bank_transaction_id end;
 if exists(select 1 from bank_transactions b join reconciliations r on r.account_id=b.account_id and b.posted_on between r.statement_start and r.statement_end where b.id=b_id) then raise exception 'Matches in completed statements cannot be changed'; end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger protect_reconciled_matches before insert or update or delete on bank_matches for each row execute function protect_reconciled_matches();
revoke all on function match_bank_entries(uuid,uuid[]) from public;
revoke all on function record_bank_entry(uuid,text,text,text,text) from public;
revoke all on function approve_document(uuid,jsonb,uuid,uuid) from public;
revoke all on function finish_reconciliation(uuid,date,date,bigint,bigint,uuid) from public;
grant execute on function match_bank_entries(uuid,uuid[]),record_bank_entry(uuid,text,text,text,text),approve_document(uuid,jsonb,uuid,uuid),finish_reconciliation(uuid,date,date,bigint,bigint,uuid) to authenticated;

alter table bank_transactions add column pending_update jsonb;
create function public.apply_bank_sync(p_connection_id uuid,p_lock_token uuid,p_cursor text,p_rows jsonb,p_removed text[]) returns void
language plpgsql security definer set search_path=public as $$
declare c plaid_connections; item jsonb; b bank_transactions; ext text;
begin
 select * into c from plaid_connections where id=p_connection_id and sync_lock_token=p_lock_token for update;
 if not found then raise exception 'Sync lock expired';end if;
 for item in select * from jsonb_array_elements(p_rows) loop
  select * into b from bank_transactions where account_id=c.account_id and source='plaid' and external_id=item->>'external_id' for update;
  if found then
   if b.amount_cents<>(item->>'amount_cents')::bigint or b.posted_on<>(item->>'posted_on')::date or b.review_status='removed' then
    update bank_transactions set needs_review=true,review_note='Your bank changed this transaction. Review the new details before reconciling.',pending_update=item where id=b.id;
   else update bank_transactions set description=item->>'description',merchant_name=item->>'merchant_name' where id=b.id;end if;
  else
   insert into bank_transactions(user_id,account_id,source,external_id,posted_on,description,amount_cents,merchant_name)
   values(c.user_id,c.account_id,'plaid',item->>'external_id',(item->>'posted_on')::date,item->>'description',(item->>'amount_cents')::bigint,item->>'merchant_name');
  end if;
 end loop;
 foreach ext in array p_removed loop
  update bank_transactions set needs_review=true,review_note='Your bank removed this transaction. Review it before reconciling.',pending_update=jsonb_build_object('removed',true) where account_id=c.account_id and source='plaid' and external_id=ext;
 end loop;
 update plaid_connections set sync_cursor=p_cursor,last_synced_at=now(),last_sync_error=null,sync_lock_until=null,sync_lock_token=null where id=c.id;
end $$;
revoke all on function apply_bank_sync(uuid,uuid,text,jsonb,text[]) from public,anon,authenticated;
grant execute on function apply_bank_sync(uuid,uuid,text,jsonb,text[]) to service_role;
create function public.review_bank_change(p_bank_id uuid) returns void language plpgsql security definer set search_path=public as $$
declare b bank_transactions;
begin
 select * into b from bank_transactions where id=p_bank_id and user_id=auth.uid() for update;
 if not found or b.pending_update is null then raise exception 'No bank change to review';end if;
 if exists(select 1 from reconciliations where account_id=b.account_id and b.posted_on between statement_start and statement_end) then raise exception 'Reopen the completed statement before accepting this change';end if;
 delete from bank_matches where bank_transaction_id=b.id;
 if coalesce((b.pending_update->>'removed')::boolean,false) then
  update bank_transactions set review_status='removed',needs_review=false,pending_update=null,review_note='' where id=b.id;
 else
  update bank_transactions set posted_on=(b.pending_update->>'posted_on')::date,amount_cents=(b.pending_update->>'amount_cents')::bigint,description=b.pending_update->>'description',review_status='active',needs_review=false,pending_update=null,review_note='' where id=b.id;
 end if;
 insert into bookkeeping_audit(user_id,action,detail) values(auth.uid(),'accept_bank_change',jsonb_build_object('bank_id',b.id,'change',b.pending_update));
end $$;
create function public.reopen_statement(p_id uuid) returns void language plpgsql security definer set search_path=public as $$
declare r reconciliations;
begin
 select * into r from reconciliations where id=p_id and user_id=auth.uid() for update;
 if not found then raise exception 'Statement unavailable';end if;
 if exists(select 1 from reconciliations where account_id=r.account_id and statement_end>r.statement_end) then raise exception 'Reopen the most recent statement first';end if;
 delete from reconciliations where id=r.id;
 insert into bookkeeping_audit(user_id,action,detail) values(auth.uid(),'reopen_statement',to_jsonb(r));
end $$;
revoke all on function review_bank_change(uuid),reopen_statement(uuid) from public;
grant execute on function review_bank_change(uuid),reopen_statement(uuid) to authenticated;

alter table transactions drop constraint transactions_kind_check;
alter table transactions add constraint transactions_kind_check check(kind in ('income','expense','transfer_in','transfer_out'));
-- Transfers and personal movements reconcile without changing business profit.
create function public.record_nonbusiness_entry(p_bank_id uuid,p_type text) returns uuid language plpgsql security definer set search_path=public as $$
declare b bank_transactions; result uuid;
begin
 if p_type not in ('Transfer between accounts','Personal / owner money') then raise exception 'Choose a valid movement type';end if;
 select * into b from bank_transactions where id=p_bank_id and user_id=auth.uid() and review_status='active' and not needs_review for update;
 if not found or exists(select 1 from bank_matches where bank_transaction_id=b.id) then raise exception 'Bank activity unavailable or already matched';end if;
 insert into transactions(user_id,account_id,occurred_on,kind,category,description,amount_cents,contact) values(auth.uid(),b.account_id,b.posted_on,case when b.amount_cents>0 then 'transfer_in' else 'transfer_out' end,p_type,b.description,abs(b.amount_cents),b.description) returning id into result;
 perform match_bank_entries(b.id,array[result]);return result;
end $$;
create function public.mark_bank_duplicate(p_bank_id uuid,p_duplicate_of uuid) returns void language plpgsql security definer set search_path=public as $$
declare b bank_transactions;
begin
 select * into b from bank_transactions where id=p_bank_id and user_id=auth.uid() for update;
 if not found or b.id=p_duplicate_of or exists(select 1 from bank_matches where bank_transaction_id=b.id) then raise exception 'This row cannot be marked as a duplicate';end if;
 if exists(select 1 from reconciliations where account_id=b.account_id and b.posted_on between statement_start and statement_end) then raise exception 'Reopen the statement before changing imported activity';end if;
 if not exists(select 1 from bank_transactions where id=p_duplicate_of and user_id=auth.uid() and account_id=b.account_id and amount_cents=b.amount_cents and posted_on=b.posted_on and review_status='active') then raise exception 'Choose an active row with the same account, date, and amount';end if;
 update bank_transactions set review_status='ignored',review_note='Duplicate of '||p_duplicate_of::text where id=b.id;
 insert into bookkeeping_audit(user_id,action,detail) values(auth.uid(),'ignore_duplicate',jsonb_build_object('bank_id',b.id,'duplicate_of',p_duplicate_of));
end $$;
revoke all on function record_nonbusiness_entry(uuid,text),mark_bank_duplicate(uuid,uuid) from public;
grant execute on function record_nonbusiness_entry(uuid,text),mark_bank_duplicate(uuid,uuid) to authenticated;
-- Preserve finalized bank amounts; upstream changes are staged in pending_update.
create function public.protect_reconciled_bank() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if exists(select 1 from reconciliations where account_id=old.account_id and old.posted_on between statement_start and statement_end) then
  if tg_op='DELETE' then raise exception 'Imported activity in a completed statement cannot be deleted';end if;
  if new.account_id<>old.account_id or new.amount_cents<>old.amount_cents or new.posted_on<>old.posted_on or new.review_status<>old.review_status then raise exception 'Reopen the statement before changing imported activity';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger protect_reconciled_bank before update or delete on bank_transactions for each row execute function protect_reconciled_bank();
create function public.enforce_document_owner() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.document_id is not null and not exists(select 1 from public.documents where id=new.document_id and user_id=new.user_id) then raise exception 'Document must belong to the same user';end if;
 return new;
end $$;
create trigger transaction_document_owner before insert or update on transactions for each row execute function enforce_document_owner();
commit;
