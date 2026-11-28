-- Opt-in switch for the "Work from home" absence type. Off for every existing company.
ALTER TABLE "hr_settings" ADD COLUMN "remoteWorkEnabled" BOOLEAN NOT NULL DEFAULT false;
