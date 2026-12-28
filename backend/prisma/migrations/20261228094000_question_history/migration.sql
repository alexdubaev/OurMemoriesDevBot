ALTER TABLE little_questions
  ADD COLUMN prompt_id TEXT,
  ADD COLUMN seen_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
