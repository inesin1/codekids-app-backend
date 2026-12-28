UPDATE "shop_products" SET "price" = "price" * 4, "updatedAt" = CURRENT_TIMESTAMP WHERE "price" IS NOT NULL;
