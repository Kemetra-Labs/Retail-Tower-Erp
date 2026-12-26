/**
 * ConsoleCatalogWriteController — RT-738 (CAT-W1 + CAT-W2): the interim,
 * audited console writes of the Tenant Catalog (`catalog/console-catalog.yaml`
 * 1.1.0-draft), before Catalog Change Sets (decision 400).
 *
 *   POST  /api/v1/catalog/products                                              consoleCreateCatalogProduct
 *   PATCH /api/v1/catalog/products/{productId}                                  consoleUpdateCatalogProduct
 *   POST  /api/v1/catalog/products/{productId}/retire                           consoleRetireCatalogProduct
 *   PUT   /api/v1/catalog/products/{productId}/default-price                    consoleSetProductDefaultPrice (RTV-124)
 *   POST  /api/v1/catalog/products/{productId}/identifiers                      consoleAddProductIdentifier
 *   POST  /api/v1/catalog/products/{productId}/identifiers/retire               consoleRetireProductIdentifier
 *   PUT   /api/v1/catalog/products/{productId}/store-overrides/{storeId}        consoleUpsertStoreOverride
 *   POST  /api/v1/catalog/products/{productId}/store-overrides/{storeId}/retire consoleRetireStoreOverride
 *   POST  /api/v1/catalog/brands                                                consoleCreateCatalogBrand (RT-1334)
 *   PATCH /api/v1/catalog/brands/{brandId}                                      consoleRenameCatalogBrand (RT-1334)
 *
 * Auth: the reads' chain. `SessionOnlyAdminGuard` (every bearer is 401; a
 * cookie write without a trusted `Origin` is 403 `origin_rejected`, RT-430),
 * then `TenantContextGuard`, then `RolesGuard` (default deny → the
 * non-disclosing 404): CAT-W1 is `owner` / `tenant_admin`; CAT-W2 adds
 * `store_manager` for the availability of a store in its scope. The tenant
 * and the actor are the session's (§XII).
 *
 * The brand writes are `owner` / `tenant_admin` and answer with the brand.
 *
 *   POST  /api/v1/catalog/categories                                            consoleCreateCatalogCategory (RTV-165)
 *   PATCH /api/v1/catalog/categories/{categoryId}                               consoleRenameCatalogCategory
 *   POST  /api/v1/catalog/categories/{categoryId}/retire                        consoleRetireCatalogCategory
 *
 * The category writes are company-wide: `owner` / `tenant_admin` with access to
 * every store (`AllStoreAccessGuard`, else the 404). They answer with the category.
 *
 * The creates are `@Idempotent("required")`. Every audit row is written by the
 * service in the write's transaction, so no handler carries `@Auditable`.
 * Every write answers with the product detail, `Cache-Control: no-store`.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";

import { Roles } from "../../auth/roles.decorator";
import { RolesGuard } from "../../auth/roles.guard";
import { SessionOnlyAdminGuard } from "../../auth/session-only-admin.guard";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { TenantContextGuard } from "../../context/tenant-context.guard";
import type { TenantContextRequest } from "../../context/types";
import { AllStoreAccessGuard } from "../../context";
import { Idempotent } from "../../idempotency/idempotent.decorator";
import type { ConsoleCatalogBrand, ConsoleCatalogCategory, ConsoleCatalogProductDetail } from "./console-catalog.projections";
import { ProductIdParamSchema } from "./console-catalog.query";
import { CatalogProductNotFoundError, CatalogStoreNotInScopeError } from "./console-catalog.service";
import {
  CreateCatalogBrandBodySchema,
  CreateCatalogCategoryBodySchema,
  CreateCatalogProductBodySchema,
  ProductIdentifierKeySchema,
  RenameCatalogBrandBodySchema,
  RenameCatalogCategoryBodySchema,
  RetireBodySchema,
  SetProductDefaultPriceBodySchema,
  UpdateCatalogProductBodySchema,
  UpsertStoreOverrideBodySchema,
  type CreateCatalogBrandBody,
  type CreateCatalogCategoryBody,
  type CreateCatalogProductBody,
  type ProductIdentifierKeyBody,
  type RenameCatalogBrandBody,
  type RenameCatalogCategoryBody,
  type RetireBody,
  type SetProductDefaultPriceBody,
  type UpdateCatalogProductBody,
  type UpsertStoreOverrideBody,
} from "./console-catalog.write-bodies";
import {
  CatalogBrandNotFoundError,
  CatalogCategoryNotFoundError,
  CatalogWriteRefusedError,
  ConsoleCatalogWriteService,
  type CatalogWriteInput,
} from "./console-catalog.write.service";

const PRODUCTS = "api/v1/catalog/products";
const PRODUCT = `${PRODUCTS}/:productId`;
const OVERRIDE = `${PRODUCT}/store-overrides/:storeId`;
const BRANDS = "api/v1/catalog/brands";
const CATEGORIES = "api/v1/catalog/categories";
const CATEGORY = `${CATEGORIES}/:categoryId`;

/** The one 404 body of this surface, equal to the `RolesGuard` refusal (FR-ISO-4). */
const NOT_FOUND = { code: "not_found", message: "Not Found" } as const;

const REFUSAL_MESSAGES: Readonly<Record<CatalogWriteRefusedError["code"], string>> = {
  stale_write: "The record changed since it was read. Reload and retry.",
  product_retired: "The product is retired.",
  alias_conflict: "The identifier is already in use.",
  price_override_present: "The override has a price, which this surface does not change.",
  category_unavailable: "The category is not available.",
  brand_unavailable: "The brand is not available.",
  brand_name_conflict: "An active brand already has this name.",
  category_name_conflict: "An active category already has this name.",
  category_in_use: "Products or offers still use this category.",
  override_empty: "The override would hold no overridden field. Retire it instead.",
  tax_override_forbidden: "Only an owner or tenant admin may change a store tax override.",
  pricing_authority_not_legacy: "Prices are now set in Pricing.",
  price_not_allowed: "The price must be above zero and exact in the currency's smallest unit.",
  currency_not_allowed: "The price must be in the shop's own currency.",
};

@Controller()
@UseGuards(SessionOnlyAdminGuard, TenantContextGuard)
export class ConsoleCatalogWriteController {
  constructor(private readonly service: ConsoleCatalogWriteService) {}

  @Post(PRODUCTS)
  @HttpCode(201)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  @Header("Cache-Control", "no-store")
  create(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(CreateCatalogProductBodySchema)) body: CreateCatalogProductBody,
  ): Promise<ConsoleCatalogProductDetail> {
    return mapErrors(() => this.service.createProduct(writer(request), body));
  }

  @Patch(PRODUCT)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  update(
    @Req() request: TenantContextRequest,
    @Param("productId") productId: string,
    @Body(new ZodValidationPipe(UpdateCatalogProductBodySchema)) body: UpdateCatalogProductBody,
  ): Promise<ConsoleCatalogProductDetail> {
    const id = parseId(productId, "productId");
    return mapErrors(() => this.service.updateProduct(writer(request), { productId: id }, body));
  }

  @Post(`${PRODUCT}/retire`)
  @HttpCode(200)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  retire(
    @Req() request: TenantContextRequest,
    @Param("productId") productId: string,
    @Body(new ZodValidationPipe(RetireBodySchema)) body: RetireBody,
  ): Promise<ConsoleCatalogProductDetail> {
    const id = parseId(productId, "productId");
    return mapErrors(() => this.service.retireProduct(writer(request), { productId: id }, body));
  }

  /** RTV-124 — the default price; the service also needs access to every store (else the 404). */
  @Put(`${PRODUCT}/default-price`)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  setDefaultPrice(
    @Req() request: TenantContextRequest,
    @Param("productId") productId: string,
    @Body(new ZodValidationPipe(SetProductDefaultPriceBodySchema)) body: SetProductDefaultPriceBody,
  ): Promise<ConsoleCatalogProductDetail> {
    const id = parseId(productId, "productId");
    return mapErrors(() => this.service.setDefaultPrice(writer(request), { productId: id }, body));
  }

  @Post(`${PRODUCT}/identifiers`)
  @HttpCode(201)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  addIdentifier(
    @Req() request: TenantContextRequest,
    @Param("productId") productId: string,
    @Body(new ZodValidationPipe(ProductIdentifierKeySchema)) body: ProductIdentifierKeyBody,
  ): Promise<ConsoleCatalogProductDetail> {
    const id = parseId(productId, "productId");
    return mapErrors(() => this.service.addIdentifier(writer(request), { productId: id }, body));
  }

  @Post(`${PRODUCT}/identifiers/retire`)
  @HttpCode(200)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  retireIdentifier(
    @Req() request: TenantContextRequest,
    @Param("productId") productId: string,
    @Body(new ZodValidationPipe(ProductIdentifierKeySchema)) body: ProductIdentifierKeyBody,
  ): Promise<ConsoleCatalogProductDetail> {
    const id = parseId(productId, "productId");
    return mapErrors(() => this.service.retireIdentifier(writer(request), { productId: id }, body));
  }

  @Put(OVERRIDE)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  upsertOverride(
    @Req() request: TenantContextRequest,
    @Param("productId") productId: string,
    @Param("storeId") storeId: string,
    @Body(new ZodValidationPipe(UpsertStoreOverrideBodySchema)) body: UpsertStoreOverrideBody,
  ): Promise<ConsoleCatalogProductDetail> {
    const id = parseId(productId, "productId");
    const store = parseId(storeId, "storeId");
    return mapErrors(() => this.service.upsertOverride(writer(request), { productId: id, storeId: store }, body));
  }

  @Post(`${OVERRIDE}/retire`)
  @HttpCode(200)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin", "store_manager")
  @Header("Cache-Control", "no-store")
  retireOverride(
    @Req() request: TenantContextRequest,
    @Param("productId") productId: string,
    @Param("storeId") storeId: string,
    @Body(new ZodValidationPipe(RetireBodySchema)) body: RetireBody,
  ): Promise<ConsoleCatalogProductDetail> {
    const id = parseId(productId, "productId");
    const store = parseId(storeId, "storeId");
    return mapErrors(() => this.service.retireOverride(writer(request), { productId: id, storeId: store }, body));
  }

  /** RT-1334 — create a brand. */
  @Post(BRANDS)
  @HttpCode(201)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  @Header("Cache-Control", "no-store")
  createBrand(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(CreateCatalogBrandBodySchema)) body: CreateCatalogBrandBody,
  ): Promise<ConsoleCatalogBrand> {
    return mapErrors(() => this.service.createBrand(writer(request), body));
  }

  /** RT-1334 — rename a brand. */
  @Patch(`${BRANDS}/:brandId`)
  @UseGuards(RolesGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  renameBrand(
    @Req() request: TenantContextRequest,
    @Param("brandId") brandId: string,
    @Body(new ZodValidationPipe(RenameCatalogBrandBodySchema)) body: RenameCatalogBrandBody,
  ): Promise<ConsoleCatalogBrand> {
    const id = parseId(brandId, "brandId");
    return mapErrors(() => this.service.renameBrand(writer(request), { brandId: id }, body));
  }

  /** RTV-165 — create a category. */
  @Post(CATEGORIES)
  @HttpCode(201)
  @UseGuards(RolesGuard, AllStoreAccessGuard)
  @Roles("owner", "tenant_admin")
  @Idempotent("required")
  @Header("Cache-Control", "no-store")
  createCategory(
    @Req() request: TenantContextRequest,
    @Body(new ZodValidationPipe(CreateCatalogCategoryBodySchema)) body: CreateCatalogCategoryBody,
  ): Promise<ConsoleCatalogCategory> {
    return mapErrors(() => this.service.createCategory(writer(request), body));
  }

  /** RTV-165 — rename a category. */
  @Patch(CATEGORY)
  @UseGuards(RolesGuard, AllStoreAccessGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  renameCategory(
    @Req() request: TenantContextRequest,
    @Param("categoryId") categoryId: string,
    @Body(new ZodValidationPipe(RenameCatalogCategoryBodySchema)) body: RenameCatalogCategoryBody,
  ): Promise<ConsoleCatalogCategory> {
    const id = parseId(categoryId, "categoryId");
    return mapErrors(() => this.service.renameCategory(writer(request), { categoryId: id }, body));
  }

  /** RTV-165 — retire a category that nothing live uses. */
  @Post(`${CATEGORY}/retire`)
  @HttpCode(200)
  @UseGuards(RolesGuard, AllStoreAccessGuard)
  @Roles("owner", "tenant_admin")
  @Header("Cache-Control", "no-store")
  retireCategory(
    @Req() request: TenantContextRequest,
    @Param("categoryId") categoryId: string,
    @Body(new ZodValidationPipe(RetireBodySchema)) body: RetireBody,
  ): Promise<ConsoleCatalogCategory> {
    const id = parseId(categoryId, "categoryId");
    return mapErrors(() => this.service.retireCategory(writer(request), { categoryId: id }, body));
  }
}

/** A request-shape error, checked before any read: it discloses nothing. */
function parseId(value: string, name: string): string {
  const parsed = ProductIdParamSchema.safeParse(value);
  if (!parsed.success) throw new BadRequestException({ code: "validation_error", message: `${name} must be a valid UUID` });
  return parsed.data;
}

/** The session tenant, the actor and the request id of a write. */
function writer(request: TenantContextRequest): CatalogWriteInput {
  const ctx = request.context;
  if (ctx === undefined) throw new UnauthorizedException("Unauthorized");
  const { tenantId, userId } = ctx;
  if (tenantId === null) throw new UnauthorizedException("Unauthorized");
  if (userId === null) throw new UnauthorizedException("Unauthorized");
  return { tenantId, context: ctx, actorUserId: userId, requestId: request.requestId ?? null };
}

/** Maps the service's refusals to the contract's 4xx; anything else propagates (500). */
async function mapErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (
      err instanceof CatalogProductNotFoundError ||
      err instanceof CatalogStoreNotInScopeError ||
      err instanceof CatalogBrandNotFoundError ||
      err instanceof CatalogCategoryNotFoundError
    ) {
      throw new NotFoundException(NOT_FOUND);
    }
    if (err instanceof CatalogWriteRefusedError) {
      throw new HttpException({ code: err.code, message: REFUSAL_MESSAGES[err.code] }, err.status);
    }
    throw err;
  }
}
