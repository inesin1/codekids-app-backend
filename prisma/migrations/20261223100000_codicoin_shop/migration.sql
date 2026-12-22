-- CreateEnum
CREATE TYPE "CoinEntryType" AS ENUM ('LESSON_WORK', 'HOMEWORK', 'ADJUSTMENT', 'ORDER', 'REFUND');

-- CreateEnum
CREATE TYPE "ShopCountry" AS ENUM ('RU', 'BY', 'KZ');

-- CreateEnum
CREATE TYPE "ShopProductType" AS ENUM ('GENERAL', 'FREE_LESSON');

-- CreateEnum
CREATE TYPE "ShopOrderStatus" AS ENUM ('NEW', 'CONFIRMED', 'FULFILLED', 'CANCELED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'SHOP_ORDER';

-- AlterTable
ALTER TABLE "student_profiles" ADD COLUMN     "coinBalance" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "coin_entries" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "type" "CoinEntryType" NOT NULL,
    "amount" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "comment" TEXT,
    "lessonId" TEXT,
    "orderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coin_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_products" (
    "id" TEXT NOT NULL,
    "type" "ShopProductType" NOT NULL DEFAULT 'GENERAL',
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price" INTEGER,
    "countries" "ShopCountry"[] DEFAULT ARRAY[]::"ShopCountry"[],
    "isComingSoon" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "imageUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_product_images" (
    "productId" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_product_images_pkey" PRIMARY KEY ("productId")
);

-- CreateTable
CREATE TABLE "shop_orders" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "country" "ShopCountry",
    "status" "ShopOrderStatus" NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "coin_entries_studentId_createdAt_idx" ON "coin_entries"("studentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "coin_entries_lessonId_type_key" ON "coin_entries"("lessonId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "coin_entries_orderId_type_key" ON "coin_entries"("orderId", "type");

-- CreateIndex
CREATE INDEX "shop_orders_studentId_idx" ON "shop_orders"("studentId");

-- CreateIndex
CREATE INDEX "shop_orders_status_createdAt_idx" ON "shop_orders"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "coin_entries" ADD CONSTRAINT "coin_entries_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coin_entries" ADD CONSTRAINT "coin_entries_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "lessons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coin_entries" ADD CONSTRAINT "coin_entries_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "shop_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_product_images" ADD CONSTRAINT "shop_product_images_productId_fkey" FOREIGN KEY ("productId") REFERENCES "shop_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_productId_fkey" FOREIGN KEY ("productId") REFERENCES "shop_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Seed
-- createdAt differs per row: the catalogue is sorted by it
INSERT INTO "shop_products" ("id", "type", "name", "price", "countries", "isComingSoon", "createdAt", "updatedAt") VALUES
  ('shop-free-lesson', 'FREE_LESSON', 'Бесплатный урок', 330, '{}', false, CURRENT_TIMESTAMP + INTERVAL '1 milliseconds', CURRENT_TIMESTAMP),
  ('shop-robux', 'GENERAL', '400 робуксов', 200, '{}', false, CURRENT_TIMESTAMP + INTERVAL '2 milliseconds', CURRENT_TIMESTAMP),
  ('shop-steam', 'GENERAL', 'Пополнение Steam на 500 ₽', 210, '{}', false, CURRENT_TIMESTAMP + INTERVAL '3 milliseconds', CURRENT_TIMESTAMP),
  ('shop-discord-nitro', 'GENERAL', 'Discord Nitro Basic на месяц', 180, '{}', false, CURRENT_TIMESTAMP + INTERVAL '4 milliseconds', CURRENT_TIMESTAMP),
  ('shop-minecraft', 'GENERAL', '1720 Minecoins для Minecraft', 450, '{}', false, CURRENT_TIMESTAMP + INTERVAL '5 milliseconds', CURRENT_TIMESTAMP),
  ('shop-mug', 'GENERAL', 'Кружка CodeKids', 280, '{RU,BY,KZ}', false, CURRENT_TIMESTAMP + INTERVAL '6 milliseconds', CURRENT_TIMESTAMP),
  ('shop-mousepad', 'GENERAL', 'Коврик для мыши 35×25 см', 220, '{RU,BY,KZ}', false, CURRENT_TIMESTAMP + INTERVAL '7 milliseconds', CURRENT_TIMESTAMP),
  ('shop-merch', 'GENERAL', 'Мерч CodeKids', NULL, '{}', true, CURRENT_TIMESTAMP + INTERVAL '8 milliseconds', CURRENT_TIMESTAMP);
