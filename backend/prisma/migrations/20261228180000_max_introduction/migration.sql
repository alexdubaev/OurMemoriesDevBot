CREATE TABLE "max_introductions" (
    "user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "turn" UUID NOT NULL,
    "draft" JSONB NOT NULL,
    "finished" BOOLEAN NOT NULL DEFAULT false,
    "reminders" BOOLEAN NOT NULL DEFAULT false,
    "reminder_count" INTEGER NOT NULL DEFAULT 0 CHECK ("reminder_count" BETWEEN 0 AND 2),
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "due_at" TIMESTAMPTZ(3),
    PRIMARY KEY ("user_id")
);

CREATE TABLE "max_metrics" (
    "id" UUID PRIMARY KEY DEFAULT uuidv7(),
    "source" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "cohort" TEXT,
    "once" TEXT,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "max_metrics_once_key" ON "max_metrics"("once");
CREATE INDEX "max_metrics_actor_at_idx" ON "max_metrics"("actor", "at");
