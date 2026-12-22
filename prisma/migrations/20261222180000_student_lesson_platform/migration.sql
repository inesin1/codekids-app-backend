CREATE TYPE "LessonPlatform" AS ENUM ('CODEKIDS', 'GOOGLE_MEET', 'TELEMOST', 'DISCORD');
ALTER TABLE "student_profiles"
  ADD COLUMN "lessonPlatform" "LessonPlatform",
  ADD COLUMN "meetingUrl" TEXT;
