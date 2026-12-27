BEGIN;
CREATE TABLE gift_circles (
  id UUID PRIMARY KEY DEFAULT uuidv7(), token_hash TEXT NOT NULL UNIQUE,
  family_id UUID NOT NULL, child_id UUID NOT NULL, created_at TIMESTAMPTZ(3) NOT NULL,
  expires_at TIMESTAMPTZ(3) NOT NULL,
  FOREIGN KEY (child_id, family_id) REFERENCES children(id, family_id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX gift_circles_family_id_child_id_idx ON gift_circles(family_id, child_id);
ALTER TABLE gift_shares ADD COLUMN circle_id UUID REFERENCES gift_circles(id) ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX gift_shares_circle_id_identity_id_key ON gift_shares(circle_id, identity_id);
CREATE TABLE free_wishlists (
  owner_hash TEXT PRIMARY KEY, link_hash TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  items JSONB NOT NULL, version INTEGER NOT NULL DEFAULT 1, expires_at TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX free_wishlists_expires_at_idx ON free_wishlists(expires_at);
CREATE TABLE little_questions (
  family_id UUID NOT NULL, user_id UUID NOT NULL, child_id UUID NOT NULL, epoch INTEGER NOT NULL,
  interval_days INTEGER NOT NULL CHECK (interval_days IN (0,1,3,7)),
  position INTEGER NOT NULL, turn UUID NOT NULL, due_at TIMESTAMPTZ(3),
  PRIMARY KEY (family_id, user_id, child_id),
  FOREIGN KEY (child_id, family_id) REFERENCES children(id, family_id) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (family_id, user_id) REFERENCES family_members(family_id, user_id) ON DELETE CASCADE ON UPDATE CASCADE
);
COMMIT;
