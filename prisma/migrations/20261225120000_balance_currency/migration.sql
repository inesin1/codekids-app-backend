-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('RUB', 'EUR', 'USD', 'KZT');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'BALANCE_LOW';

-- AlterTable: existing balances stay in rubles
ALTER TABLE "student_profiles" ADD COLUMN "balanceCurrency" "Currency" NOT NULL DEFAULT 'RUB';
