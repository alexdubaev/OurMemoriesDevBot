CREATE TABLE gift_shares (
  id UUID PRIMARY KEY DEFAULT uuidv7(),
  token_hash TEXT NOT NULL UNIQUE,
  family_id UUID NOT NULL,
  child_id UUID NOT NULL,
  identity_id UUID REFERENCES external_identities(id) ON DELETE CASCADE ON UPDATE CASCADE,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ(3) NOT NULL,
  FOREIGN KEY (child_id, family_id) REFERENCES children(id, family_id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX gift_shares_family_id_child_id_idx ON gift_shares(family_id, child_id);
CREATE INDEX gift_shares_identity_id_idx ON gift_shares(identity_id);

CREATE TABLE guest_reservations (
  gift_id UUID PRIMARY KEY REFERENCES gifts(id) ON DELETE CASCADE ON UPDATE CASCADE,
  share_id UUID NOT NULL REFERENCES gift_shares(id) ON DELETE CASCADE ON UPDATE CASCADE,
  reserved_at TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX guest_reservations_share_id_idx ON guest_reservations(share_id);
