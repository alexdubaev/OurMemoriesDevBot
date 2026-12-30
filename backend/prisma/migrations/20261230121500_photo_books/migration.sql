-- CreateTable
CREATE TABLE "photo_book_selections" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "family_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "access_stamp" TEXT NOT NULL,
    "source" JSONB NOT NULL,
    "snapshot" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "photo_book_selections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "photo_books" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "family_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "access_stamp" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "last_page" INTEGER NOT NULL DEFAULT 0,
    "shared_edition_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "photo_books_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "photo_book_revisions" (
    "family_id" UUID NOT NULL,
    "book_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "source" JSONB NOT NULL,
    "settings" JSONB NOT NULL,
    "edits" JSONB NOT NULL,
    "theme" TEXT NOT NULL,
    "plan" JSONB,
    "edition_id" UUID,
    "saved_at" TIMESTAMPTZ(3),
    "checked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stale" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "photo_book_revisions_pkey" PRIMARY KEY ("family_id","book_id","revision")
);

-- CreateTable
CREATE TABLE "photo_book_sources" (
    "family_id" UUID NOT NULL,
    "book_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "occurrence" TEXT NOT NULL,
    "memory_id" UUID,
    "entry_id" UUID,
    "media_id" UUID,
    "fingerprint" TEXT NOT NULL,

    CONSTRAINT "photo_book_sources_pkey" PRIMARY KEY ("family_id","book_id","revision","position")
);

-- CreateTable
CREATE TABLE "photo_book_jobs" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "family_id" UUID NOT NULL,
    "book_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "error" TEXT,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease" UUID,
    "lease_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "photo_book_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "photo_book_artifacts" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "family_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "job_id" UUID,
    "lease" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "object_key" TEXT NOT NULL,
    "byte_size" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "ready" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "photo_book_artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "photo_book_selections_family_id_author_id_idx" ON "photo_book_selections"("family_id", "author_id");

-- CreateIndex
CREATE INDEX "photo_book_selections_author_id_idx" ON "photo_book_selections"("author_id");

-- CreateIndex
CREATE INDEX "photo_book_selections_expires_at_idx" ON "photo_book_selections"("expires_at");

-- CreateIndex
CREATE INDEX "photo_books_family_id_author_id_updated_at_idx" ON "photo_books"("family_id", "author_id", "updated_at");

-- CreateIndex
CREATE INDEX "photo_books_author_id_idx" ON "photo_books"("author_id");

-- CreateIndex
CREATE UNIQUE INDEX "photo_books_family_id_id_key" ON "photo_books"("family_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "photo_book_revisions_edition_id_key" ON "photo_book_revisions"("edition_id");

-- CreateIndex
CREATE INDEX "photo_book_revisions_stale_checked_at_idx" ON "photo_book_revisions"("stale", "checked_at");

-- CreateIndex
CREATE INDEX "photo_book_sources_family_id_media_id_idx" ON "photo_book_sources"("family_id", "media_id");

-- CreateIndex
CREATE INDEX "photo_book_sources_family_id_memory_id_idx" ON "photo_book_sources"("family_id", "memory_id");

-- CreateIndex
CREATE INDEX "photo_book_sources_family_id_entry_id_idx" ON "photo_book_sources"("family_id", "entry_id");

-- CreateIndex
CREATE INDEX "photo_book_jobs_family_id_book_id_revision_kind_created_at_idx" ON "photo_book_jobs"("family_id", "book_id", "revision", "kind", "created_at");

-- CreateIndex
CREATE INDEX "photo_book_jobs_state_lease_until_idx" ON "photo_book_jobs"("state", "lease_until");

-- CreateIndex
CREATE UNIQUE INDEX "photo_book_artifacts_object_key_key" ON "photo_book_artifacts"("object_key");

-- CreateIndex
CREATE INDEX "photo_book_artifacts_job_id_lease_position_idx" ON "photo_book_artifacts"("job_id", "lease", "position");

-- CreateIndex
CREATE INDEX "photo_book_artifacts_family_id_author_id_idx" ON "photo_book_artifacts"("family_id", "author_id");

-- CreateIndex
CREATE INDEX "photo_book_artifacts_author_id_idx" ON "photo_book_artifacts"("author_id");

-- CreateIndex
CREATE INDEX "photo_book_artifacts_expires_at_idx" ON "photo_book_artifacts"("expires_at");

-- AddForeignKey
ALTER TABLE "photo_book_selections" ADD CONSTRAINT "photo_book_selections_family_id_author_id_fkey" FOREIGN KEY ("family_id", "author_id") REFERENCES "family_members"("family_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_books" ADD CONSTRAINT "photo_books_family_id_author_id_fkey" FOREIGN KEY ("family_id", "author_id") REFERENCES "family_members"("family_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_book_revisions" ADD CONSTRAINT "photo_book_revisions_family_id_book_id_fkey" FOREIGN KEY ("family_id", "book_id") REFERENCES "photo_books"("family_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_book_sources" ADD CONSTRAINT "photo_book_sources_family_id_book_id_revision_fkey" FOREIGN KEY ("family_id", "book_id", "revision") REFERENCES "photo_book_revisions"("family_id", "book_id", "revision") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_book_jobs" ADD CONSTRAINT "photo_book_jobs_family_id_book_id_revision_fkey" FOREIGN KEY ("family_id", "book_id", "revision") REFERENCES "photo_book_revisions"("family_id", "book_id", "revision") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_book_artifacts" ADD CONSTRAINT "photo_book_artifacts_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "photo_book_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photo_book_artifacts" ADD CONSTRAINT "photo_book_artifacts_family_id_fkey" FOREIGN KEY ("family_id") REFERENCES "families"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
