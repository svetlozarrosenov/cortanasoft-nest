-- A planned shift can be "from home" instead of at a site. False for every existing shift.
ALTER TABLE "work_shifts" ADD COLUMN "remote" BOOLEAN NOT NULL DEFAULT false;
