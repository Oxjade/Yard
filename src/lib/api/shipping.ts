import type { ReverseDto } from "./contracts/geo"
import { api } from "./client"
import type {
  AdminCityPointsDto,
  BookPickupBody,
  CityPointAppliedDto,
  CityPointBody,
  CityPointSavedDto,
  CityPointsAppliedDto,
  AdminCourierReadinessDto,
  AdminCourierTopupsDto,
  CourierPickupRemindDto,
  PickupLinkBody,
  PickupLinkSaveBody,
  PickupLinkSavedDto,
  PickupLinkSentDto,
  PickupLinksBulkDto,
  AdminCouriersDto,
  CourierTopupBanksDto,
  CourierTopupDestinationBody,
  CourierTopupDestinationDto,
  CourierTopupSettingsBody,
  CourierSettingsBody,
  CourierSettingsDto,
  StudioCourierDto,
  ComplaintBody,
  ComplaintDto,
  DeliveryDto,
  EstimateDto,
  EstimateResponse,
  QuoteBody,
  QuoteResponse,
  RegisterOrderBody,
  RegisterResponse,
  ShipmentEventBody,
  ShipmentEventDto,
  ShippingProfileBody,
  StudioShippingDto,
} from "./contracts/shipping"

/** Typed calls for delivery estimates, quotes, orders and Studio shipping (cluster D, §6.5). */

export const estimateKey = (q: { product: string; to: string; city?: string | null; qty?: number; cur?: string; release?: string | null }) =>
  `shipping:estimate:${q.product}:${q.to}:${q.city ?? ""}:${q.qty ?? 1}:${q.cur ?? ""}:${q.release ?? ""}`

export function getEstimate(q: { product: string; to: string; city?: string | null; qty?: number; cur?: string; release?: string | null }) {
  return api<EstimateResponse>("/api/shipping/estimate", { query: { product: q.product, to: q.to, city: q.city ?? undefined, qty: q.qty, cur: q.cur, release: q.release ?? undefined } })
}

export function postQuote(body: QuoteBody) {
  return api<QuoteResponse>("/api/shipping/quote", { body })
}

export function registerOrders(body: RegisterOrderBody) {
  return api<RegisterResponse>("/api/orders/register", { body })
}

export const deliveryKey = (orderId: string) => `shipping:delivery:${orderId}`
export function getOrderDelivery(orderId: string) {
  return api<DeliveryDto>(`/api/orders/${encodeURIComponent(orderId)}/delivery`)
}

export function fileComplaint(orderId: string, body: ComplaintBody) {
  return api<ComplaintDto>(`/api/orders/${encodeURIComponent(orderId)}/delivery-complaints`, { body })
}

export const STUDIO_SHIPPING_KEY = "studio:shipping"
export function getStudioShipping() {
  return api<StudioShippingDto>("/api/studio/shipping")
}
export function saveStudioShipping(body: ShippingProfileBody) {
  return api<StudioShippingDto>("/api/studio/shipping", { method: "PUT", body })
}

export const studioDeliveryKey = (orderId: string) => `studio:delivery:${orderId}`
export function getStudioOrderDelivery(orderId: string) {
  return api<DeliveryDto>(`/api/studio/orders/${encodeURIComponent(orderId)}/delivery`)
}

export function postShipmentEvent(orderId: string, body: ShipmentEventBody) {
  return api<{ event: ShipmentEventDto; estimate: EstimateDto; delivery: DeliveryDto }>(`/api/studio/orders/${encodeURIComponent(orderId)}/shipment`, { body })
}

export function respondToComplaint(orderId: string, message: string) {
  return api<{ complaint: ComplaintDto }>(`/api/studio/orders/${encodeURIComponent(orderId)}/complaint-response`, { body: { message } })
}

/* ---------- Courier shipping (docs/SHIPPING.md) ---------- */

export const STUDIO_COURIER_KEY = "studio:shipping:courier"
export function getCourierSettings() {
  return api<CourierSettingsDto>("/api/studio/shipping/courier")
}
export function saveCourierSettings(body: CourierSettingsBody) {
  return api<CourierSettingsDto>("/api/studio/shipping/courier", { method: "PUT", body })
}

export const studioCourierKey = (orderId: string) => `studio:courier:${orderId}`
export function getStudioCourier(orderId: string) {
  return api<StudioCourierDto>(`/api/studio/orders/${encodeURIComponent(orderId)}/courier`)
}
/** `body.cityPoint`: StudioCourierDto.pickupFrom.version, once the brand confirmed the courier collects at Yard's city point. */
export function bookCourierPickup(orderId: string, body: BookPickupBody = {}) {
  return api<StudioCourierDto>(`/api/studio/orders/${encodeURIComponent(orderId)}/courier/book`, { body })
}

export const ADMIN_COURIERS_KEY = "admin:delivery:couriers"
export function getAdminCouriers() {
  return api<AdminCouriersDto>("/api/admin/delivery/couriers")
}

/* Courier wallet top-ups (Admin › Delivery, Owner and Finance roles) */
export const ADMIN_COURIER_TOPUPS_KEY = "admin:delivery:couriers:topups"
export function getAdminCourierTopups() {
  return api<AdminCourierTopupsDto>("/api/admin/delivery/couriers/topups")
}
export function getCourierTopupBanks() {
  return api<CourierTopupBanksDto>("/api/admin/delivery/couriers/topups/banks")
}
export function checkCourierTopupDestination(body: CourierTopupDestinationBody) {
  return api<CourierTopupDestinationDto>("/api/admin/delivery/couriers/topups/destination", { body })
}
export function saveCourierTopupSettings(body: CourierTopupSettingsBody) {
  return api<AdminCourierTopupsDto>("/api/admin/delivery/couriers/topups", { method: "PUT", body })
}

/* Courier readiness (Admin › Delivery): which brands' shoppers get live courier prices */
export const ADMIN_COURIER_READINESS_KEY = "admin:delivery:couriers:readiness"
export function getAdminCourierReadiness() {
  return api<AdminCourierReadinessDto>("/api/admin/delivery/couriers/readiness")
}
export const adminPickupKey = (brandId: string) => `admin:delivery:couriers:readiness:${brandId}`
export function getAdminPickup(brandId: string) {
  return api<CourierSettingsDto>(`/api/admin/delivery/couriers/readiness/${encodeURIComponent(brandId)}`)
}
export function saveAdminPickup(brandId: string, body: CourierSettingsBody) {
  return api<CourierSettingsDto>(`/api/admin/delivery/couriers/readiness/${encodeURIComponent(brandId)}`, { method: "PUT", body })
}
export function remindPickupOwner(brandId: string) {
  return api<CourierPickupRemindDto>(`/api/admin/delivery/couriers/readiness/${encodeURIComponent(brandId)}/remind`, { body: {} })
}
/** "Send location link" (via email) or "Copy link" (via copy: the response carries the URL, once). */
export function createPickupLink(brandId: string, via: PickupLinkBody["via"]) {
  return api<PickupLinkSentDto>(`/api/admin/delivery/couriers/readiness/${encodeURIComponent(brandId)}/link`, { body: { via } })
}
export function sendPickupLinksToAll() {
  return api<PickupLinksBulkDto>("/api/admin/delivery/couriers/readiness/links", { body: {} })
}

/* City pickup points (Admin › Delivery): Yard's pickup address per city */
export const ADMIN_CITY_POINTS_KEY = "admin:delivery:couriers:city-points"
export function getAdminCityPoints() {
  return api<AdminCityPointsDto>("/api/admin/delivery/couriers/city-points")
}
export function saveCityPoint(id: string | null, body: CityPointBody) {
  return id ? api<CityPointSavedDto>(`/api/admin/delivery/couriers/city-points/${encodeURIComponent(id)}`, { method: "PUT", body }) : api<CityPointSavedDto>("/api/admin/delivery/couriers/city-points", { body })
}
export function deleteCityPoint(id: string) {
  return api<{ deleted: true }>(`/api/admin/delivery/couriers/city-points/${encodeURIComponent(id)}`, { method: "DELETE" })
}
export function applyCityPoints() {
  return api<CityPointsAppliedDto>("/api/admin/delivery/couriers/city-points/apply", { body: {} })
}
export function applyCityPointToBrand(brandId: string) {
  return api<CityPointAppliedDto>(`/api/admin/delivery/couriers/readiness/${encodeURIComponent(brandId)}/city-point`, { body: {} })
}

/* The brand's location-link page (/pickup/{token}, signed out) */
export function pickupLinkReverse(token: string, lat: number, lng: number) {
  return api<ReverseDto>("/api/pickup/reverse", { body: { token, lat, lng } })
}
export function savePickupByLink(body: PickupLinkSaveBody) {
  return api<PickupLinkSavedDto>("/api/pickup/save", { body })
}
