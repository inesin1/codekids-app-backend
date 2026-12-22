import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { Role } from '../../../generated/client';
import { Roles } from '../../common/auth/decorators/roles.decorator';
import { PaginationQueryDto } from '../../common/pagination';
import { CreateOrderDto } from './dto/create-order.dto';
import { FindOrdersDto } from './dto/find-orders.dto';
import { FulfillOrderDto } from './dto/fulfill-order.dto';
import { OrdersService } from './orders.service';

@Controller('shop/orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Roles(Role.STUDENT)
  @Post()
  create(@Req() req: Express.Request, @Body() dto: CreateOrderDto) {
    return this.ordersService.create(req.user!.id, dto);
  }

  @Roles(Role.STUDENT)
  @Get('my')
  findMine(@Req() req: Express.Request, @Query() query: PaginationQueryDto) {
    return this.ordersService.findMine(req.user!.id, query);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Get()
  findAll(@Query() query: FindOrdersDto) {
    return this.ordersService.findAll(query);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post(':id/confirm')
  confirm(@Param('id') id: string) {
    return this.ordersService.confirm(id);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post(':id/fulfill')
  fulfill(@Param('id') id: string, @Body() dto: FulfillOrderDto) {
    return this.ordersService.fulfill(id, dto);
  }

  @Roles(Role.ADMIN, Role.MANAGER)
  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.ordersService.cancel(id);
  }
}
