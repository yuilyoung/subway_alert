-- Run only with postgres-fixture.sql in a new disposable database.
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
INSERT INTO public.subway_account_favorites (slot,origin_id,destination_id,day_mask,start_minute,end_minute)
VALUES (1,'samsung','gangnam',32,1380,90),
 (2,'samsung','seolleung',1,580,600),
 (3,'gangnam','gyodae',1,580,600),
 (4,'yeoksam','gyodae',1,580,600),
 (5,'seolleung','samsung',1,580,600);
DO $$
BEGIN
  IF (SELECT count(*) FROM public.subway_account_favorites) <> 5 THEN RAISE EXCEPTION 'Owner A visibility'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.subway_account_favorites WHERE slot=1 AND start_minute=1380 AND end_minute=90) THEN
    RAISE EXCEPTION 'Overnight did not round-trip';
  END IF;
  BEGIN
    INSERT INTO public.subway_account_favorites (slot,origin_id,destination_id,day_mask,start_minute,end_minute)
      VALUES (6,'gyodae','gangnam',1,580,600);
    RAISE EXCEPTION 'Slot limit bypassed';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.subway_account_favorites (user_id,slot,origin_id,destination_id,day_mask,start_minute,end_minute)
      VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',1,'gyodae','gangnam',1,580,600);
    RAISE EXCEPTION 'Forged owner accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
DELETE FROM public.subway_account_favorites WHERE slot=5;
DO $$
BEGIN
  BEGIN
    INSERT INTO public.subway_account_favorites (slot,origin_id,destination_id,day_mask,start_minute,end_minute)
      VALUES (5,'samsung','gangnam',1,580,600);
    RAISE EXCEPTION 'Duplicate directed route accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',true);
DO $$
BEGIN
  IF (SELECT count(*) FROM public.subway_account_favorites) <> 0 THEN RAISE EXCEPTION 'Cross-account read'; END IF;
  UPDATE public.subway_account_favorites SET end_minute=10;
  IF FOUND THEN RAISE EXCEPTION 'Cross-account update'; END IF;
  DELETE FROM public.subway_account_favorites;
  IF FOUND THEN RAISE EXCEPTION 'Cross-account delete'; END IF;
  BEGIN
    PERFORM count(*) FROM subway_alert_private.monitor_receipts;
    RAISE EXCEPTION 'App user can see backend receipts';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
INSERT INTO public.subway_account_favorites (slot,origin_id,destination_id,day_mask,start_minute,end_minute)
VALUES (1,'samsung','gangnam',1,580,600);
SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM count(*) FROM public.subway_account_favorites;
    RAISE EXCEPTION 'Anonymous read accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL ROLE service_role;
DO $$
BEGIN
  BEGIN
    PERFORM count(*) FROM subway_alert_private.monitor_receipts;
    RAISE EXCEPTION 'REST service role can see receipts';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SET LOCAL ROLE subway_receipt_runtime;
DO $$
BEGIN
  IF has_schema_privilege('subway_alert_private','CREATE') OR
    has_database_privilege(current_database(),'CREATE') OR
    has_table_privilege('subway_alert_private.monitor_receipts','TRUNCATE') THEN
    RAISE EXCEPTION 'Receipt role has administrative rights';
  END IF;
  BEGIN
    PERFORM count(*) FROM public.subway_account_favorites;
    RAISE EXCEPTION 'Receipt runtime can see app favorites';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
DELETE FROM auth.users WHERE id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
DO $$
BEGIN
  IF (SELECT count(*) FROM public.subway_account_favorites) <> 1 THEN RAISE EXCEPTION 'Account deletion cleanup'; END IF;
END $$;
ROLLBACK;
SELECT 'PASS PostgreSQL role isolation, overnight schedule, limit, duplicate, cross-account mutations and deletion';
