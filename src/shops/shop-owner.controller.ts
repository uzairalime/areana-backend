import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_VIDEO_BYTES } from '../storage/video-file';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequirePerm } from '../common/auth';
import { OffsetQueryDto, wrapList } from '../common/pagination';
import { CategoryDto, OrderActionDto, PayMethodDto, ProductDto, UpdateShopDto } from './dto';
import { ShopsService } from './shops.service';

@ApiTags('shop owner')
@ApiBearerAuth()
@Controller('shop')
export class ShopOwnerController {
  constructor(private shops: ShopsService) {}

  @RequirePerm('shop.manage')
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.shops.myShop(user);
  }

  @RequirePerm('shop.manage')
  @Patch('me')
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateShopDto) {
    return this.shops.updateShop(user, dto);
  }

  @RequirePerm('shop.manage')
  @Post('me/publish')
  publish(@CurrentUser() user: AuthUser) {
    return this.shops.publish(user);
  }

  @RequirePerm('shop.manage')
  @Post('me/unpublish')
  unpublish(@CurrentUser() user: AuthUser) {
    return this.shops.unpublish(user);
  }

  @RequirePerm('shop.manage')
  @Post('me/image')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('image'))
  image(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.shops.uploadImage(user, file);
  }

  @RequirePerm('catalog.manage')
  @Get('categories')
  async categories(@CurrentUser() user: AuthUser) {
    return wrapList(await this.shops.listCategories(user));
  }

  @RequirePerm('catalog.manage')
  @Post('categories')
  createCategory(@CurrentUser() user: AuthUser, @Body() dto: CategoryDto) {
    return this.shops.createCategory(user, dto);
  }

  @RequirePerm('catalog.manage')
  @Patch('categories/:id')
  updateCategory(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CategoryDto) {
    return this.shops.updateCategory(user, id, dto);
  }

  @RequirePerm('catalog.manage')
  @Delete('categories/:id')
  deleteCategory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.shops.deleteCategory(user, id);
  }

  @RequirePerm('catalog.manage')
  @Get('product-categories')
  catalogCategories() {
    return this.shops.listCatalogCategories();
  }

  @RequirePerm('catalog.manage')
  @Post('products/image')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('image'))
  productImage(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.shops.uploadProductImage(user, file);
  }

  @RequirePerm('catalog.manage')
  @Post('products/video')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('video', { limits: { fileSize: MAX_VIDEO_BYTES } }))
  productVideo(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.shops.uploadProductVideo(user, file);
  }

  @RequirePerm('catalog.manage')
  @Get('products')
  products(@CurrentUser() user: AuthUser, @Query() query: OffsetQueryDto) {
    return this.shops.listOwnProducts(user, query.page, query.limit);
  }

  @RequirePerm('catalog.manage')
  @Post('products')
  createProduct(@CurrentUser() user: AuthUser, @Body() dto: ProductDto) {
    return this.shops.createProduct(user, dto);
  }

  @RequirePerm('catalog.manage')
  @Patch('products/:id')
  updateProduct(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ProductDto) {
    return this.shops.updateProduct(user, id, dto);
  }

  @RequirePerm('catalog.manage')
  @Delete('products/:id')
  deleteProduct(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.shops.deleteProduct(user, id);
  }

  @RequirePerm('shop.manage')
  @Get('pay-methods')
  async payMethods(@CurrentUser() user: AuthUser) {
    return wrapList(await this.shops.listPayMethods(user));
  }

  @RequirePerm('shop.manage')
  @Post('pay-methods')
  createPay(@CurrentUser() user: AuthUser, @Body() dto: PayMethodDto) {
    return this.shops.createPayMethod(user, dto);
  }

  @RequirePerm('shop.manage')
  @Patch('pay-methods/:id')
  updatePay(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: PayMethodDto) {
    return this.shops.updatePayMethod(user, id, dto);
  }

  @RequirePerm('shop.manage')
  @Delete('pay-methods/:id')
  deletePay(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.shops.deletePayMethod(user, id);
  }

  @RequirePerm('orders.manage')
  @Get('orders')
  orders(@CurrentUser() user: AuthUser, @Query() query: OffsetQueryDto) {
    return this.shops.ownerOrders(user, query.page, query.limit);
  }

  @RequirePerm('orders.manage')
  @Post('orders/:id/status')
  status(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: OrderActionDto) {
    return this.shops.ownerOrderAction(user, id, dto);
  }

  @RequirePerm('orders.manage')
  @Post('orders/:id/collected')
  collected(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.shops.markCollected(user, id);
  }

  @RequirePerm('shop.billing.view')
  @Get('billing')
  billing(@CurrentUser() user: AuthUser) {
    return this.shops.billing(user);
  }
}
