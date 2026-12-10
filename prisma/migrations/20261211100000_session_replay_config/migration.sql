-- Session replay: settings of the recording service for the public site.
-- One row for the whole platform (not per company).
CREATE TABLE "session_replay_config" (
    "id" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "baseUrl" TEXT NOT NULL,
    "siteKey" TEXT NOT NULL,
    "secretEncrypted" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "session_replay_config_pkey" PRIMARY KEY ("id")
);
