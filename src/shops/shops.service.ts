import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, ProductLevel, ShopOrderStatus, UserStatus } from '@prisma/client';
import { randomBytes } from 'crypto';
import { AuthUser } from '../common/auth';
import { addMonths } from '../common/date.util';
import { offsetPageFromDb, pageLimit } from '../common/pagination';
import { PrismaService } from '../common/prisma';
import { MailService } from '../auth/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';
import {
  approvalFreeUntil,
  clampSearch,
  cleanBrand,
  cleanMediaList,
  compareAtError,
  DEFAULT_PRODUCT_CATEGORIES,
  isCategorySlug,
  nextOrderStatus,
  payInstructionsError,
  planCheckout,
  PRODUCT_IMAGE_MAX,
  PRODUCT_VIDEO_MAX,
  publicCompareAt,
  publishBlockers,
  shopIsPublic,
  slugifyCategory,
  stockLimitMessage,
  type CheckoutLine,
  type OrderAction,
} from './shop-policy';
import { shopApprovedEmail, shopOrderEmail, shopRejectedEmail } from './shop-email';
import type {
  CartItemDto,
  CategoryDto,
  CheckoutDto,
  MarkShopPaidDto,
  OrderActionDto,
  PayMethodDto,
  ProductCategoryDto,
  ProductDto,
  ProductListQueryDto,
  ShopListQueryDto,
  ShopPlanDto,
  UpdateShopDto,
} from './dto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function orderCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function cover(images: string[]): string | null {
  return images[0] ?? null;
}

@Injectable()
export class ShopsService implements OnModuleInit {
  private readonly logger = new Logger(ShopsService.name);

  async onModuleInit() {
    if ((await this.prisma.productCategory.count()) > 0) return;
    await this.prisma.productCategory.createMany({
      data: DEFAULT_PRODUCT_CATEGORIES.map((row) => ({ ...row })),
      skipDuplicates: true,
    });
  }

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private notifications: NotificationsService,
    private storage: StorageService,
  ) {}

  private audit(actorId: string | null, action: string, entity: string, entityId: string, details?: string) {
    return this.prisma.auditLog.create({
      data: { actorId, action, entity, entityId, details },
    });
  }

  private assertPlayer(user: AuthUser) {
    if (user.roleName !== 'player') {
      throw new ForbiddenException('Sign in as a player to shop');
    }
  }

  private async ownShop(ownerId: string) {
    const shop = await this.prisma.shop.findUnique({ where: { ownerId } });
    if (!shop) throw new NotFoundException('Shop not found');
    return shop;
  }

  private publicWhere(now: Date): Prisma.ShopWhereInput {
    return {
      published: true,
      suspendedAt: null,
      owner: { status: UserStatus.active },
      OR: [{ freeUntil: { gt: now } }, { paidUntil: { gt: now } }],
    };
  }

  private async loadPublicShop(id: string, now = new Date()) {
    const shop = await this.prisma.shop.findUnique({
      where: { id },
      include: { owner: { select: { status: true } } },
    });
    if (
      !shop ||
      !shopIsPublic(
        {
          ownerStatus: shop.owner.status,
          published: shop.published,
          suspendedAt: shop.suspendedAt,
          freeUntil: shop.freeUntil,
          paidUntil: shop.paidUntil,
        },
        now,
      )
    ) {
      throw new NotFoundException('Shop not found');
    }
    return shop;
  }

  // ---------------------------------------------------------------- public
  async listPublic(query: ShopListQueryDto) {
    const now = new Date();
    const page = Math.max(1, query.page ?? 1);
    const limit = pageLimit(query.limit, 20);
    const q = clampSearch(query.q);
    const where: Prisma.ShopWhereInput = {
      ...this.publicWhere(now),
      ...(query.city?.trim()
        ? { city: { contains: query.city.trim().slice(0, 80), mode: 'insensitive' } }
        : {}),
      ...(q ? { name: { contains: q, mode: 'insensitive' } } : {}),
      ...(query.category?.trim()
        ? {
            products: {
              some: {
                isActive: true,
                category: { name: { equals: query.category.trim().slice(0, 80), mode: 'insensitive' }, isActive: true },
              },
            },
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.shop.count({ where }),
      this.prisma.shop.findMany({
        where,
        select: { id: true, name: true, city: true, phone: true, images: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return offsetPageFromDb(
      rows.map((row) => ({ id: row.id, name: row.name, city: row.city, phone: row.phone, cover: cover(row.images) })),
      total,
      page,
      limit,
    );
  }

  async publicDetail(id: string) {
    const shop = await this.loadPublicShop(id);
    const [categories, methods] = await Promise.all([
      this.prisma.shopCategory.findMany({
        where: { shopId: shop.id, isActive: true },
        select: { id: true, name: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.shopPayMethod.findMany({
        where: { shopId: shop.id, isActive: true },
        select: { id: true, type: true, label: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return {
      id: shop.id,
      name: shop.name,
      description: shop.description,
      phone: shop.phone,
      address: shop.address,
      city: shop.city,
      lat: shop.lat,
      lng: shop.lng,
      images: shop.images,
      categories,
      payMethods: methods,
    };
  }

  private publicProductWhere(now: Date): Prisma.ProductWhereInput {
    return { isActive: true, shop: this.publicWhere(now) };
  }

  private mapPublicProduct(product: {
    id: string;
    name: string;
    brand: string;
    description: string;
    pricePkr: number;
    compareAtPkr: number | null;
    stock: number;
    images: string[];
    videos: string[];
    level: ProductLevel | null;
    createdAt: Date;
    shopId: string;
    shop: { name: string };
    category: { id: string; name: string } | null;
    catalogCategory: { id: string; name: string; slug: string } | null;
  }) {
    const categoryName = product.catalogCategory?.name ?? product.category?.name ?? null;
    const categorySlug =
      product.catalogCategory?.slug ?? (product.category ? slugifyCategory(product.category.name) : null);
    return {
      id: product.id,
      name: product.name,
      brand: product.brand.trim() || null,
      pricePkr: product.pricePkr,
      compareAtPkr: publicCompareAt(product.pricePkr, product.compareAtPkr),
      image: cover(product.images),
      images: product.images,
      videos: product.videos,
      level: product.level,
      categoryId: product.catalogCategory?.id ?? product.category?.id ?? null,
      categoryName,
      categorySlug,
      shopId: product.shopId,
      shopName: product.shop.name,
      stock: product.stock,
      inStock: product.stock > 0,
      description: product.description,
      createdAt: product.createdAt.toISOString(),
      cover: cover(product.images),
      category: product.catalogCategory
        ? { id: product.catalogCategory.id, name: product.catalogCategory.name, slug: product.catalogCategory.slug }
        : product.category,
    };
  }

  async listCatalogCategories() {
    const now = new Date();
    const rows = await this.prisma.productCategory.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        _count: { select: { products: { where: this.publicProductWhere(now) } } },
      },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        name: row.name,
        image: row.image,
        count: row._count.products,
      })),
    };
  }

  async listPublicProducts(query: ProductListQueryDto) {
    const now = new Date();
    const page = Math.max(1, query.page ?? 1);
    const limit = pageLimit(query.limit, 12);
    const q = clampSearch(query.q);
    let minPrice = query.minPrice;
    let maxPrice = query.maxPrice;
    if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
      [minPrice, maxPrice] = [maxPrice, minPrice];
    }
    const category = query.category?.trim().toLowerCase().slice(0, 80);
    const brand = query.brand?.trim().slice(0, 80);
    const where: Prisma.ProductWhereInput = {
      ...this.publicProductWhere(now),
      ...(category
        ? {
            OR: [
              { catalogCategory: { slug: category, isActive: true } },
              {
                catalogCategoryId: null,
                category: { name: { equals: category.replace(/-/g, ' '), mode: 'insensitive' }, isActive: true },
              },
            ],
          }
        : {}),
      ...(query.level ? { level: query.level } : {}),
      ...(brand ? { brand: { equals: brand, mode: 'insensitive' } } : {}),
      ...(query.inStock ? { stock: { gt: 0 } } : {}),
      ...(minPrice !== undefined || maxPrice !== undefined
        ? {
            pricePkr: {
              ...(minPrice !== undefined ? { gte: minPrice } : {}),
              ...(maxPrice !== undefined ? { lte: maxPrice } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { brand: { contains: q, mode: 'insensitive' } },
                ],
              },
            ],
          }
        : {}),
    };
    const orderBy: Prisma.ProductOrderByWithRelationInput[] =
      query.sort === 'price-asc'
        ? [{ pricePkr: 'asc' }, { id: 'asc' }]
        : query.sort === 'price-desc'
          ? [{ pricePkr: 'desc' }, { id: 'desc' }]
          : [{ createdAt: 'desc' }, { id: 'desc' }];
    const [total, rows] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        include: {
          shop: { select: { name: true } },
          category: { select: { id: true, name: true } },
          catalogCategory: { select: { id: true, name: true, slug: true } },
        },
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return offsetPageFromDb(
      rows.map((row) => this.mapPublicProduct(row)),
      total,
      page,
      limit,
    );
  }

  async publicProducts(shopId: string, pageRaw?: number, limitRaw?: number, category?: string) {
    await this.loadPublicShop(shopId);
    const page = Math.max(1, pageRaw ?? 1);
    const limit = pageLimit(limitRaw, 20);
    const where: Prisma.ProductWhereInput = {
      shopId,
      isActive: true,
      ...(category?.trim()
        ? { category: { name: { equals: category.trim().slice(0, 80), mode: 'insensitive' }, isActive: true } }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        include: {
          shop: { select: { name: true } },
          category: { select: { id: true, name: true } },
          catalogCategory: { select: { id: true, name: true, slug: true } },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return offsetPageFromDb(
      rows.map((row) => this.mapPublicProduct(row)),
      total,
      page,
      limit,
    );
  }

  async publicProduct(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        category: { select: { id: true, name: true } },
        catalogCategory: { select: { id: true, name: true, slug: true } },
        shop: { include: { owner: { select: { status: true } } } },
      },
    });
    if (!product || !product.isActive) throw new NotFoundException('Product not found');
    if (
      !shopIsPublic(
        {
          ownerStatus: product.shop.owner.status,
          published: product.shop.published,
          suspendedAt: product.shop.suspendedAt,
          freeUntil: product.shop.freeUntil,
          paidUntil: product.shop.paidUntil,
        },
        new Date(),
      )
    ) {
      throw new NotFoundException('Product not found');
    }
    return this.mapPublicProduct(product);
  }

  // ---------------------------------------------------------------- owner
  async myShop(user: AuthUser) {
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId: user.id },
      include: { plan: true },
    });
    if (!shop) throw new NotFoundException('Shop not found');
    const [payMethods, products] = await Promise.all([
      this.prisma.shopPayMethod.count({ where: { shopId: shop.id, isActive: true } }),
      this.prisma.product.count({ where: { shopId: shop.id, isActive: true } }),
    ]);
    const now = new Date();
    const visible = shopIsPublic(
      {
        ownerStatus: 'active',
        published: shop.published,
        suspendedAt: shop.suspendedAt,
        freeUntil: shop.freeUntil,
        paidUntil: shop.paidUntil,
      },
      now,
    );
    return {
      ...shop,
      visibleToBuyers: visible,
      publishBlockers: publishBlockers({
        name: shop.name,
        city: shop.city,
        address: shop.address,
        phone: shop.phone,
        activePayMethods: payMethods,
        activeProducts: products,
      }),
    };
  }

  async updateShop(user: AuthUser, dto: UpdateShopDto) {
    const shop = await this.ownShop(user.id);
    return this.prisma.shop.update({ where: { id: shop.id }, data: dto });
  }

  async publish(user: AuthUser) {
    const shop = await this.ownShop(user.id);
    const [payMethods, products] = await Promise.all([
      this.prisma.shopPayMethod.count({ where: { shopId: shop.id, isActive: true } }),
      this.prisma.product.count({ where: { shopId: shop.id, isActive: true } }),
    ]);
    const missing = publishBlockers({
      name: shop.name,
      city: shop.city,
      address: shop.address,
      phone: shop.phone,
      activePayMethods: payMethods,
      activeProducts: products,
    });
    if (missing.length) {
      throw new BadRequestException(`Add ${missing.join(', ')} before publishing`);
    }
    return this.prisma.shop.update({ where: { id: shop.id }, data: { published: true } });
  }

  async unpublish(user: AuthUser) {
    const shop = await this.ownShop(user.id);
    return this.prisma.shop.update({ where: { id: shop.id }, data: { published: false } });
  }

  async uploadImage(user: AuthUser, file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose an image');
    const shop = await this.ownShop(user.id);
    const saved = await this.storage.saveShopImage(shop.id, file);
    const images = [...shop.images, saved.url].slice(0, 8);
    await this.prisma.shop.update({ where: { id: shop.id }, data: { images } });
    return saved;
  }

  listCategories(user: AuthUser) {
    return this.ownShop(user.id).then((shop) =>
      this.prisma.shopCategory.findMany({
        where: { shopId: shop.id },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
    );
  }

  async createCategory(user: AuthUser, dto: CategoryDto) {
    const shop = await this.ownShop(user.id);
    try {
      return await this.prisma.shopCategory.create({
        data: {
          shopId: shop.id,
          name: dto.name.trim(),
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Category already exists');
      throw e;
    }
  }

  async updateCategory(user: AuthUser, id: string, dto: CategoryDto) {
    const shop = await this.ownShop(user.id);
    const row = await this.prisma.shopCategory.findFirst({ where: { id, shopId: shop.id } });
    if (!row) throw new NotFoundException('Category not found');
    try {
      return await this.prisma.shopCategory.update({
        where: { id },
        data: {
          name: dto.name.trim(),
          ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Category already exists');
      throw e;
    }
  }

  async deleteCategory(user: AuthUser, id: string) {
    const shop = await this.ownShop(user.id);
    const row = await this.prisma.shopCategory.findFirst({ where: { id, shopId: shop.id } });
    if (!row) throw new NotFoundException('Category not found');
    await this.prisma.shopCategory.delete({ where: { id } });
    return { deleted: true };
  }

  async listOwnProducts(user: AuthUser, pageRaw?: number, limitRaw?: number) {
    const shop = await this.ownShop(user.id);
    const page = Math.max(1, pageRaw ?? 1);
    const limit = pageLimit(limitRaw, 20);
    const where = { shopId: shop.id };
    const [total, items] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return offsetPageFromDb(items, total, page, limit);
  }

  async createProduct(user: AuthUser, dto: ProductDto) {
    const shop = await this.ownShop(user.id);
    const cats = await this.resolveProductCategories(shop.id, dto, true);
    const compareError = compareAtError(dto.pricePkr, dto.compareAtPkr);
    if (compareError) throw new BadRequestException(compareError);
    return this.prisma.product.create({
      data: {
        shopId: shop.id,
        name: dto.name.trim(),
        brand: cleanBrand(dto.brand),
        description: dto.description?.trim() ?? '',
        pricePkr: dto.pricePkr,
        compareAtPkr: dto.compareAtPkr ?? null,
        stock: dto.stock ?? 0,
        categoryId: cats.categoryId,
        catalogCategoryId: cats.catalogCategoryId,
        images: cleanMediaList(dto.images, PRODUCT_IMAGE_MAX),
        videos: cleanMediaList(dto.videos, PRODUCT_VIDEO_MAX),
        level: dto.level ?? null,
        isActive: dto.isActive ?? true,
      },
    });
  }

  async updateProduct(user: AuthUser, id: string, dto: ProductDto) {
    const shop = await this.ownShop(user.id);
    const row = await this.prisma.product.findFirst({ where: { id, shopId: shop.id } });
    if (!row) throw new NotFoundException('Product not found');
    const cats = await this.resolveProductCategories(shop.id, dto, false);
    const nextPrice = dto.pricePkr;
    const nextCompare = dto.compareAtPkr !== undefined ? dto.compareAtPkr : row.compareAtPkr;
    const compareError = compareAtError(nextPrice, nextCompare);
    if (compareError) throw new BadRequestException(compareError);
    return this.prisma.product.update({
      where: { id },
      data: {
        name: dto.name.trim(),
        description: dto.description?.trim() ?? row.description,
        pricePkr: dto.pricePkr,
        ...(dto.brand !== undefined ? { brand: cleanBrand(dto.brand) } : {}),
        ...(dto.compareAtPkr !== undefined ? { compareAtPkr: dto.compareAtPkr } : {}),
        ...(dto.stock !== undefined ? { stock: dto.stock } : {}),
        ...(cats.categoryId !== undefined ? { categoryId: cats.categoryId } : {}),
        ...(cats.catalogCategoryId !== undefined ? { catalogCategoryId: cats.catalogCategoryId } : {}),
        ...(dto.images ? { images: cleanMediaList(dto.images, PRODUCT_IMAGE_MAX) } : {}),
        ...(dto.videos ? { videos: cleanMediaList(dto.videos, PRODUCT_VIDEO_MAX) } : {}),
        ...(dto.level !== undefined ? { level: dto.level || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async deleteProduct(user: AuthUser, id: string) {
    const shop = await this.ownShop(user.id);
    const row = await this.prisma.product.findFirst({ where: { id, shopId: shop.id } });
    if (!row) throw new NotFoundException('Product not found');
    const ordered = await this.prisma.shopOrderItem.count({ where: { productId: id } });
    if (ordered > 0) {
      throw new ConflictException('This product has orders — hide it instead of deleting');
    }
    await this.prisma.shopCartItem.deleteMany({ where: { productId: id } });
    await this.prisma.product.delete({ where: { id } });
    return { id, ok: true };
  }

  async uploadProductImage(user: AuthUser, file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose an image');
    const shop = await this.ownShop(user.id);
    return this.storage.saveProductImage(shop.id, file);
  }

  async uploadProductVideo(user: AuthUser, file: Express.Multer.File) {
    if (!file) throw new BadRequestException('Choose a video');
    const shop = await this.ownShop(user.id);
    const url = await this.storage.saveProductVideo(shop.id, file);
    return { url };
  }

  private async requireCategory(shopId: string, categoryId: string) {
    const category = await this.prisma.shopCategory.findFirst({ where: { id: categoryId, shopId } });
    if (!category) throw new BadRequestException('Category is not on this shop');
  }

  private async requireCatalogCategory(id: string) {
    const category = await this.prisma.productCategory.findFirst({ where: { id, isActive: true } });
    if (!category) throw new BadRequestException('Choose a catalogue category');
    return category;
  }

  private async resolveProductCategories(
    shopId: string,
    dto: ProductDto,
    creating: boolean,
  ): Promise<{ categoryId?: string | null; catalogCategoryId?: string | null }> {
    const out: { categoryId?: string | null; catalogCategoryId?: string | null } = {};
    if (dto.catalogCategoryId !== undefined) {
      if (!dto.catalogCategoryId) out.catalogCategoryId = null;
      else {
        await this.requireCatalogCategory(dto.catalogCategoryId);
        out.catalogCategoryId = dto.catalogCategoryId;
      }
    }
    if (dto.categoryId !== undefined) {
      if (!dto.categoryId) out.categoryId = null;
      else {
        const shopCat = await this.prisma.shopCategory.findFirst({
          where: { id: dto.categoryId, shopId },
        });
        if (shopCat) out.categoryId = dto.categoryId;
        else {
          await this.requireCatalogCategory(dto.categoryId);
          out.catalogCategoryId = dto.categoryId;
        }
      }
    } else if (creating) {
      out.categoryId = null;
    }
    return out;
  }

  async adminProductCategories() {
    return this.prisma.productCategory.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { products: true } } },
    });
  }

  async createProductCategory(actorId: string, dto: ProductCategoryDto) {
    const name = dto.name.trim();
    const slug = (dto.slug?.trim() || slugifyCategory(name)).toLowerCase();
    if (!isCategorySlug(slug)) throw new BadRequestException('Use a short URL slug such as rackets');
    try {
      const row = await this.prisma.productCategory.create({
        data: {
          name,
          slug,
          image: dto.image?.trim() || null,
          sortOrder: dto.sortOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });
      await this.audit(actorId, 'create', 'product_category', row.id, row.slug);
      return row;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Category already exists');
      throw e;
    }
  }

  async updateProductCategory(actorId: string, id: string, dto: ProductCategoryDto) {
    const row = await this.prisma.productCategory.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Category not found');
    const name = dto.name.trim();
    const slug = (dto.slug?.trim() || row.slug).toLowerCase();
    if (!isCategorySlug(slug)) throw new BadRequestException('Use a short URL slug such as rackets');
    try {
      const updated = await this.prisma.productCategory.update({
        where: { id },
        data: {
          name,
          slug,
          ...(dto.image !== undefined ? { image: dto.image?.trim() || null } : {}),
          ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await this.audit(actorId, 'update', 'product_category', id, updated.slug);
      return updated;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Category already exists');
      throw e;
    }
  }

  async deleteProductCategory(actorId: string, id: string) {
    const row = await this.prisma.productCategory.findUnique({
      where: { id },
      include: { _count: { select: { products: true } } },
    });
    if (!row) throw new NotFoundException('Category not found');
    if (row._count.products > 0) {
      throw new BadRequestException('Move products off this category, or deactivate it instead');
    }
    await this.prisma.productCategory.delete({ where: { id } });
    await this.audit(actorId, 'delete', 'product_category', id, row.slug);
    return { deleted: true };
  }

  listPayMethods(user: AuthUser) {
    return this.ownShop(user.id).then((shop) =>
      this.prisma.shopPayMethod.findMany({ where: { shopId: shop.id }, orderBy: { createdAt: 'asc' } }),
    );
  }

  async createPayMethod(user: AuthUser, dto: PayMethodDto) {
    const shop = await this.ownShop(user.id);
    const instructions = dto.instructions?.trim() ?? '';
    const error = payInstructionsError(instructions);
    if (error) throw new BadRequestException(error);
    return this.prisma.shopPayMethod.create({
      data: {
        shopId: shop.id,
        type: dto.type,
        label: dto.label.trim(),
        instructions,
        isActive: dto.isActive ?? true,
      },
    });
  }

  async updatePayMethod(user: AuthUser, id: string, dto: PayMethodDto) {
    const shop = await this.ownShop(user.id);
    const row = await this.prisma.shopPayMethod.findFirst({ where: { id, shopId: shop.id } });
    if (!row) throw new NotFoundException('Payment method not found');
    const instructions = dto.instructions?.trim() ?? row.instructions;
    const error = payInstructionsError(instructions);
    if (error) throw new BadRequestException(error);
    return this.prisma.shopPayMethod.update({
      where: { id },
      data: {
        type: dto.type,
        label: dto.label.trim(),
        instructions,
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async deletePayMethod(user: AuthUser, id: string) {
    const shop = await this.ownShop(user.id);
    const row = await this.prisma.shopPayMethod.findFirst({ where: { id, shopId: shop.id } });
    if (!row) throw new NotFoundException('Payment method not found');
    await this.prisma.shopPayMethod.delete({ where: { id } });
    return { deleted: true };
  }

  async ownerOrders(user: AuthUser, pageRaw?: number, limitRaw?: number) {
    const shop = await this.ownShop(user.id);
    return this.orderPage({ shopId: shop.id }, pageRaw, limitRaw, true);
  }

  async ownerOrderAction(user: AuthUser, id: string, dto: OrderActionDto) {
    const shop = await this.ownShop(user.id);
    return this.transition(id, dto.action, 'shop', shop.id, dto.reason);
  }

  async markCollected(user: AuthUser, id: string) {
    const shop = await this.ownShop(user.id);
    const order = await this.prisma.shopOrder.findFirst({ where: { id, shopId: shop.id } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === 'cancelled') throw new BadRequestException('Cancelled orders are not collected');
    if (order.collectedAt) return order;
    return this.prisma.shopOrder.update({ where: { id }, data: { collectedAt: new Date() } });
  }

  async billing(user: AuthUser) {
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId: user.id },
      include: { plan: true },
    });
    if (!shop) throw new NotFoundException('Shop not found');
    const now = new Date();
    return {
      planName: shop.plan?.name ?? null,
      priceYearly: shop.plan?.priceYearly ?? null,
      freeUntil: shop.freeUntil,
      paidUntil: shop.paidUntil,
      billingPaused: shop.billingPaused,
      visibleToBuyers: shopIsPublic(
        {
          ownerStatus: 'active',
          published: shop.published,
          suspendedAt: shop.suspendedAt,
          freeUntil: shop.freeUntil,
          paidUntil: shop.paidUntil,
        },
        now,
      ),
    };
  }

  // ---------------------------------------------------------------- cart + orders
  async cart(user: AuthUser) {
    this.assertPlayer(user);
    const cart = await this.prisma.shopCart.findUnique({
      where: { userId: user.id },
      include: {
        items: {
          include: {
            product: { select: { id: true, name: true, pricePkr: true, stock: true, images: true, isActive: true, shopId: true, shop: { select: { name: true } } } },
          },
        },
      },
    });
    const items = (cart?.items ?? []).map((item) => ({
      productId: item.productId,
      shopId: item.product.shopId,
      shopName: item.product.shop.name,
      name: item.product.name,
      pricePkr: item.product.pricePkr,
      stock: item.product.stock,
      cover: cover(item.product.images),
      qty: item.qty,
      inStock: item.product.isActive && item.product.stock > 0,
    }));
    return { items };
  }

  async addCartItem(user: AuthUser, dto: CartItemDto) {
    this.assertPlayer(user);
    await this.publicProduct(dto.productId);
    const product = await this.prisma.product.findUnique({ where: { id: dto.productId } });
    if (!product || product.stock < 1) throw new BadRequestException('Out of stock');
    if (dto.qty > product.stock) throw new BadRequestException(stockLimitMessage(product.stock));
    const cart = await this.prisma.shopCart.upsert({
      where: { userId: user.id },
      update: {},
      create: { userId: user.id },
    });
    await this.prisma.shopCartItem.upsert({
      where: { cartId_productId: { cartId: cart.id, productId: dto.productId } },
      update: { qty: dto.qty },
      create: { cartId: cart.id, productId: dto.productId, qty: dto.qty },
    });
    return this.cart(user);
  }

  async removeCartItem(user: AuthUser, productId: string) {
    this.assertPlayer(user);
    const cart = await this.prisma.shopCart.findUnique({ where: { userId: user.id } });
    if (!cart) return { items: [] };
    await this.prisma.shopCartItem.deleteMany({ where: { cartId: cart.id, productId } });
    return this.cart(user);
  }

  async checkout(user: AuthUser, dto: CheckoutDto) {
    this.assertPlayer(user);
    if (dto.fulfillment === 'delivery') {
      if (!dto.deliveryName?.trim() || !dto.deliveryPhone?.trim() || !dto.deliveryAddress?.trim() || !dto.deliveryCity?.trim()) {
        throw new BadRequestException('Delivery needs a name, phone, address, and city');
      }
    }
    const cart = await this.prisma.shopCart.findUnique({
      where: { userId: user.id },
      include: { items: true },
    });
    if (!cart || cart.items.length === 0) throw new BadRequestException('Cart is empty');

    const orders = await this.prisma.$transaction(async (tx) => {
      const ids = cart.items.map((item) => item.productId);
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Product" WHERE id IN (${Prisma.join(ids)}) FOR UPDATE`);
      const products = await tx.product.findMany({
        where: { id: { in: ids } },
        include: { shop: { include: { owner: { select: { status: true, email: true, name: true } } } } },
      });
      const byId = new Map(products.map((product) => [product.id, product]));
      const now = new Date();
      const lines: CheckoutLine[] = cart.items.map((item) => {
        const product = byId.get(item.productId);
        const visible = product
          ? shopIsPublic(
              {
                ownerStatus: product.shop.owner.status,
                published: product.shop.published,
                suspendedAt: product.shop.suspendedAt,
                freeUntil: product.shop.freeUntil,
                paidUntil: product.shop.paidUntil,
              },
              now,
            )
          : false;
        return {
          productId: item.productId,
          shopId: product?.shopId ?? '',
          qty: item.qty,
          stock: product?.stock ?? 0,
          pricePkr: product?.pricePkr ?? 0,
          active: !!product?.isActive,
          shopPublic: visible,
        };
      });
      const planned = planCheckout(lines);
      if (planned.ok === false) throw new BadRequestException(planned.error);

      const payByShop = new Map(dto.shops.map((row) => [row.shopId, row.payMethodId]));
      const created = [];
      for (const group of planned.groups) {
        const payMethodId = payByShop.get(group.shopId);
        if (!payMethodId) throw new BadRequestException('Choose how you will pay this shop');
        const method = await tx.shopPayMethod.findFirst({
          where: { id: payMethodId, shopId: group.shopId, isActive: true },
        });
        if (!method) throw new BadRequestException('That payment method is not offered by the shop');
        const shop = products.find((product) => product.shopId === group.shopId)?.shop;
        if (!shop) throw new NotFoundException('Shop not found');
        let code = orderCode();
        for (let attempt = 0; attempt < 5; attempt++) {
          const clash = await tx.shopOrder.findUnique({ where: { code } });
          if (!clash) break;
          code = orderCode();
        }
        const order = await tx.shopOrder.create({
          data: {
            code,
            buyerId: user.id,
            shopId: group.shopId,
            fulfillment: dto.fulfillment,
            deliveryName: dto.fulfillment === 'delivery' ? dto.deliveryName!.trim() : null,
            deliveryPhone: dto.fulfillment === 'delivery' ? dto.deliveryPhone!.trim() : null,
            deliveryAddress: dto.fulfillment === 'delivery' ? dto.deliveryAddress!.trim() : null,
            deliveryCity: dto.fulfillment === 'delivery' ? dto.deliveryCity!.trim() : null,
            payMethodType: method.type,
            payMethodLabel: method.label,
            payMethodInstructions: method.instructions,
            subtotal: group.subtotal,
            items: {
              create: group.lines.map((line) => ({
                productId: line.productId,
                name: byId.get(line.productId)?.name ?? 'Item',
                unitPrice: line.unitPrice,
                qty: line.qty,
              })),
            },
          },
          include: { items: true },
        });
        for (const line of group.lines) {
          await tx.product.update({ where: { id: line.productId }, data: { stock: line.stockAfter } });
        }
        created.push({ order, ownerEmail: shop.owner.email, shopName: shop.name });
      }
      await tx.shopCartItem.deleteMany({ where: { cartId: cart.id } });
      return created;
    });

    for (const row of orders) {
      const mail = shopOrderEmail(row.shopName, row.order.code);
      await this.mail.sendMail(row.ownerEmail, mail.subject, mail.text, mail.html).catch((e) => {
        this.logger.warn(`Shop order email failed: ${(e as Error).message}`);
      });
      await this.notifications
        .pushToUser(user.id, {
          title: 'Order placed',
          body: `Order ${row.order.code} is with ${row.shopName}. Pay the shop directly.`,
          data: { type: 'shop_order', orderId: row.order.id },
        })
        .catch(() => {});
    }
    return { orders: orders.map((row) => this.buyerOrder(row.order)) };
  }

  async myOrders(user: AuthUser, pageRaw?: number, limitRaw?: number) {
    this.assertPlayer(user);
    return this.orderPage({ buyerId: user.id }, pageRaw, limitRaw, true);
  }

  async myOrder(user: AuthUser, id: string) {
    this.assertPlayer(user);
    const order = await this.prisma.shopOrder.findFirst({
      where: { id, buyerId: user.id },
      include: { items: true, shop: { select: { name: true } } },
    });
    if (!order) throw new NotFoundException('Order not found');
    return this.buyerOrder(order);
  }

  async cancelMine(user: AuthUser, id: string) {
    this.assertPlayer(user);
    const order = await this.prisma.shopOrder.findFirst({ where: { id, buyerId: user.id } });
    if (!order) throw new NotFoundException('Order not found');
    return this.transition(id, 'cancel', 'buyer', order.shopId);
  }

  private buyerOrder(order: {
    id: string;
    code: string;
    shopId: string;
    fulfillment: string;
    deliveryName: string | null;
    deliveryPhone: string | null;
    deliveryAddress: string | null;
    deliveryCity: string | null;
    payMethodType: string;
    payMethodLabel: string;
    payMethodInstructions: string;
    status: string;
    subtotal: number;
    collectedAt: Date | null;
    createdAt: Date;
    items: { name: string; unitPrice: number; qty: number }[];
    shop?: { name: string };
  }) {
    return {
      id: order.id,
      code: order.code,
      shopId: order.shopId,
      shopName: order.shop?.name,
      fulfillment: order.fulfillment,
      deliveryName: order.deliveryName,
      deliveryPhone: order.deliveryPhone,
      deliveryAddress: order.deliveryAddress,
      deliveryCity: order.deliveryCity,
      payMethodType: order.payMethodType,
      payMethodLabel: order.payMethodLabel,
      payMethodInstructions: order.payMethodInstructions,
      status: order.status,
      subtotal: order.subtotal,
      collectedAt: order.collectedAt,
      createdAt: order.createdAt,
      items: order.items.map((item) => ({ name: item.name, unitPrice: item.unitPrice, qty: item.qty })),
    };
  }

  private async orderPage(
    where: Prisma.ShopOrderWhereInput,
    pageRaw: number | undefined,
    limitRaw: number | undefined,
    withInstructions: boolean,
  ) {
    const page = Math.max(1, pageRaw ?? 1);
    const limit = pageLimit(limitRaw, 20);
    const [total, rows] = await Promise.all([
      this.prisma.shopOrder.count({ where }),
      this.prisma.shopOrder.findMany({
        where,
        include: { items: true, shop: { select: { name: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    const items = rows.map((order) => {
      const view = this.buyerOrder(order);
      if (!withInstructions) {
        return { ...view, payMethodInstructions: '' };
      }
      return view;
    });
    return offsetPageFromDb(items, total, page, limit);
  }

  private async transition(
    id: string,
    action: OrderAction,
    actor: 'buyer' | 'shop',
    shopId: string,
    reason?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "ShopOrder" WHERE id = ${id} FOR UPDATE`);
      const order = await tx.shopOrder.findFirst({
        where: { id, shopId },
        include: { items: true },
      });
      if (!order) throw new NotFoundException('Order not found');
      const next = nextOrderStatus(order.status, action, actor);
      if (!next) throw new BadRequestException('That order update is not allowed');
      if (next === 'cancelled' && order.status !== 'completed') {
        for (const item of order.items) {
          if (!item.productId) continue;
          await tx.product.update({
            where: { id: item.productId },
            data: { stock: { increment: item.qty } },
          });
        }
      }
      return tx.shopOrder.update({
        where: { id },
        data: {
          status: next as ShopOrderStatus,
          ...(next === 'cancelled' ? { cancelReason: reason?.trim() || null } : {}),
        },
        include: { items: true, shop: { select: { name: true } } },
      });
    });
  }

  // ---------------------------------------------------------------- approval + admin
  async onApproved(actorId: string, userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const shop = await this.prisma.shop.findUnique({ where: { ownerId: userId } });
    if (!user || !shop) return;
    if (!shop.billingStartAt) {
      const setting = await this.prisma.setting.findUnique({ where: { key: 'shopSubscriptionRequired' } });
      const required = setting?.value === 'true';
      const plan =
        (shop.planId ? await this.prisma.shopPlan.findUnique({ where: { id: shop.planId } }) : null) ??
        (await this.prisma.shopPlan.findFirst({ where: { isDefault: true } }));
      const now = new Date();
      await this.prisma.shop.update({
        where: { id: shop.id },
        data: {
          billingStartAt: now,
          freeUntil: approvalFreeUntil(now, plan?.freeMonths ?? 3, required),
          planId: plan?.id,
          billingPaused: required,
        },
      });
    }
    const mail = shopApprovedEmail(user.name ?? '');
    await this.mail.sendMail(user.email, mail.subject, mail.text, mail.html).catch((e) => {
      this.logger.warn(`Shop approval email failed: ${(e as Error).message}`);
    });
    await this.notifications
      .pushToUser(userId, {
        title: 'Your Areana shop is approved',
        body: 'You can sign in and set up your shop.',
        data: { type: 'shop_approved' },
      })
      .catch(() => {});
    await this.audit(actorId, 'shop.approve', 'shop', shop.id);
  }

  async onRejected(userId: string, reason?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return;
    const mail = shopRejectedEmail(user.name ?? '', reason);
    await this.mail.sendMail(user.email, mail.subject, mail.text, mail.html).catch((e) => {
      this.logger.warn(`Shop rejection email failed: ${(e as Error).message}`);
    });
  }

  async pauseExpired(now = new Date()) {
    const result = await this.prisma.shop.updateMany({
      where: {
        billingPaused: false,
        suspendedAt: null,
        AND: [
          { OR: [{ freeUntil: null }, { freeUntil: { lte: now } }] },
          { OR: [{ paidUntil: null }, { paidUntil: { lte: now } }] },
        ],
      },
      data: { billingPaused: true },
    });
    return result.count;
  }

  async adminList(pageRaw?: number, limitRaw?: number, q?: string) {
    const page = Math.max(1, pageRaw ?? 1);
    const limit = pageLimit(limitRaw, 20);
    const query = clampSearch(q);
    const where: Prisma.ShopWhereInput = query
      ? {
          OR: [
            { name: { contains: query, mode: 'insensitive' } },
            { city: { contains: query, mode: 'insensitive' } },
            { owner: { email: { contains: query, mode: 'insensitive' } } },
          ],
        }
      : {};
    const [total, rows] = await Promise.all([
      this.prisma.shop.count({ where }),
      this.prisma.shop.findMany({
        where,
        include: {
          owner: { select: { id: true, email: true, name: true, status: true } },
          plan: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return offsetPageFromDb(
      rows.map((shop) => ({
        id: shop.id,
        name: shop.name,
        city: shop.city,
        published: shop.published,
        suspendedAt: shop.suspendedAt,
        billingPaused: shop.billingPaused,
        freeUntil: shop.freeUntil,
        paidUntil: shop.paidUntil,
        planName: shop.plan?.name ?? null,
        owner: shop.owner,
      })),
      total,
      page,
      limit,
    );
  }

  async pendingShopOwners() {
    const users = await this.prisma.user.findMany({
      where: { status: UserStatus.pending, role: { name: 'shop_owner' } },
      include: { ownedShop: { select: { id: true, name: true, city: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
    });
    return users.map((user) => ({
      id: user.id,
      email: user.email,
      name: user.name,
      phone: user.phone,
      createdAt: user.createdAt,
      shop: user.ownedShop,
    }));
  }

  async suspend(actorId: string, shopId: string) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundException('Shop not found');
    if (shop.suspendedAt) return shop;
    const updated = await this.prisma.shop.update({
      where: { id: shopId },
      data: { suspendedAt: new Date(), published: false },
    });
    await this.audit(actorId, 'shop.suspend', 'shop', shopId);
    return updated;
  }

  async unsuspend(actorId: string, shopId: string) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundException('Shop not found');
    const updated = await this.prisma.shop.update({
      where: { id: shopId },
      data: { suspendedAt: null },
    });
    await this.audit(actorId, 'shop.unsuspend', 'shop', shopId);
    return updated;
  }

  async forceUnpublish(actorId: string, shopId: string) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId } });
    if (!shop) throw new NotFoundException('Shop not found');
    const updated = await this.prisma.shop.update({ where: { id: shopId }, data: { published: false } });
    await this.audit(actorId, 'shop.unpublish', 'shop', shopId);
    return updated;
  }

  async markPaid(actorId: string, shopId: string, dto: MarkShopPaidDto) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId }, include: { plan: true } });
    if (!shop) throw new NotFoundException('Shop not found');
    const now = new Date();
    const periodStart = shop.paidUntil && shop.paidUntil > now ? shop.paidUntil : now;
    const periodEnd = addMonths(periodStart, 12);
    const amount = dto.amount ?? shop.plan?.priceYearly ?? 0;
    const [payment, updated] = await this.prisma.$transaction([
      this.prisma.shopPayment.create({
        data: {
          shopId,
          planId: shop.planId,
          amount,
          method: dto.method,
          periodStart,
          periodEnd,
          note: dto.note?.trim() || null,
          recordedById: actorId,
        },
      }),
      this.prisma.shop.update({
        where: { id: shopId },
        data: { paidUntil: periodEnd, billingPaused: false },
      }),
    ]);
    await this.audit(actorId, 'shop.mark_paid', 'shop', shopId, `${amount} ${dto.method}`);
    return { payment, shop: updated };
  }

  async payments(shopId: string, pageRaw?: number, limitRaw?: number) {
    const page = Math.max(1, pageRaw ?? 1);
    const limit = pageLimit(limitRaw, 20);
    const where = { shopId };
    const [total, items] = await Promise.all([
      this.prisma.shopPayment.count({ where }),
      this.prisma.shopPayment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return offsetPageFromDb(items, total, page, limit);
  }

  listPlans() {
    return this.prisma.shopPlan.findMany({ orderBy: { priceYearly: 'asc' } });
  }

  async createPlan(actorId: string, dto: ShopPlanDto) {
    if (dto.isDefault) {
      await this.prisma.shopPlan.updateMany({ data: { isDefault: false } });
    }
    const plan = await this.prisma.shopPlan.create({
      data: {
        name: dto.name.trim(),
        priceYearly: dto.priceYearly,
        freeMonths: dto.freeMonths,
        isDefault: dto.isDefault ?? false,
      },
    });
    await this.audit(actorId, 'shop_plan.create', 'shop_plan', plan.id);
    return plan;
  }

  async updatePlan(actorId: string, id: string, dto: ShopPlanDto) {
    const existing = await this.prisma.shopPlan.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Plan not found');
    if (dto.isDefault) {
      await this.prisma.shopPlan.updateMany({ where: { id: { not: id } }, data: { isDefault: false } });
    }
    const plan = await this.prisma.shopPlan.update({
      where: { id },
      data: {
        name: dto.name.trim(),
        priceYearly: dto.priceYearly,
        freeMonths: dto.freeMonths,
        isDefault: dto.isDefault ?? existing.isDefault,
      },
    });
    await this.audit(actorId, 'shop_plan.update', 'shop_plan', id);
    return plan;
  }
}
