-- Optional Data API pilot. Apply only in an approved isolated Supabase project.
-- Slot storage stores preferences, never starts GPS/FCM or transfers existing device data.
BEGIN;

CREATE TABLE public.subway_account_favorites (
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE CASCADE,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 5),
  origin_id text NOT NULL CHECK (origin_id IN ('samsung','seolleung','yeoksam','gangnam','gyodae')),
  destination_id text NOT NULL CHECK (destination_id IN ('samsung','seolleung','yeoksam','gangnam','gyodae')),
  day_mask smallint NOT NULL CHECK (day_mask BETWEEN 1 AND 127),
  start_minute smallint NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute smallint NOT NULL CHECK (end_minute BETWEEN 0 AND 1439),
  PRIMARY KEY (user_id, slot),
  UNIQUE (user_id, origin_id, destination_id),
  CHECK (origin_id <> destination_id AND start_minute <> end_minute)
);
COMMENT ON COLUMN public.subway_account_favorites.day_mask IS 'Bit 0 is Sunday. Bits are the start days on the device.';
COMMENT ON COLUMN public.subway_account_favorites.end_minute IS 'An end earlier than the start means next local day. No timezone or location is stored.';

REVOKE ALL ON TABLE public.subway_account_favorites FROM PUBLIC, anon, authenticated, service_role, subway_receipt_runtime;
ALTER TABLE public.subway_account_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subway_account_favorites FORCE ROW LEVEL SECURITY;
GRANT SELECT, DELETE ON TABLE public.subway_account_favorites TO authenticated;
GRANT INSERT (slot, origin_id, destination_id, day_mask, start_minute, end_minute)
  ON TABLE public.subway_account_favorites TO authenticated;
GRANT UPDATE (day_mask, start_minute, end_minute) ON TABLE public.subway_account_favorites TO authenticated;

CREATE POLICY favorites_read ON public.subway_account_favorites FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);
CREATE POLICY favorites_insert ON public.subway_account_favorites FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY favorites_update ON public.subway_account_favorites FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY favorites_delete ON public.subway_account_favorites FOR DELETE TO authenticated
  USING ((SELECT auth.uid()) = user_id);

COMMIT;
