alter table public.message_bank_items alter column canonical_key set default ('chai-wording-'||gen_random_uuid()::text);
