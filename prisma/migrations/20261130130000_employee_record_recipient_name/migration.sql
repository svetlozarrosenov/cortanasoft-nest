-- The name of the person a document was issued to is kept with the document:
-- an account can be deleted later, and the dossier still has to say whose it
-- was.
ALTER TABLE "employee_record_recipients" ADD COLUMN "userName" TEXT;

UPDATE "employee_record_recipients" r
SET "userName" = btrim(u."firstName" || ' ' || u."lastName")
FROM "users" u
WHERE u."id" = r."userId";
