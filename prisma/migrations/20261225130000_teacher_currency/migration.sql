-- AlterTable: existing rates, lessons and payouts stay in rubles
ALTER TABLE "teacher_profiles" ADD COLUMN "payoutCurrency" "Currency" NOT NULL DEFAULT 'RUB';

-- AlterTable
ALTER TABLE "lessons" ADD COLUMN "teacherRateCurrency" "Currency" NOT NULL DEFAULT 'RUB';

-- AlterTable
ALTER TABLE "payouts" ADD COLUMN "currency" "Currency" NOT NULL DEFAULT 'RUB';
