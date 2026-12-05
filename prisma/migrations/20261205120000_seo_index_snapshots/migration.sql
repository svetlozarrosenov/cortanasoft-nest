-- How Google sees the public pages, saved each time an admin runs the check
CREATE TABLE "seo_index_snapshots" (
    "id" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "total" INTEGER NOT NULL,
    "indexed" INTEGER NOT NULL,
    "pages" JSONB NOT NULL,

    CONSTRAINT "seo_index_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "seo_index_snapshots_checkedAt_idx" ON "seo_index_snapshots"("checkedAt");
