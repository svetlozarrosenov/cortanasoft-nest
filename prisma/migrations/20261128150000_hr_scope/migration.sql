-- Whose data a person sees in the HR pages. ALL for every existing person, so nothing changes until HR narrows it.
CREATE TYPE "HrScope" AS ENUM ('ALL', 'TEAM', 'DIRECT', 'SELF');
ALTER TABLE "user_companies" ADD COLUMN "hrScope" "HrScope" NOT NULL DEFAULT 'ALL';
