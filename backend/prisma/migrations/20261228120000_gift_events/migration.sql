-- Preserve the legacy link derivation and JSON items. Previous application
-- versions perform age-based cleanup on create, so retain a distant sentinel
-- in the old NOT NULL column even though the current reader never uses a TTL.
BEGIN;

-- AlterTable
ALTER TABLE "gifts" ADD COLUMN     "priority" TEXT NOT NULL DEFAULT 'normal';

-- AlterTable
ALTER TABLE "free_wishlists" ADD COLUMN "legacy_seed" TIMESTAMPTZ(3);
UPDATE free_wishlists SET legacy_seed = expires_at,
  link_hash = CASE WHEN expires_at <= CURRENT_TIMESTAMP THEN 'expired:' || link_hash ELSE link_hash END,
  expires_at = '9999-12-31T00:00:00Z';

-- CreateTable
CREATE TABLE "gift_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "family_id" UUID,
    "child_id" UUID,
    "owner_hash" TEXT,
    "timezone" TEXT NOT NULL,
    "card" JSONB NOT NULL,
    "photo_consent" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "gift_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gift_invitations" (
    "event_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "nonce" UUID NOT NULL,

    CONSTRAINT "gift_invitations_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "gift_plans" (
    "gift_id" UUID NOT NULL,
    "family_gift_id" UUID,
    "owner_hash" TEXT,
    "target" BIGINT,
    "organizer" TEXT,
    "contact" TEXT,
    "purchased_at" TIMESTAMPTZ(3),
    "gifted_at" TIMESTAMPTZ(3),

    CONSTRAINT "gift_plans_pkey" PRIMARY KEY ("gift_id")
);

-- CreateTable
CREATE TABLE "gift_event_items" (
    "event_id" UUID NOT NULL,
    "gift_id" UUID NOT NULL,
    "priority" TEXT,

    CONSTRAINT "gift_event_items_pkey" PRIMARY KEY ("event_id","gift_id")
);

-- CreateTable
CREATE TABLE "gift_pledges" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "gift_id" UUID NOT NULL,
    "guest_hash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "amount" BIGINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gift_pledges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gift_requests" (
    "actor" TEXT NOT NULL,
    "request_id" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "event_id" UUID,

    CONSTRAINT "gift_requests_pkey" PRIMARY KEY ("actor","request_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gift_events_owner_hash_key" ON "gift_events"("owner_hash");

-- CreateIndex
CREATE INDEX "gift_events_family_id_child_id_idx" ON "gift_events"("family_id", "child_id");

-- CreateIndex
CREATE UNIQUE INDEX "gift_invitations_token_hash_key" ON "gift_invitations"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "gift_plans_family_gift_id_key" ON "gift_plans"("family_gift_id");

-- CreateIndex
CREATE INDEX "gift_plans_owner_hash_idx" ON "gift_plans"("owner_hash");

-- CreateIndex
CREATE INDEX "gift_event_items_gift_id_idx" ON "gift_event_items"("gift_id");

-- CreateIndex
CREATE UNIQUE INDEX "gift_pledges_gift_id_guest_hash_key" ON "gift_pledges"("gift_id", "guest_hash");

-- AddForeignKey
ALTER TABLE "gift_events" ADD CONSTRAINT "gift_events_child_id_family_id_fkey" FOREIGN KEY ("child_id", "family_id") REFERENCES "children"("id", "family_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_events" ADD CONSTRAINT "gift_events_owner_hash_fkey" FOREIGN KEY ("owner_hash") REFERENCES "free_wishlists"("owner_hash") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_invitations" ADD CONSTRAINT "gift_invitations_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "gift_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_plans" ADD CONSTRAINT "gift_plans_family_gift_id_fkey" FOREIGN KEY ("family_gift_id") REFERENCES "gifts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_plans" ADD CONSTRAINT "gift_plans_owner_hash_fkey" FOREIGN KEY ("owner_hash") REFERENCES "free_wishlists"("owner_hash") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_event_items" ADD CONSTRAINT "gift_event_items_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "gift_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_event_items" ADD CONSTRAINT "gift_event_items_gift_id_fkey" FOREIGN KEY ("gift_id") REFERENCES "gift_plans"("gift_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gift_pledges" ADD CONSTRAINT "gift_pledges_gift_id_fkey" FOREIGN KEY ("gift_id") REFERENCES "gift_plans"("gift_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE gifts ADD CONSTRAINT gifts_priority_check CHECK (priority IN ('low','normal','high'));
ALTER TABLE gift_events ADD CONSTRAINT gift_events_scope_check CHECK (
    (family_id IS NOT NULL AND child_id IS NOT NULL AND owner_hash IS NULL)
 OR (family_id IS NULL AND child_id IS NULL AND owner_hash IS NOT NULL)
);
ALTER TABLE gift_events ADD CONSTRAINT gift_events_state_check CHECK (state IN ('draft','published','closed','archived'));
ALTER TABLE gift_event_items ADD CONSTRAINT gift_event_priority_check CHECK (priority IN ('low','normal','high'));
ALTER TABLE gift_plans ADD CONSTRAINT gift_plans_scope_check CHECK (
    (family_gift_id IS NOT NULL AND family_gift_id=gift_id AND owner_hash IS NULL)
 OR (family_gift_id IS NULL AND owner_hash IS NOT NULL)
);
ALTER TABLE gift_plans ADD CONSTRAINT gift_plans_target_check CHECK (target BETWEEN 1 AND 999999999999);
ALTER TABLE gift_pledges ADD CONSTRAINT gift_pledges_amount_check CHECK (amount BETWEEN 1 AND 999999999999);
CREATE UNIQUE INDEX gift_pledges_whole_idx ON gift_pledges(gift_id) WHERE amount IS NULL;

-- A previous application binary knows only the reservation fields. Refuse
-- conflicting old writes while the event ledger is in use, including a
-- rollback without a DB rollback. Cascaded family erasure is unaffected.
CREATE FUNCTION protect_gift_pledges() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'gifts' THEN
    IF EXISTS (SELECT 1 FROM gift_pledges WHERE gift_id = OLD.id) THEN
      IF TG_OP = 'DELETE' OR (NEW.reserved_by_user_id IS NOT NULL AND NEW.bought_at IS NULL) THEN
        RAISE EXCEPTION 'Existing gift commitments' USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'guest_reservations' THEN
    IF EXISTS (SELECT 1 FROM gift_pledges WHERE gift_id = NEW.gift_id) THEN
      RAISE EXCEPTION 'Existing gift commitments' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM gift_plans p JOIN gift_pledges g USING (gift_id)
      WHERE p.owner_hash = OLD.owner_hash AND (TG_OP = 'DELETE' OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(NEW.items) i
        WHERE i->>'id' = p.gift_id::text AND i->>'holder' IS NULL
      ))) THEN
      RAISE EXCEPTION 'Existing gift commitments' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER gift_commitment_guard BEFORE UPDATE OF reserved_by_user_id, bought_at OR DELETE ON gifts
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION protect_gift_pledges();
CREATE TRIGGER guest_commitment_guard BEFORE INSERT ON guest_reservations
  FOR EACH ROW EXECUTE FUNCTION protect_gift_pledges();
CREATE TRIGGER free_commitment_guard BEFORE UPDATE OF items OR DELETE ON free_wishlists
  FOR EACH ROW EXECUTE FUNCTION protect_gift_pledges();
COMMIT;
