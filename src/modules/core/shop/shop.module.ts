import { Module } from '@nestjs/common';
import { TelegramModule } from '../../common/telegram/telegram.module';
import { CoinsModule } from '../coins/coins.module';
import { PaymentsModule } from '../payments/payments.module';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  imports: [CoinsModule, PaymentsModule, TelegramModule],
  controllers: [ProductsController, OrdersController],
  providers: [ProductsService, OrdersService],
})
export class ShopModule {}
