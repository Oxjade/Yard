import type { PromotionCreateRequest, PromotionDto, PromotionUpdateBody } from "@/lib/api/contracts/promotions"
import type { Promotion } from "./store"

/* Between the server's promo codes and Studio › Promotions' own shape (store.ts), pure so it can be tested. */

/** A server code as the page and its form hold it: always a typed code, its note as the title. */
export function fromPromotionDto(dto: PromotionDto, brandId: string): Promotion {
  return {
    id: dto.id,
    brandId,
    kind: "code",
    code: dto.code,
    title: dto.note,
    discountType: dto.discountType,
    value: dto.value,
    scope: dto.scope,
    collectionIds: dto.collectionIds,
    productIds: dto.productIds,
    startsOn: dto.startsOn,
    endsOn: dto.endsOn,
    usageLimit: dto.usageLimit,
    oncePerCustomer: dto.oncePerCustomer,
    used: dto.used,
    paused: dto.paused,
    createdAt: dto.createdAt,
  }
}

const requestOf = (p: Promotion) => ({
  code: p.code ?? "",
  note: p.title,
  discountType: p.discountType,
  value: p.value,
  scope: p.scope,
  collectionIds: p.collectionIds,
  productIds: p.productIds,
  startsOn: p.startsOn,
  endsOn: p.endsOn,
  usageLimit: p.usageLimit,
  oncePerCustomer: p.oncePerCustomer,
})

export function promotionCreateRequest(p: Promotion): PromotionCreateRequest {
  return requestOf(p)
}

/** Only what changed, so an edit never puts back what somebody else changed meanwhile, or sends a used code's fixed parts. */
export function promotionChanges(before: Promotion | null, after: Promotion): PromotionUpdateBody {
  const next = requestOf(after)
  if (!before) return next
  const prev = requestOf(before)
  return Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(prev[k as keyof typeof prev]))) as PromotionUpdateBody
}
